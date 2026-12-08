'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {ConversationStore}=require('../src/conversations.cjs');
const {ConversationFlow}=require('../src/conversation-flow.cjs');
const {EventEmitter}=require('node:events');const {PassThrough,Writable}=require('node:stream');const {Engine}=require('../src/engine.cjs');
const tick=()=>new Promise(resolve=>setImmediate(resolve));
function fixture(t){
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'mydex-conversation-flow-')),dataRoot=path.join(root,'data'),workspace=path.join(root,'project'),other=path.join(root,'other');
  fs.mkdirSync(dataRoot);fs.mkdirSync(workspace);fs.mkdirSync(other);
  const conversations=new ConversationStore(dataRoot),project=conversations.ensureProject(workspace),otherProject=conversations.ensureProject(other);
  conversations.createChat('thread-one',project.id);conversations.createChat('thread-two',project.id);conversations.createChat('thread-other',otherProject.id);
  const calls=[],controller={dataRoot,conversations,engine:{options:{model:'local-fixture'}},invoke:async(method,params)=>{calls.push({method,params});return {turn:{id:'turn-next',status:'inProgress'}};},emit(){},redactHistory:value=>value};
  const flow=new ConversationFlow(controller);t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  return {root,dataRoot,workspace,other,conversations,project,otherProject,controller,calls,flow};
}
test('queue edits, ordering and deletes persist in a thread without leaking to another project',t=>{
  const f=fixture(t),one=f.flow.invoke('conversation-flow:queue:add',{threadId:'thread-one',text:'first'}),first=one.queue[0];
  f.flow.invoke('conversation-flow:queue:add',{threadId:'thread-one',text:'second'});f.flow.invoke('conversation-flow:queue:edit',{threadId:'thread-one',queueId:first.id,text:'edited'});f.flow.invoke('conversation-flow:queue:move',{threadId:'thread-one',queueId:first.id,position:2});
  const reopened=new ConversationFlow(f.controller),state=reopened.invoke('conversation-flow:get',{threadId:'thread-one'});
  assert.deepEqual(state.queue.map(x=>x.text),['second','edited']);assert.equal(reopened.invoke('conversation-flow:get',{threadId:'thread-other'}).queue.length,0);
  reopened.invoke('conversation-flow:queue:delete',{threadId:'thread-one',queueId:state.queue[0].id});assert.deepEqual(reopened.invoke('conversation-flow:get',{threadId:'thread-one'}).queue.map(x=>x.text),['edited']);
});
test('Plan and implementation mode changes require explicit confirmation and persist per chat',t=>{
  const {flow,controller}=fixture(t);assert.equal(flow.prepareTurn({threadId:'thread-one',text:'first'}).collaborationMode,undefined);
  assert.throws(()=>flow.invoke('conversation-flow:mode:set',{threadId:'thread-one',mode:'plan'}),/확인/);
  flow.invoke('conversation-flow:mode:set',{threadId:'thread-one',mode:'plan',confirmed:true});
  const prepared=flow.prepareTurn({threadId:'thread-one',text:'inspect'});assert.equal(prepared.collaborationMode.mode,'plan');assert.equal(prepared.collaborationMode.settings.model,'local-fixture');
  const reopened=new ConversationFlow(controller);assert.equal(reopened.invoke('conversation-flow:get',{threadId:'thread-one'}).mode,'plan');
  reopened.invoke('conversation-flow:mode:set',{threadId:'thread-one',mode:'default',confirmed:true});assert.equal(reopened.prepareTurn({threadId:'thread-one',text:'build'}).collaborationMode.mode,'default');
});
test('project memories require explicit read/contribute flags, reject transcript dumps and inject into opted-in new chats',t=>{
  const f=fixture(t);assert.equal(f.flow.prepareTurn({threadId:'thread-two',text:'new task'}).text,'new task');
  assert.throws(()=>f.flow.invoke('conversation-flow:memory:add',{threadId:'thread-one',title:'Architecture',text:'Use local data.',confirmed:true}),/기여/);
  f.flow.invoke('conversation-flow:memory:settings',{threadId:'thread-one',readMemories:false,contributeMemories:true});
  assert.throws(()=>f.flow.invoke('conversation-flow:memory:add',{threadId:'thread-one',title:'Transcript',text:'assistant: leaked transcript',confirmed:true}),/대화 원문/);
  const saved=f.flow.invoke('conversation-flow:memory:add',{threadId:'thread-one',title:'Architecture',text:'Use local project files and keep state under data/.',confirmed:true});
  f.flow.invoke('conversation-flow:memory:settings',{threadId:'thread-two',readMemories:true,contributeMemories:false});
  const prepared=f.flow.prepareTurn({threadId:'thread-two',text:'new task'});assert.match(prepared.text,/Use local project files/);assert.match(prepared.text,/new task/);
  assert.equal(f.flow.prepareTurn({threadId:'thread-other',text:'other task'}).text,'other task');
  assert.throws(()=>f.flow.invoke('conversation-flow:memory:edit',{threadId:'thread-two',memoryId:saved.id,title:'x',text:'y',confirmed:true}),/기여/);
  assert.throws(()=>f.flow.invoke('conversation-flow:memory:add',{threadId:'thread-one',title:'Key',text:'api_key=sk-01234567890123456789',confirmed:true}),/비밀/);
});
test('completed turn dispatches one queued request and only then removes it from durable storage',async t=>{
  const f=fixture(t),state=f.flow.invoke('conversation-flow:queue:add',{threadId:'thread-one',text:'queued request'}),item=state.queue[0];
  assert.equal(f.calls.length,0);f.flow.onTurnFinished('thread-one','completed');await tick();
  assert.deepEqual(f.calls,[{method:'chat:send',params:{threadId:'thread-one',text:'queued request'}}]);
  assert.equal(f.flow.invoke('conversation-flow:get',{threadId:'thread-one'}).queue.some(value=>value.id===item.id),false);
});
test('ambiguous queued starts pause durably and require explicit duplicate-risk confirmation to retry',async t=>{
  const f=fixture(t);f.controller.invoke=async(method,params)=>{f.calls.push({method,params});if(f.calls.length===1)throw Error('native start response timed out');return {turn:{id:'turn-retry',status:'inProgress'}};};
  const item=f.flow.invoke('conversation-flow:queue:add',{threadId:'thread-one',text:'possibly delivered'}).queue[0];f.flow.onTurnFinished('thread-one','completed');await tick();
  let state=f.flow.invoke('conversation-flow:get',{threadId:'thread-one'});assert.equal(state.dispatchStatus,'uncertain');assert.equal(state.queue[0].id,item.id);
  assert.throws(()=>f.flow.invoke('conversation-flow:queue:retry',{threadId:'thread-one',queueId:item.id}),/확인/);
  f.flow.invoke('conversation-flow:queue:retry',{threadId:'thread-one',queueId:item.id,confirmed:true});await tick();
  state=f.flow.invoke('conversation-flow:get',{threadId:'thread-one'});assert.equal(state.queue.length,0);assert.equal(f.calls.length,2);
});
test('failed and interrupted turns pause queued work until the user explicitly resumes it',async t=>{
  const f=fixture(t);f.flow.invoke('conversation-flow:queue:add',{threadId:'thread-one',text:'first'});f.flow.invoke('conversation-flow:queue:add',{threadId:'thread-one',text:'second'});
  f.flow.onTurnFinished('thread-one','failed');await tick();let state=f.flow.invoke('conversation-flow:get',{threadId:'thread-one'});assert.equal(state.queuePausedReason,'failed');assert.equal(f.calls.length,0);
  assert.throws(()=>f.flow.invoke('conversation-flow:queue:resume',{threadId:'thread-one'}),/확인/);f.flow.invoke('conversation-flow:queue:resume',{threadId:'thread-one',confirmed:true});await tick();
  state=f.flow.invoke('conversation-flow:get',{threadId:'thread-one'});assert.equal(state.queue.length,1);assert.equal(f.calls.length,1);
  f.flow.onTurnFinished('thread-one','interrupted');await tick();state=f.flow.invoke('conversation-flow:get',{threadId:'thread-one'});assert.equal(state.queuePausedReason,'interrupted');assert.equal(f.calls.length,1);
});
test('a queued start returned as cancelled does not automatically start the next request',async t=>{
  const f=fixture(t);f.controller.invoke=async(method,params)=>{f.calls.push({method,params});f.flow.onTurnFinished('thread-one','cancelled');return {turn:{id:'turn-cancelled',status:'cancelled'}};};
  f.flow.invoke('conversation-flow:queue:add',{threadId:'thread-one',text:'one'});f.flow.invoke('conversation-flow:queue:add',{threadId:'thread-one',text:'two'});f.flow.onTurnFinished('thread-one','completed');await tick();await tick();
  const state=f.flow.invoke('conversation-flow:get',{threadId:'thread-one'});assert.equal(f.calls.length,1);assert.equal(state.queue.length,1);assert.equal(state.queuePausedReason,'cancelled');
});
test('a queued follow-up waits for completed-turn cleanup and sees the newly extracted opted-in memory',async t=>{
  const f=fixture(t);f.flow.invoke('conversation-flow:memory:settings',{threadId:'thread-one',readMemories:true,contributeMemories:true});
  f.flow.invoke('conversation-flow:queue:add',{threadId:'thread-one',text:'first queued step'});f.flow.invoke('conversation-flow:queue:add',{threadId:'thread-one',text:'second queued step'});
  const sent=[];f.controller.invoke=async(method,params)=>{const turn=f.flow.prepareTurn(params);sent.push(turn.text);return {turn:{id:'terminal-rpc-reply',status:'completed'}};};
  f.flow.onTurnFinished('thread-one','completed');await tick();
  assert.deepEqual(sent,['first queued step']);assert.equal(f.flow.invoke('conversation-flow:get',{threadId:'thread-one'}).queue.length,1,'The terminal RPC reply must not bypass controller cleanup/extraction.');
  f.flow.invoke('conversation-flow:memory:add',{threadId:'thread-one',title:'Verified convention',text:'Reusable fixture fact: package code lives under src/.',confirmed:true});
  f.flow.onTurnFinished('thread-one','completed');await tick();
  assert.equal(sent.length,2);assert.match(sent[1],/Reusable fixture fact: package code lives under src\//);assert.match(sent[1],/second queued step/);assert.equal(f.flow.invoke('conversation-flow:get',{threadId:'thread-one'}).queue.length,0);
});
test('flow cleanup removes chat flags and project memories on owner deletion',t=>{
  const f=fixture(t);f.flow.invoke('conversation-flow:memory:settings',{threadId:'thread-one',readMemories:true,contributeMemories:true});
  f.flow.invoke('conversation-flow:memory:add',{threadId:'thread-one',title:'Fact',text:'Reusable fact.',confirmed:true});
  f.flow.invoke('conversation-flow:queue:add',{threadId:'thread-one',text:'queued'});f.flow.deleteChat('thread-one');
  assert.equal(f.flow.invoke('conversation-flow:get',{threadId:'thread-two'}).memories.length,1);
  f.flow.deleteProject(f.project.id);assert.equal(f.flow.invoke('conversation-flow:get',{threadId:'thread-other'}).memories.length,0);
});
test('engine sends an expected-turn steer through native turn/steer and attaches explicit Plan mode',async t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'mydex-steer-test-')),writes=[],child=new EventEmitter();child.stdout=new PassThrough();child.stderr=new PassThrough();child.pid=null;child.kill=()=>{setImmediate(()=>child.emit('close',0,null));return true;};
  child.stdin=new Writable({write(chunk,encoding,done){for(const line of chunk.toString().trim().split('\n')){const message=JSON.parse(line);writes.push(message);if(message.method==='initialize')setImmediate(()=>child.stdout.write(JSON.stringify({id:message.id,result:{}})+'\n'));else setImmediate(()=>child.stdout.write(JSON.stringify({id:message.id,result:{turn:{id:'turn-current',status:'inProgress'}}})+'\n'));}done();}});child.stdin.on('finish',()=>setImmediate(()=>child.emit('close',0,null)));
  const engine=new Engine({executablePath:process.execPath,home:path.join(root,'home'),cwd:root,model:'local-model',baseUrl:'http://127.0.0.1:1234/v1',timeoutMs:500,spawnFactory:()=>child});t.after(async()=>{await engine.stop();fs.rmSync(root,{recursive:true,force:true});});
  await engine.start();await engine.sendTurn({threadId:'thread',text:'continue',expectedTurnId:'turn-current',collaborationMode:{mode:'plan',settings:{model:'local-model',reasoning_effort:null,developer_instructions:null}}});
  const request=writes.find(value=>value.method==='turn/steer');assert.equal(request.params.expectedTurnId,'turn-current');assert.equal(request.params.input[0].text,'continue');assert.equal(request.params.collaborationMode.mode,'plan');
  await assert.rejects(engine.sendTurn({threadId:'thread',text:'wrong model',collaborationMode:{mode:'default',settings:{model:'cloud-model'}}}),/selected local model/);
});
