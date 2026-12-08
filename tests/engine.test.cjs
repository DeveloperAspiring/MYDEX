'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter, once } = require('node:events');
const { PassThrough, Writable } = require('node:stream');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Engine, childEnvironment } = require('../src/engine.cjs');

function setup(t, responder) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mydex-engine-test-'));
  const writes = [];
  const child = new EventEmitter();
  child.stdout = new PassThrough(); child.stderr = new PassThrough(); child.pid = null;
  child.kill = () => { setImmediate(() => child.emit('close', 0, null)); return true; };
  child.stdin = new Writable({ write(chunk, encoding, done) {
    for (const line of chunk.toString().trim().split('\n')) {
      const m = JSON.parse(line); writes.push(m);
      if (m.method === 'initialize') setImmediate(() => child.stdout.write(JSON.stringify({ id: m.id, result: { userAgent: 'fixture' } }) + '\n'));
      else if (responder) responder(m, child);
    }
    done();
  }});
  child.stdin.on('finish', () => setImmediate(() => child.emit('close', 0, null)));
  const calls = [];
  const engine = new Engine({ executablePath: process.execPath, home: path.join(dir, 'home'), cwd: dir, model: 'local-fixture', baseUrl: 'http://127.0.0.1:1234/private/v1', timeoutMs: 120, spawnFactory: (...args) => { calls.push(args); return child; } });
  t.after(async () => { await engine.stop(); fs.rmSync(dir, { recursive: true, force: true }); });
  return { engine, child, writes, calls };
}
test('native resolution and thread completion invalidate pending approval replies',async t=>{
  const {engine}=setup(t);await engine.start();
  engine._message({id:71,method:'item/tool/requestUserInput',params:{threadId:'child',questions:[{id:'q'}]}});
  engine._message({method:'serverRequest/resolved',params:{threadId:'child',requestId:71}});
  assert.throws(()=>engine.respondInput({requestId:71,answers:{}}),/no longer pending/);
  engine._message({id:72,method:'item/commandExecution/requestApproval',params:{threadId:'child'}});
  engine._message({method:'turn/completed',params:{threadId:'child',turn:{id:'t',status:'interrupted'}}});
  assert.throws(()=>engine.respondApproval({requestId:72,decision:'accept'}),/no longer pending/);
});

test('review root completion clears the internal live turn while interrupts keep its native ID',async t=>{
  const {engine,writes,child}=setup(t,(message)=>{if(message.method==='turn/interrupt')setImmediate(()=>child.stdout.write(JSON.stringify({id:message.id,result:{ok:true}})+'\n'));});await engine.start();
  engine._message({method:'turn/started',params:{threadId:'review-thread',turn:{id:'internal-turn',rootTurnId:'review-root',status:'inProgress'}}});
  assert.equal(engine.liveTurns.get('review-thread').turnId,'internal-turn');assert.equal(engine.liveTurns.get('review-thread').rootTurnId,'review-root');
  await engine.interruptAll();assert.deepEqual(writes.find(message=>message.method==='turn/interrupt').params,{threadId:'review-thread',turnId:'internal-turn'});
  engine._message({method:'turn/completed',params:{threadId:'review-thread',turn:{id:'review-root',rootTurnId:'review-root',status:'completed'}}});
  assert.equal(engine.liveTurns.has('review-thread'),false);assert.equal(engine.finishedTurns.has('review-thread:review-root'),true);
  engine._message({method:'turn/started',params:{threadId:'review-thread',turn:{id:'next-internal',rootTurnId:'review-root',status:'inProgress'}}});
  assert.equal(engine.liveTurns.has('review-thread'),false);
});

test('starts a private stdio server and sends the negotiated initialization', async t => {
  const { engine, writes, calls } = setup(t);
  await Promise.all([engine.start(), engine.start()]);
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0][1], ['app-server', '--stdio', '--strict-config']);
  assert.equal(calls[0][2].windowsHide, true);
  assert.equal(calls[0][2].shell, false);
  assert.equal(calls[0][2].env.CODEX_HOME, engine.options.home);
  assert.equal(writes[0].method, 'initialize');
  assert.equal(writes[0].params.capabilities.requiredHumanApproval, true);
  assert.equal(writes[1].method, 'initialized');
  assert.equal(engine.state, 'ready');
});

