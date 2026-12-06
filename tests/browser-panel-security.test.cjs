'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),http=require('node:http');
const {BrowserPanelBridge,bridgeConfig,forwardBrowserCall}=require('../src/browser-panel-bridge.cjs');
const {BrowserPanel,selector}=require('../src/browser-panel.cjs');
const {EventEmitter}=require('node:events');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const runtimeModules=path.join(process.env.MYDEX_WEB_RUNTIME_DIR||path.resolve(__dirname,'../.build/inputs/web'),'node_modules');
const wait=ms=>new Promise(r=>setTimeout(r,ms));
async function withBridge(t,call){const bridge=new BrowserPanelBridge({call});await bridge.start();t.after(()=>bridge.close());return bridge;}
function raw(config,{method='POST',route,headers={},body={name:'browser_read',args:{}}}={}){return new Promise((resolve,reject)=>{const bytes=Buffer.from(typeof body==='string'?body:JSON.stringify(body));const req=http.request(route||config.url,{method,agent:false,headers:{authorization:'Bearer '+config.token,'content-type':'application/json',...headers}},res=>{let output='';res.setEncoding('utf8');res.on('data',c=>output+=c);res.on('error',reject);res.on('end',()=>resolve({status:res.statusCode,value:JSON.parse(output)}));});req.on('error',reject);req.end(bytes);});}

test('native bridge accepts only a token-bound loopback endpoint and fixed browser actions',async t=>{
 let calls=0;const bridge=await withBridge(t,async()=>{calls++;return {text:'owned'};});const config=bridge.descriptor();
 assert.deepEqual(await forwardBrowserCall(config,'browser_read',{}),{text:'owned'});assert.equal(calls,1);
 for(const url of ['http://localhost:1234/browser/'+('a'.repeat(32)),'https://127.0.0.1:1234/browser/'+('a'.repeat(32)),config.url+'?x=1',config.url+'#x',config.url.replace('127.0.0.1','[::1]')])assert.throws(()=>bridgeConfig({...config,url}));
 await assert.rejects(forwardBrowserCall(config,'evaluate',{source:'untrusted()'}),/Unsupported/);assert.equal(calls,1);
});

test('native bridge denies remote-origin, wrong-host, wrong-token, method and arbitrary action requests',async t=>{
 let calls=0;const bridge=await withBridge(t,async()=>{calls++;return {};});const config=bridge.descriptor();
 for(const options of [{headers:{origin:'https://example.invalid'}},{headers:{host:'attacker.invalid'}},{headers:{authorization:'Bearer wrong'}},{method:'GET'},{headers:{'content-type':'text/plain'}},{route:config.url+'/more'}])assert.equal((await raw(config,options)).status,403);
 assert.equal((await raw(config,{body:{name:'evaluate',args:{input:'1'}}})).status,400);
 assert.equal((await raw(config,{body:{name:'browser_read',args:{},extra:true}})).status,400);assert.equal(calls,0);
});

test('native bridge rotation revokes an authenticated request whose body was not yet complete',async t=>{
 let calls=0;const bridge=await withBridge(t,async()=>{calls++;return {};});const config=bridge.descriptor();
 const settled=new Promise((resolve,reject)=>{const req=http.request(config.url,{method:'POST',agent:false,headers:{authorization:'Bearer '+config.token,'content-type':'application/json'}},res=>{res.resume();res.on('end',()=>resolve({status:res.statusCode}));});req.on('error',error=>resolve({error:error.code}));req.write('{"name":"browser_read",');req.flushHeaders();req.on('socket',socket=>socket.on('connect',async()=>{await wait(25);bridge.rotate();req.end('"args":{}}');}));});
 const result=await settled;assert.equal(calls,0);assert(result.status===403||result.error,'Old project credential must never dispatch on the new project.');
 assert.equal((await raw(config)).status,403);assert.deepEqual(await forwardBrowserCall(bridge.descriptor(),'browser_read',{}),{});assert.equal(calls,1);
});

