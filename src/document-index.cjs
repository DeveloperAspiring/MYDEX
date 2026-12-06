'use strict';

// Local-only FTS index for a small, explicit set of official documentation.
// Network access is supplied by the caller so it inherits the application's URL policy.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');

const FILE = 'documents.sqlite';
const MAX_PAGES_PER_REFRESH = 24;
const MAX_DOCS_PER_COLLECTION = 500;
const MAX_DISCOVERED_LINKS = 5000;
const MAX_BODY = 220_000;
const MAX_RESULTS = 20;
const MIN_HOST_DELAY_MS = 1000;
const COLLECTIONS = Object.freeze({
  node: { label: 'Node.js API', origin: 'https://nodejs.org', prefix: '/api/', seeds: ['https://nodejs.org/api/fs.html','https://nodejs.org/api/path.html','https://nodejs.org/api/http.html','https://nodejs.org/api/stream.html'], language: 'en', version: 'current' },
  mdn: { label: 'MDN Web API', origin: 'https://developer.mozilla.org', prefix: '/en-US/docs/Web/API', seeds: ['https://developer.mozilla.org/en-US/docs/Web/API/Fetch_API/Using_Fetch','https://developer.mozilla.org/en-US/docs/Web/API/AbortSignal','https://developer.mozilla.org/en-US/docs/Web/API/URL','https://developer.mozilla.org/en-US/docs/Web/API/Document'], language: 'en', version: 'current' },
  python: { label: 'Python library', origin: 'https://docs.python.org', prefix: '/3/library/', seeds: ['https://docs.python.org/3/library/pathlib.html','https://docs.python.org/3/library/asyncio-task.html','https://docs.python.org/3/library/json.html','https://docs.python.org/3/library/collections.html'], language: 'en', version: '3' },
});

