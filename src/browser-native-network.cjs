'use strict';
const {BrowserNetworkProxy}=require('./browser-network-proxy.cjs');
const fail=code=>Object.assign(Error('Native browser request was blocked.'),{code});
const MAX_UPLOAD=16*1024*1024+128*1024;
const safeURL=value=>{try{const u=new URL(value);return /^https?:$/.test(u.protocol)?u.origin+u.pathname:'';}catch{return '';}};
function challengePost(details,topURL){try{const u=new URL(details.url),top=new URL(topURL);if(details.method!=='POST'||u.protocol!=='https:'||top.protocol!=='https:'||/%(?:2f|5c|2e|25)/i.test(u.pathname))return false;return u.pathname.startsWith('/cdn-cgi/challenge-platform/')&&(u.origin===top.origin||u.origin==='https://challenges.cloudflare.com')||['https://www.google.com','https://www.recaptcha.net'].includes(u.origin)&&['/recaptcha/api2/','/recaptcha/enterprise/'].some(prefix=>u.pathname.startsWith(prefix));}catch{return false;}}

async function validateNativeUpload(details,session,signal){if(!details.uploadData)return;let bytes=0;if(!Array.isArray(details.uploadData)||details.uploadData.length>1024)throw fail('BROWSER_REQUEST_BLOCKED');for(const entry of details.uploadData){if(entry.file)throw fail('BROWSER_UPLOAD_PATH');if(Buffer.isBuffer(entry.bytes)||entry.bytes instanceof Uint8Array)bytes+=entry.bytes.byteLength;else if(typeof entry.blobUUID==='string'&&typeof session.getBlobData==='function'){signal?.throwIfAborted();let abort;const body=await Promise.race([session.getBlobData(entry.blobUUID),...(signal?[new Promise((_,reject)=>{abort=()=>reject(signal.reason);signal.addEventListener('abort',abort,{once:true});if(signal.aborted)abort();})]:[])]).finally(()=>{if(abort)signal.removeEventListener('abort',abort);});if(!Buffer.isBuffer(body))throw fail('BROWSER_REQUEST_BLOCKED');bytes+=body.length;}else throw fail('BROWSER_REQUEST_BLOCKED');if(bytes>MAX_UPLOAD)throw fail('WEB_TOO_LARGE');}}
class NativeBrowserNetwork{
 constructor({session,policy,owner=()=>null,onBlocked=()=>{}}){this.session=session;this.policy=policy;this.owner=owner;this.onBlocked=onBlocked;this.closed=false;this.proxy=new BrowserNetworkProxy(policy,{onBlocked});}
 async start(){if(this.starting)return this.starting;this.starting=this.initialize();return this.starting;}
 async initialize() {
   const hooks = this.session.webRequest;
   if (typeof this.session.setProxy !== 'function' || typeof hooks?.onBeforeRequest !== 'function' ||
       typeof hooks?.onBeforeSendHeaders !== 'function') throw fail('BROWSER_NATIVE_PROXY_UNSUPPORTED');
   await this.proxy.start();
   try {
     await this.session.setProxy(this.proxy.proxyConfig());
     await this.session.closeAllConnections?.();
     if (this.closed) throw fail('BROWSER_PROXY_CLOSED');
     const filter = {urls: ['<all_urls>']};
     const listener = guard => async (details, callback) => {
       try {
         await guard.call(this, details);
       } catch (error) {
         try {
           this.onBlocked({code: error.code || 'BROWSER_REQUEST_BLOCKED', sourceURL: safeURL(details.url),
             resourceType: String(details.resourceType || 'other')});
         } catch {}
         callback({cancel: true});
         return;
       }
       callback({cancel: false});
     };
     hooks.onBeforeRequest(filter, listener(this.guard));
     hooks.onBeforeSendHeaders(filter, listener(this.guardHeaders));
     const forget = details => this.proxy.devRequests.delete(details.id);
     hooks.onCompleted?.(filter, forget);
     hooks.onErrorOccurred?.(filter, forget);
   } catch (error) {
     await this.proxy.close();
     throw error;
   }
   return this;
 }
 validMember(details) {
   const member = this.owner(details);
   const page = member?.page;
   return page && !page.closed && !page.retiring && page.view === member.view &&
     !member.view.webContents.isDestroyed() ? member : null;
 }
 sourceOrigin(details, member, destination, realtime) {
   if (!member) throw fail('BROWSER_ROUTING_UNAVAILABLE');
   const wc = member.view.webContents;
   const initiator = details.initiatorOrigin;
   if (!realtime && details.resourceType === 'mainFrame' && initiator === undefined &&
       member.page.requestedDevOrigin === destination.origin) return destination.origin;
   let top;
   try { top = new URL(wc.getURL()).origin; } catch { throw fail('BROWSER_ROUTING_UNAVAILABLE'); }
   // Electron exposes the effective security origin (including opaque sandbox
   // origins) and retains the original initiator across redirects.
   const frame = details.frame;
   if (!frame || frame.detached || frame.origin !== top ||
       (initiator !== undefined && initiator !== top)) throw fail('BROWSER_ROUTING_UNAVAILABLE');
   if (!realtime && !member.page.policy.hasOrigin('devOrigins', top)) throw fail('WEB_BLOCKED_URL');
   return top;
 }
 guardHeaders(details) {
   if (this.closed || this.policy.lifecycle.signal.aborted) throw fail('BROWSER_PROJECT_CHANGED');
   const realtime = details.resourceType === 'webSocket';
   let upgrade = false;
   let origin;
   for (const [name, value] of Object.entries(details.requestHeaders || {})) {
     const key = name.toLowerCase(), text = String(value).trim().toLowerCase();
     if (key === 'service-worker' || (key === 'sec-fetch-dest' && text === 'serviceworker')) throw fail('BROWSER_REQUEST_BLOCKED');
     if (key === 'upgrade' && text === 'websocket') upgrade = true;
     if (key === 'origin') origin = String(value);
     if (key === 'content-length' && (!/^\d+$/.test(text) || Number(text) > MAX_UPLOAD)) throw fail('WEB_TOO_LARGE');
   }
   if (realtime !== upgrade) throw fail('BROWSER_REQUEST_BLOCKED');
   if (realtime) {
     const member = this.validMember(details);
     const top = this.sourceOrigin(details, member, new URL(details.url), true);
     if (origin !== top) throw fail('BROWSER_REQUEST_BLOCKED');
   } else if (details.url) {
     const url = new URL(details.url);
     if (this.policy.hasOrigin('devOrigins', url.origin)) this.sourceOrigin(details, this.validMember(details), url, false);
   }
 }
 async guard(details) {
   if (this.closed || this.policy.lifecycle.signal.aborted) throw fail('BROWSER_PROJECT_CHANGED');
   this.proxy.devRequests.delete(details.id);
   const realtime = details.resourceType === 'webSocket';
   const member = this.validMember(details);
   if (Number.isInteger(details.webContentsId) && details.webContentsId >= 0 && !member) throw fail('BROWSER_ROUTING_UNAVAILABLE');
   const policy = member?.page.policy ?? this.policy;
   let url;
   try { url = new URL(details.url); } catch { throw fail('WEB_BLOCKED_URL'); }
   if (realtime ? !['ws:', 'wss:'].includes(url.protocol) : !['http:', 'https:'].includes(url.protocol)) throw fail('WEB_BLOCKED_URL');
   const method = details.method || 'GET';
   if (!['GET','HEAD','OPTIONS','POST','PUT','PATCH','DELETE'].includes(method)) throw fail('BROWSER_REQUEST_BLOCKED');
   const signal = AbortSignal.any([this.policy.lifecycle.signal, policy.lifecycle.signal, AbortSignal.timeout(policy.config.timeoutMs)]);
   const webOrigin = realtime ? (url.protocol === 'ws:' ? 'http://' : 'https://') + url.host : url.origin;
   const dev = policy.hasOrigin('devOrigins', webOrigin);
   if (realtime && !policy.hasOrigin('realtimeOrigins', url.origin)) throw fail('WEB_BLOCKED_URL');
   const source = () => this.sourceOrigin(details, this.validMember(details), url, realtime);
   const top = realtime || dev ? source() : undefined;
   if (realtime) {
     if (method !== 'GET') throw fail('BROWSER_REQUEST_BLOCKED');
     await policy.checkedRealtimeUrl(details.url, top, signal);
   } else {
     if (!['GET','HEAD','OPTIONS'].includes(method)) {
       if (!member) throw fail('BROWSER_ROUTING_UNAVAILABLE');
       if (!challengePost({...details, method}, member.view.webContents.getURL())) policy.assertWriteOrigin(details.url);
       await validateNativeUpload(details, this.session, signal);
     }
     await policy.checkedUrl(details.url, undefined, signal, dev);
   }
   signal.throwIfAborted();
   if (this.closed || (member && !this.validMember(details))) throw fail('BROWSER_PROJECT_CHANGED');
   if ((dev || realtime) && source() !== top) throw fail('BROWSER_ROUTING_UNAVAILABLE');
   if (dev) {
     this.proxy.authorizeDevRequest(details.id, url, method, () => {
       try { return !policy.lifecycle.signal.aborted && source() === top; } catch { return false; }
     });
   }
 }
 login(authInfo,callback){return this.proxy.login(authInfo,callback);}
 async close(){if(this.closed)return;this.closed=true;this.session.webRequest?.onBeforeRequest?.({urls:['<all_urls>']},(_details,callback)=>callback({cancel:true}));this.session.webRequest?.onBeforeSendHeaders?.({urls:['<all_urls>']},(_details,callback)=>callback({cancel:true}));try{await this.session.closeAllConnections?.();}catch{}await this.proxy.close();}
}
class NativeNetworkObservation{
 constructor(){this.requests=new Map();this.reset();}
 reset(){this.requests.clear();this.responses=new Map();this.committedDocument=null;this.stats={transport:'chromium-native-via-checked-proxy',observed:false,requests:0,responses:0,finished:0,failed:0,cacheHits:0,encodedBytes:0,bodyBytes:null,encodedBytesScope:'completed-request-CDP-metadata-only',coverage:'observed-events-only',trackingTruncated:false,manualResourceLimits:false};this.mainFrameId=this.mainFrameId??null;this.frameFailures=[];}
 urlKey(value){try{const u=new URL(value);if(!['http:','https:'].includes(u.protocol))return null;u.hash='';return u.href;}catch{return null;}}
 documentCommitted(url,status,policy){
   if(!this.urlKey(url)||!Number.isInteger(status)||status<100||status>599)return;
   this.committedDocument={url};policy.lastDocumentResponse={url,status};
 }
 event(method,p,policy){
   if(method==='Page.frameNavigated'&&!p.frame?.parentId){
     this.mainFrameId=p.frame?.id??this.mainFrameId;
     if(p.frame?.unreachableUrl||!this.urlKey(p.frame?.url)){this.committedDocument=null;return;}
     this.committedDocument={url:p.frame.url};
     const response=this.responses.get(this.mainFrameId);
     if(response&&this.urlKey(response.url)===this.urlKey(p.frame.url))policy.lastDocumentResponse=response;
     return;
   }
   if(!method.startsWith('Network.'))return;this.stats.observed=true;
   if(method==='Network.requestWillBeSent'){
     if(p.type==='Document'&&p.frameId===this.mainFrameId){policy.lastDocumentResponse=null;this.committedDocument=null;this.responses.delete(p.frameId);}
     this.stats.requests++;if(this.requests.size<4096)this.requests.set(p.requestId,{type:p.type,frameId:p.frameId,url:p.request?.url});else this.stats.trackingTruncated=true;
   }else if(method==='Network.responseReceived'){
     this.stats.responses++;if(p.response?.fromDiskCache||p.response?.fromPrefetchCache||p.response?.fromServiceWorker)this.stats.cacheHits++;
     if(p.type==='Document'&&this.urlKey(p.response?.url)&&Number.isInteger(p.response.status)){
       const response={url:p.response.url,status:p.response.status};
       if(this.responses.size<32||this.responses.has(p.frameId))this.responses.set(p.frameId,response);else this.stats.trackingTruncated=true;
       if(p.frameId===this.mainFrameId)policy.lastDocumentResponse=response;
     }
   }else if(method==='Network.requestServedFromCache')this.stats.cacheHits++;
   else if(method==='Network.loadingFinished'){this.stats.finished++;if(Number.isFinite(p.encodedDataLength))this.stats.encodedBytes+=p.encodedDataLength;this.requests.delete(p.requestId);}
   else if(method==='Network.loadingFailed'){this.stats.failed++;this.requests.delete(p.requestId);}
 }
 frameFailure(code,url,isMainFrame){const detail={code:Number.isInteger(code)?code:null,sourceURL:safeURL(url),frame:isMainFrame===false?'subframe':isMainFrame===true?'main':'unknown'};if(this.frameFailures.length<8)this.frameFailures.push(detail);return detail;}
 snapshot(){return {...this.stats,encodedBytes:this.stats.observed?this.stats.encodedBytes:null,activeObserved:this.requests.size,frameFailures:[...this.frameFailures]};}
}

module.exports={NativeBrowserNetwork,NativeNetworkObservation,challengePost,validateNativeUpload};
