'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {Controller}=require('../src/controller.cjs');
const {ConversationStore}=require('../src/conversations.cjs');

function fixture(t){
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'mydex-web-history-'));
  const workspace=path.join(root,'project'),dataRoot=path.join(root,'data');fs.mkdirSync(workspace);
  const c=new Controller({dataRoot,defaultWorkspace:workspace,enginePath:path.join(root,'unused-engine')});
  const p=c.conversations.ensureProject(workspace);c.conversations.createChat('chat',p.id);
  c.conversations.beginTurn('chat','웹 확인');c.conversations.markStarted('chat','turn');
  t.after(async()=>{await c.stop();fs.rmSync(root,{recursive:true,force:true});});
  const send=(method,item,turnId='turn',threadId='chat')=>c.notification({method,params:{threadId,turnId,item:{id:'web-call',type:'mcpToolCall',server:'mydex_web',tool:'browser_read',...item}}});
  const tools=()=>c.conversations.chat('chat').messages.filter(m=>m.role==='tool');
  const finish=(status='completed',id='turn')=>c.notification({method:'turn/completed',params:{threadId:'chat',turn:{id,status}}});
  return {root,workspace,dataRoot,c,send,tools,finish};
}
test('screenshot images keep metadata but never persist raw image data in the UI conversation catalog',t=>{
 const f=fixture(t),secret='PRIVATE_SCREENSHOT_PIXEL_PAYLOAD_'.repeat(3000),result={content:[{type:'text',text:JSON.stringify({screenshot:{mimeType:'image/png',width:480,height:620,bytes:1024},observation:{id:'obs-'+('a'.repeat(32))}})},{type:'image',mimeType:'image/png',data:secret}]};
 f.send('item/completed',{tool:'browser_screenshot',status:'completed',result});const disk=fs.readFileSync(f.c.conversations.file,'utf8');assert(!disk.includes('PRIVATE_SCREENSHOT_PIXEL_PAYLOAD'));assert(disk.includes('imageDataOmitted'));assert(disk.includes('480'));assert.equal(f.tools()[0].toolMeta.tool,'browser_screenshot');assert.equal(f.tools()[0].toolMeta.status,'completed');
 const again=new ConversationStore(f.dataRoot);assert(!again.chat('chat').messages.at(-1).text.includes('PRIVATE_SCREENSHOT_PIXEL_PAYLOAD'));assert.equal(result.content[1].data,secret,'Persistence redaction must not mutate live MCP image delivery');
});

test('started MCP is durable before completion; cold restart interrupts without invoking an engine',t=>{
  const f=fixture(t);f.send('item/started',{status:'inProgress',arguments:{password:'private-input'}});
  const pending=f.tools()[0];assert.equal(pending.status,'pending');assert.equal(pending.toolMeta.status,'inProgress');
  assert.equal(JSON.parse(fs.readFileSync(f.c.conversations.file)).chats[0].messages.at(-1).status,'pending');
  const fresh=new ConversationStore(f.dataRoot);const recovered=fresh.chat('chat').messages.at(-1);
  assert.equal(recovered.status,'interrupted');assert.equal(recovered.toolMeta.status,'interrupted');assert.equal(f.c.engine,undefined);
  assert.ok(!fs.readFileSync(fresh.file,'utf8').includes('private-input'));
});

test('completion updates one card, duplicates stay one, delayed start cannot erase terminal evidence',t=>{
  const f=fixture(t);f.send('item/started',{status:'inProgress'});const id=f.tools()[0].id;
  const done={status:'completed',durationMs:15,result:{content:[{type:'text',text:'public page'}]}};
  f.send('item/completed',done);f.send('item/completed',done);f.send('item/started',{status:'inProgress'});
  assert.equal(f.tools().length,1);assert.equal(f.tools()[0].id,id);assert.equal(f.tools()[0].status,'completed');assert.equal(f.tools()[0].toolMeta.durationMs,15);assert.match(f.tools()[0].text,/public page/);
  f.finish();f.send('item/started',{id:'late-new-call'});assert.equal(f.tools().length,1);
  assert.deepEqual(new ConversationStore(f.dataRoot).chat('chat').messages.at(-1).toolMeta,f.tools()[0].toolMeta);
});

