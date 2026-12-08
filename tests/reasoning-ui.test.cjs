'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const ui=path.join(__dirname,'../ui'),html=fs.readFileSync(path.join(ui,'index.html'),'utf8');
class Element{
  constructor(tag='div'){this.tagName=tag;this.children=[];this.dataset={};this.listeners={};this.value='';this.hidden=false;this.disabled=false;this._text='';this.style={setProperty(){}};this.classList={add(){},remove(){}};}
  append(...nodes){for(const node of nodes){node.remove();node.parentNode=this;this.children.push(node);}}
  replaceChildren(...nodes){for(const node of this.children)node.parentNode=null;this.children=[];this._text='';this.append(...nodes);}
  remove(){if(this.parentNode){this.parentNode.children=this.parentNode.children.filter(node=>node!==this);this.parentNode=null;}}
  set textContent(value){this.replaceChildren();this._text=String(value);}get textContent(){return this._text+this.children.map(node=>node.textContent).join('');}
  set innerHTML(value){throw Error('Unsafe HTML write: '+value);}
  addEventListener(name,fn){(this.listeners[name]??=[]).push(fn);}fire(name,extra={}){if(name==='click'&&this.disabled)return;for(const fn of this.listeners[name]??[])fn({preventDefault(){},...extra});}
  focus(){}showModal(){this.open=true;}close(){this.open=false;}dispatchEvent(event){this.fire(event.type,event);}select(){}
}
const settle=async()=>{await new Promise(resolve=>setImmediate(resolve));await new Promise(resolve=>setImmediate(resolve));};
function clock(){let now=1700000000000,next=0;const jobs=new Map();return {Date:class extends Date{constructor(...args){super(...(args.length?args:[now]));}static now(){return now;}},now:()=>now,setTimeout(fn,ms){const id={id:++next,unref(){}};jobs.set(id,{fn,at:now+ms});return id;},clearTimeout:id=>jobs.delete(id),async advance(ms){const target=now+ms;for(;;){const due=[...jobs].filter(([,v])=>v.at<=target).sort((a,b)=>a[1].at-b[1].at)[0];if(!due)break;now=due[1].at;jobs.delete(due[0]);due[1].fn();await settle();}now=target;await settle();},size:()=>jobs.size};}
async function boot({settings={},override}={}){
  const elements=new Map([...html.matchAll(/id="([^"]+)"/g)].map(match=>[match[1],new Element()])),created=[],calls=[],handlers=[],unload=[],timer=clock();
  const get=id=>elements.get(id)||created.find(node=>node.id===id),receive=event=>{for(const handler of handlers)handler(event);};
  get('messages').append(get('empty-state'));get('settings-panel').append(new Element(),new Element());const editorHeader=new Element();editorHeader.append(get('file-path'),get('file-save'));get('file-editor').append(editorHeader);
  const actions=new Element();for(const id of ['chat-rename','chat-pin','chat-archive','chat-export','chat-fork','chat-compact'])actions.append(get(id));
  let saved={baseUrl:'http://127.0.0.1:1234/v1',model:'local-qwen',apiKeyEnv:'',workspace:'C:/workspace/test',timeoutMs:60000,contextWindow:16384,reasoningSupport:'unverified',reasoningEffort:'default',...settings};
  const bridge={onEvent(fn){handlers.push(fn);return()=>{};},async invoke(method,params){calls.push({method,params});if(override){const value=await override(method,params,receive);if(value!==undefined)return value;}if(method==='settings:get')return saved;if(method==='settings:save')return saved={...params};if(method==='projects:list')return {projects:[{id:'fixture-project',name:'test',path:'C:/workspace/test',chatCount:0}],selectedProjectId:'fixture-project',selectedThreadId:null};if(method==='chats:list')return {chats:[]};if(method==='chat:start')return {thread:{id:'thread-1'}};if(method==='chat:send')return {turn:{id:'turn-1'}};return {};}};
  const window={mydex:bridge,innerWidth:1200,addEventListener(name,fn){if(name==='beforeunload')unload.push(fn);}},document={documentElement:new Element('html'),body:new Element('body'),getElementById:get,createElement(tag){const node=new Element(tag);created.push(node);return node;},createTextNode(value){const node=new Element('#text');node.textContent=value;return node;},addEventListener(){}};
  const context=vm.createContext({window,document,URL,console,Map,Set,Promise,Date:timer.Date,setTimeout:timer.setTimeout,clearTimeout:timer.clearTimeout,Event:class{constructor(type){this.type=type;}},navigator:{clipboard:{writeText:async()=>{}}},localStorage:{getItem(){return null;},setItem(){}}});
  for(const name of ['markdown.js','app.js','workbench.js'])vm.runInContext(fs.readFileSync(path.join(ui,name),'utf8'),context,{filename:name});await settle();
  const initialProject=window.MydexLocal.context().projects[0];
  if(initialProject)await window.MydexLocal.selectProject(initialProject.path);
  return {get,calls,timer,event:receive,window,close(){for(const fn of unload)fn();},async send(prompt='Synthetic test request'){get('prompt').value=prompt;get('chat-form').fire('submit');await settle();},text:()=>get('messages').textContent};
}
const notify=(h,method,params)=>h.event({type:'notification',method,params:{threadId:'thread-1',...params}});
const progress=(revision,extra={})=>({type:'turn-progress',threadId:'thread-1',turnId:'turn-1',status:'running',phase:'waiting',active:true,activeChildren:0,revision,generation:1,startedAt:new Date(1700000000000).toISOString(),updatedAt:new Date(1700000000000).toISOString(),lastActivityAt:new Date(1700000000000).toISOString(),source:'native',...extra});

test('reasoning settings remain compatible by default and save/revert explicit Strata effort',async()=>{
  const h=await boot();assert.equal(h.get('reasoning-effort').disabled,true);assert.equal(h.get('reasoning-effort').value,'default');assert.match(h.get('reasoning-help').textContent,/보내지 않습니다/);
  h.get('reasoning-support').value='strata';h.get('reasoning-support').fire('change');assert.equal(h.get('reasoning-effort').disabled,false);h.get('reasoning-effort').value='high';h.get('reasoning-effort').fire('change');assert.match(h.get('reasoning-help').textContent,/xhigh/);assert.equal(h.window.MydexLocal.context().dirty,true);
  h.get('settings-form').fire('submit');await settle();const save=h.calls.find(call=>call.method==='settings:save');assert.equal(save.params.reasoningSupport,'strata');assert.equal(save.params.reasoningEffort,'high');assert.equal(h.window.MydexLocal.context().dirty,false);
  h.get('reasoning-effort').value='low';h.get('reasoning-effort').fire('change');h.get('revert-button').fire('click');assert.equal(h.get('reasoning-effort').value,'high');
  h.get('reasoning-support').value='unverified';h.get('reasoning-support').fire('change');assert.equal(h.get('reasoning-effort').value,'default');assert.equal(h.get('reasoning-effort').disabled,true);h.close();
});
test('unverified inference always normalizes to default and malformed settings never reach save',async()=>{
  const h=await boot();h.get('reasoning-effort').value='high';h.get('settings-form').fire('submit');await settle();assert.equal(h.calls.find(call=>call.method==='settings:save').params.reasoningEffort,'default');h.get('reasoning-support').value='external';h.get('settings-form').fire('submit');await settle();assert.equal(h.calls.filter(call=>call.method==='settings:save').length,1);h.get('reasoning-support').value='strata';h.get('reasoning-effort').value='ultra';h.get('settings-form').fire('submit');await settle();assert.equal(h.calls.filter(call=>call.method==='settings:save').length,1);h.close();
});
for(const status of ['completed','failed','interrupted'])test('terminal chat reply restores send without a notification: '+status,async()=>{
  const h=await boot({override:async method=>method==='chat:send'?{turn:{id:'turn-1',status,error:status==='failed'?{message:'Synthetic failure'}:undefined}}:undefined});await h.send();assert.equal(h.get('send-button').hidden,false);assert.equal(h.get('stop-button').hidden,true);assert.equal(h.get('work-progress').hidden,true);h.close();
});
test('early completion keeps text requests locked until native acknowledgment and stale replies cannot replace a newer turn',async()=>{
  let count=0,release;const h=await boot({override:async(method,params,event)=>{if(method==='chat:send'){if(++count===1){event({type:'notification',method:'turn/started',params:{threadId:'thread-1',turn:{id:'turn-1'}}});event({type:'notification',method:'turn/completed',params:{threadId:'thread-1',turn:{id:'turn-1',status:'completed'}}});return new Promise(resolve=>{release=resolve;});}return {turn:{id:'turn-2'}};}}});
  await h.send();assert.equal(h.get('send-button').hidden,true);await h.send('Second request');assert.equal(count,1);assert.equal(h.get('prompt').value,'Second request');
  release({turn:{id:'turn-1',status:'completed'}});await settle();assert.equal(h.get('send-button').hidden,false);assert.equal(h.get('prompt').value,'Second request');
  await h.send('Second request');assert.equal(count,2);notify(h,'turn/completed',{turn:{id:'turn-1',status:'completed'}});assert.equal(h.get('stop-button').hidden,false);h.get('stop-button').fire('click');await settle();assert.equal(h.calls.find(call=>call.method==='chat:cancel').params.turnId,'turn-2');h.close();
});

test('same-thread stale completion and start cannot finish or replace current turn',async()=>{
  const h=await boot();await h.send();notify(h,'turn/completed',{turn:{id:'old-turn',status:'completed'}});assert.equal(h.get('stop-button').hidden,false);notify(h,'turn/started',{turn:{id:'old-turn'}});h.get('stop-button').fire('click');await settle();assert.equal(h.calls.find(call=>call.method==='chat:cancel').params.turnId,'turn-1');h.close();
});
test('engine exit clears root, child and stopping flags and ignores late child activity',async()=>{
  let release;const h=await boot({override:async method=>method==='chat:cancel'?new Promise(resolve=>{release=resolve;}):undefined});await h.send();h.event({type:'agents-status',active:1});h.get('stop-button').fire('click');await settle();h.event({type:'engine-exit',message:'Synthetic engine exit'});assert.equal(h.get('send-button').hidden,false);assert.equal(h.get('stop-button').hidden,true);assert.equal(h.get('work-progress').hidden,true);h.event({type:'agents-status',active:1});assert.equal(h.get('send-button').hidden,false);release({});await settle();assert.equal(h.get('send-button').hidden,false);h.close();
});
test('late native progress or started events cannot resurrect a disconnected request',async()=>{
  const h=await boot();await h.send();h.event({type:'engine-exit',message:'Synthetic engine exit'});h.event(progress(99,{generation:5}));notify(h,'turn/started',{turn:{id:'late-turn'}});notify(h,'item/agentMessage/delta',{turnId:'late-turn',itemId:'late-answer',delta:'late answer'});assert.equal(h.get('send-button').hidden,false);assert.equal(h.get('stop-button').hidden,true);assert.equal(h.get('connection-label').textContent,'연결 종료');assert.doesNotMatch(h.text(),/late answer/);h.close();
});
test('only real metadata shows thinking and private reasoning content never enters messages',async()=>{
  const h=await boot({settings:{reasoningSupport:'strata',reasoningEffort:'high'}});await h.send();assert.equal(h.get('connection-label').textContent,'응답 대기 중');assert.doesNotMatch(h.get('work-progress-phase').textContent,/생각/);
  h.event(progress(1,{phase:'thinking',delta:'PRIVATE-THOUGHT',reasoning:'PRIVATE-THOUGHT'}));assert.equal(h.get('connection-label').textContent,'생각 중');assert.equal(h.get('work-progress-phase').textContent,'생각 중');assert.doesNotMatch(h.text(),/PRIVATE-THOUGHT/);
  h.event(progress(2,{phase:'responding'}));assert.equal(h.get('connection-label').textContent,'답변 작성 중');h.event(progress(3,{phase:'tool'}));assert.equal(h.get('connection-label').textContent,'도구 실행 중');h.event(progress(4,{status:'idle',phase:'completed',active:false}));assert.equal(h.get('send-button').hidden,false);h.close();
});
test('stale progress generations, revisions, wrong threads and old turn ids cannot regress visible phase',async()=>{
  const h=await boot();await h.send();h.event(progress(4,{phase:'thinking',generation:2}));for(const bad of [progress(99,{generation:1}),progress(3,{generation:2}),progress(5,{generation:2,threadId:'other'}),progress(6,{generation:2,turnId:'old-turn',active:false,phase:'completed',status:'idle'})])h.event(bad);assert.equal(h.get('connection-label').textContent,'생각 중');assert.equal(h.get('stop-button').hidden,false);h.close();
});
test('root completion keeps active children cancellable and same-version child completion restores send',async()=>{
  const h=await boot();await h.send();h.event(progress(2,{status:'idle',phase:'completed',active:false,activeChildren:1}));assert.equal(h.get('stop-button').hidden,false);assert.equal(h.get('stop-button').disabled,false);assert.equal(h.get('connection-label').textContent,'에이전트 작업 중');h.event(progress(2,{status:'idle',phase:'completed',active:false,activeChildren:0}));assert.equal(h.get('send-button').hidden,false);h.close();
});
test('read-only status confirmation reconciles a missing completion and does not resubmit work',async()=>{
  const h=await boot({override:async method=>method==='chat:status'?progress(3,{source:'reconciled',confirmation:'native',active:false,status:'idle',phase:'completed'}):undefined});await h.send();h.get('work-progress-refresh').fire('click');await settle();const call=h.calls.find(call=>call.method==='chat:status');assert.equal(JSON.stringify(call.params),' {"threadId":"thread-1","turnId":"turn-1"}'.trim());assert.equal(h.calls.filter(call=>call.method==='chat:send').length,1);assert.equal(h.get('send-button').hidden,false);h.close();
});
test('elapsed status polling leaves uncertain work active and never fabricates a terminal state',async()=>{
  const h=await boot({override:async method=>method==='chat:status'?progress(1,{confirmation:'unavailable',checkError:'Synthetic unavailable'}):undefined});await h.send();await h.timer.advance(21000);assert(h.calls.filter(call=>call.method==='chat:status').length>=2);assert.equal(h.get('stop-button').hidden,false);assert.match(h.get('work-progress-time').textContent,/21초/);assert.match(h.get('work-progress-detail').textContent,/확인하지 못했습니다/);h.close();assert.equal(h.timer.size(),0);
});
test('late status reply cannot complete a new request and closing UI cancels progress polling',async()=>{
  let sends=0,release;const h=await boot({override:async method=>method==='chat:send'?{turn:{id:'turn-'+(++sends)}}:method==='chat:status'?new Promise(resolve=>{release=resolve;}):undefined});await h.send();h.get('work-progress-refresh').fire('click');await settle();notify(h,'turn/completed',{turn:{id:'turn-1',status:'completed'}});await h.send('New request');release(progress(100,{phase:'completed',status:'idle',active:false,source:'reconciled'}));await settle();assert.equal(h.get('stop-button').hidden,false);h.close();const count=h.calls.filter(call=>call.method==='chat:status').length;await h.timer.advance(30000);assert.equal(h.calls.filter(call=>call.method==='chat:status').length,count);
});
test('reasoning controls lock only during a live task and recover on terminal status',async()=>{
  const h=await boot({settings:{reasoningSupport:'strata',reasoningEffort:'low'}});assert.equal(h.get('reasoning-effort').disabled,false);await h.send();assert.equal(h.get('reasoning-support').disabled,true);assert.equal(h.get('reasoning-effort').disabled,true);h.event(progress(1,{phase:'completed',status:'idle',active:false}));assert.equal(h.get('reasoning-support').disabled,false);assert.equal(h.get('reasoning-effort').disabled,false);assert.match(html,/id="work-progress-phase"[^>]*aria-live="polite"/);assert.match(html,/id="work-progress-time"[^>]*aria-hidden="true"/);h.close();
});
const errorCards=h=>h.get('messages').children.filter(node=>node.className==='message message--error');
test('specific failure upgrades only the same-turn generic placeholder in place',async()=>{
  const h=await boot();await h.send();h.event(progress(1,{phase:'failed',status:'failed',active:false}));assert.equal(errorCards(h).length,1);const placeholder=errorCards(h)[0];notify(h,'error',{turnId:'turn-1',error:{message:'Synthetic SSE failure'},willRetry:false});assert.equal(errorCards(h).length,1);assert.equal(errorCards(h)[0],placeholder);assert.match(placeholder.textContent,/Synthetic SSE failure/);assert.doesNotMatch(placeholder.textContent,/작업이 실패했습니다/);assert.equal(h.get('send-button').hidden,false);h.close();
});
test('existing specific failure suppresses a later generic terminal card without losing its detail',async()=>{
  const h=await boot();await h.send();notify(h,'error',{turnId:'turn-1',error:{message:'Specific error before terminal'}});h.event(progress(1,{phase:'failed',status:'failed',active:false}));assert.equal(errorCards(h).length,1);assert.match(errorCards(h)[0].textContent,/Specific error before terminal/);assert.match(h.get('conversation-status').textContent,/Specific error before terminal/);notify(h,'error',{turnId:'turn-1',error:{message:'Specific error before terminal'}});assert.equal(errorCards(h).length,1);h.close();
});
test('different concrete errors and tool cards remain distinct within one turn',async()=>{
  const h=await boot();await h.send();h.event(progress(1,{phase:'failed',status:'failed',active:false}));notify(h,'error',{turnId:'turn-1',error:{message:'First exact failure'}});notify(h,'error',{turnId:'turn-1',error:{message:'Second different failure'}});notify(h,'item/completed',{item:{id:'independent-tool',type:'commandExecution',command:'echo synthetic',status:'completed',aggregatedOutput:'Distinct tool output'}});assert.equal(errorCards(h).length,2);assert.match(h.text(),/First exact failure/);assert.match(h.text(),/Second different failure/);assert.match(h.text(),/Distinct tool output/);h.close();
});
test('failure indexes are turn-scoped and cleared when moving to a new conversation',async()=>{
  let sends=0;const h=await boot({override:async method=>method==='chat:send'?{turn:{id:'turn-'+(++sends)}}:undefined});await h.send();notify(h,'error',{turnId:'turn-1',error:{message:'Same text different turn'}});h.event(progress(1,{phase:'failed',status:'failed',active:false}));await h.send('Second turn');notify(h,'error',{turnId:'turn-2',error:{message:'Same text different turn'}});assert.equal(errorCards(h).length,2);notify(h,'turn/completed',{turn:{id:'turn-2',status:'failed'}});h.get('new-chat-button').fire('click');await settle();assert.equal(errorCards(h).length,0);notify(h,'error',{turnId:'turn-2',error:{message:'Private old-thread detail'}});assert.equal(errorCards(h).length,0);await h.send('New conversation');notify(h,'error',{turnId:'turn-3',error:{message:'Same text different turn'}});assert.equal(errorCards(h).length,1);assert.doesNotMatch(h.text(),/Private old-thread detail/);h.close();
});
test('unscoped or other-turn failures never replace a known generic placeholder',async()=>{
  const h=await boot();await h.send();h.event(progress(1,{phase:'failed',status:'failed',active:false}));h.event({type:'notification',method:'error',params:{error:{message:'Unscoped diagnostic'}}});notify(h,'error',{turnId:'another-turn',error:{message:'Other turn diagnostic'}});assert.equal(errorCards(h).length,3);assert.match(errorCards(h)[0].textContent,/작업이 실패했습니다/);assert.match(errorCards(h)[1].textContent,/Unscoped diagnostic/);assert.match(errorCards(h)[2].textContent,/Other turn diagnostic/);h.close();
});
test('a detailed terminal reply can upgrade an already completed generic failure without changing a new turn',async()=>{
  let sends=0;const h=await boot({override:async method=>method==='chat:send'?{turn:{id:'turn-'+(++sends)}}:undefined});await h.send();h.event(progress(1,{phase:'failed',status:'failed',active:false}));await h.send('Continue work');notify(h,'turn/completed',{turn:{id:'turn-1',status:'failed',error:{message:'Late exact terminal detail'}}});assert.equal(errorCards(h).length,1);assert.match(errorCards(h)[0].textContent,/Late exact terminal detail/);assert.equal(h.get('stop-button').hidden,false);assert.equal(h.get('connection-label').textContent,'응답 대기 중');h.close();
});
