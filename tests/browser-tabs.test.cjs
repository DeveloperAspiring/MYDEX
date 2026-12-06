'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),vm=require('node:vm'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {EventEmitter}=require('node:events');
const {BrowserPanel}=require('../src/browser-panel.cjs');
const {WebService,toolDefinitions}=require('../src/web-tools.cjs');
const {BrowserPanelBridge,forwardBrowserCall}=require('../src/browser-panel-bridge.cjs');
const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms));
async function until(check){for(let i=0;i<100;i++){if(check())return;await wait(5);}throw Error('Fixture operation did not start.');}
function nativeFixture(){
  let nextId=1;const sessions=new Map(),views=[],pending=new Map(),children=new Set();
  class Input{constructor(){this.id='field';this.tagName='INPUT';this.type='text';this._value='';this.disabled=false;this.readOnly=false;}get value(){return this._value;}set value(value){this._value=value;}getAttribute(name){return name==='type'?this.type:null;}getBoundingClientRect(){return {width:20,height:20};}dispatchEvent(){}}
  function documentFor(wc,url){
    const parsed=new URL(url),input=new Input(),link={id:'next',tagName:'A',href:parsed.protocol==='http:'?parsed.origin+'/next':undefined,innerText:'Next',getAttribute(){return null;},getBoundingClientRect(){return {width:20,height:20};},click(){wc.loadURL(this.href).catch(()=>{});}},body={tagName:'BODY',innerText:url==='about:blank'?'':'Page '+parsed.pathname,children:[input,link],querySelectorAll(){return [input,link];}};input.parentElement=body;link.parentElement=body;
    const store=wc.session.storage.get(parsed.origin)??{};wc.session.storage.set(parsed.origin,store);if(!store.getItem)Object.defineProperties(store,{getItem:{value:name=>store[name]??null},setItem:{value:(name,value)=>{store[name]=String(value);}}});
    const style=()=>({display:'block',visibility:'visible',opacity:'1'}),document={URL:url,querySelectorAll:css=>css==='body'?[body]:css==='#field'?[input]:css==='#next'?[link]:[],querySelector:css=>document.querySelectorAll(css)[0]??null};
    document.defaultView={getComputedStyle:style,NodeFilter:{SHOW_ELEMENT:1},CSS:{escape:x=>x}};document.documentElement=body;
    document.createTreeWalker=root=>{const nodes=[root,...(root.children||[])];let index=0;return {nextNode:()=>nodes[++index]??null};};
    for(const element of [body,input,link]){element.ownerDocument=document;element.nodeType=1;element.isConnected=true;element.querySelector=()=>null;element.closest=()=>null;element.scrollIntoView=()=>{};element.matches=css=>css===':disabled'&&!!element.disabled;}
    return {url,input,link,body,realm:vm.createContext({document,location:parsed,getComputedStyle:style,HTMLInputElement:Input,HTMLTextAreaElement:class{},HTMLSelectElement:class{},Event:class{},CSS:{escape:x=>x},localStorage:store})};
  }
  function sessionFor(partition){if(sessions.has(partition))return sessions.get(partition);const cookies=[],session={storage:new Map(),clearCount:0,handlerCount:0,webRequest:{onBeforeSendHeaders(_filter,handler){session.beforeHeaders=handler;},onBeforeRequest(_filter,handler){session.handlerCount++;session.beforeRequest=handler;}},async setProxy(config){this.proxyConfig=config;},async closeAllConnections(){},setPermissionRequestHandler(){},setPermissionCheckHandler(){},on(){},cookies:{async get(){return cookies;},async set(row){cookies.push({...row,domain:row.domain??new URL(row.url).hostname});}},async clearStorageData(){this.clearCount++;cookies.length=0;this.storage.clear();}};sessions.set(partition,session);return session;}
  class View{
    constructor(options){this.options=options;this.visible=false;const wc=this.webContents=new EventEmitter(),id=nextId++;Object.assign(wc,{id,session:options.webPreferences.session,history:[],index:-1,loading:false,isDestroyed:()=>!!wc.dead,getURL:()=>wc.doc?.url??'about:blank',getTitle:()=>wc.doc?.url==='about:blank'?'':'Page '+new URL(wc.getURL()).pathname,isLoading:()=>wc.loading,setWindowOpenHandler(){},async loadURL(url){
      if(url!=='about:blank'&&!wc.hardened)throw Error('External navigation before CDP hardening');wc.loading=true;wc.emit('did-start-loading');
      if(url.includes('/slow'))await new Promise((resolve,reject)=>pending.set(id,{resolve,reject}));
      if(wc.dead)throw Error('closed');wc.doc=documentFor(wc,url);wc.history.splice(++wc.index);wc.history.push(wc.doc);wc.loading=false;wc.emit('did-navigate',{},wc.getURL(),200,'OK');wc.emit('dom-ready');wc.emit('did-stop-loading');
    },stop(){wc.stops=(wc.stops??0)+1;pending.get(id)?.reject(Error('stopped'));pending.delete(id);wc.loading=false;},close(){wc.stop();wc.dead=true;},destroy(){wc.close();},async executeJavaScript(source){if(wc.dead)throw Error('closed');return vm.runInContext(source,wc.doc.realm);}});
      wc.navigationHistory={canGoBack:()=>wc.index>0,canGoForward:()=>wc.index+1<wc.history.length,goBack(){wc.doc=wc.history[--wc.index];wc.emit('did-navigate',{},wc.getURL(),200,'OK');},goForward(){wc.doc=wc.history[++wc.index];wc.emit('did-navigate',{},wc.getURL(),200,'OK');}};
      wc.debugger=new EventEmitter();Object.assign(wc.debugger,{commands:[],attach(){this.attached=true;},isAttached(){return !!this.attached;},detach(){this.attached=false;this.emit('detach');},async sendCommand(name,args){this.commands.push({name,args});if(name==='Page.addScriptToEvaluateOnNewDocument'){if(wc.hardeningGate)await wc.hardeningGate;wc.hardened=true;}return {};}});views.push(this);
    }
    setVisible(visible){this.visible=visible;}setBounds(bounds){this.bounds=bounds;}
  }
  return {View,sessions,views,pending,session:{fromPartition:sessionFor},window:{contentView:{addChildView:view=>children.add(view),removeChildView:view=>children.delete(view)},getContentBounds:()=>({width:1200,height:800})},children};
}
async function setup(t,{persist=false}={}){
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'mydex-tabs-')),workspace=path.join(root,'workspace');fs.mkdirSync(workspace);const mock=nativeFixture(),events=[],panel=new BrowserPanel({window:mock.window,WebContentsView:mock.View,session:mock.session,onState:s=>events.push(s)});await panel.start();
  const config={enabled:true,browserEnabled:true,workspace,allowLocalOrigins:['http://127.0.0.1:30358'],persistSession:persist,sessionFile:path.join(root,'data','web-sessions','session.json'),protectedUploadRoots:[]};panel.configure(config);await panel.tail;
  t.after(async()=>{await panel.destroy();fs.rmSync(root,{recursive:true,force:true});});return {root,workspace,config,mock,panel,events,url:name=>'http://127.0.0.1:30358/'+name};
}

