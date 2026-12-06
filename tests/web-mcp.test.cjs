'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const http = require('node:http');

test('stdio MCP advertises the real tools and returns bounded UTF-8 text without protocol noise', { timeout: 10000 }, async t => {
  const server = http.createServer((_req, res) => { res.setHeader('content-type', 'text/plain; charset=utf-8'); res.end('한글 MCP CANARY'); });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const origin = `http://127.0.0.1:${server.address().port}`, directory = fs.mkdtempSync(path.join(os.tmpdir(), 'mydex-web-mcp-'));
  const config = path.join(directory, 'web.json'); fs.writeFileSync(config, JSON.stringify({ enabled: true, browserEnabled: true, timeoutMs: 3000, allowLocalOrigins: [origin] }));
  const child = spawn(process.execPath, [path.resolve(__dirname, '../src/web-mcp.cjs'), '--config', config], { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
  let buffer = '', stderr = '', sequence = 0; const pending = new Map(), outputs = [];
  child.stdout.setEncoding('utf8'); child.stderr.setEncoding('utf8'); child.stderr.on('data', value => { stderr += value; });
  child.stdout.on('data', value => { buffer += value; let index; while ((index = buffer.indexOf('\n')) >= 0) { const line = buffer.slice(0, index); buffer = buffer.slice(index + 1); const message = JSON.parse(line); outputs.push(message); const callback = pending.get(message.id); if (callback) { pending.delete(message.id); callback(message); } } });
  function call(method, params) { const id = ++sequence; return new Promise(resolve => { pending.set(id, resolve); child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n'); }); }
  t.after(async () => { child.stdin.end(); await new Promise(resolve => { if (child.exitCode !== null) resolve(); else child.once('exit', resolve); }); server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); fs.rmSync(directory, { recursive: true, force: true }); });
  const initialized = await call('initialize', { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'test', version: '1' } });
  assert.equal(initialized.result.serverInfo.name, 'mydex-web');
  const tools = (await call('tools/list')).result.tools; assert.equal(tools.length, 9); assert.ok(tools.some(tool => tool.name === 'browser_click'));assert.ok(tools.some(tool=>tool.name==='browser_upload'));assert.ok(tools.some(tool=>tool.name==='browser_session_clear'));
  const value = await call('tools/call', { name: 'web_fetch', arguments: { url: origin } });
  assert.match(value.result.content[0].text, /한글 MCP CANARY/); assert.ok(!value.result.isError);
  const blocked = await call('tools/call', { name: 'web_fetch', arguments: { url: 'http://127.0.0.1:1' } });
  assert.equal(blocked.result.isError, true); assert.equal(JSON.parse(blocked.result.content[0].text).error.code, 'WEB_BLOCKED_URL');
  assert.equal((await call('ping')).result.constructor, Object); assert.equal(stderr, ''); assert.ok(outputs.every(m => m.jsonrpc === '2.0'));
});
