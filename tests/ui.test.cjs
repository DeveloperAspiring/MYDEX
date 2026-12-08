'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const root = path.join(__dirname, '..', 'ui') + path.sep;
const source = fs.readFileSync(root+'app.js', 'utf8');
const markdownSource = fs.readFileSync(root+'markdown.js', 'utf8');
const workbenchSource = fs.readFileSync(root+'workbench.js', 'utf8');
const html = fs.readFileSync(root+'index.html', 'utf8');
class Element {
  constructor(tag='div') { this.tagName=tag; this.children=[]; this.parentNode=null; this.listeners={}; this.dataset={}; this.value=''; this.hidden=false; this.disabled=false; this._text=''; this.scrollHeight=100;this.style={values:{},setProperty:(key,value)=>{this.style.values[key]=value;}};this.classList={add:(...names)=>{this.className=[...new Set([...(this.className||'').split(' ').filter(Boolean),...names])].join(' ');},remove:(...names)=>{this.className=(this.className||'').split(' ').filter(name=>!names.includes(name)).join(' ');}}; }
  append(...children) { for(const child of children){child.remove();child.parentNode=this;this.children.push(child);} }
  replaceChildren(...children) { for(const child of this.children)child.parentNode=null;this.children=[];this._text='';this.append(...children); }
  remove() { if(this.parentNode){this.parentNode.children=this.parentNode.children.filter(x=>x!==this);this.parentNode=null;} }
  addEventListener(name,fn) { (this.listeners[name]??=[]).push(fn); }
  focus() { this.focused=true; }
  set textContent(value) { this._text=String(value);for(const child of this.children)child.parentNode=null;this.children=[]; }
  get textContent() { return this._text+this.children.map(child=>child.textContent).join(''); }
  set innerHTML(value) { throw Error('Unsafe innerHTML write: '+value); }
  fire(name,extra={}) { for(const fn of this.listeners[name]??[])fn({preventDefault(){},...extra}); }
  dispatchEvent(event){this.fire(event.type,event);}
  showModal(){this.open=true;}
  close(){this.open=false;}
  select(){}
}
const tick = () => new Promise(resolve=>setImmediate(resolve));
async function settle(){await tick();await tick();}
async function boot(options={}) {
  const elements=new Map([...html.matchAll(/id="([^"]+)"/g)].map(m=>[m[1],new Element()]));
  elements.get('messages').append(elements.get('empty-state'));
  const settingsHead=new Element(),settingsBody=new Element();elements.get('settings-panel').append(settingsHead,settingsBody);
  const editorHead=new Element();editorHead.append(elements.get('file-path'),elements.get('file-save'));elements.get('file-editor').append(editorHead);
  const chatActions=new Element();for(const id of ['chat-rename','chat-pin','chat-archive','chat-export','chat-fork','chat-compact'])chatActions.append(elements.get(id));
  elements.get('workbench-panel').hidden=true;elements.get('file-editor').hidden=true;
  const created=[],calls=[],handlers=new Set(),clipboard={value:''};const receive=event=>{for(const handler of handlers)handler(event);};
  const saved={baseUrl:'http://127.0.0.1:1234/v1',model:'local-model',apiKeyEnv:'',timeoutMs:60000,workspace:'C:/workspace/sample',...options.settings};
  const bridge={onEvent(handler){handlers.add(handler);return()=>handlers.delete(handler);},async invoke(method,params){
    calls.push({method,params});
    if(options.invoke){const override=await options.invoke(method,params,()=>receive);if(override!==undefined)return override;}
    if(method==='settings:get')return saved;
    if(method==='settings:save')return {...params,baseUrl:params.baseUrl.replace('localhost','127.0.0.1')};
    if(method==='connection:test')return {ok:true,message:'응답 확인',models:[{id:'test-model'}]};
    if(method==='models:list')return {models:[{id:'test-model'},{id:'test-model'},{id:'second-model'}]};
    if(method==='workspace:pick')return {path:'C:/workspace/other'};
    if(method==='projects:list')return {projects:[{id:'fixture-project',name:'sample',path:'C:/workspace/sample',chatCount:0}],selectedProjectId:'fixture-project',selectedThreadId:null};
    if(method==='chats:list')return {chats:[]};
    if(method==='chat:start')return {thread:{id:'thread-1'}};
    if(method==='chat:send')return {turn:{id:'turn-1'}};
    return {};
  }};
  const window={mydex:bridge,addEventListener(){},innerWidth:1200};
  const storage=new Map(Object.entries(options.storage||{}));const document={documentElement:new Element('html'),getElementById:id=>elements.get(id)||created.find(n=>n.id===id),createElement:tag=>{const n=new Element(tag);created.push(n);return n;},createTextNode:value=>{const n=new Element('#text');n.textContent=value;return n;},body:new Element('body'),addEventListener(){}};
  const sandbox={window,document,URL,console,Map,Set,Promise,setTimeout,clearTimeout,Event:class{constructor(type){this.type=type;}},navigator:{clipboard:{writeText:async(value)=>{clipboard.value=value;}}},localStorage:{getItem:key=>storage.get(key),setItem:(key,value)=>storage.set(key,value)}};
  const realm=vm.createContext(sandbox);vm.runInContext(markdownSource,realm);vm.runInContext(source,realm);vm.runInContext(workbenchSource,realm);
  await settle();
  if(options.activateProject!==false&&document.getElementById('project-list').children.length){document.getElementById('project-list').children[0].children[0].children[0].fire('click');await settle();}
  return {get:id=>document.getElementById(id),calls,event:evt=>receive(evt),saved,window,created,clipboard,storage,documentRoot:document.documentElement};
}
test('all referenced DOM ids exist and UI contains only local assets',async()=>{
  const h=await boot();
  for(const m of (source+'\n'+workbenchSource).matchAll(/\$\('([^']+)'\)/g))assert.ok(h.get(m[1]),m[1]);
  assert.ok(html.includes("connect-src 'none'"));
  assert.doesNotMatch(html,/<(?:script|link)[^>]+(?:src|href)="https?:/);
});

test('appearance selection is independent of API settings and persists across a new UI instance',async()=>{
  const h=await boot();
  assert.equal(h.documentRoot.dataset.appearance,'system');
  assert.equal(h.get('appearance-select').value,'system');
  assert.ok(h.calls.some(c=>c.method==='ui:appearance'&&c.params.theme==='system'));
  h.get('prompt').value='hello';h.get('chat-form').fire('submit');await settle();
  const saves=h.calls.filter(c=>c.method==='settings:save').length;
  assert.equal(h.get('appearance-select').disabled,false);
  h.get('appearance-select').value='light';h.get('appearance-select').fire('change');await settle();
  assert.equal(h.documentRoot.dataset.appearance,'light');
  assert.equal(h.storage.get('mydex.appearancePreference'),'light');
  assert.equal(h.calls.filter(c=>c.method==='settings:save').length,saves);
  assert.ok(h.calls.some(c=>c.method==='ui:appearance'&&c.params.theme==='light'));
  const reopened=await boot({storage:Object.fromEntries(h.storage)});
  assert.equal(reopened.documentRoot.dataset.appearance,'light');
  assert.equal(reopened.get('appearance-select').value,'light');
});

test('unknown appearance preferences fall back to system and an older native bridge does not break the screen',async()=>{
  const h=await boot({storage:{'mydex.appearancePreference':'unrecognized'},activateProject:false,invoke:async method=>{if(method==='ui:appearance')throw Error('Old runtime');}});
  assert.equal(h.documentRoot.dataset.appearance,'system');
  assert.equal(h.get('appearance-select').value,'system');
  assert.equal(h.get('new-chat-button').disabled,true);
  h.get('appearance-select').value='dark';h.get('appearance-select').fire('change');await settle();
  assert.equal(h.documentRoot.dataset.appearance,'dark');
  assert.equal(h.storage.get('mydex.appearancePreference'),'dark');
});
test('web settings require an explicit save and keep local model settings independent',async()=>{
  const initial={enabled:false,browserEnabled:false,provider:'auto',browserPath:'',searxngUrl:'',runtimeAvailable:true};
  const h=await boot({invoke:async(method,params)=>{
    if(method==='web:status')return initial;
    if(method==='web:save')return {...params,runtimeAvailable:true};
  }});
  assert.equal(h.get('web-enabled').checked,false);
  assert.equal(h.get('web-provider').disabled,true);
  assert.equal(h.calls.filter(c=>c.method==='web:save').length,0);
  assert.match(h.get('web-settings').textContent,/로컬 모델/);
  assert.match(h.get('web-runtime-status').textContent,/준비되어/);
  const modelSaves=h.calls.filter(c=>c.method==='settings:save').length;
  h.get('web-enabled').checked=true;h.get('web-enabled').fire('change');
  h.get('web-browser-enabled').checked=true;h.get('web-browser-enabled').fire('change');
  h.get('web-browser-path').value='C:/browser/chrome.exe';h.get('web-browser-path').fire('input');
  assert.equal(h.get('web-browser-path').disabled,false);
  assert.equal(h.calls.filter(c=>c.method==='web:save').length,0);
  h.get('web-settings-save').fire('click');await settle();
  const call=h.calls.find(c=>c.method==='web:save');
  assert.deepEqual(JSON.parse(JSON.stringify(call.params)),{enabled:true,browserEnabled:true,provider:'auto',browserPath:'C:/browser/chrome.exe',searxngUrl:'',allowBrowserWrites:false,allowedWriteOrigins:[],devOrigins:[],realtimeOrigins:[],popupOrigins:[],allowDownloads:false,persistSession:false,headless:true});
  assert.match(h.get('web-settings-status').textContent,/저장했습니다/);
  assert.equal(h.calls.filter(c=>c.method==='settings:save').length,modelSaves);
  assert.equal(h.get('model-id').value,'local-model');
});

test('web provider fields and unsaved changes remain scoped until save or restore',async()=>{
  const h=await boot({invoke:async method=>method==='web:status'?{enabled:true,browserEnabled:false,provider:'bing',runtimeAvailable:true}:undefined});
  assert.equal(h.get('web-searxng-url').parentNode.hidden,true);
  h.get('web-provider').value='searxng';h.get('web-provider').fire('change');
  h.get('web-searxng-url').value='http://127.0.0.1:8080';h.get('web-searxng-url').fire('input');
  assert.equal(h.get('web-searxng-url').parentNode.hidden,false);
  assert.equal(h.get('web-searxng-url').disabled,false);
  assert.equal(h.window.MydexWorkbench.canSwitchContext(),false);
  assert.match(h.get('web-settings-status').textContent,/저장하지 않은/);
  h.get('web-settings-restore').fire('click');await settle();
  assert.equal(h.get('web-provider').value,'bing');
  assert.equal(h.get('web-searxng-url').value,'');
  assert.equal(h.window.MydexWorkbench.canSwitchContext(),true);
  assert.equal(h.calls.filter(c=>c.method==='web:save').length,0);
});

test('web save failure preserves edits and an unavailable runtime is stated explicitly',async()=>{
  const h=await boot({invoke:async method=>{
    if(method==='web:status')return {enabled:false,browserEnabled:false,provider:'auto',runtimeAvailable:false};
    if(method==='web:save')throw Error('웹 도구 런타임을 찾을 수 없습니다.');
  }});
  assert.match(h.get('web-runtime-status').textContent,/준비되지 않았/);
  h.get('web-enabled').checked=true;h.get('web-enabled').fire('change');
  h.get('web-settings-save').fire('click');await settle();
  assert.equal(h.get('web-enabled').checked,true);
  assert.equal(h.get('web-settings-status').dataset.tone,'error');
  assert.match(h.get('web-settings-status').textContent,/찾을 수 없습니다/);
  assert.equal(h.get('web-settings-save').disabled,false);
  assert.equal(h.window.MydexWorkbench.canSwitchContext(),false);
});

test('web status errors disable saving until a successful explicit retry',async()=>{
  let failed=true;
  const h=await boot({invoke:async method=>{
    if(method==='web:status'){
      if(failed)throw Error('웹 설정을 읽지 못했습니다.');
      return {enabled:false,provider:'auto',runtimeAvailable:true};
    }
  }});
  assert.equal(h.get('web-settings-save').disabled,true);
  assert.equal(h.get('web-settings-status').dataset.tone,'error');
  h.get('web-settings-save').fire('click');await settle();
  assert.equal(h.calls.filter(c=>c.method==='web:save').length,0);
  failed=false;h.get('web-settings-restore').fire('click');await settle();
  assert.equal(h.get('web-settings-save').disabled,false);
  assert.equal(h.get('web-settings-status').dataset.tone,'neutral');
});

test('a delayed web status response cannot overwrite newer user edits',async()=>{
  const saved={enabled:false,browserEnabled:false,provider:'auto',runtimeAvailable:true};let hold=false,release;
  const h=await boot({invoke:async method=>{
    if(method==='web:status')return hold?new Promise(resolve=>{release=resolve;}):saved;
  }});
  hold=true;h.get('web-settings-restore').fire('click');await settle();
  h.get('web-enabled').checked=true;h.get('web-enabled').fire('change');
  release(saved);await settle();
  assert.equal(h.get('web-enabled').checked,true);
  assert.match(h.get('web-settings-status').textContent,/저장하지 않은/);
  assert.equal(h.window.MydexWorkbench.canSwitchContext(),false);
});

test('browser authentication settings default safely when older status fields are absent or null',async()=>{
  const h=await boot({invoke:async method=>method==='web:status'?{enabled:true,browserEnabled:true,provider:'auto',runtimeAvailable:true,allowedWriteOrigins:null,persistSession:null,headless:null}:undefined});
  assert.equal(h.get('web-allow-writes').checked,false);
  assert.equal(h.get('web-write-origins').value,'');
  assert.equal(h.get('web-write-origins').disabled,true);
  assert.equal(h.get('web-persist-session').checked,false);
  assert.equal(h.get('web-headless').checked,true);
  assert.equal(h.window.MydexWorkbench.canSwitchContext(),true);
  assert.match(h.get('web-settings').textContent,/평문 파일/);
  assert.equal(h.calls.filter(c=>['web:save','web:session-clear'].includes(c.method)).length,0);
});

test('browser write origins and session choices are saved explicitly without changing inference settings',async()=>{
  const h=await boot({invoke:async(method,params)=>{
    if(method==='web:status')return {enabled:true,browserEnabled:true,provider:'auto',runtimeAvailable:true};
    if(method==='web:save')return {...params,runtimeAvailable:true};
  }});
  const modelSaves=h.calls.filter(c=>c.method==='settings:save').length;
  h.get('web-allow-writes').checked=true;h.get('web-allow-writes').fire('change');
  assert.equal(h.get('web-write-origins').disabled,false);
  h.get('web-write-origins').value='\n https://example.com \r\nhttps://accounts.example.com\nhttps://example.com\n';h.get('web-write-origins').fire('input');
  h.get('web-persist-session').checked=true;h.get('web-persist-session').fire('change');
  h.get('web-headless').checked=false;h.get('web-headless').fire('change');
  h.get('web-dev-origins').value='http://localhost:4173';h.get('web-dev-origins').fire('input');
  h.get('web-realtime-origins').value='ws://localhost:3000';h.get('web-realtime-origins').fire('input');
  h.get('web-popup-origins').value='https://example.com';h.get('web-popup-origins').fire('input');
  h.get('web-allow-downloads').checked=true;h.get('web-allow-downloads').fire('change');
  assert.equal(h.calls.filter(c=>c.method==='web:save').length,0);
  assert.equal(h.window.MydexWorkbench.canSwitchContext(),false);
  h.get('web-settings-save').fire('click');await settle();
  const saved=JSON.parse(JSON.stringify(h.calls.find(c=>c.method==='web:save').params));
  assert.equal(saved.allowBrowserWrites,true);assert.deepEqual(saved.allowedWriteOrigins,['https://example.com','https://accounts.example.com']);assert.deepEqual(saved.devOrigins,['http://localhost:4173']);assert.deepEqual(saved.realtimeOrigins,['ws://localhost:3000']);assert.deepEqual(saved.popupOrigins,['https://example.com']);assert.equal(saved.allowDownloads,true);assert.equal(saved.persistSession,true);assert.equal(saved.headless,false);
  assert.equal(h.get('web-write-origins').value,'https://example.com\nhttps://accounts.example.com');
  assert.equal(h.window.MydexWorkbench.canSwitchContext(),true);
  assert.equal(h.calls.filter(c=>c.method==='settings:save').length,modelSaves);
  assert.equal(h.calls.filter(c=>c.method==='web:session-clear').length,0);
});

test('failed browser settings save preserves allowed sites and login session edits',async()=>{
  const h=await boot({invoke:async method=>{
    if(method==='web:status')return {enabled:true,browserEnabled:true,provider:'auto',runtimeAvailable:true};
    if(method==='web:save')throw Error('사이트 주소를 확인하세요.');
  }});
  h.get('web-allow-writes').checked=true;h.get('web-allow-writes').fire('change');
  h.get('web-write-origins').value='https://example.com/path';h.get('web-write-origins').fire('input');
  h.get('web-persist-session').checked=true;h.get('web-persist-session').fire('change');
  h.get('web-headless').checked=false;h.get('web-headless').fire('change');
  h.get('web-settings-save').fire('click');await settle();
  assert.equal(h.get('web-allow-writes').checked,true);assert.equal(h.get('web-write-origins').value,'https://example.com/path');assert.equal(h.get('web-persist-session').checked,true);assert.equal(h.get('web-headless').checked,false);
  assert.match(h.get('web-settings-status').textContent,/사이트 주소/);assert.equal(h.window.MydexWorkbench.canSwitchContext(),false);
  h.get('web-settings-restore').fire('click');await settle();
  assert.equal(h.get('web-allow-writes').checked,false);assert.equal(h.get('web-write-origins').value,'');assert.equal(h.get('web-persist-session').checked,false);assert.equal(h.get('web-headless').checked,true);
});

test('disabling session persistence does not clear stored login data and explicit clear protects unsaved settings',async()=>{
  const saved={enabled:true,browserEnabled:true,provider:'auto',runtimeAvailable:true,persistSession:true};
  const h=await boot({invoke:async method=>['web:status','web:session-clear'].includes(method)?saved:undefined});
  h.get('web-persist-session').checked=false;h.get('web-persist-session').fire('change');
  assert.equal(h.calls.filter(c=>c.method==='web:session-clear').length,0);assert.equal(h.get('web-session-clear').disabled,true);
  h.get('web-session-clear').fire('click');await settle();
  assert.equal(h.calls.filter(c=>c.method==='web:session-clear').length,0);assert.match(h.get('web-settings-status').textContent,/저장/);
  h.get('web-settings-restore').fire('click');await settle();
  h.get('web-session-clear').fire('click');await settle();
  assert.equal(h.calls.filter(c=>c.method==='web:session-clear').length,1);assert.match(h.get('web-settings-status').textContent,/세션을 비웠습니다/);
  assert.equal(h.get('web-persist-session').checked,true);assert.equal(h.calls.filter(c=>c.method==='web:save').length,0);
});

test('login session clear rejects a running agent and reports backend failures without changing preferences',async()=>{
  const h=await boot({invoke:async method=>{
    if(method==='web:status')return {enabled:false,browserEnabled:false,provider:'auto',runtimeAvailable:true,persistSession:true};
    if(method==='web:session-clear')throw Error('세션 파일에 접근할 수 없습니다.');
  }});
  h.event({type:'agents-status',active:1});
  h.get('web-session-clear').fire('click');await settle();
  assert.equal(h.calls.filter(c=>c.method==='web:session-clear').length,0);assert.match(h.get('web-settings-status').textContent,/현재 작업/);
  h.event({type:'agents-status',active:0});
  h.get('web-session-clear').fire('click');await settle();
  assert.equal(h.calls.filter(c=>c.method==='web:session-clear').length,1);assert.match(h.get('web-settings-status').textContent,/세션 파일/);assert.equal(h.get('web-persist-session').checked,true);assert.equal(h.get('web-session-clear').disabled,false);
});

test('settings normalize from save result and unsaved changes block sending',async()=>{
  const h=await boot();h.get('base-url').value='http://localhost:1234/v1';h.get('model-id').value='new-model';
  h.get('prompt').value='hello';h.get('chat-form').fire('submit');await settle();
  assert.equal(h.calls.filter(x=>x.method==='chat:start').length,0);
  assert.match(h.get('settings-status').textContent,/먼저 저장/);
  h.get('settings-form').fire('submit');await settle();
  assert.equal(h.get('base-url').value,'http://127.0.0.1:1234/v1');
  assert.equal(h.get('model-id').value,'new-model');
  assert.match(h.get('settings-status').textContent,/저장했습니다/);
});
test('empty model is allowed for settings/list but blocked for a turn',async()=>{
  const h=await boot({settings:{model:''}});
  h.get('models-button').fire('click');await settle();
  assert.equal(h.get('model-options').children.length,2);
  h.get('prompt').value='hello';h.get('chat-form').fire('submit');await settle();
  assert.equal(h.calls.filter(x=>x.method==='chat:start').length,0);
  assert.match(h.get('settings-status').textContent,/모델 ID/);
});
test('streamed item uses text nodes and completed text does not create duplicate messages',async()=>{
  const h=await boot();h.get('prompt').value='<img src=x onerror=bad()>';h.get('chat-form').fire('submit');await settle();
  h.event({type:'notification',method:'turn/started',params:{threadId:'thread-1',turn:{id:'turn-1'}}});
  h.event({type:'notification',method:'item/started',params:{threadId:'thread-1',item:{id:'item-a',type:'agentMessage',text:''}}});
  const payload='<script>literal only</script> 한글';
  h.event({type:'notification',method:'item/agentMessage/delta',params:{threadId:'thread-1',itemId:'item-a',delta:payload}});
  h.event({type:'notification',method:'item/completed',params:{threadId:'thread-1',item:{id:'item-a',type:'agentMessage',text:payload}}});
  const assistants=h.get('messages').children.filter(x=>x.className==='message message--assistant');
  assert.equal(assistants.length,1);assert.equal(assistants[0].children[1].textContent,payload);
  h.event({type:'notification',method:'turn/completed',params:{threadId:'thread-1',turn:{id:'turn-1',status:'completed'}}});
  assert.equal(h.get('stop-button').disabled,true);
  assert.match(h.get('conversation-status').textContent,/작업이 끝/);
});
test('recoverable tool diagnostics preserve the active turn and do not disconnect the local model',async()=>{const h=await boot();h.get('prompt').value='Run a local task';h.get('chat-form').fire('submit');await settle();h.event({type:'notification',method:'turn/started',params:{threadId:'thread-1',turn:{id:'turn-1'}}});assert.equal(h.get('stop-button').disabled,false);for(const action of ['normalized','native_tool_error','preserved_validated_input']){h.event({type:'tool-diagnostic',action,code:'fixture',arguments:'PRIVATE_UNTRUSTED'});assert.equal(h.get('stop-button').disabled,false);assert(!h.get('conversation-status').textContent.includes('PRIVATE_UNTRUSTED'));assert.equal(h.get('conversation-status').dataset.tone,'neutral');}h.event({type:'notification',method:'turn/completed',params:{threadId:'thread-1',turn:{id:'turn-1',status:'completed'}}});h.get('prompt').value='Continue';h.get('prompt').fire('input');assert.equal(h.get('send-button').disabled,false);});
test('approval response remains explicit and clears only after acknowledgment',async()=>{
  const h=await boot();h.event({type:'approval',id:7,method:'item/commandExecution/requestApproval',params:{command:'git status',cwd:'C:/workspace/sample'}});
  assert.equal(h.get('approvals').hidden,false);const card=h.get('approvals').children[0];
  assert.match(card.children[1].textContent,/git status/);
  card.children[2].children[0].fire('click');await settle();
  const reply=h.calls.find(x=>x.method==='approval:respond');
  assert.equal(reply.params.requestId,7);assert.equal(reply.params.decision,'decline');
  assert.equal(h.get('approvals').hidden,true);
});
test('turn completion arriving before chat send result does not revive running turn',async()=>{
  const h=await boot({invoke:async(method,params,receive)=>{
    if(method==='chat:send'){
      receive()({type:'notification',method:'turn/completed',params:{threadId:'thread-1',turn:{id:'turn-early',status:'completed'}}});
      return {turn:{id:'turn-early'}};
    }
  }});
  h.get('prompt').value='hello';h.get('chat-form').fire('submit');await settle();
  h.get('prompt').value='next';h.get('prompt').fire('input');
  assert.equal(h.get('stop-button').disabled,true);assert.equal(h.get('send-button').disabled,false);
});
test('failed connection is visible and does not claim model capability',async()=>{
  const h=await boot({invoke:async(method)=>method==='connection:test'?{ok:false,message:'서버가 응답하지 않습니다.'}:undefined});
  h.get('test-button').fire('click');await settle();
  assert.equal(h.get('connection-label').textContent,'연결 실패');
  assert.match(h.get('settings-status').textContent,/서버가 응답하지/);
});

function historyFixture(extra={}) {
  const projects=[{id:'p1',name:'첫 프로젝트',path:'C:/workspace/sample'},{id:'p2',name:'다른 프로젝트',path:'C:/workspace/other'}];
  let selected='p1', current='saved-1';
  return async(method,params)=>{
    if(extra[method])return extra[method](params);
    if(method==='projects:list')return {projects,selectedProjectId:selected,selectedThreadId:current};
    if(method==='projects:select'){const project=projects.find(item=>item.path===params.path)||projects[1];selected=project.id;current=project.id==='p1'?'saved-1':null;return project;}
    if(method==='chats:list')return {chats:params.projectId==='p1'?[{id:'saved-1',projectId:'p1',title:'이전 코드 작업',status:'completed'}]:[]};
    if(method==='chats:recent')return {chats:[{id:'saved-1',projectId:'p1',projectName:'첫 프로젝트',title:'이전 코드 작업',status:'completed'}]};
    if(method==='chats:get')return {project:{id:'p1',name:'첫 프로젝트',path:'C:/workspace/sample',available:true},conversation:{id:'saved-1',title:'이전 코드 작업',status:'completed',messages:[{role:'user',text:'이전 질문'},{role:'assistant',text:'이전 답변 <literal>'}]}};
    if(method==='chat:deselect'){current=null;return {ok:true};}
    if(method==='chat:resume')return {thread:{id:params.threadId},conversation:{id:params.threadId,title:'이전 코드 작업',status:'completed',messages:[{role:'user',text:'이전 질문'},{role:'assistant',text:'이전 답변 <literal>'},{role:'tool',text:'저장된 파일 작업'}]}};
  };
}
test('restart restores selected conversation before allowing a continuation',async()=>{
  const h=await boot({invoke:historyFixture()});
  assert.equal(h.get('project-list').children.length,2);
  assert.equal(h.get('chat-list').children.length,1);
  assert.equal(h.get('chat-title').textContent,'이전 코드 작업');
  const messages=h.get('messages').children.filter(x=>x!==h.get('empty-state'));
  assert.equal(messages.length,3);assert.equal(messages[1].children[1].textContent,'이전 답변 <literal>');
  h.get('prompt').value='계속';h.get('chat-form').fire('submit');await settle();
  assert.equal(h.calls.find(x=>x.method==='chat:send').params.threadId,'saved-1');
  assert.equal(h.calls.filter(x=>x.method==='chat:start').length,0);
});
test('cold launch opens history without activating a saved project or resuming its chat',async()=>{
  const invoke=historyFixture();const h=await boot({activateProject:false,invoke:async(method,params)=>{const value=await invoke(method,params);return value;}});
  assert.equal(h.window.MydexLocal.context().projectId,null);assert.equal(h.window.MydexLocal.context().threadId,null);
  assert.equal(h.get('new-chat-button').disabled,true);assert.equal(h.get('send-button').disabled,true);
  assert.equal(h.calls.some(call=>call.method==='chat:resume'),false);assert.equal(h.calls.some(call=>call.method==='projects:select'),false);
  assert.equal(h.get('chat-list').children.length,1);h.get('chat-list').children[0].children[0].fire('click');await settle();
  assert.equal(h.calls.filter(call=>call.method==='chats:get').length,1);assert.equal(h.calls.some(call=>call.method==='chat:resume'),false);assert.equal(h.window.MydexLocal.context().projectId,null);
});
test('new profile shows the actual folder picker empty state and keeps cancel empty',async()=>{
  const h=await boot({activateProject:false,settings:{workspace:null},invoke:async method=>{
    if(method==='projects:list')return {projects:[],selectedProjectId:null,selectedThreadId:null};
    if(method==='chats:recent')return {chats:[]};if(method==='workspace:pick')return {path:null};
  }});
  assert.equal(h.window.MydexLocal.context().projects.length,0);assert.equal(h.get('empty-title').textContent,'프로젝트 폴더를 추가하세요');
  assert.equal(h.get('empty-add-project').hidden,false);assert.equal(h.get('workspace-caption').textContent,'작업 폴더 미선택');
  h.get('empty-add-project').fire('click');await settle();assert.equal(h.calls.filter(call=>call.method==='workspace:pick').length,1);
  assert.equal(h.calls.filter(call=>call.method==='projects:select').length,0);assert.equal(h.window.MydexLocal.context().projectId,null);
});
test('settings saves omit an unchanged workspace and encode an explicit clear as null',async()=>{
  const fresh=await boot({activateProject:false,settings:{workspace:null}});fresh.get('model-id').value='changed-local-model';fresh.get('settings-form').fire('submit');await settle();
  const initialSave=fresh.calls.find(call=>call.method==='settings:save');assert.equal(Object.hasOwn(initialSave.params,'workspace'),false);
  const existing=await boot({activateProject:false});existing.get('workspace').value='';existing.get('settings-form').fire('submit');await settle();
  const clearSave=existing.calls.find(call=>call.method==='settings:save');assert.equal(clearSave.params.workspace,null);
});
test('global recent, archive filter, and search retain chats from every project',async()=>{
  const a={id:'chat-a',projectId:'p1',projectName:'첫 프로젝트',title:'보관된 항목',archived:true,pinned:true},b={id:'chat-b',projectId:'p2',projectName:'다른 프로젝트',title:'최근 대화',archived:false};
  const h=await boot({activateProject:false,invoke:async(method,params)=>{
    if(method==='projects:list')return {projects:[{id:'p1',name:'첫 프로젝트',path:'C:/one',available:true},{id:'p2',name:'다른 프로젝트',path:'C:/two',available:true}],selectedProjectId:null,selectedThreadId:null};
    if(method==='chats:recent')return {chats:params.includeArchived?[a,b]:[b]};
    if(method==='chats:search')return {chats:[a]};
    if(method==='chats:get')return {project:{id:'p1',name:'첫 프로젝트',path:'C:/one',available:true},conversation:{id:a.id,title:a.title,archived:true,messages:[{role:'assistant',text:'보관된 답변'}]}};
  }});
  assert.equal(h.get('chat-list').children.length,1);assert.equal(h.get('chat-list').children[0].children[0].dataset.threadId,b.id);
  h.get('show-archived').checked=true;h.get('show-archived').fire('change');await settle();assert.equal(h.get('chat-list').children.length,2);
  assert.match(h.get('chat-list').children.find(row=>row.children[0].dataset.threadId===a.id).children[0].children[0].textContent,/보관됨/);
  h.get('chat-search').value='보관';h.get('chat-search').fire('input');await new Promise(resolve=>setTimeout(resolve,220));assert.equal(h.get('chat-list').children.length,1);assert.equal(h.get('chat-list').children[0].children[0].dataset.threadId,a.id);
  h.get('chat-list').children[0].children[0].fire('click');await settle();assert.equal(h.calls.filter(call=>call.method==='chats:get').length,1);assert.equal(h.calls.some(call=>call.method==='chat:resume'),false);assert.match(h.get('messages').textContent,/보관된 답변/);
});
test('offline chat history remains readable through canceled relink and resumes after successful relink',async()=>{
  const project={id:'portable-p',name:'저장소 프로젝트',path:'D:/old/location',available:false},chat={id:'portable-c',projectId:project.id,projectName:project.name,title:'이전 대화',updatedAt:'2026-11-01',archived:true};let linked=false,cancelNext=true,selected=false;
  const h=await boot({activateProject:false,invoke:async(method,params)=>{
    if(method==='projects:list')return {projects:[{...project,available:linked}],selectedProjectId:selected?project.id:null,selectedThreadId:selected?chat.id:null};
    if(method==='chats:list')return {chats:[chat]};if(method==='chats:recent')return {chats:[chat]};
    if(method==='chats:get')return {project:{...project,available:linked},conversation:{...chat,status:'completed',messages:[{role:'user',text:'질문'},{role:'assistant',text:'저장된 답변'}]}};
    if(method==='projects:relink'){if(cancelNext){cancelNext=false;return {canceled:true,projectId:params.projectId};}linked=true;return {canceled:false,projectId:project.id,...project,available:true};}
    if(method==='projects:select'){selected=true;return {...project,available:true};}
    if(method==='chat:resume')return {conversation:{...chat,status:'completed',messages:[{role:'user',text:'질문'},{role:'assistant',text:'저장된 답변'}]}};
  }});
  const record=h.get('chat-list').children[0].children[0];record.fire('click');await settle();
  assert.equal(h.window.MydexLocal.context().projectId,null);assert.equal(h.get('messages').children.some(node=>node.textContent.includes('저장된 답변')),true);
  assert.equal(h.get('history-relink').hidden,false);assert.equal(h.get('history-continue').hidden,true);
  h.get('history-relink').fire('click');await settle();assert.equal(h.window.MydexLocal.context().projectId,null);assert.equal(h.get('messages').children.some(node=>node.textContent.includes('저장된 답변')),true);assert.equal(h.calls.filter(call=>call.method==='projects:select').length,0);
  h.get('history-relink').fire('click');await settle();assert.equal(h.get('history-relink').hidden,true);assert.equal(h.get('history-continue').hidden,false);assert.equal(h.window.MydexLocal.context().projectId,null);
  h.get('history-continue').fire('click');await settle();assert.equal(h.calls.filter(call=>call.method==='projects:select').length,1);assert.equal(h.calls.filter(call=>call.method==='chat:resume').length,1);assert.equal(h.window.MydexLocal.context().projectId,project.id);assert.equal(h.get('messages').children.some(node=>node.textContent.includes('저장된 답변')),true);
});
test('offline history preview supports metadata actions and export without activating project work',async()=>{
  const project={id:'history-project',name:'이전 프로젝트',path:'E:/missing',available:false};let chat={id:'history-chat',projectId:project.id,projectName:project.name,title:'원래 제목',pinned:false,archived:false,status:'completed'};
  const h=await boot({activateProject:false,invoke:async(method,params)=>{
    if(method==='projects:list')return {projects:[project],selectedProjectId:null,selectedThreadId:null};
    if(method==='chats:recent')return {chats:chat.archived?[]:[chat]};
    if(method==='chats:get')return {project,conversation:{...chat,messages:[{role:'user',text:'저장된 질문'},{role:'assistant',text:'저장된 답변'}]}};
    if(method==='chats:rename'){chat={...chat,title:params.title};return {threadId:chat.id,title:chat.title};}
    if(method==='chats:pin'){chat={...chat,pinned:params.pinned};return {threadId:chat.id,pinned:chat.pinned};}
    if(method==='chats:archive'){chat={...chat,archived:params.archived};return {threadId:chat.id,archived:chat.archived};}
    if(method==='chat:export')return {filename:'history.md',content:'# history'};
    if(method==='export:save')return {canceled:true};
  }});
  h.get('chat-list').children[0].children[0].fire('click');await settle();
  assert.equal(h.window.MydexLocal.context().historyPreview,true);assert.equal(h.window.MydexLocal.context().threadId,null);assert.equal(h.window.MydexProduct.getThreadId(),null);
  for(const id of ['chat-rename','chat-pin','chat-archive','chat-export'])assert.equal(h.get(id).disabled,false,id);
  assert.equal(h.get('chat-fork').disabled,true);assert.equal(h.get('chat-compact').disabled,true);assert.equal(h.get('chat-review').disabled,true);
  h.get('chat-rename').fire('click');h.get('chat-action-value').value='새 제목';h.get('chat-action-form').fire('submit');await settle();
  assert.equal(h.get('chat-title').textContent,'새 제목');assert.equal(h.window.MydexLocal.context().historyChat.title,'새 제목');
  h.get('chat-pin').fire('click');await settle();assert.equal(h.window.MydexLocal.context().historyChat.pinned,true);assert.equal(h.get('chat-pin').dataset.active,'true');
  h.get('chat-pin').fire('click');await settle();assert.equal(h.window.MydexLocal.context().historyChat.pinned,false);
  h.get('chat-archive').fire('click');await settle();assert.equal(h.window.MydexLocal.context().historyChat.archived,true);assert.match(h.get('chat-archive').title,/해제/);assert.equal(h.calls.some(call=>call.method==='chat:deselect'),false);
  h.get('chat-archive').fire('click');await settle();assert.equal(h.window.MydexLocal.context().historyChat.archived,false);
  h.get('chat-export').fire('click',{shiftKey:true});await settle();assert.equal(h.calls.findLast(call=>call.method==='chat:export').params.format,'json');
  h.get('model-id').value='new-local-model';h.get('settings-form').fire('submit');await settle();
  assert.equal(h.window.MydexLocal.context().historyPreview,true);assert.equal(h.get('messages').textContent.includes('저장된 답변'),true);
  assert.equal(h.calls.some(call=>call.method==='projects:select'),false);assert.equal(h.calls.some(call=>call.method==='chat:resume'),false);assert.equal(h.calls.filter(call=>call.method==='chats:get').length,1);
});
test('project switching scopes lists while another chat continues generating',async()=>{
  const h=await boot({invoke:historyFixture()});
  h.get('prompt').value='계속';h.get('chat-form').fire('submit');await settle();
  assert.equal(h.get('project-list').children[1].children[0].children[0].disabled,false);
  h.get('project-list').children[1].children[0].children[0].fire('click');await settle();
  assert.equal(h.calls.filter(x=>x.method==='projects:select').length,2);
  assert.equal(h.calls.filter(x=>x.method==='chat:cancel').length,0);
  h.event({type:'notification',method:'turn/completed',params:{threadId:'saved-1',turn:{id:'turn-1',status:'completed'}}});await settle();
  assert.equal(h.calls.findLast(x=>x.method==='projects:select').params.path,'C:/workspace/other');
  assert.equal(h.get('chat-list').children.length,1);
  assert.equal(h.get('project-name').textContent,'다른 프로젝트');
});
test('unavailable saved native session fails visibly and requires explicit new chat',async()=>{
  const h=await boot({invoke:historyFixture({'chat:resume':()=>{throw Error('로컬 세션 파일 없음');}})});
  assert.match(h.get('conversation-status').textContent,/로컬 세션 파일 없음/);
  h.get('prompt').value='이어서';h.get('prompt').fire('input');
  assert.equal(h.get('send-button').disabled,true);
  h.get('chat-form').fire('submit');await settle();
  assert.equal(h.calls.filter(x=>x.method==='chat:send').length,0);
  h.get('new-chat-button').fire('click');await settle();
  assert.equal(h.calls.filter(x=>x.method==='chat:deselect').length,1);
  assert.equal(h.get('send-button').disabled,false);
});
test('question tool requires explicit answers and submits only to the local bridge',async()=>{
  const h=await boot();
  h.event({type:'user-input',id:19,params:{questions:[{id:'color',question:'어떤 색상?',options:[{label:'파랑',description:'파란색'}]}]}});
  const card=h.get('approvals').children[0],field=card.children[1],actions=card.children[2];
  actions.children[1].fire('click');await settle();assert.equal(h.calls.filter(x=>x.method==='input:respond').length,0);
  field.children[1].fire('click');actions.children[1].fire('click');await settle();
  const response=h.calls.find(x=>x.method==='input:respond');assert.equal(response.params.answers.color.answers[0],'파랑');
  assert.equal(h.get('approvals').hidden,true);
});
test('plans and local agent activity are visible while reasoning stays outside the transcript',async()=>{
  const h=await boot();
  h.event({type:'notification',method:'turn/plan/updated',params:{threadId:'t',turnId:'p',plan:[{step:'파일 검토',status:'completed'}]}});
  h.event({type:'notification',method:'item/completed',params:{threadId:'t',item:{id:'agent',type:'collabAgentToolCall',tool:'spawnAgent',status:'completed',agentsStates:{child:{status:'completed'}}}}});
  h.event({type:'notification',method:'item/completed',params:{threadId:'t',item:{id:'hidden',type:'reasoning',content:['HIDDEN_REASONING']}}});
  const visible=h.get('messages').children.filter(x=>x!==h.get('empty-state'));
  assert.equal(visible.length,2);assert.match(visible[0].children[1].textContent,/✓ 파일 검토/);
  assert.match(visible[1].children[1].textContent,/spawnAgent/);
});
test('parent completion preserves child approval and the global stop control',async()=>{
  const h=await boot();h.get('prompt').value='hello';h.get('chat-form').fire('submit');await settle();
  h.event({type:'agents-status',active:1});
  h.event({type:'approval',id:22,method:'item/commandExecution/requestApproval',params:{threadId:'child',command:'fixture command'}});
  h.event({type:'notification',method:'turn/completed',params:{threadId:'thread-1',turn:{id:'turn-1',status:'completed'}}});
  assert.equal(h.get('approvals').children.length,1);assert.equal(h.get('approvals').hidden,false);
  assert.equal(h.get('stop-button').disabled,false);assert.equal(h.get('new-chat-button').disabled,false);
  h.get('stop-button').fire('click');await settle();assert.ok(h.calls.some(x=>x.method==='chat:cancel'));
  h.event({type:'agents-status',active:0});assert.equal(h.get('new-chat-button').disabled,false);
});
test('resolved or interrupted child requests cannot leave an actionable stale card',async()=>{
  const h=await boot();h.get('prompt').value='hello';h.get('chat-form').fire('submit');await settle();
  h.event({type:'user-input',id:31,params:{threadId:'child',questions:[{id:'q',question:'fixture'}]}});
  h.event({type:'notification',method:'serverRequest/resolved',params:{threadId:'child',requestId:'31'}});
  assert.equal(h.get('approvals').hidden,true);
  h.event({type:'approval',id:32,method:'item/commandExecution/requestApproval',params:{threadId:'child',command:'fixture'}});
  h.event({type:'notification',method:'turn/completed',params:{threadId:'child',turn:{status:'interrupted'}}});
  assert.equal(h.get('approvals').hidden,true);
});

function descendants(node){return [node,...node.children.flatMap(descendants)];}
function supportedFixture(methods={}){return historyFixture({'tools:capabilities':()=>({features:{workspace:true,git:true,terminal:true,skills:true,automations:true,fork:true,compact:true,review:true,revertBranch:true},tools:[{name:'local_fs',label:'로컬 파일',description:'프로젝트 안에서 읽고 씁니다.',available:true}]}),'workflows:list':()=>({workflows:[]}),...methods});}

test('safe markdown preserves literal HTML and remote image labels while code copying is explicit',async()=>{
  const h=await boot(),container=new Element();
  h.window.MydexMarkdown.render(container,'## 설명\n\n<script>literal</script>\n\n![remote](https://example.com/p.png)\n\n```js\nconsole.log("한글");\n```');
  const all=descendants(container);
  assert.ok(all.some(n=>n.tagName==='h2'&&n.textContent==='설명'));
  assert.ok(container.textContent.includes('<script>literal</script>'));
  assert.equal(all.filter(n=>n.tagName==='script'||n.tagName==='img').length,0);
  assert.equal(h.clipboard.value,'');
  all.find(n=>n.className==='code-copy').fire('click');await settle();
  assert.equal(h.clipboard.value,'console.log("한글");');
});

test('unsupported capabilities disable native actions and sidebar layout preferences remain local',async()=>{
  const h=await boot();assert.equal(h.get('files-tab').disabled,true);assert.equal(h.get('chat-fork').disabled,true);
  h.get('sidebar-collapse').fire('click');assert.equal(h.get('app-shell').dataset.sidebarCollapsed,'true');assert.equal(h.storage.get('mydex.sidebarCollapsed'),'true');
  h.get('sidebar-show').fire('click');assert.equal(h.get('app-shell').dataset.sidebarCollapsed,'false');
  h.get('sidebar-resizer').fire('keydown',{key:'ArrowRight'});assert.equal(h.get('app-shell').style.values['--mydex-sidebar-width'],'285px');
  h.get('settings-open').fire('click');assert.equal(h.get('settings-panel').open,true);
});

test('file edits use expected hash and block project switching until explicitly saved',async()=>{
  const h=await boot({invoke:supportedFixture({
    'workspace:tree':()=>({path:'',entries:[{name:'sample.txt',path:'sample.txt',type:'file'}]}),
    'workspace:read':()=>({path:'sample.txt',content:'before',hash:'hash-before'}),
    'workspace:write':params=>({path:params.path,content:params.content,hash:'hash-after'}),
  })});
  await h.window.MydexWorkbench.openPanel('files');h.get('file-tree').children[0].fire('click');await settle();
  assert.equal(h.get('file-content').value,'before');h.get('file-content').value='after';h.get('file-content').fire('input');
  h.get('project-list').children[1].children[0].children[0].fire('click');await settle();
  assert.equal(h.calls.filter(c=>c.method==='projects:select').length,1);assert.equal(h.get('file-content').value,'after');
  h.get('file-save').fire('click');await settle();const write=h.calls.find(c=>c.method==='workspace:write');
  assert.equal(write.params.expectedHash,'hash-before');assert.equal(write.params.content,'after');assert.equal(h.get('file-save').disabled,true);
});

test('terminal commands and scheduled workflow settings never execute just by opening a panel',async()=>{
  const h=await boot({invoke:supportedFixture({'terminal:run':()=>({stdout:'fixture output',stderr:'',exitCode:0}),'workflows:save':params=>({id:'w1',...params})})});
  await h.window.MydexWorkbench.openPanel('terminal');assert.equal(h.calls.filter(c=>c.method==='terminal:run').length,0);
  h.get('terminal-command').value='fixture-command';h.get('terminal-form').fire('submit');await settle();
  assert.equal(h.calls.find(c=>c.method==='terminal:run').params.command,'fixture-command');assert.match(h.get('terminal-output').textContent,/fixture output/);
  await h.window.MydexWorkbench.openPanel('automation');h.get('workflow-create').fire('click');
  assert.equal(h.calls.filter(c=>c.method==='workflows:save'||c.method==='workflows:run').length,0);
  h.get('workflow-name').value='직접 저장한 작업';h.get('workflow-prompt').value='프로젝트 상태를 알려주세요.';h.get('workflow-interval').value='3';h.get('workflow-enabled').checked=true;h.get('workflow-form').fire('submit');await settle();
  assert.equal(h.calls.filter(c=>c.method==='workflows:save').length,0);
  h.get('workflow-interval').value='5';h.get('workflow-form').fire('submit');await settle();
  assert.equal(h.calls.find(c=>c.method==='workflows:save').params.enabled,true);assert.equal(h.calls.filter(c=>c.method==='workflows:run').length,0);
});

test('local MCP form responses stay typed and URL elicitation only offers rejection',async()=>{
  const h=await boot();h.event({type:'mcp-input',id:71,params:{mode:'form',message:'로컬 도구 입력',requestedSchema:{type:'object',properties:{count:{type:'integer',title:'개수'},enabled:{type:'boolean',title:'활성'}},required:['count']}}});
  const card=h.get('approvals').children[0];card.children[1].children[1].value='4';card.children[2].children[1].checked=true;
  assert.equal(h.calls.filter(c=>c.method==='elicitation:respond').length,0);
  card.children[3].children[2].fire('click');await settle();const reply=h.calls.find(c=>c.method==='elicitation:respond');assert.equal(reply.params.content.count,4);assert.equal(reply.params.content.enabled,true);
  h.event({type:'mcp-input',id:72,params:{mode:'url',url:'https://example.com'}});
  const urlCard=h.get('approvals').children[0];assert.equal(urlCard.children[2].children.length,1);urlCard.children[2].children[0].fire('click');await settle();
  assert.equal(h.calls.filter(c=>c.method==='elicitation:respond')[1].params.action,'decline');assert.equal(h.get('approvals').hidden,true);
});

test('local image previews use validated data URLs and selected skills are passed only with a submitted request',async()=>{
  const skillPath='C:/workspace/sample/.agents/skills/example/SKILL.md';
  const h=await boot({invoke:supportedFixture({
    'workspace:tree':()=>({path:'',entries:[{name:'preview.png',path:'preview.png',type:'file'}]}),
    'workspace:image':()=>({path:'preview.png',dataUrl:'data:image/png;base64,AA==',mime:'image/png'}),
    'skills:list':()=>({skills:[{id:'s1',name:'예제 스킬',description:'직접 선택한 로컬 지침',path:skillPath}]}),
  })});
  await h.window.MydexWorkbench.openPanel('files');h.get('file-tree').children[0].fire('click');await settle();
  const preview=h.created.find(n=>n.className==='file-image-preview');assert.equal(preview.src,'data:image/png;base64,AA==');assert.equal(h.get('file-content').hidden,true);assert.equal(h.get('file-save').disabled,true);
  await h.window.MydexWorkbench.openPanel('skills');h.get('skills-list').children[0].children[1].fire('click');
  assert.equal(h.calls.filter(c=>c.method==='chat:send').length,0);assert.equal(h.window.MydexWorkbench.selectedSkillPaths()[0],skillPath);
  h.get('prompt').value='선택한 스킬을 사용해 주세요.';h.get('chat-form').fire('submit');await settle();
  assert.equal(h.calls.find(c=>c.method==='chat:send').params.skillPaths[0],skillPath);
});

test('terminal status locks context changes and interrupted child MCP requests are removed',async()=>{
  const h=await boot({invoke:supportedFixture()});h.event({type:'terminal-status',running:true});
  assert.equal(h.get('new-chat-button').disabled,true);h.get('project-list').children[1].children[0].children[0].fire('click');await settle();assert.equal(h.calls.filter(c=>c.method==='projects:select').length,1);
  h.event({type:'terminal-status',running:false});assert.equal(h.get('new-chat-button').disabled,false);
  h.event({type:'mcp-input',id:73,params:{threadId:'child',mode:'form',requestedSchema:{type:'object',properties:{value:{type:'string'}}}}});
  assert.equal(h.get('approvals').hidden,false);h.event({type:'notification',method:'turn/completed',params:{threadId:'child',turn:{status:'interrupted'}}});assert.equal(h.get('approvals').hidden,true);assert.equal(h.get('approvals').children.length,0);
  h.event({type:'feature-error',message:'자동 작업 실패 확인'});assert.match(h.get('conversation-status').textContent,/자동 작업 실패 확인/);
});

test('configured context size is saved and recent-turn usage appears only after a matching native event',async()=>{
  const h=await boot({settings:{contextWindow:32768},invoke:historyFixture()});
  assert.equal(h.get('context-window').value,32768);assert.equal(h.get('token-usage').hidden,true);
  h.event({type:'notification',method:'thread/tokenUsage/updated',params:{threadId:'other-thread',turnId:'x',tokenUsage:{last:{totalTokens:999},modelContextWindow:32768}}});
  assert.equal(h.get('token-usage').hidden,true);
  h.event({type:'notification',method:'thread/tokenUsage/updated',params:{threadId:'saved-1',turnId:'t1',tokenUsage:{last:{totalTokens:125},modelContextWindow:32768}}});
  assert.equal(h.get('token-usage').hidden,false);assert.match(h.get('token-usage').textContent,/최근 턴 토큰 125 \/ 설정 문맥 32,768/);assert.match(h.get('token-usage').title,/정확한 추정값이 아닙니다/);
  h.get('context-window').value='4096';h.get('context-window').fire('input');h.get('settings-form').fire('submit');await settle();
  assert.equal(h.calls.find(c=>c.method==='settings:save').params.contextWindow,4096);assert.equal(h.get('token-usage').hidden,true);
  h.get('context-window').value='1023';h.get('settings-form').fire('submit');await settle();assert.equal(h.calls.filter(c=>c.method==='settings:save').length,1);assert.match(h.get('settings-status').textContent,/문맥 크기/);
});

test('manual workflow execution flushes dirty activity immediately and permits a clean explicit run',async()=>{
  const h=await boot({invoke:supportedFixture({
    'workflows:list':()=>({workflows:[{id:'w1',name:'수동 템플릿',prompt:'프로젝트 상태 확인',intervalMinutes:0,enabled:false}]}),
    'workflows:run':()=>({threadId:'workflow-thread'}),
  })});
  await h.window.MydexWorkbench.openPanel('automation');h.get('prompt').value='아직 보내지 않은 요청';h.get('prompt').fire('input');
  h.get('workflow-list').children[0].children[3].children[0].fire('click');await settle();
  assert.equal(h.calls.filter(c=>c.method==='workflows:run').length,0);assert.equal(h.calls.filter(c=>c.method==='ui:activity').at(-1).params.dirty,true);
  h.get('prompt').value='';h.get('prompt').fire('input');h.get('workflow-list').children[0].children[3].children[0].fire('click');await settle();
  const runIndex=h.calls.findIndex(c=>c.method==='workflows:run');assert.ok(runIndex>0);assert.equal(h.calls[runIndex-1].method,'ui:activity');assert.equal(h.calls[runIndex-1].params.dirty,false);
});

test('before-last-request action opens a separate branch and explains failures without changing the original selection',async()=>{
  const h=await boot({invoke:supportedFixture({'chat:branch-before-last':()=>({thread:{id:'before-last-branch'},conversation:{id:'before-last-branch'}})})});
  const action=h.get('chat-branch-before-last');assert.equal(action.textContent,'마지막 요청 전으로 분기');assert.match(action.title,/현재 대화를 보존/);assert.match(action.title,/파일 변경은 되돌리지 않습니다/);
  action.fire('click');await settle();
  const request=h.calls.find(c=>c.method==='chat:branch-before-last');assert.equal(request.params.threadId,'saved-1');assert.equal(h.window.MydexLocal.context().threadId,'before-last-branch');
  assert.equal(h.calls.some(c=>c.method==='thread/revert'||c.method==='chat:delete'),false);assert.match(h.get('conversation-status').textContent,/원래 대화를 보존/);
  const rejected=await boot({invoke:supportedFixture({'chat:branch-before-last':()=>{throw Error('저장된 사용자 요청의 turn ID가 없어 분기할 수 없습니다.');}})});
  rejected.get('chat-branch-before-last').fire('click');await settle();assert.equal(rejected.window.MydexLocal.context().threadId,'saved-1');assert.match(rejected.get('conversation-status').textContent,/turn ID/);
  const unsupported=await boot();assert.equal(unsupported.get('chat-branch-before-last').disabled,true);unsupported.get('chat-branch-before-last').fire('click');await settle();assert.equal(unsupported.calls.some(c=>c.method==='chat:branch-before-last'),false);
});
test('older stored chats keep full forks but disable paginated-only pruning',async()=>{
  const h=await boot({invoke:supportedFixture({'tools:capabilities':()=>({features:{fork:true,revertBranch:true,revertBranchRequiresHistoryMode:'paginated'},tools:[]})})});
  assert.equal(h.get('chat-fork').disabled,false);assert.equal(h.get('chat-branch-before-last').disabled,true);assert.match(h.get('chat-branch-before-last').title,/이전 저장 방식/);
});
