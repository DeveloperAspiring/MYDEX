'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const http=require('node:http');
const {Engine}=require('../src/engine.cjs');
const {writeEngineConfig}=require('../src/settings.cjs');
const {LocalProxy}=require('../src/local-proxy.cjs');
const executablePath=process.env.MYDEX_ENGINE_EXE;
async function wait(check,ms=15000){const end=Date.now()+ms;while(!check()){if(Date.now()>end)throw Error('Native parent/child state did not arrive.');await new Promise(r=>setTimeout(r,10));}}
function flatten(body){const tools=[];function visit(list,ns){for(const t of list??[])if(t?.type==='namespace')visit(t.tools,t.name);else tools.push({...t,...ns?{namespace:ns}:{}});}visit(body.tools);for(const item of body.input??[])if(item.type==='additional_tools')visit(item.tools);return tools;}

test('native child inherits the actual local model/provider and interruptAll stops parent and child', {skip:!executablePath,timeout:45000},async t=>{
  const root=path.resolve(__dirname,'../.build/test-runs/agents/engine-impl/agents-runs');fs.mkdirSync(root,{recursive:true});const run=fs.mkdtempSync(path.join(root,'native-')),cwd=path.join(run,'workspace'),home=path.join(run,'home');fs.mkdirSync(cwd);
  const sockets=new Set(),held=new Set(),requests=[],completed=[],events=[],diagnostics=[],serverRequests=[];let issued=false,toolSeen;
  const server=http.createServer((req,res)=>{const chunks=[];req.on('data',chunk=>chunks.push(chunk));req.on('end',()=>{
    try{
      const body=JSON.parse(Buffer.concat(chunks));requests.push({model:body.model,path:req.url});
      res.writeHead(200,{'content-type':'text/event-stream'});const ev=(type,data)=>res.write('event: '+type+'\ndata: '+JSON.stringify({type,...data})+'\n\n');
      ev('response.created',{response:{id:'resp_agent_'+requests.length,status:'in_progress',output:[]}});
      if(!issued){
        issued=true;toolSeen=flatten(body).find(tool=>tool.name==='multi_agent_v1__spawn_agent');if(!toolSeen)throw Error('The standard-function wire name for spawn_agent was not advertised.');
        const item={id:'fc_spawn',type:'function_call',call_id:'call_spawn',name:toolSeen.name,arguments:JSON.stringify({message:'MYDEX_LIVE_CHILD_FIXTURE: wait for interruption.'}),...(toolSeen.namespace?{namespace:toolSeen.namespace}:{})};
        ev('response.output_item.added',{output_index:0,item});ev('response.output_item.done',{output_index:0,item});ev('response.completed',{response:{id:'resp_agent_1',status:'completed',output:[item],usage:{input_tokens:1,output_tokens:1,total_tokens:2}}});res.end();
      }else{held.add(res);res.on('close',()=>held.delete(res));}
    }catch(error){res.destroy(error);}
  });});server.on('connection',s=>{sockets.add(s);s.on('close',()=>sockets.delete(s));});await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const model='mydex-coder:20b',settings={baseUrl:`http://127.0.0.1:${server.address().port}/v1`,model,timeoutMs:20000};const proxy=new LocalProxy(settings),baseUrl=await proxy.start();writeEngineConfig(home,settings,baseUrl);
  const engine=new Engine({executablePath,home,cwd,baseUrl,model,timeoutMs:20000});engine.on('diagnostic',e=>diagnostics.push(e));engine.on('notification',e=>{events.push({method:e.method,threadId:e.params.threadId,turnId:e.params.turn?.id,status:e.params.turn?.status});if(e.method==='turn/completed')completed.push({threadId:e.params.threadId,turn:e.params.turn});});engine.on('serverRequest',r=>{serverRequests.push({method:r.method});engine.respondApproval({requestId:r.id,decision:'decline'});});
  t.after(async()=>{await engine.stop();await proxy.stop();for(const res of held)res.destroy();for(const s of sockets)s.destroy();await new Promise(resolve=>server.close(resolve));fs.rmSync(run,{recursive:true,force:true});});
  await engine.start();const {thread}=await engine.startThread();const started=await engine.sendTurn({threadId:thread.id,text:'MYDEX_PARENT_FIXTURE: start the controlled child.'});
  try{await wait(()=>engine.liveTurns.size>=2&&held.size>=2);}catch(error){throw Error(error.message+' '+JSON.stringify({live:[...engine.liveTurns.values()],held:held.size,requests,events:events.filter(e=>['turn/started','turn/completed'].includes(e.method)),diagnostics,serverRequests,toolSeen}));}
  const live=[...engine.liveTurns.values()];assert.ok(live.some(turn=>turn.threadId===thread.id));assert.ok(live.some(turn=>turn.threadId!==thread.id));
  assert.ok(requests.length>=3);assert.ok(requests.every(request=>request.model===model));assert.ok(proxy.audit.every(row=>row.destination===new URL(settings.baseUrl).origin));
  const interrupted=await engine.interruptAll({threadId:thread.id,turnId:started.turn.id});
  assert.equal(interrupted.interrupted.length+interrupted.failed.length,2);await wait(()=>engine.liveTurns.size===0&&held.size===0);
  assert.ok(completed.some(e=>e.threadId===thread.id&&e.turn.status==='interrupted'));assert.ok(completed.some(e=>e.threadId!==thread.id&&e.turn.status==='interrupted'));
  assert.equal(fs.existsSync(path.join(home,'auth.json')),false);
  t.diagnostic(JSON.stringify({localRequests:requests.length,model,namespace:toolSeen.namespace,parentAndChild:true,allInterrupted:true,providerInherited:true,maxChildThreads:1}));
});
