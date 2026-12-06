'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {ConversationStore}=require('../src/conversations.cjs');
function setup(t){const root=fs.mkdtempSync(path.join(os.tmpdir(),'mydex-chat-manage-')),a=path.join(root,'project-a'),b=path.join(root,'project-b');fs.mkdirSync(a);fs.mkdirSync(b);t.after(()=>fs.rmSync(root,{recursive:true,force:true}));const store=new ConversationStore(path.join(root,'data'));return {root,store,a:store.ensureProject(a),b:store.ensureProject(b)};}
test('rename, pin and archive preserve old format and all messages without destructive deletion',t=>{
  const f=setup(t);f.store.createChat('first',f.a.id);f.store.createChat('second',f.a.id);f.store.renameChat('first','사용자 제목');f.store.beginTurn('first','첫 메시지로 제목 덮어쓰지 않기');f.store.finishTurn('first');assert.equal(f.store.chat('first').title,'사용자 제목');f.store.pinChat('first',true);assert.equal(f.store.listChats(f.a.id).chats[0].id,'first');
  f.store.archiveChat('first',true);assert.equal(f.store.listChats(f.a.id).chats.length,1);assert.equal(f.store.listChats(f.a.id,{includeArchived:true}).chats.length,2);assert.equal(f.store.listProjects().selectedThreadId,null);assert.equal(f.store.chat('first').messages.length,1);
  const fresh=new ConversationStore(path.dirname(f.store.file));assert.equal(fresh.chat('first').archived,true);assert.equal(fresh.chat('first').pinned,true);fresh.selectChat('first');assert.equal(fresh.chat('first').archived,false);
  const old=JSON.parse(fs.readFileSync(f.store.file));for(const c of old.chats){delete c.archived;delete c.pinned;delete c.titleEdited;}fs.writeFileSync(f.store.file,JSON.stringify(old));const legacy=new ConversationStore(path.dirname(f.store.file));assert.equal(legacy.listChats(f.a.id).chats.length,2);assert.equal(JSON.parse(fs.readFileSync(f.store.file)).version,1);
});
test('search scopes project and title/content, includes archived hits and exports only owned text',t=>{
  const f=setup(t);f.store.createChat('a',f.a.id);f.store.beginTurn('a','unique needle in content');f.store.finishTurn('a');f.store.createChat('b',f.b.id);f.store.renameChat('b','needle title');f.store.archiveChat('b',true);
  assert.equal(f.store.searchChats({query:'NEEDLE'}).chats.length,2);assert.deepEqual(f.store.searchChats({query:'needle',projectId:f.a.id}).chats.map(c=>c.id),['a']);assert.ok(f.store.searchChats({query:'needle'}).chats.some(c=>c.archived));
  const json=f.store.exportChat('a','json'),md=f.store.exportChat('a','md');assert.equal(typeof json.content,'string');assert.equal(JSON.parse(json.content).conversation.messages[0].text,'unique needle in content');assert.match(md.content,/## 사용자/);assert.match(md.content,/unique needle/);assert.ok(!json.filename.includes('/')&&!json.filename.includes('\\'));
  assert.throws(()=>f.store.exportChat('native-only-thread','json'),/저장된 대화만/);assert.throws(()=>f.store.exportChat('a','html'));assert.throws(()=>f.store.searchChats({query:'x',projectId:'unknown'}));
});
test('duplicate and dangerous titles produce distinct safe export filenames and reject invalid metadata',t=>{
  const f=setup(t);f.store.createChat('a',f.a.id);f.store.createChat('b',f.a.id);for(const id of ['a','b'])f.store.renameChat(id,'../CON: <same> / title🙂');const a=f.store.exportChat('a','md'),b=f.store.exportChat('b','md');assert.notEqual(a.filename,b.filename);assert.ok(a.filename.startsWith('chat-'));assert.ok(!/[<>:"/\\|?*]/.test(a.filename));
  assert.throws(()=>f.store.renameChat('a','  '));assert.throws(()=>f.store.renameChat('a','x'.repeat(129)));assert.throws(()=>f.store.archiveChat('a','true'));assert.throws(()=>f.store.pinChat('a',1));
  const before=fs.readFileSync(f.store.file,'utf8');f.store.write=()=>{throw Error('disk full');};assert.throws(()=>f.store.archiveChat('a',true),/저장/);assert.equal(fs.readFileSync(f.store.file,'utf8'),before);assert.equal(f.store.chat('a').archived,false);
});
