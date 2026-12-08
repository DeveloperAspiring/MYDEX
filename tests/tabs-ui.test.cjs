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
    if(method==='projects:list')return {projects:[{id:'fixture-project',name:'test',path:'C:/workspace/test',chatCount:messages?1:0}],selectedProjectId:'fixture-project',...(messages?{selectedThreadId:'saved-thread'}:{selectedThreadId:null})};
    if(method==='chats:list')return {chats:[]};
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
  return {get,calls,local:window.MydexLocal,event(value){for(const fn of handlers)fn(value);},messages:()=>get('messages').children.filter(node=>node!==get('empty-state'))};
}

class BrowserElement extends Element{
  constructor(tag,document){super(tag);this.document=document;this.attributes={};}
  setAttribute(name,value){this.attributes[name]=String(value);}getAttribute(name){return this.attributes[name]??null;}removeAttribute(name){delete this.attributes[name];}
  toggleAttribute(name,force){if(force===false)delete this.attributes[name];else this.attributes[name]='';}
  insertBefore(node,reference){node.remove();node.parentNode=this;const at=reference?this.children.indexOf(reference):-1;this.children.splice(at<0?this.children.length:at,0,node);}
  focus(){this.document.activeElement=this;}blur(){if(this.document.activeElement===this)this.document.activeElement=this.document.body;this.fire('blur');}
  querySelector(selector){return selector==='button[type="submit"]'?this.children.find(node=>node.tagName==='button'):null;}
  getBoundingClientRect(){return this.id==='workspace'?{width:1160}:{left:940,top:240,right:1420,bottom:920,width:480,height:680};}
  scrollIntoView(options){this.scrolled=true;this.scrollCalls=(this.scrollCalls||0)+1;this.scrollOptions=options;}
}
const tab=(id,title=id,extra={})=>({id,title,url:'https://example.test/'+id,loading:false,error:null,...extra});
function panelState(revision,tabs=[],active=tabs[0]?.id||null){const current=tabs.find(tab=>tab.id===active);return {revision,tabs,activeTabId:active,maxTabs:8,open:tabs.length>0,visible:tabs.length>0,url:current?.url||'',title:current?.title||'',loading:current?.loading||false,error:current?.error||null,canGoBack:!!current?.canGoBack,canGoForward:!!current?.canGoForward};}
const browserCleanups=[];test.after(()=>{for(const close of browserCleanups)close();});
async function bootBrowser({initial=panelState(0),invoke}={}){
  const document={visibilityState:'visible',listeners:{},addEventListener(name,fn){(this.listeners[name]??=[]).push(fn);}},created=[],calls=[],handlers=[],windowEvents={};
  const elements=new Map([...html.matchAll(/id="([^"]+)"/g)].map(match=>{const element=new BrowserElement('div',document);element.id=match[1];return [match[1],element];}));
  const get=id=>elements.get(id)||created.find(node=>node.id===id);document.body=new BrowserElement('body',document);document.documentElement=new BrowserElement('html',document);document.activeElement=document.body;document.getElementById=get;
  document.createElement=tag=>{const node=new BrowserElement(tag,document);created.push(node);return node;};
  const workspace=new BrowserElement('div',document);workspace.id='workspace';document.querySelector=selector=>selector==='.workspace-content'?workspace:selector==='dialog[open]'&&get('settings-panel').open?get('settings-panel'):null;document.querySelectorAll=()=>[];
  get('workbench-panel').hidden=true;get('browser-address-form').append(document.createElement('button'));
  const receive=value=>{for(const handler of handlers)handler(value);};
  const api={onEvent(fn){handlers.push(fn);return()=>{};},async invoke(method,params){calls.push({method,params});const value=invoke?await invoke(method,params,receive):undefined;return value===undefined?initial:value;}};
  const window={innerWidth:1440,innerHeight:940,mydex:api,addEventListener(name,fn){(windowEvents[name]??=[]).push(fn);}};
  const context=vm.createContext({window,document,URL,console,setTimeout:(fn,ms)=>{const timer=setTimeout(fn,ms);timer.unref();return timer;},clearTimeout,localStorage:{getItem:()=>null,setItem(){}}});
  vm.runInContext(fs.readFileSync(path.join(ui,'browser-panel.js'),'utf8'),context,{filename:'browser-panel.js'});await settle();
  const close=()=>{for(const fn of windowEvents.beforeunload??[])fn();};browserCleanups.push(close);
  return {get,calls,document,window,event:value=>receive({type:'browser-panel-state',...value}),apply:value=>window.MydexBrowserPanel.apply(value),nodes:()=>get('browser-tabs').children,select:id=>get('browser-tabs').children.find(node=>node.dataset.tabId===id)?.children[0],close:id=>get('browser-tabs').children.find(node=>node.dataset.tabId===id)?.children[1]};
}
test('main document network errors show a bounded useful code and never carry into a healthy selected tab',async()=>{
 const h=await bootBrowser({initial:panelState(1,[tab('a'),tab('b')],'a')});const failed={...panelState(2,[tab('a','Failed',{error:'BROWSER_LOAD_FAILED'}),tab('b')],'a'),loadFailure:{code:-105,sourceURL:'https://example.test/a',frame:'main'}};h.event(failed);assert.match(h.get('browser-panel-status').textContent,/-105/);assert.equal(h.get('browser-panel-status').dataset.tone,'error');
 h.event(panelState(3,[tab('a','Failed',{error:'BROWSER_LOAD_FAILED'}),tab('b')],'b'));assert.doesNotMatch(h.get('browser-panel-status').textContent,/-105|BROWSER_LOAD_FAILED/);assert.equal(h.get('browser-panel-status').dataset.tone,'neutral');
});

test('composer uses one visible icon slot through early preparation, actual cancellation and child-only activity',async()=>{
  let releaseStart,releaseCancel;
  const h=await boot({override:async method=>{if(method==='chat:start')return new Promise(resolve=>{releaseStart=resolve;});if(method==='chat:cancel')return new Promise(resolve=>{releaseCancel=resolve;});}});
  assert.equal(h.get('send-button').hidden,false);assert.equal(h.get('stop-button').hidden,true);
  h.get('prompt').value='Prepare work';h.get('chat-form').fire('submit');assert.equal(h.get('send-button').hidden,true);assert.equal(h.get('stop-button').hidden,false);assert.equal(h.get('stop-button').disabled,true);assert.match(h.get('stop-button').ariaLabel,/준비/);await settle();
  releaseStart({thread:{id:'thread-1'}});await settle();assert.equal(h.get('stop-button').disabled,false);h.get('stop-button').fire('click');await settle();assert.equal(h.get('stop-button').disabled,true);assert.equal(h.get('stop-button').hidden,false);assert.equal(h.get('stop-button').ariaLabel,'중단 요청 중');
  assert.equal(JSON.stringify(h.calls.find(call=>call.method==='chat:cancel').params),'{"threadId":"thread-1","turnId":"turn-1"}');h.event({type:'notification',method:'turn/completed',params:{turn:{id:'turn-1',status:'interrupted'}}});releaseCancel({ok:true});await settle();assert.equal(h.get('send-button').hidden,false);assert.equal(h.get('stop-button').hidden,true);
  h.event({type:'agents-status',active:1});assert.equal(h.get('stop-button').hidden,false);assert.equal(h.get('stop-button').disabled,false);h.event({type:'agents-status',active:0});assert.equal(h.get('send-button').hidden,false);h.event({type:'terminal-status',running:true});assert.equal(h.get('stop-button').hidden,true);assert.equal(h.get('send-button').disabled,true);
});

test('composer normal completion and errors restore send, preserve cancellation retry and share circular CSS',async()=>{
  const h=await boot({override:async method=>{if(method==='chat:cancel')throw Error('Retry stop');}});h.get('prompt').value='Run';h.get('chat-form').fire('submit');await settle();h.get('stop-button').fire('click');await settle();assert.equal(h.get('stop-button').hidden,false);assert.equal(h.get('stop-button').disabled,false);
  h.event({type:'notification',method:'turn/completed',params:{turn:{id:'turn-1',status:'completed'}}});assert.equal(h.get('send-button').hidden,false);
  h.get('prompt').value='Again';h.get('chat-form').fire('submit');await settle();h.event({type:'engine-exit',message:'Disconnected'});assert.equal(h.get('send-button').hidden,false);assert.equal(h.get('stop-button').hidden,true);
  assert.match(html,/id="stop-button"[^>]+aria-label="작업 중단"[^>]+hidden/);const css=fs.readFileSync(path.join(ui,'styles.css'),'utf8');assert.match(css,/\.composer-actions #send-button,\.composer-actions #stop-button\{[^}]*width:32px[^}]*height:32px[^}]*border-radius:50%/);
});

test('tab strip renders three safe titles, active ARIA and stable keyed DOM through background updates',async()=>{
  const tabs=[tab('a','A'),tab('b','<img onerror=alert(1)> '+('long '.repeat(60))),tab('c','C')],h=await bootBrowser({initial:panelState(1,tabs,'b')});
  assert.equal(h.nodes().length,3);assert.equal(h.select('b').getAttribute('role'),'tab');assert.equal(h.select('b').getAttribute('aria-selected'),'true');assert.equal(h.select('a').tabIndex,-1);assert.equal(h.get('browser-address').value,'https://example.test/b');assert.match(h.select('b').title,/<img/);assert.equal(h.select('b').children[0].children.length,0);
  const focused=h.select('b');focused.focus();h.event(panelState(2,[tab('a','Updated A'),...tabs.slice(1)],'b'));assert.equal(h.select('b'),focused);assert.equal(h.document.activeElement,focused);assert.equal(h.get('browser-panel-host').getAttribute('aria-labelledby'),focused.id);
});

test('tab selection, addition and close remain available during navigation and late replies cannot steal state or focus',async()=>{
  let current=panelState(1,[tab('a'),tab('b'),tab('c')],'a'),release;
  const h=await bootBrowser({initial:current,invoke:async(method,params)=>{
    if(method==='browser-panel:open')return new Promise(resolve=>{release=resolve;});
    if(method==='browser-panel:tab-select')return current=panelState(3,current.tabs,params.tabId);
    if(method==='browser-panel:tab-new')return current=panelState(4,[...current.tabs,tab('d','새 탭',{url:''})],'d');
    if(method==='browser-panel:tab-close')return current=panelState(5,current.tabs.filter(tab=>tab.id!==params.tabId),'d');
  }});
  h.get('browser-address').value='https://example.test/new-a';h.get('browser-address').fire('input');h.get('browser-address-form').fire('submit');await settle();h.event(panelState(2,[tab('a','Loading A',{loading:true}),tab('b'),tab('c')],'a'));
  assert.equal(h.get('browser-tab-new').disabled,false);h.select('b').fire('click');await settle();assert.equal(h.get('browser-page-title').textContent,'b');h.get('browser-tab-new').fire('click');await settle();assert.equal(h.document.activeElement,h.get('browser-address'));assert.equal(h.get('browser-address').value,'');
  h.close('c').fire('click');await settle();release(panelState(2,[tab('a','Old response'),tab('b'),tab('c')],'a'));await settle();assert.equal(h.get('browser-page-title').textContent,'새 탭');assert.equal(h.get('browser-address').value,'');assert.equal(h.select('d').getAttribute('aria-selected'),'true');assert.equal(h.document.activeElement,h.get('browser-address'));assert.equal(h.nodes().length,3);
  h.event(panelState(6,[tab('a','Background failed',{error:'A error'}),tab('b'),tab('d','새 탭',{url:''})],'d'));assert.doesNotMatch(h.get('browser-panel-status').textContent,/A error/);assert.equal(h.get('browser-address').value,'');
});

test('delayed initial state and unversioned replies cannot replace a newer selection',async()=>{
  let release;const h=await bootBrowser({invoke:async method=>{if(method==='browser-panel:state')return new Promise(resolve=>{release=resolve;});}});
  h.event(panelState(7,[tab('new')],'new'));release(panelState(1,[tab('old')],'old'));await settle();assert.equal(h.get('browser-page-title').textContent,'new');assert.equal(h.apply({open:true,url:'https://old.test',title:'old'}),false);assert.equal(h.get('browser-page-title').textContent,'new');
});

test('address and navigation controls pin the active tab and reject unsafe address schemes',async()=>{
  const active=tab('b','B',{canGoBack:true,canGoForward:true});let current=panelState(1,[tab('a'),active],'b');const h=await bootBrowser({initial:current,invoke:async method=>method==='browser-panel:state'?current:undefined});
  for(const [id,method] of [['browser-back','back'],['browser-forward','forward'],['browser-reload','reload']]){h.get(id).fire('click');await settle();assert.equal(h.calls.find(call=>call.method==='browser-panel:'+method).params.tabId,'b');}
  h.get('browser-address').value='example.test/changed';h.get('browser-address').fire('input');h.get('browser-address-form').fire('submit');await settle();const open=h.calls.find(call=>call.method==='browser-panel:open');assert.equal(JSON.stringify(open.params),'{"url":"https://example.test/changed","newTab":false,"tabId":"b"}');
  const count=h.calls.filter(call=>call.method==='browser-panel:open').length;h.get('browser-address').value='javascript:alert(1)';h.get('browser-address').fire('input');h.get('browser-address-form').fire('submit');await settle();assert.equal(h.calls.filter(call=>call.method==='browser-panel:open').length,count);assert.match(h.get('browser-panel-status').textContent,/http/);
  current=panelState(2,[tab('a'),tab('b','B',{loading:true})],'b');h.event(current);h.get('browser-stop').fire('click');await settle();assert.equal(h.calls.find(call=>call.method==='browser-panel:stop').params.tabId,'b');
});

test('tab cap, blank tabs and last-tab close preserve an accessible empty state and address focus',async()=>{
  let tabs=Array.from({length:8},(_,index)=>tab('t'+index)),revision=1,current=panelState(revision,tabs,'t0');const h=await bootBrowser({initial:current,invoke:async(method,params)=>{
    if(method==='browser-panel:tab-close'){tabs=tabs.filter(tab=>tab.id!==params.tabId);return current=panelState(++revision,tabs,'t0');}
    if(method==='browser-panel:tab-new'){tabs=[...tabs,tab('blank','새 탭',{url:''})];return current=panelState(++revision,tabs,'blank');}
  }});
  assert.equal(h.get('browser-tab-new').disabled,true);assert.match(h.get('browser-tab-new').title,/최대 8개/);h.close('t7').fire('click');await settle();assert.equal(h.get('browser-tab-new').disabled,false);h.get('browser-tab-new').fire('click');await settle();assert.equal(h.nodes().length,8);assert.equal(h.get('browser-address').value,'');assert.equal(h.document.activeElement,h.get('browser-address'));assert.equal(h.get('browser-panel-empty').hidden,false);
  h.event(panelState(++revision,[],null));assert.equal(h.nodes().length,0);assert.equal(h.get('browser-tab-new').disabled,false);assert.equal(h.get('browser-panel-empty').hidden,false);assert.equal(h.get('browser-address').value,'');
});

test('tab keyboard selection, Home/End and Delete use real opaque IDs and retain deterministic focus',async()=>{
  let tabs=[tab('id:a'),tab('id:b'),tab('id:c')],revision=1;const h=await bootBrowser({initial:panelState(revision,tabs,'id:a'),invoke:async(method,params)=>{
    if(method==='browser-panel:tab-select')return panelState(++revision,tabs,params.tabId);
    if(method==='browser-panel:tab-close'){tabs=tabs.filter(tab=>tab.id!==params.tabId);return panelState(++revision,tabs,tabs.at(-1)?.id||null);}
  }});
  h.select('id:a').focus();h.select('id:a').fire('keydown',{key:'ArrowRight'});await settle();assert.equal(h.document.activeElement,h.select('id:b'));assert.equal(h.select('id:b').getAttribute('aria-selected'),'true');h.select('id:b').fire('keydown',{key:'End'});await settle();assert.equal(h.document.activeElement,h.select('id:c'));h.select('id:c').fire('keydown',{key:'Home'});await settle();assert.equal(h.document.activeElement,h.select('id:a'));h.select('id:a').fire('keydown',{key:'Delete'});await settle();assert.equal(h.nodes().length,2);assert.equal(h.document.activeElement,h.select('id:c'));assert.equal(h.calls.find(call=>call.method==='browser-panel:tab-close').params.tabId,'id:a');
});

test('a background navigation rejection does not overwrite another tab status or disable its actions',async()=>{
  let reject;const h=await bootBrowser({initial:panelState(1,[tab('a'),tab('b','B',{canGoBack:true})],'a'),invoke:async(method,params)=>{
    if(method==='browser-panel:open')return new Promise((resolve,fail)=>{reject=fail;});if(method==='browser-panel:tab-select')return panelState(3,[tab('a'),tab('b','B',{canGoBack:true})],params.tabId);
  }});
  h.get('browser-address').value='https://example.test/pending';h.get('browser-address').fire('input');h.get('browser-address-form').fire('submit');await settle();h.select('b').fire('click');await settle();reject(Error('A operation aborted'));await settle();assert.doesNotMatch(h.get('browser-panel-status').textContent,/A operation aborted/);assert.equal(h.get('browser-back').disabled,false);assert.equal(h.select('b').getAttribute('aria-selected'),'true');
});

test('a newer layout revision with unchanged selection does not cancel new-tab address focus',async()=>{
  let release;const h=await bootBrowser({initial:panelState(1,[tab('a')],'a'),invoke:async method=>method==='browser-panel:tab-new'?new Promise(resolve=>{release=resolve;}):undefined});
  h.get('browser-tab-new').fire('click');await settle();const tabs=[tab('a'),tab('b','새 탭',{url:''})];h.event(panelState(4,tabs,'b'));release(panelState(3,tabs,'b'));await settle();assert.equal(h.document.activeElement,h.get('browser-address'));assert.equal(h.get('browser-address').value,'');assert.equal(h.select('b').getAttribute('aria-selected'),'true');
});

test('native browser_tabs has a clear tool/approval label while unknown tools retain generic handling',async()=>{
  const h=await boot();h.event({type:'notification',method:'item/completed',params:{item:{type:'mcpToolCall',id:'tabs-result',server:'mydex_web',tool:'browser_tabs',status:'completed',result:{content:[{type:'text',text:JSON.stringify({tabs:[{id:'a',title:'First'},{id:'b',title:'Selected'}],activeTabId:'b'})}]}}}});
  assert.match(h.messages()[0].textContent,/브라우저 탭 관리 · 완료/);assert.match(h.messages()[0].textContent,/브라우저 탭 2개 · 선택: Selected/);
  h.event({type:'mcp-input',method:'mcpServer/elicitation/request',id:'approval-tabs',executionPermission:{eligible:true,threadId:'saved-thread'},params:{serverName:'mydex_web',mode:'form',message:'Allow the mydex_web MCP server to run tool "browser_tabs"?',requestedSchema:{type:'object',properties:{}}}});assert.match(h.get('approvals').textContent,/웹 도구 실행 승인 · 브라우저 탭 관리/);assert.match(h.get('approvals').textContent,/이 채팅에서 모두 허용/);assert.equal(h.calls.filter(call=>call.method==='elicitation:respond').length,0);
});

test('an old failed tab command cannot replace the status of a later successful tab selection',async()=>{
  let fail;const h=await bootBrowser({initial:panelState(1,[tab('a'),tab('b')],'a'),invoke:async(method,params)=>{if(method==='browser-panel:tab-select'&&params.tabId==='a')return new Promise((resolve,reject)=>{fail=reject;});if(method==='browser-panel:tab-select')return panelState(3,[tab('a'),tab('b')],params.tabId);}});
  h.select('a').fire('click');await settle();h.select('b').fire('click');await settle();const status=h.get('browser-panel-status').textContent;fail(Error('Old select failed'));await settle();assert.equal(h.get('browser-panel-status').textContent,status);assert.equal(h.select('b').getAttribute('aria-selected'),'true');
});

test('model selection reveals the active overflow tab once without taking focus or overriding manual same-tab scrolling',async()=>{
  let tabs=[tab('a'),tab('b'),tab('c')];const h=await bootBrowser({initial:panelState(1,tabs,'a')});const focus=h.document.activeElement;
  tabs=[...tabs,tab('fourth')];h.event(panelState(2,tabs,'fourth'));const selected=h.nodes().find(node=>node.dataset.tabId==='fourth');assert.equal(selected.scrollCalls,1);assert.equal(JSON.stringify(selected.scrollOptions),'{"block":"nearest","inline":"nearest"}');assert.equal(h.document.activeElement,focus);
  h.get('browser-tabs').scrollLeft=0;h.event(panelState(3,tabs.map(value=>value.id==='fourth'?{...value,title:'New title',loading:true}:value),'fourth'));h.event(panelState(4,tabs,'fourth'));h.event(panelState(4,tabs,'fourth'));h.event(panelState(1,tabs,'a'));
  assert.equal(selected.scrollCalls,1);assert.equal(h.get('browser-tabs').scrollLeft,0);assert.equal(h.document.activeElement,focus);
});

test('plus, keyboard and close reveal each changed selection once while retaining their intended focus',async()=>{
  let tabs=[tab('a'),tab('b'),tab('c')],revision=1;const h=await bootBrowser({initial:panelState(revision,tabs,'a'),invoke:async(method,params)=>{
    if(method==='browser-panel:tab-new'){tabs=[...tabs,tab('new','새 탭',{url:''})];return panelState(++revision,tabs,'new');}
    if(method==='browser-panel:tab-select')return panelState(++revision,tabs,params.tabId);
    if(method==='browser-panel:tab-close'){tabs=tabs.filter(value=>value.id!==params.tabId);return panelState(++revision,tabs,'b');}
  }});
  h.get('browser-tab-new').fire('click');await settle();assert.equal(h.nodes().find(node=>node.dataset.tabId==='new').scrollCalls,1);assert.equal(h.document.activeElement,h.get('browser-address'));
  h.select('new').focus();h.select('new').fire('keydown',{key:'ArrowRight'});await settle();assert.equal(h.nodes().find(node=>node.dataset.tabId==='a').scrollCalls,2);assert.equal(h.document.activeElement,h.select('a'));
  h.close('a').focus();h.close('a').fire('click');await settle();assert.equal(h.nodes().find(node=>node.dataset.tabId==='b').scrollCalls,1);assert.equal(h.document.activeElement,h.select('b'));
});

test('a selection changed while the panel is hidden is revealed on show, without repeated resizing or focus changes',async()=>{
  const h=await bootBrowser({initial:panelState(1,[tab('a')],'a')});h.window.MydexBrowserPanel.hide();const focus=h.document.activeElement;
  h.event(panelState(2,[tab('a'),tab('hidden-new')],'hidden-new'));const selected=h.nodes().find(node=>node.dataset.tabId==='hidden-new');assert.equal(selected.scrollCalls,undefined);
  h.window.MydexBrowserPanel.show({focus:false});assert.equal(selected.scrollCalls,1);assert.equal(h.document.activeElement,focus);h.window.MydexBrowserPanel.apply(panelState(3,[tab('a'),tab('hidden-new')],'hidden-new'));h.window.MydexBrowserPanel.show({focus:false});assert.equal(selected.scrollCalls,1);
});

test('modal and document hiding defer active-tab reveal until layout can show the selected tab',async()=>{
  const h=await bootBrowser({initial:panelState(1,[tab('a')],'a')});const focus=h.document.activeElement;h.get('settings-panel').open=true;
  h.event(panelState(2,[tab('a'),tab('modal-new')],'modal-new'));const modalTab=h.nodes().find(node=>node.dataset.tabId==='modal-new');await h.window.MydexBrowserPanel.refreshLayout(true);assert.equal(modalTab.scrollCalls,undefined);
  h.get('settings-panel').open=false;await h.window.MydexBrowserPanel.refreshLayout(true);assert.equal(modalTab.scrollCalls,1);await h.window.MydexBrowserPanel.refreshLayout(true);assert.equal(modalTab.scrollCalls,1);assert.equal(h.document.activeElement,focus);
  h.document.visibilityState='hidden';h.event(panelState(3,[tab('a'),tab('modal-new'),tab('document-new')],'document-new'));const hiddenTab=h.nodes().find(node=>node.dataset.tabId==='document-new');assert.equal(hiddenTab.scrollCalls,undefined);h.document.visibilityState='visible';await h.window.MydexBrowserPanel.refreshLayout(true);assert.equal(hiddenTab.scrollCalls,1);assert.equal(h.document.activeElement,focus);
});
