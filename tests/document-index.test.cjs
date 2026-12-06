'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { createRequire } = require('node:module');
const { COLLECTIONS, indexStatus, refreshDocuments, searchDocuments } = require('../src/document-index.cjs');

const runtimeModules = path.join(process.env.MYDEX_WEB_RUNTIME_DIR || path.resolve(__dirname,'../.build/inputs/web'),'node_modules');
const cheerio = createRequire(path.join(runtimeModules, '_mydex-test.cjs'))('cheerio');
const nodeFs = 'https://nodejs.org/api/fs.html';
const robotsUrl = 'https://nodejs.org/robots.txt';
const nodeSeeds = COLLECTIONS.node.seeds;
const readFileAnchor = 'fsreadfilepath-options-callback';
const fsPage = `<!doctype html><title>File system | Node.js</title>
<main><h1>File system</h1><nav>Unindexed navigation canary</nav>
<h3>Callback API</h3>
<h4><code>fs.readFile(path[, options], callback)</code><a class="mark" href="#${readFileAnchor}">#</a></h4>
<span id="${readFileAnchor}"></span>
<p>AbortSignal allows canceling an ongoing read operation. Aborting a readFile request stops internal buffering.</p>
<h4 id="fsreadfilesyncpath-options"><code>fs.readFileSync(path[, options])</code></h4>
<p>Synchronously reads the entire contents of a file and returns its text or bytes.</p>
</main>`;

function rootFor(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mydex-document-test-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return root;
}

function response(url, status, body = '', headers = {}) {
  return { url, status, headers: { 'content-type': 'text/html; charset=utf-8', ...headers }, body: Buffer.from(body) };
}

test('official HTML indexes the correctly anchored API section and returns a verbatim snippet', { timeout: 10000 }, async t => {
  const root = rootFor(t);
  assert.equal(indexStatus({ root, collections: ['node'] })[0].documents, 0);
  assert.throws(() => searchDocuments({ root, query: 'fs.readFile', collections: ['node'] }), { code: 'DOCUMENT_INDEX_NOT_READY' });

  const requests = [];
  const refreshed = await refreshDocuments({
    root, collections: ['node'], cheerio,
    async request(url) {
      requests.push(url);
      if (url === nodeFs) return response(url, 200, fsPage);
      assert.ok([robotsUrl, ...nodeSeeds].includes(url), `Unexpected source ${url}`);
      return response(url, 404);
    },
  });
  assert.equal(refreshed.indexed, 1);
  assert.equal(refreshed.errors.length, 0);
  assert.deepEqual(requests, [robotsUrl, ...nodeSeeds]);

  const matches = searchDocuments({ root, query: 'site:nodejs.org fs.readFile 취소', collections: ['node'] });
  assert.equal(matches[0].url, `${nodeFs}#${readFileAnchor}`);
  assert.match(matches[0].title, /readFile/);
  assert.match(matches[0].snippet, /AbortSignal allows canceling an ongoing read operation\./);
  assert.doesNotMatch(matches[0].snippet, /Synchronously reads|Unindexed navigation canary/);
  assert.ok(Number.isFinite(Date.parse(matches[0].indexedAt)));
  assert.deepEqual(searchDocuments({ root, query: 'neverindexedcanary934782', collections: ['node'] }), []);
  assert.deepEqual(searchDocuments({ root, query: 'site:other.example fs.readFile', collections: ['node'] }), []);
  assert.throws(() => searchDocuments({ root, query: 'fs.readFile', collections: ['python'] }), { code: 'DOCUMENT_INDEX_NOT_READY' });
});

