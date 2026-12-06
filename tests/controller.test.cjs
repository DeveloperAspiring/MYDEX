'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { Controller } = require('../src/controller.cjs');

class FakeEngine extends EventEmitter {
  static instances = [];
  constructor(options) { super(); this.options = options; this.state = 'stopped'; this.sequence = 0; FakeEngine.instances.push(this); }
  async start() { this.state = 'ready'; return {}; }
  async stop() { this.state = 'stopped'; this.emit('exit', { code: 0 }); }
  async startThread() { return { thread: { id: 'fixture-thread-'+FakeEngine.instances.indexOf(this) } }; }
  async sendTurn(params) { return this.sendBehavior ? this.sendBehavior(params) : { turn: { id: 'fixture-turn-'+(++this.sequence), status: 'inProgress' } }; }
  async interrupt() { return {}; }
  respondApproval() { return { ok: true }; }
}

async function fixture(t, EngineClass = FakeEngine) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mydex-controller-test-'));
  const workspace = path.join(root, 'workspace'); fs.mkdirSync(workspace);
  const executable = path.join(root, 'copied-engine.stub'); fs.writeFileSync(executable, 'unit fixture only');
  const server = http.createServer((_req, res) => { res.setHeader('content-type', 'application/json'); res.end('{"data":[{"id":"fixture-model"}]}'); });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const controller = new Controller({ dataRoot: path.join(root, 'data'), defaultWorkspace: workspace, enginePath: executable, EngineClass });
  controller.store.save({ baseUrl: `http://127.0.0.1:${server.address().port}/v1`, model: 'fixture-model', workspace, timeoutMs: 1000 });
  t.after(async () => { await controller.stop(); await new Promise(resolve => server.close(resolve)); fs.rmSync(root, { recursive: true, force: true }); });
  return controller;
}

test('appearance only accepts the three local themes without starting inference or rewriting API settings',async t=>{
  const c=await fixture(t),saved=fs.readFileSync(c.store.file,'utf8'),calls=[];
  c.setAppearance=theme=>{calls.push(theme);return {nativeSupported:true};};
  for(const theme of ['system','light','dark'])assert.deepEqual(await c.invoke('ui:appearance',{theme}),{theme,nativeSupported:true});
  for(const theme of [undefined,null,'','auto','dark; command',{},['dark']])await assert.rejects(c.invoke('ui:appearance',{theme}),/화면 테마/);
  assert.deepEqual(calls,['system','light','dark']);assert.equal(c.engine,undefined);assert.equal(fs.readFileSync(c.store.file,'utf8'),saved);
});

test('split secret is redacted across autosave flushes and an unexpected engine exit',async t=>{
  const c=await fixture(t);const {thread}=await c.invoke('chat:start');
  const secret='MYDEX_SPLIT_SECRET_FIXTURE',engine=c.engine;
  engine.redact=value=>String(value).split(secret).join('[REDACTED]');
  await c.invoke('chat:send',{threadId:thread.id,text:'hello'});
  engine.emit('notification',{method:'item/agentMessage/delta',params:{threadId:thread.id,itemId:'stream',delta:'MYDEX_SPLIT_'}});
  c.flushHistory();
  engine.emit('notification',{method:'item/agentMessage/delta',params:{threadId:thread.id,itemId:'stream',delta:'SECRET_FIXTURE'}});
  engine.state='stopped';engine.emit('exit',{code:1});
  const persisted=fs.readFileSync(c.conversations.file,'utf8');
  assert.ok(!persisted.includes(secret));assert.match(persisted,/\[REDACTED\]/);
  assert.equal(c.conversations.chat(thread.id).status,'interrupted');
});

test('child thread notifications cannot replace or complete the parent active turn',async t=>{
  const c=await fixture(t);const {thread}=await c.invoke('chat:start');
  await c.invoke('chat:send',{threadId:thread.id,text:'hello'});
  const parent={...c.activeTurn};
  c.engine.emit('notification',{method:'turn/started',params:{threadId:'child-native',turn:{id:'child-turn'}}});
  assert.deepEqual(c.activeTurn,parent);
  c.engine.emit('notification',{method:'turn/completed',params:{threadId:'child-native',turn:{id:'child-turn',status:'completed'}}});
  assert.deepEqual(c.activeTurn,parent);
});
test('a background child locks project changes and can be cancelled after parent completion',async t=>{
  const c=await fixture(t);await c.invoke('chat:start');
  c.engine.liveTurns=new Map([['child',{threadId:'child',turnId:'child-turn'}]]);
  c.activeTurn=null;let cancelled=false;c.engine.interruptAll=async()=>{cancelled=true;return {interrupted:['child']};};
  await assert.rejects(c.invoke('chat:deselect'),/로컬 에이전트/);
  await c.invoke('chat:cancel');assert.equal(cancelled,true);
});