test('native bridge caps chunked bodies and redacts action failure details',async t=>{
 let calls=0;const bridge=await withBridge(t,async()=>{calls++;throw Object.assign(Error('SECRET_PRIVATE_PAGE'),{code:'TEST_FAILURE'});});const config=bridge.descriptor();
 assert.equal((await raw(config,{body:'x'.repeat(33*1024)})).status,413);assert.equal(calls,0);
 const failed=await raw(config);assert.equal(failed.status,400);assert.equal(failed.value.error.code,'BROWSER_BRIDGE');assert(!JSON.stringify(failed).includes('SECRET_PRIVATE_PAGE'));assert.equal(calls,1);
});

test('aborting a bridge client cancels its pending native browser action',async t=>{
 let entered;const entry=new Promise(r=>entered=r);let cancelled=false;
 const bridge=await withBridge(t,(_name,_args,{signal})=>new Promise(resolve=>{entered();signal.addEventListener('abort',()=>{cancelled=true;resolve({cancelled:true});},{once:true});}));
 const abort=new AbortController(),pending=forwardBrowserCall(bridge.descriptor(),'browser_read',{},abort.signal);await entry;abort.abort();await assert.rejects(pending);for(let i=0;i<10&&!cancelled;i++)await wait(5);assert.equal(cancelled,true);
});

test('native request body preserves binary entries and rejects missing or ambiguous multipart bytes',()=>{
 const panel=Object.create(BrowserPanel.prototype),bytes=Buffer.from([0,255,13,10,240,159,153,130]);
 assert.deepEqual(panel.requestBody({method:'POST',postDataEntries:[{bytes:bytes.toString('base64')}]}),bytes);
 assert.deepEqual(panel.requestBody({method:'POST',postData:'a=%ED%95%9C%EA%B8%80'}),Buffer.from('a=%ED%95%9C%EA%B8%80'));
 assert.equal(panel.requestBody({method:'GET'}),undefined);
 for(const request of [{method:'POST',hasPostData:true},{method:'POST',postDataEntries:[{}]},{method:'POST',postData:'partial',headers:{'Content-Type':'multipart/form-data; boundary=x'}},{method:'POST',postDataEntries:[{bytes:Buffer.alloc(17*1024*1024).toString('base64')}]}])assert.throws(()=>panel.requestBody(request));
});

test('native panel requires complete finite bounds and clamps the child view inside its window',()=>{
 const panel=Object.create(BrowserPanel.prototype);panel.window={getContentBounds:()=>({width:1000,height:700})};panel.emit=()=>panel.bounds;panel.applyLayout=()=>{};
 for(const bounds of [{},{x:0,y:0,width:400},{x:0,y:0,width:400,height:Infinity},{x:0,y:0,width:400,height:300,extra:1}])assert.throws(()=>panel.layout({visible:true,bounds}));
 assert.deepEqual(panel.layout({visible:true,bounds:{x:900,y:600,width:700,height:400}}),{x:900,y:600,width:100,height:100});
 for(const css of ['xpath=//input','text=hello','role=button','a >> b','a:has-text("x")','a\n'])assert.throws(()=>selector(css));assert.equal(selector('#search'), '#search');
});

