'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),http=require('node:http'),net=require('node:net');
const {BrowserNetworkProxy}=require('../src/browser-network-proxy.cjs');
const {WebService}=require('../src/web-tools.cjs');
async function listen(t,server){await new Promise(r=>server.listen(0,'127.0.0.1',r));t.after(async()=>{server.closeAllConnections?.();await new Promise(r=>server.close(r));});return server.address().port;}
async function setup(t,origins=[]){const policy=new WebService({enabled:true,browserEnabled:true,allowLocalOrigins:origins}),proxy=new BrowserNetworkProxy(policy);await proxy.start();t.after(async()=>{await proxy.close();await policy.close();});return {proxy,policy};}
function request(proxy,url,{auth=true,method='GET',body,headers={}}={}){return new Promise((resolve,reject)=>{const req=http.request({host:'127.0.0.1',port:proxy.port,path:url,method,agent:false,headers:{...(auth?{'proxy-authorization':proxy.authorization}:{}),...headers}},res=>{const data=[];res.on('data',c=>data.push(c));res.on('end',()=>resolve({status:res.statusCode,headers:res.headers,body:Buffer.concat(data)}));});req.on('error',reject);req.end(body);});}
function connect(proxy,authority,{auth=true}={}){return new Promise((resolve,reject)=>{const req=http.request({host:'127.0.0.1',port:proxy.port,method:'CONNECT',path:authority,agent:false,headers:auth?{'proxy-authorization':proxy.authorization}:{}});req.on('connect',(res,socket,head)=>resolve({status:res.statusCode,socket,head}));req.on('error',reject);req.end();});}
test('fixed proxy removes loopback bypass and requires unguessable proxy-only credentials',async t=>{
 const {proxy}=await setup(t);assert.deepEqual(proxy.proxyConfig(),{mode:'fixed_servers',proxyRules:'http://127.0.0.1:'+proxy.port,proxyBypassRules:'<-loopback>'});assert(!JSON.stringify(proxy.snapshot()).includes(proxy.password));assert.equal((await request(proxy,'http://127.0.0.1:1/',{auth:false})).status,407);
 const unauth=await connect(proxy,'example.com:443',{auth:false});assert.equal(unauth.status,407);unauth.socket.destroy();let called=false;assert(!proxy.login({isProxy:false,host:'127.0.0.1',port:proxy.port,realm:proxy.realm},()=>called=true));assert(!called);assert(proxy.login({isProxy:true,host:'127.0.0.1',port:proxy.port,realm:proxy.realm},(u,p)=>{assert.equal(u,proxy.username);assert.equal(p,proxy.password);}));
});
test('HTTP forwards streaming bytes/cookies without proxy credentials and pins the checked IP',async t=>{
 let received,credentials,host;const port=await listen(t,http.createServer((req,res)=>{host=req.headers.host;credentials=req.headers['proxy-authorization'];const chunks=[];req.on('data',c=>chunks.push(c));req.on('end',()=>{received=Buffer.concat(chunks);res.setHeader('set-cookie','fixture=ok; Path=/');res.end('native-stream');});}));
 const {proxy,policy}=await setup(t);const checked=policy.checkedUrl.bind(policy);policy.checkedUrl=async(value,provider,signal)=>{const u=new URL(value);if(u.hostname==='fixture.invalid')return {url:u,answer:{address:'127.0.0.1',family:4}};return checked(value,provider,signal);};
 const body=Buffer.from('raw=한글&exact=1'),result=await request(proxy,'http://fixture.invalid:'+port+'/post?do-not-log=1',{method:'POST',body,headers:{cookie:'fixture=existing'}});assert.equal(result.status,200);assert.equal(result.body.toString(),'native-stream');assert.deepEqual(received,body);assert.equal(credentials,undefined);assert.equal(host,'fixture.invalid:'+port);assert.deepEqual(result.headers['set-cookie'],['fixture=ok; Path=/']);assert.equal(proxy.snapshot().httpRequests,1);
});
test('CONNECT is an opaque byte tunnel to the validated destination, with no TLS termination',async t=>{
 const port=await listen(t,net.createServer(socket=>socket.pipe(socket))),{proxy}=await setup(t,['https://127.0.0.1:'+port]);const tunnel=await connect(proxy,'127.0.0.1:'+port);t.after(()=>tunnel.socket.destroy());assert.equal(tunnel.status,200);const bytes=Buffer.from([22,3,3,0,5,0,255,128,1,42]);const echoed=new Promise((resolve,reject)=>{tunnel.socket.once('data',resolve);tunnel.socket.once('error',reject);});tunnel.socket.write(bytes);assert.deepEqual(await echoed,bytes);assert.equal(proxy.snapshot().tls,'end-to-end-no-mitm');tunnel.socket.destroy();
});
test('private, malformed, alternate local origins and fresh rebinding targets never connect',async t=>{
 let reached=0;const port=await listen(t,http.createServer((_req,res)=>{reached++;res.end('forbidden');})),{proxy,policy}=await setup(t);
 assert.equal((await request(proxy,'http://127.0.0.1:'+port+'/')).status,403);assert.equal((await request(proxy,'/relative')).status,403);assert.equal((await request(proxy,'http://u:p@127.0.0.1:'+port+'/')).status,403);
 for(const authority of ['127.0.0.1:'+port,'127.0.0.1:0','example.com:443/hidden','user@example.com:443']){const r=await connect(proxy,authority);assert.equal(r.status,403);r.socket.destroy();}
 assert.equal(reached,0);await proxy.close();assert(proxy.closed);assert.equal(proxy.snapshot().activeSockets,0);policy.lifecycle.abort();
});
test('project cancellation terminates established tunnels and queued DNS checks',async t=>{
 const port=await listen(t,net.createServer(()=>{})),{proxy,policy}=await setup(t,['https://127.0.0.1:'+port]),r=await connect(proxy,'127.0.0.1:'+port);assert.equal(r.status,200);const closed=new Promise(resolve=>r.socket.once('close',resolve));policy.lifecycle.abort();await closed;await proxy.close();assert.equal(proxy.snapshot().activeSockets,0);
});
test('each new tunnel revalidates DNS instead of reusing an earlier public resolution',async t=>{const dns=require('node:dns').promises,original=dns.lookup;let lookups=0;dns.lookup=async(host,options)=>host==='rebind.invalid'?[{address:++lookups===1?'93.184.216.34':'127.0.0.1',family:4}]:original(host,options);t.after(()=>{dns.lookup=original;});const {proxy,policy}=await setup(t);await policy.checkedUrl('https://rebind.invalid/');const result=await connect(proxy,'rebind.invalid:443');assert.equal(result.status,403);result.socket.destroy();assert.equal(lookups,2);assert.equal(proxy.snapshot().connections,0);});

test('the proxy requires a current request grant for a development HTTP endpoint or WebSocket tunnel', async t => {
  const port = await listen(t, http.createServer((_req, res) => res.end('owned')));
  const origin = 'http://127.0.0.1:' + port;
  const {proxy, policy} = await setup(t);
  policy.config.devOrigins = [origin];
  const url = new URL('/fixture', origin);
  assert.equal((await request(proxy, url.href)).status, 403);

  proxy.authorizeDevRequest(1, url, 'GET', () => true);
  assert.equal((await request(proxy, url.href, {method: 'HEAD'})).status, 403);
  assert.equal((await request(proxy, url.href)).body.toString(), 'owned');
  assert.equal((await request(proxy, url.href)).status, 403);

  proxy.authorizeDevRequest(2, new URL('ws://' + url.host), 'GET', () => false);
  const stale = await connect(proxy, url.host);
  assert.equal(stale.status, 403);
  stale.socket.destroy();
  assert.equal(proxy.snapshot().connections, 1);
});
