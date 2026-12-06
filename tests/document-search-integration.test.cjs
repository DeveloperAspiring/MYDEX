'use strict';

const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const https = require('node:https');
const os = require('node:os');
const path = require('node:path');
const { PassThrough } = require('node:stream');
const test = require('node:test');
const documentIndex = require('../src/document-index.cjs');
const { WebIntegration, validateWeb } = require('../src/web-integration.cjs');
const { WebService, toolDefinitions } = require('../src/web-tools.cjs');

const runtimeRoot = path.resolve(process.env.MYDEX_WEB_RUNTIME_DIR || path.resolve(__dirname,'../.build/inputs/web'));
const entryPath = path.resolve(__dirname, '../src/web-mcp.cjs');
const fsUrl = 'https://nodejs.org/api/fs.html';
const readAnchor = 'fsreadfilepath-options-callback';
const liveShape = `<main><h1>File system</h1>
  <h4 id="${readAnchor}">fs.readFile(path, options, callback)</h4>
  <p>AbortSignal cancels internal buffering when the callback-based file read is aborted.</p>
  <h4 id="stat">fs.stat(path, callback)</h4>
  <p>Inspect file metadata such as mode and filesystem ownership without copying any file contents.</p>
  </main>`;

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mydex-document-integration-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const workspace = path.join(root, 'workspace');
  const other = path.join(root, 'other');
  const dataRoot = path.join(root, 'data');
  fs.mkdirSync(workspace);
  fs.mkdirSync(other);
  const web = new WebIntegration({ dataRoot, enginePath: path.join(root, 'codex.exe'), runtimeRoot, nodePath: process.execPath, entryPath });
  const config = project => JSON.parse(fs.readFileSync(web.registration(project).args[2], 'utf8'));
  return { web, workspace, other, dataRoot, config };
}

test('the local docs provider persists selected collections per project and retains existing web settings', t => {
  const { web, workspace, other, dataRoot, config } = fixture(t);
  web.save({ enabled: true, browserEnabled: false, provider: 'bing' }, workspace);
  const legacySettings = fs.readFileSync(web.file, 'utf8');
  assert.equal(web.status(workspace).provider, 'bing');
  web.save({ enabled: true, browserEnabled: false, provider: 'docs', documentCollections: ['node'] }, other);
  assert.equal(web.status(workspace).provider, 'bing');
  assert.deepEqual(web.status(other).documentCollections, ['node']);
  assert.deepEqual(config(other).documentCollections, ['node']);
  const firstRoot = config(other).documentRoot;
  assert.ok(path.isAbsolute(firstRoot));
  assert.ok(!path.relative(dataRoot, firstRoot).startsWith('..'));

  const settings = { workspace, model: 'local-qwen', baseUrl: 'http://127.0.0.1:18080/v1' };
  web.save({ enabled: true, browserEnabled: false, provider: 'docs', documentCollections: ['mdn', 'python'] }, workspace);
  assert.equal(fs.readFileSync(web.file, 'utf8'), legacySettings);
  assert.deepEqual(config(workspace).documentCollections, ['mdn', 'python']);
  assert.deepEqual(config(other).documentCollections, ['node']);
  assert.equal(config(workspace).documentRoot, firstRoot);
  const engine = web.engineSettings(settings);
  assert.equal(engine.baseUrl, settings.baseUrl);
  assert.equal(engine.model, settings.model);
  assert.equal(engine.localMcpServers[0].id, 'mydex_web');
  assert.throws(() => validateWeb({ enabled: true, provider: 'docs', documentCollections: ['unregistered'] }));
  assert.throws(() => validateWeb({ enabled: true, provider: 'docs', documentRoot: dataRoot }));
});

