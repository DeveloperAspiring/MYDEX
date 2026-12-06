'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),http=require('node:http'),path=require('node:path'),zlib=require('node:zlib');
const {WebService,BrowserResourceBudget,browserResponseLimit,navigationBudget}=require('../src/web-tools.cjs');
const MiB=1024*1024,runtimeModules=path.join(process.env.MYDEX_WEB_RUNTIME_DIR || path.resolve(__dirname,'../.build/inputs/web'),'node_modules');
const wait=ms=>new Promise(r=>setTimeout(r,ms));
async function until(fn,timeout=20000){const end=Date.now()+timeout;do{if(await fn())return;await wait(40);}while(Date.now()<end);assert.fail('Synthetic browser condition did not complete within '+timeout+' ms');}
function crc32(b){let c=0xffffffff;for(const n of b){c^=n;for(let i=0;i<8;i++)c=c&1?(c>>>1)^0xedb88320:c>>>1;}return (c^0xffffffff)>>>0;}
function chunk(name,data){const label=Buffer.from(name),size=Buffer.alloc(4),crc=Buffer.alloc(4);size.writeUInt32BE(data.length);crc.writeUInt32BE(crc32(Buffer.concat([label,data])));return Buffer.concat([size,label,data,crc]);}
function png(size=48*1024){const header=Buffer.alloc(13);header.writeUInt32BE(1,0);header.writeUInt32BE(1,4);header[8]=8;header[9]=6;const parts=[Buffer.from([137,80,78,71,13,10,26,10]),chunk('IHDR',header),chunk('IDAT',zlib.deflateSync(Buffer.from([0,255,0,0,255]))),chunk('IEND',Buffer.alloc(0))];parts.splice(2,0,chunk('npAD',Buffer.alloc(size-parts.reduce((n,p)=>n+p.length,0)-12)));return Buffer.concat(parts);}
async function fixture(t,handler){const server=http.createServer(handler);await new Promise(r=>server.listen(0,'127.0.0.1',r));t.after(async()=>{server.closeAllConnections();await new Promise(r=>server.close(r));});return 'http://127.0.0.1:'+server.address().port;}
function service(t,origin,extra={}){const s=new WebService({enabled:true,browserEnabled:true,runtimeModules,allowLocalOrigins:[origin],timeoutMs:12000,...extra});t.after(()=>s.close());return s;}
function document(images,script=''){return '<!doctype html><title>Image pool fixture</title><link rel="icon" href="data:,"><body><h1>IMAGE_DOCUMENT_READY</h1>'+images+'<script>'+script+'</script></body>';}

test('image pool has independent 16 slots and statistical totals without cumulative quotas',async()=>{
 const b=new BrowserResourceBudget(),held=[];for(let i=0;i<16;i++)held.push(await b.acquire(undefined,'Image'));
 const ordinary=[];for(let i=0;i<4;i++)ordinary.push(await b.acquire());
 const cancel=new AbortController();const queued=b.acquire(cancel.signal,'image');const rejected=assert.rejects(queued,/abort/i);assert.equal(b.snapshot().images.queued,1);assert.equal(b.snapshot().images.active,16);assert.equal(b.snapshot().active,4);cancel.abort();await rejected;
 for(const release of held){release();release();}for(const release of ordinary)release();
 for(let i=0;i<1000;i++){(await b.acquire(undefined,'image'))();b.chargeWire(48*1024,'image');b.chargeDecoded(48*1024,'image');}
 const result=b.snapshot();assert.equal(result.images.resources,1017);assert.equal(result.images.wireBytes,1000*48*1024);assert.equal(result.images.decodedBytes,1000*48*1024);assert.equal(result.wireBytes,0);assert.equal(result.decodedBytes,0);assert.equal(result.images.countLimit,null);assert.equal(result.images.totalBytesLimit,null);assert.equal(result.images.perResponseLimitBytes,32*MiB);assert.equal(result.images.concurrency,16);assert.equal(result.images.active,0);
 assert.equal(browserResponseLimit({toString:()=> 'image'}),2*MiB);for(let i=4;i<256;i++)(await b.acquire())();assert.throws(()=>b.acquire(),e=>e.limitKind==='resource_count');b.close();
});

