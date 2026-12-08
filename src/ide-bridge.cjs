'use strict';
const http=require('node:http'),crypto=require('node:crypto');
const {WorkspaceServices}=require('./workspace-services.cjs');
const secret=()=>crypto.randomBytes(24).toString('base64url');
class IdeBridge {
  constructor(sessions){this.sessions=sessions;this.grant=null;this.server=null;}
  revoke(){this.grant=null;}
  status(){const g=this.grant;return {paired:!!g?.token,include:!!g?.include,files:g?.files.map(f=>f.path)??[],selection:g?.selection?.path??null};}
  sameWorkspace(c,workspace){return c.conversations.isSameProjectPath(c.settings(true).workspace,workspace);}
  async listen(){
    if(!this.listening){
      this.server=http.createServer((req,res)=>this.handle(req,res));
      this.server.requestTimeout=8000;this.server.headersTimeout=8000;
      this.listening=new Promise((resolve,reject)=>{this.server.once('error',reject);this.server.listen(0,'127.0.0.1',()=>resolve(this.server.address().port));});
    }
    return this.listening;
  }
  async invoke(method,p){
    if(method==='ide:status')return this.status();
    if(method==='ide:disconnect'){this.revoke();return this.status();}
    if(method==='ide:include'){
      if(!this.grant?.token||typeof p.enabled!=='boolean')throw Error('편집기를 먼저 연결하세요.');
      this.grant.include=p.enabled;return this.status();
    }
    if(method!=='ide:pair')throw Error('지원하지 않는 IDE 요청입니다.');
    const port=await this.listen(),c=this.sessions.current;
    const workspace=c.settings().workspace;
    this.grant={workspace,code:secret(),expires:Date.now()+120000,files:[],selection:null,include:true};
    return {code:port+'.'+this.grant.code};
  }
  async handle(req,res){
    const respond=(status,value)=>{res.writeHead(status,{'content-type':'application/json','cache-control':'no-store'});res.end(JSON.stringify(value));};
    try{
      const g=this.grant,c=this.sessions.current;
      if(req.socket.remoteAddress!=='127.0.0.1'||req.headers.host!=='127.0.0.1:'+this.server.address().port||req.headers.origin||req.method!=='POST'||!g||!this.sameWorkspace(c,g.workspace))return respond(403,{error:'IDE 연결이 필요합니다.'});
      const pairing=req.url==='/pair',key=pairing?g.code:g.token;
      if(!key||req.headers.authorization!=='Bearer '+key||pairing&&Date.now()>g.expires)return respond(403,{error:'연결 코드가 올바르지 않거나 만료되었습니다.'});
      let size=0,blocks=[];for await(const b of req){size+=b.length;if(size>131072)return respond(413,{error:'IDE 메시지가 너무 큽니다.'});blocks.push(b);}
      const data=JSON.parse(Buffer.concat(blocks).toString('utf8')||'{}');
      if(this.grant!==g || c!==this.sessions.current || !this.sameWorkspace(c,g.workspace) || (pairing?g.code:g.token)!==key)throw Error('연결 상태가 바뀌었습니다.');
      if(pairing){
        if(!data.workspace||!c.conversations.isSameProjectPath(data.workspace,g.workspace))throw Error('Mydex와 같은 프로젝트 폴더를 여세요.');
        g.code=null;g.token=secret();return respond(200,{token:g.token});
      }
      if(req.url==='/context'){
        const reader=new WorkspaceServices({workspace:g.workspace,protectedPaths:[c.dataRoot]});
        if(!Array.isArray(data.files)||data.files.length>8)throw Error('편집기 파일 목록을 확인하세요.');
        const files=data.files.map(name=>{const result=reader.read({path:name});return {path:result.path,text:result.content.slice(0,4000)};});
        let selection=null;
        if(data.selection){
          const s=data.selection;if(!files.some(f=>f.path===s.path)||typeof s.text!=='string'||s.text.length>16000||!Number.isInteger(s.line)||s.line<1)throw Error('선택 영역을 확인하세요.');
          selection={path:s.path,line:s.line,text:s.text};
        }
        g.files=files;g.selection=selection;
        this.sessions.emit('event',{type:'ide-context',...this.status()});return respond(200,this.status());
      }
      if(req.url==='/disconnect'){this.revoke();return respond(200,{ok:true});}
      const threadId=c.viewThreadId;
      if(!threadId)throw Error('Mydex에서 대화를 먼저 여세요.');
      const chat=c.conversations.chat(threadId);
      if(!c.conversations.isSameProjectPath(c.conversations.project(chat.projectId).path,g.workspace))throw Error('다른 프로젝트의 대화입니다.');
      if(req.url==='/chat')return respond(200,{threadId,title:chat.title,status:chat.status,messages:chat.messages.filter(m=>m.role==='user'||m.role==='assistant').slice(-30).map(m=>({role:m.role,text:m.text.slice(-8000)}))});
      if(req.url==='/send'){
        if(data.threadId!==threadId||typeof data.text!=='string'||!data.text.trim()||data.text.length>64000)throw Error('대화가 변경되었거나 메시지가 올바르지 않습니다.');
        const work=this.sessions.invoke('chat:send',{threadId,text:data.text});
        const result=await work;
        this.sessions.emit('event',{type:'ide-message',threadId,text:data.text});
        return respond(200,{threadId,turn:result.turn});
      }
      return respond(404,{error:'지원하지 않는 IDE 작업입니다.'});
    }catch(error){respond(400,{error:String(error.message).slice(0,400)});}
  }
  context(c,threadId){
    const g=this.grant;
    if(!g?.include||!g.token||c!==this.sessions.current||c.viewThreadId!==threadId||!this.sameWorkspace(c,g.workspace)||!g.files.length)return '';
    const files=g.files.map(f=>'파일 '+f.path+'\n'+f.text);
    if(g.selection)files.push('선택 영역 '+g.selection.path+' L'+g.selection.line+'\n'+g.selection.text);
    return '\n\n[사용자가 공유한 편집기 문맥]\n'+files.join('\n\n');
  }
  async close(){this.revoke();if(this.server){const server=this.server;this.server=null;this.listening=null;server.closeAllConnections();await new Promise(resolve=>server.close(resolve));}}
}
module.exports={IdeBridge};
