'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {Controller}=require('../src/controller.cjs'),{ConversationStore}=require('../src/conversations.cjs'),{atomicWrite}=require('../src/settings.cjs'),{png,data}=require('./helpers/chat-image-fixture.cjs');
const A='01234567-1234-1234-1234-123456789abc',B='01234567-1234-1234-1234-123456789def',C='01234567-1234-1234-1234-123456789aaa';
function fixture(t){const root=fs.mkdtempSync(path.join(os.tmpdir(),'mydex-project-deletion-')),workspace=path.join(root,'project');fs.mkdirSync(workspace);fs.writeFileSync(path.join(workspace,'keep-source.txt'),'owned source remains');const options={dataRoot:path.join(root,'data'),defaultWorkspace:workspace,enginePath:path.join(root,'fixture-engine')},c=new Controller(options),project=c.conversations.ensureProject(workspace);c.conversations.createChat(A,project.id);c.store.save({...c.store.get(),model:'fixture-local'});t.after(async()=>{await c.stop();assert(path.resolve(root).startsWith(path.resolve(os.tmpdir())+path.sep+'mydex-project-deletion-'));fs.rmSync(root,{recursive:true,force:true});});return {root,workspace,options,c,project};}
const remove=(c,id)=>c.invoke('projects:delete',{projectId:id,confirmed:true});
function body(c,id,attachment){c.conversations.beginTurn(id,'fixture body to remove',attachment?[attachment]:[]);c.conversations.finishTurn(id);}
function rollout(c,id){const dir=path.join(c.dataRoot,'engine','sessions','2026','12','04');fs.mkdirSync(dir,{recursive:true});const file=path.join(dir,'rollout-time-'+id+'.jsonl');fs.writeFileSync(file,JSON.stringify({type:'session_meta',payload:{id}})+'\n');return file;}
function otherProject(c,root){const folder=path.join(root,'other');fs.mkdirSync(folder);const p=c.conversations.ensureProject(folder);c.conversations.createChat(C,p.id);return p;}
function image(c){const {previewDataUrl,...m}=c.attachments.import([{name:'fixture.png',dataUrl:data(png())}])[0];return m;}

test('selected project cascades all chats including archived, removes exact rollouts, preserves actual source and other project',async t=>{
 const {c,root,project,workspace}=fixture(t);body(c,A);const a=rollout(c,A);c.conversations.createChat(B,project.id);body(c,B);c.conversations.archiveChat(B,true);const b=rollout(c,B),p2=otherProject(c,root),untouched=rollout(c,C);await c.selectProject(project);c.conversations.selectChat(A);c.permissions.set({chatMode:'allow'},c.permissionOwner(A));assert.equal((await c.invoke('projects:list')).projects.find(p=>p.id===project.id).chatCount,2);
 const result=await remove(c,project.id);assert(result.deleted);assert.equal(result.selectedProjectId,null);assert.equal(result.selectedThreadId,null);assert.deepEqual(result.deletedThreadIds.sort(),[A,B].sort());assert.equal(result.cleanup.sessions.removed,2);assert(!result.cleanup.retryable);for(const f of [a,b])assert(!fs.existsSync(f));assert(fs.existsSync(untouched));assert.equal(fs.readFileSync(path.join(workspace,'keep-source.txt'),'utf8'),'owned source remains');assert(c.conversations.hasChat(C));assert.equal(c.conversations.project(p2.id).lastThreadId,C);assert(!c.permissions.snapshot().overrides.some(p=>p.threadId===A));assert(!fs.readFileSync(c.conversations.file,'utf8').includes('fixture body to remove'));assert(new ConversationStore(c.dataRoot).deletedProject(project.id));
});

test('nonselected project deletion leaves current project, chat and settings workspace untouched',async t=>{
 const {c,root,project}=fixture(t),p2=otherProject(c,root);await c.selectProject(p2);c.conversations.selectChat(C);const before=c.store.get(),result=await remove(c,project.id);assert.equal(result.selectedProjectId,p2.id);assert.equal(result.selectedThreadId,C);assert.deepEqual(c.store.get(),before);assert.equal((await c.invoke('projects:list')).selectedProjectId,p2.id);
});

test('last project deletion stays empty across restart, settings save and default chat/file/engine entrypoints',async t=>{
 const {c,options,project}=fixture(t);await remove(c,project.id);const restarted=new Controller(options);t.after(()=>restarted.stop());assert.equal((await restarted.invoke('projects:list')).projects.length,0);assert.equal((await restarted.invoke('projects:list')).selectedProjectId,null);assert.deepEqual(await restarted.invoke('chats:list'),{chats:[],selectedThreadId:null});await restarted.invoke('settings:save',{model:'fixture-new-local'});assert.equal((await restarted.invoke('projects:list')).projects.length,0);assert.equal((await restarted.invoke('settings:get')).model,'fixture-new-local');await restarted.invoke('chat:deselect');await assert.rejects(restarted.invoke('chat:start'),/프로젝트/);await assert.rejects(restarted.ensureEngine(),/프로젝트/);await assert.rejects(restarted.invoke('workspace:read',{path:'keep-source.txt'}),/프로젝트/);assert(!restarted.conversations.hasChat(A));assert(!restarted.engine);
});

