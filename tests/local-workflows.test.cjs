'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {WorkflowStore,WorkflowScheduler}=require('../src/local-workflows.cjs');
function fixture(t){const root=fs.mkdtempSync(path.join(os.tmpdir(),'mydex-workflow-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));let now=1000000;const store=new WorkflowStore(root,{clock:()=>now});return {root,store,advance:n=>now+=n};}
test('templates persist per project and corrupt data is never silently replaced',t=>{
  const {root,store}=fixture(t);const w=store.save({name:'검토',prompt:'변경을 검토하세요',intervalMinutes:0,enabled:false},root);
  assert.equal(new WorkflowStore(root).get(w.id).prompt,'변경을 검토하세요');
  assert.throws(()=>store.save({name:'bad',prompt:'x',intervalMinutes:1,enabled:true},root));
  fs.writeFileSync(store.file,'broken');assert.throws(()=>new WorkflowStore(root).list(),/기존 파일/);assert.equal(fs.readFileSync(store.file,'utf8'),'broken');
});
test('restart marks interrupted and missed work without re-executing it',t=>{
  const {root,store,advance}=fixture(t);const w=store.save({name:'주기',prompt:'검토',intervalMinutes:5,enabled:true},root);
  store.mark(w.id,'running',{threadId:'thread-local'});advance(600000);
  const reopened=new WorkflowStore(root,{clock:()=>1600000});assert.equal(reopened.get(w.id).lastStatus,'missed');assert.equal(reopened.due().length,0);
});
test('scheduler skips busy/inactive projects and never overlaps a dispatch',async t=>{
  const {root,store,advance}=fixture(t);const w=store.save({name:'주기',prompt:'검토',intervalMinutes:5,enabled:true},root);let busy=true,active=true,calls=0,release;
  const scheduler=new WorkflowScheduler({store,isBusy:()=>busy,isProjectActive:()=>active,run:async id=>{calls++;store.mark(id,'running',{threadId:'t'});await new Promise(r=>release=r);}});t.after(()=>scheduler.stop());
  advance(300001);await scheduler.tick();assert.equal(store.get(w.id).lastStatus,'skipped_busy');assert.equal(calls,0);
  busy=false;active=false;advance(300001);await scheduler.tick();assert.equal(store.get(w.id).lastStatus,'skipped_project');
  active=true;advance(300001);const running=scheduler.tick();await scheduler.tick();assert.equal(calls,1);release();await running;
  scheduler.stop();advance(300001);await scheduler.tick();assert.equal(calls,1);
});
test('failed writes retain the last valid in-memory template and persisted file',t=>{
  const {root,store}=fixture(t);const w=store.save({name:'original',prompt:'one',intervalMinutes:0},root),before=fs.readFileSync(store.file,'utf8');store.write=()=>{throw Error('disk full');};
  assert.throws(()=>store.save({...w,name:'changed'},root),/disk full/);assert.equal(store.get(w.id).name,'original');assert.equal(fs.readFileSync(store.file,'utf8'),before);
});
