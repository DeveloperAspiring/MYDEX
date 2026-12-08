'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {spawnSync}=require('node:child_process');
const {WorkspaceServices}=require('../src/workspace-services.cjs');
const {ProjectDevelopment}=require('../src/project-development.cjs');

function repo(t) {
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'mydex-handoff-test-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const source=path.join(root,'source'),target=path.join(root,'target');
  fs.mkdirSync(source);
  const exe=new WorkspaceServices({workspace:source}).gitExecutable;
  if(!exe){t.skip('Git is required');return;}
  const nil=process.platform==='win32'?'NUL':os.devNull;
  const git=(directory,...args)=>{
    const env={PATH:process.env.PATH,SystemRoot:process.env.SystemRoot,TMP:process.env.TMP,TEMP:process.env.TEMP,GIT_CONFIG_NOSYSTEM:'1',GIT_CONFIG_GLOBAL:nil};
    const r=spawnSync(exe,['-c','core.hooksPath='+nil,...args],{cwd:directory,env,windowsHide:true,encoding:'utf8'});assert.equal(r.status,0,r.stderr);return r.stdout;
  };
  const write=(dir,file,value)=>fs.writeFileSync(path.join(dir,file),value);
  const read=(dir,file)=>fs.readFileSync(path.join(dir,file),'utf8');
  git(source,'init','-q','-b','main');git(source,'config','user.name','Test');git(source,'config','user.email','test@example.invalid');git(source,'config','core.autocrlf','false');
  write(source,'tracked','base\n');write(source,'deleted','old\n');git(source,'add','.');git(source,'commit','-qm','base');git(source,'worktree','add','-qb','target',target);
  const thread='same-native-id',projects=[{id:'s',path:source},{id:'t',path:target}],chat={id:thread,projectId:'s',status:'completed'};
  const catalog={chat:id=>id===thread?chat:null,project:id=>projects.find(p=>p.id===id),ensureProject:value=>projects.find(p=>p.path===value),mutate:fn=>fn({chats:[chat],projects})};
  const dev=new ProjectDevelopment({conversations:catalog},{workspace:source});
  const move=(preview=dev.handoffSnapshot())=>dev.handoff({threadId:thread,destination:target,expectedStatusHash:preview.snapshotHash});
  return {source,target,git,write,read,dev,move,thread,chat,catalog};
}

test('handoff preserves distinct index and working bytes across partial edits, staged adds, chmod, and a recreated deletion',async t=>{
  const r=repo(t);if(!r)return;
  r.write(r.source,'tracked','staged\n');r.write(r.source,'added',Buffer.from([0,1,255]));r.git(r.source,'add','tracked','added');r.git(r.source,'update-index','--chmod=+x','tracked');
  r.write(r.source,'tracked','working\n');r.write(r.source,'added',Buffer.from([0,255,33]));r.git(r.source,'rm','-q','deleted');r.write(r.source,'deleted','recreated\n');
  r.write(r.target,'unrelated','own staged file\n');r.git(r.target,'add','unrelated');r.write(r.target,'unrelated','own working file\n');
  const expected=r.git(r.source,'ls-files','--stage','--','tracked','added','deleted'),own=r.git(r.target,'ls-files','--stage','--','unrelated');
  const result=await r.move();
  assert.equal(result.threadId,r.thread);assert.equal(r.chat.projectId,'t');
  assert.deepEqual(result.changes.sort(),['added','deleted','tracked']);assert.equal(r.git(r.target,'ls-files','--stage','--','tracked','added','deleted'),expected);
  assert.deepEqual(fs.readFileSync(path.join(r.target,'added')),Buffer.from([0,255,33]));assert.equal(r.read(r.target,'tracked'),'working\n');assert.equal(r.read(r.target,'deleted'),'recreated\n');
  assert.equal(r.git(r.target,'ls-files','--stage','--','unrelated'),own);assert.equal(r.read(r.target,'unrelated'),'own working file\n');assert.equal(r.git(r.source,'status','--porcelain'),'');
});

test('catalog failure restores both working trees and byte-identical indices',async t=>{
  const r=repo(t);if(!r)return;r.write(r.source,'tracked','index\n');r.git(r.source,'add','tracked');r.write(r.source,'tracked','working\n');fs.unlinkSync(path.join(r.source,'deleted'));
  const index=dir=>fs.readFileSync(path.resolve(dir,r.git(dir,'rev-parse','--git-path','index').trim()));
  const original=index(r.source),destination=index(r.target);
  r.catalog.mutate=()=>{throw Error('catalog unavailable');};await assert.rejects(r.move(),/catalog unavailable/);
  assert.deepEqual(index(r.source),original);assert.deepEqual(index(r.target),destination);assert.equal(r.read(r.source,'tracked'),'working\n');assert.equal(fs.existsSync(path.join(r.source,'deleted')),false);
  assert.equal(r.read(r.target,'tracked'),'base\n');assert.equal(r.read(r.target,'deleted'),'old\n');assert.equal(r.chat.projectId,'s');
});

