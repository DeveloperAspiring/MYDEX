'use strict';

const fs=require('node:fs');
const path=require('node:path');
const crypto=require('node:crypto');
const {WorkspaceServices,protectedRoots}=require('./workspace-services.cjs');

const {snapshot,transferWork,stageToken,withReviewedIndex}=require('./project-handoff.cjs');

const HASH=/^[a-f0-9]{64}$/i;
const digest=value=>crypto.createHash('sha256').update(value).digest('hex');
const pathKey=value=>process.platform==='win32'?path.resolve(value).toLowerCase():path.resolve(value);
const within=(root,value)=>{const rel=path.relative(pathKey(root),pathKey(value));return rel===''||(!rel.startsWith('..'+path.sep)&&rel!=='..'&&!path.isAbsolute(rel));};
const blockedRoots=()=>protectedRoots();
const maxEnvironmentBytes=64*1024;

function hunkList(diff){
  const lines=diff.split(/(?<=\n)/),out=[];let fileHeader=[];
  for(let i=0;i<lines.length;i++){
    if(lines[i].startsWith('diff --git '))fileHeader=[lines[i]];
    else if(fileHeader.length&&(/^(?:index |--- |\+\+\+ )/.test(lines[i])))fileHeader.push(lines[i]);
    if(!lines[i].startsWith('@@ '))continue;
    const header=[...fileHeader,lines[i]];let end=i+1;
    while(end<lines.length&&!lines[end].startsWith('@@ ')&&!lines[end].startsWith('diff --git '))end++;
    const body=lines.slice(i+1,end),oldStart=Number(/@@ -(\d+)/.exec(lines[i])?.[1]||0),newStart=Number(/\+([0-9]+)/.exec(lines[i])?.[1]||0);let oldLine=oldStart,newLine=newStart;const changed=[];
    for(const raw of body){const value=raw.replace(/\r?\n$/,'');if(value==='\\ No newline at end of file'||!value)continue;const prefix=value[0],text=value.slice(1);if(prefix===' '){if(changed.length<400)changed.push({side:'new',line:newLine,text,context:true});oldLine++;newLine++;}else if(prefix==='-'){if(changed.length<400)changed.push({side:'old',line:oldLine,text});oldLine++;}else if(prefix==='+'){if(changed.length<400)changed.push({side:'new',line:newLine,text});newLine++;}}
    out.push({index:out.length,header:header.join(''),patch:header.join('')+body.join(''),oldStart,newStart,lines:changed,preview:body.filter(line=>/^[+-]/.test(line)).slice(0,12).map(line=>line.slice(0,400))});
  }
  return out;
}

function validateEnvironment(buffer){
  if(buffer.length>maxEnvironmentBytes)throw Error('.mydex/environment.json은 64KB 이하만 지원합니다.');
  let raw;try{raw=JSON.parse(buffer.toString('utf8'));}catch{throw Error('.mydex/environment.json 형식이 올바른 JSON이 아닙니다.');}
  if(!raw||Array.isArray(raw)||raw.version!==1||!Array.isArray(raw.actions)||raw.actions.length>30)throw Error('환경 작업은 version 1과 actions 목록을 사용해야 합니다.');
  const ids=new Set(),actions=raw.actions.map(item=>{
    if(!item||Array.isArray(item)||typeof item.id!=='string'||!/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/.test(item.id)||ids.has(item.id)||typeof item.title!=='string'||!item.title.trim()||item.title.length>100||typeof item.command!=='string'||!item.command.trim()||item.command.includes('\0')||Buffer.byteLength(item.command)>24000)throw Error('환경 작업에는 고유 ID, 제목, 24KB 이하 명령이 필요합니다.');
    ids.add(item.id);return {id:item.id,title:item.title.trim(),command:item.command};
  });
  if(raw.setup!==undefined&&(typeof raw.setup!=='string'||!ids.has(raw.setup)))throw Error('setup은 actions 항목의 id를 참조해야 합니다.');
  return {version:1,setup:raw.setup??null,actions};
}

