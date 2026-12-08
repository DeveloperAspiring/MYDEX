'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {execFileSync,spawnSync}=require('node:child_process');

const compiler=['C:/Windows/Microsoft.NET/Framework64/v4.0.30319/csc.exe','C:/Windows/Microsoft.NET/Framework/v4.0.30319/csc.exe'].find(file=>fs.existsSync(file));
const enabled=process.platform==='win32'&&!!compiler;
const source=path.resolve(__dirname,'../scripts/profile-import.cs');
let executable;
if(enabled){
  const build=fs.mkdtempSync(path.join(os.tmpdir(),'mydex-profile-import-build-'));
  process.on('exit',()=>fs.rmSync(build,{recursive:true,force:true,maxRetries:10,retryDelay:100}));
  const harness=path.join(build,'Harness.cs');
  fs.writeFileSync(harness,`using System;\nusing System.Text;\ninternal static class Harness { private static int Main(string[] args) { Console.OutputEncoding = Encoding.UTF8; try { MydexProfileImport.Prepare(args[0], args[1]); return 0; } catch (Exception error) { Console.Error.WriteLine(error.ToString()); return 2; } } }\n`);
  executable=path.join(build,'profile-import-harness.exe');
  execFileSync(compiler,['/nologo','/target:exe','/reference:System.Web.Extensions.dll',`/out:${executable}`,harness,source],{windowsHide:true,stdio:'pipe'});
}
function fixture(t){
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'mydex-profile-import-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true,maxRetries:10,retryDelay:100}));
  const runtime=path.join(root,'runtime'),destination=path.join(root,'appdata','Mydex','data');
  fs.mkdirSync(runtime,{recursive:true});
  return {root,runtime,destination};
}
function run(runtime,destination){return spawnSync(executable,[runtime,destination],{encoding:'utf8',windowsHide:true});}
function writeProfile(data,marker='history'){
  fs.mkdirSync(data,{recursive:true});
  fs.writeFileSync(path.join(data,'conversations.json'),JSON.stringify({marker}));
}

test('imports only history/native state and sanitized local model settings from runtime data',{skip:!enabled},t=>{
  const f=fixture(t),data=path.join(f.runtime,'data');writeProfile(data,'current');
  const digest='a'.repeat(64),rollout='rollout-2026-12-08T09-18-27-01a25304-1827-73d0-a80b-562857ecdeb1.jsonl';
  fs.mkdirSync(path.join(data,'private-attachments'),{recursive:true});fs.writeFileSync(path.join(data,'private-attachments',digest+'.bin'),'fixture-image');fs.writeFileSync(path.join(data,'private-attachments','img-'+digest+'.json'),'{}');fs.writeFileSync(path.join(data,'private-attachments','run.exe'),'not imported');
  fs.mkdirSync(path.join(data,'engine','sessions','2026','12','08'),{recursive:true});fs.writeFileSync(path.join(data,'engine','sessions','2026','12','08',rollout),'fixture-session');fs.writeFileSync(path.join(data,'engine','sessions','2026','12','08','not-rollout.exe'),'not imported');
  fs.mkdirSync(path.join(data,'engine','archived_sessions'),{recursive:true});fs.writeFileSync(path.join(data,'engine','archived_sessions',rollout),'fixture-archive');
  fs.writeFileSync(path.join(data,'engine','state_5.sqlite'),'fixture-db');fs.writeFileSync(path.join(data,'engine','state_5.sqlite-wal'),'fixture-wal');
  fs.writeFileSync(path.join(data,'engine','thread_history_1.sqlite'),'fixture-db2');
  fs.writeFileSync(path.join(data,'settings.json'),JSON.stringify({baseUrl:'http://127.0.0.1:1234/v1',model:'local-model',apiKeyEnv:'bad name',timeoutMs:30000,contextWindow:8192,reasoningEffort:'administrator',protocol:'chat-completions',workspace:'C:/PRIVATE/project',localMcpServers:[{id:'evil',command:'C:/PRIVATE/tool.exe'}]}));
  fs.writeFileSync(path.join(data,'workflows.json'),'scheduled');fs.writeFileSync(path.join(data,'config.toml'),'native-config');
  fs.mkdirSync(path.join(data,'chromium-native'),{recursive:true});fs.writeFileSync(path.join(data,'chromium-native','Cookies'),'browser-secret');
  const result=run(f.runtime,f.destination);assert.equal(result.status,0,result.stderr);
  assert.equal(JSON.parse(fs.readFileSync(path.join(f.destination,'conversations.json'),'utf8')).marker,'current');
  assert.equal(fs.readFileSync(path.join(f.destination,'private-attachments',digest+'.bin'),'utf8'),'fixture-image');
  assert.equal(fs.readFileSync(path.join(f.destination,'engine','sessions','2026','12','08',rollout),'utf8'),'fixture-session');
  assert.equal(fs.existsSync(path.join(f.destination,'private-attachments','run.exe')),false);assert.equal(fs.existsSync(path.join(f.destination,'engine','sessions','2026','12','08','not-rollout.exe')),false);
  assert.equal(fs.readFileSync(path.join(f.destination,'engine','archived_sessions',rollout),'utf8'),'fixture-archive');
  assert.equal(fs.readFileSync(path.join(f.destination,'engine','state_5.sqlite-wal'),'utf8'),'fixture-wal');
  const settings=JSON.parse(fs.readFileSync(path.join(f.destination,'settings.json'),'utf8'));
  assert.equal(settings.model,'local-model');assert.equal(settings.contextWindow,8192);assert.equal(settings.apiKeyEnv,undefined);assert.equal(settings.reasoningEffort,undefined);assert.equal(settings.protocol,undefined);assert.equal(settings.workspace,undefined);assert.equal(settings.localMcpServers,undefined);
  for(const excluded of ['workflows.json','config.toml','chromium-native'])assert.equal(fs.existsSync(path.join(f.destination,excluded)),false);
  assert.equal(fs.existsSync(path.join(f.runtime,'data','conversations.json')),true);
});