test('navigation/close cancel both queues, composite and absent signals remain safe and isolated',async()=>{
 const owner={},old=navigationBudget(owner,'old'),other=new BrowserResourceBudget(),releases=[];
 for(let i=0;i<16;i++)releases.push(await old.acquire(undefined,'image'));for(let i=0;i<4;i++)releases.push(await old.acquire());
 const q1=assert.rejects(old.acquire(undefined,'image'),e=>e.code==='BROWSER_NAVIGATION_CHANGED'),q2=assert.rejects(old.acquire(),e=>e.code==='BROWSER_NAVIGATION_CHANGED');
 const next=navigationBudget(owner,'new');await Promise.all([q1,q2]);assert.equal(old.snapshot().images.queued,0);assert.equal(old.snapshot().queued,0);for(const release of releases)release();assert.equal(old.snapshot().images.active,0);assert.equal(old.snapshot().active,0);assert(!next.signal.aborted);assert(!other.signal.aborted);
 const a=new AbortController(),b=new AbortController(),combined=AbortSignal.any([a.signal,b.signal]);b.abort();assert.throws(()=>next.acquire(combined,'image'),/abort/i);assert.equal(next.snapshot().images.resources,0);(await next.acquire(undefined,'image'))();(await other.acquire(undefined,'image'))();next.close();other.close();
});

test('individual images retain finite wire/HTTP decoded bounds and web_fetch cannot adopt image limits',{timeout:20000},async t=>{
 const large=Buffer.alloc(33*MiB,32),compressed=zlib.gzipSync(large),origin=await fixture(t,(req,res)=>{res.setHeader('content-type','image/png');if(req.url==='/decoded'){res.setHeader('content-encoding','gzip');res.end(compressed);}else if(req.url==='/wire'){res.writeHead(200,{'content-length':large.length});res.end();}else res.end(large.subarray(0,3*MiB));}),s=service(t,origin),budget=new BrowserResourceBudget();t.after(()=>budget.close());
 await assert.rejects(s.request(origin+'/wire',{browserResourceType:'Image',resourceBudget:budget}),e=>e.limitKind==='wire_response'&&e.limitBytes===32*MiB);
 await assert.rejects(s.request(origin+'/decoded',{browserResourceType:'Image',resourceBudget:budget}),e=>e.limitKind==='decoded_response'&&e.limitBytes===32*MiB);
 await assert.rejects(s.request(origin),e=>e.limitBytes===2*MiB);
 await assert.rejects(s.call('web_fetch',{url:origin,browserResourceType:'image'}),e=>e.code==='WEB_INVALID_ARGS');
 assert.equal(budget.snapshot().wireBytes,0);assert(budget.snapshot().images.wireBytes>0);
});

test('1000 real PNG images exceed 32 MiB total and continue loading after responsive document return',{timeout:80000},async t=>{
 const bytes=png(),stats={active:0,peak:0,requests:0,finished:0};
 const origin=await fixture(t,(req,res)=>{if(req.url.startsWith('/image/')){stats.requests++;stats.active++;stats.peak=Math.max(stats.peak,stats.active);let done=false;const finish=()=>{if(done)return;done=true;stats.active--;stats.finished++;};res.once('finish',finish);res.once('close',finish);setTimeout(()=>{if(!res.destroyed){res.setHeader('content-type','image/png');res.end(bytes);}},15);}else{res.setHeader('content-type','text/html');res.end(document(Array.from({length:1000},(_,i)=>'<img src="/image/'+i+'">').join('')));}}),s=service(t,origin);
 const started=Date.now(),result=await s.call('browser_open',{url:origin}),returnMs=Date.now()-started;assert.match(result.text,/IMAGE_DOCUMENT_READY/);assert.equal(result.images.total,1000);assert(stats.finished<1000,'Document tool must return before all image prefetch completes');assert(result.images.pending>0);
 await until(async()=>await s.page.evaluate(()=>Array.from(document.images).filter(i=>i.complete&&i.naturalWidth>0).length)===1000,60000);
 const state=await s.call('browser_read');assert.equal(state.images.loaded,1000);assert.equal(state.images.failed,0);assert.equal(state.resourceBudget.images.resources,1000);assert.equal(state.resourceBudget.images.wireBytes,bytes.length*1000);assert.equal(state.resourceBudget.images.decodedBytes,bytes.length*1000);assert(state.resourceBudget.images.wireBytes>32*MiB);assert(state.resourceBudget.resources<256);assert.equal(state.resourceBudget.images.active,0);assert.equal(state.resourceBudget.images.queued,0);assert(stats.peak<=16);assert(stats.peak>1);assert(!state.blockedRequest);
 t.diagnostic(JSON.stringify({returnMs,completeMs:Date.now()-started,pendingAtReturn:result.images.pending,loaded:state.images.loaded,failed:state.images.failed,serverPeak:stats.peak,resources:state.resourceBudget.resources,images:state.resourceBudget.images}));
});

