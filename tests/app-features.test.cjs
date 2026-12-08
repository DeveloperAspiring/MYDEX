'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {EventEmitter}=require('node:events');const {Controller}=require('../src/controller.cjs');
const next=()=>new Promise(resolve=>setImmediate(resolve));
class FakeEngine extends EventEmitter{
  static starts=0;static sequence=0;
  constructor(options){super();this.options=options;this.liveTurns=new Map();this.state='stopped';}
  async start(){FakeEngine.starts++;this.state='ready';}
  async stop(){this.state='stopped';this.emit('exit',{code:0});}
  async startThread(){return {thread:{id:'feature-'+(++FakeEngine.sequence),cwd:this.options.cwd},modelProvider:'mydex_local'};}
  async resumeThread(id){return {thread:{id,cwd:this.options.cwd},modelProvider:'mydex_local'};}
  async sendTurn({threadId}){const id='turn-'+(++FakeEngine.sequence);this.emit('notification',{method:'turn/started',params:{threadId,turn:{id}}});setImmediate(()=>{if(this.state!=='ready')return;this.emit('notification',{method:'item/completed',params:{threadId,turnId:id,item:{id:'answer-'+id,type:'agentMessage',text:'로컬 결과'}}});this.emit('notification',{method:'turn/completed',params:{threadId,turn:{id,status:'completed'}}});});return {turn:{id,status:'inProgress'}};}
  redact(value){return String(value);}async interrupt(){return {};}
}
function fixture(t){
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'mydex-feature-')),workspace=path.join(root,'project'),dataRoot=path.join(root,'data');fs.mkdirSync(workspace);fs.mkdirSync(dataRoot);const enginePath=path.join(root,'engine.stub');fs.writeFileSync(enginePath,'fixture');
  let exported;
  const c=new Controller({dataRoot,defaultWorkspace:workspace,enginePath,EngineClass:FakeEngine,saveExport:async value=>{exported=value;return path.join(root,value.fileName);}});
  c.store.save({baseUrl:'http://127.0.0.1:1/v1',model:'local-fixture',workspace,timeoutMs:1000});
  t.after(async()=>{c.features.stopScheduler();await c.stop();await c.features.drained();fs.rmSync(root,{recursive:true,force:true});});
  return {root,workspace,dataRoot,c,exported:()=>exported};
}
test('offline capabilities, text workspace and conversation management never start an LLM',async t=>{
  const {c,workspace,exported}=fixture(t);const before=FakeEngine.starts;
  const caps=await c.invoke('tools:capabilities');assert.equal(caps.tools.filter(t=>t.source==='native').length,14);assert.equal(caps.features.workspace,true);
  for(const name of ['browser_screenshot','browser_snapshot','browser_click_at','browser_scroll','browser_hover','browser_drag','browser_press_key','browser_type_text']){const tool=caps.tools.find(t=>t.name==='mcp__mydex_web__'+name);assert.ok(tool,name);assert.equal(tool.available,false);assert.ok(tool.reason);}
  fs.writeFileSync(path.join(workspace,'sample.txt'),'before');const read=await c.invoke('workspace:read',{path:'sample.txt'});
  await c.invoke('workspace:write',{path:'sample.txt',content:'after',expectedHash:read.hash});
  await assert.rejects(c.invoke('workspace:write',{path:'sample.txt',content:'lost',expectedHash:read.hash}),/변경|충돌/);
  const project=c.conversations.ensureProject(workspace);c.conversations.createChat('owned',project.id);
  await c.invoke('chats:rename',{threadId:'owned',title:'내 제목'});await c.invoke('chats:pin',{threadId:'owned',pinned:true});
  assert.equal((await c.invoke('chats:search',{query:'내 제목'})).chats[0].id,'owned');
  const artifact=await c.invoke('chat:export',{threadId:'owned',format:'markdown'});await c.invoke('export:save',artifact);assert.match(exported().content,/# 내 제목/);
  await c.invoke('chats:archive',{threadId:'owned',archived:true});assert.equal((await c.invoke('chats:list')).chats.length,0);
  assert.equal((await c.invoke('chats:list',{includeArchived:true})).chats.length,1);assert.equal(FakeEngine.starts,before);
});
test('only project/data skills appear offline and protected unknown IDs cannot be read',async t=>{
  const {c,workspace,dataRoot}=fixture(t),folder=path.join(workspace,'.agents/skills/example');fs.mkdirSync(folder,{recursive:true});fs.writeFileSync(path.join(folder,'SKILL.md'),'---\nname: sample\ndescription: local fixture\n---\nDo a local review.');
  fs.mkdirSync(path.join(dataRoot,'skills'),{recursive:true});
  const result=await c.invoke('skills:list');assert.equal(result.skills.length,1);assert.match((await c.invoke('skills:read',{id:result.skills[0].id})).content,/local review/);
  await assert.rejects(c.invoke('skills:read',{id:'outside'}));assert.equal(c.engine,undefined);
});
test('a manual template creates a persisted chat and tracks native completion',async t=>{
  const {c}=fixture(t);const template=await c.invoke('workflows:save',{name:'검토 작업',prompt:'로컬 검토',intervalMinutes:0,enabled:false});
  const result=await c.invoke('workflows:run',{id:template.id});await next();
  assert.equal(c.conversations.chat(result.threadId).title,'검토 작업');assert.equal(c.conversations.chat(result.threadId).messages[0].text,'로컬 검토');assert.equal(c.features.workflows.get(template.id).lastStatus,'completed');
});
test('UI drafts block manual template switches and defer due automation',async t=>{
  const {c}=fixture(t);let now=1000000;c.features.workflows.clock=()=>now;
  const template=await c.invoke('workflows:save',{name:'예약 작업',prompt:'검토',intervalMinutes:5,enabled:true});
  await c.invoke('ui:activity',{busy:true,dirty:true});await assert.rejects(c.invoke('workflows:run',{id:template.id}),/미저장/);
  now+=300001;await c.features.scheduler.tick();assert.equal(c.features.workflows.get(template.id).lastStatus,'skipped_busy');assert.equal(c.engine,undefined);
  await c.invoke('ui:activity',{busy:false,dirty:false});now+=300001;await c.features.scheduler.tick();await next();assert.equal(c.features.workflows.get(template.id).lastStatus,'completed');
});
test('shutdown aborts an in-flight workflow before it can start a new native engine',async t=>{
  const {c}=fixture(t);const template=await c.invoke('workflows:save',{name:'종료 경쟁',prompt:'검토',intervalMinutes:0});
  let release;c.selectProject=async()=>new Promise(resolve=>release=resolve);
  const before=FakeEngine.starts,task=c.invoke('workflows:run',{id:template.id});const rejected=assert.rejects(task,/종료|취소/);await next();
  c.features.stopScheduler();await Promise.all([c.stop(),c.features.drained()]);release();await rejected;await next();assert.equal(FakeEngine.starts,before);assert.equal(c.engine,null);
});
test('history landing can inspect capabilities without opening a workspace or its web configuration',t=>{
  const {c}=fixture(t);
  const saved=c.settings(true);
  c.settings=()=>({...saved,workspace:null,workspaceAvailable:false});
  let webChecks=0;
  c.web.status=()=>{webChecks++;return {};};
  const capabilities=c.features.capabilities();
  assert.equal(webChecks,0);
  const patch=capabilities.tools.find(tool=>tool.name==='native_patch_helper');
  assert.equal(patch.available,false);
  assert.match(patch.reason,/프로젝트 폴더/);
  assert.ok(capabilities.tools.filter(tool=>tool.source==='native').every(tool=>!tool.available));
});