test('correlates out-of-order replies and preserves fragmented UTF-8 notifications', async t => {
  const { engine, child, writes } = setup(t); await engine.start();
  const a = engine.request('thread/read', { threadId: 'a' });
  const b = engine.request('thread/read', { threadId: 'b' });
  const aa = writes.find(x => x.params?.threadId === 'a');
  const bb = writes.find(x => x.params?.threadId === 'b');
  const notice = once(engine, 'notification');
  const bytes = Buffer.from(JSON.stringify({ method: 'item/agentMessage/delta', params: { delta: '로컬 응답🙂' } }) + '\n');
  for (let i = 0; i < bytes.length; i += 2) child.stdout.write(bytes.subarray(i, i + 2));
  child.stdout.write(JSON.stringify({ id: bb.id, result: 'B' }) + '\r\n' + JSON.stringify({ id: aa.id, result: 'A' }) + '\n');
  assert.equal(await a, 'A'); assert.equal(await b, 'B');
  assert.equal((await notice)[0].params.delta, '로컬 응답🙂');
});

test('thread creation explicitly preserves local provider and sandbox/approval boundaries', async t => {
  const { engine, writes } = setup(t, (m, c) => { if (m.method) setImmediate(() => c.stdout.write(JSON.stringify({ id: m.id, result: { thread: { id: 'thread-1' } } }) + '\n')); });
  await engine.start(); await engine.startThread();
  const params = writes.find(x => x.method === 'thread/start').params;
  assert.equal(params.modelProvider, 'mydex_local'); assert.equal(params.model, 'local-fixture');
  assert.equal(params.sandbox, 'workspace-write'); assert.equal(params.approvalPolicy, 'on-request');
  assert.equal(params.approvalsReviewer, 'user'); assert.equal(params.allowProviderModelFallback, false);
  assert.equal(params.historyMode, 'paginated');
  assert.equal(params.config.model_providers.mydex_local.requires_openai_auth, false);
  assert.equal(params.config.model_providers.mydex_local.base_url, engine.options.baseUrl);
  assert.equal(params.config.agents.enabled,true);assert.equal(params.config.agents.max_concurrent_threads_per_session,1);assert.equal(Object.hasOwn(params.config.agents,'default_subagent_model'),false);assert.equal(params.config.features.default_mode_request_user_input,true);assert.equal(params.config.features.code_mode,true);
  await engine.sendTurn({ threadId: 'thread-1', text: 'hello' });
  assert.deepEqual(writes.find(x => x.method === 'turn/start').params.input, [{ type: 'text', text: 'hello', text_elements: [] }]);
  await assert.rejects(engine.request('account/login/start', { type: 'chatgpt' }), /local-only/);
  await assert.rejects(engine.request('config/value/write', {}), /local-only/);
});

test('forwards server approvals without autoaccept and permits only one-time decisions', async t => {
  const { engine, child, writes } = setup(t); await engine.start();
  const notice = once(engine, 'serverRequest');
  child.stdout.write(JSON.stringify({ id: 'approval-3', method: 'item/commandExecution/requestApproval', params: { command: 'echo test' } }) + '\n');
  assert.equal((await notice)[0].id, 'approval-3');
  assert.equal(writes.some(x => x.id === 'approval-3'), false);
  assert.throws(() => engine.respondApproval({ requestId: 'approval-3', decision: 'acceptForSession' }), /one-time/);
  engine.respondApproval({ requestId: 'approval-3', decision: 'decline' });
  assert.deepEqual(writes.at(-1), { id: 'approval-3', result: { decision: 'decline' } });
  assert.throws(() => engine.respondApproval({ requestId: 'approval-3', decision: 'accept' }), /no longer/);
});

