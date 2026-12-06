'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {saveExportFile}=require('../src/safe-export.cjs');
test('export writes only a normal user-chosen conversation artifact and protects credentials',t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'mydex-export-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const file=path.join(root,'대화.md');assert.equal(saveExportFile(file,'# 대화\n한글'),file);assert.equal(fs.readFileSync(file,'utf8'),'# 대화\n한글');
  assert.throws(()=>saveExportFile(path.join(root,'config.toml'),'x'));
  const auth=path.join(root,'.codex');fs.mkdirSync(auth);assert.throws(()=>saveExportFile(path.join(auth,'auth.json'),'x'),/인증/);
  assert.throws(()=>saveExportFile(path.join(root,'file.json:stream'),'x'));
  const linked=path.join(root,'linked.json');fs.linkSync(file,linked);assert.throws(()=>saveExportFile(linked,'changed'),/일반 파일/);assert.equal(fs.readFileSync(file,'utf8'),'# 대화\n한글');
});
