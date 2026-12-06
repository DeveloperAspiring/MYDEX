'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const os = require('node:os');
const { spawnSync } = require('node:child_process');
const { Engine } = require('../src/engine.cjs');
const { NativeFeatures } = require('../src/native-features.cjs');
const { writeEngineConfig } = require('../src/settings.cjs');
const executablePath = process.env.MYDEX_ENGINE_EXE;

function response(res, items) {
  res.writeHead(200, { 'content-type': 'text/event-stream' });
  const event = (type, data) => res.write('event: ' + type + '\ndata: ' + JSON.stringify({ type, ...data }) + '\n\n');
  event('response.created', { response: { id: 'resp_features', status: 'in_progress', output: [] } });
  items.forEach((item, output_index) => { event('response.output_item.added', { output_index, item }); event('response.output_item.done', { output_index, item }); });
  event('response.completed', { response: { id: 'resp_features', status: 'completed', output: items, usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 } } });
  res.end();
}
const message = text => ({ id: 'msg_feature', type: 'message', role: 'assistant', status: 'completed', content: [{ type: 'output_text', text, annotations: [] }] });
const tools = body => (body.tools ?? []).flatMap(tool => tool.type === 'namespace' ? tool.tools.map(child => ({ ...child, namespace: tool.name })) : [tool]);
function notice(engine, predicate, ms = 15000) {
  let handler, timer;
  const promise = new Promise((resolve, reject) => { handler = event => { if (predicate(event)) resolve(event); }; engine.on('notification', handler); timer = setTimeout(() => reject(new Error('Native feature notification timed out.')), ms); });
  return promise.finally(() => { clearTimeout(timer); engine.off('notification', handler); });
}

async function setup(t, mcp = false) {
  assert.ok(typeof executablePath==='string'&&path.isAbsolute(executablePath),'Set an explicit absolute MYDEX_ENGINE_EXE for the controlled fixture.');
  assert(!executablePath.split(/[\\/]/).some(part=>/^(WindowsApps|\.codex)$/i.test(part)),'Do not test against an installation or authentication directory.');
  assert(fs.lstatSync(executablePath).isFile()&&!fs.lstatSync(executablePath).isSymbolicLink(),'A selected ordinary executable is required.');
  const runs = path.resolve(os.tmpdir(),'mydex-native-features-fixtures'); fs.mkdirSync(runs, { recursive: true });
  const root = fs.mkdtempSync(path.join(runs, 'native-')), workspace = path.join(root, 'workspace'), home = path.join(root, 'data/engine'); fs.mkdirSync(workspace, { recursive: true });
  const projectSkill = path.join(workspace, '.agents/skills/feature/SKILL.md'), dataSkill = path.join(root, 'data/skills/data-feature/SKILL.md');
  for (const [file, name, marker] of [[projectSkill, 'native-feature-skill', 'PROJECT_SKILL_CANARY'], [dataSkill, 'native-data-skill', 'DATA_SKILL_CANARY']]) { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, `---\nname: ${name}\ndescription: Local native feature fixture\n---\n${marker}\n`); }
  const mcpFile = path.join(root, 'fixture-mcp.cjs');
  fs.writeFileSync(mcpFile, `let b='';process.stdin.setEncoding('utf8');process.stdin.on('data',c=>{b+=c;let i;while((i=b.indexOf('\\n'))>=0){let m;try{m=JSON.parse(b.slice(0,i));}catch{b=b.slice(i+1);continue;}b=b.slice(i+1);if(m.id===undefined)continue;let result;if(m.method==='initialize')result={protocolVersion:'2024-11-05',capabilities:{tools:{}},serverInfo:{name:'native-feature-local',version:'1'}};else if(m.method==='tools/list')result={tools:[{name:'feature_echo',description:'Controlled local echo fixture',inputSchema:{type:'object',properties:{text:{type:'string'}},required:['text']}}]};else if(m.method==='tools/call')result={content:[{type:'text',text:'MCP_FEATURE_OUTPUT:'+m.params.arguments.text}]};else {process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:m.id,error:{code:-32601,message:'unsupported'}})+'\\n');continue;}process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:m.id,result})+'\\n');}});`);
  const localMcpServers = mcp ? [{ id: 'feature_local', command: process.execPath, args: [mcpFile], workspace, enabled: true }] : [];
  const requests = [], events = [], diagnostics = [], sockets = new Set(); let mcpIssued = false;
  const server = http.createServer((req, res) => {
    const chunks = []; req.on('data', chunk => chunks.push(chunk)); req.on('end', () => {
      try {
        const body = JSON.parse(Buffer.concat(chunks)); requests.push(body);
        if (mcp && !mcpIssued) {
          const tool = tools(body).find(tool => tool.name === 'feature_echo');
          if (!tool) throw new Error('Native MCP tool was not advertised.');
          mcpIssued = true; response(res, [{ type: 'function_call', id: 'fc_mcp_features', call_id: 'call_mcp_features', name: tool.name, namespace: tool.namespace, arguments: JSON.stringify({ text: 'LOCAL_CANARY' }) }]);
        } else response(res, [message('NATIVE_FEATURE_FIXTURE_RESPONSE')]);
      } catch (error) { diagnostics.push({ fixtureError: String(error) }); res.destroy(error); }
    });
  });
  server.on('connection', socket => { sockets.add(socket); socket.on('close', () => sockets.delete(socket)); });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const baseUrl = `http://127.0.0.1:${server.address().port}/v1`, model = 'mydex-coder:20b';
  writeEngineConfig(home, { model, workspace, timeoutMs: 30000, localMcpServers }, baseUrl);
  const engine = new Engine({ executablePath, home, cwd: workspace, baseUrl, model, timeoutMs: 35000, localMcpServers });
  engine.on('notification', event => events.push(event)); engine.on('diagnostic', event => diagnostics.push(event));
  engine.on('serverRequest', request => {
    if (request.method === 'mcpServer/elicitation/request') engine.respondElicitation({ requestId: request.id, action: 'accept', content: {} });
    else engine.respondApproval({ requestId: request.id, decision: 'decline' });
  });
  await engine.start(); const native = new NativeFeatures({ engine, workspace });
  t.after(async () => { await native.dispose(); await engine.stop(); for (const socket of sockets) socket.destroy(); await new Promise(resolve => server.close(resolve)); assert(path.resolve(root).startsWith(runs+path.sep+'native-')); fs.rmSync(root,{recursive:true,force:true}); });
  return { root, workspace, home, engine, native, requests, events, diagnostics, projectSkill, dataSkill };
}

