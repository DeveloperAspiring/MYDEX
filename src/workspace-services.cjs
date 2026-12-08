'use strict';
const fs=require('node:fs');
const path=require('node:path');
const os=require('node:os');
const crypto=require('node:crypto');
const {spawnSync}=require('node:child_process');
const {TextDecoder}=require('node:util');

const MAX_FILE_BYTES=2*1024*1024,MAX_GIT_BYTES=1024*1024;
const GIT_NULL=process.platform==='win32'?'NUL':os.devNull;
const BLOCKED_SEGMENTS=new Set(['.git','.codex','.ssh','.aws','.azure','.gnupg','.kube','node_modules','models','.ollama']);
const BINARY_EXT=/\.(?:exe|dll|node|asar|zip|7z|gz|gguf|safetensors|bin|png|jpe?g|gif|webp|ico|pdf|mp[34]|wav|woff2?|ttf|otf|db|sqlite3?)$/i;
const hash=bytes=>crypto.createHash('sha256').update(bytes).digest('hex');
const key=value=>process.platform==='win32'?path.resolve(value).toLowerCase():path.resolve(value);
const within=(root,value)=>{const r=path.relative(key(root),key(value));return r===''||(!r.startsWith('..'+path.sep)&&r!=='..'&&!path.isAbsolute(r));};
const relative=(root,value)=>path.relative(root,value).split(path.sep).join('/');

function protectedRoots(){
  const roots=[process.env.ProgramFiles,process.env['ProgramFiles(x86)'],process.env.SystemRoot,process.env.WINDIR];
  if(process.platform==='win32')roots.push('C:/Program Files','C:/Program Files (x86)','C:/Windows');
  if(process.env.USERPROFILE)for(const p of ['.codex','.agents','.ssh','.aws','.azure','.gnupg','.kube','.config','AppData/Local/OpenAI','AppData/Roaming/Codex','AppData/Roaming/ChatGPT'])roots.push(path.join(process.env.USERPROFILE,p));
  return roots.filter(value=>typeof value==='string'&&value&&path.isAbsolute(value));
}
function denyProtected(value){if(protectedRoots().some(root=>within(root,value)))throw Error('원본 설치물·시스템·사용자 인증 경로는 작업 파일로 열 수 없습니다.');}
function noLinkAncestors(absolute){
  const parsed=path.parse(absolute);let current=parsed.root;
  for(const name of absolute.slice(parsed.root.length).split(path.sep).filter(Boolean)){
    current=path.join(current,name);const stat=fs.lstatSync(current);if(stat.isSymbolicLink())throw Error('심볼릭 링크나 junction 경로는 열 수 없습니다.');
  }
}
function findGit(){
  const candidates=[];
  if(process.platform==='win32')candidates.push(path.join(process.env.ProgramFiles||'C:/Program Files','Git/cmd/git.exe'));
  for(const folder of (process.env.PATH||'').split(path.delimiter).filter(Boolean))candidates.push(path.join(folder,process.platform==='win32'?'git.exe':'git'));
  return candidates.find(file=>{try{return fs.statSync(file).isFile();}catch{return false;}})||null;
}
function decode(bytes){if(bytes.includes(0))throw Error('바이너리 파일은 텍스트 편집기로 열 수 없습니다.');try{return new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(bytes);}catch{throw Error('UTF-8 텍스트 파일만 지원합니다.');}}

