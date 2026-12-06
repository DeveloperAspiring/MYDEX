'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {WebService}=require('../src/web-tools.cjs');
const {BrowserPanelBridge}=require('../src/browser-panel-bridge.cjs');
const {BrowserPanel}=require('../src/browser-panel.cjs');
test('MCP helper forwards fixed browser actions to the same native panel without launching Playwright',async t=>{
 const calls=[],bridge=new BrowserPanelBridge({call:async(name,args)=>{calls.push({name,args});return {sourceURL:'https://example.com/',title:'Same native page',text:'proof',controls:[]};}});await bridge.start();t.after(()=>bridge.close());
 const service=new WebService({enabled:true,browserEnabled:true,nativeBrowserBridge:bridge.descriptor()});t.after(()=>service.close());service.ensureBrowser=()=>{throw Error('An independent browser must not launch.');};
 const result=await service.call('browser_open',{url:'https://example.com/'});assert.equal(result.title,'Same native page');assert.deepEqual(calls,[{name:'browser_open',args:{url:'https://example.com/'}}]);assert.equal(service.browser,null);
 await assert.rejects(()=>service.call('browser_open',{url:'https://example.com/',evaluate:'bad'}),/unexpected arguments/);assert.equal(calls.length,1);
});
test('panel configuration is stable for one project and renews revoked native browser state',async t=>{
 const panel=new BrowserPanel({window:{},WebContentsView:null,session:null});await panel.start();t.after(()=>panel.destroy());
 const config={enabled:true,browserEnabled:true,workspace:process.cwd(),protectedUploadRoots:[]};
 const first=panel.configure(config);await panel.tail;const policy=panel.policy;assert.deepEqual(panel.configure(config),first);assert.equal(panel.policy,policy);
 policy.lifecycle.abort();const renewed=panel.configure(config);await panel.tail;assert.notDeepEqual(renewed,first);assert(!panel.policy.lifecycle.signal.aborted);assert.notEqual(panel.policy,policy);
});
test('native CDP failures expose only the fixed method identity, never provider text or parameters',async()=>{
 const panel=new BrowserPanel({window:{},WebContentsView:null,session:null});
 const contents={debugger:{sendCommand:async()=>{throw Error('PRIVATE_REQUEST_SECRET');}}};
 await assert.rejects(()=>panel.cdp(contents,'Fetch.enable',{secret:'PRIVATE_PARAMETER'}),error=>error.code==='BROWSER_CDP_FETCH_ENABLE'&&!error.message.includes('PRIVATE'));
});
