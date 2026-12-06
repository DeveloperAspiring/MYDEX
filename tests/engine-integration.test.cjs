'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const { Engine } = require('../src/engine.cjs');
const { writeEngineConfig } = require('../src/settings.cjs');

const executablePath = process.env.MYDEX_ENGINE_EXE;
function completed(engine, timeout = 20000) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => { engine.off('notification', on); reject(new Error('Engine turn completion timed out.')); }, timeout);
    function on(n) { if (n.method === 'turn/completed') { clearTimeout(timer); engine.off('notification', on); resolve(n.params); } }
    engine.on('notification', on);
  });
}

function output(res, sequence, items, text) {
  res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' });
  const response = { id: 'resp_mydex_'+sequence, object: 'response', created_at: 1, status: 'in_progress', model: 'mydex-fixture', output: [] };
  const event = (type, data) => res.write('event: '+type+'\ndata: '+JSON.stringify({ type, ...data })+'\n\n');
  event('response.created', { response });
  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    event('response.output_item.added', { output_index: i, item: item.type === 'message' ? { ...item, content: [] } : { ...item, arguments: '' } });
    if (item.type === 'message') {
      event('response.content_part.added', { item_id: item.id, output_index: i, content_index: 0, part: { type: 'output_text', text: '', annotations: [] } });
      event('response.output_text.delta', { item_id: item.id, output_index: i, content_index: 0, delta: text });
      event('response.output_text.done', { item_id: item.id, output_index: i, content_index: 0, text });
    } else event('response.function_call_arguments.delta', { item_id: item.id, output_index: i, delta: item.arguments });
    event('response.output_item.done', { output_index: i, item });
  }
  event('response.completed', { response: { ...response, status: 'completed', output: items, usage: { input_tokens: 10, output_tokens: 5, total_tokens: 15 } } });
  res.end();
}