function error(message, code) { return Object.assign(new Error(message), { code }); }
function checkedCollections(values) {
  if (values === undefined) return Object.keys(COLLECTIONS);
  if (!Array.isArray(values) || values.length > 3 || values.some(v => typeof v !== 'string' || !COLLECTIONS[v])) throw error('Choose only the registered official documentation collections.', 'DOCUMENT_COLLECTION_INVALID');
  return [...new Set(values)];
}
function dbPath(root) {
  if (typeof root !== 'string' || !path.isAbsolute(root)) throw error('A local absolute data root is required.', 'DOCUMENT_ROOT_INVALID');
  fs.mkdirSync(root, { recursive: true });
  return path.join(root, FILE);
}
function openDb(root) {
  const db = new DatabaseSync(dbPath(root));
  db.exec(`PRAGMA journal_mode=WAL;
    PRAGMA busy_timeout=5000;
    CREATE TABLE IF NOT EXISTS collections(id TEXT PRIMARY KEY,label TEXT NOT NULL,origin TEXT NOT NULL,prefix TEXT NOT NULL,language TEXT NOT NULL,version TEXT NOT NULL,last_crawl TEXT);
    CREATE TABLE IF NOT EXISTS documents(id INTEGER PRIMARY KEY,url TEXT UNIQUE NOT NULL,collection TEXT NOT NULL REFERENCES collections(id),title TEXT NOT NULL,body TEXT NOT NULL,hash TEXT NOT NULL,etag TEXT,last_modified TEXT,checked_at TEXT NOT NULL,active INTEGER NOT NULL DEFAULT 1);
    CREATE VIRTUAL TABLE IF NOT EXISTS document_fts USING fts5(title,heading,identifiers,body,ko);
    CREATE TABLE IF NOT EXISTS sections(section_id INTEGER PRIMARY KEY,docid INTEGER NOT NULL REFERENCES documents(id) ON DELETE CASCADE,anchor TEXT NOT NULL,title TEXT NOT NULL,body TEXT NOT NULL);
    CREATE INDEX IF NOT EXISTS sections_docid ON sections(docid);
    CREATE TABLE IF NOT EXISTS discovered_links(collection TEXT NOT NULL,source_url TEXT NOT NULL,target_url TEXT NOT NULL,PRIMARY KEY(collection,source_url,target_url));
    CREATE TABLE IF NOT EXISTS index_meta(key TEXT PRIMARY KEY,value TEXT NOT NULL);`);
  const insert = db.prepare('INSERT INTO collections(id,label,origin,prefix,language,version) VALUES(?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET label=excluded.label,origin=excluded.origin,prefix=excluded.prefix,language=excluded.language,version=excluded.version');
  for (const [id, c] of Object.entries(COLLECTIONS)) insert.run(id, c.label, c.origin, c.prefix, c.language, c.version);
  return db;
}
function normalize(s) { return String(s ?? '').normalize('NFKC').toLocaleLowerCase('ko').replace(/[\u200b-\u200f\ufeff]/g, ''); }
const KO_PARTICLES=['으로부터','에서부터','에게서','께서','으로','에서','에게','한테','부터','까지','처럼','보다','은','는','이','가','을','를','의','에','와','과','도','만','로','랑','하고'];
function koreanStem(word) {
  const chars=[...word];
  for(const particle of KO_PARTICLES){const suffix=[...particle];if(chars.length>=suffix.length+2&&suffix.every((ch,i)=>chars[chars.length-suffix.length+i]===ch))return chars.slice(0,-suffix.length).join('');}
  return word;
}
function grams(s) {
  const out = [];
  for (const word of normalize(s).split(/[^\p{L}\p{N}_]+/u).filter(Boolean)) {
    if (/\p{Script=Hangul}/u.test(word)) {
      const chars = [...koreanStem(word)];
      if (chars.length === 1) out.push(word);
      for (let i = 0; i < chars.length - 1; i++) out.push(chars[i] + chars[i + 1]);
    }
  }
  return out.join(' ');
}
function tokens(s) { return normalize(s).match(/[\p{L}\p{N}_]+/gu) || []; }
function identifierTerms(s) {
  const source=String(s??'');
  const matches=[...(source.match(/[A-Za-z_$][A-Za-z0-9_$]*(?:\.[A-Za-z_$][A-Za-z0-9_$]*)+/g)||[]),...(source.match(/\b[A-Za-z_$][A-Za-z0-9_$]*_[A-Za-z0-9_$]+\b/g)||[]),...(source.match(/\b[a-z][A-Za-z0-9_$]*[A-Z][A-Za-z0-9_$]*\b/g)||[])];
  const parts=[];
  for(const value of matches){
    const expanded=value.replace(/([a-z0-9])([A-Z])/g,'$1 $2').replace(/([A-Z])([A-Z][a-z])/g,'$1 $2');
    parts.push(...expanded.split(/[^A-Za-z0-9_$]+/).filter(Boolean));
  }
  return [...new Set(parts)].join(' ');
}
const TERM_ALIASES = [
  [/파일\s*읽기|파일을\s*읽기/, 'read file fs'], [/취소|중단|중단\s*신호/, 'abort cancellation signal'],
  [/파일\s*시스템/, 'filesystem fs'], [/비동기/, 'async asynchronous'],
  [/시간\s*초과|타임\s*아웃/, 'timeout deadline'], [/환경\s*변수/, 'environment variable env'],
  [/문자\s*열|문자열/, 'string text'], [/버퍼/, 'buffer'], [/스트림|데이터\s*흐름/, 'stream pipe'],
  [/네트워크|통신/, 'network socket http fetch'], [/요청/, 'request'], [/응답/, 'response'],
  [/파일|파일\s*입출력/, 'file filesystem fs pathlib'], [/디렉터리|디렉토리|폴더/, 'directory dir'],
  [/경로/, 'path pathlib'], [/읽(?:기|는|고|은|어|으면|으려면)?/, 'read readfile readline'],
  [/쓰(?:기|는|고|면)?/, 'write writefile writetext'], [/열(?:기|고|면)?/, 'open'], [/닫(?:기|고|면)?/, 'close'],
  [/동시성|병렬|비동기|작업\s*그룹/, 'concurrency parallel async task taskgroup promise'],
  [/오류|에러|예외/, 'error exception failure'], [/대기|기다리/, 'wait await sleep'],
  [/가져오(?:기|고|면)?|불러오(?:기|고|면)?/, 'fetch import load'], [/전송|보내기/, 'send transmit request'],
  [/데이터/, 'data'], [/객체/, 'object'], [/배열|목록|리스트/, 'array list collection'],
  [/변환|직렬화|역직렬화/, 'convert parse serialize deserialize'], [/캐시/, 'cache'], [/권한|접근\s*권한/, 'permission access mode'],
  [/서버/, 'server'], [/주소|URL/, 'url'], [/테스트|검증/, 'test validate'], [/이벤트/, 'event'],
  [/버전/, 'version'], [/생성/, 'create construct'], [/삭제|제거/, 'delete remove unlink'],
];
function expandQuery(query) {
  let expanded = query.replace(/(?:^|\s)site:[^\s]+/gi, ' ');
  const korean=normalize(expanded);
  for (const [pattern, replacement] of TERM_ALIASES) if (pattern.test(korean)) expanded += ` ${replacement}`;
  return expanded.trim();
}
function queryMatch(query) {
  const words = tokens(query).filter(w => w.length > 1 || /^\d+$/.test(w));
  const hangul = grams(query).split(/\s+/).filter(Boolean);
  const terms = [...new Set([...words, ...hangul])].slice(0, 48);
  const identifiers = [...String(query).matchAll(/[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)+/g)].map(m => tokens(m[0]).join(' ')).filter(Boolean);
  return [...new Set([...identifiers.map(id => `"${id}"`), ...terms.map(t => `"${t.replaceAll('"', '""')}"`)])].join(' OR ');
}
function safeUrl(value, collection, base) {
  try {
    const u = new URL(value, base);
    const c = COLLECTIONS[collection];
    if (u.protocol !== 'https:' || u.origin !== c.origin || !(u.pathname === c.prefix || u.pathname.startsWith(c.prefix.endsWith('/') ? c.prefix : `${c.prefix}/`)) || u.username || u.password) return null;
    u.hash = '';
    for (const key of [...u.searchParams.keys()]) if (!['view', 'highlight'].includes(key)) u.searchParams.delete(key);
    return u.href;
  } catch { return null; }
}
function extractPage(raw, cheerio, url, collection) {
  const $ = cheerio.load(raw);
  const title = $('h1').first().text().trim() || $('title').first().text().trim() || url;
  $('script,style,noscript,template,svg,nav,footer,header,aside,form,.prev-next,.breadcrumbs,.api_metadata').remove();
  const main = $('main').first().length ? $('main').first() : $('[role="main"]').first().length ? $('[role="main"]').first() : $('body');
  const sections = [];
  let current = { anchor: '', title, body: '' };
  const add = () => { current.body = current.body.replace(/\s+/g, ' ').trim().slice(0, 16_000); if (current.body) sections.push(current); };
  main.find(collection === 'python' ? 'h1,h2,h3,h4,h5,dt,p,li,pre,dd,table' : 'h1,h2,h3,h4,h5,p,li,pre,dd,table').each((_i, el) => {
    const node = $(el), tag = (el.tagName || '').toLowerCase(), text = node.text().replace(/\s+/g, ' ').trim();
    if (!text) return;
    if (/^h[1-5]$/.test(tag) || tag === 'dt') { add(); const mark = node.find('a.mark').first().attr('href')?.replace(/^#/, ''); const anchor = mark || node.attr('id') || node.find('[id]').first().attr('id') || ''; current = { anchor, title: text, body: '' }; }
    else current.body += `${current.body ? ' ' : ''}${text}`;
  });
  add();
  if (!sections.length) sections.push({ anchor: '', title, body: main.text().replace(/\s+/g, ' ').trim().slice(0, 16_000) });
  const body = sections.map(s => `${s.title} ${s.body}`).join('\n').slice(0, MAX_BODY);
  const links = [];
  main.find('a[href]').each((_i, el) => { if (links.length < 1000) { const href = safeUrl($(el).attr('href'), collection, url); if (href) links.push(href); } });
  return { title: title.slice(0, 500), body, sections, links: [...new Set(links)] };
}
function decodeResponse(response) {
  const headers = response.headers || {};
  return new TextDecoder(/charset\s*=\s*([^;\s]+)/i.exec(headers['content-type'] || '')?.[1] || 'utf-8').decode(response.body);
}
function robotsAllows(txt, urlPath) {
  const groups = [];
  let agents = [], rules = [];
  const flush = () => { if (agents.length) groups.push({ agents, rules }); agents = []; rules = []; };
  for (const line of String(txt).split(/\r?\n/)) {
    const clean = line.split('#')[0].trim(); if (!clean) continue;
    const m = /^([^:]+):\s*(.*)$/.exec(clean); if (!m) continue;
    const key = m[1].toLowerCase(), val = m[2].trim();
    if (key === 'user-agent') { if (rules.length) flush(); agents.push(val.toLowerCase()); }
    else if ((key === 'allow' || key === 'disallow') && agents.length && val) rules.push({ allow: key === 'allow', path: val });
  }
  flush();
  const named = groups.filter(g => g.agents.includes('mydex'));
  const applicable = named.length ? named : groups.filter(g => g.agents.includes('*'));
  const matches = applicable.flatMap(g => g.rules).filter(r => {
    const pattern = r.path.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replaceAll('*', '.*').replace(/\\\$$/, '$');
    return new RegExp(`^${pattern}`).test(urlPath);
  }).sort((a,b) => b.path.replace(/[*$]/g, '').length - a.path.replace(/[*$]/g, '').length);
  return !matches.length || matches[0].allow;
}
async function acquireLock(file, signal) {
  const lock = `${file}.refresh.lock`, end = Date.now() + 7000;
  while (true) {
    signal?.throwIfAborted();
    try { const fd = fs.openSync(lock, 'wx', 0o600); fs.writeFileSync(fd, `${process.pid} ${Date.now()}`); return () => { try { fs.closeSync(fd); } catch {} try { fs.unlinkSync(lock); } catch {} }; }
    catch (e) { if (e.code !== 'EEXIST') throw e; }
    try { if (Date.now() - fs.statSync(lock).mtimeMs > 4 * 60_000) fs.unlinkSync(lock); } catch {}
    if (Date.now() > end) throw error('Another document refresh is active.', 'DOCUMENT_REFRESH_BUSY');
    await new Promise((resolve, reject) => { const t = setTimeout(resolve, 200); signal?.addEventListener('abort', () => { clearTimeout(t); reject(signal.reason || error('Aborted.', 'DOCUMENT_ABORTED')); }, { once: true }); });
  }
}

async function refreshDocuments({ root, collections, request, cheerio, signal } = {}) {
  const selected = checkedCollections(collections);
  if (typeof request !== 'function' || !cheerio?.load) throw error('A policy-safe request function and cheerio parser are required.', 'DOCUMENT_DEPENDENCY_MISSING');
  const file = dbPath(root), unlock = await acquireLock(file, signal); let db;
  try { db = openDb(root); } catch (e) { unlock(); throw e; }
  const stats = { checked: 0, indexed: 0, unchanged: 0, removed: 0, errors: [] }, lastHostRequest = new Map(), robots = new Map();
  const saveCollectionStatus=(collection,from)=>db.prepare('INSERT INTO index_meta(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').run(`result:${collection}`,JSON.stringify({checked:stats.checked-from.checked,indexed:stats.indexed-from.indexed,unchanged:stats.unchanged-from.unchanged,removed:stats.removed-from.removed,errors:stats.errors.slice(from.errors)}));
  async function get(url, collection, conditional = {}) {
    signal?.throwIfAborted();
    const c = COLLECTIONS[collection], u = new URL(url);
    if (u.origin !== c.origin || !(u.pathname === '/robots.txt' || u.pathname === c.prefix || u.pathname.startsWith(c.prefix.endsWith('/') ? c.prefix : `${c.prefix}/`))) throw error('URL escaped the registered documentation scope.', 'DOCUMENT_URL_BLOCKED');
    let target = url;
    for (let hop = 0; hop <= 5; hop++) {
      const current = new URL(target), last = lastHostRequest.get(current.host) || 0, wait = MIN_HOST_DELAY_MS - (Date.now() - last);
      if (current.pathname !== '/robots.txt') {
        const rules = robots.get(current.origin);
        if (rules === null || rules === undefined || !robotsAllows(rules, current.pathname)) throw error('Robots policy blocks this documentation path.', 'ROBOTS_DISALLOW');
      }
      if (wait > 0) await new Promise((resolve, reject) => { const t = setTimeout(resolve, wait); signal?.addEventListener('abort', () => { clearTimeout(t); reject(signal.reason || error('Aborted.', 'DOCUMENT_ABORTED')); }, { once: true }); });
      signal?.throwIfAborted(); lastHostRequest.set(current.host, Date.now());
      const hopSignal = AbortSignal.any([...(signal ? [signal] : []), AbortSignal.timeout(15_000)]);
      const response = await request(target, { signal: hopSignal, followRedirects: false, headers: { accept: 'text/html,application/xhtml+xml', ...conditional } });
      if (![301,302,303,307,308].includes(response.status) || !response.headers?.location) return response;
      const next = safeUrl(response.headers.location, collection, target);
      if (!next) throw error('Redirect left the registered documentation collection.', 'DOCUMENT_URL_BLOCKED');
      target = next;
    }
    throw error('Too many documentation redirects.', 'DOCUMENT_REDIRECT_LIMIT');
  }
  async function robotsFor(collection) {
    const c = COLLECTIONS[collection]; if (robots.has(c.origin)) return robots.get(c.origin);
    try { const r = await get(`${c.origin}/robots.txt`, collection); const rules = r.status === 404 ? '' : r.status >= 200 && r.status < 300 ? decodeResponse(r) : null; robots.set(c.origin, rules); }
    catch (e) { signal?.throwIfAborted(); robots.set(c.origin, null); }
    return robots.get(c.origin);
  }
  try {
    const docSelect = db.prepare('SELECT * FROM documents WHERE url=?');
    const docUpsert = db.prepare(`INSERT INTO documents(url,collection,title,body,hash,etag,last_modified,checked_at,active) VALUES(?,?,?,?,?,?,?,?,1)
      ON CONFLICT(url) DO UPDATE SET collection=excluded.collection,title=excluded.title,body=excluded.body,hash=excluded.hash,etag=excluded.etag,last_modified=excluded.last_modified,checked_at=excluded.checked_at,active=1`);
    const deleteFts = db.prepare('DELETE FROM document_fts WHERE rowid=?');
    const insertFts = db.prepare('INSERT INTO document_fts(rowid,title,heading,identifiers,body,ko) VALUES(?,?,?,?,?,?)');
    const sectionDelete = db.prepare('DELETE FROM sections WHERE docid=?'), sectionInsert = db.prepare('INSERT INTO sections(docid,anchor,title,body) VALUES(?,?,?,?)');
    for (const collection of selected) {
      const before={checked:stats.checked,indexed:stats.indexed,unchanged:stats.unchanged,removed:stats.removed,errors:stats.errors.length};
      signal?.throwIfAborted();
      const c = COLLECTIONS[collection], robotsTxt = await robotsFor(collection);
      if (robotsTxt === null) { stats.errors.push({ collection, code: 'ROBOTS_UNAVAILABLE' }); saveCollectionStatus(collection,before); continue; }
      const discovered = db.prepare('SELECT target_url FROM discovered_links WHERE collection=? ORDER BY target_url').all(collection).map(r => r.target_url);
      const allUrls = [...new Set([...c.seeds, ...discovered])];
      const cursorKey = `cursor:${collection}`, cursor = Number(db.prepare('SELECT value FROM index_meta WHERE key=?').get(cursorKey)?.value || 0) % Math.max(1, allUrls.length);
      const q = [...allUrls.slice(cursor), ...allUrls.slice(0, cursor)], pending = new Set(q), seen = new Set(); let pages = 0, attempts = 0;
      let linkCount=Number(db.prepare('SELECT count(*) AS n FROM discovered_links WHERE collection=?').get(collection).n);
      while (q.length && pages < MAX_PAGES_PER_REFRESH && attempts < MAX_PAGES_PER_REFRESH * 4) {
        signal?.throwIfAborted(); const url = q.shift(); pending.delete(url); if (seen.has(url)) continue; seen.add(url);
        attempts++;
        const targetPath = new URL(url).pathname;
        if (!robotsAllows(robotsTxt, targetPath)) { stats.errors.push({ url, code: 'ROBOTS_DISALLOW' }); continue; }
        pages++;
        const prior = docSelect.get(url);
        try {
          if(!prior&&Number(db.prepare('SELECT count(*) AS n FROM documents WHERE collection=?').get(collection).n)>=MAX_DOCS_PER_COLLECTION){stats.errors.push({url,code:'DOCUMENT_COLLECTION_LIMIT'});continue;}
          stats.checked++;
          const headers = {}; if (prior?.etag) headers['if-none-match'] = prior.etag; if (prior?.last_modified) headers['if-modified-since'] = prior.last_modified;
          const response = await get(url, collection, headers);
          const now = new Date().toISOString();
          if (response.status === 304 && prior) { db.prepare('UPDATE documents SET checked_at=?,active=1 WHERE id=?').run(now, prior.id); stats.unchanged++; continue; }
          if (response.status === 404 || response.status === 410) { if (prior) { db.prepare('UPDATE documents SET active=0,checked_at=? WHERE id=?').run(now, prior.id); stats.removed++; } continue; }
          if (response.status < 200 || response.status >= 300) { stats.errors.push({ url, code: `DOCUMENT_HTTP_${response.status}` }); continue; }
          if (!/html|xhtml/i.test(response.headers?.['content-type'] || 'text/html')) { stats.errors.push({ url, code: 'DOCUMENT_UNSUPPORTED_CONTENT' }); continue; }
          const parsed = extractPage(decodeResponse(response), cheerio, url, collection), hash = crypto.createHash('sha256').update(`${parsed.title}\n${parsed.body}`).digest('hex');
          if(prior&&prior.hash===hash){db.prepare('UPDATE documents SET checked_at=?,etag=?,last_modified=?,active=1 WHERE id=?').run(now,response.headers?.etag||prior.etag,response.headers?.['last-modified']||prior.last_modified,prior.id);stats.unchanged++;continue;}
          db.exec('BEGIN IMMEDIATE');
          try {
            docUpsert.run(url, collection, parsed.title, parsed.body, hash, response.headers?.etag || null, response.headers?.['last-modified'] || null, now);
            const doc = docSelect.get(url); for (const section of db.prepare('SELECT section_id FROM sections WHERE docid=?').all(doc.id)) deleteFts.run(section.section_id);
            sectionDelete.run(doc.id);
            for (const section of parsed.sections) {
              const inserted = sectionInsert.run(doc.id, section.anchor, section.title, section.body), sectionId = Number(inserted.lastInsertRowid);
              insertFts.run(sectionId, section.title, section.title, `${section.anchor} ${identifierTerms(`${section.title} ${section.anchor} ${section.body}`)}`, section.body, grams(`${section.title} ${section.anchor} ${section.body}`));
            }
            const addLink = db.prepare('INSERT OR IGNORE INTO discovered_links(collection,source_url,target_url) VALUES(?,?,?)');
            for (const link of parsed.links) {
              if(linkCount<MAX_DISCOVERED_LINKS){const inserted=addLink.run(collection,url,link);if(inserted.changes)linkCount++;}
              if (!seen.has(link) && !pending.has(link) && q.length < 200) { q.push(link); pending.add(link); }
            }
            db.exec('COMMIT'); stats.indexed++;
          } catch (e) { db.exec('ROLLBACK'); throw e; }
        } catch (e) { signal?.throwIfAborted(); stats.errors.push({ url, code: e.code || 'DOCUMENT_FETCH_FAILED' }); }
      }
      const nextCursor = (cursor + Math.max(pages, 1)) % Math.max(1, allUrls.length);
      db.prepare('INSERT INTO index_meta(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').run(cursorKey, String(nextCursor));
      db.prepare('UPDATE collections SET last_crawl=? WHERE id=?').run(new Date().toISOString(), collection);
      saveCollectionStatus(collection,before);
    }
    return { ...stats, refreshedAt: new Date().toISOString() };
  } finally { db.close(); unlock(); }
}

function searchDocuments({ root, query, collections } = {}) {
  const selected = checkedCollections(collections);
  if (typeof query !== 'string' || !query.trim() || query.length > 512) throw error('A nonempty query up to 512 characters is required.', 'DOCUMENT_QUERY_INVALID');
  const db = openDb(root);
  try {
    const count = db.prepare(`SELECT count(*) AS n FROM documents WHERE active=1 AND collection IN (${selected.map(() => '?').join(',') || "'none'"})`).get(...selected).n;
    if (!count) throw error('The selected documentation index is not ready. Refresh it first.', 'DOCUMENT_INDEX_NOT_READY');
    const site = /(?:^|\s)site:([a-z0-9.-]+)/i.exec(query)?.[1]?.toLowerCase();
    const effectiveQuery = expandQuery(query), match = queryMatch(effectiveQuery); if (!match) return [];
    const identifiers=[...String(query).matchAll(/[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)+/g)].map(m=>m[0].toLowerCase());
    const exactBoost=identifiers.map(()=>'(CASE WHEN lower(s.title) LIKE ? THEN 100 ELSE 0 END)').join(' + ')||'0';
    const rows = db.prepare(`SELECT d.id,d.title AS doc_title,d.url,d.checked_at,s.anchor,s.title,s.body,bm25(document_fts,8.0,5.0,4.0,1.0,1.2) AS rank,
      (${exactBoost}) AS semantic_boost
      FROM document_fts JOIN sections s ON s.section_id=document_fts.rowid JOIN documents d ON d.id=s.docid
      WHERE document_fts MATCH ? AND d.active=1 AND d.collection IN (${selected.map(() => '?').join(',')})
      ${site ? 'AND lower(d.url) LIKE ?' : ''}
      ORDER BY semantic_boost DESC,rank LIMIT ?`).all(...[
        ...identifiers.map(id=>`%${id}%`),match,...selected,...(site?[`%://${site}/%`]:[]),MAX_RESULTS,
      ]);
    return rows.map(row => {
      const title = row.title && row.title !== row.doc_title ? `${row.doc_title} — ${row.title}` : row.doc_title;
      return { title, url: row.anchor ? `${row.url}#${encodeURIComponent(row.anchor)}` : row.url, snippet: makeSnippet(row.body || row.title, effectiveQuery), indexedAt: row.checked_at };
    });
  } catch (e) {
    if (/no such table|no such column|malformed database/i.test(e.message)) throw error('The documentation index is not ready. Refresh it first.', 'DOCUMENT_INDEX_NOT_READY');
    throw e;
  } finally { db.close(); }
}
function makeSnippet(text, query) {
  const value = String(text || '').replace(/\s+/g, ' ').trim(); if (value.length <= 320) return value;
  const lower = normalize(value), original = tokens(query), preferred = /취소|중단|abort|cancellation|cancel/i.test(query) ? ['abort','signal','cancellation','cancel',...original] : original;
  const needles = [...new Set(preferred)].sort((a,b) => preferred.indexOf(a)-preferred.indexOf(b)||b.length-a.length), at = Math.max(0, needles.map(t => lower.indexOf(t)).find(i => i >= 0) ?? 0);
  const start = Math.max(0, at - 90), end = Math.min(value.length, start + 320);
  return `${start ? '…' : ''}${value.slice(start,end)}${end < value.length ? '…' : ''}`;
}
function indexStatus({ root, collections } = {}) {
  const selected = checkedCollections(collections), db = openDb(root);
  try {
    return selected.map(id => {
      const c = COLLECTIONS[id], row = db.prepare('SELECT last_crawl FROM collections WHERE id=?').get(id), count = db.prepare('SELECT count(*) AS n FROM documents WHERE collection=? AND active=1').get(id).n;
      let lastResult=null;try{const raw=db.prepare('SELECT value FROM index_meta WHERE key=?').get(`result:${id}`)?.value;lastResult=raw?JSON.parse(raw):null;}catch{}
      return { id, label: c.label, language: c.language, version: c.version, documents: count, indexed: count > 0, lastCrawl: row?.last_crawl || null, lastResult };
    });
  } finally { db.close(); }
}

module.exports = { COLLECTIONS, searchDocuments, refreshDocuments, indexStatus };