test('copied native command/exec streams bounded terminal output and supports targeted cancellation', { skip: !executablePath, timeout: 45000 }, async t => {
  const { native } = await setup(t);
  const result = await native.terminalRun({ command: "[Console]::Out.Write('NATIVE_TERMINAL'); [Console]::Error.Write('NATIVE_STDERR')" });
  assert.equal(result.exitCode, 0); assert.equal(result.stdout, 'NATIVE_TERMINAL'); assert.equal(result.stderr, 'NATIVE_STDERR'); assert.equal(result.truncated, false);
  let outputSeen; const seen = new Promise(resolve => { outputSeen = resolve; });
  const handler = event => { if (event.type === 'output' && Buffer.from(event.deltaBase64, 'base64').toString().includes('WAITING')) outputSeen(); };
  native.on('terminal', handler);
  const running = native.terminalRun({ command: "[Console]::Out.Write('WAITING'); Start-Sleep -Seconds 30", timeoutMs: 40000 });
  await seen; assert.equal((await native.terminalCancel()).ok, true); const cancelled = await running; assert.equal(cancelled.cancelled, true);
  native.off('terminal', handler);
  const capped = await native.terminalRun({ command: "[Console]::Out.Write(('x' * 300000))" });
  assert.equal(capped.truncated, true); assert.ok(Buffer.byteLength(capped.stdout) <= 256 * 1024);
});

