'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const test = require('node:test');
const { Controller } = require('../src/controller.cjs');
const { WebService } = require('../src/web-tools.cjs');

const runtimeRoot = path.resolve(process.env.MYDEX_WEB_RUNTIME_DIR || path.resolve(__dirname,'../.build/inputs/web'));
const entryPath = path.resolve(__dirname, '../src/web-mcp.cjs');
const rendererRoot = path.resolve(__dirname, '../ui');
const preloadFile = path.resolve(__dirname, '../src/preload.cjs');

function assetServer() {
  const assets = {
    '/': ['index.html', 'text/html'],
    '/app.js': ['app.js', 'text/javascript'],
    '/markdown.js': ['markdown.js', 'text/javascript'],
    '/workbench.js': ['workbench.js', 'text/javascript'],
    '/appearance.js': ['appearance.js', 'text/javascript'],
    '/titlebar.js': ['titlebar.js', 'text/javascript'],
    '/browser-panel.js': ['browser-panel.js', 'text/javascript'],
    '/styles.css': ['styles.css', 'text/css'],
    '/codex-shell.css': ['codex-shell.css', 'text/css'],
  };
  return http.createServer((request, response) => {
    const asset = Object.hasOwn(assets, request.url) && assets[request.url];
    if (!asset) { response.writeHead(404).end(); return; }
    const [name, mime] = asset;
    response.setHeader('content-type', `${mime}; charset=utf-8`);
    response.end(fs.readFileSync(path.join(rendererRoot, name)));
  });
}

function bridgeFor(controller, calls) {
  let bridge;
  const contextBridge = { exposeInMainWorld(name, value) { assert.equal(name, 'mydex'); bridge = value; } };
  const ipcRenderer = { async invoke(channel, request) {
    assert.equal(channel, 'mydex:invoke');
    calls.push(request);
    try {
      return { ok: true, value: await controller.invoke(request.method, request.params) };
    } catch (error) {
      return { ok: false, error: error.message };
    }
  } };
  vm.runInNewContext(fs.readFileSync(preloadFile, 'utf8'), { require(name) { assert.equal(name, 'electron'); return { contextBridge, ipcRenderer }; } });
  return bridge;
}

test('document settings select and persist the collection through preload IPC and distinguish partial refresh failures', { timeout: 25000 }, async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mydex-document-ui-'));
  const workspace = path.join(root, 'workspace');
  fs.mkdirSync(workspace);
  const controller = new Controller({
    dataRoot: path.join(root, 'data'), defaultWorkspace: workspace, enginePath: path.join(root, 'codex.exe'),
    webOptions: { runtimeRoot, entryPath },
  });
  const transport = new WebService({ enabled: true, browserEnabled: true, runtimeModules: path.join(runtimeRoot, 'node_modules') });
  const server = assetServer();
  let browser;
  t.after(async () => {
    await browser?.close();
    await new Promise(resolve => server.close(resolve));
    await transport.close();
    await controller.stop();
    fs.rmSync(root, { recursive: true, force: true });
  });
  await controller.invoke('settings:save', { workspace, model: 'fixture-local-model', baseUrl: 'http://127.0.0.1:1/v1' });
  const realDocumentAction = controller.web.documentAction.bind(controller.web);
  const selectedAtRefresh = [];
  t.mock.method(controller.web, 'documentAction', (mode, selectedWorkspace) => {
    if (mode === 'status') return realDocumentAction(mode, selectedWorkspace);
    assert.equal(mode, 'refresh');
    assert.equal(selectedWorkspace, fs.realpathSync(workspace));
    selectedAtRefresh.push(controller.web.status(selectedWorkspace).documentCollections);
    if (selectedAtRefresh.length === 1) {
      return { checked: 4, indexed: 3, unchanged: 0, removed: 0, errors: [{ code: 'DOCUMENT_HTTP_503' }] };
    }
    return { checked: 1, indexed: 0, unchanged: 0, removed: 0, errors: [{ code: 'DOCUMENT_HTTP_503' }] };
  });

  const { chromium } = transport.dependency('playwright-core');
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
  browser = await chromium.launch({ executablePath: transport.browserExecutable(), headless: true, args: ['--disable-background-networking'] });
  const page = await browser.newPage();
  page.setDefaultTimeout(6000);
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  const bridgeCalls = [];
  const bridge = bridgeFor(controller, bridgeCalls);
  await page.exposeFunction('mydexTestInvoke', (method, params) => bridge.invoke(method, params));
  await page.addInitScript(() => {
    window.mydex = { invoke: (method, params = {}) => window.mydexTestInvoke(method, params), onEvent() { return () => {}; } };
  });
  await page.goto(`http://127.0.0.1:${server.address().port}/`);
  assert.deepEqual(errors, []);
  await page.locator('#settings-open').click();
  assert.equal(await page.locator('#settings-general').isVisible(), true);
  await page.locator('#settings-tab-web').click();
  assert.equal(await page.locator('#settings-general').isVisible(), false);
  assert.equal(await page.locator('#settings-web').isVisible(), true);
  await page.locator('#web-enabled').check();
  await page.locator('#web-provider').selectOption('docs');

  const collections = page.locator('#web-document-collections');
  await collections.locator('input[value="mdn"]').uncheck();
  await collections.locator('input[value="python"]').uncheck();
  const status = page.locator('#web-settings-status');
  const indexStatus = page.locator('#web-document-index-status');
  const refresh = page.locator('#web-document-refresh');
  assert.equal(await refresh.isDisabled(), true);
  assert.equal(bridgeCalls.some(call => call.method === 'web:documents-refresh'), false);

  await page.locator('#web-settings-save').click();
  await status.filter({ hasText: /저장했습니다/ }).waitFor();
  const save = bridgeCalls.find(call => call.method === 'web:save');
  assert.equal(save.params.provider, 'docs');
  assert.deepEqual(save.params.documentCollections, ['node']);
  assert.equal(bridgeCalls.some(call => call.method === 'settings:save'), false);

  await page.locator('#web-document-status').click();
  await indexStatus.filter({ hasText: /Node\.js.*0개 문서/ }).waitFor();
  assert.doesNotMatch(await indexStatus.textContent(), /MDN|Python/);
  assert.ok(bridgeCalls.some(call => call.method === 'web:documents-status'));

  await refresh.click();
  await status.filter({ hasText: /일부 페이지.*1/ }).waitFor();
  assert.match(await indexStatus.textContent(), /색인 3개/);
  assert.notEqual(await status.getAttribute('data-tone'), 'success');
  assert.deepEqual(selectedAtRefresh, [['node']]);
  assert.deepEqual(bridgeCalls.find(call => call.method === 'web:documents-refresh').params, {});

  await refresh.click();
  await page.waitForFunction(() => document.getElementById('web-settings-status').dataset.tone === 'error');
  assert.doesNotMatch(await indexStatus.textContent(), /갱신 완료/);

  await page.locator('#web-enabled').uncheck();
  await page.locator('#web-settings-save').click();
  await status.filter({ hasText: /저장했습니다/ }).waitFor();
  assert.equal(await refresh.isDisabled(), true);
  assert.equal(await page.locator('#web-document-status').isDisabled(), true);
  assert.equal(controller.web.status(workspace).enabled, false);
});
