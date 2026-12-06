'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),http=require('node:http'),path=require('node:path'),zlib=require('node:zlib');
const {WebService,BrowserResourceBudget,browserResponseLimit,navigationBudget,blockedResource}=require('../src/web-tools.cjs');
const MiB=1024*1024,runtimeModules=path.join(process.env.MYDEX_WEB_RUNTIME_DIR || path.resolve(__dirname,'../.build/inputs/web'),'node_modules');
const wait=ms=>new Promise(r=>setTimeout(r,ms));
async function fixture(t,handler){const server=http.createServer(handler);await new Promise(r=>server.listen(0,'127.0.0.1',r));t.after(async()=>{server.closeAllConnections();await new Promise(r=>server.close(r));});return 'http://127.0.0.1:'+server.address().port;}
function service(t,origin){const value=new WebService({enabled:true,browserEnabled:true,runtimeModules,allowLocalOrigins:[origin],timeoutMs:12000});t.after(()=>value.close());return value;}

test('browser asset type limits are finite, internal and do not expand HTTP text fetching',async t=>{
 const bytes=Buffer.alloc(3993527,32),origin=await fixture(t,(_req,res)=>{res.setHeader('content-type','application/javascript');res.end(bytes);}),s=service(t,origin);
 const allowed=await s.request(origin,{browserResourceType:'Script'});assert.equal(allowed.body.length,bytes.length);
 await assert.rejects(s.request(origin),e=>e.code==='WEB_TOO_LARGE'&&e.limitBytes===2*MiB);
 await assert.rejects(s.request(origin,{headers:{'x-resource-type':'Script','sec-fetch-dest':'script'}}),e=>e.code==='WEB_TOO_LARGE');
 await assert.rejects(s.call('web_fetch',{url:origin,browserResourceType:'Script'}),e=>e.code==='WEB_INVALID_ARGS');
 for(const type of [undefined,'__proto__','constructor','bogus','Document'])assert.equal(browserResponseLimit(type),2*MiB);
 assert.equal(browserResponseLimit('Script'),8*MiB);for(const type of ['Stylesheet','Font','XHR','Fetch'])assert.equal(browserResponseLimit(type),4*MiB);assert.equal(browserResponseLimit('Image'),32*MiB);
});

test('wire and decompressed browser bodies retain exact per-asset bounds',async t=>{
 const exact=Buffer.alloc(8*MiB,32),tooLarge=Buffer.alloc(8*MiB+1,32),compressed=zlib.gzipSync(tooLarge);
 const origin=await fixture(t,(req,res)=>{res.setHeader('content-type','application/javascript');if(req.url==='/compressed'){res.setHeader('content-encoding','gzip');res.end(compressed);}else if(req.url==='/declared'){res.writeHead(200,{'content-length':tooLarge.length});res.end();}else if(req.url==='/chunked'){res.writeHead(200);res.write(tooLarge.subarray(0,4*MiB));res.end(tooLarge.subarray(4*MiB));}else res.end(exact);}),s=service(t,origin);
 assert.equal((await s.request(origin,{browserResourceType:'Script'})).body.length,exact.length);
 for(const route of ['/declared','/chunked'])await assert.rejects(s.request(origin+route,{browserResourceType:'Script'}),e=>e.code==='WEB_TOO_LARGE'&&e.limitKind==='wire_response');
 await assert.rejects(s.request(origin+'/compressed',{browserResourceType:'Script'}),e=>e.code==='WEB_TOO_LARGE'&&e.limitKind==='decoded_response');
});