test('refresh sends cached validators, preserves the prior index on upstream failure, and removes a confirmed 404', { timeout: 30000 }, async t => {
  const root = rootFor(t);
  const lastModified = 'Tue, 01 Dec 2026 12:00:00 GMT';
  let status = 200;
  let etag = '"fs-v1"';
  let priorEtag;
  let page = fsPage;
  const refresh = () => refreshDocuments({
    root, collections: ['node'], cheerio,
    async request(url, { headers }) {
      if (url !== nodeFs) return response(url, 404);
      if (priorEtag) {
        assert.equal(headers['if-none-match'], priorEtag);
        assert.equal(headers['if-modified-since'], lastModified);
      }
      return response(url, status, status === 200 ? page : '', { etag, 'last-modified': lastModified });
    },
  });
  const search = () => searchDocuments({ root, query: 'fs.readFile', collections: ['node'] });
  assert.equal((await refresh()).indexed, 1);
  const original = search()[0];

  priorEtag = etag;
  status = 304;
  assert.equal((await refresh()).unchanged, 1);
  assert.equal(search()[0].url, original.url);
  assert.equal(search()[0].snippet, original.snippet);

  status = 200;
  etag = '"fs-v2"';
  page = fsPage.replace('stops internal buffering', 'releases local buffering resources');
  assert.equal((await refresh()).indexed, 1);
  const updated = search()[0];
  assert.equal(updated.url, original.url);
  assert.match(updated.snippet, /releases local buffering resources/);
  assert.equal(search().filter(row => row.url === original.url).length, 1);

  priorEtag = etag;
  status = 503;
  const upstreamFailure = await refresh();
  assert.equal(upstreamFailure.indexed, 0);
  assert.equal(upstreamFailure.errors.length, 1);
  assert.equal(search()[0].snippet, updated.snippet);
  status = 404;
  assert.equal((await refresh()).removed, 1);
  assert.equal(indexStatus({ root, collections: ['node'] })[0].documents, 0);
});

test('refresh honors robots rules on discovered paths and never requests links outside its source scope', { timeout: 10000 }, async t => {
  const root = rootFor(t);
  const seen = [];
  const html = fsPage.replace('</main>', `<p>
    <a href="/api/private-test-doc.html">Disallowed</a>
    <a href="https://example.com/external.html">Other origin</a>
    <a href="http://127.0.0.1:1/private">Private address</a>
    <a href="/learn/other.html">Other path</a>
    </p></main>`);
  const result = await refreshDocuments({
    root, collections: ['node'], cheerio,
    async request(url) {
      seen.push(url);
      if (url === robotsUrl) {
        return response(url, 200, 'User-agent: *\nDisallow: /api/private-test-doc.html\n', { 'content-type': 'text/plain' });
      }
      return response(url, url === nodeFs ? 200 : 404, html);
    },
  });
  assert.equal(result.indexed, 1);
  assert.deepEqual(seen, [robotsUrl, ...nodeSeeds]);
});

test('refresh does not contact redirects to a robots-disallowed path or an off-collection origin', { timeout: 10000 }, async t => {
  const root = rootFor(t);
  const seen = [];
  const deniedPath = '/api/private-test-doc.html';
  const result = await refreshDocuments({
    root, collections: ['node'], cheerio,
    async request(url, options) {
      seen.push(url);
      assert.equal(options.followRedirects, false);
      if (url === robotsUrl) return response(url, 200, `User-agent: *\nDisallow: ${deniedPath}\n`, { 'content-type': 'text/plain' });
      if (url === nodeFs) return response(url, 302, '', { location: deniedPath });
      if (url === 'https://nodejs.org/api/path.html') return response(url, 302, '', { location: 'https://example.invalid/off-collection' });
      return response(url, 404);
    },
  });
  assert.equal(result.indexed, 0);
  assert.equal(result.errors.length, 2);
  assert.deepEqual(seen, [robotsUrl, ...nodeSeeds]);
});

test('refresh honors cancellation and a subsequent refresh can acquire its index lock', { timeout: 10000 }, async t => {
  const root = rootFor(t);
  const abort = new AbortController();
  const cancellation = new Error('document refresh test cancellation');
  let started;
  const requested = new Promise(resolve => { started = resolve; });
  const interrupted = refreshDocuments({
    root, collections: ['node'], cheerio, signal: abort.signal,
    request(_url, { signal }) {
      started();
      return new Promise((resolve, reject) => {
        signal.addEventListener('abort', () => reject(signal.reason), { once: true });
      });
    },
  });
  await requested;
  abort.abort(cancellation);
  await assert.rejects(interrupted, error => error === cancellation);
  const resumed = await refreshDocuments({
    root, collections: ['node'], cheerio,
    async request(url) { return url === nodeFs ? response(url, 200, fsPage) : response(url, 404); },
  });
  assert.equal(resumed.indexed, 1);
});