test('unknown request types cannot be approved', async t => {
  const { engine, child, writes } = setup(t); await engine.start();
  child.stdout.write(JSON.stringify({ id: 99, method: 'account/chatgptAuthTokens/refresh', params: {} }) + '\n');
  assert.throws(() => engine.respondApproval({ requestId: 99, decision: 'accept' }), /not supported/);
  engine.respondApproval({ requestId: 99, decision: 'decline' });
  assert.equal(writes.at(-1).error.code, -32601);
});

test('legacy approval responses map explicit accept/decline without persistent policy', async t => {
  const { engine, child, writes } = setup(t); await engine.start();
  child.stdout.write(JSON.stringify({ id: 9, method: 'execCommandApproval', params: {} }) + '\n');
  engine.respondApproval({ requestId: 9, decision: 'accept' });
  assert.deepEqual(writes.at(-1).result, { decision: 'approved' });
});

test('propagates engine errors and timeouts without retrying', async t => {
  const { engine, child, writes } = setup(t); await engine.start();
  const failed = engine.request('model/list'); const id = writes.at(-1).id;
  child.stdout.write(JSON.stringify({ id, error: { code: -32000, message: 'model unavailable' } }) + '\n');
  await assert.rejects(failed, error => error.code === -32000 && error.message === 'model unavailable');
  await assert.rejects(engine.request('thread/read'), /timed out.*not retried/);
  assert.equal(writes.filter(x => x.method === 'thread/read').length, 1);
  assert.equal(engine.pending.size, 0);
});

test('stopping rejects pending requests and clears ownership', async t => {
  const { engine } = setup(t); await engine.start();
  const pending = engine.request('thread/read'); const assertion = assert.rejects(pending, /stopped/);
  await engine.stop(); await assertion;
  assert.equal(engine.state, 'stopped'); assert.equal(engine.child, null);
  assert.equal(engine.pending.size, 0);
});

test('child environment strips cloud credentials and proxies while preserving a chosen local credential', () => {
  const env = childEnvironment({ home: 'C:/private-home', apiKeyEnv: 'LOCAL_LLM_KEY', parentEnv: { PATH: 'safe-path', APPDATA: 'safe-data', OPENAI_API_KEY: 'remote', CHATGPT_TOKEN: 'cloud', HTTPS_PROXY: 'https://proxy.invalid', NODE_OPTIONS: '--require evil', LOCAL_LLM_KEY: 'local' }, extraEnv: { OPENAI_API_KEY: 'remote-extra', MYDEX_TEST: 'test' } });
  assert.deepEqual(env, { PATH: 'safe-path', APPDATA: path.join('C:/private-home','profile/AppData/Roaming'), LOCALAPPDATA:path.join('C:/private-home','profile/AppData/Local'),USERPROFILE:path.join('C:/private-home','profile'),HOMEDRIVE:'C:',HOMEPATH:'\\private-home\\profile', MYDEX_TEST: 'test', LOCAL_LLM_KEY: 'local', CODEX_HOME: 'C:/private-home', NO_COLOR: '1' });
});

test('rejects remote provider URLs and redacts configured tokens from diagnostics', () => {
  assert.throws(() => new Engine({ executablePath: process.execPath, home: process.cwd(), cwd: process.cwd(), model: 'x', baseUrl: 'https://api.openai.com/v1' }), /loopback/);
  const engine = new Engine({ executablePath: process.execPath, home: process.cwd(), cwd: process.cwd(), model: 'x', baseUrl: 'http://127.0.0.1:1/v1', extraEnv: { MYDEX_SECRET: 'fixture-secret-value' } });
  assert.equal(engine.redact('Bearer token-123 fixture-secret-value'), 'Bearer [REDACTED] [REDACTED]');
});

