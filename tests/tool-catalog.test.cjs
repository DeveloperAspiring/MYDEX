'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {inspectTools}=require('../src/tool-catalog.cjs');
const {LocalProxy}=require('../src/local-proxy.cjs');
test('catalog discovers native namespace and additional tools without reading user content',()=>{
  const result=inspectTools({tools:[{type:'function',name:'exec_command'},{type:'namespace',name:'agents',tools:[{type:'function',name:'spawn_agent'}]}],input:[{type:'message',content:'private user content'},{type:'additional_tools',tools:[{type:'function',name:'exec_command'},{type:'custom',name:'exec'}]}]});
  assert.deepEqual(result,{hosted:false,tools:[{name:'exec_command',type:'function'},{name:'agents.spawn_agent',type:'function'},{name:'exec',type:'custom'}]});
});
test('hosted tool hidden in additional-tools or namespace never reaches upstream',async t=>{
  const proxy=new LocalProxy({baseUrl:'http://127.0.0.1:1/v1',model:'local',timeoutMs:1000});
  await proxy.start();t.after(()=>proxy.stop());
  for(const request of [{input:[{type:'additional_tools',tools:[{type:'web_search'}]}]},{tools:[{type:'namespace',name:'nested',tools:[{type:'image_generation'}]}]}]){
    const response=await fetch(proxy.baseUrl+'/responses',{method:'POST',body:JSON.stringify({model:'local',...request})});
    assert.equal(response.status,400);assert.match(await response.text(),/Hosted tools/);
  }
  assert.equal(proxy.audit.length,0);
});
