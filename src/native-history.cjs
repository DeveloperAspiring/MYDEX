'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { owned, verified, checkSessionMeta } = require('./chat-deletion.cjs');

const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
const ROLLOUT_NAME = /^rollout-\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-/;
const DATE_PARTS = [/^\d{4}$/, /^\d{2}$/, /^\d{2}$/];
const lookup = 'SELECT id, rollout_path, cwd, history_mode FROM main.threads WHERE id = ? COLLATE BINARY';
const update = 'UPDATE main.threads SET rollout_path = ?, cwd = ? WHERE id = ? COLLATE BINARY AND rollout_path = ? COLLATE BINARY AND cwd = ? COLLATE BINARY AND history_mode = ? COLLATE BINARY';

function ensureNativeDirectory(dir) {
  if (!path.isAbsolute(dir)) throw Error('네이티브 프로필의 절대 경로가 필요합니다.');
  let existing = dir;
  while (!fs.lstatSync(existing, { throwIfNoEntry: false })) {
    const parent = path.dirname(existing);
    if (parent === existing) throw Error('네이티브 프로필의 상위 폴더를 확인할 수 없습니다.');
    existing = parent;
  }
  owned(existing, existing, { directory: true });
  if (existing !== dir) {
    fs.mkdirSync(dir, { recursive: true });
    owned(existing, dir, { directory: true });
  }
}

function validateNativeDatabases(home) {
  owned(home, home, { directory: true });
  for (const name of fs.readdirSync(home)) {
    if (/\.sqlite(?:-wal|-shm|-journal)?$/i.test(name)) {
      // A live native writer may remove its own journal between these checks.
      try { owned(home, path.join(home, name)); }
      catch (error) { if (error.code !== 'ENOENT') throw error; }
    }
  }
}

function filenameMatches(name, id) {
  const prefix = name.match(ROLLOUT_NAME)?.[0];
  return !!prefix && name === prefix + id + '.jsonl';
}

function localRollout(home, stored, id) {
  // Never stat or resolve the recorded location. Only the native session layout
  // below its old engine root can identify a file in the current profile.
  if (typeof stored !== 'string' || !path.isAbsolute(stored)) throw Error('저장된 세션 경로를 확인할 수 없습니다.');
  const parts = stored.split(/[\\/]/), name = parts.pop();
  if (filenameMatches(name, id)) {
    const dates = parts.slice(-3), folder = parts.at(-4);
    if (['sessions','archived_sessions'].includes(folder) && DATE_PARTS.every((re, i) => re.test(dates[i]))) {
      return path.join(home, folder, ...dates, name);
    }
    if (parts.at(-1) === 'archived_sessions') return path.join(home, 'archived_sessions', name);
  }
  throw Error('저장된 세션 경로와 대화 ID가 일치하지 않습니다.');
}

function checkRollout(home, file, id) {
  verified(home, file, (fd, stat) => checkSessionMeta(fd, stat, id, 2 * 1024 * 1024));
  return file;
}

// Older unindexed sessions can still be resumed from their verified local file.
function findUnindexed(home, id) {
  const matches = [];
  let entries = 0;
  function visit(dir, depth, archive) {
    owned(home, dir, { directory: true });
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (++entries > 50000) throw Error('네이티브 세션 탐색 범위를 초과했습니다.');
      if (entry.isSymbolicLink()) continue;
      const file = path.join(dir, entry.name);
      if (entry.isDirectory() && DATE_PARTS[depth]?.test(entry.name)) visit(file, depth + 1, archive);
      if ((depth === 3 || (archive && depth === 0)) && filenameMatches(entry.name, id)) matches.push(file);
    }
  }
  for (const name of ['sessions', 'archived_sessions']) {
    const dir = path.join(home, name);
    if (fs.lstatSync(dir, { throwIfNoEntry: false })) visit(dir, 0, name === 'archived_sessions');
  }
  if (matches.length !== 1) throw Error('현재 프로필에서 이 대화의 세션 파일을 확인할 수 없습니다.');
  return checkRollout(home, matches[0], id);
}

function prepareResume(home, cwd, id) {
  if (typeof id !== 'string' || !UUID.test(id)) throw Error('저장된 네이티브 대화 ID를 선택하세요.');
  validateNativeDatabases(home);
  const index = path.join(home, 'state_5.sqlite');
  if (!fs.lstatSync(index, { throwIfNoEntry: false })) return findUnindexed(home, id);
  const before = owned(home, index);
  const db = new DatabaseSync(index, { enableForeignKeyConstraints: false });
  try {
    db.exec('PRAGMA trusted_schema=OFF; PRAGMA busy_timeout=1500; BEGIN IMMEDIATE');
    validateNativeDatabases(home);
    const now = owned(home, index);
    if (before.dev !== now.dev || before.ino !== now.ino) throw Error('대화 색인 파일이 변경되었습니다.');
    const table = db.prepare("SELECT type FROM pragma_table_list WHERE schema='main' AND name='threads'").get();
    if (table && table.type !== 'table') throw Error('네이티브 대화 색인 형식이 올바르지 않습니다.');
    const row = table && db.prepare(lookup).get(id);
    if (!row) {
      db.exec('ROLLBACK');
      return findUnindexed(home, id);
    }
    if (!['legacy', 'paginated'].includes(row.history_mode)) throw Error('네이티브 대화 기록 형식을 확인할 수 없습니다.');
    const file = checkRollout(home, localRollout(home, row.rollout_path, id), id);
    const newPath = row.rollout_path === path.toNamespacedPath(file) ? row.rollout_path : file;
    const newCwd = row.cwd === cwd ? cwd : path.toNamespacedPath(cwd);
    if (newPath !== row.rollout_path || newCwd !== row.cwd) {
      const args = [newPath, newCwd, id, row.rollout_path, row.cwd, row.history_mode];
      // The pinned schema has timestamp triggers, none on the columns repaired
      // here. Fail closed if a different schema would execute a trigger.
      if (db.prepare('EXPLAIN ' + update).all(...args).some(op => op.opcode === 'Program')) throw Error('예상하지 못한 네이티브 색인 트리거입니다.');
      if (db.prepare(update).run(...args).changes !== 1) throw Error('대화 색인이 변경되어 재개할 수 없습니다.');
    }
    db.exec('COMMIT');
    return file;
  } finally {
    // SQLite rolls back any incomplete transaction when this handle closes.
    db.close();
  }
}

module.exports = { prepareResume, validateNativeDatabases, ensureNativeDirectory };
