'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const os=require('node:os');
const {spawnSync}=require('node:child_process');
const {WorkspaceServices,MAX_FILE_BYTES}=require('../src/workspace-services.cjs');

function setup(t){const root=fs.mkdtempSync(path.join(os.tmpdir(),'mydex-workspace-')),workspace=path.join(root,'project'),outside=path.join(root,'outside');fs.mkdirSync(workspace);fs.mkdirSync(outside);const service=new WorkspaceServices({workspace});t.after(()=>fs.rmSync(root,{recursive:true,force:true}));return {root,workspace,outside,service};}
function put(root,name,text){fs.mkdirSync(path.dirname(path.join(root,name)),{recursive:true});fs.writeFileSync(path.join(root,name),text);}
function git(service,args){const nil=process.platform==='win32'?'NUL':os.devNull;const env={PATH:process.env.PATH,SystemRoot:process.env.SystemRoot,WINDIR:process.env.WINDIR,TEMP:process.env.TEMP,TMP:process.env.TMP,GIT_CONFIG_NOSYSTEM:'1',GIT_CONFIG_GLOBAL:nil,GIT_CONFIG_SYSTEM:nil};const result=spawnSync(service.gitExecutable,['-c','core.hooksPath='+nil,'-c','user.name=Mydex fixture','-c','user.email=fixture@example.invalid',...args],{cwd:service.workspace,env,windowsHide:true,shell:false,encoding:'utf8'});assert.equal(result.status,0,result.stderr);return result.stdout;}

