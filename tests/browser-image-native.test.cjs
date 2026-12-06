'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),{EventEmitter}=require('node:events'),http=require('node:http'),path=require('node:path');
const {loadBrowserDocument,BrowserPage}=require('../src/browser-page.cjs');
const {BrowserPanel}=require('../src/browser-panel.cjs');
const {WebService}=require('../src/web-tools.cjs');
const {observeBrowserDocument}=require('../src/browser-observation.cjs');
const pause=ms=>new Promise(r=>setTimeout(r,ms));
test('native open returns at DOM ready while image-loading completion remains pending and later failure is handled',async()=>{
  const wc=new EventEmitter();let finish;wc.loadURL=()=>{setTimeout(()=>wc.emit('dom-ready'),10);return new Promise((_resolve,reject)=>{finish=reject;});};
  const value=await Promise.race([loadBrowserDocument(wc,'https://example.test/',1000),pause(200).then(()=>{throw Error('DOM ready did not release open');})]);assert.equal(value,undefined);assert.equal(wc.listenerCount('dom-ready'),0);finish(Error('late image load failure'));await pause(20);
});
test('native document wait aborts promptly and removes listeners without waiting for slow images',async()=>{
  const wc=new EventEmitter(),abort=new AbortController();wc.loadURL=()=>new Promise(()=>{});const waiting=loadBrowserDocument(wc,'https://example.test/',1000,abort.signal);abort.abort(Error('owned cancellation'));await assert.rejects(waiting,/owned cancellation/);assert.equal(wc.listenerCount('dom-ready'),0);
});
test('native document synchronous failure and bounded wait leave no readiness listener',async()=>{
  const wc=new EventEmitter();wc.loadURL=()=>{throw Error('owned failure');};await assert.rejects(loadBrowserDocument(wc,'https://example.test/',100),/owned failure/);assert.equal(wc.listenerCount('dom-ready'),0);
  wc.loadURL=()=>new Promise(()=>{});await assert.rejects(loadBrowserDocument(wc,'https://example.test/',15),e=>e.code==='BROWSER_PANEL_TIMEOUT');assert.equal(wc.listenerCount('dom-ready'),0);
});
test('browser stop cancels background image budget without deleting the current page',async()=>{
  const page=new BrowserPage({window:{},WebContentsView:null,session:null});let stopped=0,closed=0;const view={webContents:{stop(){stopped++;}}};page.view=view;page.policy={browserBudget:{close(){closed++;}}};page.emit=()=>({open:true});assert.deepEqual(await page.command('stop'),{open:true});assert.equal(stopped,1);assert.equal(closed,1);assert.equal(page.view,view);
  const panel=Object.create(BrowserPanel.prototype);panel.activeTabId='owned';panel.page=id=>{assert.equal(id,'owned');return page;};panel.emit=()=>({open:true});await panel.command('stop',{tabId:'owned'});assert.equal(stopped,2);assert.equal(closed,2);assert.equal(page.view,view);
});
test('real image observations distinguish decoded, pending, failed and empty images without query-token disclosure',{timeout:20000},async t=>{
  const bitmap=Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="2" height="2"><rect width="2" height="2" fill="red"/></svg>');let releaseSlow;
  const server=http.createServer((req,res)=>{if(req.url.startsWith('/ok')){res.setHeader('content-type','image/svg+xml');res.end(bitmap);}else if(req.url==='/bad'){res.statusCode=404;res.end();}else if(req.url==='/slow'){releaseSlow=()=>{if(res.writableEnded||res.destroyed)return;res.setHeader('content-type','image/svg+xml');res.end(bitmap);};}else{res.setHeader('content-type','text/html');res.end('<title>Owned images</title><body><p>Owned image observations</p><img src="/ok?token=PRIVATE_IMAGE_QUERY"><img src="/bad"><img src="/slow"><img></body>');}});await new Promise(r=>server.listen(0,'127.0.0.1',r));const origin='http://127.0.0.1:'+server.address().port;
  const service=new WebService({enabled:true,browserEnabled:true,runtimeModules:path.join(process.env.MYDEX_WEB_RUNTIME_DIR || path.resolve(__dirname,'../.build/inputs/web'),'node_modules'),allowLocalOrigins:[origin],timeoutMs:10000});
  // This case tests the serialized DOM observer, independently of transport;
  // transport/background cancellation is covered by the image performance suite.
  const {chromium}=service.dependency('playwright-core'),browser=await chromium.launch({executablePath:service.browserExecutable(),headless:true,args:['--disable-gpu']}),page=await browser.newPage();
  t.after(async()=>{releaseSlow?.();server.closeAllConnections();await browser.close();await service.close();await new Promise(r=>server.close(r));});await page.goto(origin,{waitUntil:'domcontentloaded'});await page.waitForFunction(()=>document.images[0].complete&&document.images[1].complete);
  const state=await page.locator('body').evaluate(observeBrowserDocument,{query:'',scope:'body',offset:0,limit:30,linksOnly:false,maxChars:18000});assert.deepEqual({total:state.images.total,loaded:state.images.loaded,failed:state.images.failed,pending:state.images.pending,empty:state.images.empty},{total:4,loaded:1,failed:1,pending:1,empty:1});assert(!JSON.stringify(state.images).includes('PRIVATE_IMAGE_QUERY'));assert(state.images.samples.length<=8);
  releaseSlow();await page.waitForFunction(()=>document.images[2].complete);const after=await page.locator('body').evaluate(observeBrowserDocument,{query:'',scope:'body',offset:0,limit:30,linksOnly:false,maxChars:18000});assert.equal(after.images.loaded,2);assert.equal(after.images.pending,0);
});