function nativeMock(){
 const commands=[],cookies=[],nativeSession={async setProxy(config){this.proxyConfig=config;},async closeAllConnections(){},setPermissionRequestHandler(){},setPermissionCheckHandler(){},on(){},webRequest:{onBeforeSendHeaders(_filter,handler){nativeSession.beforeHeaders=handler;},onBeforeRequest(_filter,handler){nativeSession.beforeRequest=handler;}},cookies:{async get(){return cookies;},async set(row){cookies.push(row);}},async clearStorageData(){}};
 class View{constructor(options){this.options=options;this.webContents=new EventEmitter();const wc=this.webContents;Object.assign(wc,{id:1,session:nativeSession,url:'about:blank',isDestroyed:()=>!!wc.dead,getURL:()=>wc.url,loadURL:async url=>{wc.url=url;},getTitle:()=> 'Owned',isLoading:()=>false,setWindowOpenHandler(){},stop(){},close(){wc.dead=true;},destroy(){wc.dead=true;},executeJavaScript:async()=>[{name:'proof',value:'PROJECT_A'}]});wc.debugger=new EventEmitter();Object.assign(wc.debugger,{attach(){this.attached=true;},isAttached(){return !!this.attached;},detach(){this.attached=false;this.emit('detach');},async sendCommand(name,params){commands.push({name,params});return {};}});}setBounds(){}setVisible(){}}
 return {View,nativeSession,commands,cookies,window:{contentView:{addChildView(){},removeChildView(){}},getContentBounds:()=>({width:1200,height:800})},sessionApi:{fromPartition:()=>nativeSession}};
}
test('native child-frame load errors stay separate from a main document failure and a later navigation recovers',async t=>{
 const mock=nativeMock(),emitted=[],panel=new BrowserPanel({window:mock.window,WebContentsView:mock.View,session:mock.sessionApi,onState:s=>emitted.push(s)});t.after(()=>panel.destroy());await panel.start();panel.configure({enabled:true,browserEnabled:true,workspace:__dirname});await panel.tail;await panel.ensurePage();const wc=panel.view.webContents,page=panel.activePage();
 wc.emit('did-fail-load',{},-20,'PRIVATE_FRAME_ERROR','https://child.example/frame?token=PRIVATE_QUERY',false);assert.equal(panel.state().error,null);assert.equal(page.networkObservation.snapshot().frameFailures[0].frame,'subframe');assert(!JSON.stringify(page.networkObservation.snapshot()).includes('PRIVATE_'));
 wc.emit('did-fail-load',{},-105,'PRIVATE_MAIN_ERROR','https://main.example/page?token=PRIVATE_QUERY',true);assert.equal(panel.state().error,'BROWSER_LOAD_FAILED');assert.deepEqual(panel.state().loadFailure,{code:-105,sourceURL:'https://main.example/page',frame:'main'});assert(!JSON.stringify(panel.state().loadFailure).includes('PRIVATE_'));
 wc.emit('did-navigate',{},'https://main.example/recovered');assert.equal(panel.state().error,null);assert(!panel.state().loadFailure);assert.equal(emitted.at(-1).error,null);assert(!emitted.at(-1).loadFailure);
});
test('native initialization fails closed when the runtime cannot configure the protected proxy',async t=>{
 const mock=nativeMock();delete mock.nativeSession.setProxy;const panel=new BrowserPanel({window:mock.window,WebContentsView:mock.View,session:mock.sessionApi});t.after(()=>panel.destroy());await panel.start();panel.configure({enabled:true,browserEnabled:true,workspace:__dirname});await panel.tail;await assert.rejects(panel.ensurePage(),e=>e.code==='BROWSER_NATIVE_PROXY_UNSUPPORTED');assert.equal(panel.view,null);
});
async function nativeRequestAllowed(mock,details){return new Promise(resolve=>mock.nativeSession.beforeRequest(details,resolve));}

