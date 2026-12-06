'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
test('isolated preload allows read-only chat status and denies invented status mutations',async()=>{
 let api;const calls=[];
 const electron={contextBridge:{exposeInMainWorld(name,value){assert.equal(name,'mydex');api=value;}},ipcRenderer:{invoke:async(channel,value)=>{calls.push({channel,value});return {ok:true,value:{active:false}};},on(){},removeListener(){}}};
 vm.runInNewContext(fs.readFileSync(path.join(__dirname,'../src/preload.cjs'),'utf8'),{require(name){assert.equal(name,'electron');return electron;}});
 const args={threadId:'owned-thread',turnId:'owned-turn'};await api.invoke('chat:status',args);
 assert.equal(calls.length,1);assert.equal(calls[0].channel,'mydex:invoke');assert.equal(calls[0].value.method,'chat:status');assert.equal(calls[0].value.params,args);
 await assert.rejects(()=>api.invoke('chat:status-reset',{}));assert.equal(calls.length,1);
});
