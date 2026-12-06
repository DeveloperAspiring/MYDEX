'use strict';
const path=require('node:path');
function verifyProfile({argv,dataRoot,nativeProfile,profileDirectory='chromium'}){
  if(!['chromium','chromium-native'].includes(profileDirectory))throw Error('지원되지 않는 별도 프로필 경로입니다.');
  const flags=argv.filter(x=>typeof x==='string'&&x.startsWith('--user-data-dir='));
  const expected=path.resolve(dataRoot,profileDirectory);
  const same=value=>typeof value==='string'&&path.resolve(value).toLowerCase()===expected.toLowerCase();
  if(flags.length!==1||!same(flags[0].slice('--user-data-dir='.length))||!same(nativeProfile))
    throw Error('별도 프로필이 필요합니다. ChatGPT.exe 대신 Mydex.exe 또는 Start-Mydex.cmd로 실행하세요.');
  return expected;
}
module.exports={verifyProfile};