test('concurrent browser transfers charge a shared wire and decoded navigation budget',async()=>{
 const b=new BrowserResourceBudget();b.chargeWire(32*MiB);assert.throws(()=>b.chargeWire(1),e=>e.code==='WEB_TOO_LARGE'&&e.limitKind==='total_wire');
 b.chargeDecoded(32*MiB);assert.throws(()=>b.chargeDecoded(1),e=>e.code==='WEB_TOO_LARGE'&&e.limitKind==='total_decoded');
 const c=new BrowserResourceBudget(),releases=[];for(let i=0;i<4;i++)releases.push(await c.acquire());const abort=new AbortController();let admitted=false;
 const canceled=c.acquire(abort.signal);const next=c.acquire().then(release=>{admitted=true;return release;});assert.equal(c.snapshot().active,4);assert.equal(c.snapshot().queued,2);abort.abort();await assert.rejects(canceled,/abort/i);
 releases[0]();releases[0]();const releaseNext=await next;assert(admitted);assert.equal(c.snapshot().active,4);releaseNext();for(const release of releases)release();assert.equal(c.snapshot().active,0);c.close();b.close();
});

test('request count is bounded and navigation reset aborts stale work while reads preserve accounting',async()=>{
 const owner={},first=navigationBudget(owner,'document-A');first.chargeDecoded(10);assert.equal(navigationBudget(owner),first);assert.equal(navigationBudget(owner,'document-A'),first);
 const held=[];for(let i=0;i<4;i++)held.push(await first.acquire());const queued=first.acquire();const second=navigationBudget(owner,'document-B');await assert.rejects(queued,e=>e.code==='BROWSER_NAVIGATION_CHANGED');assert(first.signal.aborted);for(const release of held)release();assert.equal(second.snapshot().decodedBytes,0);
 for(let i=0;i<256;i++)(await second.acquire())();assert.throws(()=>second.acquire(),e=>e.code==='WEB_TOO_LARGE'&&e.limitKind==='resource_count');second.close();
 const detail=blockedResource(Object.assign(Error('COOKIE_SECRET'),{code:'WEB_TOO_LARGE',limitKind:'wire_response',limitBytes:2,observedBytes:3}),'https://name:password@example.com/script.js?token=PRIVATE#secret','Script');
 assert.deepEqual(detail,{code:'WEB_TOO_LARGE',message:'Browser network request was blocked.',resourceType:'script',sourceURL:'https://example.com/script.js',limitKind:'wire_response',limitBytes:2,observedBytes:3});
});

test('a real Chromium SPA loads a large vendor script and waits for delayed body content', {timeout:25000},async t=>{
 const script='/*'+'.'.repeat(3993527-200)+'*/;setTimeout(()=>{document.body.innerHTML=\'<h1>SPA_VENDOR_READY</h1><a href="/proof">proof</a>\';},350);';
 const origin=await fixture(t,(req,res)=>{if(req.url==='/vendor.js'){res.setHeader('content-type','application/javascript');res.end(script);}else{res.setHeader('content-type','text/html');res.end('<title>Hydration fixture</title><body><script src="/vendor.js"></script></body>');}}),s=service(t,origin);
 const result=await s.call('browser_open',{url:origin});assert.equal(result.contentReady,true);assert.equal(result.contentState,'ready');assert.match(result.text,/SPA_VENDOR_READY/);assert(result.controls.some(c=>c.text==='proof'));assert(!result.blockedRequest);assert(result.resourceBudget.decodedBytes>2*MiB);
 await assert.rejects(s.request(origin+'/vendor.js'),e=>e.code==='WEB_TOO_LARGE');
});

test('blocked SPA resources produce explicit empty/blocked content rather than a ready result', {timeout:25000},async t=>{
 const origin=await fixture(t,(req,res)=>{if(req.url.startsWith('/vendor.js')){res.writeHead(200,{'content-type':'application/javascript','content-length':8*MiB+1});res.end();}else{res.setHeader('content-type','text/html');res.end('<title>Blocked hydration fixture</title><body><script src="/vendor.js?token=DO_NOT_REPORT"></script></body>');}}),s=service(t,origin);
 const result=await s.call('browser_open',{url:origin});assert.equal(result.contentReady,false);assert.equal(result.contentState,'blocked');assert.equal(result.blockedRequest.code,'WEB_TOO_LARGE');assert.equal(result.blockedRequest.limitKind,'wire_response');assert(!JSON.stringify(result).includes('DO_NOT_REPORT'));assert.equal(result.text,'');
});
