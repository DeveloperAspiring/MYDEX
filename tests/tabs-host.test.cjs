'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm'),os=require('node:os');
const {eligibleExecution}=require('../src/approval-policy.cjs');
const {WebIntegration}=require('../src/web-integration.cjs');
test('tab controls use only the explicit isolated host IPC actions',async()=>{
 let api;const calls=[];
 vm.runInNewContext(fs.readFileSync(path.join(__dirname,'../src/preload.cjs'),'utf8'),{require(name){assert.equal(name,'electron');return {contextBridge:{exposeInMainWorld(name,value){assert.equal(name,'mydex');api=value;}},ipcRenderer:{async invoke(channel,request){calls.push({channel,request});return {ok:true,value:{activeTabId:'tab-owned'}};},on(){},removeListener(){}}};}});
 for(const action of ['tab-new','tab-select','tab-close'])await api.invoke('browser-panel:'+action,action==='tab-new'?{}:{tabId:'tab-owned'});
 assert.equal(calls.length,3);assert(calls.every(x=>x.channel==='mydex:invoke'));assert.equal(calls[1].request.params.tabId,'tab-owned');
 await assert.rejects(api.invoke('browser-panel:evaluate',{script:'arbitrary'}),/지원하지 않는 작업/);assert.equal(calls.length,3);
});
test('browser_tabs extends only the exact trusted builtin permission form',()=>{
 const request={method:'mcpServer/elicitation/request',params:{threadId:'owned',mode:'form',serverName:'mydex_web',message:'Allow the mydex_web MCP server to run tool "browser_tabs"?',requestedSchema:{type:'object',properties:{}}}};
 assert.equal(eligibleExecution(request,{trustedWeb:true}),true);assert.equal(eligibleExecution(request,{trustedWeb:false}),false);
 for(const patch of [{serverName:'other'},{mode:'url'},{message:request.params.message+'\n'},{requestedSchema:{type:'object',properties:{password:{type:'string'}}}},{message:'Allow the mydex_web MCP server to run tool "browser_arbitrary"?'}])assert.equal(eligibleExecution({...request,params:{...request.params,...patch}},{trustedWeb:true}),false);
});
test('standalone status keeps its existing catalog while the embedded host includes tab controls',t=>{
 const temporaryRoot=fs.realpathSync(os.tmpdir()),dir=fs.mkdtempSync(path.join(temporaryRoot,'mydex-tabs-host-'));t.after(()=>{const target=fs.realpathSync(dir);assert.equal(path.dirname(target),temporaryRoot);assert(path.basename(target).startsWith('mydex-tabs-host-'));assert.equal(target,dir);fs.rmSync(target,{recursive:true,force:true});});
 const basic={dataRoot:dir,enginePath:process.execPath};
 const standalone=new WebIntegration(basic),embedded=new WebIntegration({...basic,browserBridge:()=>({})});
 assert(!standalone.status(dir).tools.includes('browser_tabs'));assert(embedded.status(dir).tools.includes('browser_tabs'));
 assert.equal(standalone.status(dir).tools.length,9);assert.equal(embedded.status(dir).tools.length,18);
 for(const name of ['browser_screenshot','browser_snapshot','browser_click_at','browser_scroll','browser_hover','browser_drag','browser_press_key','browser_type_text']){assert(!standalone.status(dir).tools.includes(name));assert(embedded.status(dir).tools.includes(name));}
});
