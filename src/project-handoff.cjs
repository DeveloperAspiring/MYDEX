'use strict';

const fs=require('node:fs');
const path=require('node:path');
const crypto=require('node:crypto');
const digest=bytes=>crypto.createHash('sha256').update(bytes).digest('hex');
const MAX=8*1024*1024;
const missing={bytes:null,hash:null,mode:0};
const same=(a,b)=>a.hash===b.hash&&a.mode===b.mode;
const key=name=>process.platform==='win32'?name.toLowerCase():name;

function git(service,args,options) {
  const result=service.runGit(args,options);
  if(!result||result.status!==0||result.truncated)throw Error('Git 상태 전체를 확인할 수 없습니다. 변경 목록을 새로 고치세요.');
  return result.stdout;
}
function file(service,name) {
  const target=service.resolve(name,{allowMissing:true});
  if(target.path!==name||name.includes('\ufffd'))throw Error('Git 파일 경로를 확인할 수 없습니다.');
  if(!target.stat)return missing;
  const {bytes,stat}=service.bytes(name,{maxBytes:MAX});
  return {bytes,hash:digest(bytes),mode:stat.mode&0o777};
}
function regularBytes(name) {
  let stat;try{stat=fs.lstatSync(name);}catch(error){if(error.code==='ENOENT')return null;throw error;}
  if(!stat.isFile()||stat.nlink!==1||stat.size>64*1024*1024)throw Error('Git 인덱스를 안전하게 읽을 수 없습니다.');
  const fd=fs.openSync(name,fs.constants.O_RDONLY|(fs.constants.O_NOFOLLOW||0));
  try{const opened=fs.fstatSync(fd);if(opened.dev!==stat.dev||opened.ino!==stat.ino)throw Error('Git 메타데이터가 변경되었습니다.');return fs.readFileSync(fd);}finally{fs.closeSync(fd);}
}
const indexHash=bytes=>bytes===null?null:digest(bytes);
function checkRecovery(metadata) {
  const pending=fs.readdirSync(metadata).find(name=>/^mydex-handoff-[a-zA-Z0-9]{6}$/.test(name)&&fs.existsSync(path.join(metadata,name,'recovery.json')));
  if(pending)throw Error('이전 인계의 복구 사본을 먼저 확인하세요: '+path.join(metadata,pending));
}
function snapshot(service) {
  const status=service.gitStatus({handoff:true}),context=service.gitContext();
  if(!context||!status.isRepository||status.truncated)throw Error('Git 상태 전체를 확인할 수 없습니다.');
  checkRecovery(context.commonDirectory);
  if(['MERGE_HEAD','CHERRY_PICK_HEAD','REVERT_HEAD','rebase-apply','rebase-merge','sequencer'].some(name=>fs.existsSync(path.join(context.directory,name))))throw Error('진행 중인 Git 작업을 먼저 완료하세요.');
  const files=[],seen=new Set();
  for(const entry of status.entries) {
    if(![' M',' D','M ','MM','MD','A ','AM','AD','D ','??'].includes(entry.status))throw Error('특수 Git 변경은 handoff할 수 없습니다: '+entry.path);
    if(seen.has(entry.path))continue;
    const current=file(service,entry.path);
    files.push({path:entry.path,status:entry.status,mode:current.mode,contentHash:current.hash});
    seen.add(entry.path);
  }
  const head=git(service,['rev-parse','--verify','HEAD']).trim(),index=indexHash(regularBytes(path.join(context.directory,'index')));
  return {...status,files,indexHash:index,head,snapshotHash:digest(JSON.stringify([context.directory,head,index,status.entries,files]))};
}
function entries(service,args,pattern) {
  const records=git(service,args).split('\0').filter(Boolean),map=new Map();
  for(const record of records){const match=pattern.exec(record);if(!match)throw Error('Git 파일 정보를 읽을 수 없습니다.');map.set(match.groups.name,match.groups);}
  return map;
}
function layers(service) {
  const tree=entries(service,['ls-tree','-rz','HEAD'],/^(?<mode>\d+) \S+ (?<oid>[\da-f]+)\t(?<name>[\s\S]+)$/);
  const index=entries(service,['ls-files','-v','--stage','-z'],/^(?<flag>.) (?<mode>\d+) (?<oid>[\da-f]+) (?<stage>\d)\t(?<name>[\s\S]+)$/);
  return {tree,index};
}
const matches=(a,b)=>a?.oid===b?.oid&&a?.mode===b?.mode;
function checkedEntry(layer,name) {
  const entry=layer.get(name);
  if(entry&&(!['100644','100755'].includes(entry.mode)||entry.flag&&entry.flag!=='H'||entry.stage&&entry.stage!=='0'))throw Error('특수 Git 인덱스 또는 파일 모드는 인계할 수 없습니다: '+name);
  return entry;
}
function createFile(name,bytes,mode=0o600) {
  const fd=fs.openSync(name,'wx',mode);
  try{fs.writeFileSync(fd,bytes);fs.fchmodSync(fd,mode);fs.fsyncSync(fd);}finally{fs.closeSync(fd);}
}
function workspacePlan(from,to,source,target) {
  const src=layers(from),dst=layers(to),dirty=new Set(target.entries.map(entry=>key(entry.path)));
  const transfers=[];let bytesHeld=0;
  for(const item of source.files) {
    const name=item.path;
    if(dirty.has(key(name)))throw Error('대상 worktree에도 미커밋 변경이 있어 덮어쓰지 않습니다: '+name);
    const base=checkedEntry(src.tree,name),otherBase=checkedEntry(dst.tree,name),staged=checkedEntry(src.index,name),otherStaged=checkedEntry(dst.index,name);
    if(!matches(base,otherBase)||!matches(otherBase,otherStaged))throw Error('대상 브랜치의 기준 파일이 달라 충돌할 수 있습니다: '+name);
    const original=file(from,name),targetOriginal=file(to,name);
    if(original.hash!==item.contentHash||original.mode!==item.mode)throw Error('원본 파일이 달라졌습니다: '+name);
    if(!!otherBase!==(targetOriginal.bytes!==null))throw Error('대상 worktree에 같은 이름의 파일 또는 삭제 변경이 있습니다: '+name);
    if(otherBase&&git(to,['hash-object','--path='+name,'--stdin'],{input:targetOriginal.bytes}).trim()!==otherBase.oid)throw Error('대상 worktree에도 미커밋 변경이 있습니다: '+name);
    let clean=missing;
    if(base){
      const bytes=git(from,['cat-file','--filters','--path='+name,base.oid],{raw:true});
      const mode=process.platform==='win32'?targetOriginal.mode:((original.bytes===null?targetOriginal.mode:original.mode)&~0o111)|(base.mode==='100755'?0o111:0);
      clean={bytes,mode,hash:digest(bytes)};
    }
    bytesHeld+=(original.bytes?.length||0)+(targetOriginal.bytes?.length||0)+(clean.bytes?.length||0);
    if(bytesHeld>128*1024*1024)throw Error('인계할 파일의 전체 크기 한도를 초과했습니다.');
    transfers.push({name,base,staged,original,targetOriginal,clean});
  }
  return transfers;
}
function assertFile(service,name,state) {
  if(!same(file(service,name),state))throw Error('파일 내용이나 권한이 달라졌습니다: '+name);
}
function ensureParent(service,name) {
  const parts=name.split('/').slice(0,-1);let rel='';
  for(const part of parts){rel=rel?rel+'/'+part:part;const p=service.resolve(rel,{allowMissing:true});if(!p.stat)fs.mkdirSync(p.absolute);else if(!p.stat.isDirectory())throw Error('상위 폴더를 확인하세요: '+rel);}
}
// Take an existing directory entry out of the way first. Installation uses a
// no-replace link, so a newly created user file always wins the race.
function swap(service,op,before,after,escrow) {
  assertFile(service,op.name,before);
  if(same(before,after))return;
  const target=service.resolve(op.name,{allowMissing:true});
  if(target.stat){
    fs.renameSync(target.absolute,escrow);
    op.moved=true;
    const actual=regularBytes(escrow);
    if(actual===null||digest(actual)!==before.hash||(fs.lstatSync(escrow).mode&0o777)!==before.mode){
      const restore=service.resolve(op.name,{allowMissing:true});
      fs.linkSync(escrow,restore.absolute);fs.unlinkSync(escrow);op.moved=false;
      throw Error('이동 중 파일이 변경되었습니다: '+op.name);
    }
  }
  if(after.bytes!==null){
    ensureParent(service,op.name);
    const tmp=escrow+'.new';
    createFile(tmp,after.bytes,after.mode);
    try{const current=service.resolve(op.name,{allowMissing:true});fs.linkSync(tmp,current.absolute);op.installed=true;}finally{fs.unlinkSync(tmp);}
  }
  assertFile(service,op.name,after);
}
function restoreFile(service,op) {
  if(op.installed){
    const undo={name:op.name};
    swap(service,undo,op.after,missing,op.escrow+'.rollback');
  }
  if(op.moved){
    const target=service.resolve(op.name,{allowMissing:true});
    fs.linkSync(op.escrow,target.absolute);fs.unlinkSync(op.escrow);
  }
}
function lockIndex(service,expected,head,work) {
  const context=service.gitContext(),name=path.join(context.directory,'index'),lock=name+'.lock';
  const fd=fs.openSync(lock,'wx',0o600);
  const state={service,context,name,lock,fd,expected,head,work};
  try{state.original=regularBytes(name);if(indexHash(state.original)!==expected)throw Error('Git 인덱스가 달라졌습니다.');return state;}catch(error){fs.closeSync(fd);fs.unlinkSync(lock);throw error;}
}
function ownsLock(fd,name) {
  const own=fs.fstatSync(fd),current=fs.lstatSync(name,{throwIfNoEntry:false});
  return current?.isFile()&&own.dev===current.dev&&own.ino===current.ino;
}
function unlock(fd,name) {
  try{if(ownsLock(fd,name))fs.unlinkSync(name);}finally{fs.closeSync(fd);}
}
function verifyIndex(state,hash) {
  const actual=state.service.gitContext();
  if(!ownsLock(state.fd,state.lock)||actual.directory!==state.context.directory||actual.commonDirectory!==state.context.commonDirectory||indexHash(regularBytes(state.name))!==hash||git(state.service,['rev-parse','--verify','HEAD']).trim()!==state.head)throw Error('Git worktree 또는 인덱스가 달라졌습니다.');
}
function prepareIndex(state,items,source,journal) {
  const original=path.join(journal,state.work+'-index.original'),next=path.join(journal,state.work+'-index.next');
  if(state.original!==null)createFile(original,state.original);
  const records=[];
  for(const item of items){if(matches(item.base,item.staged))continue;const value=source?item.base:item.staged;records.push((value?value.mode+' '+value.oid:'0 '+'0'.repeat(state.head.length))+'\t'+item.name+'\0');}
  if(!records.length)return;
  if(state.original!==null)createFile(next,state.original);
  state.service.runGitMutation(['-c','core.splitIndex=false','update-index','-z','--index-info'],{indexFile:next,input:Buffer.from(records.join(''))});
  state.next=regularBytes(next);
}
function publishIndex(state,bytes) {
  const name=state.name+'.mydex-'+crypto.randomUUID();
  if(bytes!==null){createFile(name,bytes);try{fs.renameSync(name,state.name);}finally{if(fs.existsSync(name))fs.unlinkSync(name);}}
  else fs.unlinkSync(state.name);
}
function transferWork(from,to,source,target,finish,identity) {
  const items=workspacePlan(from,to,source,target),locks=[],applied=[],ops=[],errors=[];
  let journal,failure,retain=false;
  try {
    for(const [service,snap,side] of [[from,source,'source'],[to,target,'target']])locks.push(lockIndex(service,snap.indexHash,snap.head,side));
    if(snapshot(from).snapshotHash!==source.snapshotHash||snapshot(to).snapshotHash!==target.snapshotHash)throw Error('파일 내용이나 저장소 인덱스가 달라졌습니다.');
    const common=locks[0].context.commonDirectory;
    journal=fs.mkdtempSync(path.join(common,'mydex-handoff-'));
    for(const [n,item] of items.entries()){
      for(const [side,service,before,after] of [['target',to,item.targetOriginal,item.original],['source',from,item.original,item.clean]]){
        const backup=path.join(journal,side+'-'+n);
        if(before.bytes!==null)createFile(backup,before.bytes);
        // Rename needs the same volume. The manifest also locates external escrows.
        const parent=path.dirname(service.resolve(item.name,{allowMissing:true}).absolute);
        let existing=parent;while(!fs.existsSync(existing))existing=path.dirname(existing);
        const local=fs.statSync(existing).dev!==fs.statSync(journal).dev;
        const escrow=local?path.join(parent,'.mydex-handoff-'+crypto.randomUUID()):backup+'.moved';
        ops.push({side,service,name:item.name,before,after,backup,escrow});
      }
    }
    const blobs=new Set();let savedBytes=0;
    for(const item of items){
      if(!item.staged||matches(item.base,item.staged)||blobs.has(item.staged.oid))continue;
      const bytes=git(from,['cat-file','blob',item.staged.oid],{raw:true});
      savedBytes+=bytes.length;if(savedBytes>128*1024*1024)throw Error('인계할 스테이징 데이터의 전체 크기 한도를 초과했습니다.');
      createFile(path.join(journal,'blob-'+item.staged.oid),bytes);blobs.add(item.staged.oid);
    }
    createFile(path.join(journal,'recovery.json'),Buffer.from(JSON.stringify({version:1,...identity,source:from.workspace,target:to.workspace,indices:locks.map(x=>({side:x.work,path:x.name,hash:x.expected,original:x.work+'-index.original'})),staging:items.map(x=>({path:x.name,mode:x.staged?.mode,oid:x.staged?.oid})),files:ops.map(x=>({side:x.side,path:x.name,originalHash:x.before.hash,originalMode:x.before.mode,backup:x.backup,escrow:x.escrow,rollback:x.escrow+'.rollback'}))},null,2)));
    for(const state of locks)prepareIndex(state,items,state.work==='source',journal);
    for(const side of ['target','source']){
      for(const state of locks)verifyIndex(state,state.published?indexHash(state.next):state.expected);
      for(const op of ops.filter(x=>x.side===side)){
        if(side==='source')assertFile(to,op.name,op.before);
        applied.push(op);swap(op.service,op,op.before,op.after,op.escrow);
      }
      const state=locks.find(x=>x.work===side);
      if(state.next){verifyIndex(state,state.expected);publishIndex(state,state.next);state.published=true;}
      for(const op of ops.filter(x=>x.side===side))assertFile(op.service,op.name,op.after);
    }
    for(const state of locks)verifyIndex(state,state.published?indexHash(state.next):state.expected);
    for(const op of ops)assertFile(op.service,op.name,op.after);
    const movedNames=new Set(items.map(item=>item.name));
    const statuses=entries=>entries.filter(entry=>movedNames.has(entry.path)).map(entry=>JSON.stringify([entry.path,entry.status])).sort();
    for(const [service,expected] of [[from,[]],[to,statuses(source.entries)]]){
      const observed=service.gitStatus({handoff:true});
      if(observed.truncated||JSON.stringify(statuses(observed.entries))!==JSON.stringify(expected))throw Error('인계 후 Git 상태가 예상과 달라 작업을 되돌립니다.');
    }
    finish();
  }catch(error){
    for(const op of applied.reverse())try{restoreFile(op.service,op);}catch(problem){errors.push(problem.message);}
    for(const state of locks.filter(x=>x.published))try{verifyIndex(state,indexHash(state.next));publishIndex(state,state.original);}catch(problem){errors.push(problem.message);}
    failure=error;retain=errors.length>0;
  }finally{
    for(const state of locks.reverse())try{unlock(state.fd,state.lock);}catch(problem){retain=true;errors.push(problem.message);}
    if(journal&&!retain)try{
      for(const op of ops){
        for(const [name,expected] of [[op.escrow,op.before],[op.escrow+'.rollback',op.after]]){
          if(!fs.existsSync(name))continue;
          const current=regularBytes(name);
          if(current===null||digest(current)!==expected.hash||(fs.lstatSync(name).mode&0o777)!==expected.mode){retain=true;continue;}
          if(path.dirname(name)!==journal)fs.unlinkSync(name);
        }
      }
      if(!retain)fs.rmSync(journal,{recursive:true});
    }catch(problem){retain=true;errors.push(problem.message);}
  }
  if(failure){if(retain)throw Error(failure.message+' · 복구 사본: '+journal+' · '+errors.join(', '));throw failure;}
  return {changes:items.map(x=>x.name),...(retain?{recoveryPath:journal}:{})};
}