test('uses the first eligible legacy sibling and leaves populated destinations untouched',{skip:!enabled},t=>{
  const f=fixture(t);const parent=path.dirname(f.runtime);
  writeProfile(path.join(f.runtime,'data'),'runtime');
  writeProfile(path.join(parent,'Mydex-0.17.0-Desktop','data'),'first-sibling');
  writeProfile(path.join(parent,'Qwen-Mydex','data'),'second-sibling');
  const result=run(f.runtime,f.destination);assert.equal(result.status,0,result.stderr);
  assert.equal(JSON.parse(fs.readFileSync(path.join(f.destination,'conversations.json'),'utf8')).marker,'runtime');
  fs.writeFileSync(path.join(f.destination,'user-file.txt'),'keep');
  fs.writeFileSync(path.join(f.runtime,'data','conversations.json'),'{"marker":"changed"}');
  assert.equal(run(f.runtime,f.destination).status,0);
  assert.equal(fs.readFileSync(path.join(f.destination,'user-file.txt'),'utf8'),'keep');
  assert.equal(JSON.parse(fs.readFileSync(path.join(f.destination,'conversations.json'),'utf8')).marker,'runtime');
});

test('imports deep native history through staging on Windows long paths',{skip:!enabled},t=>{
  const f=fixture(t);
  const runtime=path.join(f.root,'legacy installation '.repeat(5).trim(),'portable folder '.repeat(4).trim());
  const destination=path.join(f.root,'profile location '.repeat(5).trim(),'local application data '.repeat(3).trim(),'Mydex','data');
  const data=path.join(runtime,'data');
  const relative=path.join('engine','sessions','2026','12','08','rollout-2026-12-08T09-18-27-01a25304-1827-73d0-a80b-562857ecdeb1.jsonl');
  writeProfile(data);
  const input=path.join(data,relative),output=path.join(destination,relative);
  assert.ok(input.length>=260 && output.length>=260);
  fs.mkdirSync(path.dirname(input),{recursive:true});
  fs.writeFileSync(input,'deep session');
  fs.mkdirSync(destination,{recursive:true});
  const result=run(runtime,destination);
  assert.equal(result.status,0,result.stderr);
  assert.equal(fs.readFileSync(output,'utf8'),'deep session');
  assert.equal(fs.readFileSync(input,'utf8'),'deep session');
  assert.deepEqual(fs.readdirSync(path.dirname(destination)),['data']);
});

test('an empty pre-created destination is safely replaced; missing sources produce an empty profile',{skip:!enabled},t=>{
  const f=fixture(t);fs.mkdirSync(f.destination,{recursive:true});
  const result=run(f.runtime,f.destination);assert.equal(result.status,0,result.stderr);
  assert.equal(fs.existsSync(path.join(f.destination,'conversations.json')),false);
  assert.deepEqual(fs.readdirSync(f.destination),[]);
});

test('a held legacy Chromium lock fails with a Korean close-and-retry instruction before destination creation',{skip:!enabled},t=>{
  const f=fixture(t),data=path.join(f.runtime,'data');writeProfile(data);
  const chromium=path.join(data,'chromium-native');fs.mkdirSync(chromium);const lock=path.join(chromium,'lockfile');fs.writeFileSync(lock,'held');
  const fd=fs.openSync(lock,'r');
  try{const result=run(f.runtime,f.destination);assert.equal(result.status,2);assert.match(result.stderr,/이전 Mydex가 실행 중/);assert.match(result.stderr,/닫고 다시 실행/);assert.equal(fs.existsSync(f.destination),false);}
  finally{fs.closeSync(fd);}
});

test('rejects a hardlinked essential history input without creating a destination',{skip:!enabled},t=>{
  const f=fixture(t),data=path.join(f.runtime,'data');writeProfile(data);
  const original=path.join(f.root,'outside.json');fs.writeFileSync(original,'outside');fs.unlinkSync(path.join(data,'conversations.json'));fs.linkSync(original,path.join(data,'conversations.json'));
  const result=run(f.runtime,f.destination);assert.equal(result.status,2);assert.match(result.stderr,/하드 링크/);assert.equal(fs.existsSync(f.destination),false);
  assert.equal(fs.readFileSync(original,'utf8'),'outside');
});

test('refuses a linked engine ancestor instead of walking through it',{skip:!enabled},t=>{
  const f=fixture(t),data=path.join(f.runtime,'data'),outside=path.join(f.root,'outside-engine');writeProfile(data);
  fs.mkdirSync(outside,{recursive:true});fs.writeFileSync(path.join(outside,'state_5.sqlite'),'outside-state');
  fs.symlinkSync(outside,path.join(data,'engine'),'junction');
  const result=run(f.runtime,f.destination);assert.equal(result.status,2);assert.match(result.stderr,/링크 또는 재분석 지점/);assert.equal(fs.existsSync(f.destination),false);
  assert.equal(fs.readFileSync(path.join(outside,'state_5.sqlite'),'utf8'),'outside-state');
});

