'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {NativeBrowserNetwork,NativeNetworkObservation,challengePost,validateNativeUpload}=require('../src/browser-native-network.cjs');
const {WebService}=require('../src/web-tools.cjs');
const {loadBrowserDocument,BrowserPage}=require('../src/browser-page.cjs');
const {EventEmitter}=require('node:events');
function fixture(t,{allowBrowserWrites=false,allowedWriteOrigins=[]}={}){const policy=new WebService({enabled:true,browserEnabled:true,allowBrowserWrites,allowedWriteOrigins}),view={webContents:{id:7,isDestroyed:()=>false,getURL:()=> 'https://top.example/verify'}},page={policy,view,closed:false,retiring:false},session={webRequest:{onBeforeRequest(_filter,handler){this.handler=handler;},onBeforeSendHeaders(_filter,handler){this.headersHandler=handler;}},async setProxy(config){this.proxyConfig=config;},async closeAllConnections(){}};let checks=0;policy.checkedUrl=async value=>{checks++;return {url:new URL(value),answer:{address:'93.184.216.34',family:4}};};const network=new NativeBrowserNetwork({session,policy,owner:d=>d.webContentsId===7?{page,view}:null});t.after(async()=>{await network.close();await policy.close();});return {network,policy,view,page,session,checks:()=>checks};}
test('native initialization requires fixed proxy readiness before installing request guards',async t=>{const f=fixture(t);await f.network.start();assert.deepEqual(f.session.proxyConfig,{mode:'fixed_servers',proxyRules:'http://127.0.0.1:'+f.network.proxy.port,proxyBypassRules:'<-loopback>'});assert.equal(typeof f.session.webRequest.handler,'function');const bad=new NativeBrowserNetwork({session:{},policy:f.policy});await assert.rejects(bad.start(),e=>e.code==='BROWSER_NATIVE_PROXY_UNSUPPORTED');await bad.close();});
test('normal writes preserve exact origin consent across top/frame/redirect requests',async t=>{const f=fixture(t,{allowBrowserWrites:true,allowedWriteOrigins:['https://allowed.example']});await f.network.guard({url:'https://allowed.example/submit',method:'POST',webContentsId:7,uploadData:[{bytes:Buffer.from('a=1')}]});assert.equal(f.checks(),1);for(const url of ['https://other.example/redirect','https://allowed.example.evil/','http://allowed.example/'])await assert.rejects(f.network.guard({url,method:'POST',webContentsId:7}),e=>e.code==='BROWSER_WRITE_NOT_ALLOWED');await assert.rejects(f.network.guard({url:'https://allowed.example/',method:'POST',webContentsId:-1}),e=>e.code==='BROWSER_ROUTING_UNAVAILABLE');});
test('challenge compatibility is limited to HTTPS POST and strict current top/exact Cloudflare path',async t=>{const f=fixture(t),post=url=>({url,method:'POST',webContentsId:7,uploadData:[{bytes:Buffer.from('fixture')}]});for(const url of ['https://top.example/cdn-cgi/challenge-platform/x','https://challenges.cloudflare.com/cdn-cgi/challenge-platform/h/g/flow/x'])await f.network.guard(post(url));for(const url of ['https://third.example/cdn-cgi/challenge-platform/x','http://top.example/cdn-cgi/challenge-platform/x','https://challenges.cloudflare.com/submit','https://challenges.cloudflare.com.evil/cdn-cgi/challenge-platform/x','https://top.example/cdn-cgi/challenge-platform/%2f..%2fadmin','https://top.example/cdn-cgi/challenge-platform/%252fadmin','https://top.example/cdn-cgi/challenge-platform/../../admin','https://top.example/cdn-cgi/challenge-platform/%5cadmin'])await assert.rejects(f.network.guard(post(url)),e=>e.code==='BROWSER_WRITE_NOT_ALLOWED');assert.equal(challengePost({url:'https://top.example/cdn-cgi/challenge-platform/a',method:'DELETE'},'https://top.example'),false);assert.equal(challengePost(post('https://challenges.cloudflare.com/cdn-cgi/challenge-platform/x'),'http://top.example'),false);});
test('unowned dedicated worker reads retain project guard while writes/closed members fail closed',async t=>{const f=fixture(t);for(const webContentsId of [-1,undefined])await f.network.guard({url:'https://public.example/worker.js',method:'GET',webContentsId});assert.equal(f.checks(),2);await assert.rejects(f.network.guard({url:'https://public.example/worker.js',method:'POST',webContentsId:-1}),e=>e.code==='BROWSER_ROUTING_UNAVAILABLE');await assert.rejects(f.network.guard({url:'https://public.example/',method:'GET',webContentsId:8}),e=>e.code==='BROWSER_ROUTING_UNAVAILABLE');f.page.retiring=true;await assert.rejects(f.network.guard({url:'https://public.example/',method:'GET',webContentsId:7}),e=>e.code==='BROWSER_ROUTING_UNAVAILABLE');});
test('WebSocket and file destinations remain blocked regardless of owner',async t=>{const f=fixture(t);for(const details of [{url:'wss://public.example/',resourceType:'webSocket'},{url:'https://public.example/',resourceType:'webSocket'},{url:'file:///C:/private.txt'}])await assert.rejects(f.network.guard({...details,method:'GET',webContentsId:7}),e=>e.code==='WEB_BLOCKED_URL');});
test('human verification background posts permit only known reCAPTCHA HTTPS API paths',async t=>{const f=fixture(t),post=url=>({url,method:'POST',webContentsId:7});for(const url of ['https://www.google.com/recaptcha/api2/reload','https://www.recaptcha.net/recaptcha/api2/userverify','https://www.google.com/recaptcha/enterprise/reload'])await f.network.guard(post(url));for(const url of ['https://google.com/recaptcha/api2/reload','https://accounts.google.com/recaptcha/api2/reload','https://www.google.com:444/recaptcha/api2/reload','https://www.google.com/search','https://www.google.com/accounts/submit','https://www.recaptcha.net/recaptcha/api2/%252f..%252fsecret','https://www.google.com/recaptcha/api2/%2fadmin','https://www.google.com/recaptcha/api2/../../accounts/submit'])await assert.rejects(f.network.guard(post(url)),e=>e.code==='BROWSER_WRITE_NOT_ALLOWED');await assert.rejects(f.network.guard({...post('https://www.google.com/recaptcha/api2/reload'),webContentsId:-1}),e=>e.code==='BROWSER_ROUTING_UNAVAILABLE');});
test('browser headers block service worker registration, upgrades and oversized bodies without altering native headers',async t=>{const f=fixture(t);f.network.guardHeaders({requestHeaders:{'Sec-Fetch-Dest':'worker',Cookie:'fixture=keep',Origin:'https://top.example'}});for(const requestHeaders of [{'Service-Worker':'script'},{'Sec-Fetch-Dest':'serviceworker'},{Upgrade:'websocket'},{'Content-Length':String(17*1024*1024)}])assert.throws(()=>f.network.guardHeaders({requestHeaders}),e=>['BROWSER_REQUEST_BLOCKED','WEB_TOO_LARGE'].includes(e.code));});
test('native upload guard bounds byte/blob content and forbids raw local files or unknown bodies',async()=>{const session={getBlobData:async()=>Buffer.alloc(16*1024*1024+128*1024+1)};await validateNativeUpload({uploadData:[{bytes:Buffer.from('name=fixture')}]},session);for(const data of [[{file:'C:/private.txt'}],[{blobUUID:'large'}],[{}],[{bytes:Buffer.alloc(17*1024*1024)}]])await assert.rejects(validateNativeUpload({uploadData:data},session),e=>['BROWSER_UPLOAD_PATH','WEB_TOO_LARGE','BROWSER_REQUEST_BLOCKED'].includes(e.code));});
test('cancellation releases a hung native blob inspection without sending a request',async()=>{const abort=new AbortController(),pending=validateNativeUpload({uploadData:[{blobUUID:'hung'}]},{getBlobData:()=>new Promise(()=>{})},abort.signal);abort.abort();await assert.rejects(pending,/abort/i);});
test('passive network statistics separate unknown body bytes and top/subframe status without body capture',()=>{const n=new NativeNetworkObservation(),policy={};assert.equal(n.snapshot().encodedBytes,null);assert.equal(n.snapshot().bodyBytes,null);n.event('Page.frameNavigated',{frame:{id:'main'}},policy);n.reset();assert.equal(n.mainFrameId,'main');n.event('Network.requestWillBeSent',{requestId:'a',type:'Document',frameId:'main',request:{url:'https://top.example/'}},policy);n.event('Network.responseReceived',{type:'Document',frameId:'sub',response:{url:'https://sub.example/fail',status:500}},policy);assert.equal(policy.lastDocumentResponse,null);n.event('Network.responseReceived',{type:'Document',frameId:'main',response:{url:'https://top.example/',status:200,fromDiskCache:true}},policy);assert.equal(policy.lastDocumentResponse.status,200);n.event('Network.loadingFinished',{requestId:'a',encodedDataLength:123},policy);assert.equal(n.snapshot().encodedBytes,123);assert.equal(n.snapshot().cacheHits,1);assert.equal(n.snapshot().activeObserved,0);assert.equal(n.snapshot().manualResourceLimits,false);const detail=n.frameFailure(-105,'https://sub.example/frame?token=SECRET#fragment',false);assert.deepEqual(detail,{code:-105,sourceURL:'https://sub.example/frame',frame:'subframe'});assert(!JSON.stringify(n.snapshot()).includes('SECRET'));});

