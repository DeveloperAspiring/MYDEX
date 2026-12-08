'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {EventEmitter}=require('node:events');
const {Controller}=require('../src/controller.cjs');

class ResumeEngine extends EventEmitter {
  static instances=[];
  constructor(options){super();this.options=options;this.state='stopped';ResumeEngine.instances.push(this);}
  async start(){this.state='ready';return {};}
  async stop(){this.state='stopped';this.emit('exit',{code:0});}
  async resumeThread(threadId){this.resumed=threadId;return {thread:{id:threadId,cwd:this.options.cwd},modelProvider:'mydex_local'};}
  async interrupt(){return {};}
}
function fixture(t,{pickWorkspace}={}){
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'mydex-portable-projects-')),
    dataRoot=path.join(root,'data'),enginePath=path.join(root,'engine.exe'),folder=path.join(root,'chosen');
  fs.writeFileSync(enginePath,'fixture');fs.mkdirSync(folder);
  const controller=new Controller({dataRoot,enginePath,historyLanding:true,pickWorkspace,EngineClass:ResumeEngine});
  t.after(async()=>{await controller.stop();fs.rmSync(root,{recursive:true,force:true});});
  return {root,dataRoot,enginePath,folder,controller};
}

test('desktop history landing has no implicit workspace or visible project',async t=>{
  const f=fixture(t),settings=await f.controller.invoke('settings:get');
  assert.equal(settings.workspace,null);assert.equal(settings.workspaceAvailable,false);
  assert.deepEqual((await f.controller.invoke('projects:list')).projects,[]);
  await f.controller.invoke('settings:save',{model:'local-test'});
  assert.equal((await f.controller.invoke('settings:get')).workspace,null);
  assert.deepEqual((await f.controller.invoke('projects:list')).projects,[]);
  assert.equal(fs.existsSync(path.join(f.root,'workspace')),false);
});

test('offline history is readable, relink retains IDs and transcript, and resume uses new cwd',async t=>{
  const f=fixture(t,{pickWorkspace:async()=>f.folder});
  f.controller.store.save({baseUrl:'http://127.0.0.1:1/v1',model:'local-test',workspace:null});
  const oldFolder=path.join(f.root,'moved-away');fs.mkdirSync(oldFolder);
  const project=f.controller.conversations.ensureProject(oldFolder),chat=f.controller.conversations.createChat('thread-preserved',project.id);
  f.controller.conversations.beginTurn(chat.id,'original question');f.controller.conversations.finishTurn(chat.id,'completed');
  f.controller.conversations.archiveChat(chat.id,true);fs.rmSync(oldFolder,{recursive:true,force:true});

  const listing=await f.controller.invoke('projects:list');assert.equal(listing.projects[0].available,false);
  assert.equal((await f.controller.invoke('chats:recent',{includeArchived:true})).chats[0].id,chat.id);
  const read=await f.controller.invoke('chats:get',{threadId:chat.id});assert.equal(read.project.available,false);assert.equal(read.conversation.messages[0].text,'original question');
  await assert.rejects(f.controller.invoke('chat:resume',{threadId:chat.id}),/프로젝트 폴더/);assert.equal(f.controller.engine,undefined);

  const linked=await f.controller.invoke('projects:relink',{projectId:project.id});assert.equal(linked.projectId,project.id);assert.equal(linked.available,true);
  const updated=f.controller.conversations.chat(chat.id);assert.equal(updated.id,chat.id);assert.equal(updated.archived,true);assert.equal(updated.messages[0].text,'original question');
  const result=await f.controller.invoke('chat:resume',{threadId:chat.id});assert.equal(result.conversation.id,chat.id);
  assert.equal(ResumeEngine.instances.at(-1).options.cwd,f.folder);assert.equal(ResumeEngine.instances.at(-1).resumed,chat.id);
});