test('copied native fork, explicit local skill selection, compact and review remain on the local fixture', { skip: !executablePath, timeout: 45000 }, async t => {
  const { root, workspace, engine, native, requests, events, projectSkill, dataSkill } = await setup(t);
  fs.writeFileSync(path.join(workspace, 'fixture.txt'), 'LOCAL_DIFF_CANARY\n');
  const git = spawnSync('git', ['init', '-q', workspace], { windowsHide: true, encoding: 'utf8' }); assert.equal(git.status, 0, git.stderr);
  const { thread } = await engine.startThread();
  assert.equal(thread.historyMode, 'paginated');
  let done = notice(engine, event => event.method === 'turn/completed' && event.params.threadId === thread.id);
  await engine.sendTurn({ threadId: thread.id, text: 'Use these explicitly selected local fixture skills.', skillPaths: [projectSkill, dataSkill] });
  const sourceTurn = (await done).params.turn;
  assert.equal(sourceTurn.status, 'completed');
  assert.ok(JSON.stringify(requests).includes('PROJECT_SKILL_CANARY')); assert.ok(JSON.stringify(requests).includes('DATA_SKILL_CANARY'));
  assert.ok(!JSON.stringify(requests).includes('reverse-engineer-anything'), 'automatic original/global skill catalog must not be transmitted');
  const fork = await native.forkThread(thread.id); assert.notEqual(fork.thread.id, thread.id); assert.equal(fork.modelProvider, 'mydex_local');
  assert.equal(fork.thread.historyMode, 'paginated');
  const beforeRevert = await engine.request('thread/read', { threadId: thread.id, includeTurns: true });
  const inferenceCount = requests.length;
  await native.revertThread({ threadId: fork.thread.id, beforeTurnId: sourceTurn.id });
  const sourceAfter = await engine.request('thread/read', { threadId: thread.id, includeTurns: true });
  const branchAfter = await engine.request('thread/read', { threadId: fork.thread.id, includeTurns: true });
  assert.deepEqual(sourceAfter.thread.turns.map(turn => turn.id), beforeRevert.thread.turns.map(turn => turn.id));
  assert.ok(!branchAfter.thread.turns.some(turn => turn.id === sourceTurn.id));
  assert.equal(requests.length, inferenceCount, 'fork/revert must not invoke inference');
  const legacy = await engine.request('thread/start', { ...engine.threadOptions(), ephemeral: false, historyMode: 'legacy', allowProviderModelFallback: false });
  assert.equal(legacy.thread.historyMode, 'legacy');
  const legacyDone = notice(engine, event => event.method === 'turn/completed' && event.params.threadId === legacy.thread.id);
  await engine.sendTurn({ threadId: legacy.thread.id, text: 'Persist this legacy fixture without migrating it.' }); await legacyDone;
  assert.equal((await engine.resumeThread(legacy.thread.id)).thread.historyMode, 'legacy');
  const legacyFork = await native.forkThread(legacy.thread.id);
  await assert.rejects(native.revertThread({ threadId: legacyFork.thread.id, beforeTurnId: sourceTurn.id }), /paginated history/);
  const compacted = notice(engine, event => event.params.threadId === thread.id && (event.method === 'thread/compacted' || (event.method === 'item/completed' && event.params.item?.type === 'contextCompaction')));
  const compactTurnDone = notice(engine, event => event.method === 'turn/completed' && event.params.threadId === thread.id);
  assert.equal((await native.compactThread(thread.id)).accepted, true); await compacted; await compactTurnDone;
  done = notice(engine, event => event.method === 'turn/completed' && event.params.threadId === thread.id);
  const review = await native.reviewThread({ threadId: thread.id, target: { type: 'uncommittedChanges' } });
  assert.equal(review.reviewThreadId, thread.id); assert.equal((await done).params.turn.status, 'completed');
  assert.ok(requests.every(request => request.model === 'mydex-coder:20b'));
  const contextWindow = events.find(event => event.method === 'thread/tokenUsage/updated')?.params.tokenUsage?.modelContextWindow;
  assert.ok(Number.isInteger(contextWindow) && contextWindow > 0 && contextWindow <= 16384, 'native context must honor the local configured limit, including engine headroom');
  fs.writeFileSync(path.join(root, 'feature-summary.json'), JSON.stringify({ fork: true, revertBranch: true, revertOriginalPreserved: true, revertInferenceRequests: 0, compact: true, review: true, projectSkill: true, dataSkill: true, requestCount: requests.length, contextWindow, notifications: [...new Set(events.map(event => event.method))] }, null, 2));
});

test('explicit local stdio MCP configuration advertises tools and typed one-time elicitation completes the call', { skip: !executablePath, timeout: 30000 }, async t => {
  const { engine, requests, events } = await setup(t, true);
  const { thread } = await engine.startThread();
  const done = notice(engine, event => event.method === 'turn/completed' && event.params.threadId === thread.id);
  await engine.sendTurn({ threadId: thread.id, text: 'Run the explicitly registered local fixture MCP tool.' });
  assert.equal((await done).params.turn.status, 'completed');
  assert.ok(JSON.stringify(requests).includes('MCP_FEATURE_OUTPUT:LOCAL_CANARY'));
  assert.ok(events.some(event => event.method === 'serverRequest/resolved'));
  const status = await engine.request('mcpServerStatus/list', {});
  assert.ok(status.data.some(server => server.name === 'feature_local'));
  assert.ok(requests.every(request => request.model === 'mydex-coder:20b'));
  t.diagnostic(JSON.stringify({ localStdioMcp: true, typedElicitation: true, statusRead: !!status }));
});
