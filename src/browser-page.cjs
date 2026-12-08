'use strict';
const crypto=require('node:crypto'),fs=require('node:fs');
const {WebService,toolDefinitions,parseUrl,navigationBudget,recordBrowserBlock,waitForBrowserContent,waitForBrowserTarget}=require('./web-tools.cjs');
const {BrowserPanelBridge}=require('./browser-panel-bridge.cjs');
const {assertBrowserDestination}=require('./browser-diagnostics.cjs');
const {boundBrowserObservation}=require('./browser-observation.cjs');
const {NativeBrowserNetwork,NativeNetworkObservation}=require('./browser-native-network.cjs');
const {BrowserVisualActions,BrowserFrameGuards,VISUAL_ACTIONS}=require('./browser-visual-actions.cjs');
const {BrowserActionDiagnostics}=require('./browser-action-diagnostics.cjs');
function nativeCapabilitySource(allowRealtime) {
  const blocked = ['SharedWorker','WebTransport','RTCPeerConnection','webkitRTCPeerConnection'];
  if (!allowRealtime) blocked.push('WebSocket');
  return `(()=>{const deny=()=>{throw new Error('This browser capability is disabled in Mydex.');};for(const n of ${JSON.stringify(blocked)})try{Object.defineProperty(globalThis,n,{value:deny,writable:false,configurable:false});}catch{}try{if(globalThis.ServiceWorkerContainer)Object.defineProperty(ServiceWorkerContainer.prototype,'register',{value:()=>Promise.reject(Error('Service workers are disabled in Mydex.')),writable:false,configurable:false});}catch{}})();`;
}
const MAX_REQUEST=16*1024*1024+128*1024;
const fail=(message,code='BROWSER_PANEL')=>Object.assign(Error(message),{code});
function bounded(promise,ms=5000){let timer;return Promise.race([promise,new Promise((_,reject)=>{timer=setTimeout(()=>reject(fail('Browser operation timed out.','BROWSER_PANEL_TIMEOUT')),ms);})]).finally(()=>clearTimeout(timer));}
async function loadBrowserDocument(contents,url,timeoutMs,signal,options){
  if(options?.getDocumentState)return loadObservedDocument(contents,url,timeoutMs,signal,options.getDocumentState);
  if(typeof contents.once!=='function')return bounded(contents.loadURL(url),timeoutMs);
  let resolve,reject;const ready=new Promise((yes,no)=>{resolve=yes;reject=no;}),onReady=()=>resolve(),onAbort=()=>reject(signal.reason);
  contents.once('dom-ready',onReady);signal?.addEventListener('abort',onAbort,{once:true});
  try{signal?.throwIfAborted();const loaded=Promise.resolve(contents.loadURL(url));loaded.catch(()=>{});await bounded(Promise.race([ready,loaded]),timeoutMs);}
  finally{contents.removeListener('dom-ready',onReady);signal?.removeEventListener('abort',onAbort);}
}
// Production never accepts DOM-ready from Chromium's internal error document.
async function loadObservedDocument(contents,url,timeoutMs,signal,getState){
  const started=Date.now();let loaded=false,loadError=null,recoveryEnd=null,readyURL=null,timer,finished=false;
  const key=value=>{try{const u=new URL(value);if(!['http:','https:'].includes(u.protocol))return null;u.hash='';return u.href;}catch{return null;}};
  let yes,no;const completed=new Promise((resolve,reject)=>{yes=resolve;no=reject;});
  const probe=()=>{
    if(finished)return;
    try{
      signal?.throwIfAborted();const state=getState();
      if(state.failed)throw loadError||fail('The main document transport failed.','BROWSER_LOAD_FAILED');
      const verified=state.committed&&Number.isInteger(state.httpStatus)&&state.httpStatus>=100&&state.httpStatus<=599&&key(state.url)&&key(state.url)===key(contents.getURL());
      if(verified){recoveryEnd=null;if(loaded||readyURL===key(state.url)){yes();return;}}
      if(Date.now()-started>=timeoutMs||recoveryEnd!==null&&Date.now()>=recoveryEnd)throw loadError||fail('The main document response could not be verified.','BROWSER_LOAD_FAILED');
    }catch(error){no(error);}
  };
  const onReady=()=>{readyURL=key(contents.getURL());probe();},onAbort=()=>no(signal.reason),onStart=(details,_url,inPlace,isMainFrame)=>{const main=typeof details?.isMainFrame==='boolean'?details.isMainFrame:isMainFrame,same=typeof details?.isSameDocument==='boolean'?details.isSameDocument:inPlace;if(main===true&&!same)readyURL=null;};
  contents.on('dom-ready',onReady);contents.on('did-start-navigation',onStart);signal?.addEventListener('abort',onAbort,{once:true});
  try{
    signal?.throwIfAborted();timer=setInterval(probe,20);
    try{Promise.resolve(contents.loadURL(url)).then(()=>{loaded=true;recoveryEnd=Date.now()+Math.min(1500,timeoutMs);probe();},error=>{loadError=error;recoveryEnd=Date.now()+Math.min(1500,timeoutMs);probe();});}catch(error){loadError=error;recoveryEnd=Date.now()+Math.min(1500,timeoutMs);probe();}
    await completed;
  }finally{finished=true;clearInterval(timer);contents.removeListener('dom-ready',onReady);contents.removeListener('did-start-navigation',onStart);signal?.removeEventListener('abort',onAbort);}
}
function selector(value){if(typeof value!=='string'||!value||value.length>512||/[\u0000-\u001f]/.test(value)||/^(?:xpath|text|role|id|data-testid)=|>>|:has-text\(|:text\(/i.test(value))throw fail('Use one CSS selector from fresh browser state.','WEB_INVALID_ARGS');return value;}
function navigationState(contents){const history=contents?.navigationHistory;return {canGoBack:!!(history?.canGoBack?.()??contents?.canGoBack?.()),canGoForward:!!(history?.canGoForward?.()??contents?.canGoForward?.())};}
class BrowserPage{
  constructor({window,WebContentsView,session,onState=()=>{},project}){this.project=project;this.window=window;this.View=WebContentsView;this.sessionApi=session;this.onState=onState;this.tail=Promise.resolve();this.visible=false;this.bounds={x:0,y:0,width:0,height:0};this.origins=project?.origins??new Map();this.bridge=project?null:new BrowserPanelBridge({call:(...args)=>this.tool(...args)});this.closed=false;this.visual=new BrowserVisualActions(this);this.diagnostics=new BrowserActionDiagnostics({redact:value=>this.policy?.redactValue(value)??value});}
  async start(){await this.bridge.start();return this.bridge.descriptor();}
  configure(config){
    if(this.closed)throw fail('Browser panel is closed.');
    const clean={...config,enabled:true,browserEnabled:true,provider:'auto'};delete clean.nativeBrowserBridge;delete clean.documentCollections;delete clean.documentRoot;
    const policy=new WebService(clean),key=crypto.createHash('sha256').update(JSON.stringify(policy.config)).digest('hex');
    if(key===this.key&&!this.policy?.lifecycle.signal.aborted){policy.close().catch(()=>{});return this.bridge.descriptor();}
    if(this.project){this.key=key;this.config=policy.config;this.policy=policy;policy.sensitiveValues=this.project.sensitiveValues;return null;}
    const old=this.policy;this.key=key;this.config=policy.config;this.policy=policy;this.bridge.rotate();old?.lifecycle.abort();
    this.tail=this.tail.catch(()=>{}).then(async()=>{await this.closePage({policy:old,save:true});this.origins=new Map();if(old)await old.close();});this.tail.catch(()=>{});
    return this.bridge.descriptor();
  }
  state(){const wc=this.view?.webContents,raw=wc&&!wc.isDestroyed()?wc.getURL():'';let url='';try{const parsed=new URL(raw);if(['http:','https:'].includes(parsed.protocol)&&!parsed.username&&!parsed.password)url=parsed.href.slice(0,2048);}catch{}
    return {open:!!(wc&&!wc.isDestroyed()),visible:this.visible,url,title:wc&&!wc.isDestroyed()?String(wc.getTitle()||'').slice(0,300):'',loading:!!wc?.isLoading?.(),...navigationState(wc),error:this.error??null,...(this.loadFailure?{loadFailure:this.loadFailure}:{})};}
  emit(){const value=this.state();try{this.onState(value);}catch{}return value;}
  layout({visible,bounds}={}){
    if(typeof visible!=='boolean')throw fail('Panel visibility must be explicit.','WEB_INVALID_ARGS');
    if(bounds){if(typeof bounds!=='object'||Array.isArray(bounds)||Object.keys(bounds).length!==4||['x','y','width','height'].some(k=>!Object.hasOwn(bounds,k)||!Number.isFinite(bounds[k])))throw fail('Invalid browser bounds.','WEB_INVALID_ARGS');const content=this.window.getContentBounds?.()??{width:8192,height:8192};const x=Math.max(0,Math.min(Math.round(bounds.x),content.width)),y=Math.max(0,Math.min(Math.round(bounds.y),content.height));this.bounds={x,y,width:Math.max(0,Math.min(Math.round(bounds.width),content.width-x)),height:Math.max(0,Math.min(Math.round(bounds.height),content.height-y))};}
    this.visible=visible;this.applyLayout();return this.emit();
  }
  applyLayout(){if(!this.view)return;const show=(this.project?this.project.isVisible(this):this.visible)&&this.bounds.width>=100&&this.bounds.height>=100;if(typeof this.view.setVisible==='function')this.view.setVisible(show);this.view.setBounds(show?this.bounds:{x:0,y:0,width:0,height:0});}
  command(action,args={}){
    if(action==='state')return Promise.resolve(this.emit());
    if(action==='layout')return Promise.resolve(this.layout(args));
    if(action==='hide'){this.visible=false;this.applyLayout();return Promise.resolve(this.emit());}
    if(action==='stop'){this.visual?.invalidate();this.view?.webContents.stop();this.policy?.browserBudget?.close();return Promise.resolve(this.emit());}
    const map={open:'browser_open',close:'browser_close'};if(map[action])return this.tool(map[action],args);
    if(!['back','forward','reload','stop'].includes(action))return Promise.reject(fail('Unsupported browser panel action.','WEB_INVALID_ARGS'));
    return this.queue(async()=>{if(!this.view)throw fail('Open a browser page first.','BROWSER_NOT_OPEN');const wc=this.view.webContents;if(action==='stop')wc.stop();else if(action==='reload')wc.reload();else{const nav=wc.navigationHistory??wc,method=action==='back'?'goBack':'goForward',check=action==='back'?'canGoBack':'canGoForward';if(nav[check]())nav[method]();}return this.emit();});
  }
  queue(operation){const key=this.key,next=this.tail.catch(()=>{}).then(()=>{if(this.closed||this.retiring||!this.policy||this.key!==key)throw fail('Browser project changed.','BROWSER_PROJECT_CHANGED');return operation();});this.tail=next.catch(()=>{});return next;}
  ensurePage(){if(this.initializing)return this.initializing;this.initializing=this.initializePage().finally(()=>{this.initializing=null;});return this.initializing;}
  async initializePage(){
    if(this.project){await this.project.ready;if(this.closed||this.project.closed)throw fail('Browser tab is closed.','BROWSER_TAB_CLOSED');}
    if(this.view&&!this.view.webContents.isDestroyed())return;
    if(typeof this.View!=='function'||!this.window.contentView?.addChildView)throw fail('This runtime cannot embed Chromium.','BROWSER_PANEL_UNSUPPORTED');
    const policy=this.policy,partition='mydex-panel-'+crypto.randomBytes(16).toString('hex'),session=this.project?this.project.ensureSession():this.sessionApi.fromPartition(partition,{cache:true}),origins=this.origins;
    if(this.project){await this.project.network.start();}
    else{
      session.setPermissionRequestHandler((_wc,_permission,callback)=>callback(false));session.setPermissionCheckHandler(()=>false);session.on('will-download',event=>event.preventDefault());
      this.nativeNetwork=new NativeBrowserNetwork({session,policy,owner:details=>this.view&&details.webContentsId===this.view.webContents.id?{page:this,view:this.view}:null,onBlocked:detail=>recordBrowserBlock(policy,{code:detail.code},detail.sourceURL,detail.resourceType)});
      await this.nativeNetwork.start();
    }
    if(this.closed||policy.lifecycle.signal.aborted||this.project?.closed)throw fail('Browser project changed.','BROWSER_PROJECT_CHANGED');
    const view=new this.View({webPreferences:{partition,session,nodeIntegration:false,nodeIntegrationInSubFrames:false,contextIsolation:true,sandbox:true,webSecurity:true,allowRunningInsecureContent:false,javascript:true}});this.view=view;this.session=session;this.project?.register(this,view);this.window.contentView.addChildView(view);this.applyLayout();const wc=view.webContents;
    wc.on('console-message',(event,level,message,_line,sourceId)=>{
      if(this.view!==view)return;
      const detail=event?.level!==undefined?event:level&&typeof level==='object'?level:null;
      const raw=detail?.level??level;
      const kind=Number(raw)>=3?'error':Number(raw)===2||raw==='warn'?'warning':String(raw).toLowerCase();
      this.diagnostics.consoleMessage(kind,detail?.message??message,detail?.sourceId??sourceId);
    });
    this.networkObservation=new NativeNetworkObservation();
    wc.on('login',(event,_details,authInfo,callback)=>{const network=this.project?.network??this.nativeNetwork;if(network?.login(authInfo,(...credentials)=>{event.preventDefault();callback(...credentials);}))return;event.preventDefault();callback();});
    if(wc.session!==session){await this.closePage({save:false});throw fail('The browser partition is not isolated.','BROWSER_PANEL_UNSUPPORTED');}
    try{await bounded(wc.loadURL('about:blank'));}catch{await this.closePage({save:false});throw fail('Chromium initialization timed out.','BROWSER_PANEL_UNSUPPORTED');}
    if(this.closed||this.view!==view||policy.lifecycle.signal.aborted||this.project?.closed)throw fail('Browser tab was closed during initialization.','BROWSER_TAB_CLOSED');
    const context={cookies:async(url)=>{const rows=await session.cookies.get(url?{url}:{});return rows.map(c=>this.cookieToState(c));},addCookies:async rows=>{for(const row of rows){const host=row.domain.replace(/^\./,'');const url=`${row.secure?'https':'http'}://${host}${row.path||'/'}`;const cookie={url,name:row.name,value:row.value,path:row.path||'/',secure:!!row.secure,httpOnly:!!row.httpOnly,sameSite:({Strict:'strict',Lax:'Lax',None:'no_restriction'})[row.sameSite]||'lax'};cookie.sameSite=cookie.sameSite.toLowerCase();if(row.domain.startsWith('.'))cookie.domain=row.domain;if(Number.isFinite(row.expires)&&row.expires>=0)cookie.expirationDate=row.expires;await session.cookies.set(cookie);}},storageState:async()=>{await this.captureOrigin(view,origins);return {cookies:await context.cookies(),origins:[...origins.values()]};}};
    if(this.project){context.storageState=async()=>{await this.project.captureOrigins();return {cookies:await context.cookies(),origins:[...origins.values()]};};this.project.context??=context;}
    policy.context=context;navigationBudget(policy);
    policy.page={url:()=>wc.getURL(),title:async()=>wc.getTitle(),isClosed:()=>wc.isDestroyed(),locator:css=>this.locator(css)};
    wc.setWindowOpenHandler(details=>{this.project?.panel?.openPopup?.(this,details);return {action:'deny'};});wc.on('will-attach-webview',event=>event.preventDefault());wc.on('will-navigate',(event,url)=>{try{parseUrl(url);}catch{event.preventDefault();this.error='WEB_BLOCKED_URL';this.emit();}});
    wc.on('before-input-event',(event,input)=>{if(input.type==='keyDown'&&(input.control||input.meta)&&String(input.key).toLowerCase()==='l'){event.preventDefault();try{this.onState({type:'browser-panel-focus-address'});}catch{}}});
    wc.on('will-redirect',(event,url)=>{try{parseUrl(url);}catch{event.preventDefault();}});
    for(const name of ['did-start-loading','did-stop-loading','did-navigate','did-navigate-in-page','page-title-updated'])wc.on(name,()=>{if(this.view===view){if(name==='did-navigate'&&this.error==='BROWSER_LOAD_FAILED'){this.error=null;this.loadFailure=null;}this.emit();if(name==='did-stop-loading')this.save().catch(()=>{});}});
    wc.on('did-start-navigation',(details,_url,inPlace,isMainFrame)=>{const main=typeof details?.isMainFrame==='boolean'?details.isMainFrame:isMainFrame,same=typeof details?.isSameDocument==='boolean'?details.isSameDocument:inPlace;if(this.view===view&&main===true&&!same){this.error=null;this.loadFailure=null;policy.lastDocumentResponse=null;this.networkObservation.reset();this.visual?.invalidate();}});
    wc.on('did-navigate',(_event,url,status)=>{if(this.view===view)this.networkObservation.documentCommitted(url,status,policy);});
    wc.on('did-fail-load',(_event,code,_description,url,isMainFrame)=>{if(this.view===view&&code!==-3){this.networkObservation.frameFailure(code,url,isMainFrame);if(isMainFrame===true){this.error='BROWSER_LOAD_FAILED';this.loadFailure={code,sourceURL:this.networkObservation.frameFailures.at(-1)?.sourceURL??'',frame:'main'};}this.emit();}});
    wc.on('render-process-gone',()=>{if(this.view===view){this.error='BROWSER_RENDERER_EXITED';policy.lifecycle.abort();this.closePage({save:false}).catch(()=>{});}});
    wc.on('dom-ready',()=>{if(this.view===view)this.restoreOrigin().catch(()=>{});});
    if(this.project)await this.project.loadSession(policy,context);else{const saved=policy.loadSession();if(saved){for(const origin of saved.origins)origins.set(origin.origin,origin);await context.addCookies(saved.cookies);}}
    try{
      wc.debugger.attach('1.3');
      this.frameGuards=new BrowserFrameGuards(this,wc,{capabilitySource:nativeCapabilitySource(policy.config.realtimeOrigins.length>0),onFatal:error=>{if(this.view!==view||this.policy!==policy)return;this.error=error.code;policy.lifecycle.abort();wc.stop();this.closePage({save:false}).catch(()=>{});}});
      wc.debugger.on('message',(_event,method,params,sessionId)=>{if(this.view!==view||this.policy!==policy)return;if(this.frameGuards?.handle(method,params,sessionId))return;if(!sessionId){this.networkObservation?.event(method,params,policy);this.diagnostics.event(method,params);}});
      wc.debugger.on('detach',()=>{if(this.view===view){this.error='BROWSER_OBSERVATION_LOST';policy.lifecycle.abort();wc.stop();this.closePage({save:false}).catch(()=>{});}});
      await this.cdp(wc,'Network.enable');
      await this.cdp(wc,'Network.setBypassServiceWorker',{bypass:true});
      await this.cdp(wc,'Network.setBlockedURLs',{urls:[...(policy.config.realtimeOrigins.length?[]:['ws://*','wss://*']),'file://*','ftp://*']});
      await this.cdp(wc,'Page.enable');
      await this.cdp(wc,'Page.setInterceptFileChooserDialog',{enabled:true});
      await this.cdp(wc,'Page.addScriptToEvaluateOnNewDocument',{source:nativeCapabilitySource(policy.config.realtimeOrigins.length>0)});
      await this.frameGuards.start();
      const tree=await this.cdp(wc,'Page.getFrameTree');this.networkObservation.mainFrameId=tree?.frameTree?.frame?.id??null;
    }catch(error){await this.closePage({save:false});throw fail('Native browser policy initialization failed.',error.code||'BROWSER_PANEL_UNSUPPORTED');}
    this.emit();
  }
  documentState(){
    const wc=this.view?.webContents,doc=this.networkObservation?.committedDocument;
    const key=value=>{try{const u=new URL(value);u.hash='';return ['http:','https:'].includes(u.protocol)?u.href:null;}catch{return null;}};
    const url=wc&&!wc.isDestroyed()?wc.getURL():'',response=this.policy?.lastDocumentResponse;
    return {url,committed:!!(doc&&key(doc.url)===key(url)&&key(response?.url)===key(url)),httpStatus:response?.status??null,failed:!!(this.loadFailure&&this.loadFailure.code!==-379)};
  }
  requestBody(request){if(['GET','HEAD'].includes(request.method))return undefined;let body;if(request.postDataEntries?.length){if(request.postDataEntries.length>1024||request.postDataEntries.some(entry=>typeof entry.bytes!=='string'))throw fail('Browser request body is unavailable.','BROWSER_REQUEST_BLOCKED');if(request.postDataEntries.reduce((n,e)=>n+Math.floor(e.bytes.length*3/4),0)>MAX_REQUEST+2048)throw fail('Browser upload exceeds its limit.','WEB_TOO_LARGE');body=Buffer.concat(request.postDataEntries.map(entry=>Buffer.from(entry.bytes,'base64')));}else if(typeof request.postData==='string'){if(Buffer.byteLength(request.postData)>MAX_REQUEST)throw fail('Browser upload exceeds its limit.','WEB_TOO_LARGE');if(Object.entries(request.headers||{}).some(([name,value])=>name.toLowerCase()==='content-type'&&/multipart\/form-data/i.test(value)))throw fail('Complete multipart bytes are unavailable.','BROWSER_REQUEST_BLOCKED');body=Buffer.from(request.postData,'utf8');}else if(request.hasPostData)throw fail('Browser request body is unavailable.','BROWSER_REQUEST_BLOCKED');else body=Buffer.alloc(0);if(body.length>MAX_REQUEST)throw fail('Browser upload exceeds its limit.','WEB_TOO_LARGE');return body;}
  cookieToState(row){return {name:row.name,value:row.value,domain:row.domain,path:row.path||'/',expires:row.session?-1:row.expirationDate??-1,httpOnly:!!row.httpOnly,secure:!!row.secure,sameSite:({strict:'Strict',lax:'Lax',no_restriction:'None'})[row.sameSite]||'Lax'};}
  cdp(contents,method,params={},sessionId){return bounded(contents.debugger.sendCommand(method,params,sessionId)).catch(error=>{const failure=fail('Browser protocol command failed.','BROWSER_CDP_'+method.replace(/[^a-z0-9]/ig,'_').toUpperCase());if(method==='Target.getTargetInfo'&&/^(?:No target with given id found|No target found)(?:\.|$)/i.test(String(error.message||'')))failure.targetGone=true;throw failure;});}
  async captureOrigin(view=this.view,origins=this.origins){
    const wc=view?.webContents;if(!wc||wc.isDestroyed()||!/^https?:/.test(wc.getURL()))return;const origin=new URL(wc.getURL()).origin;
    // getURL() retains the attempted URL on chrome-error:// documents. Check
    // the actual document before touching storage, and never replace a valid
    // snapshot with an empty one when storage is unavailable.
    const entries=await bounded(wc.executeJavaScript(`(()=>{if(!/^https?:/.test(document.URL)||location.origin!==${JSON.stringify(origin)})return null;try{return Object.keys(localStorage).slice(0,512).map(name=>({name,value:localStorage.getItem(name)}));}catch(error){if(error.name==='SecurityError')return null;throw error;}})()`,false));
    if(Array.isArray(entries))origins.set(origin,{origin,localStorage:entries});
  }
  async restoreOrigin(){
    const wc=this.view?.webContents;if(!wc||wc.isDestroyed()||!/^https?:/.test(wc.getURL()))return;const origin=new URL(wc.getURL()).origin,project=this.project;
    if(project?.restoredOrigins.has(origin))return;const entries=this.origins.get(origin)?.localStorage??[];
    const restored=await bounded(wc.executeJavaScript(`(()=>{if(!/^https?:/.test(document.URL)||location.origin!==${JSON.stringify(origin)})return false;try{for(const e of ${JSON.stringify(entries)})localStorage.setItem(e.name,e.value);return true;}catch(error){if(error.name==='SecurityError')return false;throw error;}})()`,false));
    if(restored===true&&this.project===project)project?.restoredOrigins.add(origin);
  }
  async save(){const policy=this.policy;if(this.view&&policy?.context&&!policy.closed)await (this.project?this.project.save():policy.saveSession());}
  async evaluate(source){const wc=this.view?.webContents;if(!wc||wc.isDestroyed())throw fail('Open a browser page first.','BROWSER_NOT_OPEN');return bounded(wc.executeJavaScript(source,true));}
  locator(css){const selected=selector(css),loc={
    count:()=>this.evaluate(`document.querySelectorAll(${JSON.stringify(selected)}).length`),
    getAttribute:name=>this.evaluate(`document.querySelector(${JSON.stringify(selected)})?.getAttribute(${JSON.stringify(name)})`),
    evaluate:(fn,arg)=>this.evaluate(`(${fn.toString()})(document.querySelector(${JSON.stringify(selected)}),${JSON.stringify(arg)})`),
    setInputFiles:payloads=>this.evaluate(`(()=>{const e=document.querySelector(${JSON.stringify(selected)});if(!e||e.type!=='file')throw Error('File input missing');const d=new DataTransfer();for(const p of ${JSON.stringify(payloads.map(p=>({name:p.name,mimeType:p.mimeType,data:p.buffer.toString('base64')})))}){const bytes=Uint8Array.from(atob(p.data),c=>c.charCodeAt(0));d.items.add(new File([bytes],p.name,{type:p.mimeType}));}e.files=d.files;e.dispatchEvent(new Event('input',{bubbles:true}));e.dispatchEvent(new Event('change',{bubbles:true}));})()`),
  };return loc;}
  tool(name,args={},options={}){
    return this.queue(async()=>{
      const policy=this.policy,definition=toolDefinitions({...policy.config,nativeBrowserBridge:{}}).find(t=>t.name===name);
      if(!definition||!name.startsWith('browser_')||!args||typeof args!=='object'||Array.isArray(args)||Object.keys(args).some(k=>!Object.hasOwn(definition.inputSchema.properties,k))||definition.inputSchema.required.some(k=>!Object.hasOwn(args,k)))throw fail('Invalid browser action arguments.','WEB_INVALID_ARGS');
      const active=AbortSignal.any([policy.lifecycle.signal,AbortSignal.timeout(policy.config.timeoutMs),...(options.signal?[options.signal]:[])]);active.throwIfAborted();policy.browserSignal=active;policy.browserUserSignal=options.signal??null;this.error=policy.lastBlocked?.code??null;
      const abort=()=>{if(this.retiring){this.view?.webContents.stop();policy.browserBudget?.close();}else this.closePage({save:false}).catch(()=>{});};active.addEventListener('abort',abort,{once:true});
      try{
        if(['browser_open','browser_click','browser_fill','browser_upload','browser_click_at','browser_press_key','browser_type_text','browser_hover','browser_drag','browser_scroll'].includes(name))this.diagnostics.begin(name);
        if(name==='browser_close'){await this.closePage();return {closed:true};}
        if(name==='browser_session_clear'){await this.closePage({save:false});policy.sessionEpoch++;const file=policy.sessionPath();if(file&&fs.existsSync(file))fs.unlinkSync(file);policy.sensitiveValues.clear();this.origins.clear();return {cleared:true};}
        if(name==='browser_open'){await policy.checkedUrl(args.url,undefined,active,true);await this.ensurePage();await this.captureOrigin();navigationBudget(policy,null,true);this.networkObservation?.reset();policy.lastDocumentResponse=null;this.error=null;this.loadFailure=null;this.visible=true;this.applyLayout();this.emit();this.requestedDevOrigin=new URL(args.url).origin;try{await loadBrowserDocument(this.view.webContents,args.url,policy.config.timeoutMs,active,{getDocumentState:()=>this.documentState()});}catch(error){active.throwIfAborted();throw Object.assign(fail('The main browser document could not be loaded.','BROWSER_LOAD_FAILED'),{details:{...(this.loadFailure??{frame:'main'}),...(Number.isInteger(this.loadFailure?.code)?{networkErrorCode:this.loadFailure.code}:{})}});}finally{this.requestedDevOrigin=null;}}
        else{if(!this.view)throw fail('Open a browser page first.','BROWSER_NOT_OPEN');await policy.checkedUrl(this.view.webContents.getURL(),undefined,active,true);}
        if(VISUAL_ACTIONS.has(name)){await this.frameGuards?.waitReady();const visualResult=await this.visual.perform(name,args,active);if(name==='browser_screenshot'||name==='browser_snapshot'){this.emit();return {...visualResult,...(this.frameGuards?{frameProtection:this.frameGuards.snapshot()}:{})};}this.lastVisualAction=visualResult;}
        if(['browser_fill','browser_click','browser_upload'].includes(name)){
          this.visual?.invalidate();
          const css=selector(args.selector),locator=this.locator(css);if(name==='browser_click')await waitForBrowserTarget(locator,{signal:active,timeoutMs:Math.min(2000,policy.config.timeoutMs)});else if(await locator.count()!==1)throw fail('Selector must match exactly one element.','BROWSER_SELECTOR');
          if(name==='browser_upload')this.lastUpload=await policy.upload(locator,args.paths);
          else if(name==='browser_fill'){if(typeof args.text!=='string'||args.text.length>2048)throw fail('Field text exceeds its limit.','WEB_INVALID_ARGS');if((await locator.getAttribute('type'))?.toLowerCase()==='password'&&args.text)policy.sensitiveValues.add(args.text);await this.evaluate(`(()=>{const e=document.querySelector(${JSON.stringify(css)});if(!e||!['INPUT','TEXTAREA','SELECT'].includes(e.tagName)||e.disabled||e.readOnly)throw Error('Field is not editable');const proto=e.tagName==='TEXTAREA'?HTMLTextAreaElement.prototype:e.tagName==='SELECT'?HTMLSelectElement.prototype:HTMLInputElement.prototype;Object.getOwnPropertyDescriptor(proto,'value').set.call(e,${JSON.stringify(args.text)});e.dispatchEvent(new Event('input',{bubbles:true}));e.dispatchEvent(new Event('change',{bubbles:true}));})()`);}
          else{
            if((await locator.getAttribute('type'))?.toLowerCase()==='file')throw fail('Use browser_upload for file inputs.','BROWSER_UPLOAD_PATH');
            active.throwIfAborted();let outcome;
            try{outcome=await this.evaluate(`(()=>{const nodes=document.querySelectorAll(${JSON.stringify(css)}),matches=nodes.length;if(matches!==1)return {code:matches?'BROWSER_TARGET_AMBIGUOUS':'BROWSER_TARGET_NOT_FOUND',matches};const e=nodes[0];if(e.disabled||e.getAttribute('aria-disabled')==='true'||e.matches(':disabled')||e.closest('[inert]'))return {code:'BROWSER_TARGET_DISABLED',matches:1};const r=e.getBoundingClientRect(),s=getComputedStyle(e);if(!r.width||!r.height||s.display==='none'||s.visibility==='hidden'||s.visibility==='collapse'||Number(s.opacity)===0||e.checkVisibility&&!e.checkVisibility({checkOpacity:true,checkVisibilityCSS:true}))return {code:'BROWSER_TARGET_NOT_VISIBLE',matches:1};e.click();return {clicked:true};})()`);}catch{throw Object.assign(fail('Click outcome is uncertain; read the page before retrying.','BROWSER_ACTION_UNCERTAIN'),{details:{retryable:false,suggestedAction:'browser_read'}});}
            if(outcome?.code)throw Object.assign(fail('The click target changed before execution.',outcome.code),{details:{matches:outcome.matches,retryable:outcome.code==='BROWSER_TARGET_NOT_FOUND',suggestedAction:'browser_read'}});
          }
          await new Promise(resolve=>setTimeout(resolve,150));
        }
        await waitForBrowserContent(policy.page,active,Math.min(4000,policy.config.timeoutMs/3));
        active.throwIfAborted();let result=policy.redactValue(await policy.browserState(name==='browser_read'?args:{},{allowDevOrigin:true}));if(name==='browser_upload')result.attachedFiles=this.lastUpload;if(name==='browser_click')result.actionPerformed=true;if(VISUAL_ACTIONS.has(name))Object.assign(result,this.lastVisualAction);delete result.resourceBudget;if(this.loadFailure)result.loadFailure=this.loadFailure;result.nativeNetwork=this.networkObservation?.snapshot();if(name==='browser_read')result.actionDiagnostics=this.diagnostics.snapshot();result=boundBrowserObservation(result);if(name==='browser_open'||name==='browser_click')assertBrowserDestination(result);await this.save();this.emit();return result;
      }catch(error){this.error=String(error.code||'BROWSER_PANEL').slice(0,80);this.emit();throw error;}
      finally{active.removeEventListener('abort',abort);policy.browserSignal=null;policy.browserUserSignal=null;if(active.aborted&&!this.retiring)await this.closePage({save:false});}
    });
  }
  async closePage({policy=this.policy,save=true}={}){
    const view=this.view;this.frameGuards?.close();this.frameGuards=null;this.visual?.invalidate();if(save&&view&&policy?.context)try{await (this.project?this.project.save():policy.saveSession());}catch{}
    this.project?.unregister(this,view);this.view=null;const session=this.session;this.session=null;if(view){try{this.window.contentView.removeChildView(view);}catch{}try{if(view.webContents.debugger.isAttached())view.webContents.debugger.detach();}catch{}try{view.webContents.close({waitForBeforeUnload:false});}catch{try{view.webContents.destroy();}catch{}}}
    if(session&&!this.project){await this.nativeNetwork?.close();this.nativeNetwork=null;try{await session.clearStorageData();}catch{}}
    if(policy){policy.browserBudget?.close();policy.context=null;policy.page=null;}this.emit();
  }
  async destroy({save=true}={}){if(this.closed)return;this.closed=true;this.bridge?.rotate();this.policy?.lifecycle.abort();await this.closePage({save});await this.bridge?.close();await this.tail.catch(()=>{});if(this.policy)await this.policy.close();}
}
module.exports={BrowserPage,selector,navigationState,loadBrowserDocument};