test('question responses match pending IDs, preserve options and redact secret answers',async t=>{
  const {engine,child,writes}=setup(t);await engine.start();
  child.stdout.write(JSON.stringify({id:'input-1',method:'item/tool/requestUserInput',params:{questions:[{id:'choice',question:'Pick',header:'Choice',options:[{label:'A',description:'A'}]},{id:'secret',header:'Secret',question:'Secret?',isSecret:true}]}})+'\n');
  engine.respondInput({requestId:'input-1',answers:{choice:{answers:['A']},secret:{answers:['private-input-value']}}});
  assert.deepEqual(JSON.parse(JSON.stringify(writes.at(-1))),{id:'input-1',result:{answers:{choice:{answers:['A']},secret:{answers:['private-input-value']}}}});
  assert.equal(engine.redact('private-input-value'),'[REDACTED]');
  assert.throws(()=>engine.respondInput({requestId:'input-1',answers:{}}),/no longer pending/);
});
test('question responses reject unknown methods, question IDs and malformed values without consuming request',async t=>{
  const {engine,child,writes}=setup(t);await engine.start();
  child.stdout.write(JSON.stringify({id:'command',method:'item/commandExecution/requestApproval',params:{}})+'\n');
  assert.throws(()=>engine.respondInput({requestId:'command',answers:{}}),/not a question/);
  child.stdout.write(JSON.stringify({id:'input-2',method:'item/tool/requestUserInput',params:{questions:[{id:'q'}]}})+'\n');
  const count=writes.length;
  for(const answers of [[],{other:{answers:['x']}},{q:{answers:[3]}},{q:{answers:['x'.repeat(10001)]}},{q:{answers:['A'],unexpected:true}}])assert.throws(()=>engine.respondInput({requestId:'input-2',answers}));
  assert.equal(writes.length,count);assert.equal(engine.approvals.has('input-2'),true);
  engine.respondInput({requestId:'input-2',answers:{}});assert.deepEqual(JSON.parse(JSON.stringify(writes.at(-1))),{id:'input-2',result:{answers:{}}});
});

test('live root and child turns are tracked and interruptAll deduplicates and cancels both',async t=>{
  const {engine,child,writes}=setup(t,(m,c)=>{if(m.method==='turn/interrupt')setImmediate(()=>c.stdout.write(JSON.stringify({id:m.id,result:{}})+'\n'+JSON.stringify({method:'turn/completed',params:{threadId:m.params.threadId,turn:{id:m.params.turnId,status:'interrupted'}}})+'\n'));});await engine.start();
  for(const [threadId,id] of [['root','turn-root'],['child','turn-child']])child.stdout.write(JSON.stringify({method:'turn/started',params:{threadId,turn:{id}}})+'\n');
  assert.equal(engine.liveTurns.size,2);
  child.stdout.write(JSON.stringify({method:'turn/completed',params:{threadId:'root',turn:{id:'older-turn',status:'completed'}}})+'\n');assert.equal(engine.liveTurns.size,2);
  const result=await engine.interruptAll({threadId:'root',turnId:'turn-root'});
  assert.equal(result.interrupted.length,2);assert.equal(result.failed.length,0);assert.equal(engine.liveTurns.size,0);assert.equal(writes.filter(m=>m.method==='turn/interrupt').length,2);
});
test('interruptAll attempts the remaining child when another interrupt fails and stop clears ownership',async t=>{
  const {engine,child}=setup(t,(m,c)=>{if(m.method==='turn/interrupt')setImmediate(()=>c.stdout.write(JSON.stringify(m.params.threadId==='root'?{id:m.id,error:{code:-32000,message:'already completed'}}:{id:m.id,result:{}})+'\n'));});await engine.start();
  for(const [threadId,id] of [['root','r'],['child','c']])child.stdout.write(JSON.stringify({method:'turn/started',params:{threadId,turn:{id}}})+'\n');
  const result=await engine.interruptAll();assert.equal(result.interrupted.length,1);assert.equal(result.failed.length,1);assert.equal(result.interrupted[0].threadId,'child');
  await engine.stop();assert.equal(engine.liveTurns.size,0);
});