test('explicitly adding the same folder creates a new identity without reviving deleted chats',async t=>{
 const {c,workspace,project}=fixture(t);await remove(c,project.id);const added=await c.invoke('projects:select',{path:workspace});assert.notEqual(added.id,project.id);assert.equal((await c.invoke('projects:list')).selectedProjectId,added.id);assert.equal(c.conversations.listChats(added.id,{includeArchived:true}).chats.length,0);await assert.rejects(c.invoke('chat:resume',{threadId:A}));assert.throws(()=>c.conversations.createChat(A,added.id));
});

test('settings cannot silently activate a removed workspace while another project is selected',async t=>{
 const {c,root,project,workspace}=fixture(t),p2=otherProject(c,root);await c.selectProject(p2);await remove(c,project.id);const before=c.store.get();await assert.rejects(c.invoke('settings:save',{workspace}),/명시적으로 다시 추가/);assert.deepEqual(c.store.get(),before);assert.equal(c.conversations.selectedProject().id,p2.id);assert(!c.conversations.load().projects.some(p=>p.id===project.id));
});

test('shared images in other projects survive cascade and are removed only after last project reference',async t=>{
 const {c,root,project}=fixture(t),meta=image(c);body(c,A,meta);const p2=otherProject(c,root);body(c,C,meta);let result=await remove(c,project.id);assert.equal(result.cleanup.images.shared,1);assert.equal(c.attachments.preview(meta.id).id,meta.id);result=await remove(c,p2.id);assert.equal(result.cleanup.images.removed,2);assert(!fs.existsSync(path.join(c.attachments.dir,meta.id+'.json')));
});

test('catalog commit failure leaves project chats, rollouts, image and workflows intact',async t=>{
 const {c,project}=fixture(t),meta=image(c);body(c,A,meta);const file=rollout(c,A),task=c.features.workflows.save({name:'fixture',prompt:'fixture',intervalMinutes:5,enabled:true},c.store.get().workspace),before=fs.readFileSync(c.conversations.file);c.conversations.write=()=>{throw Error('fixture catalog write');};await assert.rejects(remove(c,project.id),/fixture catalog write/);assert.deepEqual(fs.readFileSync(c.conversations.file),before);assert(c.conversations.hasChat(A));assert(fs.existsSync(file));assert(c.attachments.preview(meta.id));assert(c.features.workflows.get(task.id));assert(!c.conversations.deletedProject(project.id));assert(!c.threadPending);
});

test('corrupt image cleanup remains durable after project removal and retry can finish using only deleted project ID',async t=>{
 const {c,project}=fixture(t),meta=image(c);body(c,A,meta);const sidecar=path.join(c.attachments.dir,meta.id+'.json');fs.writeFileSync(sidecar,'{broken');let result=await remove(c,project.id);assert(result.deleted&&result.cleanup.retryable);let snapshot=new ConversationStore(c.dataRoot).listProjects();assert.deepEqual(snapshot.pendingProjectDeletions,[{projectId:project.id}]);assert.deepEqual(snapshot.pendingDeletions,[{threadId:A,projectId:project.id}]);assert(!JSON.stringify(snapshot).includes(meta.id));assert(!JSON.stringify(snapshot).includes('pathHash'));assert(!JSON.stringify(snapshot).includes('workflowIds'));c.conversations=new ConversationStore(c.dataRoot);fs.writeFileSync(sidecar,JSON.stringify(meta));result=await remove(c,project.id);assert(!result.cleanup.retryable);snapshot=await c.invoke('projects:list');assert(!snapshot.pendingProjectDeletions);assert(!snapshot.pendingDeletions);assert(!fs.existsSync(sidecar));
});

test('individual chat cleanup retry works even after its project was deleted',async t=>{
 const {c,project}=fixture(t),file=rollout(c,A),unlink=fs.unlinkSync;fs.unlinkSync=function(p,...args){if(p===file)throw Error('fixture lock');return unlink.call(this,p,...args);};try{assert((await remove(c,project.id)).cleanup.retryable);}finally{fs.unlinkSync=unlink;}const result=await c.invoke('chats:delete',{threadId:A,confirmed:true});assert(!result.cleanup.retryable);assert(!fs.existsSync(file));assert(!c.conversations.deletedChat(A).cleanupPending);assert(!c.conversations.load().projects.length);assert(!(await remove(c,project.id)).cleanup.retryable);
});