test('existing web_search keeps its query schema and runs local docs without any HTTP or provider fallback', { timeout: 15000 }, async t => {
  const { web, workspace, config } = fixture(t);
  web.save({ enabled: true, browserEnabled: false, provider: 'docs', documentCollections: ['node'] }, workspace);
  const helper = new WebService(config(workspace));
  t.after(() => helper.close());
  const tools = toolDefinitions(helper.config);
  assert.deepEqual(tools.map(tool => tool.name), ['web_search', 'web_fetch']);
  assert.deepEqual(tools[0].inputSchema.required, ['queries']);
  assert.equal(tools[0].inputSchema.properties.queries.maxItems, 3);
  assert.match(tools[0].description, /local/i);
  assert.ok(toolDefinitions({ ...helper.config, browserEnabled: true }).some(tool => tool.name === 'browser_open'));

  let networkAttempts = 0;
  helper.request = async () => { networkAttempts++; throw new Error('Search cannot contact a network provider.'); };
  const search = (queries, options) => helper.call('web_search', { queries }, options);
  await assert.rejects(search(['fs.readFile']), { code: 'DOCUMENT_INDEX_NOT_READY' });
  const seeded = await documentIndex.refreshDocuments({
    root: helper.config.documentRoot, collections: ['node'], cheerio: helper.dependency('cheerio'),
    async request(url) {
      return { url, status: url === fsUrl ? 200 : 404, headers: { 'content-type': 'text/html' }, body: Buffer.from(url === fsUrl ? liveShape : '') };
    },
  });
  assert.equal(seeded.indexed, 1);
  const first = 'nohitsmydex502938';
  const second = 'site:nodejs.org fs.readFile 취소';
  const third = 'site:nodejs.org fs.stat metadata';
  const mixed = await search([first, second, third]);
  assert.deepEqual(mixed.providers, ['mydex-docs-local']);
  assert.deepEqual(mixed.queries, [first, second, third]);
  assert.equal(mixed.results[0].url, `${fsUrl}#${readAnchor}`);
  assert.equal(mixed.results[0].query, second);
  assert.match(mixed.results[0].snippet, /AbortSignal cancels internal buffering/);
  assert.ok(mixed.results.some(row => row.url === `${fsUrl}#stat` && row.query === third));
  assert.ok(mixed.results.length <= 5);
  assert.equal(new Set(mixed.results.map(row => row.url)).size, mixed.results.length);
  assert.deepEqual(mixed.partialErrors, []);
  assert.deepEqual((await search([first, 'site:unrelated.example fs.readFile'])).results, []);
  await assert.rejects(search(['a', 'b', 'c', 'd']), { code: 'WEB_INVALID_ARGS' });
  const cancelled = new Error('search cancelled before executing');
  await assert.rejects(search([second], { signal: AbortSignal.abort(cancelled) }), error => error === cancelled);
  assert.equal(networkAttempts, 0);
});

test('a docs backend failure is distinct from zero hits and a first-query failure preserves later results', async t => {
  const { web, workspace, config } = fixture(t);
  web.save({ enabled: true, browserEnabled: false, provider: 'docs', documentCollections: ['node'] }, workspace);
  const helper = new WebService(config(workspace));
  t.after(() => helper.close());
  const problem = Object.assign(new Error('Unable to open the document database.'), { code: 'DOCUMENT_INDEX_UNAVAILABLE' });
  t.mock.method(documentIndex, 'searchDocuments', ({ query }) => {
    if (query === 'broken query') throw problem;
    return [{ title: 'File system', url: fsUrl, snippet: 'Official source content', indexedAt: '2026-12-03T01:00:00.000Z' }];
  });
  helper.request = async () => { assert.fail('Docs search contacted an HTTP provider.'); };
  const mixed = await helper.call('web_search', { queries: ['broken query', 'a later query'] });
  assert.deepEqual(mixed.results.map(row => row.url), [fsUrl]);
  assert.deepEqual(mixed.partialErrors.map(error => [error.query, error.code]), [['broken query', 'DOCUMENT_INDEX_UNAVAILABLE']]);
  await assert.rejects(helper.call('web_search', { queries: ['broken query'] }), { code: 'DOCUMENT_SEARCH_FAILED' });
});

test('non-following HTTP transport leaves checking the redirect destination to the caller before any DNS lookup', async t => {
  const helper = new WebService({ enabled: true, browserEnabled: false });
  t.after(() => helper.close());
  const checked = [];
  t.mock.method(helper, 'checkedUrl', async value => {
    checked.push(value);
    return { url: new URL(value), answer: { address: '93.184.216.34', family: 4 } };
  });
  const target = 'https://example.invalid/off-collection';
  t.mock.method(https, 'request', (_url, _options, onResponse) => {
    const request = new EventEmitter();
    request.end = () => {
      const response = new PassThrough();
      response.statusCode = 302;
      response.headers = { location: target };
      onResponse(response);
      response.end();
    };
    return request;
  });
  const result = await helper.request(fsUrl, { followRedirects: false });
  assert.equal(result.status, 302);
  assert.equal(result.headers.location, target);
  assert.deepEqual(checked, [fsUrl]);
});
