'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { prepareResume } = require('../src/native-history.cjs');

const threadId = '01a25304-1827-73d0-a80b-562857ecdeb1';
const otherId = '01a25304-1563-7573-99e7-79ee5b4401d0';

function fixture(t, keepOld = true, archived = false) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mydex-native-history-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const old = path.join(root, 'previous profile', 'engine'), home = path.join(root, 'copied profile', 'engine');
  const cwd = path.join(root, 'connected project'), previousCwd = path.join(root, 'previous project');
  const directory = archived ? 'archived_sessions' : path.join('sessions','2026','12','08');
  fs.mkdirSync(cwd, { recursive: true });
  const relative = id => path.join(directory, 'rollout-2026-12-08T09-18-27-' + id + '.jsonl');
  fs.mkdirSync(path.join(old, directory), { recursive: true });
  const dbName = 'state_5.sqlite', db = new DatabaseSync(path.join(old, dbName));
  try {
    db.exec('CREATE TABLE threads(id TEXT PRIMARY KEY, rollout_path TEXT, cwd TEXT, history_mode TEXT, title TEXT); CREATE TABLE messages(thread_id TEXT, text TEXT)');
    for (const id of [threadId, otherId]) {
      const file = path.join(old, relative(id));
      fs.writeFileSync(file, JSON.stringify({ type:'session_meta', payload:{ id } }) + '\n{"type":"fixture"}\n');
      db.prepare('INSERT INTO threads VALUES(?,?,?,?,?)').run(id, file, previousCwd, 'paginated', id);
      db.prepare('INSERT INTO messages VALUES(?,?)').run(id, 'history ' + id);
    }
  } finally { db.close(); }
  fs.cpSync(old, home, { recursive:true });
  if (!keepOld) fs.renameSync(old, path.join(root, 'disconnected profile'));
  return { home, cwd, file:path.join(home, relative(threadId)), oldFile:path.join(old, relative(threadId)),
    index:path.join(home, dbName), oldIndex:path.join(old, dbName) };
}

function inspect(index, read) {
  const db = new DatabaseSync(index);
  try { return read(db); } finally { db.close(); }
}

for (const keepOld of [true, false]) {
  test('resuming a copied profile repairs only the selected row with the original ' + (keepOld?'present':'inaccessible'), t => {
    const f = fixture(t, keepOld, !keepOld);
    const snapshot = db => ({
      schema:db.prepare('SELECT * FROM sqlite_schema ORDER BY name').all(),
      rows:db.prepare('SELECT * FROM threads ORDER BY id').all(),
      messages:db.prepare('SELECT * FROM messages ORDER BY thread_id').all(),
    });
    const before = inspect(f.index, snapshot), content = fs.readFileSync(f.file);
    for (let i = 0; i < 2; i++) assert.equal(prepareResume(f.home, f.cwd, threadId), f.file);
    const after = inspect(f.index, snapshot);
    assert.deepEqual(after.schema, before.schema);
    assert.deepEqual(after.messages, before.messages);
    for (const row of before.rows) assert.deepEqual({...after.rows.find(v=>v.id===row.id)}, row.id === threadId
      ? {...row, rollout_path:f.file, cwd:path.toNamespacedPath(f.cwd)} : {...row});
    assert.deepEqual(fs.readFileSync(f.file), content);
    if (keepOld) {
      assert.deepEqual(inspect(f.oldIndex, snapshot), before);
      assert.deepEqual(fs.readFileSync(f.oldFile), content);
    }
  });
}

test('rejects mismatched metadata and malformed rollout suffixes before changing the index', t => {
  const f = fixture(t);
  fs.writeFileSync(f.file, JSON.stringify({type:'session_meta',payload:{id:otherId}})+'\n');
  assert.throws(() => prepareResume(f.home, f.cwd, threadId), /session_meta/);
  const read = db => db.prepare('SELECT rollout_path FROM threads WHERE id=?').get(threadId).rollout_path;
  assert.equal(inspect(f.index, read), f.oldFile);
  const invalid = path.join(f.home, 'unexpected', path.basename(f.file));
  inspect(f.index, db => db.prepare('UPDATE threads SET rollout_path=? WHERE id=?').run(invalid, threadId));
  assert.throws(() => prepareResume(f.home, f.cwd, threadId), /경로/);
  assert.equal(inspect(f.index, read), invalid);
});

