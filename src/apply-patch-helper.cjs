'use strict';
const fs=require('node:fs');
const path=require('node:path');
const {spawnSync}=require('node:child_process');
function runPatch(patch,{executablePath=path.join(__dirname,'codex.exe'),cwd=process.cwd()}={}) {
  if(typeof patch!=='string'||!patch.startsWith('*** Begin Patch\n')||!patch.trimEnd().endsWith('*** End Patch'))throw Error('UTF-8 *** Begin Patch / *** End Patch 형식이 필요합니다.');
  // The native Windows helper accepts a single argv patch; leave headroom for
  // CreateProcess quoting. Split larger edits into smaller native patches.
  if(Buffer.byteLength(patch,'utf8')>12000)throw Error('Windows 인수 길이 제한 때문에 한 번에 12KB 이하의 패치를 사용하세요.');
  if(!fs.statSync(executablePath,{throwIfNoEntry:false})?.isFile())throw Error('인접한 복사 엔진을 찾을 수 없습니다. Mydex 배포 폴더를 확인하세요.');
  const result=spawnSync(executablePath,['--codex-run-as-apply-patch',patch],{cwd,windowsHide:true,shell:false,encoding:'utf8',maxBuffer:2*1024*1024});
  if(result.error)throw result.error;
  return {status:result.status??1,stdout:result.stdout||'',stderr:result.stderr||''};
}
if(require.main===module){
  try{
    const args=process.argv.slice(2);let bytes;
    if(!args.length)bytes=fs.readFileSync(0);
    else if(args.length===2&&args[0]==='--base64'&&/^[A-Za-z0-9+/]+={0,2}$/.test(args[1]))bytes=Buffer.from(args[1],'base64');
    else throw Error('사용법: node mydex-apply-patch.cjs --base64 BASE64_UTF8_PATCH (또는 UTF-8 stdin)');
    const patch=new TextDecoder('utf-8',{fatal:true}).decode(bytes).replaceAll('\r\n','\n');
    const result=runPatch(patch);process.stdout.write(result.stdout);process.stderr.write(result.stderr);process.exitCode=result.status;
  }catch(error){process.stderr.write('Mydex patch: '+error.message+'\n');process.exitCode=1;}
}
module.exports={runPatch};
