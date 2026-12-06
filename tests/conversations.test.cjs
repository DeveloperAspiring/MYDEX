'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { ConversationStore } = require('../src/conversations.cjs');
const { atomicWrite } = require('../src/settings.cjs');

function fixture(t) {
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'mydex-conversations-'));
  const a=path.join(root,'project-a'),b=path.join(root,'project-b');fs.mkdirSync(a);fs.mkdirSync(b);
  const data=path.join(root,'data');t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  return {root,a,b,data,store:new ConversationStore(data)};
}
test('projects isolate chats and preserve selected chat, title and explicit deselection', t=>{
  const f=fixture(t),a=f.store.ensureProject(f.a),b=f.store.ensureProject(f.b);
  f.store.createChat('thread-a',a.id);f.store.beginTurn('thread-a','  첫 번째 질문\n프로젝트 A  ');f.store.finishTurn('thread-a');
  f.store.selectProject(b.id);f.store.createChat('thread-b',b.id);
  assert.deepEqual(f.store.listChats(a.id).chats.map(c=>c.id),['thread-a']);
  assert.equal(f.store.listChats(a.id).chats[0].title,'첫 번째 질문 프로젝트 A');
  f.store.selectProject(a.id);let fresh=new ConversationStore(f.data);
  assert.equal(fresh.listProjects().selectedThreadId,'thread-a');
  fresh.deselect();fresh=new ConversationStore(f.data);assert.equal(fresh.listProjects().selectedThreadId,null);
  assert.equal(fresh.listChats(a.id).chats.length,1);
});
test('crashed streaming messages recover as interrupted and final item updates deduplicate',t=>{
  const f=fixture(t),p=f.store.ensureProject(f.a);f.store.createChat('t',p.id);f.store.beginTurn('t','question');f.store.markStarted('t','turn');
  f.store.assistant('t',{itemId:'message',turnId:'turn',text:'부분 ',append:true});f.store.assistant('t',{itemId:'message',turnId:'turn',text:'응답',append:true});
  const fresh=new ConversationStore(f.data),chat=fresh.chat('t');assert.equal(chat.status,'interrupted');
  assert.equal(chat.messages.at(-1).text,'부분 응답');assert.equal(chat.messages.at(-1).status,'interrupted');
  fresh.assistant('t',{itemId:'message',turnId:'turn',text:'완료 응답',completed:true});fresh.finishTurn('t');
  assert.equal(fresh.chat('t').messages.filter(m=>m.role==='assistant').length,1);assert.equal(fresh.chat('t').messages.at(-1).text,'완료 응답');
});
test('corrupt, duplicate or foreign thread state fails closed without rewriting a file',t=>{
  const f=fixture(t);fs.mkdirSync(f.data);const file=path.join(f.data,'conversations.json');fs.writeFileSync(file,'{broken');
  assert.throws(()=>new ConversationStore(f.data).listProjects(),/덮어쓰지 않았습니다/);assert.equal(fs.readFileSync(file,'utf8'),'{broken');
  fs.unlinkSync(file);const s=new ConversationStore(f.data),p=s.ensureProject(f.a);s.createChat('known',p.id);
  assert.throws(()=>s.chat('arbitrary-native-thread'),/저장된 대화만/);
  const raw=JSON.parse(fs.readFileSync(file));raw.chats.push({...raw.chats[0]});fs.writeFileSync(file,JSON.stringify(raw));
  assert.throws(()=>new ConversationStore(f.data).listProjects(),/손상/);
});
test('atomic persistence failure does not advance in-memory or on-disk messages',t=>{
  const f=fixture(t),p=f.store.ensureProject(f.a);f.store.createChat('t',p.id);const before=fs.readFileSync(f.store.file,'utf8');
  f.store.write=()=>{throw Error('fixture disk full');};assert.throws(()=>f.store.beginTurn('t','must not claim saved'),/저장하지 못했습니다/);
  assert.equal(f.store.chat('t').messages.length,0);assert.equal(fs.readFileSync(f.store.file,'utf8'),before);
  f.store.write=atomicWrite;f.store.beginTurn('t','saved');assert.equal(f.store.chat('t').messages.length,1);
});
test('removed project paths remain listable while explicit path selection validates existence',t=>{
  const f=fixture(t),p=f.store.ensureProject(f.a);f.store.createChat('t',p.id);fs.rmdirSync(f.a);
  const fresh=new ConversationStore(f.data);assert.equal(fresh.listProjects().projects[0].id,p.id);assert.equal(fresh.listChats(p.id).chats[0].id,'t');
  assert.throws(()=>fresh.ensureProject(f.a));
});
test('write-size guard preserves the previous readable catalog before 64MB is exceeded',t=>{
  const f=fixture(t),p=f.store.ensureProject(f.a);f.store.createChat('t',p.id);const before=fs.readFileSync(f.store.file,'utf8');
  const chunk='x'.repeat(2000000);
  assert.throws(()=>f.store.mutate(d=>{for(let i=0;i<34;i++)d.chats[0].messages.push({id:'m'+i,role:'assistant',text:chunk,createdAt:new Date().toISOString(),status:'completed'});}),/64MB/);
  assert.equal(fs.readFileSync(f.store.file,'utf8'),before);assert.equal(f.store.chat('t').messages.length,0);
});