test('rollback preserves intervening target edits and exposes the durable recovery manifest',async t=>{
  const r=repo(t);if(!r)return;r.write(r.source,'tracked','staged\n');r.git(r.source,'add','tracked');r.write(r.source,'tracked','working\n');
  r.catalog.mutate=()=>{r.write(r.target,'tracked','concurrent save\n');throw Error('interrupted');};
  await assert.rejects(r.move(),/복구 사본/);
  assert.equal(r.read(r.target,'tracked'),'concurrent save\n');assert.equal(r.read(r.source,'tracked'),'working\n');assert.equal(r.git(r.source,'show',':tracked'),'staged\n');assert.equal(r.chat.projectId,'s');
  const common=path.join(r.source,'.git'),dirs=fs.readdirSync(common).filter(name=>name.startsWith('mydex-handoff-'));assert.equal(dirs.length,1);
  const manifest=JSON.parse(fs.readFileSync(path.join(common,dirs[0],'recovery.json'),'utf8'));
  assert.equal(manifest.threadId,r.thread);assert.equal(fs.readFileSync(manifest.files.find(x=>x.side==='target'&&x.path==='tracked').backup,'utf8'),'base\n');
});

test('pre-existing index locks, truncated status, ignored collisions and stale file-stage previews leave bytes intact',async t=>{
  const r=repo(t);if(!r)return;r.write(r.source,'tracked','before\n');
  const preview=r.dev.changes({path:'tracked'});r.write(r.source,'tracked','after\n');assert.throws(()=>r.dev.stage({path:'tracked',expectedHash:preview.stageHash}));
  const lock=path.resolve(r.target,r.git(r.target,'rev-parse','--git-path','index.lock').trim());fs.writeFileSync(lock,'other process');
  await assert.rejects(r.move());assert.equal(fs.readFileSync(lock,'utf8'),'other process');fs.unlinkSync(lock);
  fs.writeFileSync(path.join(r.source,'.git','info','exclude'),'ignored\n');r.write(r.source,'ignored','staged\n');r.git(r.source,'add','-f','ignored');r.write(r.target,'ignored','preserve ignored\n');
  await assert.rejects(r.move());assert.equal(r.read(r.target,'ignored'),'preserve ignored\n');assert.equal(r.read(r.source,'tracked'),'after\n');
  const service=r.dev.service();const status=service.gitStatus.bind(service);service.gitStatus=(opts)=>({...status(opts),truncated:true});assert.throws(()=>r.dev.handoffSnapshot(service));
});


test('process interruption leaves the staged blob, both original indices and all working bytes discoverable',t=>{
  const r=repo(t);if(!r)return;
  r.write(r.source,'tracked','private staged blob\n');r.git(r.source,'add','tracked');r.write(r.source,'tracked','working snapshot\n');
  const script=`
    const {ProjectDevelopment}=require(process.argv[1]),source=process.argv[2],destination=process.argv[3];
    const catalog={chat:()=>({id:'crash-thread',status:'idle',projectId:'s'}),project:()=>({id:'s',path:source}),ensureProject:()=>({id:'t',path:destination}),mutate:()=>process.exit(27)};
    const dev=new ProjectDevelopment({conversations:catalog},{workspace:source});
    dev.handoff({threadId:'crash-thread',destination,expectedStatusHash:dev.handoffSnapshot().snapshotHash}).catch(error=>{console.error(error);process.exit(1);});
  `;
  const child=spawnSync(process.execPath,['-e',script,require.resolve('../src/project-development.cjs'),r.source,r.target],{encoding:'utf8',windowsHide:true});assert.equal(child.status,27,child.stderr);
  const metadata=path.join(r.source,'.git'),journal=path.join(metadata,fs.readdirSync(metadata).find(name=>name.startsWith('mydex-handoff-')));
  const record=JSON.parse(fs.readFileSync(path.join(journal,'recovery.json'),'utf8')),item=record.staging.find(item=>item.path==='tracked');
  assert.equal(fs.readFileSync(path.join(journal,'blob-'+item.oid),'utf8'),'private staged blob\n');assert.equal(fs.readFileSync(record.files.find(x=>x.side==='source'&&x.path==='tracked').backup,'utf8'),'working snapshot\n');
  for(const x of record.indices)assert.equal(fs.readFileSync(path.join(journal,x.original)).subarray(0,4).toString(),'DIRC');
  assert.throws(()=>r.dev.handoffSnapshot(),error=>error.message.includes(journal));assert.equal(r.read(r.target,'tracked'),'working snapshot\n');
});

test('a file created in the destination during installation survives and the source stays intact',async t=>{
  const r=repo(t);if(!r)return;r.write(r.source,'tracked','reviewed bytes\n');
  const link=fs.linkSync,target=path.join(r.target,'tracked');let intercepted=false;
  fs.linkSync=function(temporary,name){
    if(!intercepted&&path.resolve(name)===target){intercepted=true;fs.writeFileSync(name,'concurrent target creation\n',{flag:'wx'});}
    return link.apply(fs,arguments);
  };
  try{await assert.rejects(r.move(),/복구 사본/);}finally{fs.linkSync=link;}
  assert.ok(intercepted);assert.equal(r.read(r.source,'tracked'),'reviewed bytes\n');assert.equal(r.read(r.target,'tracked'),'concurrent target creation\n');assert.equal(r.chat.projectId,'s');
});

test('a linked worktree cannot redirect its metadata pointer into a different Git directory',async t=>{
  const r=repo(t);if(!r)return;const service=new WorkspaceServices({workspace:r.target}),{directory}=service.gitContext();
  const foreign=path.join(path.dirname(r.source),'foreign','.git');fs.mkdirSync(foreign,{recursive:true});fs.writeFileSync(path.join(directory,'commondir'),path.relative(directory,foreign));
  assert.throws(()=>service.gitContext());assert.equal(r.read(r.source,'tracked'),'base\n');assert.equal(r.read(r.target,'tracked'),'base\n');
});