test('file tree and optimistic UTF-8 edits preserve bytes and reject stale or absent files',t=>{
  const f=setup(t);put(f.workspace,'src/main.js','\ufeffconst 인사 = "안녕🙂";\r\n');put(f.workspace,'.gitignore','node_modules\n');fs.mkdirSync(path.join(f.workspace,'node_modules'));fs.mkdirSync(path.join(f.workspace,'models'));
  const tree=f.service.tree();assert.deepEqual(tree.entries.map(e=>e.name),['src','.gitignore']);assert.equal(tree.path,'');
  const opened=f.service.read({path:'src/main.js'});assert.ok(opened.content.startsWith('\ufeff'));assert.match(opened.hash,/^[a-f0-9]{64}$/);
  const saved=f.service.write({path:opened.path,content:opened.content+'// 수정🙂\n',expectedHash:opened.hash});assert.notEqual(saved.hash,opened.hash);assert.ok(saved.content.endsWith('// 수정🙂\n'));
  assert.throws(()=>f.service.write({path:opened.path,content:'stale',expectedHash:opened.hash}),/변경/);assert.equal(f.service.read({path:opened.path}).hash,saved.hash);
  assert.throws(()=>f.service.write({path:'new.js',content:'new',expectedHash:saved.hash}));assert.equal(fs.existsSync(path.join(f.workspace,'new.js')),false);
  assert.throws(()=>f.service.write({path:opened.path,content:'missing hash'}),/해시/);assert.ok(!fs.readdirSync(path.join(f.workspace,'src')).some(name=>name.startsWith('.mydex-save-')));
});
test('path traversal, ADS, device and protected original roots cannot enter the editor',t=>{
  const f=setup(t);put(f.workspace,'safe.txt','safe');put(f.outside,'secret.txt','outside');
  for(const candidate of ['../outside/secret.txt','dir/../../outside/secret.txt',path.join(f.outside,'secret.txt'),'safe.txt:stream','NUL','CON.txt','safe.txt.','\\\\server\\share\\file','\\\\?\\C:\\file'])assert.throws(()=>f.service.read({path:candidate}),undefined,candidate);
  assert.throws(()=>new WorkspaceServices({workspace:path.parse(f.workspace).root}),/드라이브 전체/);
  if(process.platform==='win32')for(const original of ['C:\\Program Files','c:\\WINDOWS',path.join(process.env.USERPROFILE,'.codex'),path.join(process.env.USERPROFILE,'.agents')])assert.throws(()=>new WorkspaceServices({workspace:original}),/원본 설치물|인증/);
  assert.equal(fs.readFileSync(path.join(f.outside,'secret.txt'),'utf8'),'outside');
});
test('junctions, symlinks and hard links cannot escape the selected project',t=>{
  const f=setup(t);put(f.outside,'secret.txt','outside-only');const link=path.join(f.workspace,'linked');fs.symlinkSync(f.outside,link,process.platform==='win32'?'junction':'dir');
  assert.throws(()=>f.service.read({path:'linked/secret.txt'}),/링크|junction/);assert.throws(()=>f.service.tree({relativePath:'linked'}),/링크|junction/);assert.throws(()=>new WorkspaceServices({workspace:link}),/링크|junction/);assert.ok(!f.service.tree().entries.some(e=>e.name==='linked'));
  fs.linkSync(path.join(f.outside,'secret.txt'),path.join(f.workspace,'hard.txt'));assert.throws(()=>f.service.read({path:'hard.txt'}),/hard link/);assert.ok(!f.service.tree().entries.some(e=>e.name==='hard.txt'));assert.equal(fs.readFileSync(path.join(f.outside,'secret.txt'),'utf8'),'outside-only');
});
test('binary, malformed UTF-8, oversized and malformed UTF-16 content are rejected',t=>{
  const f=setup(t);put(f.workspace,'binary.dat',Buffer.from([0,1,2]));put(f.workspace,'invalid.txt',Buffer.from([0xc0,0xc1]));put(f.workspace,'big.txt',Buffer.alloc(MAX_FILE_BYTES+1,65));put(f.workspace,'valid.txt','valid');
  assert.throws(()=>f.service.read({path:'binary.dat'}),/바이너리/);assert.throws(()=>f.service.read({path:'invalid.txt'}),/UTF-8/);assert.throws(()=>f.service.read({path:'big.txt'}),/2MB/);
  const current=f.service.read({path:'valid.txt'});assert.throws(()=>f.service.write({path:'valid.txt',content:'\ud800',expectedHash:current.hash}),/UTF-8/);assert.throws(()=>f.service.write({path:'valid.txt',content:'x'.repeat(MAX_FILE_BYTES+1),expectedHash:current.hash}));assert.equal(f.service.read({path:'valid.txt'}).content,'valid');
});
test('workspace search is literal, bounded and skips hidden and dependency/model folders',t=>{
  const f=setup(t);put(f.workspace,'src/file.txt','first\nNeedle.* literal\n한글 찾기\n');for(const name of ['.hidden.txt','.hidden/file.txt','.git/config','node_modules/file.txt','models/file.txt'])put(f.workspace,name,'Needle.* hidden');
  const found=f.service.search({query:'needle.*'});assert.deepEqual(found.matches,[{path:'src/file.txt',line:2,text:'Needle.* literal'}]);assert.equal(f.service.search({query:'찾기'}).matches.length,1);
  put(f.workspace,'many.txt',('match\n').repeat(250));const bounded=f.service.search({query:'match'});assert.equal(bounded.matches.length,200);assert.equal(bounded.truncated,true);assert.throws(()=>f.service.search({query:''}));
});
test('local image previews verify raster magic and reject SVG/HTML, links and oversized files',t=>{
  const f=setup(t),png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aBZkAAAAASUVORK5CYII=','base64');put(f.workspace,'image.png',png);
  const image=f.service.image({path:'image.png'});assert.equal(image.mime,'image/png');assert.equal(image.dataUrl,'data:image/png;base64,'+png.toString('base64'));
  put(f.workspace,'bad.png','<html><script>fetch("https://example.invalid")</script></html>');put(f.workspace,'vector.svg','<svg onload="alert(1)"/>');put(f.workspace,'polyglot.html',png);put(f.workspace,'oversized.png',Buffer.alloc(8*1024*1024+1));
  for(const name of ['bad.png','vector.svg','polyglot.html'])assert.throws(()=>f.service.image({path:name}),/SVG·HTML/);assert.throws(()=>f.service.image({path:'oversized.png'}),/8MB/);
  fs.symlinkSync(f.outside,path.join(f.workspace,'image-link'),process.platform==='win32'?'junction':'dir');assert.throws(()=>f.service.image({path:'image-link/image.png'}),/링크|junction/);
});
test('Git status/diff/log are real, local, literal-path and leave the index untouched',t=>{
  const f=setup(t);if(!f.service.capabilitiesGit){t.skip('Git not installed');return;}git(f.service,['init','--quiet']);put(f.workspace,'tracked.txt','before\n');git(f.service,['add','--','tracked.txt']);git(f.service,['commit','--quiet','-m','Fixture initial']);put(f.workspace,'tracked.txt','after\n');put(f.workspace,'stage;literal.txt','staged body\n');git(f.service,['add','--','stage;literal.txt']);
  const index=fs.readFileSync(path.join(f.workspace,'.git/index'));const status=f.service.gitStatus();assert.equal(status.isRepository,true);assert.ok(status.branch);assert.ok(status.entries.some(e=>e.path==='tracked.txt'&&!e.staged));assert.ok(status.entries.some(e=>e.path==='stage;literal.txt'&&e.staged));
  assert.match(f.service.gitDiff({path:'tracked.txt'}).diff,/-before\n\+after/);assert.match(f.service.gitDiff({path:'stage;literal.txt',staged:true}).diff,/staged body/);assert.equal(f.service.gitLog().commits[0].subject,'Fixture initial');assert.deepEqual(fs.readFileSync(path.join(f.workspace,'.git/index')),index);
  fs.appendFileSync(path.join(f.workspace,'.git/config'),'\n[include]\npath = ../outside/credentials\n');assert.throws(()=>f.service.gitStatus(),/외부 설정 include/);
});
test('Git clean filters and filesystem monitor commands are never executed by readonly views',t=>{
  const f=setup(t);if(!f.service.capabilitiesGit){t.skip('Git not installed');return;}git(f.service,['init','--quiet']);put(f.workspace,'tracked.txt','before\n');git(f.service,['add','--','tracked.txt']);git(f.service,['commit','--quiet','-m','Fixture']);
  put(f.workspace,'canary.cjs',"require('node:fs').writeFileSync('filter-was-executed.txt','bad');process.stdout.write(require('node:fs').readFileSync(0));");put(f.workspace,'.gitattributes','*.txt filter=fixture-danger\n');
  fs.appendFileSync(path.join(f.workspace,'.git/config'),'\n[filter "fixture-danger"]\nclean = node canary.cjs\nrequired = true\n[core]\nfsmonitor = node canary.cjs\n');put(f.workspace,'tracked.txt','after\n');
  f.service.gitStatus();assert.match(f.service.gitDiff().diff,/after/);f.service.gitLog();assert.equal(fs.existsSync(path.join(f.workspace,'filter-was-executed.txt')),false);
});
