'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {EventEmitter}=require('node:events');
const {Controller}=require('../src/controller.cjs');

class HistoryEngine extends EventEmitter {
  static instances=[];static sequence=0;
  constructor(options){super();this.options=options;this.state='stopped';HistoryEngine.instances.push(this);}
  async start(){this.state='ready';return {};}
  async stop(){this.state='stopped';this.emit('exit',{code:0});}
  async startThread(){return {thread:{id:'saved-'+(++HistoryEngine.sequence),cwd:this.options.cwd},modelProvider:'mydex_local'};}
  async resumeThread(threadId){this.resumed=threadId;return {thread:{id:threadId,cwd:this.options.cwd},modelProvider:'mydex_local'};}
  async sendTurn({threadId}){const id='turn-'+(++HistoryEngine.sequence);this.emit('notification',{method:'turn/started',params:{threadId,turn:{id}}});return {turn:{id,status:'inProgress'}};}
  async interrupt(){return {};}
}
function setup(t){const root=fs.mkdtempSync(path.join(os.tmpdir(),'mydex-history-controller-'));const a=path.join(root,'a'),b=path.join(root,'b');fs.mkdirSync(a);fs.mkdirSync(b);const exe=path.join(root,'engine.stub');fs.writeFileSync(exe,'fixture');const dataRoot=path.join(root,'data');const create=()=>new Controller({dataRoot,defaultWorkspace:a,enginePath:exe,EngineClass:HistoryEngine});const controllers=[];t.after(async()=>{for(const c of controllers)await c.stop();fs.rmSync(root,{recursive:true,force:true});});const make=()=>{const c=create();controllers.push(c);return c;};return {root,a,b,dataRoot,make};}

test('offline project/chat lists persist first title, selected chat and explicit new-chat selection',async t=>{
  const f=setup(t),c=f.make();c.store.save({baseUrl:'http://127.0.0.1:1/v1',model:'local',workspace:f.a});
  const projects=await c.invoke('projects:list');assert.equal(c.engine,undefined);
  const {thread}=await c.invoke('chat:start');await c.invoke('chat:send',{threadId:thread.id,text:'프로젝트 첫 질문'});
  c.engine.emit('notification',{method:'item/agentMessage/delta',params:{threadId:thread.id,turnId:c.activeTurn.turnId,itemId:'answer',delta:'저장된 응답'}});
  c.engine.emit('notification',{method:'item/completed',params:{threadId:thread.id,turnId:c.activeTurn.turnId,item:{id:'answer',type:'agentMessage',text:'저장된 응답',phase:'final_answer'}}});
  c.engine.emit('notification',{method:'turn/completed',params:{threadId:thread.id,turn:{id:c.activeTurn.turnId,status:'completed'}}});
  await c.stop();const fresh=f.make();const list=await fresh.invoke('projects:list');assert.equal(fresh.engine,undefined);assert.equal(list.selectedThreadId,thread.id);
  const chats=await fresh.invoke('chats:list',{projectId:projects.selectedProjectId});assert.equal(chats.chats[0].title,'프로젝트 첫 질문');
  const restored=await fresh.invoke('chat:resume',{threadId:thread.id});assert.deepEqual(restored.conversation.messages.map(m=>m.text),['프로젝트 첫 질문','저장된 응답']);
  await fresh.invoke('chat:deselect');assert.equal((await fresh.invoke('projects:list')).selectedThreadId,null);
});
test('unknown saved threads never start an engine and busy project switches are rejected',async t=>{
  const f=setup(t),c=f.make();c.store.save({baseUrl:'http://127.0.0.1:1/v1',model:'local',workspace:f.a});await c.invoke('projects:list');
  await assert.rejects(c.invoke('chat:resume',{threadId:'not-owned'}),/저장된 대화만/);assert.equal(c.engine,undefined);
  const {thread}=await c.invoke('chat:start');await c.invoke('chat:send',{threadId:thread.id,text:'busy'});
  await assert.rejects(c.invoke('projects:select',{path:f.b}),/현재 응답/);await assert.rejects(c.invoke('chat:deselect'),/현재 응답/);
});
test('stream partial survives process loss and a removed project can be left for a valid project',async t=>{
  const f=setup(t),c=f.make();c.store.save({baseUrl:'http://127.0.0.1:1/v1',model:'local',workspace:f.a});
  const {thread}=await c.invoke('chat:start');await c.invoke('chat:send',{threadId:thread.id,text:'partial'});
  c.engine.emit('notification',{method:'item/agentMessage/delta',params:{threadId:thread.id,turnId:c.activeTurn.turnId,itemId:'partial-answer',delta:'중단된 부분'}});
  await new Promise(resolve=>setTimeout(resolve,200));
  c.engine.state='stopped';c.engine.emit('exit',{code:1});await c.cleanup;
  const fresh=f.make();assert.equal(fresh.conversations.chat(thread.id).status,'interrupted');assert.equal(fresh.conversations.chat(thread.id).messages.at(-1).text,'중단된 부분');
  fs.rmdirSync(f.a);assert.equal((await fresh.invoke('chats:list')).chats[0].id,thread.id);
  await fresh.invoke('projects:select',{path:f.b});assert.equal((await fresh.invoke('settings:get')).workspace,f.b);
  assert.equal((await fresh.invoke('chats:list')).chats.length,0);
});
test('persistence failure prevents a send and is visible to the caller',async t=>{
  const f=setup(t),c=f.make();c.store.save({baseUrl:'http://127.0.0.1:1/v1',model:'local',workspace:f.a});const {thread}=await c.invoke('chat:start');
  let sent=false;c.engine.sendTurn=async()=>{sent=true;return {turn:{id:'x',status:'inProgress'}};};c.conversations.write=()=>{throw Error('fixture disk full');};
  await assert.rejects(c.invoke('chat:send',{threadId:thread.id,text:'do not lose me'}),/저장하지 못했습니다/);assert.equal(sent,false);
});
test('tool output persists with a clear bound and question answers never enter own history',async t=>{
  const f=setup(t),c=f.make();c.store.save({baseUrl:'http://127.0.0.1:1/v1',model:'local',workspace:f.a});const {thread}=await c.invoke('chat:start');await c.invoke('chat:send',{threadId:thread.id,text:'tool and question'});
  c.engine.emit('notification',{method:'item/completed',params:{threadId:thread.id,turnId:c.activeTurn.turnId,item:{id:'tool-output',type:'commandExecution',command:'node test.cjs',status:'completed',exitCode:0,aggregatedOutput:'known-output\n'+'x'.repeat(70000)}}});
  const saved=c.conversations.chat(thread.id).messages.find(m=>m.role==='tool');assert.ok(saved.text.includes('known-output'));assert.ok(saved.text.includes('[이하 생략'));assert.ok(Buffer.byteLength(saved.text)<66000);
  let classified;c.on('event',e=>{if(e.type==='user-input')classified=e;});c.engine.emit('serverRequest',{id:'q1',method:'item/tool/requestUserInput',params:{questions:[{id:'secret',isSecret:true}]}});assert.equal(classified.type,'user-input');
  c.engine.respondInput=()=>({ok:true});await c.invoke('input:respond',{requestId:'q1',answers:{secret:{answers:['never-persist-this-answer']}}});
  assert.ok(!fs.readFileSync(c.conversations.file,'utf8').includes('never-persist-this-answer'));
});
