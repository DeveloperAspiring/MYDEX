'use strict';

const assert = require('node:assert/strict');
const { spawn, spawnSync } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const https = require('node:https');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const repo = path.resolve(__dirname, '..');
const runtimeRoot = process.env.MYDEX_WEB_RUNTIME_DIR || path.join(repo, '.build', 'inputs', 'web');
const engine = process.env.MYDEX_ENGINE_EXE || path.join(repo, '.build', 'inputs', 'native', 'resources', 'codex.exe');
const electron = process.env.MYDEX_ELECTRON_EXE || path.join(repo, '.build', 'inputs', 'electron', 'electron.exe');
const openssl = process.env.MYDEX_WEB_QA_OPENSSL_EXE;
const fixturePrefix = 'mydex-web-upgrade-';

function fixtureDirectory(directory) {
  const relative = path.relative(fs.realpathSync(os.tmpdir()), fs.realpathSync(directory));
  if (relative !== path.basename(directory) || !relative.startsWith(fixturePrefix)) {
    throw Error('Expected an owned Mydex browser QA directory.');
  }
  return directory;
}

function sendHTML(response, html, status = 200) {
  response.writeHead(status, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', connection: 'close' });
  response.end('<!doctype html><meta charset="utf-8">' + html);
}

async function createFixture({ ipv4Only = false, tls } = {}) {
  const requests = [];
  const upgrades = [];
  const submissions = [];
  const sockets = new Set();
  const bytes = Buffer.from('Mydex owned download fixture\n');
  const wsText = 'Mydex owned realtime fixture';
  const label = 'Mydex owned native browser fixture';
  const main = `<title>${label}</title><h1>${label}</h1>
    <output id="socket-state">idle</output><output id="request-state">idle</output>
    <button id="socket" onclick="connectFixture()">Connect fixture</button>
    <button id="diagnostic" onclick="failedRequest()">Request fixture failure</button>
    <a id="popup" target="fixture-popup" href="/popup">Open fixture popup</a>
    <a id="download" href="/download">Download fixture</a>
    <button id="warm-download" onclick="warmDownload()">Warm fixture download cache</button>
    <a id="slow-download" href="/slow-download">Download fixture slowly</a>
    <a id="broken" href="/broken?token=MYDEX_FIXTURE_PRIVATE_TOKEN">Open fixture failure</a>
    <a id="reload" href="/">Reload fixture</a>
    <button id="disabled" disabled>Disabled fixture action</button>
    <form action="/submit" method="post"><input id="target" name="target" aria-label="Fixture input">
    <button id="submit" type="submit">Submit fixture once</button></form>
    <script>
      function connectFixture() {
        const state = document.querySelector('#socket-state');
        state.textContent = 'connecting';
        try {
          const socket = new WebSocket((location.protocol === 'https:' ? 'wss://' : 'ws://') + location.host + '/realtime');
          socket.onmessage = event => { state.textContent = event.data; socket.close(); };
          socket.onerror = () => { state.textContent = 'realtime denied'; };
        } catch {
          state.textContent = 'realtime denied';
        }
      }
      async function failedRequest() {
        console.warn('Owned fixture diagnostic ' + location.origin + '/broken?token=MYDEX_FIXTURE_PRIVATE_TOKEN#fragment');
        const response = await fetch('/broken?token=MYDEX_FIXTURE_PRIVATE_TOKEN#fragment');
        document.querySelector('#request-state').textContent = 'fixture status ' + response.status;
      }
      async function warmDownload() {
        const state = document.querySelector('#request-state');
        const downloads = Number(state.dataset.prefetch || '0') + 1;
        const response = await fetch('/download', { cache: 'force-cache' });
        await response.arrayBuffer();
        state.dataset.prefetch = downloads;
        state.textContent = 'prefetch count ' + downloads;
      }
    </script>`;
  function request(req, res) {
    const url = new URL(req.url, 'http://localhost');
    requests.push({ method: req.method, pathname: url.pathname });
    if (url.pathname === '/download') {
      res.writeHead(200, {
        'content-type': 'application/octet-stream',
        'content-disposition': 'attachment; filename="mydex-fixture.txt"',
        'content-length': bytes.length,
        'cache-control': 'public, max-age=600',
      });
      res.end(bytes);
    } else if (url.pathname === '/slow-download') {
      res.writeHead(200, {
        'content-type': 'application/octet-stream',
        'content-disposition': 'attachment; filename="incomplete-fixture.txt"',
        'content-length': 256 * 1024,
        'cache-control': 'no-store',
        'x-content-type-options': 'nosniff',
      });
      res.write(Buffer.alloc(32 * 1024, 65));
    } else if (url.pathname === '/popup') {
      sendHTML(res, '<title>Fixture popup</title><output id="opener-state"></output><script>document.querySelector("#opener-state").textContent = window.opener === null ? "no opener" : "opener exposed";</script>');
    } else if (url.pathname === '/broken') {
      sendHTML(res, '<title>Fixture refusal</title><p>Fixture refused</p><script>console.warn("Owned fixture refusal")</script>', 409);
    } else if (url.pathname === '/submit' && req.method === 'POST') {
      const chunks = [];
      req.on('data', chunk => chunks.push(chunk));
      req.on('end', () => {
        const value = new URLSearchParams(Buffer.concat(chunks).toString()).get('target');
        submissions.push(value);
        res.writeHead(303, { location: '/result' });
        res.end();
      });
    } else if (url.pathname === '/result') {
      sendHTML(res, '<title>Fixture result</title><h1>Fixture submission received</h1>');
    } else if (url.pathname === '/') {
      sendHTML(res, main);
    } else {
      sendHTML(res, '<title>Fixture missing</title>', 404);
    }
  }
  function upgrade(req, socket) {
    if (req.url !== '/realtime' || typeof req.headers['sec-websocket-key'] !== 'string') {
      socket.destroy();
      return;
    }
    upgrades.push(req.headers.origin);
    const accept = crypto.createHash('sha1').update(req.headers['sec-websocket-key'] + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
    socket.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ' + accept + '\r\n\r\n');
    const payload = Buffer.from(wsText);
    socket.write(Buffer.concat([Buffer.from([0x81, payload.length]), payload]));
    socket.once('data', () => socket.end(Buffer.from([0x88, 0x00])));
  }
  const listen = (port, host) => new Promise((resolve, reject) => {
    const server = tls ? https.createServer(tls, request) : http.createServer(request);
    server.on('upgrade', upgrade);
    server.on('connection', socket => {
      sockets.add(socket);
      socket.on('error', () => {});
      socket.once('close', () => sockets.delete(socket));
    });
    server.once('error', reject);
    server.listen(port, host, () => resolve(server));
  });
  const primary = await listen(0, '127.0.0.1');
  const port = primary.address().port;
  const servers = [primary];
  if (!ipv4Only) {
    try {
      servers.push(await listen(port, '::1'));
    } catch (error) {
      if (!['EADDRNOTAVAIL', 'EAFNOSUPPORT'].includes(error.code)) {
        primary.close();
        throw error;
      }
    }
  }
  const protocol = tls ? 'https' : 'http';
  return {
    origin: `${protocol}://localhost:${port}`,
    loopback: `${protocol}://127.0.0.1:${port}`,
    realtime: `${tls ? 'wss' : 'ws'}://localhost:${port}`,
    bytes, wsText, label, requests, upgrades, submissions,
    async close() {
      const closed = Promise.all(servers.map(server => new Promise(resolve => server.close(resolve))));
      for (const socket of sockets) socket.destroy();
      await closed;
    },
  };
}

function testCertificate(directory) {
  const key = path.join(directory, 'fixture-private-key.pem');
  const cert = path.join(directory, 'fixture-certificate.pem');
  const result = spawnSync(openssl, ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1',
    '-keyout', key, '-out', cert, '-subj', '/CN=localhost', '-addext', 'subjectAltName=DNS:localhost'], {
    cwd: directory, windowsHide: true, encoding: 'utf8',
  });
  assert.equal(result.status, 0, result.stderr || String(result.error || 'Fixture-local certificate generation failed.'));
  return { key: fs.readFileSync(key), cert: fs.readFileSync(cert) };
}

async function waitFor(read, expected, description, timeout = 8000) {
  const deadline = Date.now() + timeout;
  let last;
  do {
    last = await read();
    if (expected(last)) return last;
    await new Promise(resolve => setTimeout(resolve, 80));
  } while (Date.now() < deadline);
  assert.fail(description + ' (last value: ' + JSON.stringify(last).slice(0, 500) + ')');
}

async function runFixture(scenario, directory, { ipv4Only, secure } = {}) {
  const { app, BrowserWindow, WebContentsView, session } = require('electron');
  const { BrowserPanel } = require('../src/browser-panel.cjs');
  const { WebIntegration } = require('../src/web-integration.cjs');
  const { WebService } = require('../src/web-tools.cjs');
  fixtureDirectory(directory);
  const profile = path.join(directory, 'electron-profile');
  fs.mkdirSync(profile, { recursive: true });
  app.setPath('userData', profile);
  app.commandLine.appendSwitch('disable-background-networking');
  app.commandLine.appendSwitch('disable-component-update');
  app.commandLine.appendSwitch('disable-quic');
  app.commandLine.appendSwitch('force-webrtc-ip-handling-policy', 'disable_non_proxied_udp');
  app.commandLine.appendSwitch('disable-features', 'WebTransport');
  assert.equal(app.getPath('userData'), profile);
  await app.whenReady();
  const window = new BrowserWindow({ show: false, width: 1000, height: 720, webPreferences: { sandbox: true } });
  const events = [];
  let owned;
  const panel = new BrowserPanel({ window, WebContentsView, session, onState: event => events.push(event) });
  const clients = [];
  try {
    const tls = secure ? testCertificate(directory) : undefined;
    owned = await createFixture({ ipv4Only, tls });
    const dataRoot = path.join(directory, 'app-data');
    const workspace = path.join(directory, 'project-a');
    const other = path.join(directory, 'project-b');
    for (const folder of [dataRoot, workspace, other]) fs.mkdirSync(folder);
    await panel.start();
    await panel.command('layout', { visible: true, bounds: { x: 0, y: 0, width: 940, height: 640 } });
    const integration = new WebIntegration({ dataRoot, enginePath: engine, runtimeRoot, browserBridge: config => panel.configure(config) });
    const connect = (settings, project = workspace, target = integration) => {
      target.save({ enabled: true, ...settings }, project);
      const registration = target.registration(project);
      const config = JSON.parse(fs.readFileSync(registration.args[2], 'utf8'));
      const client = new WebService(config);
      clients.push(client);
      return client;
    };
    await scenario({ app, panel, connect, events, dataRoot, workspace, other, integration, owned, WebIntegration, tls });
  } finally {
    await Promise.all(clients.map(client => client.close()));
    await panel.destroy();
    window.destroy();
    await owned?.close();
  }
}

const scenarios = {
  async smoke({ connect, panel, owned, WebIntegration, dataRoot }) {
    const baseline = new WebIntegration({
      dataRoot, enginePath: engine, runtimeRoot, allowLocalOrigins: [owned.loopback], browserBridge: config => panel.configure(config),
    });
    const tool = connect({}, undefined, baseline);
    const opened = await tool.call('browser_open', { url: owned.loopback });
    assert.equal(opened.title, owned.label);
    assert.equal(opened.pageHealth.httpStatus, 200);
    const selected = await tool.call('browser_read', { tabId: opened.tabId });
    assert.match(selected.text, /Submit fixture once/);
    assert.equal(panel.view.webContents.getURL(), owned.loopback + '/');
  },
  async 'project exact localhost and port'({ connect, panel, other, owned }) {
    const blocked = connect({});
    await assert.rejects(blocked.call('browser_open', { url: owned.origin }), { code: 'WEB_BLOCKED_URL' });
    assert.equal(owned.requests.length, 0);

    const dev = connect({ devOrigins: [owned.origin] });
    const opened = await dev.call('browser_open', { url: owned.origin + '/' });
    assert.equal(opened.sourceURL, owned.origin + '/');
    assert.match(opened.text, /owned native browser fixture/);
    assert(panel.project.network.proxy.snapshot().httpRequests >= 1);
    const sibling = await createFixture();
    try {
      await assert.rejects(dev.call('browser_open', { url: sibling.origin }), { code: 'WEB_BLOCKED_URL' });
      await assert.rejects(dev.call('browser_open', { url: owned.loopback }), { code: 'WEB_BLOCKED_URL' });
      assert.equal(sibling.requests.length, 0);
    } finally {
      await sibling.close();
    }

    const second = connect({}, other);
    await assert.rejects(second.call('browser_open', { url: owned.origin }), { code: 'WEB_BLOCKED_URL' });
    await assert.rejects(dev.call('browser_read', { tabId: opened.tabId }), { code: 'BROWSER_BRIDGE_DENIED' });
    const restored = connect({ devOrigins: [owned.origin] });
    await assert.rejects(restored.call('browser_read', { tabId: opened.tabId }), { code: 'BROWSER_TAB_NOT_FOUND' });
    assert.equal((await restored.call('browser_open', { url: owned.origin })).title, owned.label);
  },
  async 'default and opt-in realtime transport'({ connect, panel, other, owned }) {
    const policy = { devOrigins: [owned.origin] };
    const denied = connect(policy);
    const base = await denied.call('browser_open', { url: owned.origin });
    await denied.call('browser_click', { tabId: base.tabId, selector: '#socket' });
    await waitFor(() => denied.call('browser_read', { tabId: base.tabId }), value => value.text.includes('realtime denied'), 'default WebSocket must be denied');
    assert.deepEqual(owned.upgrades, []);

    const allowed = connect({ ...policy, realtimeOrigins: [owned.realtime] });
    const opened = await allowed.call('browser_open', { url: owned.origin });
    const before = panel.project.network.proxy.snapshot();
    assert(before.httpRequests >= 1);
    await allowed.call('browser_click', { tabId: opened.tabId, selector: '#socket' });
    await waitFor(() => allowed.call('browser_read', { tabId: opened.tabId }), value => value.text.includes(owned.wsText), 'the real WebSocket must deliver the fixture message');
    assert.deepEqual(owned.upgrades, [owned.origin]);
    assert(panel.project.network.proxy.snapshot().connectTunnels > before.connectTunnels);

    const next = connect(policy, other);
    const isolated = await next.call('browser_open', { url: owned.origin });
    await next.call('browser_click', { tabId: isolated.tabId, selector: '#socket' });
    await waitFor(() => next.call('browser_read', { tabId: isolated.tabId }), value => value.text.includes('realtime denied'), 'the next project must have realtime disabled');
    assert.deepEqual(owned.upgrades, [owned.origin]);
  },
  async 'opt-in WSS with project proxy and scoped fixture trust'({ app, connect, panel, owned, tls }) {
    const certificate = new crypto.X509Certificate(tls.cert);
    const protocol = { devOrigins: [owned.origin], realtimeOrigins: [owned.realtime] };
    const trusted = [];
    app.on('certificate-error', (event, _contents, url, _error, candidate, callback) => {
      event.preventDefault();
      const allowed = new URL(url).origin.replace(/^wss:/, 'https:') === owned.origin
        && new crypto.X509Certificate(candidate.data).fingerprint256 === certificate.fingerprint256;
      if (allowed) trusted.push(url);
      callback(allowed);
    });
    const tool = connect(protocol);
    const opened = await tool.call('browser_open', { url: owned.origin });
    assert(trusted.length > 0, 'fixture must actually use its private test certificate');
    const before = panel.project.network.proxy.snapshot();
    assert(before.connectTunnels >= 1, 'secure fixture navigation must use CONNECT');
    await tool.call('browser_click', { tabId: opened.tabId, selector: '#socket' });
    await waitFor(() => tool.call('browser_read', { tabId: opened.tabId }), value => value.text.includes(owned.wsText), 'the checked WSS tunnel must deliver the fixture message');
    assert.deepEqual(owned.upgrades, [owned.origin]);
    assert(panel.project.network.proxy.snapshot().connectTunnels > before.connectTunnels);
  },
  async 'native popup consent and manual takeover'({ connect, panel, owned }) {
    const policy = { devOrigins: [owned.origin] };
    const denied = connect(policy);
    const parent = await denied.call('browser_open', { url: owned.origin });
    await denied.call('browser_click', { tabId: parent.tabId, selector: '#popup' });
    assert.equal((await denied.call('browser_tabs')).tabs.length, 1);
    assert.equal(owned.requests.filter(request => request.pathname === '/popup').length, 0);

    const allowed = connect({ ...policy, popupOrigins: [owned.origin] });
    const original = await allowed.call('browser_open', { url: owned.origin });
    await allowed.call('browser_click', { tabId: original.tabId, selector: '#popup' });
    const two = await waitFor(() => allowed.call('browser_tabs'), value => value.tabs.some(tab => tab.url === owned.origin + '/popup'), 'popup consent must create a real tab');
    assert.equal(two.tabs.length, 2);
    const popup = two.tabs.find(tab => tab.id !== original.tabId);
    assert.match((await allowed.call('browser_read', { tabId: popup.id })).text, /no opener/);
    assert.equal((await allowed.call('browser_read', { tabId: original.tabId })).sourceURL, owned.origin + '/');

    await panel.command('manual', { enabled: true });
    await assert.rejects(allowed.call('browser_read', { tabId: popup.id }), { code: 'BROWSER_MANUAL_CONTROL' });
    await assert.rejects(allowed.call('browser_click', { tabId: original.tabId, selector: '#popup' }), { code: 'BROWSER_MANUAL_CONTROL' });
    await panel.command('open', { url: owned.origin + '/result', tabId: popup.id });
    assert.equal(panel.state().tabs.find(tab => tab.id === popup.id).url, owned.origin + '/result');
    await panel.command('manual', { enabled: false });
    assert.match((await allowed.call('browser_read', { tabId: popup.id })).text, /Fixture submission received/);
    assert.equal(owned.requests.filter(request => request.pathname === '/popup').length, 1);
  },
  async 'download consent final bytes collisions and project scope'({ connect, panel, other, workspace, owned }) {
    const policy = { devOrigins: [owned.origin] };
    const denied = connect(policy);
    const first = await denied.call('browser_open', { url: owned.origin });
    await denied.call('browser_click', { tabId: first.tabId, selector: '#download' });
    assert.deepEqual((await denied.call('browser_read', { tabId: first.tabId })).downloads || [], []);
    assert.equal(fs.existsSync(path.join(workspace, 'Mydex-downloads')), false);

    const allowed = connect({ ...policy, allowDownloads: true });
    const opened = await allowed.call('browser_open', { url: owned.origin });
    const downloadRequests = () => owned.requests.filter(request => request.pathname === '/download').length;
    const beforePrefetch = downloadRequests();
    for (const prefetch of [1, 2]) {
      await allowed.call('browser_click', { tabId: opened.tabId, selector: '#warm-download' });
      await waitFor(() => allowed.call('browser_read', { tabId: opened.tabId }), value => value.text.includes('prefetch count ' + prefetch), 'cache fixture did not finish');
    }
    assert.equal(downloadRequests(), beforePrefetch + 1, 'the second prefetch must actually be served by Chromium cache');
    await allowed.call('browser_click', { tabId: opened.tabId, selector: '#download' });
    const list = await waitFor(() => allowed.call('browser_read', { tabId: opened.tabId }), value => value.downloads?.length === 1, 'download completion must reflect a published file');
    const download = list.downloads[0];
    assert.equal(download.name, 'mydex-fixture.txt');
    assert.equal(download.path, 'Mydex-downloads/' + download.name);
    assert.equal(download.bytes, owned.bytes.length);
    assert.deepEqual(fs.readFileSync(path.join(workspace, download.path)), owned.bytes);
    assert.equal(list.downloadStatus.active, 0);
    const userEdit = Buffer.from('Owned edit to the original download');
    fs.writeFileSync(path.join(workspace, download.path), userEdit);
    const requests = downloadRequests();

    await allowed.call('browser_click', { tabId: opened.tabId, selector: '#download' });
    const repeated = await waitFor(() => allowed.call('browser_read', { tabId: opened.tabId }), value => value.downloads?.length === 2, 'repeat of a cacheable download must publish exactly once');
    const copies = repeated.downloads.map(item => item.name).sort();
    assert.deepEqual(copies, ['mydex-fixture (1).txt', 'mydex-fixture.txt']);
    const secondDownload = repeated.downloads.find(item => item.name === 'mydex-fixture (1).txt');
    assert.deepEqual(fs.readFileSync(path.join(workspace, secondDownload.path)), owned.bytes);
    assert.deepEqual(fs.readFileSync(path.join(workspace, download.path)), userEdit);
    assert.deepEqual(fs.readdirSync(path.join(workspace, 'Mydex-downloads')).sort(), copies);
    assert(downloadRequests() <= requests + 1);

    const pendingProject = panel.project;
    const click = panel.view.webContents.executeJavaScript('document.querySelector("#slow-download").click()', true).catch(() => {});
    await waitFor(async () => pendingProject.downloads.status(), value => value.active === 1, 'the partial download must be active');
    assert.deepEqual(pendingProject.downloads.metadata().map(item => item.name).sort(), copies);
    assert.deepEqual(fs.readdirSync(path.join(workspace, 'Mydex-downloads')).sort(), copies);

    const next = connect(policy, other);
    const isolated = await next.call('browser_open', { url: owned.origin });
    assert.deepEqual((await next.call('browser_read', { tabId: isolated.tabId })).downloads || [], []);
    assert.equal(fs.existsSync(path.join(other, 'Mydex-downloads')), false);
    assert.deepEqual(fs.readdirSync(path.join(workspace, 'Mydex-downloads')).sort(), copies);
    assert.equal(pendingProject.downloads.status().active, 0);
    await click;
  },
  async 'diagnostics after HTTP action failure'({ connect, owned }) {
    const tool = connect({ devOrigins: [owned.origin] });
    const opened = await tool.call('browser_open', { url: owned.origin });
    await tool.call('browser_click', { tabId: opened.tabId, selector: '#diagnostic' });
    await waitFor(() => tool.call('browser_read', { tabId: opened.tabId }), value => value.text.includes('fixture status 409'), 'owned subresource must fail on the real page');
    await assert.rejects(tool.call('browser_click', { tabId: opened.tabId, selector: '#broken' }), error => {
      assert.equal(error.code, 'BROWSER_PAGE_HTTP_ERROR');
      assert.equal(error.details.httpStatus, 409);
      assert.equal(error.details.retryable, false);
      return true;
    });
    const failed = await tool.call('browser_read', { tabId: opened.tabId });
    assert.equal(failed.pageHealth.httpStatus, 409);
    assert.match(failed.text, /Fixture refused/);
    assert(failed.actionDiagnostics.recentConsole.some(record => /Owned fixture (diagnostic|refusal)/.test(record.text)));
    assert(failed.actionDiagnostics.failedRequests.some(record => record.status === 409 && record.path.endsWith('/broken')));
    assert.doesNotMatch(JSON.stringify(failed.actionDiagnostics), /MYDEX_FIXTURE_PRIVATE_TOKEN|#fragment/);
    assert.equal(owned.requests.filter(request => request.pathname === '/broken').length, 2);
  },
  async 'reloaded fill submit verify and retry without duplicate POST'({ connect, panel, owned }) {
    const tool = connect({ devOrigins: [owned.origin], allowBrowserWrites: true, allowedWriteOrigins: [owned.origin] });
    const opened = await tool.call('browser_open', { url: owned.origin });
    const tab = { tabId: opened.tabId };
    const value = '한글 exact fixture value';
    await tool.call('browser_fill', { ...tab, selector: '#target', text: 'stale before reload' });
    const roots = () => owned.requests.filter(request => request.pathname === '/').length;
    const initialLoads = roots();
    await panel.command('reload', tab);
    await waitFor(async () => roots(), count => count > initialLoads && !panel.view.webContents.isLoading(), 'actual fixture reload did not finish');
    const fresh = await tool.call('browser_read', tab);
    const field = fresh.controls.find(control => control.selector === '#target');
    assert.equal(field?.value, '');
    assert(fresh.controls.some(control => control.selector === '#submit'));
    await tool.call('browser_fill', { ...tab, selector: field.selector, text: value });
    await tool.call('browser_click', { ...tab, selector: '#submit' });
    const completed = await waitFor(() => tool.call('browser_read', tab), result => result.sourceURL.endsWith('/result'), 'POST-redirect-GET did not reach fixture result');
    assert.match(completed.text, /Fixture submission received/);
    assert.deepEqual(owned.submissions, [value]);
    await assert.rejects(tool.call('browser_click', { ...tab, selector: '#submit' }), { code: 'BROWSER_TARGET_NOT_FOUND' });
    await panel.command('reload', tab);
    await waitFor(() => tool.call('browser_read', tab), result => result.text.includes('Fixture submission received'), 'result reload did not retain verified view');
    assert.deepEqual(owned.submissions, [value]);
  },
};

const optionsFor = name => ({ ipv4Only: name === 'project exact localhost and port', secure: name.startsWith('opt-in WSS') });

if (process.versions.electron) {
  const { app } = require('electron');
  const name = process.env.MYDEX_WEB_QA_SCENARIO;
  const scenario = scenarios[name];
  Promise.resolve().then(() => {
    assert.equal(typeof scenario, 'function');
    return runFixture(scenario, process.env.MYDEX_WEB_QA_DIRECTORY, optionsFor(name));
  }).then(() => app.exit(0), error => {
    console.error(error.stack);
    app.exit(1);
  });
} else {
  const missing = process.platform !== 'win32' || !fs.existsSync(electron) || !fs.existsSync(path.join(runtimeRoot, 'node_modules', 'playwright-core'));
  for (const name of Object.keys(scenarios)) {
    const skip = missing ? 'Windows and the prepared public Electron/web runtimes are required'
      : optionsFor(name).secure && !(openssl && fs.existsSync(openssl)) ? 'Set MYDEX_WEB_QA_OPENSSL_EXE for the project-local WSS certificate fixture' : false;
    test('real Electron web upgrade: ' + name, { skip, timeout: 55_000 }, async () => {
      const directory = fs.mkdtempSync(path.join(os.tmpdir(), fixturePrefix));
      try {
        const env = { ...process.env, MYDEX_WEB_QA_SCENARIO: name, MYDEX_WEB_QA_DIRECTORY: directory };
        delete env.ELECTRON_RUN_AS_NODE;
        const child = spawn(electron, [__filename, '--user-data-dir=' + path.join(directory, 'electron-profile')], {
          cwd: repo, env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
        });
        let logs = '';
        const collect = buffer => { logs = (logs + buffer.toString()).slice(-10_000); };
        child.stdout.on('data', collect);
        child.stderr.on('data', collect);
        const timeout = setTimeout(() => child.kill(), 45_000);
        try {
          const result = await new Promise((resolve, reject) => {
            child.once('error', reject);
            child.once('close', (code, signal) => resolve({ code, signal }));
          });
          assert.equal(result.code, 0, (result.signal || 'Electron QA failed') + '\n' + logs);
        } finally {
          clearTimeout(timeout);
        }
      } finally {
        fs.rmSync(fixtureDirectory(directory), { recursive: true, force: true, maxRetries: 8, retryDelay: 100 });
      }
    });
  }
}