async function waitUntil(check, timeout = 1500) {
  const until = Date.now()+timeout;
  while (!check()) { if (Date.now()>until) throw new Error('Expected asynchronous cleanup did not complete.'); await new Promise(resolve => setTimeout(resolve, 5)); }
}

function get(url) {
  return new Promise((resolve, reject) => {
    const req = http.get(url, { agent: false }, res => { res.resume(); res.on('end', () => resolve(res.statusCode)); });
    req.setTimeout(500, () => req.destroy(new Error('fixture request timeout'))); req.on('error', reject);
  });
}

test('unexpected engine exit closes its secret-bearing proxy before a restart', async t => {
  const c = await fixture(t); await c.invoke('chat:start');
  const engine = c.engine, oldProxy = c.proxy, oldUrl = oldProxy.baseUrl+'/models';
  assert.equal(await get(oldUrl), 200);
  engine.state = 'stopped'; engine.emit('exit', { code: 1 });
  await waitUntil(() => !oldProxy.server);
  await assert.rejects(get(oldUrl));
  await c.invoke('chat:start');
  assert.notEqual(c.proxy, oldProxy);
  assert.equal(await get(c.proxy.baseUrl+'/models'), 200);
  await assert.rejects(get(oldUrl));
});

test('engine construction failure cleans the already-listening local proxy', async t => {
  let allocatedUrl;
  class FailingEngine { constructor(options) { allocatedUrl = options.baseUrl; throw new Error('fixture constructor failure'); } }
  const c = await fixture(t, FailingEngine);
  const pending = c.invoke('chat:start');
  await assert.rejects(pending, /fixture constructor failure/);
  assert.ok(allocatedUrl, 'the test failed after a proxy was allocated');
  await assert.rejects(get(allocatedUrl+'/models'));
});

test('concurrent sends cannot create a second turn before the first start resolves', async t => {
  const c = await fixture(t); const { thread } = await c.invoke('chat:start');
  let release;
  c.engine.sendBehavior = () => new Promise(resolve => { release = resolve; });
  const first = c.invoke('chat:send', { threadId: thread.id, text: 'first' });
  await waitUntil(() => typeof release === 'function');
  await assert.rejects(c.invoke('chat:send', { threadId: thread.id, text: 'second' }), /현재 응답/);
  release({ turn: { id: 'pending-turn', status: 'inProgress' } });
  await first;
  assert.deepEqual(c.activeTurn, { threadId: thread.id, turnId: 'pending-turn' });
});

test('completion arriving before the turn-start reply does not revive a finished turn', async t => {
  const c = await fixture(t); const { thread } = await c.invoke('chat:start');
  let i = 0;
  c.engine.sendBehavior = async () => {
    const id = 'early-'+(++i);
    c.engine.emit('notification', { method: 'turn/started', params: { threadId: thread.id, turn: { id } } });
    c.engine.emit('notification', { method: 'turn/completed', params: { threadId: thread.id, turn: { id, status: 'completed' } } });
    return { turn: { id, status: 'inProgress' } };
  };
  await c.invoke('chat:send', { threadId: thread.id, text: 'first' });
  assert.equal(c.activeTurn, null);
  await c.invoke('chat:send', { threadId: thread.id, text: 'second' });
  assert.equal(c.activeTurn, null); assert.equal(i, 2);
});

test('login and arbitrary engine RPC methods are unavailable through the controller', async t => {
  const c = await fixture(t);
  await assert.rejects(c.invoke('account/login/start', { type: 'chatgpt' }), /지원하지 않는/);
  await assert.rejects(c.invoke('config/value/write', { keyPath: 'model_provider', value: 'openai' }), /지원하지 않는/);
  assert.equal(c.engine, undefined);
});
