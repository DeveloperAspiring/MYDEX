'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {Controller}=require('../src/controller.cjs'),{createResponsesFixture}=require('./helpers/responses-fixture.cjs');
const enginePath=process.env.MYDEX_ENGINE_EXE;
test('copied native engine rollout is removed after a controlled fixture tool turn and restart cannot resume deleted chat',{skip:!enginePath,timeout:60000},async t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'mydex-chat-deletion-native-')),workspace=path.join(root,'workspace'),dataRoot=path.join(root,'data'),fixture=await createResponsesFixture({workspace});
  const create=()=>new Controller({dataRoot,defaultWorkspace:workspace,enginePath});
  const first=create();let second;
  t.after(async()=>{await first.stop();await second?.stop();await fixture.close();assert(path.resolve(root).startsWith(path.resolve(os.tmpdir())+path.sep+'mydex-chat-deletion-native-'));fs.rmSync(root,{recursive:true,force:true});});
  first.on('event',e=>{if(e.type==='approval'){const known=e.method==='item/commandExecution/requestApproval'&&String(e.params.command).includes('Get-Content')&&String(e.params.command).includes('mydex-fixture.txt');first.invoke('approval:respond',{requestId:e.id,decision:known?'accept':'decline'}).catch(()=>{});}});
  await first.invoke('settings:save',{baseUrl:fixture.baseUrl,model:fixture.state.model,workspace,timeoutMs:15000});
  const {thread}=await first.invoke('chat:start');let listener,timer;
  const done=new Promise((resolve,reject)=>{listener=e=>{if(e.type==='notification'&&e.method==='turn/completed'&&e.params.threadId===thread.id)resolve(e.params.turn);};first.on('event',listener);timer=setTimeout(()=>reject(Error('native deletion fixture turn timed out')),25000);});
  try{await first.invoke('chat:send',{threadId:thread.id,text:'SYNTHETIC_DELETE_FIXTURE: Read the controlled local fixture using a tool.'});assert.equal((await done).status,'completed');}finally{clearTimeout(timer);first.off('event',listener);}
  assert.equal(fixture.state.toolOutputSeen,true);const {thread:other}=await first.invoke('chat:start');
  const result=await first.invoke('chats:delete',{threadId:thread.id,confirmed:true});assert.equal(result.deleted,true);assert.equal(result.cleanup.retryable,false,JSON.stringify(result));assert(result.cleanup.sessions.removed>=1,JSON.stringify(result));assert.equal(result.selectedThreadId,other.id);
  second=create();assert(!second.conversations.hasChat(thread.id));assert(second.conversations.hasChat(other.id));await assert.rejects(second.invoke('chat:resume',{threadId:thread.id}));assert(!second.engine);
  t.diagnostic(JSON.stringify({syntheticProfileOnly:true,gpuRequests:0,threadId:thread.id,nativeRolloutsRemoved:result.cleanup.sessions.removed,catalogRemoved:result.cleanup.catalogRemoved,limitations:result.cleanup.limitations}));
});
