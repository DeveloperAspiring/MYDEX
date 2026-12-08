'use strict';
const crypto=require('node:crypto');
const {observeVisualDocument,SCREENSHOT_MAX_BYTES,validateBrowserScreenshot,boundBrowserObservation}=require('./browser-observation.cjs');
const VISUAL_ACTIONS=new Set(['browser_screenshot','browser_snapshot','browser_click_at','browser_hover','browser_scroll','browser_drag','browser_press_key','browser_type_text']);
const fail=(code,message)=>Object.assign(Error(message),{code,details:{retryable:false,suggestedAction:'browser_screenshot'}});
const plain=v=>!!v&&typeof v==='object'&&!Array.isArray(v);
// Related targets belong only to this webContents debugger. No target URL is
// retained or exposed, and no model argument can select a debugger session.
class BrowserFrameGuards{
 constructor(page,wc,{capabilitySource='',onFatal=()=>{}}={}){this.page=page;this.wc=wc;this.capabilitySource=capabilitySource;this.onFatal=onFatal;this.sessions=new Map();this.pending=new Set();this.closed=false;this.failed=false;this.rootReady=false;this.chooserCount=0;}
 command(method,params={},sessionId){if(this.closed||this.failed)throw fail('BROWSER_INTERCEPTION_LOST','Browser frame protection is closed.');return this.page.cdp(this.wc,method,params,sessionId);}
 async start(){await this.command('Target.setAutoAttach',{autoAttach:true,waitForDebuggerOnStart:true,flatten:true});this.rootReady=true;await this.waitReady();}
 failure(){if(this.failed||this.closed)return;this.failed=true;this.page.visual?.invalidate();try{this.onFatal(fail('BROWSER_INTERCEPTION_LOST','Browser frame protection was lost. Reopen the page.'));}catch{}}
 tracked(task){let promise;promise=Promise.resolve(task).catch(()=>this.failure()).finally(()=>this.pending.delete(promise));this.pending.add(promise);return promise;}
 handle(method,params={},parentSessionId){
  if(this.closed||this.failed)return true;
  if(method==='Target.attachedToTarget'){
   const id=params.sessionId,info=params.targetInfo||{};
   if(typeof id!=='string'||id.length<1||id.length>200||typeof info.targetId!=='string'||info.targetId.length>200||parentSessionId&&!this.sessions.has(parentSessionId)||this.sessions.size>=128){this.failure();return true;}
   const old=this.sessions.get(id);if(old)return true;
   if(info.type==='iframe'&&params.waitingForDebugger!==true){this.failure();return true;}
   const record={id,targetId:info.targetId,type:info.type,parent:parentSessionId||null,ready:false,detached:false};this.sessions.set(id,record);
   if(record.type==='iframe')this.page.visual?.invalidate();
   this.tracked(this.prepare(record));return true;
  }
  if(method==='Target.detachedFromTarget'){
   const record=this.sessions.get(params.sessionId);if(record){const remove=entry=>{entry.detached=true;this.sessions.delete(entry.id);for(const child of [...this.sessions.values()])if(child.parent===entry.id)remove(child);};remove(record);this.page.visual?.invalidate();if(record.type==='iframe')this.tracked(this.verifyDetached(record));}return true;
  }
  if(method==='Page.fileChooserOpened'){
   if(parentSessionId&&!this.sessions.has(parentSessionId)){this.failure();return true;}
   this.chooserCount++;this.page.fileChooserBlocked=true;this.page.visual?.invalidate();return true;
  }
  // Child Page/Network events must never classify the root HTTP document.
  return !!parentSessionId;
 }
 async prepare(record){
  const live=()=>!this.closed&&!this.failed&&!record.detached&&this.sessions.get(record.id)===record;
  const send=async(method,params={})=>{if(!live())return false;try{await this.command(method,params,record.id);}catch(error){if(!live())return false;throw error;}return live();};
  if(record.type==='iframe'){
   const blockedURLs=[...(this.page.policy?.config?.realtimeOrigins?.length?[]:['ws://*','wss://*']),'file://*','ftp://*'];
   for(const [method,params]of [['Page.enable',{}],['Page.setInterceptFileChooserDialog',{enabled:true}],['Page.addScriptToEvaluateOnNewDocument',{source:this.capabilitySource,runImmediately:true}],['Network.setBypassServiceWorker',{bypass:true}],['Network.setBlockedURLs',{urls:blockedURLs}],['Target.setAutoAttach',{autoAttach:true,waitForDebuggerOnStart:true,flatten:true}]])if(!await send(method,params))return;
  }else if(record.type!=='worker'){
   if(live())await this.command('Target.closeTarget',{targetId:record.targetId});
   if(live())throw fail('BROWSER_INTERCEPTION_LOST','An unsupported browser target was blocked.');return;
  }
  // A dedicated worker receives no Page/file privileges. Existing session
  // request/proxy policy still governs it; only its normal execution resumes.
  if(await send('Runtime.runIfWaitingForDebugger'))record.ready=true;
 }
 async verifyDetached(record){
  // Frame removal/process merge normally destroys the target. Give that
  // lifecycle transition a bounded observation grace, never unpause it here.
  for(let attempt=0;attempt<2;attempt++){
   if(this.closed)return;if([...this.sessions.values()].some(next=>next.targetId===record.targetId&&!next.detached))return;
   let info;try{info=(await this.command('Target.getTargetInfo',{targetId:record.targetId})).targetInfo;}catch(error){if(error.targetGone===true)return;throw error;}
   if(!info||info.type!=='iframe')throw fail('BROWSER_INTERCEPTION_LOST','A detached frame target could not be verified.');
   if(attempt===0)await new Promise(resolve=>setTimeout(resolve,100));else this.failure();
  }
 }
 async waitReady(timeoutMs=5000){
  const deadline=Date.now()+Math.max(1,Math.min(5000,Number(timeoutMs)||5000));
  while(this.pending.size&&!this.closed&&!this.failed){let timer;try{await Promise.race([Promise.all([...this.pending]),new Promise((_,reject)=>{timer=setTimeout(()=>reject(fail('BROWSER_INTERCEPTION_LOST','Browser frame protection timed out.')),Math.max(1,deadline-Date.now()));})]).finally(()=>clearTimeout(timer));}catch{this.failure();break;}if(Date.now()>=deadline&&this.pending.size){this.failure();break;}}
  if(this.failed||this.closed||!this.rootReady)throw fail('BROWSER_INTERCEPTION_LOST','Browser frame protection is not ready.');
 }
 snapshot(){return {rootReady:this.rootReady,activeFrames:[...this.sessions.values()].filter(r=>r.type==='iframe'&&r.ready).length,pendingTargets:this.pending.size,chooserBlocks:this.chooserCount,failed:this.failed,maxTargets:128};}
 close(){this.closed=true;this.rootReady=false;for(const record of this.sessions.values())record.detached=true;this.sessions.clear();}
}
function validateVisualArgs(name,args){
 const common=['observationId'],fields={browser_screenshot:[],browser_snapshot:[],browser_click_at:[...common,'x','y'],browser_hover:[...common,'x','y'],browser_scroll:[...common,'x','y','deltaX','deltaY'],browser_drag:[...common,'fromX','fromY','toX','toY','steps'],browser_press_key:[...common,'key','modifiers'],browser_type_text:[...common,'text']};
 if(!VISUAL_ACTIONS.has(name)||!plain(args)||Object.keys(args).some(key=>!fields[name].includes(key)))throw fail('WEB_INVALID_ARGS','Invalid visual browser arguments.');
 if(!['browser_screenshot','browser_snapshot'].includes(name)&&!/^obs-[a-f0-9]{32}$/.test(args.observationId||''))throw fail('BROWSER_STALE_OBSERVATION','Capture a fresh browser screenshot or snapshot before page input.');
 const number=(key,min,max,required=true)=>{const value=args[key];if(value===undefined&&!required)return;if(!Number.isFinite(value)||value<min||value>max)throw fail('WEB_INVALID_ARGS','Browser input number exceeds its finite bounds.');};
 if(['browser_click_at','browser_hover'].includes(name)){number('x',0,4096);number('y',0,4096);}
 if(name==='browser_scroll'){number('deltaX',-2000,2000,false);number('deltaY',-2000,2000);if(!(args.deltaX||args.deltaY))throw fail('WEB_INVALID_ARGS','Scroll requires a nonzero delta.');if((args.x===undefined)!==(args.y===undefined))throw fail('WEB_INVALID_ARGS','Supply both scroll coordinates or neither.');number('x',0,4096,false);number('y',0,4096,false);}
 if(name==='browser_drag'){for(const key of ['fromX','fromY','toX','toY'])number(key,0,4096);if(args.steps!==undefined&&(!Number.isInteger(args.steps)||args.steps<2||args.steps>40))throw fail('WEB_INVALID_ARGS','Drag steps must be an integer from 2 to 40.');}
 if(name==='browser_type_text'&&(typeof args.text!=='string'||args.text.length<1||args.text.length>2048||/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(args.text)))throw fail('WEB_INVALID_ARGS','Text must contain 1..2048 bounded page characters.');
 if(name==='browser_press_key')keyEvent(args.key,args.modifiers);
 return args;
}
function keyEvent(key,modifiers=[]){
 const special={Enter:['Enter',13],Escape:['Escape',27],Tab:['Tab',9],ArrowUp:['ArrowUp',38],ArrowDown:['ArrowDown',40],ArrowLeft:['ArrowLeft',37],ArrowRight:['ArrowRight',39],PageUp:['PageUp',33],PageDown:['PageDown',34],Home:['Home',36],End:['End',35],Space:[' ',32],Backspace:['Backspace',8],Delete:['Delete',46]};
 if(typeof key!=='string'||!Array.isArray(modifiers)||modifiers.length>1||modifiers.some(m=>!['shift','control'].includes(m)))throw fail('BROWSER_KEY_NOT_ALLOWED','Use a permitted page key and modifier only.');
 const mod=modifiers[0],printable=/^[a-zA-Z0-9 .,!?:;_@#%&*()+\-=/]$/.test(key);
 if(!special[key]&&!printable||mod==='control'&&key.toLowerCase()!=='a'||mod==='shift'&&!printable&&!['Tab','ArrowUp','ArrowDown','ArrowLeft','ArrowRight','Home','End'].includes(key))throw fail('BROWSER_KEY_NOT_ALLOWED','Browser, application and operating-system shortcuts are not allowed.');
 const printableKey=mod==='shift'&&/^[a-z]$/.test(key)?key.toUpperCase():key;
 const [name,code]=special[key]||[printableKey,/^[a-z0-9]$/i.test(key)?key.toUpperCase().charCodeAt(0):0],text=mod==='control'?'':key==='Space'?' ':printable?printableKey:'';
 return {key:name,windowsVirtualKeyCode:code,nativeVirtualKeyCode:code,modifiers:mod==='shift'?8:mod==='control'?2:0,...(text?{text,unmodifiedText:text}:{})};
}
const safeURL=value=>{try{const u=new URL(value);return /^https?:$/.test(u.protocol)?u.origin+u.pathname:'';}catch{return '';}};
async function captureViewport(wc,signal){
 let abort,timer;try{return await Promise.race([Promise.resolve().then(()=>wc.capturePage()),new Promise((_,reject)=>{timer=setTimeout(()=>reject(fail('BROWSER_SCREENSHOT_UNAVAILABLE','Browser capture timed out.')),5000);abort=()=>reject(signal.reason);signal?.addEventListener('abort',abort,{once:true});if(signal?.aborted)abort();})]);}finally{clearTimeout(timer);signal?.removeEventListener('abort',abort);}
}
class BrowserVisualActions{
 constructor(page){this.page=page;this.key='__mydex_visual_'+crypto.randomBytes(16).toString('hex');this.epoch=0;this.observation=null;}
 invalidate(){this.epoch++;this.observation=null;}
 async metrics(){const m=await this.page.evaluate(`(${observeVisualDocument.toString()})(${JSON.stringify({key:this.key})})`);if(!m||!/^https?:/.test(m.url)||!Number.isFinite(m.revision)||!Number.isFinite(m.width)||!Number.isFinite(m.height)||m.width<1||m.height<1||m.width>4096||m.height>4096||m.width*m.height>8*1024*1024||!Number.isFinite(m.deviceScaleFactor)||m.deviceScaleFactor<=0||m.deviceScaleFactor>8)throw fail('BROWSER_VIEWPORT_UNAVAILABLE','A bounded rendered page viewport is required.');return m;}
 signature(m){return JSON.stringify([this.epoch,m.url,m.revision,m.width,m.height,m.deviceScaleFactor,m.scrollX,m.scrollY,m.visualScale,m.offsetX,m.offsetY,m.focusKey,m.scrollFingerprint]);}
 remember(metrics){const observation={id:'obs-'+crypto.randomBytes(16).toString('hex'),documentRevision:this.epoch+':'+metrics.revision,coordinateSpace:'viewport-css-pixels',viewport:{width:metrics.width,height:metrics.height,deviceScaleFactor:metrics.deviceScaleFactor},revisionCoverage:metrics.revisionCoverage,crossOriginFrames:metrics.crossOriginFrames,trackedFrames:metrics.trackedFrames,revisionCoverageTruncated:!!metrics.revisionCoverageTruncated};this.observation={...observation,signature:this.signature(metrics)};return observation;}
 async observe(){const metrics=await this.metrics();return {metrics,observation:this.remember(metrics)};}
 async capture(signal){
  const wc=this.page.view?.webContents;if(typeof wc?.capturePage!=='function')throw fail('BROWSER_SCREENSHOT_UNAVAILABLE','This runtime cannot capture the isolated browser viewport.');
  for(let attempt=0;attempt<2;attempt++){
  signal?.throwIfAborted();const before=await this.metrics(),beforeSignature=this.signature(before);signal?.throwIfAborted();
  if(before.width*before.height*before.deviceScaleFactor**2>32*1024*1024)throw fail('WEB_TOO_LARGE','The viewport raster exceeds its capture limit.');
  let image;try{image=await captureViewport(wc,signal);}catch{signal?.throwIfAborted();if(attempt===0){await new Promise(r=>setTimeout(r,40));continue;}this.invalidate();throw fail('BROWSER_SCREENSHOT_UNAVAILABLE','The browser viewport could not be captured.');}let bytes=image.toPNG();
  const dimensions=buffer=>{if(buffer.length<24)return {width:0,height:0};return {width:buffer.readUInt32BE(16),height:buffer.readUInt32BE(20)};};let {width,height}=dimensions(bytes);
  if(width<1||height<1||width>16384||height>16384||width*height>32*1024*1024)throw fail('WEB_TOO_LARGE','Captured browser image dimensions exceed their limit.');
  let scale=Math.min(1,1600/Math.max(width,height));
  if(scale<1){image=image.resize({width:Math.max(1,Math.floor(width*scale)),height:Math.max(1,Math.floor(height*scale)),quality:'good'});bytes=image.toPNG();({width,height}=dimensions(bytes));}
  while(bytes.length>SCREENSHOT_MAX_BYTES&&Math.min(width,height)>240){image=image.resize({width:Math.max(1,Math.floor(width*.75)),height:Math.max(1,Math.floor(height*.75)),quality:'good'});bytes=image.toPNG();({width,height}=dimensions(bytes));}
  signal?.throwIfAborted();const after=await this.metrics();if(beforeSignature!==this.signature(after)){this.invalidate();if(attempt===0){await new Promise(r=>setTimeout(r,40));continue;}throw fail('BROWSER_STALE_OBSERVATION','The page changed during capture. Capture it again before acting.');}
  const observation=this.remember(after),screenshot=validateBrowserScreenshot({mimeType:'image/png',data:bytes.toString('base64'),width,height,scaleX:width/after.width,scaleY:height/after.height});
  return {...this.page.policy.redactValue({observation,sourceURL:safeURL(after.url),provider:'chromium-native',taskVerified:false}),screenshot};
  }
 }
 async snapshot(signal){
  signal?.throwIfAborted();const observed=await this.observe(),wc=this.page.view.webContents,frames=[],tree=await this.page.cdp(wc,'Page.getFrameTree');
  let framesTruncated=false;const walk=(node,parent=null,depth=0)=>{if(!node)return;if(frames.length>=32||depth>8){framesTruncated=true;return;}const frame=node.frame||{};frames.push({id:String(frame.id||'').slice(0,120),parent,sourceURL:safeURL(frame.url),...(frame.unreachableUrl?{unreachable:true}:{})});for(const child of node.childFrames||[])walk(child,String(frame.id||'').slice(0,120),depth+1);};walk(tree.frameTree);
  let accessibility=[],accessibilityAvailable=true,accessibilityTruncated=false;try{const ax=await this.page.cdp(wc,'Accessibility.getFullAXTree',{depth:4});const nodes=(ax.nodes||[]).filter(n=>!n.ignored);accessibilityTruncated=nodes.length>120;accessibility=nodes.slice(0,120).map(n=>({id:String(n.nodeId||'').slice(0,100),role:String(n.role?.value||'').slice(0,60),name:String(n.name?.value||'').slice(0,120),children:(n.childIds||[]).slice(0,20).map(v=>String(v).slice(0,100))}));}catch{accessibilityAvailable=false;}
  signal?.throwIfAborted();const after=await this.metrics();if(this.signature(after)!==this.observation?.signature){this.invalidate();throw fail('BROWSER_STALE_OBSERVATION','The page changed while its structure was observed. Observe it again.');}
  return boundBrowserObservation(this.page.policy.redactValue({observation:observed.observation,sourceURL:safeURL(after.url),frames,framesLimit:32,framesTruncated,frameCoverage:'current-root-CDP-target; remote iframe targets may be omitted',remoteFrameTargets:this.page.frameGuards?.snapshot().activeFrames??0,framesComplete:!(framesTruncated||(this.page.frameGuards?.snapshot().activeFrames??0)>0),accessibility,accessibilityAvailable,accessibilityTruncated,accessibilityCoverage:'current CDP target, depth4, first120 nonignored nodes; not all cross-origin frame internals',taskVerified:false}));
 }
 async perform(name,args,signal){
  validateVisualArgs(name,args);if(name==='browser_screenshot')return this.capture(signal);if(name==='browser_snapshot')return this.snapshot(signal);
  const window=this.page.window;
  if(window?.isVisible?.()===false||window?.isMinimized?.()===true||this.page.project?.isVisible?.(this.page)===false||!this.page.project&&this.page.visible===false)throw fail('BROWSER_VIEWPORT_UNAVAILABLE','Page input requires this tab in a visible browser panel and an unminimized app window. Show or select it without repeating uncertain input.');
  signal?.throwIfAborted();const metrics=await this.metrics(),observed=this.observation;if(!observed||args.observationId!==observed.id||observed.signature!==this.signature(metrics)){this.invalidate();throw fail('BROWSER_STALE_OBSERVATION','The observation belongs to an older page, viewport or revision. Capture a fresh screenshot or snapshot.');}
  const point=(x,y)=>{if(!Number.isFinite(x)||!Number.isFinite(y)||x<0||y<0||x>=metrics.width||y>=metrics.height)throw fail('BROWSER_COORDINATE_OUT_OF_BOUNDS','Coordinates must be inside the observed CSS-pixel viewport.');return {x,y};};
  let start,end;if(name==='browser_drag'){start=point(args.fromX,args.fromY);end=point(args.toX,args.toY);}else if(!['browser_press_key','browser_type_text'].includes(name))start=point(args.x??Math.floor(metrics.width/2),args.y??Math.floor(metrics.height/2));
  if(name==='browser_type_text'&&!metrics.editable)throw fail('BROWSER_FOCUS_NOT_EDITABLE','Focus a verified editable page field before typing. File, readonly, disabled and unobservable frame fields are not allowed.');
  if(name==='browser_type_text'&&metrics.password)this.page.policy.sensitiveValues.add(args.text);
  const key=name==='browser_press_key'?keyEvent(args.key,args.modifiers):null,wc=this.page.view.webContents,send=(method,params)=>{signal?.throwIfAborted();return this.page.cdp(wc,method,params);};
  this.observation=null;this.page.fileChooserBlocked=false;let pressed=false,last=start,keyDown=false,mouseUpAttempted=false,keyUpAttempted=false;
  try{
   if(name==='browser_type_text')await send('Input.insertText',{text:args.text});
   else if(name==='browser_press_key'){keyDown=true;await send('Input.dispatchKeyEvent',{type:'keyDown',...key});keyUpAttempted=true;await send('Input.dispatchKeyEvent',{type:'keyUp',...key,text:undefined,unmodifiedText:undefined});keyDown=false;}
   else if(name==='browser_scroll')await send('Input.dispatchMouseEvent',{type:'mouseWheel',...start,deltaX:args.deltaX??0,deltaY:args.deltaY,modifiers:0});
   else{
    await send('Input.dispatchMouseEvent',{type:'mouseMoved',...start,button:'none',buttons:0});
    if(name!=='browser_hover'){
     pressed=true;await send('Input.dispatchMouseEvent',{type:'mousePressed',...start,button:'left',buttons:1,clickCount:1});
     if(name==='browser_drag')for(let i=1,steps=args.steps??12;i<=steps;i++){last={x:start.x+(end.x-start.x)*i/steps,y:start.y+(end.y-start.y)*i/steps};await send('Input.dispatchMouseEvent',{type:'mouseMoved',...last,button:'left',buttons:1});await new Promise(r=>setTimeout(r,8));}
     mouseUpAttempted=true;await send('Input.dispatchMouseEvent',{type:'mouseReleased',...(last||start),button:'left',buttons:0,clickCount:1});pressed=false;
    }
   }
  }catch(error){if(signal?.aborted)throw signal.reason;throw fail('BROWSER_ACTION_UNCERTAIN','The input acknowledgement is unavailable. Do not repeat it; inspect fresh page state.');}
  finally{if(pressed&&!mouseUpAttempted)await this.page.cdp(wc,'Input.dispatchMouseEvent',{type:'mouseReleased',...(last||start),button:'left',buttons:0,clickCount:1}).catch(()=>{});if(keyDown&&!keyUpAttempted)await this.page.cdp(wc,'Input.dispatchKeyEvent',{type:'keyUp',...key,text:undefined,unmodifiedText:undefined}).catch(()=>{});}
  await new Promise(r=>setTimeout(r,100));signal?.throwIfAborted();if(this.page.fileChooserBlocked)throw fail('BROWSER_UPLOAD_PATH','Native file selection is blocked. Use the approved browser_upload tool.');
  return {action:name,actionPerformed:true,taskVerified:false,requiresFreshObservation:true};
 }
}
module.exports={BrowserVisualActions,BrowserFrameGuards,VISUAL_ACTIONS,validateVisualArgs,keyEvent};
