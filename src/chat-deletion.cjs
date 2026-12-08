'use strict';
// No native SQLite schema assumptions, arbitrary paths, or recursive removal.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const key=p=>process.platform==='win32'?path.resolve(p).toLowerCase():path.resolve(p);
const inside=(root,file)=>{const rel=path.relative(key(root),key(file));return !path.isAbsolute(rel)&&rel!=='..'&&!rel.startsWith('..'+path.sep);};
function noLinks(file){let current=path.parse(file).root;for(const part of file.slice(current.length).split(path.sep).filter(Boolean)){current=path.join(current,part);if(fs.lstatSync(current).isSymbolicLink())throw Error('링크 경로는 정리하지 않았습니다.');}}
function owned(root,file,{directory=false}={}){
  if(!path.isAbsolute(root)||!inside(root,file))throw Error('앱 소유 범위 밖의 경로입니다.');
  noLinks(root);noLinks(file);const realRoot=fs.realpathSync.native(root),real=fs.realpathSync.native(file),stat=fs.lstatSync(file);
  if(!inside(realRoot,real)||key(real)!==key(file)||(directory?!stat.isDirectory():!stat.isFile()||stat.nlink!==1))throw Error('앱 소유 일반 파일이 아닙니다.');return stat;
}
const same=(a,b)=>a.dev===b.dev&&a.ino===b.ino&&a.size===b.size&&a.mtimeMs===b.mtimeMs&&a.ctimeMs===b.ctimeMs;
function verified(root,file,check,maxBytes=Infinity){
  const before=owned(root,file);if(before.size>maxBytes)throw Error('정리 검사 크기 제한을 초과했습니다.');
  const fd=fs.openSync(file,fs.constants.O_RDONLY|(fs.constants.O_NOFOLLOW||0));
  try{if(!same(before,fs.fstatSync(fd)))throw Error('검사 중 파일이 변경되었습니다.');check(fd,before);if(!same(before,fs.fstatSync(fd))||!same(before,owned(root,file)))throw Error('검사 중 파일이 변경되었습니다.');}
  finally{fs.closeSync(fd);}return before;
}
function unlinkVerified(root,file,check,maxBytes){const before=verified(root,file,check,maxBytes);if(!same(before,owned(root,file)))throw Error('검사 중 파일이 변경되었습니다.');fs.unlinkSync(file);}
function checkSessionMeta(fd,stat,threadId,limit=65536){
  const bytes=Buffer.alloc(Math.min(stat.size,limit));
  const count=fs.readSync(fd,bytes,0,bytes.length,0),end=bytes.subarray(0,count).indexOf(10);
  if(end<1)throw Error('session_meta 첫 행을 확인할 수 없습니다.');
  const record=JSON.parse(bytes.toString('utf8',0,end));
  if(record.type!=='session_meta'||record.payload?.id!==threadId)throw Error('네이티브 session_meta.id가 일치하지 않습니다.');
}
function cleanupNative(dataRoot,threadId){
  const result={removed:0,missing:true,warnings:[]};
  if(!/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(threadId)){result.warnings.push('네이티브 대화 ID 형식이 확인되지 않아 세션 파일을 추측해 삭제하지 않았습니다.');return result;}
  const engine=path.join(dataRoot,'engine');let count=0;
  function visit(dir,depth){
    if(depth>5||++count>50000)throw Error('세션 탐색 제한으로 일부 파일을 확인하지 못했습니다.');
    owned(dataRoot,dir,{directory:true});
    for(const entry of fs.readdirSync(dir,{withFileTypes:true})){
      if(++count>50000)throw Error('세션 탐색 제한으로 일부 파일을 확인하지 못했습니다.');
      const file=path.join(dir,entry.name);
      // Only the filename's full thread ID suffix is a candidate. Metadata must agree.
      const candidate=entry.name.startsWith('rollout-')&&entry.name.endsWith('-'+threadId+'.jsonl');
      if(entry.isSymbolicLink()){result.warnings.push('세션 링크를 건너뛰었습니다.');continue;}
      if(entry.isDirectory())visit(file,depth+1);
      else if(candidate){result.missing=false;try{unlinkVerified(dataRoot,file,(fd,stat)=>checkSessionMeta(fd,stat,threadId));result.removed++;}catch(error){result.warnings.push('세션 파일 정리 실패: '+error.message);}}
    }
  }
  for(const name of ['sessions','archived_sessions']){const dir=path.join(engine,name);try{if(fs.lstatSync(dir,{throwIfNoEntry:false}))visit(dir,0);}catch(error){result.warnings.push('세션 정리 실패: '+error.message);}}
  return result;
}
function cleanupImages(dataRoot,ids,chats){
  const result={removed:0,shared:0,missing:0,warnings:[]},used=new Set(chats.flatMap(c=>c.messages.flatMap(m=>(m.attachments??[]).map(a=>a.id))));
  const dir=path.join(dataRoot,'private-attachments');
  for(const id of ids){
    if(!/^img-[a-f0-9]{64}$/.test(id)){result.warnings.push('이미지 ID가 올바르지 않습니다.');continue;}
    if(used.has(id)){result.shared++;continue;}
    const blob=path.join(dir,id.slice(4)+'.bin'),meta=path.join(dir,id+'.json');
    for(const [file,kind]of [[blob,'blob'],[meta,'metadata']])try{
      if(!fs.lstatSync(file,{throwIfNoEntry:false})){result.missing++;continue;}
      unlinkVerified(dataRoot,file,fd=>{const bytes=fs.readFileSync(fd);if(kind==='blob'){if('img-'+crypto.createHash('sha256').update(bytes).digest('hex')!==id)throw Error('이미지 해시가 일치하지 않습니다.');}else{const metadata=JSON.parse(bytes.toString('utf8'));require('./chat-attachments.cjs').validateMetadataList([metadata]);if(metadata.id!==id)throw Error('이미지 메타데이터 ID가 일치하지 않습니다.');}},kind==='blob'?2*1024*1024:4096);result.removed++;
    }catch(error){result.warnings.push('이미지 파일 정리 실패: '+error.message);}
  }return result;
}
module.exports={cleanupNative,cleanupImages,owned,verified,checkSessionMeta};