test('three native tabs preserve real fixture DOM fields and independent back/forward history',async t=>{
  const f=await setup(t),a=await f.panel.tool('browser_open',{url:f.url('a')}),b=await f.panel.tool('browser_open',{url:f.url('b')}),c=await f.panel.tool('browser_open',{url:f.url('c')});assert.equal(new Set([a.tabId,b.tabId,c.tabId]).size,3);
  await f.panel.tool('browser_fill',{tabId:a.tabId,selector:'#field',text:'A form retained'});await f.panel.command('tab-select',{tabId:a.tabId});assert.equal(f.panel.view.webContents.doc.input.value,'A form retained');
  await f.panel.command('open',{url:f.url('a2'),tabId:a.tabId,newTab:false});assert.equal(f.panel.state().tabs.length,3);await f.panel.command('back',{tabId:a.tabId});assert.equal(f.panel.state().url,f.url('a'));assert.equal(f.panel.view.webContents.doc.input.value,'A form retained');
  await f.panel.command('tab-select',{tabId:b.tabId});assert.equal(f.panel.state().url,f.url('b'));assert.equal(f.panel.view.webContents.doc.input.value,'');await f.panel.command('forward',{tabId:a.tabId});assert.equal(f.panel.state().activeTabId,b.tabId);assert.equal(f.panel.state().url,f.url('b'));
});
test('tab selection and background close stay responsive during another tab load; completion never steals selection',async t=>{
  const f=await setup(t),a=await f.panel.tool('browser_open',{url:f.url('a')}),b=await f.panel.tool('browser_open',{url:f.url('b')});await f.panel.command('tab-select',{tabId:a.tabId});const wc=f.panel.view.webContents;
  const pending=f.panel.tool('browser_open',{url:f.url('slow-a'),tabId:a.tabId});await until(()=>f.mock.pending.has(wc.id));const selection=await f.panel.command('tab-select',{tabId:b.tabId});assert.equal(selection.activeTabId,b.tabId);f.mock.pending.get(wc.id).resolve();f.mock.pending.delete(wc.id);const result=await pending;
  assert.equal(result.tabId,a.tabId);assert.equal(result.activeTabId,b.tabId);assert.equal(f.panel.state().url,f.url('b'));
  const third=await f.panel.command('tab-new',{});const id=third.activeTabId;await f.panel.command('tab-select',{tabId:b.tabId});await f.panel.command('tab-close',{tabId:id});assert.equal(f.panel.state().activeTabId,b.tabId);
});
test('same-tab queued read stays pinned while selection changes and cross-tab tools are not globally serialized',async t=>{
  const f=await setup(t),a=await f.panel.tool('browser_open',{url:f.url('a')}),b=await f.panel.tool('browser_open',{url:f.url('b')});await f.panel.command('tab-select',{tabId:a.tabId});const wc=f.panel.view.webContents;
  const loading=f.panel.tool('browser_open',{url:f.url('slow-pinned'),tabId:a.tabId});await until(()=>f.mock.pending.has(wc.id));const read=f.panel.tool('browser_read',{});await f.panel.command('tab-select',{tabId:b.tabId});const independent=await f.panel.tool('browser_read',{tabId:b.tabId});assert.equal(independent.sourceURL,f.url('b'));
  f.mock.pending.get(wc.id).resolve();f.mock.pending.delete(wc.id);await loading;const pinned=await read;assert.equal(pinned.tabId,a.tabId);assert.equal(pinned.sourceURL,f.url('slow-pinned'));assert.equal(pinned.activeTabId,b.tabId);
});
test('close/cancel affects only its captured target and never clears another tab shared login storage',async t=>{
  const f=await setup(t),a=await f.panel.tool('browser_open',{url:f.url('a')}),b=await f.panel.tool('browser_open',{url:f.url('b')}),session=f.panel.view.webContents.session;
  await session.cookies.set({url:f.url('b'),name:'fixture',value:'SHARED_SESSION_FIXTURE',path:'/'});await f.panel.command('tab-select',{tabId:a.tabId});const wc=f.panel.view.webContents,abort=new AbortController();
  const pending=f.panel.tool('browser_open',{url:f.url('slow-abort'),tabId:a.tabId},{signal:abort.signal});await until(()=>f.mock.pending.has(wc.id));await f.panel.command('tab-select',{tabId:b.tabId});abort.abort();await assert.rejects(pending);assert.equal(f.panel.state().activeTabId,b.tabId);assert.equal(f.panel.state().url,f.url('b'));assert.equal(session.clearCount,0);assert.equal((await session.cookies.get()).length,1);
  await f.panel.command('tab-close',{tabId:a.tabId});assert.equal(session.clearCount,0);assert.equal((await session.cookies.get()).length,1);
});
test('first/middle/last close uses deterministic neighbor, empty last close reopens, and max8 cap frees after close',async t=>{
  const f=await setup(t);for(let i=0;i<8;i++)await f.panel.command('tab-new',{});const ids=f.panel.state().tabs.map(x=>x.id);await assert.rejects(f.panel.command('tab-new',{}),e=>e.code==='BROWSER_TAB_LIMIT');assert.equal(f.mock.views.filter(v=>!v.webContents.dead).length,8);
  await f.panel.command('tab-select',{tabId:ids[3]});await f.panel.command('tab-close',{tabId:ids[3]});assert.equal(f.panel.state().activeTabId,ids[4]);await f.panel.command('tab-close',{tabId:ids[0]});assert.equal(f.panel.state().activeTabId,ids[4]);
  const fresh=await f.panel.command('tab-new',{});assert.equal(fresh.tabs.length,7);for(const tab of [...fresh.tabs])await f.panel.command('tab-close',{tabId:tab.id});assert.equal(f.panel.state().activeTabId,null);assert.equal(f.panel.state().open,false);const reopened=await f.panel.command('tab-new',{});assert.equal(reopened.tabs.length,1);assert.ok(!ids.includes(reopened.activeTabId));
});
test('one project session routes tabs and worker reads; unknown tab IDs and ownerless writes deny without replacing handlers',async t=>{
  const f=await setup(t);await f.panel.tool('browser_open',{url:f.url('a')});const a=f.panel.view.webContents;await f.panel.tool('browser_open',{url:f.url('b')});const b=f.panel.view.webContents,session=a.session;assert.equal(session,b.session);assert.equal(session.handlerCount,1);
  const route=details=>new Promise(resolve=>session.beforeRequest({url:f.url('asset'),resourceType:'script',...details},resolve));assert.deepEqual(await route({webContentsId:a.id}),{cancel:false});assert.deepEqual(await route({webContentsId:99999}),{cancel:true});assert.equal(f.panel.project.lastNetworkBlock.code,'BROWSER_ROUTING_UNAVAILABLE');assert.deepEqual(await route({}),{cancel:false});assert.deepEqual(await route({method:'POST'}),{cancel:true});assert.deepEqual(await route({url:'http://127.0.0.1:1/private'}),{cancel:true});
  await f.panel.command('tab-close',{tabId:f.panel.state().tabs[0].id});assert.equal(session.handlerCount,1);assert.deepEqual(await route({webContentsId:b.id}),{cancel:false});assert.deepEqual(await route({webContentsId:a.id}),{cancel:true});
});
test('layout/hide keeps only active native view visible and never disposes tab DOM; background results respect modal hide',async t=>{
  const f=await setup(t),a=await f.panel.tool('browser_open',{url:f.url('a')}),b=await f.panel.tool('browser_open',{url:f.url('b')});await f.panel.command('layout',{visible:true,bounds:{x:500,y:100,width:500,height:600}});assert.equal(f.mock.views.filter(v=>v.visible).length,1);assert.equal(f.mock.views.find(v=>v.visible).webContents.getURL(),f.url('b'));
  await f.panel.command('hide',{});assert.equal(f.mock.views.filter(v=>v.visible).length,0);await f.panel.tool('browser_open',{url:f.url('a2'),tabId:a.tabId});assert.equal(f.mock.views.filter(v=>v.visible).length,0);assert.equal(f.panel.state().activeTabId,b.tabId);assert.equal(f.mock.views.filter(v=>!v.webContents.dead).length,2);
});
test('project change rotates bridge, aborts old target, resets IDs/storage and rejects late old results',async t=>{
  const f=await setup(t),a=await f.panel.tool('browser_open',{url:f.url('a')}),descriptor=f.panel.bridge.descriptor(),wc=f.panel.view.webContents;const pending=f.panel.tool('browser_open',{url:f.url('slow-reset'),tabId:a.tabId});await until(()=>f.mock.pending.has(wc.id));const other=path.join(f.root,'other');fs.mkdirSync(other);const freshDescriptor=f.panel.configure({...f.config,workspace:other});await assert.rejects(pending);await f.panel.tail;assert.notDeepEqual(freshDescriptor,descriptor);assert.equal(f.panel.state().tabs.length,0);assert.equal(f.panel.origins.size,0);await assert.rejects(forwardBrowserCall(descriptor,'browser_tabs',{}));const newTab=await f.panel.command('tab-new',{});assert.notEqual(newTab.activeTabId,a.tabId);await assert.rejects(f.panel.command('tab-select',{tabId:a.tabId}));
});
test('closing one tab captures its origin storage; full close/session-clear retain bridge but clear only owned session',async t=>{
  const f=await setup(t,{persist:true}),a=await f.panel.tool('browser_open',{url:f.url('a')}),wc=f.panel.view.webContents;await wc.executeJavaScript('localStorage.setItem("proof","CLOSED_TAB_FIXTURE")');const b=await f.panel.tool('browser_open',{url:f.url('b')});await f.panel.command('tab-close',{tabId:a.tabId});const saved=JSON.parse(fs.readFileSync(f.config.sessionFile,'utf8'));assert.equal(saved.origins[0].localStorage.find(x=>x.name==='proof').value,'CLOSED_TAB_FIXTURE');assert.equal(f.panel.state().activeTabId,b.tabId);
  const descriptor=f.panel.bridge.descriptor();await f.panel.tool('browser_session_clear',{});assert.deepEqual(f.panel.bridge.descriptor(),descriptor);assert.equal(f.panel.state().tabs.length,0);assert.equal(fs.existsSync(f.config.sessionFile),false);await f.panel.command('tab-new',{});assert.equal(f.panel.origins.size,0);
});
test('native-only catalog adds exact tab arguments; bridge responses cap complete output and legacy stays single-page',async t=>{
  const legacy=toolDefinitions({enabled:true,browserEnabled:true}),native=toolDefinitions({enabled:true,browserEnabled:true,nativeBrowserBridge:{}});assert.equal(legacy.length,9);assert.equal(native.length,18);assert.ok(!legacy.some(x=>x.name==='browser_tabs'));assert.ok(!legacy.find(x=>x.name==='browser_read').inputSchema.properties.tabId);assert.ok(native.find(x=>x.name==='browser_read').inputSchema.properties.tabId);
  const visual=['browser_screenshot','browser_snapshot','browser_click_at','browser_scroll','browser_hover','browser_drag','browser_press_key','browser_type_text'];
  for(const name of visual){assert.ok(!legacy.some(x=>x.name===name));const tool=native.find(x=>x.name===name);assert.ok(tool,name);assert.ok(tool.inputSchema.properties.tabId,name);if(!['browser_screenshot','browser_snapshot'].includes(name))assert.ok(tool.inputSchema.required.includes('observationId'),name);}
  const bridge=new BrowserPanelBridge({call:async()=>({text:'x'.repeat(60001)})});await bridge.start();t.after(()=>bridge.close());await assert.rejects(forwardBrowserCall(bridge.descriptor(),'browser_tabs',{}),e=>e.code==='WEB_TOO_LARGE');
  const f=await setup(t);for(const args of [{action:'close'},{action:'select'},{action:null},{action:'list',tabId:'../bad'}])await assert.rejects(f.panel.tool('browser_tabs',args));await assert.rejects(f.panel.command('tab-new',{url:'about:blank'}));await assert.rejects(f.panel.command('open',{url:'about:blank'}));assert.ok(f.panel.state().tabs.length<=1);
});
test('helper native forwarding is concurrent so queued browser_tabs can select during a pending page read',async t=>{
  let finish,entered;const start=new Promise(r=>entered=r),bridge=new BrowserPanelBridge({call:async name=>{if(name==='browser_read'){entered();await new Promise(r=>finish=r);return {text:'read'};}return {tabs:[],activeTabId:null};}});await bridge.start();t.after(()=>bridge.close());const s=new WebService({enabled:true,browserEnabled:true,nativeBrowserBridge:bridge.descriptor()});t.after(()=>s.close());const read=s.call('browser_read',{});await start;const list=await s.call('browser_tabs',{});assert.deepEqual(list.tabs,[]);finish();await read;
});

