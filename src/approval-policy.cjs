'use strict';
const fs=require('node:fs');
const path=require('node:path');
const {atomicWrite}=require('./settings.cjs');
const {VISUAL_BROWSER_ACTIONS}=require('./browser-visual-result.cjs');
const MODES=new Set(['ask','allow']);
const NATIVE=new Set(['item/commandExecution/requestApproval','item/fileChange/requestApproval','execCommandApproval','applyPatchApproval']);
const WEB_TOOLS=new Set(['web_search','web_fetch','browser_open','browser_read','browser_click','browser_fill','browser_close','browser_upload','browser_session_clear','browser_tabs',...VISUAL_BROWSER_ACTIONS]);
const object=v=>!!v&&typeof v==='object'&&!Array.isArray(v)&&[Object.prototype,null].includes(Object.getPrototypeOf(v));
const id=v=>typeof v==='string'&&v.length>0&&v.length<=200&&!/[\u0000-\u0020\u007f]/.test(v);
const keys=(v,allowed)=>object(v)&&Object.keys(v).every(k=>allowed.includes(k));
const samePath=(a,b)=>process.platform==='win32'?a.toLowerCase()===b.toLowerCase():a===b;
function validateOwner(v){
  if(!keys(v,['threadId','projectId','workspace'])||!id(v.threadId)||!id(v.projectId)||typeof v.workspace!=='string'||v.workspace.length>32768||/[\u0000-\u001f]/.test(v.workspace)||!path.isAbsolute(v.workspace)||/^[\\/]{2}/.test(v.workspace)||path.resolve(v.workspace)!==v.workspace)throw Error('승인 정책의 대화 소유 정보가 올바르지 않습니다.');
}
function validatePolicy(v){
  if(!keys(v,['version','defaultMode','overrides'])||v.version!==1||!MODES.has(v.defaultMode)||!Array.isArray(v.overrides)||v.overrides.length>4096)throw Error('지원하지 않거나 손상된 승인 정책입니다.');
  const seen=new Set();
  for(const x of v.overrides){
    if(!keys(x,['threadId','projectId','workspace','mode'])||!MODES.has(x.mode))throw Error('대화 승인 정책이 손상되었습니다.');
    validateOwner({threadId:x.threadId,projectId:x.projectId,workspace:x.workspace});
    if(seen.has(x.threadId))throw Error('대화 승인 정책이 중복되었습니다.');seen.add(x.threadId);
  }
  return v;
}
class ApprovalPolicyStore{
  constructor(dataRoot,{write=atomicWrite}={}){this.file=path.join(dataRoot,'approval-policy.json');this.write=write;}
  snapshot(){
    if(!fs.existsSync(this.file))return {version:1,defaultMode:'ask',overrides:[]};
    try{const st=fs.lstatSync(this.file);if(!st.isFile()||st.isSymbolicLink()||st.nlink>1||st.size>2*1024*1024)throw Error('파일 형식·크기 제한');return validatePolicy(JSON.parse(fs.readFileSync(this.file,'utf8')));}
    catch(error){throw Error('승인 정책을 읽을 수 없습니다. 자동 허용하지 않았으며 기존 파일을 유지했습니다: '+error.message);}
  }
  replace(value){
    validatePolicy(value);const text=JSON.stringify(value,null,2);if(Buffer.byteLength(text)>2*1024*1024)throw Error('승인 정책 크기 제한을 초과했습니다.');
    try{this.write(this.file,text);}catch(error){throw Error('승인 정책을 저장하지 못했습니다: '+error.message);}
  }
  get(owner){
    if(owner)validateOwner(owner);const v=this.snapshot();const override=owner&&v.overrides.find(x=>x.threadId===owner.threadId&&x.projectId===owner.projectId&&samePath(x.workspace,owner.workspace));
    return {defaultMode:v.defaultMode,chat:owner?{...owner,mode:override?.mode??'inherit',effectiveMode:override?.mode??v.defaultMode}:null};
  }
  set(input={},owner){
    if(!keys(input,['defaultMode','chatMode']))throw Error('승인 정책 변경 필드가 올바르지 않습니다.');
    const {defaultMode,chatMode}=input;if(defaultMode===undefined&&chatMode===undefined)throw Error('변경할 승인 모드를 지정하세요.');
    if(defaultMode!==undefined&&!MODES.has(defaultMode)||chatMode!==undefined&&!['inherit','ask','allow'].includes(chatMode))throw Error('승인 모드를 확인하세요.');
    if(chatMode!==undefined&&!owner)throw Error('저장된 대화를 선택한 뒤 승인 정책을 변경하세요.');
    if(owner)validateOwner(owner);const v=this.snapshot();
    if(defaultMode!==undefined)v.defaultMode=defaultMode;
    if(chatMode!==undefined){v.overrides=v.overrides.filter(x=>x.threadId!==owner.threadId);if(chatMode!=='inherit')v.overrides.push({...owner,mode:chatMode});}
    this.replace(v);return this.get(owner);
  }
}
function eligibleExecution(request,{trustedWeb=false}={}){
  if(!object(request)||!object(request.params))return false;
  if(NATIVE.has(request.method))return !Object.hasOwn(request.params,'availableDecisions')||Array.isArray(request.params.availableDecisions)&&request.params.availableDecisions.includes('accept');
  const p=request.params,s=p.requestedSchema;
  if(request.method!=='mcpServer/elicitation/request'||!trustedWeb||p.mode!=='form'||p.serverName!=='mydex_web'||typeof p.message!=='string')return false;
  const match=/^Allow the mydex_web MCP server to run tool "([a-z_]+)"\?$/.exec(p.message);
  return !!match&&match[0]===p.message&&WEB_TOOLS.has(match[1])&&keys(s,['type','properties','required','additionalProperties'])&&s.type==='object'&&object(s.properties)&&Object.keys(s.properties).length===0&&(!Object.hasOwn(s,'required')||Array.isArray(s.required)&&s.required.length===0)&&(!Object.hasOwn(s,'additionalProperties')||s.additionalProperties===false);
}
module.exports={ApprovalPolicyStore,eligibleExecution};
