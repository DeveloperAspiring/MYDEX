'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const {runPatch}=require('../src/apply-patch-helper.cjs');
test('copied native patch helper adds and updates a UTF-8 fixture without shell quoting',{skip:!process.env.MYDEX_ENGINE_EXE},()=>{
  const root=path.resolve(__dirname,'../.build/test-runs/history-check/patch-'+Date.now());fs.mkdirSync(root,{recursive:true});
  const options={executablePath:process.env.MYDEX_ENGINE_EXE,cwd:root};
  const first=runPatch('*** Begin Patch\n*** Add File: sample.txt\n+한글 "quotes" $literal\n*** End Patch',options);
  assert.equal(first.status,0,first.stderr);assert.equal(fs.readFileSync(path.join(root,'sample.txt'),'utf8'),'한글 "quotes" $literal\n');
  const next=runPatch('*** Begin Patch\n*** Update File: sample.txt\n@@\n-한글 "quotes" $literal\n+변경 완료\n*** End Patch',options);
  assert.equal(next.status,0,next.stderr);assert.equal(fs.readFileSync(path.join(root,'sample.txt'),'utf8'),'변경 완료\n');
  assert.throws(()=>runPatch('*** Begin Patch\n'+('x'.repeat(12000))+'\n*** End Patch',options),/12KB/);
  assert.equal(fs.readFileSync(path.join(root,'sample.txt'),'utf8'),'변경 완료\n');
});