function stageToken(service,name) {
  const working=file(service,name),index=git(service,['ls-files','--stage','-z','--',name]);
  const revision=service.runGit(['rev-parse','--verify','--quiet','HEAD'],{allowFailure:true});
  if(revision.truncated||![0,1].includes(revision.status))throw Error('Git 기준 커밋을 확인할 수 없습니다.');
  return digest(JSON.stringify([name,working.hash,working.mode,index,revision.stdout]));
}
// Git commit updates HEAD atomically. A private index under the normal index
// lock pins the reviewed stage throughout the commit, including Git's own reads.
function withReviewedIndex(service,action,{publish=false}={}) {
  const ctx=service.gitContext(),index=path.join(ctx.directory,'index'),lock=index+'.lock';
  const fd=fs.openSync(lock,'wx',0o600),temporary=index+'.mydex-'+crypto.randomUUID();
  try{
    const original=regularBytes(index);if(original!==null)createFile(temporary,original);
    const result=action(temporary);
    if(publish){if(!ownsLock(fd,lock)||indexHash(regularBytes(index))!==indexHash(original))throw Error('Git 인덱스가 달라졌습니다.');publishIndex({name:index},regularBytes(temporary));}
    return result;
  }finally{
    try{if(fs.existsSync(temporary))fs.unlinkSync(temporary);}finally{unlock(fd,lock);}
  }
}
module.exports={snapshot,transferWork,stageToken,withReviewedIndex};

