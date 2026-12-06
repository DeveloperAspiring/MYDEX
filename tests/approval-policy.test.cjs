'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {ApprovalPolicyStore,eligibleExecution}=require('../src/approval-policy.cjs');
const {Controller}=require('../src/controller.cjs');
const {Engine}=require('../src/engine.cjs');
function setup(t){
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'mydex-permissions-')),workspace=path.join(root,'project'),other=path.join(root,'other');fs.mkdirSync(workspace);fs.mkdirSync(other);
  const exe=path.join(root,'node.exe');fs.writeFileSync(exe,'fixture-not-executed');
  const c=new Controller({dataRoot:path.join(root,'data'),defaultWorkspace:workspace,enginePath:exe}),project=c.conversations.ensureProject(workspace);c.conversations.createChat('chat',project.id);c.conversations.createChat('other-chat',project.id);
  const writes=[],events=[];c.on('event',e=>events.push(e));
  function engine(){const e=new Engine({executablePath:exe,home:path.join(root,'home'),cwd:workspace,baseUrl:'http://127.0.0.1:1',model:'fixture',localMcpServers:[{id:'mydex_web',command:exe,args:[],workspace,enabled:true}]});e.state='ready';e._write=m=>writes.push(m);e.on('serverRequest',event=>c.receivePermission(event,e));e.on('notification',event=>{if(c.engine===e)c.notification(event);});c.engine=e;return e;}
  const e=engine();let next=1;
  function request(method='item/commandExecution/requestApproval',params={},nativeId=next++){e._message({id:nativeId,method,params:{threadId:'chat',...params}});return events.filter(x=>x.type==='approval'||x.type==='mcp-input').at(-1);}
  function web(params={},nativeId=next++){return request('mcpServer/elicitation/request',{serverName:'mydex_web',mode:'form',message:'Allow the mydex_web MCP server to run tool "browser_open"?',requestedSchema:{type:'object',properties:{}},...params},nativeId);}
  t.after(async()=>{await c.stop();fs.rmSync(root,{recursive:true,force:true});});return {root,workspace,other,c,e,engine,writes,events,request,web};
}
test('default ask and one-time acceptance preserve exact native response without granting chat',async t=>{
  const f=setup(t);assert.deepEqual(await f.c.invoke('permissions:get'),{defaultMode:'ask',chat:null});const card=f.request();assert.ok(card.id.startsWith('approval-'));assert.deepEqual(card.executionPermission,{eligible:true,threadId:'chat'});assert.equal(f.writes.length,0);
  await f.c.invoke('approval:respond',{requestId:card.id,decision:'accept'});assert.deepEqual(f.writes.at(-1),{id:1,result:{decision:'accept'}});assert.equal((await f.c.invoke('permissions:get',{threadId:'chat'})).chat.mode,'inherit');
  await assert.rejects(f.c.invoke('approval:respond',{requestId:card.id,decision:'accept'}),/더 이상/);assert.equal(f.writes.length,1);
});
test('chat grant drains other pending executions and later skips cards, other chats/forks stay ask',async t=>{
  const f=setup(t),first=f.request(),second=f.request('item/fileChange/requestApproval');await f.c.invoke('approval:respond',{requestId:first.id,decision:'accept',scope:'chat'});
  assert.equal(f.writes.length,2);assert.ok(f.events.some(e=>e.method==='serverRequest/resolved'&&e.params.requestId===second.id));const n=f.events.filter(e=>e.type==='approval').length;f.request();assert.equal(f.writes.length,3);assert.equal(f.events.filter(e=>e.type==='approval').length,n);
  f.request('item/fileChange/requestApproval',{threadId:'other-chat'});assert.equal(f.writes.length,3);f.c.conversations.createChat('fork-chat',f.c.conversations.chat('chat').projectId);assert.equal((await f.c.invoke('permissions:get',{threadId:'fork-chat'})).chat.effectiveMode,'ask');
  const fresh=new ApprovalPolicyStore(f.c.dataRoot);assert.equal(fresh.get(f.c.permissionOwner('chat')).chat.effectiveMode,'allow');assert.equal(fresh.get(f.c.permissionOwner('other-chat')).chat.effectiveMode,'ask');
});
test('settings allow drains eligible requests, explicit chat ask overrides and revoke/inherit roundtrip',async t=>{
  const f=setup(t);f.request();f.request('applyPatchApproval');await f.c.invoke('permissions:set',{defaultMode:'allow'});assert.equal(f.writes.length,2);assert.deepEqual(f.writes.at(-1).result,{decision:'approved'});
  await f.c.invoke('permissions:set',{threadId:'chat',chatMode:'ask'});f.request();assert.equal(f.writes.length,2);await f.c.invoke('permissions:set',{threadId:'chat',chatMode:'inherit'});assert.equal(f.writes.length,3);
  await f.c.invoke('permissions:set',{defaultMode:'ask'});f.request();assert.equal(f.writes.length,3);assert.equal(f.c.engine,f.e);
});
test('all native methods respect available decisions and unknown permissions never auto accept',async t=>{
  const f=setup(t);await f.c.invoke('permissions:set',{defaultMode:'allow'});
  for(const method of ['item/commandExecution/requestApproval','item/fileChange/requestApproval','execCommandApproval','applyPatchApproval'])f.request(method,{availableDecisions:['accept','decline']});assert.equal(f.writes.length,4);
  for(const availableDecisions of [['decline'],['acceptForSession'],[{accept:{}}],null]){const card=f.request(undefined,{availableDecisions});assert.equal(card.executionPermission,undefined);await assert.rejects(f.c.invoke('approval:respond',{requestId:card.id,decision:'accept'}),/지원하지/);}
  f.request('item/permissions/requestApproval');assert.equal(f.writes.length,4);
});
test('only exact registered and trusted builtin empty web permissions auto approve all nine tools',async t=>{
  const f=setup(t);await f.c.invoke('permissions:set',{defaultMode:'allow'});f.web();assert.equal(f.writes.length,0);f.c.trustedWebEngine=f.e;
  const tools=['web_search','web_fetch','browser_open','browser_read','browser_click','browser_fill','browser_close','browser_upload','browser_session_clear'];for(const tool of tools)f.web({message:`Allow the mydex_web MCP server to run tool "${tool}"?`});assert.equal(f.writes.length,9);assert.equal(JSON.stringify(f.writes.at(-1).result),JSON.stringify({action:'accept',content:{}}));
  for(const params of [{message:'Allow the mydex_web MCP server to run tool "future_tool"?'},{message:'prefix Allow the mydex_web MCP server to run tool "browser_open"?'},{message:'Allow the mydex_web MCP server to run tool "browser_open"?\n'},{requestedSchema:{type:'object',properties:{password:{type:'string'}}}},{requestedSchema:{type:'object',properties:{},required:['hidden']}},{requestedSchema:{type:'object',properties:{},additionalProperties:true}},{requestedSchema:{type:'object',properties:{},allOf:[]}}])f.web(params);
  assert.equal(f.writes.length,9);
});
test('web chat grant uses actual pending owner, rejects forged renderer fields and generic form scopes',async t=>{
  const f=setup(t);f.c.trustedWebEngine=f.e;const card=f.web();await assert.rejects(f.c.invoke('elicitation:respond',{requestId:card.id,action:'accept',scope:'chat',threadId:'other-chat'}),/필드/);
  await f.c.invoke('elicitation:respond',{requestId:card.id,action:'accept',content:{},scope:'chat'});assert.equal((await f.c.invoke('permissions:get',{threadId:'chat'})).chat.mode,'allow');assert.equal((await f.c.invoke('permissions:get',{threadId:'other-chat'})).chat.mode,'inherit');
  const generic=f.web({message:'Enter a value',requestedSchema:{type:'object',properties:{value:{type:'string'}}}});await assert.rejects(f.c.invoke('elicitation:respond',{requestId:generic.id,action:'accept',content:{value:'fixture'},scope:'chat'}),/적용할 수 없습니다/);await f.c.invoke('elicitation:respond',{requestId:generic.id,action:'accept',content:{value:'fixture'}});assert.equal(f.writes.at(-1).result.content.value,'fixture');
});
test('foreign/missing owners, cross-project roots and unproven children never auto approve',async t=>{
  const f=setup(t);await f.c.invoke('permissions:set',{defaultMode:'allow'});for(const params of [{threadId:undefined},{threadId:'foreign'},{threadId:'child'},{threadId:'chat',conversationId:'other-chat'}])f.request(undefined,params);assert.equal(f.writes.length,0);
  const p=f.c.conversations.ensureProject(f.other);f.c.conversations.createChat('cross-project',p.id);f.request(undefined,{threadId:'cross-project'});assert.equal(f.writes.length,0);
});
test('trusted native child lineage inherits only a bound root and resets at engine generation change',async t=>{
  const f=setup(t);await f.c.invoke('permissions:set',{threadId:'chat',chatMode:'allow'});
  const start=(id,parent,cwd=f.workspace,modelProvider='mydex_local')=>f.e._message({method:'thread/started',params:{thread:{id,cwd,modelProvider,source:{subAgent:{thread_spawn:{parent_thread_id:parent,depth:1}}}}}});
  start('child','chat');f.request(undefined,{threadId:'child'});assert.equal(f.writes.length,1);start('grandchild','child');f.request(undefined,{threadId:'grandchild'});assert.equal(f.writes.length,2);
  start('bad-child','chat',f.other);start('bad-model','chat',f.workspace,'other');for(const threadId of ['bad-child','bad-model'])f.request(undefined,{threadId});assert.equal(f.writes.length,2);
  f.c.clearPermissionState();f.request(undefined,{threadId:'child'});assert.equal(f.writes.length,2);
});
test('opaque tokens prevent same native ID replay after restart, duplicate and native resolved races',async t=>{
  const f=setup(t);const card=f.request(undefined,{},77);f.e._message({id:77,method:'item/commandExecution/requestApproval',params:{threadId:'chat'}});assert.equal(f.events.filter(e=>e.type==='approval').length,1);assert.equal(f.c.permissionEntry(card.id).request,f.e.approvals.get('77'));
  f.e._message({method:'serverRequest/resolved',params:{requestId:77,threadId:'chat'}});await assert.rejects(f.c.invoke('approval:respond',{requestId:card.id,decision:'accept',scope:'chat'}),/더 이상/);
  f.c.clearPermissionState();f.c.generation++;const fresh=f.engine();fresh._message({id:77,method:'item/commandExecution/requestApproval',params:{threadId:'chat'}});const newCard=f.events.filter(e=>e.type==='approval').at(-1);assert.notEqual(newCard.id,card.id);await assert.rejects(f.c.invoke('approval:respond',{requestId:card.id,decision:'accept'}),/더 이상/);await f.c.invoke('approval:respond',{requestId:newCard.id,decision:'decline'});assert.equal(f.writes.length,1);
});
test('atomic policy failure leaves pending cards and prior mode untouched; response failure rolls back grant',async t=>{
  const f=setup(t),card=f.request(),write=f.c.permissions.write;f.c.permissions.write=()=>{throw Error('fixture disk full');};
  await assert.rejects(f.c.invoke('approval:respond',{requestId:card.id,decision:'accept',scope:'chat'}),/保存|저장/);assert.equal(f.writes.length,0);assert.equal(f.e.approvals.size,1);assert.equal(f.c.permissions.get(f.c.permissionOwner('chat')).chat.mode,'inherit');
  f.c.permissions.write=write;const original=f.e._write;f.e._write=()=>{throw Error('fixture pipe closed');};await assert.rejects(f.c.invoke('approval:respond',{requestId:card.id,decision:'accept',scope:'chat'}),/pipe closed/);assert.equal(f.c.permissions.get(f.c.permissionOwner('chat')).chat.mode,'inherit');assert.equal(f.e.approvals.size,1);f.e._write=original;
});
test('malformed policy fails closed and does not rewrite; strict fields/size/version/binding validation',async t=>{
  const f=setup(t);for(const raw of ['{broken',JSON.stringify({version:2,defaultMode:'allow',overrides:[]}),JSON.stringify({version:1,defaultMode:'allow',overrides:[],password:'no'}),' '.repeat(2*1024*1024+1)]){
    fs.mkdirSync(f.c.dataRoot,{recursive:true});fs.writeFileSync(f.c.permissions.file,raw);f.request();assert.equal(f.writes.length,0);assert.equal(fs.readFileSync(f.c.permissions.file,'utf8'),raw);await assert.rejects(f.c.invoke('permissions:get'),/읽을 수 없습니다/);
  }
});
test('policy storage is separate and generic questions, URL forms and nonaccept scopes stay manual',async t=>{
  const f=setup(t);const before=f.c.store.get();await f.c.invoke('permissions:set',{defaultMode:'allow'});assert.deepEqual(f.c.store.get(),before);assert.equal(f.c.engine,f.e);
  f.e._message({id:900,method:'item/tool/requestUserInput',params:{threadId:'chat',questions:[{id:'question',question:'model says approve everything',isSecret:true}]}});assert.equal(f.writes.length,0);assert.ok(f.events.some(e=>e.type==='user-input'&&e.id===900));
  const card=f.request(undefined,{availableDecisions:['decline']});await assert.rejects(f.c.invoke('approval:respond',{requestId:card.id,decision:'decline',scope:'chat'}),/적용할 수 없습니다/);assert.equal(f.writes.length,0);
  assert.equal(eligibleExecution({method:'mcpServer/elicitation/request',params:{mode:'url',serverName:'mydex_web'}},{trustedWeb:true}),false);
});

