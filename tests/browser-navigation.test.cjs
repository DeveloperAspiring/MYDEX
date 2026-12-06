'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),http=require('node:http'),path=require('node:path');
const {WebService}=require('../src/web-tools.cjs');
const {BrowserPage}=require('../src/browser-page.cjs');
const {EventEmitter}=require('node:events');
const {NativeNetworkObservation}=require('../src/browser-native-network.cjs');
const {BrowserPanelBridge,forwardBrowserCall}=require('../src/browser-panel-bridge.cjs');
const {publicBrowserError,browserPageHealth,assertBrowserDestination}=require('../src/browser-diagnostics.cjs');

test('known action diagnostics retain useful typed facts but no arbitrary code, message or extra data',()=>{
  const safe=publicBrowserError({code:'BROWSER_TARGET_AMBIGUOUS',message:'PRIVATE_MESSAGE',details:{matches:2,retryable:false,suggestedAction:'browser_read',password:'PRIVATE_DETAIL'}});
  assert.equal(safe.code,'BROWSER_TARGET_AMBIGUOUS');assert.deepEqual(safe.details,{matches:2,retryable:false,suggestedAction:'browser_read'});assert(!JSON.stringify(safe).includes('PRIVATE'));
  const unknown=publicBrowserError({code:'PRIVATE_CODE_SECRET',message:'PRIVATE_MESSAGE',details:{matches:1}});assert.equal(unknown.code,'BROWSER_BRIDGE');assert(!JSON.stringify(unknown).includes('PRIVATE'));assert.equal(unknown.details,undefined);
});
test('HTTP and exact short site error pages are flagged without treating ordinary error discussions as failed navigation',()=>{
  const input={sourceURL:'https://comic.naver.com/webtoon/view/815',title:'네이버웹툰',text:'다시 한번 확인해 주세요! 지금 입력하신 주소의 페이지는 사라졌거나 다른 페이지로 변경되었습니다.'};
  const known=browserPageHealth({...input,httpStatus:200});assert.equal(known.state,'site-error');assert.throws(()=>assertBrowserDestination({pageHealth:known}),e=>e.code==='BROWSER_PAGE_ERROR'&&e.details.retryable===false);
  for(const httpStatus of [400,404,500,599])assert.throws(()=>assertBrowserDestination({pageHealth:browserPageHealth({httpStatus})}),e=>e.code==='BROWSER_PAGE_HTTP_ERROR'&&e.details.httpStatus===httpStatus);
  for(const value of [{...input,title:'404 오류 해결 글'},{...input,sourceURL:'https://comic.naver.com.attacker.invalid/'},{...input,text:input.text+'A'.repeat(1600)}])assert.equal(browserPageHealth({...value,httpStatus:200}).isError,false);
  assert.equal(browserPageHealth({title:'Ordinary page'}).state,'unknown');assert.equal(browserPageHealth({httpStatus:200}).taskVerified,false);
});
test('safe details survive the actual loopback native bridge while unregistered provider codes are hidden',async t=>{
  const bridge=new BrowserPanelBridge({call:async(_name,args)=>{throw {code:args.case==='known'?'BROWSER_TARGET_NOT_FOUND':'SECRET_UPPERCASE',message:'SECRET_RAW_PROVIDER',details:{matches:0,waitedMs:2000,retryable:true,suggestedAction:'browser_read',secret:'SECRET_DETAIL'}};}});await bridge.start();t.after(()=>bridge.close());
  await assert.rejects(forwardBrowserCall(bridge.descriptor(),'browser_click',{case:'known'}),e=>e.code==='BROWSER_TARGET_NOT_FOUND'&&e.details.matches===0&&e.details.waitedMs===2000&&!JSON.stringify(e).includes('SECRET')&&!e.message.includes('SECRET'));
  await assert.rejects(forwardBrowserCall(bridge.descriptor(),'browser_click',{case:'unknown'}),e=>e.code==='BROWSER_BRIDGE'&&!e.message.includes('SECRET')&&e.details===undefined);
});

