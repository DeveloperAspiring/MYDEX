'use strict';
const http=require('node:http'),crypto=require('node:crypto');
const {publicBrowserError}=require('./browser-diagnostics.cjs');
const {VISUAL_BROWSER_ACTIONS,MAX_VISUAL_BYTES,validateBrowserResult}=require('./browser-visual-result.cjs');
const ACTIONS=new Set(['browser_open','browser_read','browser_click','browser_fill','browser_upload','browser_close','browser_session_clear','browser_tabs',...VISUAL_BROWSER_ACTIONS]);
const MAX_BODY=32*1024;
function bridgeConfig(value){
  if(!value||typeof value!=='object'||Array.isArray(value)||Object.keys(value).some(k=>!['url','token'].includes(k)))throw Error('Invalid native browser bridge.');
  let url;try{url=new URL(value.url);}catch{throw Error('Invalid native browser bridge URL.');}
  if(url.protocol!=='http:'||url.hostname!=='127.0.0.1'||!url.port||url.username||url.password||url.search||url.hash||!/^\/browser\/[a-f0-9]{32}$/.test(url.pathname)||typeof value.token!=='string'||!/^[a-f0-9]{64}$/.test(value.token))throw Error('Invalid native browser bridge endpoint.');
  return {url:url.href,token:value.token};
}
function forwardBrowserCall(config,name,args,signal){
  const target=bridgeConfig(config);if(!ACTIONS.has(name))return Promise.reject(Error('Unsupported native browser action.'));
  const body=Buffer.from(JSON.stringify({name,args}));if(body.length>MAX_BODY)return Promise.reject(Error('Native browser arguments exceed their limit.'));
  return new Promise((resolve,reject)=>{const req=http.request(target.url,{method:'POST',agent:false,signal,headers:{authorization:'Bearer '+target.token,'content-type':'application/json','content-length':body.length}},res=>{const chunks=[];let size=0;const limit=name==='browser_screenshot'?MAX_VISUAL_BYTES+2048:96*1024;res.on('data',chunk=>{size+=chunk.length;if(size>limit){res.destroy(Error('Native browser response exceeds its limit.'));return;}chunks.push(chunk);});res.on('error',reject);res.on('end',()=>{try{const value=JSON.parse(Buffer.concat(chunks).toString('utf8'));if(res.statusCode!==200||value.error){const diagnostic=publicBrowserError(value.error??{});throw Object.assign(Error(diagnostic.message),{code:diagnostic.code,...(diagnostic.details?{details:diagnostic.details}:{})});}validateBrowserResult(name,value.result);resolve(value.result);}catch(e){reject(e);}});});req.on('error',reject);req.setTimeout(30000,()=>req.destroy(Error('Native browser bridge timed out.')));req.end(body);});
}
class BrowserPanelBridge{
  constructor({call}){this.call=call;this.token=crypto.randomBytes(32).toString('hex');this.route=crypto.randomBytes(16).toString('hex');this.sockets=new Set();this.pending=new Set();this.closed=false;}
  async start(){if(this.server)return;this.server=http.createServer((req,res)=>this.handle(req,res));this.server.on('connection',socket=>{this.sockets.add(socket);socket.on('close',()=>this.sockets.delete(socket));});await new Promise((resolve,reject)=>{this.server.once('error',reject);this.server.listen(0,'127.0.0.1',resolve);});this.port=this.server.address().port;}
  rotate(){this.token=crypto.randomBytes(32).toString('hex');this.route=crypto.randomBytes(16).toString('hex');for(const operation of this.pending){operation.abort.abort();operation.deny();}this.pending.clear();}
  descriptor(){if(!this.server||this.closed)throw Error('Native browser bridge is not ready.');return {url:`http://127.0.0.1:${this.port}/browser/${this.route}`,token:this.token};}
  handle(req,res){
    const reply=(status,value)=>{if(res.destroyed||res.writableEnded)return;res.writeHead(status,{'content-type':'application/json','cache-control':'no-store','x-content-type-options':'nosniff'});res.end(JSON.stringify(value));};
    const auth=Buffer.from(req.headers.authorization||''),expected=Buffer.from('Bearer '+this.token);
    if(this.closed||req.method!=='POST'||req.url!==`/browser/${this.route}`||req.headers.host!==`127.0.0.1:${this.port}`||req.headers.origin||req.headers['content-type']!=='application/json'||auth.length!==expected.length||!crypto.timingSafeEqual(auth,expected)){req.resume();reply(403,{error:{code:'BROWSER_BRIDGE_DENIED',message:'Native browser request was rejected.'}});return;}
    if(Number(req.headers['content-length'])>MAX_BODY){req.resume();reply(413,{error:{code:'BROWSER_BRIDGE_SIZE',message:'Native browser request exceeds its limit.'}});return;}
    const abort=new AbortController(),token=this.token,route=this.route,operation={abort,deny:()=>reply(403,{error:{code:'BROWSER_BRIDGE_REVOKED',message:'The browser project has changed.'}})};this.pending.add(operation);res.on('close',()=>{this.pending.delete(operation);if(!res.writableEnded)abort.abort();});let size=0;const chunks=[];
    req.on('data',chunk=>{size+=chunk.length;if(size>MAX_BODY){reply(413,{error:{code:'BROWSER_BRIDGE_SIZE',message:'Native browser request exceeds its limit.'}});abort.abort();}else chunks.push(chunk);});
    req.on('error',()=>abort.abort());req.on('end',async()=>{if(abort.signal.aborted||res.writableEnded)return;try{if(this.token!==token||this.route!==route){operation.deny();return;}const value=JSON.parse(Buffer.concat(chunks).toString('utf8'));if(!value||Object.keys(value).some(k=>!['name','args'].includes(k))||!ACTIONS.has(value.name))throw Error('Unsupported native browser action.');const result=await this.call(value.name,value.args??{},{signal:abort.signal});validateBrowserResult(value.name,result);reply(200,{result});}catch(error){reply(400,{error:publicBrowserError(error)});}finally{this.pending.delete(operation);}});
  }
  async close(){this.closed=true;this.rotate();for(const socket of this.sockets)socket.destroy();if(this.server)await new Promise(resolve=>this.server.close(resolve));this.server=null;}
}
module.exports={BrowserPanelBridge,bridgeConfig,forwardBrowserCall};