test('project workflow cleanup failure warns and blocks orphan execution, then durable retry removes only captured tasks',async t=>{
 const {c,root,project}=fixture(t),w=c.features.workflows.save({name:'removed task',prompt:'fixture',intervalMinutes:5,enabled:true},c.store.get().workspace),p2=otherProject(c,root),other=c.features.workflows.save({name:'retained task',prompt:'fixture'},p2.path);await c.selectProject(project);c.features.workflows.write=()=>{throw Error('fixture workflow lock');};let result=await remove(c,project.id);assert(result.cleanup.retryable);assert(result.warnings.some(w=>w.includes('자동 작업')));assert.equal(c.features.scheduler.isProjectActive(project.path),false);await assert.rejects(c.features.runWorkflow(w.id),/삭제한 프로젝트/);assert.equal((await c.invoke('projects:list')).projects.length,1);c.features.workflows.write=atomicWrite;c.conversations=new ConversationStore(c.dataRoot);result=await remove(c,project.id);assert(!result.cleanup.retryable);assert.equal(result.cleanup.workflowsRemoved,1);assert.throws(()=>c.features.workflows.get(w.id));assert.equal(c.features.workflows.get(other.id).id,other.id);
});

test('corrupt workflow data rejects before catalog mutation',async t=>{
 const {c,project}=fixture(t);fs.writeFileSync(c.features.workflows.file,'{broken');c.features.workflows.data=null;await assert.rejects(remove(c,project.id),/로컬 작업 파일/);assert(c.conversations.hasChat(A));assert(!c.conversations.deletedProject(project.id));
});

test('strict ID and explicit confirmation cannot accept arbitrary filesystem paths',async t=>{
 const {c,project}=fixture(t);for(const p of [{},{projectId:project.id},{projectId:project.id,confirmed:false},{projectId:project.id,confirmed:true,path:'C:/outside'},{projectId:null,confirmed:true}])await assert.rejects(c.invoke('projects:delete',p),/명시적 삭제 확인/);await assert.rejects(remove(c,'missing'));assert(c.conversations.project(project.id));
});

test('active root, child, ACK, workflow, terminal, attachment and approval work blocks both project deletion entrypoints',async t=>{
 const {c,project}=fixture(t);for(const[name,value]of [['activeTurn',{threadId:A,turnId:'turn'}],['turnPending',true],['threadPending',true],['attachmentsPending',true],['starting',Promise.resolve()],['stopping',true]]){const old=c[name];c[name]=value;try{await assert.rejects(remove(c,project.id));await assert.rejects(c.features.invoke('projects:delete',{projectId:project.id,confirmed:true}));}finally{c[name]=old;}}
 for(const name of ['terminalPending','startingWorkflow']){c.features[name]=true;await assert.rejects(remove(c,project.id));c.features[name]=false;}
 for(const map of [c.features.dispatches,c.features.runs,c.permissionPending,c.statusQueries]){if(map instanceof Set)map.add('fixture');else map.set('fixture',{});await assert.rejects(remove(c,project.id));map.clear();}
 c.engine={liveTurns:new Map([['child',{threadId:'child'}]])};await assert.rejects(remove(c,project.id));c.engine={approvals:new Map([['approval',{}]])};await assert.rejects(remove(c,project.id));c.engine={pending:new Map([['rpc',{}]])};await assert.rejects(remove(c,project.id));c.engine=null;assert(c.conversations.hasChat(A));
});

test('saved running messages and idle engine stop failure preserve catalog and side files',async t=>{
 const {c,project}=fixture(t),file=rollout(c,A);c.conversations.beginTurn(A,'fixture running');await assert.rejects(remove(c,project.id),/진행 중/);c.conversations.finishTurn(A);c.engine={async stop(){throw Error('fixture stop failure');}};await assert.rejects(remove(c,project.id),/fixture stop failure/);assert(c.conversations.hasChat(A));assert(fs.existsSync(file));assert(!c.conversations.deletedProject(project.id));
});

test('empty removed project still preserves prior completed chat tombstones and refuses malformed tombstone ownership',async t=>{
 const {c,project}=fixture(t);await c.invoke('chats:delete',{threadId:A,confirmed:true});await remove(c,project.id);const fresh=new ConversationStore(c.dataRoot);assert(fresh.deletedChat(A));assert(fresh.deletedProject(project.id));const d=structuredClone(fresh.load());d.deletedProjects[0].projectId='foreign';assert.throws(()=>fresh.validate(d),/삭제 기록/);
});
