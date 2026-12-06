'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {Controller}=require('../src/controller.cjs'),{createResponsesFixture}=require('./helpers/responses-fixture.cjs');
const enginePath=process.env.MYDEX_ENGINE_EXE;
test('native project cascade removes real rollouts after a controlled tool turn and cannot reappear after cold restart',{skip:!enginePath,timeout:60000},async t=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'mydex-project-deletion-native-')),workspace=path.join(root,'workspace'),dataRoot=path.join(root,'data'),fixture=await createResponsesFixture({workspace});
 const create=()=>new Controller({dataRoot,defaultWorkspace:workspace,enginePath}),first=create();let second;
 t.after(async()=>{await first.stop();await second?.stop();await fixture.close();assert(path.resolve(root).startsWith(path.resolve(os.tmpdir())+path.sep+'mydex-project-deletion-native-'));fs.rmSync(root,{recursive:true,force:true});});
 first.on('event',e=>{if(e.type==='approval'){const known=e.method==='item/commandExecution/requestApproval'&&String(e.params.command).includes('Get-Content')&&String(e.params.command).includes('mydex-fixture.txt');first.invoke('approval:respond',{requestId:e.id,decision:known?'accept':'decline'}).catch(()=>{});}});
 await first.invoke('settings:save',{baseUrl:fixture.baseUrl,model:fixture.state.model,workspace,timeoutMs:15000});const project=first.conversations.selectedProject(),{thread}=await first.invoke('chat:start');let listener,timer;
 const done=new Promise((resolve,reject)=>{listener=e=>{if(e.type==='notification'&&e.method==='turn/completed'&&e.params.threadId===thread.id)resolve(e.params.turn);};first.on('event',listener);timer=setTimeout(()=>reject(Error('native project fixture timed out')),25000);});
 try{await first.invoke('chat:send',{threadId:thread.id,text:'SYNTHETIC_PROJECT_DELETE_FIXTURE: Read the controlled fixture using a tool.'});assert.equal((await done).status,'completed');}finally{clearTimeout(timer);first.off('event',listener);}
 assert(fixture.state.toolOutputSeen);const {thread:archived}=await first.invoke('chat:start');first.conversations.archiveChat(archived.id,true);
 const otherPath=path.join(root,'retained');fs.mkdirSync(otherPath);const otherProject=first.conversations.ensureProject(otherPath);first.conversations.createChat('owned-retained-chat',otherProject.id);first.conversations.selectProject(project.id);
 const result=await first.invoke('projects:delete',{projectId:project.id,confirmed:true});assert(result.deleted&&!result.cleanup.retryable,JSON.stringify(result));assert(result.cleanup.sessions.removed>=1,JSON.stringify(result));assert.deepEqual(new Set(result.deletedThreadIds),new Set([thread.id,archived.id]));assert(fs.existsSync(path.join(workspace,'mydex-fixture.txt')));assert(first.conversations.hasChat('owned-retained-chat'));
 second=create();const snapshot=await second.invoke('projects:list');assert(!snapshot.projects.some(p=>p.id===project.id));assert.equal(snapshot.projects.length,1);assert.equal(snapshot.selectedProjectId,null);await assert.rejects(second.invoke('chat:resume',{threadId:thread.id}));await assert.rejects(second.invoke('chat:start'));assert(!second.engine);
 t.diagnostic(JSON.stringify({syntheticProfileOnly:true,gpuRequests:0,deletedChats:result.deletedThreadIds.length,nativeRolloutsRemoved:result.cleanup.sessions.removed,sourceFolderRetained:true,coldRestartDidNotRecreateProject:true}));
});
