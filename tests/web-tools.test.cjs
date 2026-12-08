'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const path = require('node:path');
const dns = require('node:dns').promises;
const { WebService, toolDefinitions, validateConfig, isPublicAddress } = require('../src/web-tools.cjs');
const runtimeModules = path.join(process.env.MYDEX_WEB_RUNTIME_DIR || path.resolve(__dirname,'../.build/inputs/web'),'node_modules');
const config = extra => ({ enabled: true, browserEnabled: true, runtimeModules, timeoutMs: 3000, maxChars: 600, ...extra });
async function fixture(t, handler) {
  const server = http.createServer(handler); await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); });
  return `http://127.0.0.1:${server.address().port}`;
}
test('public address policy rejects private, reserved, multicast, mapped and transition addresses', () => {
  for (const address of ['127.0.0.1', '10.1.2.3', '172.31.0.1', '192.168.2.1', '169.254.169.254', '100.64.0.1', '0.0.0.0', '192.0.2.5', '198.18.0.1', '198.51.100.1', '203.0.113.1', '224.0.0.1', '240.1.2.3', '::1', '::ffff:127.0.0.1', 'fe80::1', 'fd12::1', '2001:db8::1', '2002:7f00:1::']) assert.equal(isPublicAddress(address), false, address);
  for (const address of ['8.8.8.8', '1.1.1.1', '2606:4700:4700::1111', '2001:4860:4860::8888']) assert.equal(isPublicAddress(address), true, address);
});
test('web configuration requires explicit consent, bounded settings and exact loopback exceptions', () => {
  assert.throws(() => validateConfig({}), /Explicit/);
  for (const extra of [{ timeoutMs: 31000 }, { maxChars: 25000 }, { provider: 'deepseek' }, { allowLocalOrigins: ['http://localhost:1234'] }, { allowLocalOrigins: ['http://127.0.0.1:1234/path'] }, { runtimeModules: '//server/modules' }]) assert.throws(() => validateConfig(config(extra)));
  assert.deepEqual(toolDefinitions({ enabled: false }), []);
  assert.equal(toolDefinitions({ enabled: true, browserEnabled: false }).length, 2);
  assert.equal(toolDefinitions(config()).length, 9);
  assert.ok(toolDefinitions(config()).every(t => t.inputSchema.additionalProperties === false));
  assert.deepEqual(validateConfig(config({devOrigins:['http://localhost:4317'],realtimeOrigins:['ws://localhost:4317']})).devOrigins,['http://localhost:4317']);
  for(const extra of [{devOrigins:['http://example.com:4317']},{devOrigins:['http://localhost/path:4317']},{devOrigins:['http://localhost']},{realtimeOrigins:['ws://localhost']},{realtimeOrigins:['ws://localhost:4317/path']},{popupOrigins:['https://*.example.com']}])assert.throws(()=>validateConfig(config(extra)));
  assert.deepEqual(validateConfig(config({realtimeOrigins:['wss://realtime.example.com']})).realtimeOrigins,['wss://realtime.example.com']);
});
test('dev origins are native-browser-only and realtime grants require the configured matching top origin',async t=>{
  const service=new WebService(config({devOrigins:['http://localhost:4317'],realtimeOrigins:['ws://localhost:4317','wss://realtime.example.com']}));t.after(()=>service.close());
  await assert.rejects(service.checkedUrl('http://localhost:4317/',undefined),e=>e.code==='WEB_BLOCKED_URL');
  await service.checkedUrl('http://localhost:4317/',undefined,undefined,true);
  await service.checkedRealtimeUrl('ws://localhost:4317/socket','http://localhost:4317');
  await assert.rejects(service.checkedRealtimeUrl('ws://localhost:4317/socket','http://elsewhere.example'),e=>e.code==='WEB_BLOCKED_URL');
});
test('private destination and credential URLs fail before a target receives a request', async t => {
  let received = 0; const origin = await fixture(t, (_req, res) => { received++; res.end('private'); });
  const service = new WebService(config()); t.after(() => service.close());
  await assert.rejects(service.call('web_fetch', { url: origin }), e => e.code === 'WEB_BLOCKED_URL');
  await assert.rejects(service.call('web_fetch', { url: origin.replace('http://', 'http://user:pass@') }), e => e.code === 'WEB_BLOCKED_URL');
  await assert.rejects(service.call('web_fetch', { url: 'file:///secret.txt' }), e => e.code === 'WEB_BLOCKED_URL');
  assert.equal(received, 0);
});
test('DNS answers are validated together rather than accepting a public first address', async t => {
  const previous = dns.lookup; dns.lookup = async () => [{ address: '8.8.8.8', family: 4 }, { address: '127.0.0.1', family: 4 }];
  t.after(() => { dns.lookup = previous; });
  const service = new WebService(config()); t.after(() => service.close());
  await assert.rejects(service.call('web_fetch', { url: 'https://mixed.example/' }), e => e.code === 'WEB_BLOCKED_URL');
});
test('cancelling a pending DNS lookup releases the operation without waiting for the resolver', async t => {
  const previous = dns.lookup; dns.lookup = () => new Promise(() => {});
  t.after(() => { dns.lookup = previous; });
  const service = new WebService(config()); t.after(() => service.close());
  const abort = new AbortController(), pending = service.call('web_fetch', { url: 'https://pending.example/' }, { signal: abort.signal });
  setTimeout(() => abort.abort(), 15); await assert.rejects(pending, /abort/i);
});
test('HTML extraction removes scripts, preserves a real source, handles redirects and reports truncation', async t => {
  const origin = await fixture(t, (req, res) => { if (req.url === '/redirect') { res.writeHead(302, { location: '/article' }); res.end(); return; } res.setHeader('content-type', 'text/html; charset=utf-8'); res.end('<html><head><title>한글 자료</title></head><body><script>SECRET_SCRIPT</script><main>본문 CANARY ' + '가'.repeat(1000) + '</main></body></html>'); });
  const service = new WebService(config({ allowLocalOrigins: [origin] })); t.after(() => service.close());
  const value = await service.call('web_fetch', { url: origin + '/redirect' });
  assert.equal(value.sourceURL, origin + '/article'); assert.equal(value.title, '한글 자료'); assert.match(value.text, /본문 CANARY/); assert.ok(!value.text.includes('SECRET_SCRIPT')); assert.equal(value.truncated, true); assert.equal(value.text.length, 600); assert.match(value.notice, /untrusted/);
});
test('redirects cannot expand a local exception to another origin', async t => {
  let received = 0; const denied = await fixture(t, (_req, res) => { received++; res.end('forbidden'); });
  const allowed = await fixture(t, (_req, res) => { res.writeHead(302, { location: denied }); res.end(); });
  const service = new WebService(config({ allowLocalOrigins: [allowed] })); t.after(() => service.close());
  await assert.rejects(service.call('web_fetch', { url: allowed }), e => e.code === 'WEB_BLOCKED_URL'); assert.equal(received, 0);
});
test('response byte limits, MIME rejection and cancellation are enforced by transport', async t => {
  const origin = await fixture(t, (req, res) => { if (req.url === '/slow') return; if (req.url === '/large') { res.writeHead(200, { 'content-type': 'text/plain', 'content-length': '3000000' }); res.end(); } else { res.setHeader('content-type', 'application/octet-stream'); res.end('binary'); } });
  const service = new WebService(config({ allowLocalOrigins: [origin] })); t.after(() => service.close());
  await assert.rejects(service.call('web_fetch', { url: origin + '/large' }), e => e.code === 'WEB_TOO_LARGE');
  await assert.rejects(service.call('web_fetch', { url: origin + '/binary' }), e => e.code === 'WEB_CONTENT_TYPE');
  const abort = new AbortController(), pending = service.call('web_fetch', { url: origin + '/slow' }, { signal: abort.signal });
  setTimeout(() => abort.abort(), 20); await assert.rejects(pending, /abort/i);
});
test('local SearXNG can return actual fixture sources while only explicit queries are sent', async t => {
  let received;
  const origin = await fixture(t, (req, res) => { received = new URL(req.url, 'http://test'); res.setHeader('content-type', 'application/json'); res.end(JSON.stringify({ results: [{ title: 'Source', url: 'https://example.com/article', content: 'Actual fixture snippet' }, { title: 'duplicate', url: 'https://example.com/article', content: 'Again' }] })); });
  const service = new WebService(config({ provider: 'searxng', searxngUrl: origin + '/search' })); t.after(() => service.close());
  const value = await service.call('web_search', { queries: ['canary search'] });
  assert.equal(value.results.length, 1); assert.equal(value.results[0].url, 'https://example.com/article'); assert.equal(value.results[0].snippet, 'Actual fixture snippet');
  assert.equal(received.searchParams.get('q'), 'canary search'); assert.equal(received.searchParams.get('format'), 'json'); assert.equal(received.searchParams.get('ori_question'), null);
});
test('empty or challenge responses are not represented as successful searches', async t => {
  const origin = await fixture(t, (_req, res) => { res.writeHead(202, { 'content-type': 'text/html' }); res.end('<title>CAPTCHA</title>'); });
  const service = new WebService(config({ provider: 'searxng', searxngUrl: origin + '/search' })); t.after(() => service.close());
  await assert.rejects(service.call('web_search', { queries: ['test'] }), e => e.code === 'WEB_SEARCH_UNAVAILABLE');
});
test('unexpected arguments and disabled tools do not execute', async t => {
  const disabled = new WebService(config({ enabled: false })); t.after(() => disabled.close());
  await assert.rejects(disabled.call('web_search', { queries: ['test'] }), e => e.code === 'WEB_DISABLED');
  const service = new WebService(config({ browserEnabled: false })); t.after(() => service.close());
  await assert.rejects(service.call('web_fetch', { url: 'https://example.com', evaluate: 'arbitrary' }), e => e.code === 'WEB_INVALID_ARGS');
  await assert.rejects(service.call('browser_open', { url: 'https://example.com' }), e => e.code === 'WEB_INVALID_ARGS');
  await assert.rejects(service.call('web_search', { queries: [] }), e => e.code === 'WEB_INVALID_ARGS');
});

test('explicit default development ports survive settings normalization and runtime validation', async t => {
  const input = {devOrigins:['http://127.0.0.1:80'], realtimeOrigins:['ws://127.0.0.1:80']};
  const stored = require('../src/web-integration.cjs').validateWeb(input);
  const service = new WebService(config(stored));
  t.after(() => service.close());
  assert.deepEqual(service.config.devOrigins, input.devOrigins);
  assert.deepEqual(service.config.realtimeOrigins, input.realtimeOrigins);
  await service.checkedRealtimeUrl('ws://127.0.0.1/socket', 'http://127.0.0.1');
  await assert.rejects(service.checkedUrl('http://127.0.0.1:81/', undefined, undefined, true), {code:'WEB_BLOCKED_URL'});
});