class ProjectDevelopment{
  constructor(controller,{workspaceServices,terminalRun=async()=>{throw Error('프로젝트 전용 터미널을 사용할 수 없습니다.');},workspace}={}){
    this.controller=controller;this.workspaceServices=workspaceServices;this.terminalRun=terminalRun;this.workspacePath=workspace;
  }
  handles(method){return ['git:branches','git:worktrees','git:worktree:create','git:changes','git:stage','git:patch','git:revert','git:commit','git:handoff:preview','git:handoff','project:environment','project:environment:run'].includes(method);}
  workspace(){const value=this.workspacePath??this.controller?.settings?.().workspace;if(typeof value!=='string')throw Error('프로젝트를 먼저 선택하세요.');return path.resolve(value);}
  service(workspace=this.workspace()) {return this.workspaceServices?.(workspace)??new WorkspaceServices({workspace,protectedPaths:this.controller?.dataRoot?[this.controller.dataRoot]:[]});}
  branches(){
    const s=this.service(),status=s.gitStatus();if(!status.isRepository)throw Error('선택한 프로젝트 안에 Git 저장소가 없습니다.');
    const r=s.runGit(['for-each-ref','--format=%(refname:short)','refs/heads']);return {current:status.branch,branches:r.stdout.split(/\r?\n/).filter(Boolean).map(name=>({name,current:name===status.branch}))};
  }
  worktrees(){const s=this.service(),context=s.gitContext();if(!context)throw Error('선택한 프로젝트 안에 Git 저장소가 없습니다.');const result=s.runGit(['worktree','list','--porcelain']),records=[];let item=null;for(const line of result.stdout.split(/\r?\n/)){if(line.startsWith('worktree ')){if(item)records.push(item);item={workspace:path.resolve(line.slice(9)),branch:null,head:null};}else if(item&&line.startsWith('branch '))item.branch=line.slice(7).replace(/^refs\/heads\//,'');else if(item&&line.startsWith('HEAD '))item.head=line.slice(5);}if(item)records.push(item);return {worktrees:records.filter(record=>{try{return pathKey(this.service(record.workspace).gitContext().commonDirectory)===pathKey(context.commonDirectory);}catch{return false;}}).map(record=>({...record,current:pathKey(record.workspace)===pathKey(this.workspace())}))};}
  worktreeCreate({branch}={}){
    if(typeof branch!=='string'||branch.length>240||/[\u0000-\u001f\s~^:?*\[\\]/.test(branch)||branch.startsWith('-')||branch.startsWith('/')||branch.endsWith('/')||branch.includes('..')||branch.endsWith('.'))throw Error('기존 로컬 브랜치를 선택하세요.');
    const source=this.workspace(),s=this.service(source),status=s.gitStatus();if(!status.isRepository)throw Error('선택한 프로젝트 안에 Git 저장소가 없습니다.');
    const branches=this.branches().branches;if(!branches.some(item=>item.name===branch))throw Error('목록에 있는 로컬 브랜치를 기준으로 선택하세요.');const createdBranch=`mydex/${branch.replace(/[^a-zA-Z0-9._-]+/g,'-').replace(/^-+|-+$/g,'').slice(0,48)||'branch'}-${crypto.randomBytes(3).toString('hex')}`;
    const parent=path.dirname(source),base=path.join(parent,'.mydex-worktrees');for(const root of blockedRoots())if(within(root,base))throw Error('보호된 시스템·사용자 경로에는 worktree를 만들 수 없습니다.');
    for(const root of [path.parse(parent).root,...parent.slice(path.parse(parent).root.length).split(path.sep).filter(Boolean).map((_,i)=>path.join(path.parse(parent).root,...parent.slice(path.parse(parent).root.length).split(path.sep).filter(Boolean).slice(0,i+1)))] )if(fs.existsSync(root)&&fs.lstatSync(root).isSymbolicLink())throw Error('worktree 경로의 심볼릭 링크나 junction은 지원하지 않습니다.');
    try{fs.mkdirSync(base);}catch(error){if(error.code!=='EEXIST')throw error;const st=fs.lstatSync(base);if(!st.isDirectory()||st.isSymbolicLink())throw Error('기존 worktree 보관 경로가 안전한 폴더가 아닙니다.');}
    const slug=branch.replace(/[^a-zA-Z0-9._-]+/g,'-').replace(/^-+|-+$/g,'').slice(0,60)||'branch';let destination;
    for(let tries=0;tries<8;tries++){destination=path.join(base,`${path.basename(source)}-${slug}-${crypto.randomBytes(4).toString('hex')}`);if(!fs.existsSync(destination))break;destination=null;}
    if(!destination)throw Error('사용할 수 있는 새 worktree 경로를 찾지 못했습니다.');
    s.runGitMutation(['worktree','add','-b',createdBranch,'--',destination,branch]);
    return {workspace:destination,branch:createdBranch,baseBranch:branch,sourceWorkspace:source,changes:[]};
  }
  changes({path:value,staged=false}={}){
    const s=this.service();
    const version=()=>value===undefined?s.runGit(['ls-files','--stage','-z']):{stdout:stageToken(s,value)};
    const before=version(),result=s.gitDiff({path:value,staged}),after=version();
    if(before.stdout!==after.stdout)throw Error('검토하는 동안 저장소 상태가 달라졌습니다. 다시 열어 주세요.');
    const truncated=result.truncated||!!before.truncated||!!after.truncated;
    const hash=digest(JSON.stringify([result.diff,before.stdout]));
    return {...result,hash,stageHash:value!==undefined&&!truncated?before.stdout:null,truncated,hunks:hunkList(result.diff)};
  }
  handoffSnapshot(s=this.service()){return snapshot(s);}
  stage({path:value,staged=true,expectedHash}={}){
    const s=this.service();if(typeof staged!=='boolean'||typeof expectedHash!=='string'||!HASH.test(expectedHash))throw Error('변경 상태와 버전 해시를 다시 확인하세요.');const selected=s.resolve(value,{allowMissing:true}).path;
    withReviewedIndex(s,indexFile=>{
      if(this.changes({path:selected,staged:!staged}).stageHash!==expectedHash.toLowerCase())throw Error('저장소 상태가 바뀌었습니다. 변경 목록을 새로 고치세요.');
      s.runGitMutation(staged?['add','--',selected]:['reset','-q','--',selected],{indexFile});
      if(stageToken(s,selected)!==expectedHash.toLowerCase())throw Error('파일이 변경되었습니다. 변경 목록을 새로 고치세요.');
    },{publish:true});
    return {status:s.gitStatus(),hash:stageToken(s,selected)};
  }
  patch({path:value,staged=false,hunkIndex,expectedHash,action='stage'}={}){
    if(typeof staged!=='boolean'||!Number.isInteger(hunkIndex)||hunkIndex<0||!['stage','unstage','revert'].includes(action)||typeof expectedHash!=='string'||!HASH.test(expectedHash))throw Error('선택한 변경 정보가 올바르지 않습니다.');
    const s=this.service(),selected=s.resolve(value,{allowMissing:true}).path,current=this.changes({path:selected,staged});if(current.truncated||current.hash!==expectedHash.toLowerCase())throw Error('파일 변경이 달라졌습니다. diff를 새로 열어 주세요.');const hunk=hunkList(current.diff)[hunkIndex];if(!hunk)throw Error('선택한 diff 조각이 더 이상 없습니다.');
    const reverse=action==='unstage'||action==='revert';if(action==='revert'&&arguments[0]?.confirmed!==true)throw Error('되돌리기는 확인 후 실행해야 합니다.');const args=['apply','--recount','--whitespace=nowarn',...(staged||action==='stage'||action==='unstage'?['--cached']:[]),...(reverse?['--reverse']:[]),'-'];s.runGitMutation(args,{input:hunk.patch});return this.changes({path:selected,staged});
  }
  revert({path:value,staged=false,expectedHash,confirmed=false}={}){
    if(confirmed!==true)throw Error('되돌릴 파일과 변경 내용을 확인해야 합니다.');const s=this.service(),selected=s.resolve(value,{allowMissing:true}).path,result=this.changes({path:selected,staged});if(result.truncated||typeof expectedHash!=='string'||result.hash!==expectedHash.toLowerCase())throw Error('파일 변경이 달라졌습니다. diff를 새로 열어 주세요.');if(!result.diff)throw Error('되돌릴 변경이 없습니다.');s.runGitMutation(['apply','--recount','--whitespace=nowarn',...(staged?['--cached']:[]),'--reverse','-'],{input:result.diff});return {status:s.gitStatus()};
  }
  commit({message,expectedHash}={}){
    if(typeof message!=='string'||!message.trim()||message.trim().length>200||/[\u0000-\u001f]/.test(message)||typeof expectedHash!=='string'||!HASH.test(expectedHash))throw Error('커밋 메시지와 현재 스테이징 버전을 확인하세요.');const s=this.service();
    withReviewedIndex(s,indexFile=>{
      const diff=this.changes({staged:true});if(diff.truncated||!diff.diff||diff.hash!==expectedHash.toLowerCase())throw Error('스테이징 변경이 달라졌습니다. 내용을 새로 확인하세요.');
      try{s.runGitMutation(['commit','--no-gpg-sign','--no-verify','-m',message.trim()],{indexFile});}catch(error){
        if(/identity unknown|auto-detect email|empty ident name/i.test(error.message))throw Error('프로젝트 터미널에서 git config --local user.name "이름" 및 git config --local user.email "메일주소"를 설정한 뒤 커밋하세요.');throw error;
      }
    });return {status:s.gitStatus(),commits:s.gitLog().commits};
  }
  environment(){const s=this.service();let file;try{file=s.bytes('.mydex/environment.json',{maxBytes:maxEnvironmentBytes});}catch(error){if(error.code==='ENOENT')return {available:false,actions:[],setupAction:null};throw error;}const config=validateEnvironment(file.bytes);return {available:true,path:file.path,hash:digest(file.bytes),setupAction:config.actions.find(action=>action.id===config.setup)||null,actions:config.actions};}
  async runEnvironment({actionId,confirmed=false,threadId,expectedHash}={}){
    if(confirmed!==true)throw Error('저장소의 명령을 실행하기 전에 명령을 확인해야 합니다.');if(typeof actionId!=='string'||threadId!=null&&typeof threadId!=='string'||typeof expectedHash!=='string'||!HASH.test(expectedHash))throw Error('환경 작업을 선택하고 표시된 명령 버전을 확인하세요.');const workspace=this.workspace(),s=this.service(workspace),file=s.bytes('.mydex/environment.json',{maxBytes:maxEnvironmentBytes});if(digest(file.bytes)!==expectedHash.toLowerCase())throw Error('저장소 환경 작업이 달라졌습니다. 명령을 다시 확인하세요.');const action=validateEnvironment(file.bytes).actions.find(a=>a.id===actionId);if(!action)throw Error('저장소의 환경 작업 목록이 달라졌습니다. 다시 확인하세요.');return this.terminalRun(workspace,action.command,threadId??null);
  }
  async handoff({threadId,destination,expectedStatusHash}={}){
    const c=this.controller,source=path.resolve(this.workspace());if(!c?.conversations)throw Error('대화 저장소를 사용할 수 없습니다.');c.features?.guard?.();
    if(typeof threadId!=='string'||typeof destination!=='string'||!path.isAbsolute(destination)||!HASH.test(expectedStatusHash||''))throw Error('대화와 worktree를 선택한 뒤 변경 버전을 확인하세요.');
    const chat=c.conversations.chat(threadId);if(chat?.id!==threadId||chat.status!=='idle'&&chat.status!=='completed')throw Error('완료된 대화만 worktree 간에 옮길 수 있습니다.');
    const oldProject=c.conversations.project(chat.projectId);if(pathKey(oldProject.path)!==pathKey(source))throw Error('현재 프로젝트의 대화만 옮길 수 있습니다.');
    const target=path.resolve(destination);if(pathKey(target)===pathKey(source))throw Error('다른 worktree를 선택하세요.');
    const from=this.service(source),to=this.service(target),fromContext=from.gitContext(),toContext=to.gitContext();if(!fromContext||!toContext||pathKey(fromContext.commonDirectory)!==pathKey(toContext.commonDirectory))throw Error('같은 저장소에서 만든 Git worktree만 연결할 수 있습니다.');
    const listed=from.runGit(['worktree','list','--porcelain']);const registered=new Set(listed.stdout.split(/\r?\n/).filter(line=>line.startsWith('worktree ')).map(line=>pathKey(line.slice(9))));if(listed.truncated||!registered.has(pathKey(target))||!registered.has(pathKey(source))||pathKey(fromContext.directory)===pathKey(toContext.directory))throw Error('Git이 등록한 worktree인지 확인할 수 없습니다.');
    const snapshot=this.handoffSnapshot(from);if(snapshot.snapshotHash!==expectedStatusHash.toLowerCase())throw Error('파일 내용이나 저장소 인덱스가 달라졌습니다. handoff를 다시 준비하세요.');const targetSnapshot=this.handoffSnapshot(to);
    let destinationProject;
    const transferred=transferWork(from,to,snapshot,targetSnapshot,()=>{
      destinationProject=c.conversations.ensureProject(target);
      const stamp=new Date().toISOString();
      c.conversations.mutate(data=>{
        const live=data.chats.find(item=>item.id===threadId),old=data.projects.find(item=>item.id===oldProject.id),next=data.projects.find(item=>item.id===destinationProject.id);
        if(!live||!old||!next||pathKey(next.path)!==pathKey(target)||pathKey(old.path)!==pathKey(source)||live.projectId!==old.id||live.status!=='idle'&&live.status!=='completed')throw Error('대화가 옮기는 동안 변경되었습니다.');
        live.projectId=next.id;live.updatedAt=stamp;if(old.lastThreadId===threadId)old.lastThreadId=null;next.lastThreadId=threadId;next.updatedAt=stamp;data.selectedProjectId=next.id;return live;
      });
    },{threadId});
    c.historyChanged?.(destinationProject.id,threadId);c.historyChanged?.(oldProject.id,c.conversations.project(oldProject.id).lastThreadId);
    return {threadId,sourceWorkspace:source,workspace:target,projectId:destinationProject.id,...transferred};
  }
  async invoke(method,p){switch(method){case'git:branches':return this.branches();case'git:worktrees':return this.worktrees();case'git:worktree:create':return this.worktreeCreate(p);case'git:changes':return this.changes(p);case'git:stage':return this.stage(p);case'git:patch':return this.patch(p);case'git:revert':return this.revert(p);case'git:commit':return this.commit(p);case'git:handoff:preview':return this.handoffSnapshot();case'git:handoff':return this.handoff(p);case'project:environment':return this.environment();case'project:environment:run':return this.runEnvironment(p);default:throw Error('지원하지 않는 프로젝트 개발 작업입니다.');}}
}

module.exports={ProjectDevelopment,hunkList,validateEnvironment};