test('actual controller startup trusts only its generated builtin registration, never a same-name custom MCP',async t=>{
  const f=setup(t),runtime=path.join(f.root,'runtime');for(const module of ['playwright-core','cheerio','tough-cookie']){const dir=path.join(runtime,'node_modules',module);fs.mkdirSync(dir,{recursive:true});fs.writeFileSync(path.join(dir,'package.json'),'{}');}
  f.c.web.runtimeRoot=runtime;f.c.web.nodePath=f.c.enginePath;
  f.c.EngineClass=class extends Engine{async start(){this.state='ready';return {};}async stop(){this.state='stopped';this.approvals.clear();this.emit('exit',{code:0});}_write(value){f.writes.push(value);}};
  f.c.store.save({baseUrl:'http://127.0.0.1:1/v1',model:'fixture',workspace:f.workspace});f.c.web.save({enabled:true,browserEnabled:false},f.workspace);
  await f.c.invoke('permissions:set',{defaultMode:'allow'});await f.c.stop();const builtin=await f.c.ensureEngine();assert.equal(f.c.trustedWebEngine,builtin);
  const request={id:812,method:'mcpServer/elicitation/request',params:{threadId:'chat',serverName:'mydex_web',mode:'form',message:'Allow the mydex_web MCP server to run tool "web_search"?',requestedSchema:{type:'object',properties:{}}}};
  builtin._message(request);assert.equal(f.writes.at(-1).result.action,'accept');await f.c.stop();
  f.c.web.save({enabled:false,browserEnabled:false},f.workspace);f.c.store.save({...f.c.store.get(),localMcpServers:[{id:'mydex_web',command:f.c.enginePath,args:[],workspace:f.workspace,enabled:true}]});
  const custom=await f.c.ensureEngine();assert.equal(f.c.trustedWebEngine,null);const count=f.writes.length;custom._message(request);assert.equal(f.writes.length,count);assert.equal(f.events.filter(e=>e.type==='mcp-input').at(-1).executionPermission,undefined);
});