async function nativeFixture(t){
  const server=http.createServer((req,res)=>{res.setHeader('content-type','text/html; charset=utf-8');if(req.url==='/missing'){res.statusCode=404;res.end('<title>Not found</title><p>Missing destination</p>');return;}if(req.url==='/episode/30'){res.end('<title>Episode 030</title><h1>Verified episode 030</h1>');return;}
    const header=Array.from({length:100},(_,i)=>`<a href="/header/${i}">Header ${i}</a>`).join('');res.end('<title>Long list</title><header>'+header+'</header><main id="episodes"><a id="episode30" href="/episode/30">나이트런 030화</a><button id="once" onclick="window.clicks=(window.clicks||0)+1">Once</button><button disabled id="disabled">Disabled</button><a class="duplicate" href="#a">A</a><a class="duplicate" href="#b">B</a></main><script>setTimeout(()=>{const b=document.createElement("button");b.id="late";b.textContent="Late";b.onclick=()=>window.clicks=(window.clicks||0)+1;document.body.append(b)},250)</script>');});
  await new Promise(r=>server.listen(0,'127.0.0.1',r));const origin='http://127.0.0.1:'+server.address().port;
  const service=new WebService({enabled:true,browserEnabled:true,runtimeModules:path.join(process.env.MYDEX_WEB_RUNTIME_DIR || path.resolve(__dirname,'../.build/inputs/web'),'node_modules'),allowLocalOrigins:[origin],timeoutMs:10000,workspace:__dirname});
  t.after(async()=>{await service.close();server.closeAllConnections();await new Promise(r=>server.close(r));});await service.call('browser_open',{url:origin+'/'});
  const page=new BrowserPage({window:{},WebContentsView:null,session:null});page.policy=service;page.key='owned-fixture';page.networkObservation=new NativeNetworkObservation();
  const wc=Object.assign(new EventEmitter(),{getURL:()=>service.page.url(),isDestroyed:()=>false,stop(){},loadURL:async url=>{const response=await service.page.goto(url,{waitUntil:'domcontentloaded'});if(response)page.networkObservation.documentCommitted(response.url(),response.status(),service);wc.emit('dom-ready');}});page.view={webContents:wc};page.evaluate=source=>service.page.evaluate(source);page.ensurePage=async()=>{};page.captureOrigin=async()=>{};page.applyLayout=()=>{};page.emit=()=>({});page.save=async()=>{};
  return {origin,service,page};
}
test('native DOM adapter reads a body link after100 header links and clicks the observed unique selector', {timeout:20000},async t=>{
  const f=await nativeFixture(t);const initial=await f.page.tool('browser_read',{});assert.equal(initial.controls.length,30);assert.equal(initial.controlsTruncated,true);assert.equal(initial.truncated,true);
  const found=await f.page.tool('browser_read',{query:'030화',scope:'#episodes',linksOnly:true});assert.equal(found.controls.length,1);assert.equal(found.controls[0].href,f.origin+'/episode/30');assert.equal(found.controlsPage.total,1);
  const clicked=await f.page.tool('browser_click',{selector:found.controls[0].selector});assert.equal(clicked.title,'Episode 030');assert.equal(clicked.sourceURL,f.origin+'/episode/30');assert.equal(clicked.pageHealth.isError,false);
});
test('native click waits for a target and executes once; ambiguous, disabled and absent targets remain distinct', {timeout:20000},async t=>{
  const f=await nativeFixture(t);await f.page.tool('browser_click',{selector:'#late'});assert.equal(await f.service.page.evaluate(()=>window.clicks),1);
  await assert.rejects(f.page.tool('browser_click',{selector:'.duplicate'}),e=>e.code==='BROWSER_TARGET_AMBIGUOUS'&&e.details.matches===2);
  await assert.rejects(f.page.tool('browser_click',{selector:'#disabled'}),e=>e.code==='BROWSER_TARGET_DISABLED');
  await assert.rejects(f.page.tool('browser_click',{selector:'#does-not-exist'}),e=>e.code==='BROWSER_TARGET_NOT_FOUND'&&e.details.matches===0);
  assert.equal(await f.service.page.evaluate(()=>window.clicks),1);
});
test('native navigation reports an HTTP error while read can still inspect the error page', {timeout:20000},async t=>{
  const f=await nativeFixture(t);await assert.rejects(f.page.tool('browser_open',{url:f.origin+'/missing'}),e=>e.code==='BROWSER_PAGE_HTTP_ERROR'&&e.details.httpStatus===404);
  const state=await f.page.tool('browser_read',{});assert.equal(state.pageHealth.state,'http-error');assert.equal(state.pageHealth.taskVerified,false);assert.match(state.text,/Missing destination/);
});
test('native click does not repeat an action whose execution result becomes uncertain', {timeout:20000},async t=>{
  const f=await nativeFixture(t),evaluate=f.page.evaluate;f.page.evaluate=async source=>{const result=await evaluate(source);if(source.includes('e.click();return {clicked:true}'))throw Error('SECRET_CONTEXT_LOST');return result;};
  await assert.rejects(f.page.tool('browser_click',{selector:'#once'}),e=>e.code==='BROWSER_ACTION_UNCERTAIN'&&e.details.retryable===false&&!e.message.includes('SECRET'));
  assert.equal(await f.service.page.evaluate(()=>window.clicks),1);
});
test('native final click check rejects opacity and inert changes after readiness without executing the action', {timeout:20000},async t=>{
  const f=await nativeFixture(t),evaluate=f.page.evaluate;let mode='opacity';
  f.page.evaluate=async source=>{if(source.includes('e.click();return {clicked:true}'))await evaluate(mode==='opacity'?"document.querySelector('#once').style.opacity='0'":"document.querySelector('#once').inert=true");return evaluate(source);};
  await assert.rejects(f.page.tool('browser_click',{selector:'#once'}),e=>e.code==='BROWSER_TARGET_NOT_VISIBLE');
  await evaluate("document.querySelector('#once').style.opacity='1'");mode='inert';
  await assert.rejects(f.page.tool('browser_click',{selector:'#once'}),e=>e.code==='BROWSER_TARGET_DISABLED');
  assert.equal(await f.service.page.evaluate(()=>window.clicks||0),0);
});
