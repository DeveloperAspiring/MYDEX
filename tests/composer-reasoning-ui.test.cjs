'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const ui=path.join(__dirname,'../ui'),html=fs.readFileSync(path.join(ui,'index.html'),'utf8');
class Element{
  constructor(tag='div',document){this.tagName=tag;this.ownerDocument=document;this.children=[];this.dataset={};this.listeners={};this.value='';this.hidden=false;this.disabled=false;this._text='';this.style={setProperty(){}};this.classList={add(){},remove(){}};}
  append(...nodes){for(const node of nodes){node.remove();node.parentNode=this;this.children.push(node);}}
  replaceChildren(...nodes){for(const node of this.children)node.parentNode=null;this.children=[];this._text='';this.append(...nodes);}
  remove(){if(this.parentNode){this.parentNode.children=this.parentNode.children.filter(node=>node!==this);this.parentNode=null;}}
  set textContent(value){this.replaceChildren();this._text=String(value);}get textContent(){return this._text+this.children.map(node=>node.textContent).join('');}
  set innerHTML(value){throw Error('Unsafe HTML write: '+value);}
  addEventListener(name,fn){(this.listeners[name]??=[]).push(fn);}fire(name,extra={}){if(name==='click'&&this.disabled)return;for(const fn of this.listeners[name]??[])fn({preventDefault(){},...extra});}
  focus(){if(this.ownerDocument)this.ownerDocument.activeElement=this;}showModal(){this.open=true;}close(){this.open=false;}dispatchEvent(event){this.fire(event.type,event);}select(){}
}
const settle=async()=>{for(let i=0;i<4;i++)await new Promise(resolve=>setImmediate(resolve));};
async function boot({settings={},override,restore=true}={}){
  const document={},elements=new Map([...html.matchAll(/id="([^"]+)"/g)].map(match=>[match[1],new Element('div',document)])),created=[],calls=[],handlers=[],unload=[];
  const get=id=>elements.get(id)||created.find(node=>node.id===id),receive=event=>{for(const handler of handlers)handler(event);};
  document.documentElement=new Element('html',document);document.body=new Element('body',document);document.activeElement=document.body;document.getElementById=get;document.createElement=tag=>{const node=new Element(tag,document);created.push(node);return node;};document.createTextNode=value=>{const node=new Element('#text',document);node.textContent=value;return node;};document.addEventListener=()=>{};
  get('messages').append(get('empty-state'));get('settings-panel').append(new Element(),new Element());const editorHeader=new Element();editorHeader.append(get('file-path'),get('file-save'));get('file-editor').append(editorHeader);const actions=new Element();for(const id of ['chat-rename','chat-pin','chat-archive','chat-export','chat-fork','chat-compact'])actions.append(get(id));
  const chat={id:'thread-1',projectId:'project-1',title:'Saved synthetic chat',status:'idle',messages:[{role:'user',text:'Existing synthetic question'},{role:'assistant',text:'Existing synthetic answer'}]},project={id:'project-1',path:'C:/workspace/test',name:'test'};
  let saved={baseUrl:'http://127.0.0.1:18080/v1',model:'local-qwen',apiKeyEnv:'TEST_LOCAL_KEY',workspace:project.path,timeoutMs:60000,contextWindow:32768,reasoningSupport:'strata',reasoningEffort:'default',protocol:'responses',localMcpServers:[{id:'local-mcp',command:'C:/local/node.exe',args:['synthetic.cjs'],enabled:true}],...settings};
  const bridge={onEvent(fn){handlers.push(fn);return()=>{};},async invoke(method,params){calls.push({method,params});if(override){const value=await override(method,params,receive);if(value!==undefined)return value;}if(method==='settings:get')return saved;if(method==='settings:save')return saved={...params};if(method==='projects:list')return {projects:[project],selectedProjectId:project.id,...(restore?{selectedThreadId:chat.id}:{})};if(method==='chats:list')return {chats:[chat]};if(method==='chat:resume')return {conversation:chat};if(method==='chat:start')return {thread:{id:'new-thread'}};if(method==='chat:send')return {turn:{id:'turn-1'}};return {};}};
  const window={mydex:bridge,innerWidth:1200,addEventListener(name,fn){if(name==='beforeunload')unload.push(fn);}},context=vm.createContext({window,document,URL,console,Map,Set,Promise,setTimeout,clearTimeout,Event:class{constructor(type){this.type=type;}},navigator:{clipboard:{writeText:async()=>{}}},localStorage:{getItem(){return null;},setItem(){}}});
  for(const name of ['markdown.js','app.js','workbench.js'])vm.runInContext(fs.readFileSync(path.join(ui,name),'utf8'),context,{filename:name});await settle();
  await window.MydexLocal.selectProject(project.path);
  return {get,calls,event:receive,window,saved:()=>saved,context:()=>window.MydexLocal.context(),messages:()=>get('messages').children.filter(node=>node!==get('empty-state')),close(){for(const fn of unload)fn();},async choose(value){get('composer-reasoning').value=value;get('composer-reasoning').fire('change');await settle();},async send(value='Next synthetic request'){get('prompt').value=value;get('prompt').focus();get('chat-form').fire('submit');await settle();}};
}
const saves=h=>h.calls.filter(call=>call.method==='settings:save');
const notify=(h,method,params={})=>h.event({type:'notification',method,params:{threadId:'thread-1',...params}});

test('composer exposes the five existing levels with saved selection and global next-request help',async()=>{
  const fragment=html.match(/<select id="composer-reasoning"[^>]*>([\s\S]*?)<\/select>/)[1];assert.deepEqual([...fragment.matchAll(/value="([^"]+)"/g)].map(match=>match[1]),['default','none','low','medium','high']);
  const h=await boot({settings:{reasoningEffort:'medium'}});assert.equal(h.get('composer-reasoning').value,'medium');assert.equal(h.get('composer-reasoning').disabled,false);assert.match(h.get('composer-reasoning').title,/모든 채팅/);assert.match(h.get('composer-reasoning').title,/다음 요청/);assert.match(html,/id="composer-reasoning"[^>]*aria-label="추론 수준"/);assert.equal(saves(h).length,0);h.close();
});
test('unverified support remains disabled and cannot submit a programmatic change',async()=>{
  const h=await boot({settings:{reasoningSupport:'unverified'}});assert.equal(h.get('composer-reasoning').disabled,true);await h.choose('high');assert.equal(saves(h).length,0);assert.equal(h.get('composer-reasoning').value,'default');assert.match(h.get('composer-reasoning-status').textContent,/Strata/);h.close();
});
test('quick save changes only effort and preserves current conversation, project, history nodes and draft',async()=>{
  const h=await boot(),before=h.context(),nodes=h.messages(),saved=h.saved();h.get('prompt').value='입력 중인 합성 초안';await h.choose('high');assert.equal(saves(h).length,1);assert.deepEqual(JSON.parse(JSON.stringify(saves(h)[0].params)),{...saved,reasoningEffort:'high'});assert.equal(h.context().threadId,before.threadId);assert.equal(h.context().projectId,before.projectId);assert.equal(h.messages().length,nodes.length);assert(h.messages().every((node,index)=>node===nodes[index]));assert.equal(h.get('prompt').value,'입력 중인 합성 초안');assert.equal(h.get('reasoning-effort').value,'high');assert.equal(h.context().dirty,false);assert.match(h.get('composer-reasoning-status').textContent,/높음 저장됨/);assert.equal(h.calls.filter(call=>call.method==='chat:deselect').length,0);h.close();
});
test('subsequent request still uses the selected native chat rather than creating a new one',async()=>{
  const h=await boot();await h.choose('low');await h.send();assert.equal(h.calls.find(call=>call.method==='chat:send').params.threadId,'thread-1');assert.equal(h.calls.filter(call=>call.method==='chat:start').length,0);assert.equal(h.get('stop-button').hidden,false);assert.equal(h.get('composer-reasoning').disabled,true);notify(h,'turn/completed',{turn:{id:'turn-1',status:'completed'}});assert.equal(h.get('send-button').hidden,false);assert.equal(h.get('composer-reasoning').disabled,false);h.close();
});
test('a failed quick save rolls back selection and form, leaves the draft, and permits retry',async()=>{
  let failed=true;const h=await boot({override:async method=>{if(method==='settings:save'&&failed)throw Error('Synthetic write failure');}});h.get('prompt').value='Keep this draft';await h.choose('high');assert.equal(h.get('composer-reasoning').value,'default');assert.equal(h.get('reasoning-effort').value,'default');assert.equal(h.context().settings.reasoningEffort,'default');assert.equal(h.get('prompt').value,'Keep this draft');assert.match(h.get('composer-reasoning-status').textContent,/Synthetic write failure/);assert.equal(h.get('composer-reasoning').disabled,false);failed=false;await h.choose('none');assert.equal(h.get('composer-reasoning').value,'none');assert.equal(saves(h).length,2);h.close();
});
test('a pending save locks conflicting actions, coalesces repeated changes and keeps draft editing available',async()=>{
  let release;const h=await boot({override:async(method,params)=>method==='settings:save'?new Promise(resolve=>{release=()=>resolve(params);}):undefined});h.get('prompt').value='Draft';await h.choose('low');assert.equal(h.get('composer-reasoning').disabled,true);assert.equal(h.get('send-button').disabled,true);assert.equal(h.get('new-chat-button').disabled,true);assert.equal(h.get('prompt').disabled,false);assert.match(h.get('composer-reasoning-status').textContent,/저장 중/);await h.choose('high');assert.equal(saves(h).length,1);assert.equal(h.get('composer-reasoning').value,'low');h.get('prompt').value='Edited pending draft';h.get('chat-form').fire('submit');await settle();assert.equal(h.calls.filter(call=>call.method==='chat:send').length,0);release();await settle();assert.equal(h.get('composer-reasoning').value,'low');assert.equal(h.get('prompt').value,'Edited pending draft');h.close();
});
for(const [id,value] of [['base-url','http://127.0.0.1:19999/v1'],['model-id','unsaved-model'],['timeout-ms','120000'],['context-window','16384'],['reasoning-effort','high']])test('unsaved '+id+' cannot be silently persisted by composer selection',async()=>{
  const h=await boot();h.get(id).value=value;h.get(id).fire('input');assert.equal(h.get('composer-reasoning').disabled,true);await h.choose('medium');assert.equal(saves(h).length,0);assert.match(h.get('composer-reasoning-status').textContent,/미저장/);assert.equal(h.get(id).value,value);h.get('revert-button').fire('click');assert.equal(h.get('composer-reasoning').disabled,false);assert.equal(h.get('composer-reasoning').value,'default');h.close();
});
test('normal settings save and revert synchronize the composer without an extra quick-save request',async()=>{
  const h=await boot();h.get('reasoning-effort').value='high';h.get('reasoning-effort').fire('change');assert.equal(h.get('composer-reasoning').value,'default');assert.equal(h.get('composer-reasoning').disabled,true);h.get('settings-form').fire('submit');await settle();assert.equal(h.get('composer-reasoning').value,'high');assert.equal(saves(h).length,1);h.get('reasoning-effort').value='low';h.get('reasoning-effort').fire('change');h.get('revert-button').fire('click');assert.equal(h.get('composer-reasoning').value,'high');assert.equal(saves(h).length,1);h.close();
});
for(const event of [{type:'agents-status',active:1},{type:'terminal-status',running:true}])test('composer is locked while '+event.type+' is active',async()=>{
  const h=await boot();h.event(event);assert.equal(h.get('composer-reasoning').disabled,true);await h.choose('high');assert.equal(saves(h).length,0);h.event(event.type==='agents-status'?{type:'agents-status',active:0}:{type:'terminal-status',running:false});assert.equal(h.get('composer-reasoning').disabled,false);h.close();
});
test('invalid and unchanged choices do not call settings save',async()=>{
  const h=await boot();await h.choose('default');await h.choose('xhigh');assert.equal(saves(h).length,0);assert.equal(h.get('composer-reasoning').value,'default');assert.match(h.get('composer-reasoning-status').textContent,/확인/);h.close();
});
test('a malformed reply cannot commit unrelated model changes or falsely acknowledge effort',async()=>{
  const h=await boot({override:async(method,params)=>method==='settings:save'?{...params,model:'unexpected-model'}:undefined});await h.choose('high');assert.equal(h.get('composer-reasoning').value,'default');assert.equal(h.context().settings.model,'local-qwen');assert.match(h.get('composer-reasoning-status').textContent,/예상과 다릅니다/);assert.equal(saves(h).length,1);h.close();
});
test('native selector focus cannot implicitly submit a chat form',async()=>{
  const h=await boot();h.get('prompt').value='Do not submit this';h.get('composer-reasoning').focus();h.get('chat-form').fire('submit');await settle();assert.equal(h.calls.filter(call=>call.method==='chat:send').length,0);assert.equal(h.get('prompt').value,'Do not submit this');h.close();
});
test('a save reply after view teardown cannot rewrite the old form or draft',async()=>{
  let release;const h=await boot({override:async(method,params)=>method==='settings:save'?new Promise(resolve=>{release=()=>resolve(params);}):undefined});h.get('prompt').value='Original draft';await h.choose('high');h.close();release();await settle();assert.equal(h.get('reasoning-effort').value,'default');assert.equal(h.context().settings.reasoningEffort,'default');assert.equal(h.get('prompt').value,'Original draft');
});
test('a late reply does not overwrite a newly selected project state',async()=>{
  let release,changed=false;const h=await boot({override:async(method,params)=>method==='settings:save'?new Promise(resolve=>{release=()=>resolve(params);}):method==='projects:list'&&changed?{projects:[{id:'other-project',path:'C:/workspace/other',name:'other'}],selectedProjectId:'other-project'}:undefined});await h.choose('high');changed=true;h.event({type:'history-changed'});await settle();assert.equal(h.context().projectId,'other-project');release();await settle();assert.equal(h.context().settings.reasoningEffort,'default');assert.equal(h.get('reasoning-effort').value,'default');assert.equal(h.context().projectId,'other-project');h.close();
});