test('late HTTP429 response and committed verification DOM recover a rejected navigation promise',async()=>{
 const wc=new EventEmitter(),url='https://www.google.com/sorry/index?fixture=only';let state={url,committed:false,httpStatus:null,failed:false};wc.getURL=()=>url;
 wc.loadURL=()=>{setTimeout(()=>{state={...state,committed:true,httpStatus:429};wc.emit('dom-ready');},40);return Promise.reject(Object.assign(Error('fixture HTTP status'),{code:'ERR_HTTP_RESPONSE_CODE_FAILURE'}));};
 await loadBrowserDocument(wc,url,500,undefined,{getDocumentState:()=>state});assert.equal(state.httpStatus,429);assert.equal(wc.listenerCount('dom-ready'),0);assert.equal(wc.listenerCount('did-start-navigation'),0);
});
test('internal Chromium DNS/TLS/proxy error DOM cannot win the readiness race',async()=>{
 for(const code of ['ERR_NAME_NOT_RESOLVED','ERR_CERT_AUTHORITY_INVALID','ERR_PROXY_CONNECTION_FAILED']){
  const wc=new EventEmitter(),url='https://unavailable.example/',state={url,committed:false,httpStatus:null,failed:false};wc.getURL=()=>url;wc.loadURL=()=>{queueMicrotask(()=>wc.emit('dom-ready'));return new Promise((_,reject)=>setTimeout(()=>{state.failed=true;reject(Object.assign(Error('synthetic transport'),{code}));},15));};
  await assert.rejects(loadBrowserDocument(wc,url,100,undefined,{getDocumentState:()=>state}),e=>e.code===code||e.code==='BROWSER_LOAD_FAILED');assert.equal(wc.listenerCount('dom-ready'),0);
 }
});
test('fulfilled load or DOM-ready without a proven main HTTP response remains a failure',async()=>{
 const wc=new EventEmitter(),url='https://unproven.example/';wc.getURL=()=>url;wc.loadURL=async()=>{queueMicrotask(()=>wc.emit('dom-ready'));};await assert.rejects(loadBrowserDocument(wc,url,60,undefined,{getDocumentState:()=>({url,committed:false,httpStatus:null,failed:false})}),e=>e.code==='BROWSER_LOAD_FAILED');
});
test('new-frame response-before-commit ordering retains HTTP status while unreachable internal frames do not commit',()=>{
 const n=new NativeNetworkObservation(),policy={},url='https://verify.example/response';n.mainFrameId='old';n.event('Network.responseReceived',{type:'Document',frameId:'new',response:{url,status:403}},policy);assert.equal(policy.lastDocumentResponse,undefined);n.event('Page.frameNavigated',{frame:{id:'new',url}},policy);assert.equal(policy.lastDocumentResponse.status,403);assert.equal(n.committedDocument.url,url);
 n.event('Page.frameNavigated',{frame:{id:'new',url:'chrome-error://chromewebdata/',unreachableUrl:url}},policy);assert.equal(n.committedDocument,null);
});
test('verified HTTP403 reaches explicit HTTP error classification instead of generic load failure',async t=>{
 const url='https://response.example/blocked',policy=new WebService({enabled:true,browserEnabled:true}),wc=new EventEmitter();let committed=false;wc.getURL=()=>url;wc.isDestroyed=()=>false;wc.loadURL=()=>{setTimeout(()=>{committed=true;wc.emit('dom-ready');},20);return Promise.reject(Object.assign(Error('status fixture'),{code:'ERR_HTTP_RESPONSE_CODE_FAILURE'}));};
 const page=new BrowserPage({window:{},WebContentsView:null,session:{}});page.policy=policy;page.key='fixture';page.view={webContents:wc};page.documentState=()=>({url,committed,httpStatus:committed?403:null,failed:false});page.ensurePage=page.captureOrigin=page.save=async()=>{};page.applyLayout=()=>{};page.emit=()=>{};policy.page={locator:()=>({evaluate:async()=>({text:'HTTP403 fixture',controls:0})})};policy.checkedUrl=async value=>({url:new URL(value)});policy.browserState=async()=>({sourceURL:url,pageHealth:{state:'http-error',httpStatus:403,isError:true,taskVerified:false}});t.after(()=>policy.close());
 await assert.rejects(page.tool('browser_open',{url}),e=>e.code==='BROWSER_PAGE_HTTP_ERROR'&&e.details.httpStatus===403);
});

