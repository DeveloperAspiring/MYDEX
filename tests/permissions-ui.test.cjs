'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const ui=path.join(__dirname,'../ui'),html=fs.readFileSync(path.join(ui,'index.html'),'utf8');
class Element{
  constructor(tag='div'){this.tagName=tag;this.children=[];this.dataset={};this.listeners={};this.value='';this.hidden=false;this.disabled=false;this._text='';this.style={setProperty(){}};this.classList={add(){},remove(){}};}
  append(...nodes){for(const node of nodes){node.remove();node.parentNode=this;this.children.push(node);}}
  replaceChildren(...nodes){for(const node of this.children)node.parentNode=null;this.children=[];this._text='';this.append(...nodes);}
  remove(){if(this.parentNode){this.parentNode.children=this.parentNode.children.filter(node=>node!==this);this.parentNode=null;}}
  set textContent(value){this.replaceChildren();this._text=String(value);}get textContent(){return this._text+this.children.map(node=>node.textContent).join('');}
  set innerHTML(value){throw Error('Unsafe HTML write: '+value);}
  addEventListener(name,fn){(this.listeners[name]??=[]).push(fn);}fire(name,extra={}){if(name==='click'&&this.disabled)return;for(const fn of this.listeners[name]??[])fn({preventDefault(){},...extra});}
  focus(){}showModal(){this.open=true;}close(){this.open=false;}dispatchEvent(event){this.fire(event.type,event);}select(){}
}
const settle=async()=>{await new Promise(resolve=>setImmediate(resolve));await new Promise(resolve=>setImmediate(resolve));};
async function boot({messages,override}={}){
  const elements=new Map([...html.matchAll(/id="([^"]+)"/g)].map(match=>[match[1],new Element()])),created=[],calls=[],handlers=[];
  const get=id=>elements.get(id)||created.find(node=>node.id===id);
  get('messages').append(get('empty-state'));get('settings-panel').append(new Element(),new Element());
  const editorHeader=new Element();editorHeader.append(get('file-path'),get('file-save'));get('file-editor').append(editorHeader);
  const actions=new Element();for(const id of ['chat-rename','chat-pin','chat-archive','chat-export','chat-fork','chat-compact'])actions.append(get(id));
  const bridge={onEvent(fn){handlers.push(fn);return()=>{};},async invoke(method,params){
    calls.push({method,params});if(override){const value=await override(method,params);if(value!==undefined)return value;}
    if(method==='settings:get')return {baseUrl:'http://127.0.0.1:1234/v1',model:'local-qwen',workspace:'C:/workspace/test',timeoutMs:60000,contextWindow:16384};
    if(method==='projects:list')return {projects:[],...(messages?{selectedThreadId:'saved-thread'}:{})};
    if(method==='chat:resume')return {conversation:{id:'saved-thread',status:'completed',messages}};
    if(method==='chat:start')return {thread:{id:'thread-1'}};if(method==='chat:send')return {turn:{id:'turn-1'}};
    return {};
  }};
  const window={mydex:bridge,innerWidth:1200,addEventListener(){}};
  const document={documentElement:new Element('html'),body:new Element('body'),getElementById:get,createElement(tag){const node=new Element(tag);created.push(node);return node;},createTextNode(value){const node=new Element('#text');node.textContent=value;return node;},addEventListener(){}};
  const sandbox={window,document,URL,console,Map,Set,Promise,setTimeout,clearTimeout,Event:class{constructor(type){this.type=type;}},navigator:{clipboard:{writeText:async()=>{}}},localStorage:{getItem(){return null;},setItem(){}}};
  const realm=vm.createContext(sandbox);for(const name of ['markdown.js','app.js','workbench.js'])vm.runInContext(fs.readFileSync(path.join(ui,name),'utf8'),realm,{filename:name});
  await settle();
  const initialProject=window.MydexLocal.context().projects[0];
  if(initialProject)await window.MydexLocal.selectProject(initialProject.path);
  await settle();
  return {get,calls,local:window.MydexLocal,event(value){for(const fn of handlers)fn(value);},messages:()=>get('messages').children.filter(node=>node!==get('empty-state'))};
}

function fixture({selected='saved-thread',defaultMode='ask'}={}){
  const projects=[{id:'p1',name:'First project',path:'C:/workspace/test'},{id:'p2',name:'Second project',path:'C:/workspace/other'}];
  const chats={ 'saved-thread':{projectId:'p1',title:'First chat'},'second-thread':{projectId:'p2',title:'Second chat'} },overrides=new Map();let projectId='p1';
  const read=threadId=>({defaultMode,chat:threadId?{threadId,projectId:chats[threadId].projectId,workspace:projects.find(p=>p.id===chats[threadId].projectId).path,mode:overrides.get(threadId)||'inherit',effectiveMode:(overrides.get(threadId)||'inherit')==='inherit'?defaultMode:overrides.get(threadId)}:null});
  return {read,overrides,async invoke(method,params){
    if(method==='settings:get')return {baseUrl:'http://127.0.0.1:1234/v1',model:'local-qwen',workspace:projects.find(p=>p.id===projectId).path,timeoutMs:60000,contextWindow:16384};
    if(method==='projects:list')return {projects,selectedProjectId:projectId,selectedThreadId:selected};
    if(method==='chats:list')return {chats:Object.entries(chats).filter(([,chat])=>chat.projectId===params.projectId).map(([id,chat])=>({id,...chat,status:'idle'}))};
    if(method==='chat:resume'){selected=params.threadId;return {conversation:{id:selected,status:'idle',messages:[],title:chats[selected].title}};}
    if(method==='chat:deselect'){selected=null;return {ok:true};}
    if(method==='projects:select'){projectId=projects.find(p=>p.path===params.path).id;selected=projectId==='p2'?'second-thread':'saved-thread';return {ok:true};}
    if(method==='permissions:get')return read(params.threadId);
    if(method==='permissions:set'){if(params.defaultMode)defaultMode=params.defaultMode;if(params.chatMode){if(params.chatMode==='inherit')overrides.delete(params.threadId);else overrides.set(params.threadId,params.chatMode);}return read(params.threadId);}
    return undefined;
  }};
}
const nested=(node,predicate)=>{if(predicate(node))return node;for(const child of node.children){const match=nested(child,predicate);if(match)return match;}};
const button=(card,label)=>nested(card,node=>node.tagName==='button'&&node.textContent===label);
const native=(id='approval:opaque:engine-7',extra={})=>({type:'approval',id,method:'item/commandExecution/requestApproval',params:{threadId:'saved-thread',command:'node --version'},executionPermission:{eligible:true,threadId:'saved-thread'},...extra});
const web=(extra={})=>({type:'mcp-input',method:'mcpServer/elicitation/request',id:'mcp:opaque:engine-7',params:{mode:'form',serverName:'mydex_web',message:'Allow the mydex_web MCP server to run tool "browser_open"?',requestedSchema:{type:'object',properties:{}},threadId:'saved-thread'},executionPermission:{eligible:true,threadId:'saved-thread'},...extra});
const choose=(h,id,value)=>{h.get(id).value=value;h.get(id).fire('change');};

test('default and current-chat policies load separately without accepting any requests',async()=>{
  const f=fixture(),h=await boot({override:f.invoke});assert.equal(h.get('permissions-default-mode').value,'ask');assert.equal(h.get('permissions-chat-mode').value,'inherit');assert.match(h.get('permissions-chat-status').textContent,/현재 적용: 매번 확인/);
  assert.equal(h.get('permissions-default-mode').disabled,false);assert.equal(h.get('permissions-chat-mode').disabled,false);assert.equal(h.get('permissions-default-save').disabled,true);assert.equal(h.calls.filter(c=>['approval:respond','elicitation:respond','permissions:set'].includes(c.method)).length,0);
});

test('default allow and per-chat ask/inherit save exact separate DTOs and reflect effective policy',async()=>{
  const f=fixture(),h=await boot({override:f.invoke});choose(h,'permissions-default-mode','allow');assert.equal(h.calls.filter(c=>c.method==='permissions:set').length,0);h.get('permissions-default-save').fire('click');await settle();
  assert.equal(JSON.stringify(h.calls.filter(c=>c.method==='permissions:set')[0].params),'{"defaultMode":"allow"}');assert.match(h.get('permissions-chat-status').textContent,/현재 적용: 지원 도구 자동 허용/);
  choose(h,'permissions-chat-mode','ask');h.get('permissions-chat-save').fire('click');await settle();assert.equal(JSON.stringify(h.calls.filter(c=>c.method==='permissions:set')[1].params),'{"threadId":"saved-thread","chatMode":"ask"}');assert.match(h.get('permissions-chat-status').textContent,/현재 적용: 매번 확인/);
  choose(h,'permissions-chat-mode','inherit');h.get('permissions-chat-save').fire('click');await settle();assert.match(h.get('permissions-chat-status').textContent,/基本|기본 설정/);assert.equal(f.overrides.has('saved-thread'),false);assert.equal(h.calls.filter(c=>c.method==='settings:save').length,0);
});

test('no saved chat disables only chat policy and new-chat transition clears the old override',async()=>{
  const f=fixture();f.overrides.set('saved-thread','allow');const h=await boot({override:f.invoke});assert.equal(h.get('permissions-chat-mode').value,'allow');await h.local.newConversation();await settle();
  assert.equal(h.get('permissions-chat-mode').value,'inherit');assert.equal(h.get('permissions-chat-mode').disabled,true);assert.equal(h.get('permissions-default-mode').disabled,false);assert.match(h.get('permissions-chat-status').textContent,/現在|현재 채팅이 없습니다/);
});

test('eligible native and web chat grants return only opaque request ID, accept and chat scope',async()=>{
  for(const request of [native(),web()]){
    const f=fixture(),h=await boot({override:f.invoke});h.event(request);const card=h.get('approvals').children[0],all=button(card,'이 채팅에서 모두 허용');assert.ok(all);assert.equal(h.calls.filter(c=>c.method.endsWith(':respond')).length,0);all.fire('click');await settle();
    const reply=h.calls.find(c=>c.method.endsWith(':respond'));assert.equal(reply.params.requestId,request.id);assert.equal(reply.params.scope,'chat');assert.equal(reply.params.threadId,undefined);
    assert.equal(JSON.stringify(reply.params),JSON.stringify(request.type==='approval'?{requestId:request.id,decision:'accept',scope:'chat'}:{requestId:request.id,action:'accept',content:{},scope:'chat'}));assert.equal(h.get('approvals').children.length,0);
  }
});

test('one-time acceptance stays compatible and all native request methods respect exact available decisions',async()=>{
  for(const method of ['item/commandExecution/requestApproval','item/fileChange/requestApproval','execCommandApproval','applyPatchApproval']){
    const h=await boot({override:fixture().invoke});h.event(native('token-'+method,{method,params:{availableDecisions:['accept','decline']}}));button(h.get('approvals').children[0],'이번 작업 허용').fire('click');await settle();assert.equal(h.calls.find(c=>c.method==='approval:respond').params.scope,undefined);
  }
  for(const availableDecisions of [['acceptForSession'],[{accept:{}}],[],null]){const h=await boot({override:fixture().invoke});h.event(native('unavailable',{params:{availableDecisions}}));const card=h.get('approvals').children[0];assert.equal(button(card,'이 채팅에서 모두 허용'),undefined);assert.equal(button(card,'이번 작업 허용').disabled,true);}
});

test('missing owner marker, generic forms, password inputs, URL mode and unknown web tools never offer chat-wide grants',async()=>{
  const requests=[native('no-marker',{executionPermission:undefined}),native('unknown-native',{method:'future/permission'}),web({executionPermission:undefined}),web({params:{...web().params,requestedSchema:{type:'object',properties:{password:{type:'string'}}}}}),web({params:{...web().params,serverName:'other'}}),web({params:{...web().params,mode:'url'}}),web({params:{...web().params,message:'Allow the mydex_web MCP server to run tool "unknown"?'}})];
  for(const request of requests){const h=await boot({override:fixture().invoke});h.event(request);assert.equal(button(h.get('approvals').children[0],'이 채팅에서 모두 허용'),undefined);assert.equal(h.calls.filter(c=>c.method.endsWith(':respond')).length,0);}
});

test('failed native/web chat grant retains the pending card and re-enables all actions',async()=>{
  for(const request of [native(),web()]){const f=fixture(),h=await boot({override:async(method,params)=>{if(method.endsWith(':respond'))throw Error('Policy could not be saved');return f.invoke(method,params);}});h.event(request);const card=h.get('approvals').children[0];button(card,'이 채팅에서 모두 허용').fire('click');await settle();assert.equal(card.parentNode,h.get('approvals'));assert.equal(button(card,'이 채팅에서 모두 허용').disabled,false);assert.match(h.get('conversation-status').textContent,/Policy could not be saved/);}
});

test('failed settings saves preserve edits and support an explicit retry without changing model settings',async()=>{
  const f=fixture();let fail=true;const h=await boot({override:async(method,params)=>{if(method==='permissions:set'&&fail)throw Error('Disk full');return f.invoke(method,params);}});
  choose(h,'permissions-default-mode','allow');h.get('permissions-default-save').fire('click');await settle();assert.equal(h.get('permissions-default-mode').value,'allow');assert.equal(h.get('permissions-default-save').disabled,false);assert.match(h.get('permissions-default-status').textContent,/Disk full/);
  choose(h,'permissions-chat-mode','allow');h.get('permissions-chat-save').fire('click');await settle();assert.equal(h.get('permissions-chat-mode').value,'allow');assert.equal(h.get('permissions-chat-save').disabled,false);assert.match(h.get('permissions-chat-status').textContent,/Disk full/);
  fail=false;h.get('permissions-chat-save').fire('click');await settle();assert.equal(f.overrides.get('saved-thread'),'allow');assert.equal(h.calls.filter(c=>c.method==='settings:save').length,0);
});

test('permissions events refresh saved state while preserving unsaved select edits and explicit revert discards them',async()=>{
  const f=fixture(),h=await boot({override:f.invoke});choose(h,'permissions-chat-mode','allow');f.overrides.set('saved-thread','ask');h.event({type:'permissions-changed'});await settle();assert.equal(h.get('permissions-chat-mode').value,'allow');assert.match(h.get('permissions-chat-status').textContent,/현재 적용: 매번 확인/);
  h.get('permissions-refresh').fire('click');await settle();assert.equal(h.get('permissions-chat-mode').value,'ask');assert.equal(h.get('permissions-chat-save').disabled,true);
});

test('delayed policy reads cannot restore a former chat after project change',async()=>{
  const f=fixture();let delay=false,release;const h=await boot({override:async(method,params)=>{if(delay&&method==='permissions:get'&&params.threadId==='saved-thread'){delay=false;return new Promise(resolve=>{release=()=>resolve({defaultMode:'ask',chat:{threadId:'saved-thread',projectId:'p1',workspace:'C:/workspace/test',mode:'allow',effectiveMode:'allow'}});});}return f.invoke(method,params);}});
  delay=true;h.event({type:'permissions-changed'});await settle();await h.local.selectProject('C:/workspace/other');await settle();assert.equal(h.get('permissions-chat-mode').value,'inherit');release();await settle();assert.equal(h.get('permissions-chat-mode').value,'inherit');assert.match(h.get('permissions-chat-name').textContent,/Second chat/);
  choose(h,'permissions-chat-mode','ask');h.get('permissions-chat-save').fire('click');await settle();assert.equal(h.calls.filter(c=>c.method==='permissions:set').at(-1).params.threadId,'second-thread');
});

test('policy changed/resolved events remove cards without any renderer auto-acceptance',async()=>{
  const h=await boot({override:fixture().invoke});h.event(web());h.event({type:'permissions-changed'});await settle();assert.equal(h.get('approvals').children.length,1);assert.equal(h.calls.filter(c=>c.method.endsWith(':respond')).length,0);h.event({type:'notification',method:'serverRequest/resolved',params:{requestId:web().id}});assert.equal(h.get('approvals').children.length,0);
});

test('even an allow policy never triggers renderer auto-acceptance and web shape matching stays exact',async()=>{
  const h=await boot({override:fixture({defaultMode:'allow'}).invoke});h.event(native());assert.equal(h.calls.filter(c=>c.method.endsWith(':respond')).length,0);
  for(const params of [{...web().params,message:web().params.message+'\n'},{...web().params,requestedSchema:{type:'object',properties:{},additionalProperties:true}}]){const current=await boot({override:fixture().invoke});current.event(web({params}));assert.equal(button(current.get('approvals').children[0],'이 채팅에서 모두 허용'),undefined);}
});

test('a pending chat save cannot populate another project with the old chat policy',async()=>{
  const f=fixture();let release;const h=await boot({override:async(method,params)=>{if(method==='permissions:set'&&params.chatMode)return new Promise(resolve=>{release=async()=>resolve(await f.invoke(method,params));});return f.invoke(method,params);}});
  choose(h,'permissions-chat-mode','allow');h.get('permissions-chat-save').fire('click');await settle();await h.local.selectProject('C:/workspace/other');await settle();assert.equal(h.get('permissions-chat-mode').value,'inherit');await release();await settle();assert.equal(h.get('permissions-chat-mode').value,'inherit');assert.match(h.get('permissions-chat-name').textContent,/Second chat/);assert.equal(h.get('permissions-chat-save').disabled,true);
});

test('invalid or foreign policy reads do not enable current-chat writes and explicit refresh can recover',async()=>{
  const f=fixture();let foreign=true;const h=await boot({override:async(method,params)=>{if(method==='permissions:get'&&foreign)return {defaultMode:'allow',chat:{threadId:'foreign',projectId:'foreign',workspace:'C:/foreign',mode:'allow',effectiveMode:'allow'}};return f.invoke(method,params);}});
  assert.equal(h.get('permissions-chat-mode').disabled,true);assert.match(h.get('permissions-chat-status').textContent,/확인하지 못했습니다/);foreign=false;h.get('permissions-refresh').fire('click');await settle();assert.equal(h.get('permissions-chat-mode').disabled,false);assert.equal(h.get('permissions-default-mode').value,'ask');assert.equal(h.get('permissions-chat-mode').value,'inherit');
});