class WorkspaceServices {
  constructor({workspace,protectedPaths=[]}){
    if(typeof workspace!=='string'||!path.isAbsolute(workspace)||/^[\\/]{2}|[\u0000-\u001f]/.test(workspace))throw Error('로컬 프로젝트의 절대 경로를 선택하세요.');
    this.workspace=path.resolve(workspace);if(key(this.workspace)===key(path.parse(this.workspace).root))throw Error('드라이브 전체 대신 프로젝트 폴더를 선택하세요.');denyProtected(this.workspace);noLinkAncestors(this.workspace);
    if(!fs.lstatSync(this.workspace).isDirectory())throw Error('프로젝트 폴더가 없습니다.');
    this.realWorkspace=fs.realpathSync.native(this.workspace);denyProtected(this.realWorkspace);
    if(!Array.isArray(protectedPaths)||protectedPaths.some(p=>typeof p!=='string'||!path.isAbsolute(p)))throw Error('앱 전용 보호 경로를 확인하세요.');
    this.protectedPaths=[...new Set(protectedPaths.flatMap(p=>[path.resolve(p),...(fs.existsSync(p)?[fs.realpathSync.native(p)]:[])]))];
    this.gitExecutable=findGit();this.capabilitiesGit=!!this.gitExecutable;
  }
  resolve(value,{allowRoot=false,allowGit=false,allowMissing=false}={}){
    if(typeof value!=='string'||value.length>4096||/[\u0000-\u001f]/.test(value)||path.isAbsolute(value)||path.win32.isAbsolute(value))throw Error('프로젝트 내부 상대 경로만 사용할 수 있습니다.');
    const parts=value.split(/[\\/]/).filter(part=>part&&part!=='.');
    if(parts.some(part=>part==='..'||part.includes(':')||/[. ]$/.test(part)||/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part)||(BLOCKED_SEGMENTS.has(part.toLowerCase())&&!(allowGit&&part.toLowerCase()==='.git'))))throw Error('지원하지 않거나 보호된 파일 경로입니다.');
    if(!parts.length&&!allowRoot)throw Error('파일 경로를 선택하세요.');
    const absolute=path.join(this.workspace,...parts);if(!within(this.workspace,absolute))throw Error('프로젝트 밖 경로는 사용할 수 없습니다.');denyProtected(absolute);if(this.protectedPaths.some(root=>within(root,absolute)))throw Error('앱 전용 데이터 경로는 프로젝트 파일로 열 수 없습니다.');
    noLinkAncestors(this.workspace);if(key(fs.realpathSync.native(this.workspace))!==key(this.realWorkspace))throw Error('프로젝트 경로가 변경되었습니다. 다시 선택하세요.');
    let current=this.workspace;
    for(let i=0;i<parts.length;i++){
      current=path.join(current,parts[i]);let stat;
      try{stat=fs.lstatSync(current);}catch(error){if(allowMissing&&error.code==='ENOENT')return {absolute,path:parts.join('/'),stat:null};throw error;}
      if(stat.isSymbolicLink())throw Error('심볼릭 링크나 junction 경로는 열 수 없습니다.');
      if(i<parts.length-1&&!stat.isDirectory())throw Error('상위 경로가 폴더가 아닙니다.');
    }
    const actual=fs.realpathSync.native(absolute);if(!within(this.realWorkspace,actual))throw Error('프로젝트 밖 경로는 사용할 수 없습니다.');denyProtected(actual);if(this.protectedPaths.some(root=>within(root,actual)))throw Error('앱 전용 데이터 경로는 프로젝트 파일로 열 수 없습니다.');
    const stat=fs.lstatSync(absolute);if(stat.isFile()&&stat.nlink>1)throw Error('다른 경로와 연결된 hard link 파일은 열 수 없습니다.');
    return {absolute,path:parts.join('/'),stat};
  }
  tree({relativePath=''}={}){
    const target=this.resolve(relativePath,{allowRoot:true});if(!target.stat.isDirectory())throw Error('폴더를 선택하세요.');
    const found=[];let skippedLinks=0,truncated=false,inspected=0;const directory=fs.opendirSync(target.absolute);
    try{let entry;while((entry=directory.readSync())){
      if(++inspected>2000){truncated=true;break;}
      if(BLOCKED_SEGMENTS.has(entry.name.toLowerCase()))continue;
      const child=path.join(target.absolute,entry.name),stat=fs.lstatSync(child);if(stat.isSymbolicLink()||(stat.isFile()&&stat.nlink>1)){skippedLinks++;continue;}
      if([...protectedRoots(),...this.protectedPaths].some(root=>within(root,child)))continue;
      if(stat.isFile()||stat.isDirectory())found.push({name:entry.name,path:relative(this.workspace,child),type:stat.isDirectory()?'directory':'file'});
      if(found.length>500){truncated=true;break;}
    }}finally{directory.closeSync();}
    found.sort((a,b)=>Number(b.type==='directory')-Number(a.type==='directory')||a.name.localeCompare(b.name));
    return {path:target.path,entries:found.slice(0,500),truncated,skippedLinks};
  }
  bytes(value,{maxBytes=MAX_FILE_BYTES}={}){
    const target=this.resolve(value);if(!target.stat.isFile())throw Error('일반 파일을 선택하세요.');if(target.stat.size>maxBytes)throw Error(`파일은 ${maxBytes/(1024*1024)}MB 이하만 열 수 있습니다.`);
    const fd=fs.openSync(target.absolute,fs.constants.O_RDONLY|(fs.constants.O_NOFOLLOW||0));
    try{const stat=fs.fstatSync(fd);if(!stat.isFile()||stat.nlink>1||stat.dev!==target.stat.dev||stat.ino!==target.stat.ino||stat.size>maxBytes)throw Error('파일이 변경되었거나 안전하게 열 수 없습니다.');const verified=this.resolve(value);if(verified.stat.dev!==stat.dev||verified.stat.ino!==stat.ino)throw Error('파일 경로가 변경되었습니다.');const buffer=Buffer.alloc(Math.min(stat.size+1,maxBytes+1));let read=0,count;while(read<buffer.length&&(count=fs.readSync(fd,buffer,read,buffer.length-read,read))>0)read+=count;if(read!==stat.size||fs.fstatSync(fd).size!==stat.size)throw Error('읽는 동안 파일이 변경되었습니다. 다시 열어 주세요.');return {...target,bytes:buffer.subarray(0,read)};}finally{fs.closeSync(fd);}
  }
  read({path:value}={}){const file=this.bytes(value);return {path:file.path,content:decode(file.bytes),hash:hash(file.bytes)};}
  image({path:value}={}){
    const file=this.bytes(value,{maxBytes:8*1024*1024}),bytes=file.bytes,ext=path.extname(file.path).toLowerCase();let mime;
    if(ext==='.png'&&bytes.length>=33&&bytes.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10]))&&bytes.subarray(12,16).toString('ascii')==='IHDR')mime='image/png';
    else if(['.jpg','.jpeg'].includes(ext)&&bytes.length>=4&&bytes[0]===255&&bytes[1]===216&&bytes[2]===255)mime='image/jpeg';
    else if(ext==='.gif'&&bytes.length>=13&&['GIF87a','GIF89a'].includes(bytes.subarray(0,6).toString('ascii')))mime='image/gif';
    else if(ext==='.webp'&&bytes.length>=16&&bytes.subarray(0,4).toString('ascii')==='RIFF'&&bytes.subarray(8,12).toString('ascii')==='WEBP'&&['VP8 ','VP8L','VP8X'].includes(bytes.subarray(12,16).toString('ascii')))mime='image/webp';
    else throw Error('PNG·JPEG·GIF·WebP 이미지의 확장자와 실제 형식이 일치해야 합니다. SVG·HTML은 미리 볼 수 없습니다.');
    return {path:file.path,mime,dataUrl:`data:${mime};base64,${bytes.toString('base64')}`};
  }
  write({path:value,content,expectedHash}={}){
    if(typeof content!=='string'||Buffer.byteLength(content,'utf8')>MAX_FILE_BYTES||content.includes('\0')||decode(Buffer.from(content,'utf8'))!==content)throw Error('저장할 UTF-8 텍스트 크기나 형식이 올바르지 않습니다.');
    if(typeof expectedHash!=='string'||!/^[a-f0-9]{64}$/i.test(expectedHash))throw Error('파일을 먼저 열고 버전 해시를 함께 보내세요.');
    const original=this.bytes(value);decode(original.bytes);if(hash(original.bytes)!==expectedHash.toLowerCase())throw Error('다른 작업에서 파일이 변경되었습니다. 다시 열어 병합하세요.');
    const temporary=path.join(path.dirname(original.absolute),'.mydex-save-'+crypto.randomBytes(12).toString('hex')+'.tmp');let fd;
    try{
      fd=fs.openSync(temporary,'wx',original.stat.mode&0o777);fs.writeFileSync(fd,content,'utf8');fs.fsyncSync(fd);fs.closeSync(fd);fd=undefined;
      const current=this.bytes(value);if(current.stat.dev!==original.stat.dev||current.stat.ino!==original.stat.ino||hash(current.bytes)!==expectedHash.toLowerCase())throw Error('저장 중 원본이 변경되었습니다. 다시 열어 병합하세요.');
      this.resolve(relative(this.workspace,path.dirname(temporary)),{allowRoot:true});fs.renameSync(temporary,original.absolute);
      return this.read({path:value});
    }finally{if(fd!==undefined)fs.closeSync(fd);try{fs.unlinkSync(temporary);}catch(error){if(error.code!=='ENOENT')throw error;}}
  }
  search({query}={}){
    if(typeof query!=='string'||!query.trim()||query.length>200)throw Error('검색어는 1~200자의 텍스트여야 합니다.');
    const needle=query.toLowerCase(),matches=[];let files=0,total=0,truncated=false;const started=Date.now(),queue=[''];
    while(queue.length){if(files>=2000||total>=16*1024*1024||Date.now()-started>1500||matches.length>=200){truncated=true;break;}const directory=queue.shift();let entries;try{entries=this.tree({relativePath:directory});}catch{continue;}if(entries.truncated)truncated=true;
      for(const entry of entries.entries){if(entry.name.startsWith('.')||BLOCKED_SEGMENTS.has(entry.name.toLowerCase()))continue;if(entry.type==='directory'){queue.push(entry.path);continue;}if(BINARY_EXT.test(entry.name))continue;files++;
        let file,text;try{file=this.bytes(entry.path);if(file.bytes.length>512*1024)continue;text=decode(file.bytes);}catch{continue;}total+=file.bytes.length;
        if(files>2000||total>16*1024*1024||Date.now()-started>1500){truncated=true;break;}
        const lines=text.split(/\r?\n/);for(let index=0;index<lines.length;index++){const at=lines[index].toLowerCase().indexOf(needle);if(at>=0){matches.push({path:entry.path,line:index+1,text:lines[index].slice(Math.max(0,at-80),at+220)});if(matches.length>=200){truncated=true;break;}}}
        if(truncated&&matches.length>=200)break;
      }
    }
    return {matches,truncated};
  }
  gitContext(){
    if(!this.gitExecutable)throw Error('Git 실행 파일이 없어 Git 기능을 사용할 수 없습니다.');
    let git;try{git=this.resolve('.git',{allowGit:true});}catch(error){if(error.code==='ENOENT')return null;throw error;}
    let directory=git.absolute,commonDirectory=git.absolute;
    if(!git.stat.isDirectory()){
      if(!git.stat.isFile()||git.stat.nlink>1||git.stat.size>4096)throw Error('Git worktree 포인터가 안전한 일반 파일이 아닙니다.');
      const pointer=fs.readFileSync(git.absolute,'utf8').trim(),match=/^gitdir: ([^\r\n]+)$/.exec(pointer);if(!match||match[1].includes('\0'))throw Error('지원하지 않는 Git worktree 포인터입니다.');
      directory=path.resolve(this.workspace,match[1]);if(path.basename(path.dirname(directory)).toLowerCase()!=='worktrees'||path.basename(path.dirname(path.dirname(directory))).toLowerCase()!=='.git')throw Error('프로젝트와 관계없는 Git worktree 포인터는 사용할 수 없습니다.');
      const checkAncestors=value=>{const root=path.parse(value).root;let current=root;for(const part of value.slice(root.length).split(path.sep).filter(Boolean)){current=path.join(current,part);const st=fs.lstatSync(current);if(st.isSymbolicLink())throw Error('Git 메타데이터 경로에 심볼릭 링크나 junction이 있습니다.');}};
      denyProtected(directory);if(this.protectedPaths.some(root=>within(root,directory)))throw Error('앱 전용 데이터 경로를 참조할 수 없습니다.');checkAncestors(directory);if(!fs.statSync(directory).isDirectory())throw Error('Git worktree metadata directory is missing.');
      const back=path.join(directory,'gitdir');if(!fs.lstatSync(back).isFile()||fs.lstatSync(back).nlink!==1||fs.lstatSync(back).size>4096||key(path.resolve(directory,fs.readFileSync(back,'utf8').trim()))!==key(git.absolute))throw Error('Git worktree 역방향 포인터가 일치하지 않습니다.');
      const commonFile=path.join(directory,'commondir');if(!fs.lstatSync(commonFile).isFile()||fs.lstatSync(commonFile).nlink!==1||fs.lstatSync(commonFile).size>4096)throw Error('Git worktree 공용 디렉터리를 확인할 수 없습니다.');
      const commonText=fs.readFileSync(commonFile,'utf8').trim();if(path.isAbsolute(commonText)||!commonText)throw Error('외부 공용 Git 디렉터리는 지원하지 않습니다.');commonDirectory=path.resolve(directory,commonText);checkAncestors(commonDirectory);
      denyProtected(commonDirectory);if(this.protectedPaths.some(root=>within(root,commonDirectory))||key(commonDirectory)!==key(path.dirname(path.dirname(directory)))||path.basename(commonDirectory).toLowerCase()!=='.git'||!fs.statSync(commonDirectory).isDirectory())throw Error('지원하지 않는 공용 Git 디렉터리입니다.');
    }
    const queue=[...new Set([directory,commonDirectory])],started=Date.now();let count=0;
    while(queue.length){const dir=queue.shift(),handle=fs.opendirSync(dir);try{let e;while((e=handle.readSync())){if(++count>20000||Date.now()-started>1500)throw Error('Git 메타데이터 안전 검사 한도를 초과했습니다.');const child=path.join(dir,e.name),stat=fs.lstatSync(child);if(stat.isSymbolicLink()||(stat.isFile()&&stat.nlink>1))throw Error('연결된 Git 메타데이터는 사용할 수 없습니다.');if(stat.isDirectory())queue.push(child);}}finally{handle.closeSync();}}
    const disabledFilters=[];
    for(const file of [path.join(commonDirectory,'config'),path.join(directory,'config.worktree')]){
      if(!fs.existsSync(file))continue;const stat=fs.statSync(file);if(stat.size>262144)throw Error('Git 설정 안전 검사 한도를 초과했습니다.');const config=decode(fs.readFileSync(file));
      if(/^\s*\[\s*include(?:if)?(?:\s|\])/im.test(config))throw Error('외부 설정 include가 있는 Git 저장소는 안전한 읽기 기능에서 지원하지 않습니다.');
      for(const m of config.matchAll(/^\s*\[\s*filter\s+"([^"\r\n]+)"\s*\]/gmi)){if(!/^[A-Za-z0-9_.-]{1,80}$/.test(m[1]))throw Error('지원하지 않는 Git 필터 설정입니다.');for(const field of ['clean','smudge','process'])disabledFilters.push('-c',`filter.${m[1]}.${field}=`);disabledFilters.push('-c',`filter.${m[1]}.required=false`);}
    }
    for(const file of [path.join(commonDirectory,'objects/info/alternates'),path.join(commonDirectory,'objects/info/http-alternates')]){if(fs.existsSync(file)){if(fs.statSync(file).size>4096||fs.readFileSync(file,'utf8').trim())throw Error('별도 객체나 외부 공용 디렉터리를 참조하는 Git 저장소는 지원하지 않습니다.');}}
    return {directory,commonDirectory,disabledFilters};
  }
  runGit(args,{allowFailure=false,input,raw=false}={}){
    const context=this.gitContext();if(!context)return null;
    const env={};for(const name of ['PATH','SystemRoot','SYSTEMROOT','WINDIR','TEMP','TMP','PATHEXT'])if(process.env[name])env[name]=process.env[name];
    Object.assign(env,{GIT_CONFIG_NOSYSTEM:'1',GIT_CONFIG_SYSTEM:GIT_NULL,GIT_CONFIG_GLOBAL:GIT_NULL,GIT_ATTR_NOSYSTEM:'1',GIT_TERMINAL_PROMPT:'0',GIT_OPTIONAL_LOCKS:'0',LC_ALL:'C.UTF-8'});
    const argv=['--no-pager','--no-optional-locks','--literal-pathspecs','--git-dir',context.directory,'--work-tree',this.workspace,'-c','core.fsmonitor=false','-c','core.hooksPath='+GIT_NULL,'-c','core.attributesFile='+GIT_NULL,'-c','diff.external=','-c','log.showSignature=false','-c','mailmap.file='+GIT_NULL,...context.disabledFilters,...args];
    const result=spawnSync(this.gitExecutable,argv,{cwd:this.workspace,env,windowsHide:true,shell:false,timeout:5000,maxBuffer:raw?8*1024*1024:MAX_GIT_BYTES,input});
    const truncated=result.error?.code==='ENOBUFS';if(result.error&&!truncated)throw Error(result.error.code==='ETIMEDOUT'?'Git 읽기 시간이 초과되었습니다.':'Git 읽기를 실행하지 못했습니다.');
    if(result.status!==0&&!truncated&&!allowFailure)throw Error('Git 읽기에 실패했습니다: '+String(result.stderr??'').slice(0,600));
    return {status:result.status,stdout:raw?Buffer.from(result.stdout??''):Buffer.from(result.stdout??'').subarray(0,MAX_GIT_BYTES).toString('utf8'),stderr:Buffer.from(result.stderr??'').toString('utf8').slice(0,600),truncated};
  }
  runGitMutation(args,{input,allowFailure=false,indexFile}={}){
    if(!Array.isArray(args)||args.some(arg=>typeof arg!=='string'||arg.includes('\0')))throw Error('Git 인수가 올바르지 않습니다.');
    const context=this.gitContext();if(!context)throw Error('선택한 프로젝트 안에 Git 저장소가 없습니다.');
    const env={};for(const name of ['PATH','SystemRoot','SYSTEMROOT','WINDIR','TEMP','TMP','PATHEXT'])if(process.env[name])env[name]=process.env[name];
    Object.assign(env,{GIT_CONFIG_NOSYSTEM:'1',GIT_CONFIG_SYSTEM:GIT_NULL,GIT_CONFIG_GLOBAL:GIT_NULL,GIT_ATTR_NOSYSTEM:'1',GIT_TERMINAL_PROMPT:'0',GIT_OPTIONAL_LOCKS:'0',LC_ALL:'C.UTF-8'});
    if(indexFile)env.GIT_INDEX_FILE=indexFile;
    const argv=['--no-pager','--no-optional-locks','--literal-pathspecs','--git-dir',context.directory,'--work-tree',this.workspace,'-c','core.fsmonitor=false','-c','core.hooksPath='+GIT_NULL,'-c','core.attributesFile='+GIT_NULL,'-c','diff.external=','-c','log.showSignature=false','-c','mailmap.file='+GIT_NULL,...context.disabledFilters,...args];
    const result=spawnSync(this.gitExecutable,argv,{cwd:this.workspace,env,windowsHide:true,shell:false,timeout:15000,maxBuffer:MAX_GIT_BYTES,input});
    if(result.error)throw Error(result.error.code==='ETIMEDOUT'?'Git 변경 시간이 초과되었습니다.':'Git 변경을 실행하지 못했습니다.');
    if(result.status!==0&&!allowFailure)throw Error('Git 변경에 실패했습니다: '+String(result.stderr??'').slice(0,600));
    return {status:result.status,stdout:Buffer.from(result.stdout??'').subarray(0,MAX_GIT_BYTES).toString('utf8'),stderr:Buffer.from(result.stderr??'').toString('utf8').slice(0,600)};
  }
  gitStatus({handoff=false}={}){
    if(!this.capabilitiesGit)return {isRepository:false,branch:null,entries:[],capabilitiesGit:false};
    const result=this.runGit([...(handoff?['-c','status.renames=false']:[]),'status','--porcelain=v1','-z','--branch','--untracked-files=all',handoff?'--ignore-submodules=none':'--ignore-submodules=all']);if(!result)return {isRepository:false,branch:null,entries:[],capabilitiesGit:true};
    const records=result.stdout.split('\0'),header=records.shift()??'',branch=header.replace(/^## /,'').replace(/^(?:No commits yet on |Initial commit on )/,'').split('...')[0],entries=[];
    for(let i=0;i<records.length;i++){const record=records[i];if(record.length<4)continue;const status=record.slice(0,2),file=record.slice(3);if(status.includes('R')||status.includes('C'))i++;if(entries.length>=1000)break;entries.push({path:file,status,staged:status[0]!==' '&&status[0]!=='?'});}
    return {isRepository:true,branch,entries,capabilitiesGit:true,truncated:result.truncated||entries.length>=1000};
  }
  gitDiff({path:value,staged=false}={}){
    if(typeof staged!=='boolean')throw Error('Git 비교 옵션이 올바르지 않습니다.');const selected=value===undefined?null:this.resolve(value,{allowMissing:true}).path;
    const result=this.runGit(['diff','--binary','--full-index','--no-ext-diff','--no-textconv','--ignore-submodules=all','--no-color',...(staged?['--cached']:[]),'--',...(selected?[selected]:[])]);if(!result)throw Error('선택한 프로젝트 안에 Git 저장소가 없습니다.');return {diff:result.stdout,truncated:result.truncated};
  }
  gitLog(){
    const result=this.runGit(['log','-20','--no-show-signature','--format=%H%x00%cs%x00%s%x00'],{allowFailure:true});if(!result)throw Error('선택한 프로젝트 안에 Git 저장소가 없습니다.');if(result.status!==0){if(/does not have any commits yet|bad default revision|unknown revision/i.test(result.stderr))return {commits:[]};throw Error('Git 기록을 읽을 수 없습니다: '+result.stderr);}
    const fields=result.stdout.split('\0'),commits=[];for(let i=0;i+2<fields.length;i+=3){const id=fields[i].trim();if(/^[a-f0-9]{40,64}$/i.test(id))commits.push({id,date:fields[i+1],subject:fields[i+2]});}return {commits,truncated:result.truncated};
  }
}

module.exports={WorkspaceServices,MAX_FILE_BYTES,protectedRoots};