test('native request guards preserve browser-owned POST dispatch and deny private redirect targets and disabled writes',async t=>{
 let allowedCount=0,blockedCount=0,received,panel;
 const allowed=http.createServer((req,res)=>{allowedCount++;const chunks=[];req.on('data',c=>chunks.push(c));req.on('end',()=>{received=Buffer.concat(chunks);res.setHeader('set-cookie','fixture=COOKIE_FIXTURE_123; HttpOnly; Path=/');res.end('owned');});});
 const blocked=http.createServer((_req,res)=>{blockedCount++;res.end('forbidden');});
 t.after(async()=>{try{await panel?.destroy();}finally{for(const server of [allowed,blocked])server.closeAllConnections?.();await Promise.all([allowed,blocked].map(server=>server.listening?new Promise(r=>server.close(r)):Promise.resolve()));}});
 await Promise.all([new Promise(r=>allowed.listen(0,'127.0.0.1',r)),new Promise(r=>blocked.listen(0,'127.0.0.1',r))]);
 const origin='http://127.0.0.1:'+allowed.address().port,forbidden='http://127.0.0.1:'+blocked.address().port,mock=nativeMock();
 panel=new BrowserPanel({window:mock.window,WebContentsView:mock.View,session:mock.sessionApi});await panel.start();
 const config={enabled:true,browserEnabled:true,workspace:__dirname,runtimeModules,allowLocalOrigins:[origin],allowBrowserWrites:true,allowedWriteOrigins:[origin],protectedUploadRoots:[]};panel.configure(config);await panel.tail;await panel.ensurePage();
 const wc=panel.view.webContents,base={webContentsId:wc.id,resourceType:'xhr'};
 const bytes=Buffer.from([0,255,10,13,42]),accepted=await nativeRequestAllowed(mock,{...base,url:origin+'/post',method:'POST',uploadData:[{bytes}]});assert.equal(accepted.cancel,false);assert.equal(allowedCount,0,'Guard must not replay the browser request through Node');assert.deepEqual(bytes,Buffer.from([0,255,10,13,42]));
 assert.equal((await nativeRequestAllowed(mock,{...base,url:forbidden+'/redirect-target',method:'GET'})).cancel,true);assert.equal(blockedCount,0);
 panel.policy.config.allowBrowserWrites=false;assert.equal((await nativeRequestAllowed(mock,{...base,url:origin+'/post',method:'POST',uploadData:[{bytes:Buffer.from('a=1')}]})).cancel,true);assert.equal(allowedCount,0);
 assert.equal(mock.nativeSession.proxyConfig.mode,'fixed_servers');assert.equal(mock.nativeSession.proxyConfig.proxyBypassRules,'<-loopback>');assert(!mock.nativeSession.proxyConfig.proxyRules.includes('DIRECT'));
 assert.equal(mock.commands.find(c=>c.name==='Network.setBypassServiceWorker').params.bypass,true);assert(!mock.commands.some(c=>c.name==='Network.setCacheDisabled'||c.name.startsWith('Fetch.')));
 wc.debugger.emit('detach');for(let i=0;i<20&&panel.view;i++)await wait(5);assert.equal(panel.view,null);assert(panel.policy.lifecycle.signal.aborted);
});

test('project reconfiguration saves old localStorage only to its own file and starts with an empty new-origin map',async t=>{
 const parent=fs.mkdtempSync(path.join(os.tmpdir(),'mydex-panel-project-')),a=path.join(parent,'a'),b=path.join(parent,'b'),data=path.join(parent,'data','web-sessions');for(const dir of [a,b,data])fs.mkdirSync(dir,{recursive:true});
 const mock=nativeMock(),panel=new BrowserPanel({window:mock.window,WebContentsView:mock.View,session:mock.sessionApi});t.after(async()=>{try{await panel.destroy();}finally{const resolved=path.resolve(parent);assert(resolved.startsWith(path.resolve(os.tmpdir())+path.sep)&&path.basename(resolved).startsWith('mydex-panel-project-'));fs.rmSync(resolved,{recursive:true,force:true});}});await panel.start();
 const common={enabled:true,browserEnabled:true,runtimeModules,persistSession:true,protectedUploadRoots:[]};
 panel.configure({...common,workspace:a,sessionFile:path.join(data,'a.json')});await panel.tail;await panel.ensurePage();await panel.view.webContents.loadURL('https://fixture.invalid/');const oldOrigins=panel.origins,oldPolicy=panel.policy;
 panel.configure({...common,workspace:b,sessionFile:path.join(data,'b.json')});await panel.tail;
 assert.notEqual(panel.origins,oldOrigins);assert.equal(panel.origins.size,0);assert(oldPolicy.closed);
 const saved=JSON.parse(fs.readFileSync(path.join(data,'a.json'),'utf8'));assert.equal(saved.origins[0].localStorage[0].value,'PROJECT_A');assert(!fs.existsSync(path.join(data,'b.json')));
 await panel.ensurePage();assert.equal(panel.origins.size,0);assert.equal(panel.view.options.webPreferences.nodeIntegration,false);assert.equal(panel.view.options.webPreferences.nodeIntegrationInSubFrames,false);assert.equal(panel.view.options.webPreferences.contextIsolation,true);assert.equal(panel.view.options.webPreferences.sandbox,true);assert.equal(panel.view.options.webPreferences.preload,undefined);
});
