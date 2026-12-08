'use strict';
const http=require('node:http');
const https=require('node:https');
const crypto=require('node:crypto');
const {endpoint}=require('./policy.cjs');
const {inspectTools,hideRoleTool}=require('./tool-catalog.cjs');
const {prepareTools,createResponseTransform}=require('./ollama-tools.cjs');
const {applyReasoningControls}=require('./settings.cjs');
const {imageApiError}=require('./local-image-input.cjs');

class LocalProxy {
  constructor(settings,{apiKey,onTools,onToolDiagnostic,roleToolVisible}={}){this.settings={...settings,baseUrl:endpoint(settings.baseUrl)};if(apiKey){try{http.validateHeaderValue('authorization','Bearer '+apiKey);}catch{throw Error('로컬 API 키 값에 지원하지 않는 문자가 있습니다.');}}this.apiKey=apiKey;this.onTools=onTools;this.onToolDiagnostic=onToolDiagnostic;this.roleToolVisible=roleToolVisible;this.diagnostics=[];this.token=crypto.randomBytes(32).toString('hex');this.sockets=new Set();this.requests=new Set();this.audit=[];}
  toolDiagnostic(value){
    const safe={code:String(value.code??'tool_response_invalid').slice(0,80),tool:String(value.tool??'').slice(0,128),action:String(value.action??'stream_rejected').slice(0,48),...(typeof value.call_id==='string'?{call_id:value.call_id.slice(0,160)}:{}),time:new Date().toISOString()};
    this.diagnostics.push(safe);if(this.diagnostics.length>128)this.diagnostics.shift();
    try{this.onToolDiagnostic?.({...safe});}catch{}
  }
  async start(){
    this.server=http.createServer((req,res)=>this.handle(req,res));
    this.server.on('connection',socket=>{this.sockets.add(socket);socket.on('close',()=>this.sockets.delete(socket));});
    await new Promise((resolve,reject)=>{this.server.once('error',reject);this.server.listen(0,'127.0.0.1',resolve);});
    this.baseUrl=`http://127.0.0.1:${this.server.address().port}/${this.token}/v1`;
    return this.baseUrl;
  }
  handle(req,res){
    const prefix=`/${this.token}/v1`;
    const suffix=req.url.startsWith(prefix)?req.url.slice(prefix.length):'';
    if(!((req.method==='GET'&&suffix==='/models')||(req.method==='POST'&&suffix==='/responses'))){res.writeHead(403,{'content-type':'application/json'});res.end('{"error":{"message":"Mydex local gateway: route denied"}}');return;}
    let size=0;const chunks=[];
    req.on('data',b=>{size+=b.length;if(size>16*1024*1024)req.destroy();else chunks.push(b);});
    req.on('end',()=>{
      let body=Buffer.concat(chunks),responseMapping,imageInputs;
      if(req.method==='POST'){
        let data;try{data=JSON.parse(body.toString('utf8'));}catch{res.writeHead(400);res.end();return;}
        if(!data||typeof data!=='object'||Array.isArray(data)){res.writeHead(400);res.end();return;}
        if(data.model!==this.settings.model){res.writeHead(400);res.end('{"error":{"message":"Configured local model required"}}');return;}
        // Only an explicit supported local protocol may receive reasoning controls.
        // Tool calls and IDs remain unchanged; an engine default cannot override the user's selection.
        try{applyReasoningControls(data,this.settings);}catch{res.writeHead(400);res.end('{"error":{"message":"Invalid local reasoning settings"}}');return;}data.store=false;
        let catalog;try{
          if(this.roleToolVisible?.(req.headers['thread-id'])!==true)hideRoleTool(data);
          catalog=inspectTools(data);
        }catch{res.writeHead(400);res.end();return;}
        if(catalog.hosted){res.writeHead(400);res.end('{"error":{"message":"Hosted tools are unavailable in Mydex"}}');return;}
        this.onTools?.(catalog.tools);
        try{const prepared=prepareTools(data);responseMapping=prepared.mapping;imageInputs=prepared.imageInputs;body=Buffer.from(JSON.stringify(prepared.body));}
        catch(error){res.writeHead(400,{'content-type':'application/json'});res.end(JSON.stringify({error:{...(error?.code==='MYDEX_IMAGE_INPUT_INVALID'?{code:error.code,message:'이미지는 PNG/JPEG/WebP 데이터만 허용됩니다. 한 장 2 MiB, 요청 합계 8 MiB, 최대 32장입니다. 원격 URL, 파일 참조와 지원하지 않는 이미지 형식은 사용할 수 없습니다.'}:{message:'Local tool request format is invalid'})}}));return;}
      }
      const url=new URL(this.settings.baseUrl+suffix);
      this.audit.push({method:req.method,path:suffix,destination:url.origin,time:new Date().toISOString()});
      const headers={'content-type':'application/json',accept:req.headers.accept??'application/json',...(this.apiKey?{authorization:'Bearer '+this.apiKey}:{})};
      if(req.method==='POST')headers['content-length']=body.length;
      let upstream;
      try{upstream=(url.protocol==='https:'?https:http).request(url,{method:req.method,headers,agent:false},reply=>{
        if(reply.statusCode>=300&&reply.statusCode<400){reply.resume();res.writeHead(502,{'content-type':'application/json'});res.end('{"error":{"message":"Local server redirects are blocked"}}');return;}
        if(imageInputs?.count&&reply.statusCode>=400){
          let length=0,done=false;const parts=[];
          const finish=()=>{if(done)return;done=true;const raw=length<=65536&&(!reply.headers['content-encoding']||reply.headers['content-encoding']==='identity')?Buffer.concat(parts).toString('utf8'):'';res.writeHead(reply.statusCode,{'content-type':'application/json','cache-control':'no-store'});res.end(JSON.stringify(imageApiError(reply.statusCode,raw)));};
          reply.on('data',chunk=>{length+=chunk.length;if(length<=65536)parts.push(chunk);else{finish();reply.destroy();}});reply.on('end',finish);reply.on('error',()=>res.destroy());return;
        }
        let transform;
        try{
          if(responseMapping?.size&&reply.statusCode>=200&&reply.statusCode<300){
            if(reply.headers['content-encoding']&&reply.headers['content-encoding']!=='identity')throw Error('Encoded local tool response is unsupported.');
            transform=createResponseTransform(responseMapping,{contentType:reply.headers['content-type']??'application/json',onDiagnostic:value=>this.toolDiagnostic(value)});
          }
        }catch{reply.resume();res.writeHead(502,{'content-type':'application/json'});res.end('{"error":{"message":"Local tool response format is unsupported"}}');return;}
        res.writeHead(reply.statusCode,{'content-type':reply.headers['content-type']??'application/json','cache-control':'no-store',...(reply.headers['content-encoding']?{'content-encoding':reply.headers['content-encoding']}:{})});
        reply.on('error',()=>res.destroy());
        if(transform){transform.on('error',()=>{this.toolDiagnostic({code:'tool_response_invalid',action:'stream_rejected'});reply.destroy();res.destroy();});reply.pipe(transform).pipe(res);}else reply.pipe(res);
      });}catch{res.writeHead(502,{'content-type':'application/json'});res.end('{"error":{"message":"Local API request could not be created"}}');return;}
      this.requests.add(upstream);upstream.once('close',()=>this.requests.delete(upstream));
      upstream.setTimeout(this.settings.timeoutMs,()=>upstream.destroy(Error('Local response timeout')));
      upstream.on('error',()=>{if(!res.headersSent){res.writeHead(502,{'content-type':'application/json'});res.end('{"error":{"message":"Local API unavailable or timed out"}}');}else res.destroy();});
      res.on('close',()=>{if(!res.writableEnded)upstream.destroy();});
      upstream.end(req.method==='POST'?body:undefined);
    });
  }
  async stop(){
    for(const request of this.requests)request.destroy();
    if(!this.server)return;
    const closed=new Promise(resolve=>this.server.close(resolve));
    for(const socket of this.sockets)socket.destroy();
    await closed;this.server=undefined;this.apiKey=undefined;
  }
}
module.exports={LocalProxy};
