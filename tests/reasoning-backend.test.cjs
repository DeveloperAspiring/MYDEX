'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path'),http=require('node:http');
const {EventEmitter,once}=require('node:events'),{PassThrough,Writable}=require('node:stream');
const {Controller}=require('../src/controller.cjs'),{Engine}=require('../src/engine.cjs'),{LocalProxy}=require('../src/local-proxy.cjs'),{SettingsStore,validate,applyReasoningControls}=require('../src/settings.cjs');
function temporary(t){const tmp=fs.realpathSync(os.tmpdir()),root=fs.mkdtempSync(path.join(tmp,'mydex-reasoning-'));t.after(()=>{const actual=fs.realpathSync(root);assert.equal(path.dirname(actual),tmp);assert(path.basename(actual).startsWith('mydex-reasoning-'));assert.equal(actual,root);fs.rmSync(actual,{recursive:true,force:true});});return root;}
class FakeEngine extends EventEmitter{
  constructor(options){super();this.options=options;this.state='stopped';this.liveTurns=new Map();this.approvals=new Map();this.n=0;}
  async start(){this.state='ready';}
  async stop(){if(this.state==='stopped')return;this.state='stopped';this.liveTurns.clear();this.emit('exit',{code:0});}
  async startThread(){return {thread:{id:'reasoning-root',cwd:this.options.cwd},modelProvider:'mydex_local'};}
  async sendTurn(params){if(this.behavior)return this.behavior(params);const id='reasoning-turn-'+(++this.n);this.liveTurns.set(params.threadId,{threadId:params.threadId,turnId:id});this.emit('notification',{method:'turn/started',params:{threadId:params.threadId,turn:{id,status:'inProgress'}}});return {turn:{id,status:'inProgress'}};}
  async request(method,params,options){assert.equal(method,'thread/read');this.reads??=[];this.reads.push({params,options});return this.readBehavior?this.readBehavior(params):{thread:{id:params.threadId,status:{type:'active'},turns:[]}};}
  async interruptAll(active){return {interrupted:active?[active]:[],failed:[]};}
  respondApproval({requestId}){this.approvals.delete(String(requestId));return {ok:true};}
}
function fixture(t){const root=temporary(t),workspace=path.join(root,'workspace');fs.mkdirSync(workspace);const c=new Controller({dataRoot:path.join(root,'data'),defaultWorkspace:workspace,enginePath:process.execPath,EngineClass:FakeEngine});c.store.save({model:'fixture-local',baseUrl:'http://127.0.0.1:1/v1',workspace});t.after(async()=>c.stop());return c;}
async function begin(t){const c=fixture(t),{thread}=await c.invoke('chat:start');await c.invoke('chat:send',{threadId:thread.id,text:'Synthetic request'});return {c,thread,engine:c.engine,id:c.activeTurn.turnId};}
const notice=(c,threadId,method,extra={})=>c.engine.emit('notification',{method,params:{threadId,...extra}});

