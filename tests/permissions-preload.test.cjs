'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
function bridge(handler){let api;vm.runInNewContext(fs.readFileSync(path.join(__dirname,'../src/preload.cjs'),'utf8'),{require(name){assert.equal(name,'electron');return {contextBridge:{exposeInMainWorld(name,value){assert.equal(name,'mydex');api=value;}},ipcRenderer:{invoke:handler,on(){},removeListener(){}}};}});return api;}
test('approval policy controls reach the isolated application IPC without opening other methods',async()=>{
 const calls=[],api=bridge(async(channel,request)=>{calls.push({channel,request});return {ok:true,value:{defaultMode:'ask'}};});
 assert.equal((await api.invoke('permissions:get',{threadId:'chat-a'})).defaultMode,'ask');
 await api.invoke('permissions:set',{threadId:'chat-a',chatMode:'allow'});
 assert.equal(calls.length,2);assert(calls.every(c=>c.channel==='mydex:invoke'));
 assert.equal(calls[1].request.method,'permissions:set');assert.equal(calls[1].request.params.chatMode,'allow');
 await assert.rejects(api.invoke('permissions:raw-write',{file:'arbitrary'}),/지원하지 않는 작업/);assert.equal(calls.length,2);
});
test('policy IPC failures stay visible to the renderer rather than reporting a saved grant',async()=>{
 const api=bridge(async()=>({ok:false,error:'Policy store write failed'}));
 await assert.rejects(api.invoke('permissions:set',{defaultMode:'allow'}),/Policy store write failed/);
});
