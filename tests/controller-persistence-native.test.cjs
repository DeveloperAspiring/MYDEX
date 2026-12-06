'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {Controller}=require('../src/controller.cjs');
const {createResponsesFixture}=require('./helpers/responses-fixture.cjs');
const enginePath=process.env.MYDEX_ENGINE_EXE;

async function send(c,threadId,text){
  let listener,timer;
  const done=new Promise((resolve,reject)=>{listener=e=>{if(e.type==='notification'&&e.method==='turn/completed'&&e.params.threadId===threadId)resolve(e.params.turn);};c.on('event',listener);timer=setTimeout(()=>reject(Error('native persistence turn timed out')),25000);});
  try{await c.invoke('chat:send',{threadId,text});return await done;}finally{clearTimeout(timer);c.off('event',listener);}
}

test('actual native restart resumes owned chat with new proxy and prior tool context', {skip:!enginePath,timeout:60000},async t=>{
  const runs=path.resolve(__dirname,'../.build/test-runs/agents/engine-impl/persistence-runs');fs.mkdirSync(runs,{recursive:true});const root=fs.mkdtempSync(path.join(runs,'native-'));
  const workspace=path.join(root,'workspace'),dataRoot=path.join(root,'data');const fixture=await createResponsesFixture({workspace});
  const create=()=>{const c=new Controller({dataRoot,defaultWorkspace:workspace,enginePath});c.on('event',e=>{if(e.type==='approval'){const known=e.method==='item/commandExecution/requestApproval'&&String(e.params.command).includes('Get-Content')&&String(e.params.command).includes('mydex-fixture.txt');c.invoke('approval:respond',{requestId:e.id,decision:known?'accept':'decline'}).catch(()=>{});}});return c;};
  const first=create();let second;t.after(async()=>{await first.stop();await second?.stop();await fixture.close();fs.rmSync(root,{recursive:true,force:true});});
  await first.invoke('settings:save',{baseUrl:fixture.baseUrl,model:fixture.state.model,workspace,timeoutMs:15000});
  const {thread}=await first.invoke('chat:start');const oldProxyUrl=first.proxy.baseUrl;
  const initialPrompt='PERSISTENCE_FIRST_USER: Read the controlled local fixture using a tool.';
  assert.equal((await send(first,thread.id,initialPrompt)).status,'completed');assert.equal(fixture.state.toolOutputSeen,true);
  const saved=first.conversations.chat(thread.id);assert.ok(saved.messages.some(m=>m.role==='user'&&m.text===initialPrompt));assert.ok(saved.messages.some(m=>m.role==='assistant'&&m.text.includes(fixture.state.marker)));assert.ok(saved.messages.some(m=>m.role==='tool'));
  await first.stop();
  second=create();const projects=await second.invoke('projects:list');assert.equal(projects.selectedThreadId,thread.id);assert.equal(second.engine,undefined);
  const beforeResumeRequests=fixture.state.requests.length;const resumed=await second.invoke('chat:resume',{threadId:thread.id});
  assert.equal(resumed.thread.id,thread.id);assert.equal(resumed.conversation.messages.length,saved.messages.length);assert.notEqual(second.proxy.baseUrl,oldProxyUrl);assert.equal(fixture.state.requests.length,beforeResumeRequests,'resume itself must not invoke an LLM');
  const followup='PERSISTENCE_SECOND_USER: Continue after application restart without new tools.';
  assert.equal((await send(second,thread.id,followup)).status,'completed');
  const upstream=fixture.state.requests.at(-1);
  assert.ok(upstream.userMessages.includes(initialPrompt),'backend resumed prior user context');assert.ok(upstream.userMessages.includes(followup));assert.ok(upstream.assistantMessages.some(text=>text.includes(fixture.state.marker)),'backend resumed prior assistant context');assert.equal(upstream.hasFunctionOutputMarker,true,'backend resumed prior real shell output');
  assert.equal(fs.existsSync(path.join(dataRoot,'engine','auth.json')),false);
  t.diagnostic(JSON.stringify({sameThreadId:thread.id,newProxy:true,offlineList:true,resumeLlmRequests:0,priorUser:true,priorAssistant:true,priorFunctionOutput:true,messages:second.conversations.chat(thread.id).messages.length}));
});
