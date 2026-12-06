'use strict';
const {test}=require('node:test');const assert=require('node:assert/strict');const path=require('node:path');
const {verifyProfile}=require('../src/startup.cjs');
test('desktop accepts only its explicitly selected isolated native profile',()=>{
  const dataRoot=path.resolve(__dirname,'fixture-data');const profile=path.join(dataRoot,'chromium');
  assert.equal(verifyProfile({argv:['runtime','--user-data-dir='+profile],dataRoot,nativeProfile:profile}),profile);
  for(const argv of [[],['--user-data-dir='+path.dirname(profile)],['--user-data-dir='+profile,'--user-data-dir='+profile]])
    assert.throws(()=>verifyProfile({argv,dataRoot,nativeProfile:profile}),/별도 프로필/);
  assert.throws(()=>verifyProfile({argv:['--user-data-dir='+profile],dataRoot,nativeProfile:path.dirname(profile)}),/별도 프로필/);
});
test('official Electron uses a fresh native profile and cannot downgrade the old Owl profile',()=>{
 const dataRoot=path.resolve(__dirname,'fixture-data'),fresh=path.join(dataRoot,'chromium-native'),legacy=path.join(dataRoot,'chromium'),options={dataRoot,profileDirectory:'chromium-native'};
 assert.equal(verifyProfile({...options,argv:['--user-data-dir='+fresh],nativeProfile:fresh}),fresh);
 assert.throws(()=>verifyProfile({...options,argv:['--user-data-dir='+legacy],nativeProfile:legacy}),/별도 프로필/);
 assert.throws(()=>verifyProfile({...options,argv:['--user-data-dir='+fresh],nativeProfile:legacy}),/별도 프로필/);
 assert.throws(()=>verifyProfile({...options,profileDirectory:'../chromium',argv:['--user-data-dir='+fresh],nativeProfile:fresh}),/프로필/);
});