test('copied native app-server: no-login local responses, 5 turns and tool output roundtrip', { skip: !executablePath, timeout: 90000 }, async t => {
  assert.ok(path.isAbsolute(executablePath)); assert.ok(fs.existsSync(executablePath));
  const testRoot = path.resolve(__dirname, '../.build/test-runs/agents/engine-impl/runs');
  fs.mkdirSync(testRoot, { recursive: true });
  const root = fs.mkdtempSync(path.join(testRoot, 'native-'));
  const home = path.join(root, 'home'); const cwd = path.join(root, 'workspace');
  fs.mkdirSync(cwd, { recursive: true });
  fs.writeFileSync(path.join(cwd, 'fixture.txt'), 'MYDEX_TOOL_FIXTURE_OK\n');
  let requestCount = 0, toolPhase = false, toolIssued = false, toolOutputSeen = false, offeredToolNames = [], stall = false, stallReceived;
  const openResponses = new Set();
  const requests = [], diagnostics = [], notifications = [];
  const server = http.createServer((req, res) => {
    if (req.method !== 'POST' || !req.url.endsWith('/responses')) { res.writeHead(404); res.end(); return; }
    const chunks = []; req.on('data', c => chunks.push(c)); req.on('end', () => {
      let body; try { body = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { res.writeHead(400); res.end('JSON expected'); return; }
      requestCount++; requests.push(body);
      if (stall) {
        openResponses.add(res); res.on('close', () => openResponses.delete(res));
        res.writeHead(200, { 'Content-Type': 'text/event-stream' });
        res.write('event: response.created\ndata: '+JSON.stringify({ type: 'response.created', response: { id: 'resp_stall', status: 'in_progress', output: [] } })+'\n\n');
        stallReceived?.();
        return;
      }
      const tools = [];
      for (const tool of body.tools || []) {
        if (tool.type === 'namespace') for (const sub of tool.tools || []) tools.push({ ...sub, namespace: tool.name });
        else tools.push(tool);
      }
      offeredToolNames = tools.map(x => x.name);
      if (toolPhase && !toolIssued) {
        const tool = tools.find(x => x.name === 'shell_command') || tools.find(x => x.name === 'exec_command');
        if (!tool) { res.writeHead(500); res.end('No shell tool offered: '+offeredToolNames.join(',')); return; }
        toolIssued = true;
        const command = `Get-Content -LiteralPath '${path.join(cwd, 'fixture.txt').replaceAll("'", "''")}'`;
        const args = tool.name === 'exec_command' ? { cmd: command, workdir: cwd, max_output_tokens: 1000 } : { command, workdir: cwd, timeout_ms: 10000 };
        const item = { id: 'fc_mydex_1', type: 'function_call', call_id: 'call_mydex_1', name: tool.name, arguments: JSON.stringify(args), ...(tool.namespace ? { namespace: tool.namespace } : {}) };
        output(res, requestCount, [item]);
      } else {
        if (toolPhase) toolOutputSeen ||= JSON.stringify(body.input || []).includes('MYDEX_TOOL_FIXTURE_OK');
        const text = '로컬 응답 '+requestCount;
        output(res, requestCount, [{ id: 'msg_mydex_'+requestCount, type: 'message', role: 'assistant', status: 'completed', content: [{ type: 'output_text', text, annotations: [] }] }], text);
      }
    });
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const baseUrl = `http://127.0.0.1:${server.address().port}/v1`;
  writeEngineConfig(home, { model: 'mydex-fixture', timeoutMs: 15000 }, baseUrl);
  const engine = new Engine({ executablePath, home, cwd, model: 'mydex-fixture', baseUrl, timeoutMs: 20000 });
  engine.on('diagnostic', d => diagnostics.push(d));
  engine.on('notification', n => notifications.push(n));
  // The test authorizes only its exact harmless fixture read, as a one-time UI decision.
  // Application code never autoaccepts requests.
  engine.on('serverRequest', r => {
    const knownFixtureRead = r.method === 'item/commandExecution/requestApproval' && JSON.stringify(r.params).includes('Get-Content') && JSON.stringify(r.params).includes('fixture.txt');
    engine.respondApproval({ requestId: r.id, decision: knownFixtureRead ? 'accept' : 'decline' });
  });
  t.after(async () => { await engine.stop(); for (const res of openResponses) res.destroy(); await new Promise(resolve => server.close(resolve)); fs.rmSync(root, { recursive: true, force: true }); });
  await engine.start();
  const started = await engine.startThread();
  const threadId = started.thread.id;
  assert.ok(threadId); assert.equal(engine.state, 'ready');
  for (let i = 0; i < 5; i++) {
    const done = completed(engine); await engine.sendTurn({ threadId, text: 'fixture local turn '+i });
    const result = await done;
    assert.equal(result.turn.status, 'completed', JSON.stringify({ turn: result.turn, diagnostics: diagnostics.slice(-3) }));
  }
  assert.ok(notifications.some(n => n.method === 'item/agentMessage/delta' && /로컬 응답/.test(n.params.delta)));
  toolPhase = true;
  const toolDone = completed(engine, 30000); await engine.sendTurn({ threadId, text: 'fixture read the local fixture.txt using a tool' });
  const toolResult = await toolDone;
  assert.equal(toolResult.turn.status, 'completed', JSON.stringify({ turn: toolResult.turn, diagnostics: diagnostics.slice(-3) }));
  assert.ok(toolIssued, 'native engine advertised a supported shell tool');
  assert.ok(toolOutputSeen, 'native shell result was returned to the next local Responses request: '+JSON.stringify({ offeredToolNames, lastInput: requests.at(-1)?.input?.slice(-3), diagnostics: diagnostics.slice(-3), completedItems: notifications.filter(n=>n.method==='item/completed').slice(-3) }));
  assert.ok(requestCount >= 7);
  stall = true;
  const stalled = new Promise(resolve => { stallReceived = resolve; });
  const interrupted = completed(engine);
  const active = await engine.sendTurn({ threadId, text: 'fixture cancellation test' });
  await stalled;
  await engine.interrupt({ threadId, turnId: active.turn.id });
  assert.equal((await interrupted).turn.status, 'interrupted');
  assert.equal(fs.existsSync(path.join(home, 'auth.json')), false);
  for (const request of requests) assert.equal(request.model, 'mydex-fixture');
  t.diagnostic(JSON.stringify({ requestCount, threadId, fiveTurns: true, toolOutputSeen, interrupted: true, offeredToolNames, authFileCreated: false }));
});
