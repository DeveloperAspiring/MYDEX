'use strict';
const path = require('node:path');
const crypto = require('node:crypto');
const { WorkspaceServices } = require('./workspace-services.cjs');

function validSize(size) {
  return Number.isInteger(size?.cols) && size.cols >= 10 && size.cols <= 500 &&
    Number.isInteger(size?.rows) && size.rows >= 2 && size.rows <= 200;
}
const ownedId = value => /^mydex-pty-[a-f0-9]{24}$/.test(value);
const shell = () => path.join(process.env.SystemRoot || 'C:\\Windows','System32','WindowsPowerShell','v1.0','powershell.exe');
function validatePtyRequest(method, p, options) {
  if (!ownedId(p.processId)) throw Error('대화 터미널 ID가 올바르지 않습니다.');
  const only = (...keys) => Object.keys(p).every(k => keys.includes(k));
  if (method === 'command/exec/write' && only('processId','deltaBase64') && typeof p.deltaBase64 === 'string' && /^[A-Za-z0-9+/]*={0,2}$/.test(p.deltaBase64) && p.deltaBase64.length <= 65536) return;
  if (method === 'command/exec/resize' && only('processId','size') && validSize(p.size)) return;
  if (method === 'command/exec/terminate' && only('processId')) return;
  if (method === 'command/exec' && only('processId','command','cwd','sandboxPolicy','tty','size','streamStdin','streamStdoutStderr','disableTimeout','disableOutputCap') &&
      p.tty === true && p.disableTimeout === true && p.disableOutputCap === true && p.streamStdin === true && p.streamStdoutStderr === true && validSize(p.size) &&
      p.cwd === options.cwd && JSON.stringify(p.command) === JSON.stringify([shell(),'-NoLogo','-NoProfile']) &&
      p.sandboxPolicy?.type === 'workspaceWrite' && p.sandboxPolicy.networkAccess === false && Object.keys(p.sandboxPolicy).length === 3 &&
      JSON.stringify(p.sandboxPolicy.writableRoots) === JSON.stringify([options.cwd])) return;
  throw Error('대화 터미널의 허용 범위를 벗어났습니다.');
}
class InteractiveTerminals {
  constructor(controller) { this.controller = controller; this.sessions = new Map(); }
  owner(threadId) {
    const c = this.controller, chat = c.conversations.chat(threadId), project = c.conversations.project(chat.projectId);
    if (!c.conversations.isSameProjectPath(project.path,c.settings().workspace)) throw Error('먼저 대화의 프로젝트를 선택하세요.');
    return project.path;
  }
  snapshot(session) {
    if (!session) return null;
    return {threadId:session.threadId,id:session.id,active:session.active,sequence:session.sequence,
      output:session.buffer.toString('base64'),exitCode:session.exitCode ?? null,error:session.error || null};
  }
  async open(p) {
    const workspace = this.owner(p.threadId), size = {cols:p.cols ?? 80,rows:p.rows ?? 24};
    if (!validSize(size)) throw Error('터미널 크기를 확인하세요.');
    new WorkspaceServices({workspace,protectedPaths:[this.controller.dataRoot]});
    let previous=this.sessions.get(p.threadId);
    if(previous?.active) return this.snapshot(previous);
    const engine = await this.controller.ensureEngine();
    previous=this.sessions.get(p.threadId);
    if(previous?.active) return this.snapshot(previous);
    if(engine.options.cwd!==workspace) throw Error('터미널의 프로젝트가 전환됐습니다.');
    const session={threadId:p.threadId,id:'mydex-pty-'+crypto.randomBytes(12).toString('hex'),engine,buffer:Buffer.alloc(0),sequence:0,active:true};
    this.sessions.set(p.threadId,session);
    const event = (type,extra={}) => this.controller.emit('event',{type,threadId:p.threadId,id:session.id,sequence:session.sequence,...extra});
    const onOutput = notice => {
      if(notice.method!=='command/exec/outputDelta' || notice.params?.processId!==session.id) return;
      const bytes=Buffer.from(notice.params.deltaBase64,'base64');
      session.buffer=Buffer.concat([session.buffer,bytes]).subarray(-262144);
      session.sequence++;
      event('pty-output',{delta:bytes.toString('base64')});
    };
    engine.on('notification',onOutput);
    session.done=engine.request('command/exec',{processId:session.id,command:[shell(),'-NoLogo','-NoProfile'],cwd:workspace,
      sandboxPolicy:{type:'workspaceWrite',writableRoots:[workspace],networkAccess:false},tty:true,size,
      streamStdin:true,streamStdoutStderr:true,disableTimeout:true,disableOutputCap:true})
      .then(r=>{session.exitCode=r.exitCode;},e=>{session.error=engine.redact(e.message);})
      .finally(()=>{session.active=false;engine.off('notification',onOutput);event('pty-exit',{exitCode:session.exitCode,error:session.error});});
    return this.snapshot(session);
  }
  async invoke(method,p) {
    if(method==='pty:open') return this.open(p);
    this.owner(p.threadId);
    const run=this.sessions.get(p.threadId);
    if(method==='pty:get') return this.snapshot(run);
    if(!run?.active || this.controller.engine!==run.engine) throw Error('대화 터미널이 종료됐습니다.');
    if(method==='pty:write'){
      if(typeof p.data!=='string'||!p.data.length||Buffer.byteLength(p.data)>32768) throw Error('터미널 입력 길이를 확인하세요.');
      return run.engine.request('command/exec/write',{processId:run.id,deltaBase64:Buffer.from(p.data).toString('base64')});
    }
    if(method==='pty:resize' && validSize(p)) return run.engine.request('command/exec/resize',{processId:run.id,size:{cols:p.cols,rows:p.rows}});
    if(method==='pty:close') return run.engine.request('command/exec/terminate',{processId:run.id});
    throw Error('지원하지 않는 터미널 명령입니다.');
  }
  async runCommand(workspace,command,threadId) {
    if(!threadId || !this.controller.conversations.isSameProjectPath(this.owner(threadId),workspace)) throw Error('이 명령을 실행할 프로젝트의 대화를 여세요.');
    await this.open({threadId});
    await this.invoke('pty:write',{threadId,data:command+'\r'});
    return {threadId,started:true};
  }
}
module.exports={InteractiveTerminals,validatePtyRequest,ownedId};