test('native initialization barrier prevents a second operation navigating before the proxy and native guards are ready',async t=>{
  const f=await setup(t);let release;const gate=new Promise(r=>release=r),View=f.mock.View;f.panel.View=class extends View{constructor(options){super(options);this.webContents.hardeningGate=gate;}};
  const blank=f.panel.command('tab-new',{});await until(()=>f.mock.views[0]?.webContents.debugger.commands.some(c=>c.name==='Page.addScriptToEvaluateOnNewDocument'));const id=f.panel.state().activeTabId,open=f.panel.tool('browser_open',{url:f.url('safe'),tabId:id});await wait(15);assert.equal(f.mock.views[0].webContents.getURL(),'about:blank');assert.equal(f.mock.views[0].webContents.hardened,undefined);assert.equal(f.mock.views[0].webContents.session.proxyConfig.mode,'fixed_servers');assert.equal(f.mock.views[0].webContents.session.proxyConfig.proxyBypassRules,'<-loopback>');release();await blank;await open;assert.equal(f.panel.state().url,f.url('safe'));
});

test('retiring tab preserves bounded storage capture, stays within live8 budget, and does not block selection',async t=>{
  const f=await setup(t);await f.panel.tool('browser_open',{url:f.url('a')});const a=f.panel.state().activeTabId,wc=f.panel.view.webContents;for(let i=0;i<7;i++)await f.panel.command('tab-new',{});let release;const original=wc.executeJavaScript;wc.executeJavaScript=source=>source.includes('Object.keys(localStorage)')?new Promise(r=>release=r):original(source);
  const closing=f.panel.command('tab-close',{tabId:a});await until(()=>!!release);assert.equal(f.panel.state().tabs.length,7);await assert.rejects(f.panel.command('tab-new',{}),e=>e.code==='BROWSER_TAB_LIMIT');const other=f.panel.state().tabs[0].id;await f.panel.command('tab-select',{tabId:other});assert.equal(f.panel.state().activeTabId,other);release([]);await closing;await f.panel.command('tab-new',{});assert.equal(f.mock.views.filter(v=>!v.webContents.dead).length,8);
});

test('background renderer crash is isolated and metadata redacts shared secrets without corrupting opaque tab IDs',async t=>{
  const f=await setup(t),a=await f.panel.tool('browser_open',{url:f.url('a')}),aPage=f.panel.tabs.get(a.tabId),b=await f.panel.tool('browser_open',{url:f.url('b')}),bPage=f.panel.tabs.get(b.tabId);f.panel.project.sensitiveValues.add('tab');f.panel.project.sensitiveValues.add('PRIVATE_COOKIE_FIXTURE');bPage.view.webContents.getTitle=()=> 'Title PRIVATE_COOKIE_FIXTURE';const listed=await f.panel.tool('browser_tabs',{});assert.equal(listed.activeTabId,b.tabId);assert.equal(listed.tabs[1].id,b.tabId);assert.ok(!JSON.stringify(listed).includes('PRIVATE_COOKIE_FIXTURE'));
  aPage.view.webContents.emit('render-process-gone');await until(()=>!aPage.view);assert.equal(f.panel.state().activeTabId,b.tabId);assert.equal(f.panel.state().url,f.url('b'));assert.equal(f.panel.state().tabs[0].error,'BROWSER_RENDERER_EXITED');assert.equal(bPage.policy.lifecycle.signal.aborted,false);
});
