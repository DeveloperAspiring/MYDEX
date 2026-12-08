'use strict';

const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {ConversationStore}=require('../src/conversations.cjs');
const {RoleAgents}=require('../src/role-agents.cjs');

function fixture(){
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'mydex-roles-'));
  const workspace=path.join(root,'workspace');fs.mkdirSync(workspace);
  const conversations=new ConversationStore(root),project=conversations.ensureProject(workspace);
  const parentId='parent-role-test';conversations.createChat(parentId,project.id);
  const settings={model:'local-default',reasoningEffort:'default',reasoningSupport:'unverified'};
  const sessions={first:{settings:()=>settings,redactHistory:value=>String(value).replace('PRIVATE_TOKEN','[REDACTED]')},owner:()=>null,rolesParentBusy:()=>true,startRoleChat:async()=>{throw Error('queued jobs must not start in this fixture');}};
  const create=()=>new RoleAgents({dataRoot:root,conversations,sessions,getModels:async()=>['local-default','local-verifier'],getSettings:()=>settings});
  return {root,workspace,conversations,project,parentId,settings,sessions,create};
}

test('role jobs stay queued behind an occupied parent, do not replay after restart, and deletion removes links',async t=>{
  const f=fixture();t.after(()=>fs.rmSync(f.root,{recursive:true,force:true}));
  const roles=f.create();
  const job=await roles.dispatch({threadId:f.parentId,role:'verification',task:'Check the changed files.',model:'local-verifier'});
  assert.equal(job.status,'queued');
  assert.equal(job.childThreadId,null);
  assert.throws(()=>roles.assertCanDelete([f.parentId]),/Finish or cancel/);
  roles.update(roles.state.jobs[0],'running');
  const restarted=f.create();
  assert.equal(restarted.status({threadId:f.parentId,jobId:job.jobId}).status,'interrupted');
  assert.equal(restarted.state.jobs[0].status,'interrupted');
  restarted.removeChats([f.parentId]);
  assert.deepEqual(restarted.list({threadId:f.parentId}).jobs,[]);
});

test('role result context is bounded, redacted, and scoped to its original parent chat',async t=>{
  const f=fixture();t.after(()=>fs.rmSync(f.root,{recursive:true,force:true}));
  const secondId='second-parent';f.conversations.createChat(secondId,f.project.id);
  const roles=f.create();
  await roles.preferencesSave({projectId:f.project.id,enabled:true,roles:{verification:{model:'local-verifier',effort:'low'}}});
  const job=await roles.dispatch({threadId:f.parentId,role:'verification',task:'Inspect PRIVATE_TOKEN before and after.'});
  const saved=roles.state.jobs.find(row=>row.jobId===job.jobId);
  roles.update(saved,'completed',{result:'PASS PRIVATE_TOKEN'});
  const context=roles.takeContext(f.parentId);
  assert.ok(context.text.includes('PASS [REDACTED]'));
  assert.equal(roles.takeContext(secondId),null);
  roles.markContextDelivered(context.jobIds);
  assert.equal(roles.takeContext(f.parentId),null);
  roles.removeProject(f.project.id);
  assert.equal(roles.state.projects.length,0);
  assert.equal(roles.state.jobs.length,0);
});

test('deleting the parent removes role links but leaves the child chat as an ordinary chat',async t=>{
  const f=fixture();t.after(()=>fs.rmSync(f.root,{recursive:true,force:true}));
  const roles=f.create(),job=await roles.dispatch({threadId:f.parentId,role:'implementation',task:'Make the requested edit.'});
  const childId='ordinary-role-child';f.conversations.createChat(childId,f.project.id);
  const record=roles.state.jobs.find(value=>value.jobId===job.jobId);record.childThreadId=childId;record.status='completed';record.result='Completed result';roles.save();
  roles.removeChats([f.parentId]);
  assert.equal(f.conversations.hasChat(childId),true);
  assert.equal(roles.jobForChild(childId),null);
  assert.equal(roles.parentProject(childId).chat.id,childId);
});

test('reconnecting a project keeps role preferences and lets the same child continue in the chosen folder',async t=>{
  const f=fixture();t.after(()=>fs.rmSync(f.root,{recursive:true,force:true}));
  const roles=f.create(),projectId=f.project.id;
  await roles.preferencesSave({projectId,enabled:true,roles:{verification:{model:'local-verifier',effort:'high'}}});
  const job=await roles.dispatch({threadId:f.parentId,role:'verification',task:'Inspect the project.'});
  const childId='child-to-resume';f.conversations.createChat(childId,projectId);
  const record=roles.state.jobs.find(row=>row.jobId===job.jobId);
  record.childThreadId=childId;roles.update(record,'completed',{result:'Earlier result'});
  const moved=path.join(f.root,'relocated');
  fs.renameSync(f.workspace,moved);f.conversations.relinkProject(projectId,moved);

  const prefs=await roles.preferencesGet({projectId});
  assert.equal(prefs.enabled,false);
  assert.deepEqual(prefs.roles.verification,{model:'local-verifier',effort:'high'});
  const reopened=f.create();
  assert.equal((await reopened.preferencesGet({projectId})).workspace,moved);
  assert.equal(reopened.result({threadId:f.parentId,jobId:job.jobId}).result,'Earlier result');
  f.sessions.roleController=async current=>{
    assert.equal(current.workspace,moved);
    return {invoke:async(method,params)=>{
      assert.equal(method,'chat:send');assert.equal(params.threadId,childId);
      return {turn:{id:'continued-turn'}};
    }};
  };
  const sent=await reopened.followup({threadId:f.parentId,jobId:job.jobId,text:'Continue.'});
  assert.equal(sent.status,'running');
});

test('a failed followup send releases role capacity and preserves the next queued job',async t=>{
  const f=fixture();t.after(()=>fs.rmSync(f.root,{recursive:true,force:true}));
  const roles=f.create(),first=await roles.dispatch({threadId:f.parentId,role:'verification',task:'Initial verification.'});
  const record=roles.state.jobs.find(value=>value.jobId===first.jobId);record.childThreadId='followup-child';roles.update(record,'completed',{result:'Initial result'});
  let resolveChild;
  f.sessions.roleController=()=>new Promise(resolve=>{resolveChild=resolve;});
  const sending=roles.followup({threadId:f.parentId,jobId:first.jobId,text:'Check one more case.'});
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(roles.active?.job.jobId,first.jobId);
  const next=await roles.dispatch({threadId:f.parentId,role:'troubleshooting',task:'Next queued task.'});
  resolveChild({invoke:async()=>{throw Error('synthetic send failure');}});
  await assert.rejects(sending,/synthetic send failure/);
  assert.equal(roles.active,null);
  assert.equal(roles.result({threadId:f.parentId,jobId:first.jobId}).status,'failed');
  assert.equal(roles.result({threadId:f.parentId,jobId:next.jobId}).status,'queued');
});
