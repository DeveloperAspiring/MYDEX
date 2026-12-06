'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const http=require('node:http');
const {Engine}=require('../src/engine.cjs');
const {writeEngineConfig}=require('../src/settings.cjs');
const executablePath=process.env.MYDEX_ENGINE_EXE;
function flatten(body){const out=[];function visit(list,ns){for(const tool of list??[])if(tool.type==='namespace')visit(tool.tools,tool.name);else out.push({...tool,...ns?{namespace:ns}:{}});}visit(body.tools);return out;}
function stream(res,item){res.writeHead(200,{'content-type':'text/event-stream'});const ev=(type,data)=>res.write('event: '+type+'\ndata: '+JSON.stringify({type,...data})+'\n\n');ev('response.created',{response:{id:'resp_native_tools',status:'in_progress',output:[]}});ev('response.output_item.added',{output_index:0,item});ev('response.output_item.done',{output_index:0,item});ev('response.completed',{response:{id:'resp_native_tools',status:'completed',output:[item],usage:{input_tokens:1,output_tokens:1,total_tokens:2}}});res.end();}
async function turn(engine,threadId,text){let on,timer;const done=new Promise((resolve,reject)=>{on=e=>{if(e.method==='turn/completed'&&e.params.threadId===threadId)resolve(e.params.turn);};engine.on('notification',on);timer=setTimeout(()=>reject(Error('native tool turn timed out')),20000);});try{await engine.sendTurn({threadId,text});return await done;}finally{clearTimeout(timer);engine.off('notification',on);}}

test('product flags enable actual request_user_input responses and code-mode orchestration', {skip:!executablePath,timeout:45000},async t=>{
  const runs=path.resolve(__dirname,'../.build/test-runs/agents/engine-impl/native-tools-runs');fs.mkdirSync(runs,{recursive:true});const run=fs.mkdtempSync(path.join(runs,'native-')),cwd=path.join(run,'workspace'),home=path.join(run,'home');fs.mkdirSync(cwd);
  const sockets=new Set();let mode='input',issued=false,inputOutput=false,codeOutput=false,questionRequests=0;const models=[];
  const server=http.createServer((req,res)=>{const chunks=[];req.on('data',c=>chunks.push(c));req.on('end',()=>{try{const body=JSON.parse(Buffer.concat(chunks));models.push(body.model);const outputs=(body.input??[]).filter(item=>['function_call_output','custom_tool_call_output'].includes(item.type));
    inputOutput ||= outputs.some(item=>item.type==='function_call_output'&&JSON.stringify(item.output).includes('Blue'));
    codeOutput ||= outputs.some(item=>item.type==='custom_tool_call_output'&&JSON.stringify(item.output).includes('MYDEX_CODE_MODE_OK'));
    if(!issued){issued=true;const tool=flatten(body).find(tool=>tool.name===(mode==='input'?'request_user_input':'exec'));if(!tool)throw Error('Expected native tool missing: '+mode);
      const item=mode==='input'?{id:'fc_input',type:'function_call',call_id:'call_input',name:tool.name,arguments:JSON.stringify({questions:[{id:'color',header:'Color',question:'Choose a test color',options:[{label:'Blue',description:'Blue'},{label:'Red',description:'Red'}]}]})}:{id:'ct_code',type:'custom_tool_call',call_id:'call_code',name:tool.name,input:"text('MYDEX_'+['CODE','MODE','OK'].join('_')); text(ALL_TOOLS.some(tool=>tool.name==='exec_command'));"};if(tool.namespace)item.namespace=tool.namespace;stream(res,item);
    }else stream(res,{id:'msg_tools_done',type:'message',role:'assistant',status:'completed',content:[{type:'output_text',text:'Native tools done',annotations:[]}]});
  }catch(error){res.destroy(error);}});});server.on('connection',s=>{sockets.add(s);s.on('close',()=>sockets.delete(s));});await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const baseUrl=`http://127.0.0.1:${server.address().port}/v1`,model='mydex-coder:20b';writeEngineConfig(home,{model,timeoutMs:15000},baseUrl);const engine=new Engine({executablePath,home,cwd,baseUrl,model,timeoutMs:20000});
  engine.on('serverRequest',r=>{if(r.method==='item/tool/requestUserInput'){questionRequests++;engine.respondInput({requestId:r.id,answers:{color:{answers:['Blue']}}});}else engine.respondApproval({requestId:r.id,decision:'decline'});});
  t.after(async()=>{await engine.stop();for(const socket of sockets)socket.destroy();await new Promise(resolve=>server.close(resolve));fs.rmSync(run,{recursive:true,force:true});});
  await engine.start();const {thread}=await engine.startThread();assert.equal((await turn(engine,thread.id,'Run the controlled question fixture.')).status,'completed');assert.equal(questionRequests,1);assert.equal(inputOutput,true);
  mode='code';issued=false;assert.equal((await turn(engine,thread.id,'Run the controlled code-mode fixture.')).status,'completed');assert.equal(codeOutput,true);assert.ok(models.every(value=>value===model));
  t.diagnostic(JSON.stringify({requestUserInput:true,validatedInputResponse:true,codeModeExecuted:true,localModel:model,requests:models.length}));
});
