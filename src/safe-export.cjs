'use strict';
const fs=require('node:fs'),path=require('node:path');
const {atomicWrite}=require('./settings.cjs');
function saveExportFile(file,content){
  if(typeof file!=='string'||!path.isAbsolute(file)||/^[\\/]{2}|[\u0000-\u001f]/.test(file)||typeof content!=='string'||Buffer.byteLength(content)>64*1024*1024)throw Error('내보내기 경로·내용이 올바르지 않습니다.');
  if(!['.md','.json'].includes(path.extname(file).toLowerCase())||file.slice(path.parse(file).root.length).includes(':'))throw Error('대화 기록은 일반 .md 또는 .json 파일로 저장하세요.');
  const parent=fs.realpathSync.native(path.dirname(file)),target=path.join(parent,path.basename(file));
  const systemRoots=[process.env.ProgramFiles,process.env['ProgramFiles(x86)'],process.env.SystemRoot,process.env.USERPROFILE&&path.join(process.env.USERPROFILE,'.codex'),process.env.USERPROFILE&&path.join(process.env.USERPROFILE,'.agents')].filter(Boolean);
  const key=value=>path.resolve(value).toLowerCase(),inside=(root,file)=>key(file)===key(root)||key(file).startsWith(key(root)+path.sep);
  if(systemRoots.some(root=>inside(root,target))||/(?:^|[\\/])(?:\.codex|\.ssh|\.aws)(?:[\\/]|$)/i.test(target))throw Error('원본 프로그램·인증·시스템 폴더에는 대화를 내보내지 않습니다.');
  const old=fs.lstatSync(target,{throwIfNoEntry:false});if(old&&(!old.isFile()||old.isSymbolicLink()||old.nlink>1))throw Error('일반 파일 경로로 내보내세요.');
  atomicWrite(target,content);return target;
}
module.exports={saveExportFile};