test('development reads and WebSockets require a live project tab, top origin and initiating frame', async t => {
  const f = fixture(t);
  const dev = 'http://localhost:8031';
  f.policy.config.devOrigins = [dev];
  f.policy.config.realtimeOrigins = ['ws://localhost:8031'];
  let top = dev;
  f.view.webContents.getURL = () => top;
  const request = {id: 11, method: 'GET', url: dev + '/asset', resourceType: 'xhr',
    webContentsId: 7, frame: {origin: dev}, initiatorOrigin: dev};
  await f.network.guard(request);
  const socket = {...request, id: 12, url: 'ws://localhost:8031/live', resourceType: 'webSocket'};
  await f.network.guard(socket);
  f.network.guardHeaders({...socket, requestHeaders: {Origin: dev, Upgrade: 'websocket'}});
  assert.throws(() => f.network.guardHeaders({...socket, requestHeaders: {Origin: 'null', Upgrade: 'websocket'}}),
    {code: 'BROWSER_REQUEST_BLOCKED'});
  for (const details of [request, socket]) {
    for (const change of [{frame: null}, {frame: {origin: 'null'}}, {frame: {origin: 'https://other.example'}},
      {initiatorOrigin: 'https://other.example'}, {frame: {origin: dev, detached: true}}, {webContentsId: -1}]) {
      await assert.rejects(f.network.guard({...details, ...change}), {code: 'BROWSER_ROUTING_UNAVAILABLE'});
    }
  }
  top = 'https://public.example';
  const publicSource = {frame: {origin: top}, initiatorOrigin: top};
  await assert.rejects(f.network.guard({...request, ...publicSource}), {code: 'WEB_BLOCKED_URL'});
  await assert.rejects(f.network.guard({...socket, ...publicSource}), {code: 'WEB_BLOCKED_URL'});
  assert.equal(f.checks(), 2);
});

test('only an explicit native navigation can start a development document before the frame commits', async t => {
  const f = fixture(t);
  const origin = 'http://localhost:8031';
  f.policy.config.devOrigins = [origin];
  f.page.requestedDevOrigin = origin;
  const request = {id: 10, url: origin + '/', method: 'GET', webContentsId: 7,
    resourceType: 'mainFrame', frame: {origin: 'null'}};
  await f.network.guard(request);
  assert.equal(f.checks(), 1);
  await assert.rejects(f.network.guard({...request, initiatorOrigin: 'https://public.example'}), {code: 'BROWSER_ROUTING_UNAVAILABLE'});
  await assert.rejects(f.network.guard({...request, resourceType: 'xhr'}), {code: 'BROWSER_ROUTING_UNAVAILABLE'});
});
