'use strict';

const assert = require('node:assert/strict');
const path = require('node:path');
const test = require('node:test');
const { WebService } = require('../src/web-tools.cjs');

const runtimeModules = path.join(process.env.MYDEX_WEB_RUNTIME_DIR || path.resolve(__dirname,'../.build/inputs/web'),'node_modules');

function createWeb(t, request) {
  const web = new WebService({ enabled: true, browserEnabled: false, provider: 'auto', runtimeModules });
  web.request = request;
  t.after(() => web.close());
  return web;
}

function lite(url, targets, status = 200) {
  const doc = targets.map(([title, link]) => `
    <tr><td><a class="result-link" href="${link}">${title}</a></td></tr>
    <tr><td class="result-snippet">Source text for ${title}.</td></tr>`).join('');
  return { url, status, headers: { 'content-type': 'text/html; charset=utf-8' }, body: Buffer.from(`<table>${doc}</table>`) };
}

test('existing auto provider gives later successful queries room before filling five deduplicated result slots', async t => {
  const q1 = 'node read';
  const q2 = 'python read';
  const q3 = 'web api read';
  const a = Array.from({ length: 6 }, (_, i) => [`Node ${i}`, `https://nodejs.org/api/fs.html?result=${i}`]);
  const b = ['Python', 'https://docs.python.org/3/library/pathlib.html'];
  const c = ['MDN', 'https://developer.mozilla.org/en-US/docs/Web/API/ReadableStream'];
  const byQuery = new Map([[q1, a], [q2, [a[0], b]], [q3, [c]]]);
  const requests = [];
  const web = createWeb(t, async value => {
    const url = new URL(value);
    requests.push(url.hostname);
    return lite(value, byQuery.get(url.searchParams.get('q')));
  });
  const result = await web.call('web_search', { queries: [q1, q2, q3] });
  assert.equal(result.results.length, 5);
  assert.equal(new Set(result.results.map(row => row.url)).size, 5);
  assert.deepEqual(result.results.slice(0, 3).map(row => row.url), [a[0][1], b[1], c[1]]);
  assert.deepEqual(result.results.slice(0, 3).map(row => row.query), [q1, q2, q3]);
  assert.deepEqual(result.providers, ['duckduckgo']);
  assert.deepEqual(requests, ['lite.duckduckgo.com', 'lite.duckduckgo.com', 'lite.duckduckgo.com']);
});

test('existing auto provider preserves later results when the first query fails at every provider', async t => {
  const failed = 'first query temporarily unavailable';
  const successful = 'second query works';
  const url = 'https://nodejs.org/api/fs.html';
  const requests = [];
  const web = createWeb(t, async value => {
    const parsed = new URL(value);
    const query = parsed.searchParams.get('q');
    requests.push([query, parsed.hostname]);
    return query === failed ? lite(value, [], 503) : lite(value, [['Node file system', url]]);
  });
  const result = await web.call('web_search', { queries: [failed, successful] });
  assert.deepEqual(result.results.map(row => [row.url, row.query]), [[url, successful]]);
  assert.deepEqual(result.partialErrors.map(error => error.provider), ['duckduckgo', 'bing']);
  assert.deepEqual(requests, [[failed, 'lite.duckduckgo.com'], [failed, 'www.bing.com'], [successful, 'lite.duckduckgo.com']]);
  await assert.rejects(web.call('web_search', { queries: [failed] }), { code: 'WEB_SEARCH_UNAVAILABLE' });
});