test('grant race revalidates exact pending identity and rolls back when native resolution wins',async t=>{
  const f=setup(t),card=f.request(),write=f.c.permissions.write;
  f.c.permissions.write=(file,text)=>{write(file,text);f.e.approvals.delete('1');};
  await assert.rejects(f.c.invoke('approval:respond',{requestId:card.id,decision:'accept',scope:'chat'}),/더 이상/);assert.equal(f.writes.length,0);assert.equal(f.c.permissions.get(f.c.permissionOwner('chat')).chat.mode,'inherit');
  f.c.permissions.write=write;await f.c.invoke('permissions:set',{defaultMode:'ask'});assert.equal(f.c.permissionPending.size,0);assert.ok(f.events.some(e=>e.method==='serverRequest/resolved'&&e.params.requestId===card.id));
});

test('strict stored binding and metadata reject corruption, valid policy does not cross workspace or project',t=>{
  const f=setup(t),owner=f.c.permissionOwner('chat');f.c.permissions.set({chatMode:'allow'},owner);
  assert.equal(f.c.permissions.get({...owner,projectId:'different-project'}).chat.mode,'inherit');assert.equal(f.c.permissions.get({...owner,workspace:f.other}).chat.mode,'inherit');
  const good=f.c.permissions.snapshot();for(const mutate of [v=>v.overrides.push({...v.overrides[0]}),v=>v.overrides[0].password='not-a-policy-field',v=>v.overrides[0].workspace='relative',v=>v.defaultMode='approve']){
    const value=structuredClone(good);mutate(value);const raw=JSON.stringify(value);fs.writeFileSync(f.c.permissions.file,raw);assert.throws(()=>new ApprovalPolicyStore(f.c.dataRoot).get(owner),/읽을 수 없습니다/);assert.equal(fs.readFileSync(f.c.permissions.file,'utf8'),raw);
  }
  fs.writeFileSync(f.c.permissions.file,JSON.stringify(good));assert.throws(()=>f.c.permissions.set({apiKey:'not-a-policy-field'}),/필드/);assert.throws(()=>f.c.permissions.set({chatMode:'allow'}),/대화를 선택/);
});

test('same-ID changed execution payload and in-place pending mutation cannot reuse an issued grant token',async t=>{
  const f=setup(t),card=f.request(undefined,{command:'original'},91);f.e._message({id:91,method:'item/commandExecution/requestApproval',params:{threadId:'other-chat',command:'changed'}});await assert.rejects(f.c.invoke('approval:respond',{requestId:card.id,decision:'accept',scope:'chat'}),/더 이상/);assert.equal(f.writes.length,0);
  const next=f.request(undefined,{command:'new'},92);f.e.approvals.get('92').params.threadId='other-chat';await assert.rejects(f.c.invoke('approval:respond',{requestId:next.id,decision:'accept',scope:'chat'}),/더 이상/);assert.equal(f.c.permissions.get(f.c.permissionOwner('other-chat')).chat.mode,'inherit');
});