test('old settings default to omitted reasoning, explicit local protocol persists validated levels',t=>{
  const root=temporary(t),s=new SettingsStore(root,root),old={model:'local',baseUrl:'http://127.0.0.1:1/v1',workspace:root};fs.writeFileSync(s.file,JSON.stringify(old));const before=fs.readFileSync(s.file);
  assert.equal(s.get().reasoningEffort,'default');assert.equal(s.get().reasoningSupport,'unverified');assert(fs.readFileSync(s.file).equals(before));
  for(const level of ['default','none','low','medium','high']){s.save({...old,reasoningSupport:'strata',reasoningEffort:level});assert.equal(s.get().reasoningEffort,level);assert.equal(s.get().model,'local');}
  for(const value of ['xhigh',true,null,{},['high'],'high\n'])assert.throws(()=>validate({...old,reasoningEffort:value},root),/추론/);
  for(const value of ['auto','openai',true,null,[]])assert.throws(()=>validate({...old,reasoningSupport:value},root),/추론/);
});
test('reasoning controls only come from explicit Strata settings and never from native defaults',()=>{
  for(const support of ['unverified','strata'])for(const effort of ['default','none','low','medium','high']){const value=applyReasoningControls({reasoning:{effort:'xhigh',summary:'detailed'},reasoning_effort:'xhigh',service_tier:'priority',model:'local'}, {reasoningSupport:support,reasoningEffort:effort});assert(!Object.hasOwn(value,'reasoning_effort'));assert(!Object.hasOwn(value,'service_tier'));assert.equal(value.model,'local');if(support==='strata'&&effort!=='default')assert.deepEqual(value.reasoning,{effort});else assert(!Object.hasOwn(value,'reasoning'));}
});
test('real proxy forwards each selected local effort while compatibility/default mode omits it',async t=>{
  const seen=[],server=http.createServer((req,res)=>{const chunks=[];req.on('data',b=>chunks.push(b));req.on('end',()=>{seen.push(JSON.parse(Buffer.concat(chunks)));res.setHeader('content-type','application/json');res.end('{"output":[]}');});});await new Promise(r=>server.listen(0,'127.0.0.1',r));t.after(()=>new Promise(r=>server.close(r)));
  for(const [support,effort]of [['unverified','high'],['strata','default'],...['none','low','medium','high'].map(e=>['strata',e])]){const proxy=new LocalProxy({baseUrl:'http://127.0.0.1:'+server.address().port+'/v1',model:'fixture',timeoutMs:1000,reasoningSupport:support,reasoningEffort:effort});await proxy.start();try{const response=await fetch(proxy.baseUrl+'/responses',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({model:'fixture',input:'synthetic',tools:[],reasoning:{effort:'xhigh'},reasoning_effort:'xhigh',service_tier:'priority'})});assert.equal(response.status,200);await response.arrayBuffer();const body=seen.at(-1);assert.equal(body.store,false);assert(!Object.hasOwn(body,'service_tier'));assert(!Object.hasOwn(body,'reasoning_effort'));if(support==='strata'&&effort!=='default')assert.deepEqual(body.reasoning,{effort});else assert(!Object.hasOwn(body,'reasoning'));}finally{await proxy.stop();}}
});
for(const status of ['completed','failed','interrupted'])test('terminal '+status+' start reply alone releases controller state without a completion notification',async t=>{
  const c=fixture(t),{thread}=await c.invoke('chat:start'),events=[];c.on('event',e=>events.push(e));c.engine.behavior=async()=>({turn:{id:'terminal-'+status,status}});
  await c.invoke('chat:send',{threadId:thread.id,text:'Synthetic terminal reply'});assert.equal(c.activeTurn,null);assert.equal(c.turnPending,false);assert.equal(c.progressSnapshot(thread.id).active,false);assert.equal(c.progressSnapshot(thread.id).phase,status);assert.equal(c.conversations.chat(thread.id).status,status==='completed'?'idle':status==='failed'?'error':'interrupted');assert(events.some(e=>e.type==='turn-progress'&&e.phase===status&&!e.active));
});
test('nested reasoning in terminal replies and turn notifications is not forwarded to the renderer',async t=>{
  const c=fixture(t),{thread}=await c.invoke('chat:start'),events=[];c.on('event',e=>events.push(e));c.engine.behavior=async()=>({turn:{id:'nested-terminal',status:'completed',items:[{type:'reasoning',content:'PRIVATE_NESTED_REASONING'}]}});
  const result=await c.invoke('chat:send',{threadId:thread.id,text:'Nested reply metadata'});assert(!JSON.stringify(result).includes('PRIVATE_NESTED_REASONING'));
  c.engine.behavior=null;await c.invoke('chat:send',{threadId:thread.id,text:'Nested event metadata'});const id=c.activeTurn.turnId;notice(c,thread.id,'turn/completed',{turn:{id,status:'completed',items:[{type:'reasoning',content:'PRIVATE_NESTED_REASONING'}]}});
  assert(!JSON.stringify(events).includes('PRIVATE_NESTED_REASONING'));assert(!fs.readFileSync(c.conversations.file,'utf8').includes('PRIVATE_NESTED_REASONING'));assert(events.some(e=>e.type==='notification'&&e.method==='turn/completed'&&e.params.turn.id===id));
});
test('native waiting/thinking/responding/tool phases contain no reasoning content or transcript entry',async t=>{
  const {c,thread,id}=await begin(t),events=[];c.on('event',e=>events.push(e));assert.equal(c.progressSnapshot(thread.id).phase,'waiting');
  notice(c,thread.id,'item/started',{turnId:id,item:{id:'reason',type:'reasoning',content:['PRIVATE_THINKING']}});assert.equal(c.progressSnapshot(thread.id).phase,'waiting');
  notice(c,thread.id,'item/reasoning/textDelta',{turnId:id,itemId:'reason',delta:''});assert.equal(c.progressSnapshot(thread.id).phase,'waiting');
  notice(c,thread.id,'item/reasoning/textDelta',{turnId:id,itemId:'reason',delta:'PRIVATE_THINKING'});assert.equal(c.progressSnapshot(thread.id).phase,'thinking');
  notice(c,thread.id,'item/completed',{turnId:id,item:{id:'reason',type:'reasoning',content:['PRIVATE_THINKING']}});
  notice(c,thread.id,'item/agentMessage/delta',{turnId:id,itemId:'answer',delta:'Public answer'});assert.equal(c.progressSnapshot(thread.id).phase,'responding');
  notice(c,thread.id,'item/started',{turnId:id,item:{id:'tool',type:'commandExecution'}});assert.equal(c.progressSnapshot(thread.id).phase,'tool');
  notice(c,thread.id,'item/completed',{turnId:id,item:{id:'tool',type:'commandExecution',status:'completed',command:'synthetic',aggregatedOutput:''}});assert.equal(c.progressSnapshot(thread.id).phase,'waiting');c.flushHistory();
  assert(!JSON.stringify(events).includes('PRIVATE_THINKING'));assert(!fs.readFileSync(c.conversations.file,'utf8').includes('PRIVATE_THINKING'));assert.equal(events.filter(e=>e.type==='notification'&&e.method.startsWith('item/reasoning/')).length,0);
});
test('a resolved execution permission stops claiming approval wait while its tool runs',async t=>{
  const {c,thread,engine,id}=await begin(t),request={id:'approval-native',method:'item/commandExecution/requestApproval',params:{threadId:thread.id,turnId:id,command:'synthetic'}};engine.approvals.set('approval-native',request);const events=[];c.on('event',e=>events.push(e));engine.emit('serverRequest',request);assert.equal(c.progressSnapshot(thread.id).phase,'approval');const card=events.find(e=>e.type==='approval');assert(card);
  await c.invoke('approval:respond',{requestId:card.id,decision:'decline'});assert.equal(c.progressSnapshot(thread.id).phase,'tool');assert.equal(c.progressSnapshot(thread.id).active,true);
});
test('old same-thread completion, delta and start cannot end or revive a newer turn',async t=>{
  const {c,thread,id}=await begin(t);notice(c,thread.id,'turn/completed',{turn:{id,status:'completed'}});await c.invoke('chat:send',{threadId:thread.id,text:'New active request'});const active={...c.activeTurn};
  for(const [method,extra]of [['turn/completed',{turn:{id,status:'failed'}}],['turn/started',{turn:{id,status:'inProgress'}}],['item/agentMessage/delta',{turnId:id,itemId:'old',delta:'STALE_OLD_TEXT'}]])notice(c,thread.id,method,extra);
  assert.deepEqual(c.activeTurn,active);assert.equal(c.conversations.chat(thread.id).status,'running');assert.equal(c.progressSnapshot(thread.id).turnId,active.turnId);assert(!fs.readFileSync(c.conversations.file,'utf8').includes('STALE_OLD_TEXT'));
});
test('an unrelated saved thread completion cannot release another pending turn-start RPC',async t=>{
  const c=fixture(t),{thread}=await c.invoke('chat:start'),project=c.conversations.chat(thread.id).projectId;c.conversations.createChat('saved-background',project);let release;c.engine.behavior=()=>new Promise(r=>{release=r;});
  const first=c.invoke('chat:send',{threadId:thread.id,text:'Pending start ownership'});while(!release)await new Promise(r=>setImmediate(r));
  notice(c,'saved-background','turn/completed',{turn:{id:'unseen-background-turn',status:'completed'}});assert.equal(c.turnPending,true);await assert.rejects(c.invoke('chat:send',{threadId:thread.id,text:'Duplicate'}),/진행 중/);
  release({turn:{id:'pending-owned',status:'inProgress'}});await first;assert.equal(c.activeTurn.turnId,'pending-owned');assert.equal(c.turnPending,false);
});
test('retryable and unscoped errors keep real work active while an exact final error terminates it',async t=>{
  const {c,thread,id}=await begin(t);notice(c,thread.id,'error',{turnId:id,willRetry:true,error:{message:'temporary'}});assert.equal(c.activeTurn.turnId,id);
  notice(c,thread.id,'error',{willRetry:false,error:{message:'unscoped'}});assert.equal(c.activeTurn.turnId,id);
  notice(c,thread.id,'error',{turnId:id,willRetry:false,error:{message:'final'}});assert.equal(c.activeTurn,null);assert.equal(c.progressSnapshot(thread.id).phase,'failed');assert.equal(c.engine.liveTurns.size,0);
});
test('status is read-only for an idle saved thread and rejects unknown scopes before engine startup',async t=>{
  const c=fixture(t);const project=c.conversations.ensureProject(c.store.get().workspace);c.conversations.createChat('saved-idle',project.id);const response=await c.invoke('chat:status',{threadId:'saved-idle'});assert.equal(response.active,false);assert.equal(c.engine,undefined);assert.equal(c.proxy,undefined);
  await assert.rejects(c.invoke('chat:status',{threadId:'foreign'}));await assert.rejects(c.invoke('chat:status',{threadId:'saved-idle',extra:true}));assert.equal(c.engine,undefined);
});
test('global native notifications without thread IDs do not dereference an absent root turn',async t=>{
  const c=fixture(t),events=[];c.on('event',e=>events.push(e));for(const method of ['remoteControl/status/changed','deprecationNotice','warning','account/rateLimits/updated'])assert.doesNotThrow(()=>c.notification({method,params:{status:'synthetic'}}));assert.equal(c.activeTurn,null);assert(events.some(e=>e.method==='warning'));
});
test('an idle snapshot with no live targets does not claim an unperformed native check',async t=>{
  const c=fixture(t),{thread}=await c.invoke('chat:start');const value=await c.invoke('chat:status',{threadId:thread.id});assert.equal(value.confirmation,'cached');assert.equal(value.source,'snapshot');assert.equal(c.engine.reads,undefined);
});
test('status preserves real active work and activity timestamps, then repairs a proven missing completion',async t=>{
  const {c,thread,engine,id}=await begin(t),before=c.progressSnapshot(thread.id);const active=await c.invoke('chat:status',{threadId:thread.id,turnId:id});assert.equal(active.active,true);assert.equal(active.lastActivityAt,before.lastActivityAt);assert.equal(active.startedAt,before.startedAt);assert.equal(active.confirmation,'native');assert.equal(engine.reads.length,1);assert.equal(engine.reads[0].params.includeTurns,false);assert(engine.reads[0].options.timeoutMs<=2500);
  engine.readBehavior=params=>({thread:{id:params.threadId,status:{type:'idle'},turns:params.includeTurns?[{id,status:'completed',items:[{type:'reasoning',content:'PRIVATE_NATIVE_HISTORY'}]}]:[]}});
  const done=await c.invoke('chat:status',{threadId:thread.id,turnId:id});assert.equal(done.active,false);assert.equal(done.phase,'completed');assert.equal(c.activeTurn,null);assert.equal(c.conversations.chat(thread.id).status,'idle');assert.equal(engine.liveTurns.size,0);assert(!JSON.stringify(done).includes('PRIVATE_NATIVE_HISTORY'));
});
test('timeout and inconclusive native reads do not manufacture completion',async t=>{
  const {c,thread,engine,id}=await begin(t);engine.readBehavior=()=>{throw Error('fixture timeout')};let result=await c.invoke('chat:status',{threadId:thread.id});assert.equal(result.active,true);assert.equal(result.confirmation,'unavailable');assert.equal(c.activeTurn.turnId,id);
  engine.readBehavior=params=>({thread:{id:params.threadId,status:{type:'idle'},turns:params.includeTurns?[{id:'other-turn',status:'completed'}]:[]}});result=await c.invoke('chat:status',{threadId:thread.id});assert.equal(result.active,true);assert.equal(result.confirmation,'unavailable');assert.equal(c.activeTurn.turnId,id);
});
test('status query coalesces and cannot complete a new turn after an older query returns late',async t=>{
  const {c,thread,engine,id}=await begin(t);let release;engine.readBehavior=params=>new Promise(r=>{release=()=>r({thread:{id:params.threadId,status:{type:'idle'},turns:[]}});});
  const first=c.invoke('chat:status',{threadId:thread.id}),second=c.invoke('chat:status',{threadId:thread.id});await new Promise(r=>setImmediate(r));assert.equal(engine.reads.length,1);
  notice(c,thread.id,'turn/completed',{turn:{id,status:'completed'}});await c.invoke('chat:send',{threadId:thread.id,text:'new while read pending'});const next=c.activeTurn.turnId;release();const [a,b]=await Promise.all([first,second]);assert.equal(c.activeTurn.turnId,next);assert.equal(a.turnId,next);assert.equal(b.turnId,next);assert.equal(a.active,true);
});
test('known child terminal reconciliation releases only that exact child and unknown lineage stays busy',async t=>{
  const {c,thread,engine,id}=await begin(t);notice(c,thread.id,'turn/completed',{turn:{id,status:'completed'}});engine.liveTurns.set('child',{threadId:'child',turnId:'child-turn'});c.permissionLineage.set('child',thread.id);
  engine.readBehavior=params=>({thread:{id:params.threadId,status:{type:'active'},turns:[]}});let result=await c.invoke('chat:status',{threadId:thread.id});assert.equal(result.active,false);assert.equal(result.activeChildren,1);
  engine.readBehavior=params=>({thread:{id:params.threadId,status:{type:'idle'},turns:params.includeTurns?[{id:'child-turn',status:'completed'}]:[]}});result=await c.invoke('chat:status',{threadId:thread.id});assert.equal(result.activeChildren,0);assert.equal(engine.liveTurns.size,0);
  engine.liveTurns.set('unknown',{threadId:'unknown',turnId:'unknown-turn'});const count=engine.reads.length;result=await c.invoke('chat:status',{threadId:thread.id});assert.equal(result.activeChildren,1);assert.equal(result.confirmation,'unavailable');assert.equal(engine.reads.length,count);
});
test('an acknowledged running native turn survives a lost start reply; unknown failed starts stop owned engine',async t=>{
  const c=fixture(t),{thread}=await c.invoke('chat:start');c.engine.behavior=async params=>{c.engine.liveTurns.set(thread.id,{threadId:thread.id,turnId:'known-active'});notice(c,thread.id,'turn/started',{turn:{id:'known-active',status:'inProgress'}});throw Error('start reply timeout');};const response=await c.invoke('chat:send',{threadId:thread.id,text:'known native start'});assert.equal(response.turn.status,'inProgress');assert.equal(c.activeTurn.turnId,'known-active');
  notice(c,thread.id,'turn/completed',{turn:{id:'known-active',status:'completed'}});const engine=c.engine;engine.behavior=async()=>{throw Error('unknown start failure');};await assert.rejects(c.invoke('chat:send',{threadId:thread.id,text:'unknown failure'}),/unknown start failure/);assert.equal(engine.state,'stopped');assert.equal(c.activeTurn,null);assert.equal(c.progressSnapshot(thread.id).active,false);
});
test('engine stale completion/start never clears a newer live turn or its approval',t=>{
  const root=temporary(t),engine=new Engine({executablePath:process.execPath,home:root,cwd:root,baseUrl:'http://127.0.0.1:1/v1',model:'fixture'});engine.state='ready';const emit=(method,id)=>engine._message({method,params:{threadId:'root',turn:{id,status:method==='turn/completed'?'completed':'inProgress'}}});emit('turn/started','old');emit('turn/completed','old');emit('turn/started','new');engine.approvals.set('a',{params:{threadId:'root',turnId:'new'}});emit('turn/started','old');emit('turn/completed','old');assert.equal(engine.liveTurns.get('root').turnId,'new');assert(engine.approvals.has('a'));
});
test('a fatal stdio failure closes only the owned engine and clears all live turn ownership',async t=>{
  const root=temporary(t),child=new EventEmitter();child.stdout=new PassThrough();child.stderr=new PassThrough();child.kill=()=>{setImmediate(()=>child.emit('close',1));return true;};child.stdin=new Writable({write(chunk,encoding,done){const m=JSON.parse(String(chunk));if(m.method==='initialize')setImmediate(()=>child.stdout.write(JSON.stringify({id:m.id,result:{}})+'\n'));done();}});child.stdin.on('finish',()=>setImmediate(()=>child.emit('close',1)));
  const engine=new Engine({executablePath:process.execPath,home:root,cwd:root,baseUrl:'http://127.0.0.1:1/v1',model:'fixture',spawnFactory:()=>child,timeoutMs:1000});await engine.start();t.after(()=>engine.stop());engine._message({method:'turn/started',params:{threadId:'root',turn:{id:'active'}}});engine._message({method:'turn/started',params:{threadId:'child',turn:{id:'child-active'}}});const exit=once(engine,'exit');child.stdin.emit('error',Error('Synthetic dead stdio'));await exit;assert.equal(engine.liveTurns.size,0);assert.equal(engine.state,'stopped');assert.equal(engine.child,null);
});
