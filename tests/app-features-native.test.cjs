'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const {Controller}=require('../src/controller.cjs');const {createResponsesFixture}=require('./helpers/responses-fixture.cjs');
const enginePath=process.env.MYDEX_ENGINE_EXE;
async function turn(c,id,text){let listener,timer;const done=new Promise((resolve,reject)=>{listener=event=>{if(event.type==='notification'&&event.method==='turn/completed'&&event.params.threadId===id)resolve(event.params.turn);};c.on('event',listener);timer=setTimeout(()=>reject(Error('Feature native deadline')),20000);});try{await c.invoke('chat:send',{threadId:id,text});return await done;}finally{clearTimeout(timer);c.off('event',listener);}}
test('controller branches atomically before the last native turn and preserves the source chat',{skip:!enginePath,timeout:45000},async t=>{
  const base=path.resolve(__dirname,'../.build/test-runs/v03-native-runs');fs.mkdirSync(base,{recursive:true});const root=fs.mkdtempSync(path.join(base,'branch-')),workspace=path.join(root,'project'),dataRoot=path.join(root,'data');
  const fixture=await createResponsesFixture({workspace,withTool:false});const c=new Controller({dataRoot,defaultWorkspace:workspace,enginePath});t.after(async()=>{c.features.stopScheduler();await c.stop();await c.features.drained();await fixture.close();fs.rmSync(root,{recursive:true,force:true});});
  await c.invoke('settings:save',{baseUrl:fixture.baseUrl,model:fixture.state.model,workspace,timeoutMs:15000});
  const {thread}=await c.invoke('chat:start');assert.equal(c.conversations.chat(thread.id).nativeHistoryMode,'paginated');
  assert.equal((await turn(c,thread.id,'FIRST_LOCAL_USER')).status,'completed');assert.equal((await turn(c,thread.id,'SECOND_LOCAL_USER')).status,'completed');
  const source=JSON.stringify(c.conversations.chat(thread.id).messages),before=fixture.state.requests.length;
  const branch=await c.invoke('chat:branch-before-last',{threadId:thread.id});assert.notEqual(branch.thread.id,thread.id);assert.equal(fixture.state.requests.length,before);
  assert.equal(JSON.stringify(c.conversations.chat(thread.id).messages),source);assert.ok(branch.conversation.messages.some(m=>m.text==='FIRST_LOCAL_USER'));assert.ok(!branch.conversation.messages.some(m=>m.text==='SECOND_LOCAL_USER'));
  const original=await c.engine.request('thread/read',{threadId:thread.id,includeTurns:true}),fork=await c.engine.request('thread/read',{threadId:branch.thread.id,includeTurns:true});assert.equal(original.thread.turns.length,2);assert.equal(fork.thread.turns.length,1);
  const native=await c.features.native(),rawFork=await native.forkThread(thread.id),prior=c.conversations.listProjects().selectedThreadId,write=c.conversations.write;
  c.conversations.write=()=>{throw Error('disk full');};assert.throws(()=>c.features.registerFork(c.conversations.chat(thread.id),rawFork,[], 'failed branch'),/disk full/);c.conversations.write=write;
  assert.equal(c.conversations.hasChat(rawFork.thread.id),false);assert.equal(c.conversations.listProjects().selectedThreadId,prior);
  t.diagnostic(JSON.stringify({sourceTurns:2,branchTurns:1,sourcePreserved:true,metadataAtomic:true,inferenceForBranch:0}));
});
