'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');const os=require('node:os');const path=require('node:path');const http=require('node:http');
const {endpoint,localRequest,modelIds}=require('../src/policy.cjs');
const {SettingsStore,writeEngineConfig}=require('../src/settings.cjs');
const {LocalProxy}=require('../src/local-proxy.cjs');
async function server(handler){const value=http.createServer(handler);await new Promise(r=>value.listen(0,'127.0.0.1',r));return {value,url:`http://127.0.0.1:${value.address().port}/v1`,stop:()=>new Promise(r=>{value.close(r);value.closeAllConnections();})};}
test('endpoint policy rejects public hosts, URL credentials, encoded separators and protocol confusion',()=>{
  assert.equal(endpoint('http://localhost:1234/v1/'),'http://127.0.0.1:1234/v1');
  assert.equal(endpoint('http://[::1]:1234/v1'),'http://[::1]:1234/v1');
  for(const input of ['https://api.openai.com/v1','http://127.0.0.1.evil.test/v1','http://user:pass@127.0.0.1/v1','file:///tmp/a','http://127.0.0.1/v1?key=x','http://127.0.0.1/v1#x','http://127.0.0.1/v1%2fsecret'])assert.throws(()=>endpoint(input));
});
test('settings persist only local metadata and engine config disables cloud exports',t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'mydex-settings-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const store=new SettingsStore(path.join(root,'data'),path.join(root,'workspace'));
  const settings=store.save({...store.get(),baseUrl:'http://localhost:1234/v1/',model:'local-model',apiKeyEnv:'LOCAL_KEY',apiKey:'must-not-persist'});
  assert.equal(settings.baseUrl,'http://127.0.0.1:1234/v1');assert.equal(store.get().model,'local-model');
  assert(!fs.readFileSync(store.file,'utf8').includes('must-not-persist'));
  assert.throws(()=>store.save({...settings,baseUrl:'https://api.openai.com/v1'}));
  const config=writeEngineConfig(path.join(root,'engine'),settings,'http://127.0.0.1:19999/token/v1');
  assert.match(config,/requires_openai_auth = false/);assert.match(config,/remote_compaction = "unsupported"/);assert.match(config,/metrics_exporter = "none"/);assert.match(config,/network_access = false/);
  assert.match(config,/default_mode_request_user_input = true/);assert.match(config,/\[agents\]\nenabled = true\nmax_concurrent_threads_per_session = 1/);assert.ok(!config.includes('default_subagent_model'));assert.ok(!config.includes('multi_agent_v2 = true'));assert.match(config,/code_mode = true/);
  fs.writeFileSync(store.file,'broken json');assert.throws(()=>store.get(),/손상/);
});
test('local requests refuse redirect before visiting its target',async t=>{
  let calls=0;const upstream=await server((_req,res)=>{calls++;res.writeHead(302,{location:'https://example.com/'});res.end();});t.after(upstream.stop);
  await assert.rejects(localRequest(upstream.url,'/models'),/리다이렉트/);assert.equal(calls,1);
  assert.throws(()=>modelIds({error:'not a model list'}));assert.deepEqual(modelIds({data:[{id:'a'},{id:'a'},{id:'b'},{}]}),[{id:'a'},{id:'b'}]);
});
test('gateway is capability scoped, preserves SSE bytes and tool arguments, strips hosted controls',async t=>{
  const seen=[];const wire=Buffer.from('event: response.output_text.delta\ndata: {"delta":"한글🙂"}\n\n');
  const upstream=await server((req,res)=>{const chunks=[];req.on('data',x=>chunks.push(x));req.on('end',()=>{seen.push({path:req.url,authorization:req.headers.authorization,body:Buffer.concat(chunks).toString('utf8')});res.writeHead(200,{'content-type':'text/event-stream'});for(let i=0;i<wire.length;i++)res.write(wire.subarray(i,i+1));res.end();});});t.after(upstream.stop);
  const proxy=new LocalProxy({baseUrl:upstream.url,model:'local',timeoutMs:1000},{apiKey:'fixture-secret'});await proxy.start();t.after(()=>proxy.stop());
  const denied=await fetch(proxy.baseUrl.replace(proxy.token,'wrong')+'/responses',{method:'POST',body:'{}'});assert.equal(denied.status,403);assert.equal(seen.length,0);
  const args='{"command":"read fixture.txt"}';const response=await fetch(proxy.baseUrl+'/responses',{method:'POST',body:JSON.stringify({model:'local',stream:true,reasoning:{effort:'high'},service_tier:'priority',tools:[{type:'function',name:'exec'}],input:[{type:'function_call',call_id:'id-1',arguments:args}]})});
  assert.deepEqual(Buffer.from(await response.arrayBuffer()),wire);const body=JSON.parse(seen[0].body);assert.equal(body.store,false);assert(!('reasoning'in body));assert(!('service_tier'in body));assert.equal(body.input[0].arguments,args);assert.equal(seen[0].authorization,'Bearer fixture-secret');
  for(const value of [null,[],{model:'other'},{model:'local',tools:[{type:'web_search'}]}]){const r=await fetch(proxy.baseUrl+'/responses',{method:'POST',body:JSON.stringify(value)});assert.equal(r.status,400);}
  const outside=await fetch(proxy.baseUrl+'/../account/login/start');assert.equal(outside.status,403);assert.equal(seen.length,1);
});
test('gateway rejects redirects and upstream failure without fallback',async t=>{
  let calls=0;const upstream=await server((_req,res)=>{calls++;res.writeHead(307,{location:'https://api.openai.com/v1/responses'});res.end();});t.after(upstream.stop);
  const proxy=new LocalProxy({baseUrl:upstream.url,model:'local',timeoutMs:1000});await proxy.start();t.after(()=>proxy.stop());
  const response=await fetch(proxy.baseUrl+'/responses',{method:'POST',body:JSON.stringify({model:'local'})});assert.equal(response.status,502);assert.equal(calls,1);assert.match(await response.text(),/redirects are blocked/);
});
test('gateway cancellation closes upstream stream',async t=>{
  let markClosed;const closed=new Promise(r=>markClosed=r);
  const upstream=await server((_req,res)=>{res.writeHead(200,{'content-type':'text/event-stream'});res.write('data: first\n\n');res.on('close',markClosed);});t.after(upstream.stop);
  const proxy=new LocalProxy({baseUrl:upstream.url,model:'local',timeoutMs:5000});await proxy.start();t.after(()=>proxy.stop());
  const abort=new AbortController();const response=await fetch(proxy.baseUrl+'/responses',{method:'POST',body:JSON.stringify({model:'local'}),signal:abort.signal});await response.body.getReader().read();abort.abort();
  await Promise.race([closed,new Promise((_,reject)=>{const timer=setTimeout(()=>reject(Error('Upstream stream leaked')),1500);timer.unref();})]);
});