test('image prefetch outlives completed operation timeout',{timeout:18000},async t=>{
 const bytes=png(1024),origin=await fixture(t,(req,res)=>{if(req.url==='/slow'){setTimeout(()=>{if(!res.destroyed){res.setHeader('content-type','image/png');res.end(bytes);}},6500);}else{res.setHeader('content-type','text/html');res.end(document('<img src="/slow">'));}}),s=service(t,origin,{timeoutMs:5000}),started=Date.now();
 const result=await s.call('browser_open',{url:origin});assert.equal(result.images.pending,1);assert(Date.now()-started<5000);
 await until(async()=>await s.page.evaluate(()=>document.images[0].complete&&document.images[0].naturalWidth>0),11000);assert(Date.now()-started>5000);assert(s.browser.isConnected());const read=await s.call('browser_read');assert.equal(read.images.loaded,1);assert(!read.blockedRequest);
});

test('a new read user signal cannot mask original navigation cancellation for late images',{timeout:15000},async t=>{
 const held=new Set(),origin=await fixture(t,(req,res)=>{if(req.url==='/late-held.png'){held.add(res);res.once('close',()=>held.delete(res));}else{res.setHeader('content-type','text/html');res.end(document(''));}}),s=service(t,origin),navigation=new AbortController(),reading=new AbortController();
 await s.call('browser_open',{url:origin},{signal:navigation.signal});
 await s.page.evaluate(()=>setTimeout(()=>{const image=new Image();image.src='/late-held.png';document.body.append(image);},100));
 const read=s.call('browser_read',{}, {signal:reading.signal});
 await until(()=>held.size===1,3000);assert.equal(s.browserUserSignal,reading.signal,'Late image must occur during the second tool operation');
 navigation.abort();await until(()=>held.size===0&&s.browserBudget.snapshot().images.active===0,3000);
 await read;assert.equal(reading.signal.aborted,false);assert(s.browser.isConnected());assert.equal(s.browserBudget.snapshot().images.queued,0);
});

test('post-return user cancel, new navigation, late images and close drain image work',{timeout:40000},async t=>{
 const bytes=png(1024),held=new Set();let lateRequests=0;
 const origin=await fixture(t,(req,res)=>{if(req.url.startsWith('/hold/')){held.add(res);res.once('close',()=>held.delete(res));}else if(req.url==='/late.png'){lateRequests++;res.setHeader('content-type','image/png');res.end(bytes);}else if(req.url==='/ok.png'){res.setHeader('content-type','image/png');res.end(bytes);}else{res.setHeader('content-type','text/html');res.end(req.url==='/late'?document('','setTimeout(()=>{const i=new Image();i.src="/late.png";document.body.append(i);},1000)'):req.url==='/new'?document('<img src="/ok.png">'):document(Array.from({length:40},(_,i)=>'<img src="/hold/'+i+'">').join('')));}}),s=service(t,origin);
 const abort=new AbortController();await s.call('browser_open',{url:origin},{signal:abort.signal});const canceled=s.browserBudget;await until(()=>canceled.snapshot().images.queued>0);abort.abort();await until(()=>canceled.snapshot().images.active===0&&canceled.snapshot().images.queued===0&&held.size===0);
 await s.call('browser_open',{url:origin});const old=s.browserBudget;await until(()=>old.snapshot().images.active>0);const fresh=await s.call('browser_open',{url:origin+'/new'});await until(()=>old.snapshot().images.active===0&&old.snapshot().images.queued===0);assert(old.signal.aborted);assert.notEqual(s.browserBudget,old);await until(async()=>await s.page.evaluate(()=>document.images[0].naturalWidth>0));assert.equal((await s.call('browser_read')).images.loaded,1);assert.equal(fresh.resourceBudget.images.resources,1);
 const late=new AbortController();await s.call('browser_open',{url:origin+'/late'},{signal:late.signal});late.abort();await until(async()=>await s.page.evaluate(()=>document.images.length===1&&document.images[0].complete));assert.equal(lateRequests,0,'Late-created image must retain navigation user cancellation');
 await s.call('browser_open',{url:origin});const closing=s.browserBudget;await until(()=>closing.snapshot().images.active>0);await s.call('browser_close');await until(()=>closing.snapshot().images.active===0&&closing.snapshot().images.queued===0&&held.size===0);assert(closing.signal.aborted);
});
