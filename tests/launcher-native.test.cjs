'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {execFileSync, spawnSync} = require('node:child_process');
const {parseArgs, validateDefaultDataDirectory} = require('../scripts/build-portable.cjs');
const compiler = ['C:/Windows/Microsoft.NET/Framework64/v4.0.30319/csc.exe', 'C:/Windows/Microsoft.NET/Framework/v4.0.30319/csc.exe'].find(file => fs.existsSync(file));
const checkRoot = path.resolve(__dirname, '../.build/test-runs/local-desktop-check');

test('portable builder accepts explicit default profile without changing portable defaults', () => {
  const base = ['--source-runtime','runtime','--app-dir','app','--out','out'];
  assert.equal(parseArgs(base)['default-data-dir'], undefined);
  assert.equal(parseArgs([...base,'--default-data-dir','profile with spaces'])['default-data-dir'], 'profile with spaces');
  assert.throws(() => parseArgs([...base,'--default-data-dir']), /Unknown or incomplete/);
});

test('compiled .NET launcher selects profiles, quotes paths and isolates production test switches', {skip: process.platform !== 'win32' || !compiler}, async t => {
  fs.mkdirSync(checkRoot, {recursive:true});
  const root = fs.mkdtempSync(path.join(checkRoot, 'launcher native '));
  t.after(() => fs.rmSync(root, {recursive:true,force:true}));
  const runtime = path.join(root, 'runtime with spaces');
  const shared = path.join(root, 'shared profile');
  const override = path.join(root, 'explicit profile');
  const localAppData = path.join(root, 'local app data');
  fs.mkdirSync(runtime); fs.mkdirSync(shared); fs.mkdirSync(override); fs.mkdirSync(localAppData);
  const source = fs.readFileSync(path.resolve(__dirname, '../scripts/launcher.cs'), 'utf8');
  const compile = (input, output, extra=[]) => execFileSync(compiler, ['/nologo','/target:winexe','/optimize+','/reference:System.Windows.Forms.dll', ...extra, `/out:${output}`, input], {windowsHide:true,stdio:'pipe'});
  const launcher = path.join(runtime, 'Mydex.exe');
  const profileImport = path.resolve(__dirname, '../scripts/profile-import.cs');
  assert.ok(fs.existsSync(profileImport), 'profile import helper is included with the native launcher');
  execFileSync(compiler, ['/nologo','/target:winexe','/optimize+','/reference:System.Windows.Forms.dll','/reference:System.Web.Extensions.dll',`/out:${launcher}`,path.resolve(__dirname, '../scripts/launcher.cs'),profileImport], {windowsHide:true,stdio:'pipe'});
  const stubSource = path.join(root, 'RuntimeStub.cs');
  fs.writeFileSync(stubSource, `using System; using System.IO; using System.Collections.Generic; using System.Web.Script.Serialization;
class RuntimeStub { static void Main(string[] args) {
var result = new Dictionary<string,object>(); result["args"] = args; result["cwd"] = Environment.CurrentDirectory;
foreach (string key in new string[] {"MYDEX_DATA_DIR","MYDEX_BROWSER_TEST_ORIGIN","MYDEX_TEST_MARKER","MYDEX_LAUNCHER_QA","ELECTRON_RUN_AS_NODE","MYDEX_FAKE_API_KEY"}) result[key] = Environment.GetEnvironmentVariable(key);
File.WriteAllText(Environment.GetEnvironmentVariable("MYDEX_STUB_OUTPUT"), new JavaScriptSerializer().Serialize(result)); }}
`);
  compile(stubSource, path.join(runtime,'ChatGPT.exe'), ['/reference:System.Web.Extensions.dll']);
  // Only error presentation changes in this test binary, so negative path
  // cases can run unattended without creating a Windows MessageBox.
  const probeSource = path.join(root, 'LauncherProbe.cs');
  fs.writeFileSync(probeSource, source.replace('MessageBox.Show("Mydex could not start.\\n\\n" + error.Message, "Mydex", MessageBoxButtons.OK, MessageBoxIcon.Error);', 'Console.Error.WriteLine(error.Message);'));
  assert.notEqual(fs.readFileSync(probeSource,'utf8'),source);
  const probe = path.join(runtime,'MydexProbe.exe'); execFileSync(compiler, ['/nologo','/target:winexe','/optimize+','/reference:System.Windows.Forms.dll','/reference:System.Web.Extensions.dll',`/out:${probe}`,probeSource,profileImport], {windowsHide:true,stdio:'pipe'});
  let sequence = 0;
  const sidecar = path.join(runtime,'Mydex.default-data-dir');
  async function run(env={}, args=[], binary=launcher) {
    const output = path.join(root, `result-${sequence++}.json`);
    const inherited = {...process.env};
    for (const key of ['MYDEX_DATA_DIR','MYDEX_BROWSER_TEST_ORIGIN','MYDEX_TEST_MARKER','MYDEX_LAUNCHER_QA','ELECTRON_RUN_AS_NODE']) delete inherited[key];
    const result = spawnSync(binary,args,{cwd:root,env:{...inherited, LOCALAPPDATA:localAppData, MYDEX_STUB_OUTPUT:output,...env},windowsHide:true,encoding:'utf8'});
    assert.equal(result.error,undefined);
    if (result.status !== 0) return {status:result.status,stderr:result.stderr};
    const until = Date.now()+5000;
    while (!fs.existsSync(output) && Date.now()<until) await new Promise(resolve=>setTimeout(resolve,20));
    assert.ok(fs.existsSync(output), 'runtime stub produced its result');
    return JSON.parse(fs.readFileSync(output,'utf8'));
  }
  const verify = (result, data) => {
    assert.equal(result.MYDEX_DATA_DIR,data);
    assert.equal(result.cwd,runtime);
    assert.deepEqual(result.args,[`--user-data-dir=${path.join(data,'chromium-native')}`,'--disable-background-networking','--disable-component-update','--disable-sync','--no-first-run']);
  };
  await t.test('fresh LocalAppData default precreates Chromium and suppresses inherited test switches', async()=> {
    const result=await run({MYDEX_BROWSER_TEST_ORIGIN:'http://127.0.0.1:8100',MYDEX_TEST_MARKER:'marker',ELECTRON_RUN_AS_NODE:'1',MYDEX_FAKE_API_KEY:'test-not-a-secret'},['--user-data-dir=C:\\bad','--remote-debugging-port=9222']);
    const data=path.join(localAppData,'Mydex','data'); verify(result,data);
    assert.ok(fs.statSync(path.join(data,'chromium-native')).isDirectory());
    for(const key of ['MYDEX_BROWSER_TEST_ORIGIN','MYDEX_TEST_MARKER','ELECTRON_RUN_AS_NODE','MYDEX_LAUNCHER_QA']) assert.equal(result[key],null);
    assert.equal(result.MYDEX_FAKE_API_KEY,'test-not-a-secret');
  });
  await t.test('sidecar reuses existing shared settings and history without copying', async()=> {
    fs.writeFileSync(sidecar,shared+'\n');
    fs.writeFileSync(path.join(shared,'settings.json'),'existing-settings');
    fs.writeFileSync(path.join(shared,'conversations.json'),'existing-history');
    verify(await run(),shared);
    assert.equal(fs.readFileSync(path.join(shared,'settings.json'),'utf8'),'existing-settings');
    assert.equal(fs.readFileSync(path.join(shared,'conversations.json'),'utf8'),'existing-history');
    assert.ok(!fs.existsSync(path.join(runtime,'data','settings.json')));
  });
  await t.test('native startup migrates into a long AppData profile before starting Chromium',async()=> {
    const longAppData=path.join(root,'application data '.repeat(7).trim(),'nested folder '.repeat(6).trim());
    const data=path.join(longAppData,'Mydex','data');
    assert.ok(data.length>=260);
    const legacy=path.join(root,'Mydex-0.17.0-Desktop','data');
    fs.mkdirSync(legacy,{recursive:true});
    fs.writeFileSync(path.join(legacy,'conversations.json'),'{"marker":"long AppData"}');
    fs.unlinkSync(sidecar);
    try {
      verify(await run({LOCALAPPDATA:longAppData},[],probe),data);
      assert.equal(fs.readFileSync(path.join(data,'conversations.json'),'utf8'),'{"marker":"long AppData"}');
      assert.ok(fs.statSync(path.join(data,'chromium-native')).isDirectory());
      assert.deepEqual(fs.readdirSync(path.dirname(data)),['data']);
    } finally {fs.writeFileSync(sidecar,shared+'\n');}
  });
  await t.test('explicit override wins over sidecar including relative paths',async()=> {
    verify(await run({MYDEX_DATA_DIR:override}),override);
    verify(await run({MYDEX_DATA_DIR:'explicit profile'}),override);
  });
  await t.test('normal launch removes inherited browser QA markers and run-as-node but preserves API key environment',async()=> {
    const result=await run({MYDEX_BROWSER_TEST_ORIGIN:'http://127.0.0.1:8100',MYDEX_TEST_MARKER:'marker',ELECTRON_RUN_AS_NODE:'1',MYDEX_FAKE_API_KEY:'test-not-a-secret'});
    verify(result,shared); for(const key of ['MYDEX_BROWSER_TEST_ORIGIN','MYDEX_TEST_MARKER','ELECTRON_RUN_AS_NODE','MYDEX_LAUNCHER_QA']) assert.equal(result[key],null);
    assert.equal(result.MYDEX_FAKE_API_KEY,'test-not-a-secret');
  });
  await t.test('QA requires an explicit data override as well as opt-in',async()=> {
    const qa={MYDEX_LAUNCHER_QA:'1',MYDEX_BROWSER_TEST_ORIGIN:'http://127.0.0.1:8100',MYDEX_TEST_MARKER:'marker'};
    assert.equal((await run(qa)).MYDEX_TEST_MARKER,null);
    const result=await run({...qa,MYDEX_DATA_DIR:override}); verify(result,override);
    assert.equal(result.MYDEX_BROWSER_TEST_ORIGIN,qa.MYDEX_BROWSER_TEST_ORIGIN); assert.equal(result.MYDEX_TEST_MARKER,'marker'); assert.equal(result.MYDEX_LAUNCHER_QA,null);
  });
  await t.test('missing and malformed shared profile fails without creating a fresh profile',async()=> {
    const missing=path.join(root,'missing profile'); fs.writeFileSync(sidecar,missing+'\n');
    assert.equal((await run({},[],probe)).status,1); assert.ok(!fs.existsSync(missing));
    for(const value of ['relative-data','C:relative','\\root-relative','C:\\one\nC:\\two']) {fs.writeFileSync(sidecar,value);assert.equal((await run({},[],probe)).status,1);}
    fs.writeFileSync(sidecar,shared+'\n');
  });
  await t.test('protected authentication and installation paths are rejected',async()=> {
    for(const name of ['.codex','WindowsApps']) assert.equal((await run({MYDEX_DATA_DIR:path.join(root,name)},[],probe)).status,1);
    assert.equal((await run({MYDEX_DATA_DIR:'\\\\localhost\\share'},[],probe)).status,1);
  });
  await t.test('junctions cannot redirect a selected profile',async()=> {
    const junction=path.join(root,'profile junction'); fs.symlinkSync(shared,junction,'junction');
    assert.throws(()=>validateDefaultDataDirectory(junction),/reparse/);
    assert.equal((await run({MYDEX_DATA_DIR:junction},[],probe)).status,1);
    fs.unlinkSync(junction);
  });
  await t.test('builder validates existing local shared profiles without creating or editing them',()=> {
    assert.equal(validateDefaultDataDirectory(shared),shared);
    assert.throws(()=>validateDefaultDataDirectory(path.join(root,'does not exist')));
    assert.throws(()=>validateDefaultDataDirectory(path.join(root,'.codex')),/safe local/);
    assert.throws(()=>validateDefaultDataDirectory(path.join(root,'WindowsApps')),/safe local/);
  });
});
