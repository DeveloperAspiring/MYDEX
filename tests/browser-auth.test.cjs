'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path'),http=require('node:http'),crypto=require('node:crypto');
const {WebService,validateConfig}=require('../src/web-tools.cjs');
const runtimeModules=path.join(process.env.MYDEX_WEB_RUNTIME_DIR || path.resolve(__dirname,'../.build/inputs/web'),'node_modules');
async function fixture(t){
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'mydex-browser-auth-')),workspace=path.join(root,'project');fs.mkdirSync(workspace);fs.writeFileSync(path.join(workspace,'proof.txt'),'UPLOAD_PROOF_한글');
 const state={sid:crypto.randomBytes(16).toString('hex'),posts:[],uploads:[],requests:[]};
 const server=http.createServer((req,res)=>{const url=new URL(req.url,'http://127.0.0.1');state.requests.push({method:req.method,path:url.pathname,cookie:req.headers.cookie||''});
  if(req.method==='POST'){const chunks=[];req.on('data',c=>chunks.push(c));req.on('end',()=>{const body=Buffer.concat(chunks);if(url.pathname==='/login'){state.posts.push(body.toString());res.writeHead(303,{'set-cookie':['sid='+state.sid+'; HttpOnly; SameSite=Lax; Path=/','scoped=SCOPED_COOKIE; Path=/prefs; SameSite=Strict'],'location':'/dashboard'});res.end();}else if(url.pathname==='/upload'){state.uploads.push({type:req.headers['content-type'],body:body.toString(),cookie:req.headers.cookie});res.setHeader('content-type','text/html');res.end('<h1>Upload received</h1><p>UPLOAD_CONFIRMED</p>');}else{res.writeHead(404);res.end();}});return;}
  res.setHeader('content-type','text/html; charset=utf-8');
  if(url.pathname==='/logout'){res.writeHead(303,{'set-cookie':'sid=; Max-Age=0; Path=/','location':'/login'});res.end();return;}
  if(url.pathname==='/dashboard'){if(!(req.headers.cookie||'').includes('sid='+state.sid)){res.writeHead(302,{location:'/login'});res.end();return;}res.end('<title>Authenticated dashboard</title><h1>Logged in</h1><form method="POST" action="/upload" enctype="multipart/form-data"><input type="file" name="proof" id="proof"><button id="send">Upload</button></form><a href="/logout" id="logout">Logout</a>');return;}
  res.end('<title>Login</title><form method="POST" action="/login"><input name="username" id="user"><input type="password" name="password" id="password"><button id="signin">Sign in</button></form>');
 });await new Promise(r=>server.listen(0,'127.0.0.1',r));const origin='http://127.0.0.1:'+server.address().port;
 const config={enabled:true,browserEnabled:true,runtimeModules,timeoutMs:15000,workspace,sessionFile:path.join(root,'data','web-sessions','session.json'),allowLocalOrigins:[origin],allowedWriteOrigins:[origin],allowBrowserWrites:true,protectedUploadRoots:require('../src/workspace-services.cjs').protectedRoots()};
 const services=[];const create=extra=>{const s=new WebService({...config,...extra});services.push(s);return s;};
 t.after(async()=>{for(const s of services)await s.close();server.closeAllConnections();await new Promise(r=>server.close(r));fs.rmSync(root,{recursive:true,force:true});});return{root,workspace,origin,state,config,create};
}
async function login(s,origin){await s.call('browser_open',{url:origin+'/login'});await s.call('browser_fill',{selector:'#user',text:'fixture-user'});const filled=await s.call('browser_fill',{selector:'#password',text:'fixture-password'});assert(!JSON.stringify(filled).includes('fixture-password'));return s.call('browser_click',{selector:'#signin'});}
test('Chromium login preserves multiple cookies across POST/303 and submits real multipart project bytes',{timeout:45000},async t=>{
 const f=await fixture(t),s=f.create();const dashboard=await login(s,f.origin);assert.equal(dashboard.title,'Authenticated dashboard');assert.equal(f.state.posts.length,1);assert.match(f.state.posts[0],/password=fixture-password/);assert(!JSON.stringify(dashboard).includes(f.state.sid));
 const cookies=await s.context.cookies();assert.equal(cookies.find(c=>c.name==='sid').httpOnly,true);assert.equal(cookies.find(c=>c.name==='scoped').path,'/prefs');assert.equal(cookies.find(c=>c.name==='scoped').sameSite,'Strict');assert(!f.state.requests.find(r=>r.path==='/dashboard').cookie.includes('scoped='));
 const attached=await s.call('browser_upload',{selector:'#proof',paths:['proof.txt']});assert.deepEqual(attached.attachedFiles,[{name:'proof.txt',size:Buffer.byteLength('UPLOAD_PROOF_한글')}]);assert(!JSON.stringify(attached).includes(f.workspace));
 const confirmed=await s.call('browser_click',{selector:'#send'});assert.match(confirmed.text,/UPLOAD_CONFIRMED/);assert.equal(f.state.uploads.length,1);assert.match(f.state.uploads[0].type,/multipart\/form-data; boundary=/);assert.match(f.state.uploads[0].body,/UPLOAD_PROOF_한글/);assert.match(f.state.uploads[0].body,/filename="proof.txt"/);assert(f.state.uploads[0].cookie.includes('sid='+f.state.sid));
 await s.call('browser_open',{url:f.origin+'/logout'});await s.call('browser_open',{url:f.origin+'/dashboard'});assert.equal((await s.call('browser_read',{})).title,'Login');
});
test('browser writes require the explicit exact origin and uploads reject traversal and linked files',{timeout:45000},async t=>{
 const f=await fixture(t),readonly=f.create({allowBrowserWrites:false});await readonly.call('browser_open',{url:f.origin+'/login'});await assert.rejects(readonly.call('browser_click',{selector:'#signin'}),e=>e.code==='BROWSER_WRITE_NOT_ALLOWED');assert.equal(f.state.posts.length,0);
 const s=f.create();await login(s,f.origin);for(const name of ['../proof.txt',f.workspace+'/proof.txt','.codex/auth.json','proof.txt:stream'])await assert.rejects(s.call('browser_upload',{selector:'#proof',paths:[name]}),e=>e.code==='BROWSER_UPLOAD_PATH');
 fs.linkSync(path.join(f.workspace,'proof.txt'),path.join(f.workspace,'linked.txt'));await assert.rejects(s.call('browser_upload',{selector:'#proof',paths:['linked.txt']}),e=>e.code==='BROWSER_UPLOAD_PATH');assert.equal(f.state.uploads.length,0);
});
test('optional saved sessions restore login after browser restart and clear without touching another file',{timeout:45000},async t=>{
 const f=await fixture(t),s=f.create({persistSession:true});await login(s,f.origin);await s.call('browser_close',{});assert(fs.existsSync(f.config.sessionFile));
 const restored=f.create({persistSession:true});const page=await restored.call('browser_open',{url:f.origin+'/dashboard'});assert.equal(page.title,'Authenticated dashboard');const other=path.join(f.root,'keep.json');fs.writeFileSync(other,'keep');await restored.call('browser_session_clear',{});assert(!fs.existsSync(f.config.sessionFile));assert.equal(fs.readFileSync(other,'utf8'),'keep');assert.equal((await restored.call('browser_open',{url:f.origin+'/dashboard'})).title,'Login');
});
test('session config requires a dedicated path and uploads cannot select profile data',async t=>{
 assert.throws(()=>validateConfig({enabled:true,persistSession:true,workspace:path.resolve('workspace'),sessionFile:path.resolve('workspace/session.json')}),/dedicated/);
 const f=await fixture(t);assert.throws(()=>f.create({workspace:f.root,persistSession:true}),e=>e.code==='WEB_CONFIG');const s=f.create({persistSession:true});s.config.workspace=f.root;
 let captured=false;await assert.rejects(s.saveSession({storageState:async()=>{captured=true;return{cookies:[],origins:[]};}}),e=>e.code==='BROWSER_SESSION_INVALID');assert.equal(captured,false);assert(!fs.existsSync(f.config.sessionFile));
});
test('cookie admission rejects unrelated domains and preserves security attributes without returning values',async t=>{
 const f=await fixture(t),s=f.create(),admitted=[];s.context={addCookies:async cookies=>admitted.push(...cookies)};
 await s.applyCookies({url:'https://example.com/login',headers:{'set-cookie':['session=SESSION_PRIVATE_VALUE; Secure; HttpOnly; SameSite=None; Path=/auth','invalid=DO_NOT_ACCEPT; Domain=other.example; Path=/','partition=PARTITIONED_VALUE; Secure; SameSite=None; Partitioned; Path=/']}});
 assert.equal(admitted.length,1);assert.equal(admitted[0].name,'session');assert.equal(admitted[0].secure,true);assert.equal(admitted[0].httpOnly,true);assert.equal(admitted[0].sameSite,'None');assert.equal(admitted[0].path,'/auth');
 s.context=null;
});
test('tool results redact quoted, backslash and Unicode secrets recursively before JSON encoding',async t=>{
 const s=new WebService({enabled:true,browserEnabled:false});t.after(()=>s.close());const secret='quote"slash\\한글🙂';s.sensitiveValues.add(secret);
 s.search=async()=>({text:'Echo '+secret,nested:[{value:secret}],sourceURL:'https://example.com/'+secret});const value=await s.call('web_search',{queries:['fixture']});
 assert.equal(value.text,'Echo [REDACTED]');assert.equal(value.nested[0].value,'[REDACTED]');assert.equal(value.sourceURL,'https://example.com/[REDACTED]');assert(!JSON.stringify(value).includes('한글'));
});
test('trusted original profile roots block upload before bytes are read under the native redirected environment',async t=>{
 const f=await fixture(t),original=path.join(f.root,'original-user'),protectedRoot=path.join(original,'AppData','Roaming','Codex'),auth=path.join(protectedRoot,'auth.json');fs.mkdirSync(protectedRoot,{recursive:true});fs.writeFileSync(auth,'OWNED_AUTH_CANARY');
 const {childEnvironment}=require('../src/engine.cjs'),env=childEnvironment({home:path.join(f.root,'isolated-data','engine'),parentEnv:{...process.env,USERPROFILE:original}});
 const {WorkspaceServices}=require('../src/workspace-services.cjs'),oldBytes=WorkspaceServices.prototype.bytes,oldProfile=process.env.USERPROFILE;let readCalls=0,attached=0;
 WorkspaceServices.prototype.bytes=function(...args){readCalls++;return oldBytes.apply(this,args);};process.env.USERPROFILE=env.USERPROFILE;
 try{const s=f.create({workspace:original,protectedUploadRoots:[protectedRoot]});s.page={url:()=>f.origin};await assert.rejects(s.upload({getAttribute:async()=> 'file',setInputFiles:async()=>{attached++;}},['AppData/Roaming/Codex/auth.json']),e=>e.code==='BROWSER_UPLOAD_PATH');assert.equal(readCalls,0);assert.equal(attached,0);}
 finally{WorkspaceServices.prototype.bytes=oldBytes;if(oldProfile===undefined)delete process.env.USERPROFILE;else process.env.USERPROFILE=oldProfile;}
});
test('clearing a session invalidates an already-running headed persistence snapshot',async t=>{
 const f=await fixture(t),s=f.create({persistSession:true,headless:false});let release,started;const begun=new Promise(r=>{started=r;});
 s.context={storageState:()=>{started();return new Promise(r=>{release=r;});}};s.browser={close:async()=>{}};
 s.scheduleSessionSave();await begun;const cleared=await s.call('browser_session_clear',{});assert.equal(cleared.cleared,true);assert(!fs.existsSync(f.config.sessionFile));
 release({cookies:[],origins:[]});await new Promise(r=>setTimeout(r,20));assert(!fs.existsSync(f.config.sessionFile));
});
test('a workspace containing profile data still permits stateless web tools without creating session state',async t=>{
 const f=await fixture(t),s=f.create({workspace:f.root,persistSession:false});s.fetch=async()=>({sourceURL:'https://example.com/',text:'STATELESS_CANARY'});
 const value=await s.call('web_fetch',{url:'https://example.com/'});assert.equal(value.text,'STATELESS_CANARY');await s.saveSession({storageState:async()=>{throw Error('State was accessed while persistence is off');}});assert(!fs.existsSync(f.config.sessionFile));
});
test('legacy helper configuration without an explicit parent protection snapshot cannot upload files',async t=>{
 const f=await fixture(t),legacy={...f.config};delete legacy.protectedUploadRoots;const s=new WebService(legacy);t.after(()=>s.close());s.page={url:()=>f.origin};let selected=false;
 await assert.rejects(s.upload({getAttribute:async()=> 'file',setInputFiles:async()=>{selected=true;}},['proof.txt']),e=>e.code==='BROWSER_UPLOAD_PATH');assert.equal(selected,false);assert.doesNotThrow(()=>s.assertWriteOrigin(f.origin));
});