test('rejects a hardlinked rollout, a junction parent, and linked SQLite main and sidecar files', t => {
  const f = fixture(t);
  fs.unlinkSync(f.file);
  fs.linkSync(f.oldFile, f.file);
  assert.throws(() => prepareResume(f.home, f.cwd, threadId), /일반 파일/);
  fs.unlinkSync(f.file);
  fs.copyFileSync(f.oldFile, f.file);
  const day = path.dirname(f.file), realDay = path.join(f.home, 'saved-day');
  fs.renameSync(day, realDay);
  fs.symlinkSync(realDay, day, process.platform==='win32'?'junction':'dir');
  assert.throws(() => prepareResume(f.home, f.cwd, threadId), /링크/);
  fs.unlinkSync(day);
  fs.renameSync(realDay, day);
  for (const suffix of ['-wal', '-shm', '-journal', '']) {
    const target = f.index + suffix;
    if (!suffix) fs.unlinkSync(target);
    fs.linkSync(f.oldIndex, target);
    assert.throws(() => prepareResume(f.home, f.cwd, threadId), /일반 파일/);
    fs.unlinkSync(target);
  }
});

test('an unexpected update trigger cannot change messages on resume', t => {
  const f = fixture(t);
  inspect(f.index, db => db.exec('CREATE TRIGGER unexpected AFTER UPDATE OF cwd ON threads BEGIN DELETE FROM messages; END'));
  assert.throws(() => prepareResume(f.home, f.cwd, threadId), /트리거/);
  assert.equal(inspect(f.index, db => db.prepare('SELECT count(*) AS n FROM messages').get().n), 2);
});

test('older unindexed sessions require one verified local rollout', t => {
  const f = fixture(t);
  fs.unlinkSync(f.index);
  assert.equal(prepareResume(f.home, f.cwd, threadId), f.file);
  assert.equal(fs.existsSync(f.index), false);
  const archive = path.join(f.home,'archived_sessions');
  fs.mkdirSync(archive);
  fs.copyFileSync(f.file,path.join(archive,path.basename(f.file)));
  assert.throws(() => prepareResume(f.home, f.cwd, threadId), /세션 파일/);
  assert.throws(() => prepareResume(f.home, f.cwd, '../' + threadId), /대화 ID/);
});

test('pinned CLI continues a copied profile while the complete original remains reachable', {
  skip: !process.env.MYDEX_ENGINE_EXE, timeout: 40000,
}, async t => {
  const { on } = require('node:events');
  const { Engine } = require('../src/engine.cjs');
  const { LocalProxy } = require('../src/local-proxy.cjs');
  const { writeEngineConfig } = require('../src/settings.cjs');
  const { createProductResponses } = require('./product-integration-fixture.cjs');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mydex-native-moved-'));
  const server = await createProductResponses();
  const settings = {model:server.model, baseUrl:server.baseUrl, timeoutMs:15000, reasoningSupport:'unverified', reasoningEffort:'default'};
  const proxy = new LocalProxy(settings);
  let engine;
  t.after(async () => {
    await engine?.stop();
    await proxy.stop();
    await server.close();
    fs.rmSync(root, { recursive:true, force:true });
  });
  const baseUrl = await proxy.start();
  const old = path.join(root, 'original data','engine'), home = path.join(root, 'new data','engine');
  const oldCwd = path.join(root, 'original project'), cwd = path.join(root, 'moved project');
  for (const dir of [oldCwd, cwd]) fs.mkdirSync(dir);
  const start = async (profile, project) => {
    writeEngineConfig(profile, {...settings,workspace:project}, baseUrl);
    engine = new Engine({ ...settings, baseUrl, executablePath:process.env.MYDEX_ENGINE_EXE, home:profile, cwd:project });
    await engine.start();
  };
  async function send(id, text) {
    const events = on(engine, 'notification', {signal:AbortSignal.timeout(12000)});
    try {
      await engine.sendTurn({threadId:id, text});
      for await (const [event] of events) {
        if (event.method === 'turn/completed' && event.params.threadId === id) {
          assert.equal(event.params.turn.status, 'completed');
          return;
        }
      }
    } finally { await events.return(); }
  }
  await start(old, oldCwd);
  const {thread} = await engine.startThread();
  const first = 'Remember local fixture marker 3241.', second = 'Continue from the copied profile.';
  await send(thread.id, first);
  await engine.stop();
  const original = inspect(path.join(old,'state_5.sqlite'), db =>
    db.prepare('SELECT rollout_path FROM threads WHERE id=?').get(thread.id).rollout_path);
  const before = fs.readFileSync(original);
  fs.cpSync(old, home, {recursive:true});
  await start(home, cwd);
  const saved = await engine.resumeThread(thread.id);
  assert.equal(saved.thread.id, thread.id);
  assert.equal(saved.thread.cwd, cwd);
  assert.equal(saved.thread.historyMode, 'paginated');
  assert.equal(server.requests.length, 1);
  await send(thread.id, second);
  await engine.stop();
  assert.ok(server.requests.at(-1).user.includes(first));
  assert.ok(server.requests.at(-1).user.includes(second));
  assert.deepEqual(fs.readFileSync(original), before);
  const copied = path.join(home,path.relative(old, original));
  assert.ok(fs.readFileSync(copied, 'utf8').includes(second));
});