test('turn success does not invent tool completion; actual late completion can replace interrupted state',t=>{
  const f=fixture(t);f.send('item/started',{});f.finish();
  assert.equal(f.tools()[0].toolMeta.status,'interrupted');assert.equal(f.tools()[0].status,'interrupted');
  f.send('item/completed',{result:{content:[{type:'text',text:'late observed result'}]}});
  assert.equal(f.tools()[0].toolMeta.status,'completed');assert.equal(f.tools().length,1);
});

test('all native and nested MCP error contracts persist failed and remain failed after duplicate success',t=>{
  const f=fixture(t),errors=[{status:'failed'},{status:'error'},{error:{message:'native failed'}},{result:{isError:true}},{result:{error:'bad'}},{result:{structuredContent:{error:'bad'}}},{result:{content:[{type:'text',text:'{"error":"tool failed"}'}]}},{contentItems:[{type:'inputText',text:'{"isError":true}'}]}];
  errors.forEach((failure,index)=>{
    const id='bad-'+index;f.send('item/completed',{id,status:'completed',...failure});
    const m=f.tools().find(m=>m.itemId===id);assert.equal(m.status,'error');assert.equal(m.toolMeta.status,'failed');assert.equal(m.toolMeta.isError,true);
    f.send('item/completed',{id,status:'completed',result:{content:[{type:'text',text:'late success'}]}});assert.equal(f.tools().find(m=>m.itemId===id).toolMeta.status,'failed');
  });
  f.send('item/completed',{id:'normal',result:{error:null,isError:false,content:[{type:'text',text:'ordinary prose error is only a word'}]}});assert.equal(f.tools().at(-1).toolMeta.status,'completed');
});

test('cancellation is interrupted and repeated call IDs in separate turns are independent',t=>{
  const f=fixture(t);for(const [index,status] of ['cancelled','canceled','declined','interrupted'].entries())f.send('item/completed',{id:'cancel-'+index,status});
  assert.ok(f.tools().every(m=>m.status==='interrupted'&&m.toolMeta.status==='interrupted'));
  f.send('item/completed',{result:{content:[{type:'text',text:'first turn'}]}});
  f.send('item/completed',{result:{content:[{type:'text',text:'second turn'}]}},'turn-2');
  assert.equal(f.tools().filter(m=>m.itemId==='web-call').length,2);
});

test('metadata has only allowlisted fields; sensitive JSON keys and configured API key are masked in bounded text',t=>{
  const f=fixture(t),env='MYDEX_HISTORY_FIXTURE_KEY';process.env[env]='fixture-api-value';t.after(()=>delete process.env[env]);
  f.c.store.save({workspace:f.workspace,baseUrl:'http://127.0.0.1:1/v1',model:'local',apiKeyEnv:env});
  f.send('item/completed',{arguments:{password:'argument-secret',url:'https://private.invalid'},result:{content:[{type:'text',text:JSON.stringify({title:'Public page',url:'https://example.test/page',password:'password-secret',cookie:'cookie-secret',nested:{apiKey:'api-secret'},text:'fixture-api-value'})}]},durationMs:Infinity,extra:'ignored'});
  const m=f.tools()[0];assert.deepEqual(Object.keys(m.toolMeta).sort(),['id','server','status','tool','type']);
  assert.match(m.text,/Public page/);assert.match(m.text,/example.test\/page/);
  const disk=fs.readFileSync(f.c.conversations.file,'utf8');for(const secret of ['argument-secret','private.invalid','password-secret','cookie-secret','api-secret','fixture-api-value'])assert.ok(!disk.includes(secret),secret);
  f.send('item/completed',{id:'huge',result:{content:[{type:'text',text:'x'.repeat(100000)}]}});assert.ok(Buffer.byteLength(f.tools().at(-1).text)<66000);
  f.send('item/completed',{id:'content-only',contentItems:[{type:'inputText',text:'old content result'}]});assert.match(f.tools().at(-1).text,/old content result/);
});

