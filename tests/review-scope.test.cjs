'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {EventEmitter}=require('node:events');
const {targetFor,validSha}=require('../ui/review-scope.js');
const {ConversationStore}=require('../src/conversations.cjs');
const {Controller}=require('../src/controller.cjs');

test('review scope payloads match the four native targets and validate commit/custom input',()=>{
  assert.deepEqual(targetFor('uncommittedChanges',{}),{type:'uncommittedChanges'});
  assert.deepEqual(targetFor('baseBranch',{branch:'feature/review'}),{type:'baseBranch',branch:'feature/review'});
  assert.deepEqual(targetFor('commit',{sha:'A1B2C3D'}),{type:'commit',sha:'A1B2C3D'});
  assert.deepEqual(targetFor('custom',{instructions:'Check input validation.'}),{type:'custom',instructions:'Check input validation.'});
  assert.equal(validSha('abcdef0'),true);assert.equal(validSha('not-a-sha'),false);
  for(const values of [{sha:'bad'},{}])assert.throws(()=>targetFor('commit',values),/SHA/);
  assert.throws(()=>targetFor('custom',{instructions:'  '}),/지시/);
});

test('native review mode start and exact public findings persist as one lifecycle entry each',t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'mydex-review-history-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const workspace=path.join(root,'project');fs.mkdirSync(workspace);const store=new ConversationStore(root),project=store.ensureProject(workspace);store.createChat('review-chat',project.id);
  const finding='Fixture review result\n\n- [P2] QA finding';
  store.reviewEvent('review-chat',{itemId:'entered-review',turnId:'root-turn',phase:'entered',target:'uncommittedChanges',text:'코드 리뷰 시작 · current changes'});
  store.reviewEvent('review-chat',{itemId:'exited-review',turnId:'root-turn',phase:'exited',target:'uncommittedChanges',text:finding});
  const messages=store.chat('review-chat').messages;assert.equal(messages.length,2);assert.equal(messages[0].role,'system');assert.equal(messages[0].reviewEvent.phase,'entered');assert.equal(messages[1].role,'assistant');assert.equal(messages[1].reviewEvent.phase,'exited');assert.equal(messages[1].text,finding);
  const reopened=new ConversationStore(root);assert.equal(reopened.chat('review-chat').messages[1].text,finding);
});

test('controller normalizes review root IDs, persists native mode notes, and does not store duplicate finding text',async t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'mydex-review-controller-')),workspace=path.join(root,'project'),data=path.join(root,'data');fs.mkdirSync(workspace);fs.mkdirSync(data);const enginePath=path.join(root,'engine');fs.writeFileSync(enginePath,'fixture');
  class FakeEngine extends EventEmitter{constructor(options){super();this.options=options;this.liveTurns=new Map();this.state='stopped';}async start(){this.state='ready';}async stop(){this.state='stopped';this.liveTurns.clear();}async startThread(){return {thread:{id:'review-thread',cwd:workspace}};}async resumeThread(id){return {thread:{id,cwd:workspace}};}async sendTurn(){return {turn:{id:'turn'}};}}
  const controller=new Controller({dataRoot:data,defaultWorkspace:workspace,enginePath,EngineClass:FakeEngine});controller.store.save({baseUrl:'http://127.0.0.1:1/v1',model:'fixture',workspace,timeoutMs:1000});t.after(async()=>{controller.features.stopScheduler();await controller.stop();fs.rmSync(root,{recursive:true,force:true});});
  const started=await controller.invoke('chat:start');const threadId=started.thread.id;controller.reviewStarted(threadId,{type:'uncommittedChanges'});controller.reviewAccepted(threadId,{type:'uncommittedChanges'},{reviewThreadId:threadId,turn:{id:'root-review'}});
  controller.notification({method:'turn/started',params:{threadId,turn:{id:'internal-review',rootTurnId:'root-review',status:'inProgress'}}});
  const finding='Fixture review result\n\n- [P2] QA finding';
  controller.notification({method:'item/completed',params:{threadId,turnId:'root-review',item:{id:'entered',type:'enteredReviewMode',review:'current changes'}}});
  controller.notification({method:'item/completed',params:{threadId,turnId:'root-review',item:{id:'exited',type:'exitedReviewMode',review:finding}}});
  controller.notification({method:'item/completed',params:{threadId,turnId:'root-review',item:{id:'mirror',type:'agentMessage',phase:null,text:finding}}});
  controller.notification({method:'turn/completed',params:{threadId,turn:{id:'root-review',rootTurnId:'root-review',status:'completed'}}});
  const messages=controller.conversations.chat(threadId).messages;assert.equal(messages.filter(message=>message.reviewEvent).length,2);assert.equal(messages.filter(message=>message.text===finding).length,1);assert.equal(messages.find(message=>message.reviewEvent?.phase==='exited').text,finding);assert.equal(controller.activeTurn,null);assert.equal(controller.engine.liveTurns.has(threadId),false);
});