test('invalid persisted metadata fails closed without rewriting, while legacy tool records still restore and export',t=>{
  const f=fixture(t);f.c.conversations.tool('chat',{itemId:'legacy',turnId:'turn',text:'legacy output'});f.finish();
  assert.equal(new ConversationStore(f.dataRoot).chat('chat').messages.at(-1).toolMeta,undefined);
  assert.match(f.c.conversations.exportChat('chat','md').content,/legacy output/);
  f.c.conversations.tool('chat',{itemId:'legacy',turnId:'turn',text:'late start',toolMeta:{type:'mcpToolCall',id:'legacy',status:'inProgress'}});assert.equal(f.tools()[0].status,'completed');assert.equal(f.tools()[0].toolMeta,undefined);
  f.send('item/completed',{});const good=JSON.parse(fs.readFileSync(f.c.conversations.file,'utf8'));
  for(const corrupt of [{arguments:{url:'https://invalid.test'}},{server:'https://invalid.test'},{durationMs:-1},{status:'inProgress'},{isError:false}]){
    const data=structuredClone(good);Object.assign(data.chats[0].messages.at(-1).toolMeta,corrupt);const raw=JSON.stringify(data);fs.writeFileSync(f.c.conversations.file,raw);
    assert.throws(()=>new ConversationStore(f.dataRoot).load(),/대화 저장소를 읽을 수 없습니다/);assert.equal(fs.readFileSync(f.c.conversations.file,'utf8'),raw);
  }
  fs.writeFileSync(f.c.conversations.file,JSON.stringify(good));
});

test('failed completion commit preserves pending memory/disk and surfaces automatic save failure',t=>{
  const f=fixture(t);f.send('item/started',{});const before=fs.readFileSync(f.c.conversations.file,'utf8'),events=[];f.c.on('event',e=>events.push(e));
  const original=f.c.conversations.write;f.c.conversations.write=()=>{throw Error('fixture disk full');};
  f.send('item/completed',{result:{content:[{type:'text',text:'uncommitted success'}]}});
  assert.equal(fs.readFileSync(f.c.conversations.file,'utf8'),before);assert.equal(f.tools()[0].toolMeta.status,'inProgress');assert.ok(f.c.historyFailure);assert.ok(events.some(e=>e.type==='error'&&/자동 저장/.test(e.message)));
  f.c.conversations.write=original;
});

test('restart recovery write failure leaves the old pending snapshot untouched',t=>{
  const f=fixture(t);f.send('item/started',{});const before=fs.readFileSync(f.c.conversations.file,'utf8');
  const broken=new ConversationStore(f.dataRoot,{write:()=>{throw Error('fixture readonly');}});
  assert.throws(()=>broken.load(),/저장하지 못했습니다/);assert.equal(broken.data,null);assert.equal(fs.readFileSync(f.c.conversations.file,'utf8'),before);
});

test('unowned child thread and unsafe call identifiers do not enter the parent chat',t=>{
  const f=fixture(t);f.send('item/completed',{},'child-turn','child-thread');f.send('item/completed',{id:'../invalid'});assert.equal(f.tools().length,0);
});

test('bounded recursive result handling tolerates deep/wide JSON, invalid JSON and inert HTML',t=>{
  const f=fixture(t);let deep={title:'deep leaf'};for(let i=0;i<100;i++)deep={nested:deep};
  let encoded=JSON.stringify({password:'encoded-secret'});for(let i=0;i<12;i++)encoded=JSON.stringify({text:encoded});
  const wide=Array.from({length:64},()=>Object.fromEntries(Array.from({length:64},(_,i)=>['key'+i,'x'.repeat(2000)])));
  for(const [index,result] of [deep,wide,{content:[{type:'text',text:encoded}]},{content:[{type:'text',text:'{"broken":'}]},{content:[{type:'text',text:'<script>globalThis.pwned=true</script>'}]}].entries()){
    f.send('item/completed',{id:'bounded-'+index,result});const m=f.tools().at(-1);assert.ok(Buffer.byteLength(m.text)<66000);assert.equal(m.status,'completed');
  }
  assert.equal(f.c.historyFailure,null);assert.equal(globalThis.pwned,undefined);assert.match(f.tools().at(-1).text,/<script>/);
});

test('terminal update retains previously validated tool labels when completion omits them',t=>{
  const f=fixture(t);f.send('item/started',{});f.send('item/completed',{server:undefined,tool:undefined,result:{content:[{type:'text',text:'done'}]}});
  const m=f.tools()[0];assert.equal(m.toolMeta.server,'mydex_web');assert.equal(m.toolMeta.tool,'browser_read');assert.equal(m.toolMeta.status,'completed');
});
