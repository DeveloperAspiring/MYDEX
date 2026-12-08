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
async function boot({messages,override}={}){
  const elements=new Map([...html.matchAll(/id="([^"]+)"/g)].map(match=>[match[1],new Element()])),created=[],calls=[],handlers=[];
  const get=id=>elements.get(id)||created.find(node=>node.id===id);
  get('messages').append(get('empty-state'));get('settings-panel').append(new Element(),new Element());
  const editorHeader=new Element();editorHeader.append(get('file-path'),get('file-save'));get('file-editor').append(editorHeader);
  const actions=new Element();for(const id of ['chat-rename','chat-pin','chat-archive','chat-export','chat-fork','chat-compact'])actions.append(get(id));
  const bridge={onEvent(fn){handlers.push(fn);return()=>{};},async invoke(method,params){
    calls.push({method,params});if(override){const value=await override(method,params);if(value!==undefined)return value;}
    if(method==='settings:get')return {baseUrl:'http://127.0.0.1:1234/v1',model:'local-qwen',workspace:'C:/workspace/test',timeoutMs:60000,contextWindow:16384};
    if(method==='projects:list')return {projects:[{id:'fixture-project',name:'test',path:'C:/workspace/test',chatCount:messages?1:0}],selectedProjectId:'fixture-project',...(messages?{selectedThreadId:'saved-thread'}:{selectedThreadId:null})};
    if(method==='chats:list')return {chats:[]};
    if(method==='chat:resume')return {conversation:{id:'saved-thread',status:'completed',messages}};
    if(method==='chat:start')return {thread:{id:'thread-1'}};if(method==='chat:send')return {turn:{id:'turn-1'}};
    return {};
  }};
  const window={mydex:bridge,innerWidth:1200,addEventListener(){}};
  const document={documentElement:new Element('html'),body:new Element('body'),getElementById:get,createElement(tag){const node=new Element(tag);created.push(node);return node;},createTextNode(value){const node=new Element('#text');node.textContent=value;return node;},addEventListener(){}};
  const sandbox={window,document,URL,console,Map,Set,Promise,setTimeout,clearTimeout,Event:class{constructor(type){this.type=type;}},navigator:{clipboard:{writeText:async()=>{}}},localStorage:{getItem(){return null;},setItem(){}}};
  const realm=vm.createContext(sandbox);for(const name of ['markdown.js','app.js','workbench.js'])vm.runInContext(fs.readFileSync(path.join(ui,name),'utf8'),realm,{filename:name});
  await settle();
  await window.MydexLocal.selectProject('C:/workspace/test');
  return {get,calls,local:window.MydexLocal,event(value){for(const fn of handlers)fn(value);},messages:()=>get('messages').children.filter(node=>node!==get('empty-state'))};
}
const approval=(id=1,params={})=>({type:'mcp-input',method:'mcpServer/elicitation/request',id,params:{mode:'form',serverName:'mydex_web',message:'Allow the mydex_web MCP server to run tool "browser_open"?',requestedSchema:{type:'object',properties:{}},...params}});
const buttons=card=>card.children.at(-1).children;
const item=(extra={})=>({id:'mcp-1',type:'mcpToolCall',server:'mydex_web',tool:'browser_open',status:'completed',...extra});
const notify=(h,method,value)=>h.event({type:'notification',method,params:{item:value}});
const result=data=>({content:[{type:'text',text:JSON.stringify(data)}],structuredContent:null});

test('known empty web form clearly requires one-time execution approval and preserves exact IPC',async()=>{
  const h=await boot();h.event(approval());
  const card=h.get('approvals').children[0];assert.match(card.textContent,/웹 도구 실행 승인 · Chromium 페이지 열기/);assert.match(card.textContent,/이번 한 번/);
  assert.equal(buttons(card).at(-1).textContent,'이번 도구 실행 허용');assert.equal(h.calls.filter(call=>call.method==='elicitation:respond').length,0);
  h.event(approval());assert.equal(h.get('approvals').children.length,1);
  buttons(card).at(-1).fire('click');await settle();
  assert.equal(JSON.stringify(h.calls.find(call=>call.method==='elicitation:respond').params),JSON.stringify({requestId:1,action:'accept',content:{}}));
  assert.equal(h.get('approvals').hidden,true);
});

test('generic forms, unknown tools, changed messages, nonempty schemas and URL mode never gain execution approval labels',async()=>{
  const variations=[{serverName:'other_server'},{message:'Allow the mydex_web MCP server to run tool "unknown"?'},{message:'Please '+approval().params.message},{requestedSchema:{type:'object',properties:{count:{type:'integer'}}}},{requestedSchema:{type:'object',properties:{},required:['hidden']}},{requestedSchema:{type:'object',properties:{},allOf:[]}},{mode:'url'}];
  for(const params of variations){const h=await boot();h.event(approval(3,params));const card=h.get('approvals').children[0];assert.doesNotMatch(card.textContent,/이번 도구 실행 허용/);assert.equal(h.calls.filter(call=>call.method==='elicitation:respond').length,0);}
  const h=await boot();h.event({...approval(),method:'other/request'});assert.doesNotMatch(h.get('approvals').textContent,/이번 도구 실행 허용/);
});

test('decline and cancel preserve their distinct actions and failed approval keeps controls available',async()=>{
  for(const [buttonIndex,action] of [[0,'decline'],[1,'cancel']]){const h=await boot();h.event(approval(7));buttons(h.get('approvals').children[0])[buttonIndex].fire('click');await settle();const reply=h.calls.find(call=>call.method==='elicitation:respond');assert.equal(JSON.stringify(reply.params),JSON.stringify({requestId:7,action}));}
  const h=await boot({override:async method=>{if(method==='elicitation:respond')throw Error('Request expired');}});h.event(approval());const card=h.get('approvals').children[0];buttons(card).at(-1).fire('click');await settle();assert.equal(card.parentNode,h.get('approvals'));assert.ok(buttons(card).every(button=>!button.disabled));assert.match(h.get('conversation-status').textContent,/Request expired/);
});

test('real MCP start/completion produces one clear card, collapsed raw output and no arguments exposure',async()=>{
  const h=await boot();notify(h,'item/started',item({status:'inProgress',arguments:{text:'PRIVATE_PASSWORD'}}));
  const card=h.messages()[0];assert.match(card.textContent,/실행 중/);assert.equal(card.dataset.pending,'true');
  notify(h,'item/completed',item({result:result({title:'실제 문서',sourceURL:'https://example.test/page',text:'문서 본문 <img src=x>',controls:[]}),arguments:{text:'PRIVATE_PASSWORD'}}));
  assert.equal(h.messages().length,1);assert.match(card.textContent,/완료/);assert.equal(card.dataset.toolStatus,'completed');assert.doesNotMatch(card.textContent,/PRIVATE_PASSWORD/);
  const details=card.children[1].children[1];assert.equal(details.open,false);assert.match(details.children[1].textContent,/sourceURL/);assert.match(card.children[1].children[0].textContent,/문서 본문 <img src=x>/);
  details.open=true;notify(h,'item/completed',item({result:result({title:'실제 문서',text:'업데이트'})}));assert.equal(card.children[1].children[1].open,true);
  notify(h,'item/started',item({status:'inProgress'}));assert.equal(card.dataset.toolStatus,'completed');assert.equal(card.dataset.pending,'false');
});

test('explicit MCP errors remain failures even with completed RPC, but page failure text is not a tool failure',async()=>{
  const errors=[{result:{...result({error:{code:'BLOCKED',message:'Destination not allowed'}}),isError:true}},{result:result({error:{code:'FAIL',message:'Missing selector'}})},{result:{structuredContent:{error:{message:'Structured failure'}}}},{error:{message:'Native tool error'}}];
  for(const value of errors){const h=await boot();notify(h,'item/completed',item(value));const card=h.messages()[0];assert.equal(card.dataset.toolStatus,'failed');assert.match(card.children[0].textContent,/실패/);}
  const h=await boot();notify(h,'item/completed',item({result:result({title:'로그인 실패',text:'의도된 401 테스트',blockedRequest:{reason:'tracking'}})}));assert.equal(h.messages()[0].dataset.toolStatus,'completed');assert.match(h.messages()[0].textContent,/로그인 실패/);
});

test('restored tool metadata keeps failure/raw state and old plain tool history remains readable without execution',async()=>{
  const raw='mcpToolCall\nbrowser_open\nfailed\n'+JSON.stringify(result({error:{message:'Stored failure'}}));
  const h=await boot({messages:[{role:'tool',text:raw,toolMeta:{type:'mcpToolCall',id:'saved-1',server:'mydex_web',tool:'browser_open',status:'failed',isError:true}},{role:'tool',text:'legacy tool output'}]});
  const cards=h.messages();assert.equal(cards.length,2);assert.equal(cards[0].dataset.toolStatus,'failed');assert.equal(cards[0].children[1].children[1].open,false);assert.equal(cards[0].children[1].children[1].children[1].textContent,raw);assert.match(cards[1].textContent,/저장된 도구 작업legacy tool output/);
  assert.equal(h.calls.filter(call=>['elicitation:respond','chat:send','chat:start'].includes(call.method)).length,0);
});

test('pending restored metadata becomes interrupted and malformed metadata falls back to bounded legacy text',async()=>{
  const valid={type:'mcpToolCall',id:'saved-pending',server:'mydex_web',tool:'browser_read',status:'inProgress'};
  const h=await boot({messages:[{role:'tool',text:'pending raw',toolMeta:valid},{role:'tool',text:'unknown-key fallback',toolMeta:{...valid,arguments:{text:'secret'}}},{role:'tool',text:'invalid-status fallback',toolMeta:{...valid,status:'success'}},{role:'tool',text:'invalid-name fallback',toolMeta:{...valid,tool:'<script>'}}]});
  assert.equal(h.messages()[0].dataset.toolStatus,'interrupted');assert.equal(h.messages()[0].dataset.pending,'false');assert.match(h.messages()[0].children[0].textContent,/완료 미확인/);for(const card of h.messages().slice(1)){assert.equal(card.dataset.toolStatus,undefined);assert.match(card.children[0].textContent,/저장된 도구 작업/);}assert.equal(h.get('approvals').children.length,0);
});

test('turn completion never labels an unfinished MCP call as successful',async()=>{
  const h=await boot();notify(h,'item/started',item({status:'inProgress'}));h.event({type:'notification',method:'turn/completed',params:{turn:{id:'t1',status:'completed'}}});
  const card=h.messages()[0];assert.equal(card.dataset.toolStatus,'interrupted');assert.match(card.children[0].textContent,/완료 미확인/);assert.equal(card.dataset.pending,'false');
});

test('recognizable legacy MCP JSON history stays collapsed and cannot regain approval buttons',async()=>{
  const raw='mcpToolCall\nbrowser_open\ncompleted\n'+JSON.stringify(result({title:'Legacy page',text:'Long original output'}));
  const h=await boot({messages:[{role:'tool',text:raw}]});const card=h.messages()[0];
  assert.match(card.children[0].textContent,/저장된 MCP 도구 작업/);assert.equal(card.children[1].children[1].open,false);assert.equal(card.children[1].children[1].children[1].textContent,raw);assert.equal(h.get('approvals').children.length,0);assert.equal(h.calls.filter(call=>call.method==='elicitation:respond').length,0);
});

test('MCP error sentinels match backend classification in live and restored cards',async()=>{
  for(const [error,expected] of [[undefined,'completed'],[null,'completed'],[false,'completed'],[0,'failed'],['','failed'],['Failure message','failed'],[{},'failed'],[{message:'Failure object'},'failed']]){
    for(const location of ['item','result','structuredContent','content']){
      const value=location==='item'?{error}:location==='result'?{result:{error}}:location==='structuredContent'?{result:{structuredContent:{error}}}:{result:result({error})};
      const h=await boot();notify(h,'item/completed',item(value));assert.equal(h.messages()[0].dataset.toolStatus,expected,`${location}:${JSON.stringify(error)}`);
      const raw='mcpToolCall\nbrowser_open\n'+expected+'\n'+JSON.stringify(value.result||{});
      const restored=await boot({messages:[{role:'tool',text:raw,toolMeta:{type:'mcpToolCall',id:'saved-sentinel',server:'mydex_web',tool:'browser_open',status:expected,...(expected==='failed'?{isError:true}:{})}}]});
      assert.equal(restored.messages()[0].dataset.toolStatus,expected,`restored ${location}:${JSON.stringify(error)}`);
    }
  }
});

test('same MCP item ID in different turns remains two live and restored cards, including early event turn IDs',async()=>{
  const h=await boot();
  for(const turnId of ['turn-early-a','turn-early-b']){
    h.event({type:'notification',method:'item/started',params:{turnId,item:item({status:'inProgress'})}});
    h.event({type:'notification',method:'item/completed',params:{turnId,item:item({result:result({title:turnId})})}});
  }
  assert.equal(h.messages().length,2);assert.match(h.messages()[0].textContent,/turn-early-a/);assert.match(h.messages()[1].textContent,/turn-early-b/);
  const messages=['turn-a','turn-b'].map(turnId=>({role:'tool',turnId,text:`mcpToolCall\nbrowser_open\ncompleted\n${JSON.stringify(result({title:turnId}))}`,toolMeta:{type:'mcpToolCall',id:'same-id',server:'mydex_web',tool:'browser_open',status:'completed'}}));
  const restored=await boot({messages});assert.equal(restored.messages().length,2);assert.match(restored.messages()[0].textContent,/turn-a/);assert.match(restored.messages()[1].textContent,/turn-b/);
  const legacy=await boot();notify(legacy,'item/started',item({status:'inProgress'}));notify(legacy,'item/completed',item());assert.equal(legacy.messages().length,1);
});

test('header badge follows send, completion, new chat and the next turn immediately',async()=>{
  const h=await boot();assert.equal(h.get('connection-label').textContent,'로컬 대기');
  h.get('prompt').value='First request';h.get('chat-form').fire('submit');assert.equal(h.get('connection-label').textContent,'응답 대기 중');assert.equal(h.get('connection-badge').dataset.state,'running');await settle();
  h.event({type:'notification',method:'turn/completed',params:{threadId:'thread-1',turn:{id:'turn-1',status:'completed'}}});
  assert.equal(h.get('connection-label').textContent,'로컬 작업 완료');assert.equal(h.get('connection-badge').dataset.state,'connected');
  h.get('new-chat-button').fire('click');await settle();assert.equal(h.get('connection-label').textContent,'로컬 대기');assert.equal(h.get('connection-badge').dataset.state,'idle');
  h.get('prompt').value='Second request';h.get('chat-form').fire('submit');assert.equal(h.get('connection-label').textContent,'응답 대기 중');await settle();
  h.event({type:'notification',method:'turn/started',params:{threadId:'thread-1',turn:{id:'turn-2'}}});assert.equal(h.get('connection-badge').dataset.phase,'waiting');
});

test('header returns from approval and input waits, and keeps failed approval pending',async()=>{
  const h=await boot();h.event({type:'notification',method:'turn/started',params:{turn:{id:'waiting-turn'}}});
  h.event(approval());assert.equal(h.get('connection-label').textContent,'승인 대기');buttons(h.get('approvals').children[0]).at(-1).fire('click');await settle();assert.equal(h.get('connection-label').textContent,'응답 대기 중');
  h.event({type:'user-input',id:2,params:{questions:[{id:'q1',question:'Which file?'}]}});assert.equal(h.get('connection-label').textContent,'응답 대기');buttons(h.get('approvals').children[0])[0].fire('click');await settle();assert.equal(h.get('connection-badge').dataset.phase,'waiting');
  h.event({type:'approval',id:3,method:'item/commandExecution/requestApproval',params:{command:'node --version'}});assert.equal(h.get('connection-label').textContent,'승인 대기');
  h.event({type:'notification',method:'serverRequest/resolved',params:{requestId:3}});assert.equal(h.get('connection-label').textContent,'응답 대기 중');
  const failed=await boot({override:async method=>{if(method==='elicitation:respond')throw Error('Still pending');}});failed.event(approval());buttons(failed.get('approvals').children[0]).at(-1).fire('click');await settle();assert.equal(failed.get('connection-label').textContent,'승인 대기');
});

test('header shows failure, stop request, interruption and engine exit without stale success',async()=>{
  let releaseCancel;
  const h=await boot({override:async method=>{if(method==='chat:cancel')return new Promise(resolve=>{releaseCancel=resolve;});}});
  h.get('prompt').value='Run';h.get('chat-form').fire('submit');await settle();
  h.event({type:'notification',method:'turn/completed',params:{turn:{id:'turn-1',status:'failed',error:{message:'Model error'}}}});assert.equal(h.get('connection-label').textContent,'작업 오류');assert.equal(h.get('connection-badge').dataset.state,'error');
  h.get('prompt').value='Retry';h.get('chat-form').fire('submit');await settle();h.event({type:'notification',method:'turn/started',params:{turn:{id:'retry'}}});
  h.get('stop-button').fire('click');assert.equal(h.get('connection-label').textContent,'중단 요청 중');
  h.event({type:'notification',method:'turn/completed',params:{turn:{id:'retry',status:'interrupted'}}});assert.equal(h.get('connection-label').textContent,'작업 중단');releaseCancel({ok:true});await settle();assert.equal(h.get('connection-badge').dataset.phase,'interrupted');
  h.event({type:'agents-status',active:1});h.event({type:'engine-exit',message:'Engine stopped'});assert.equal(h.get('connection-label').textContent,'연결 종료');assert.equal(h.get('connection-badge').dataset.phase,'disconnected');
});

test('header keeps child approvals and agent activity visible after parent completion, then retains terminal outcome',async()=>{
  const h=await boot();h.get('prompt').value='Delegate';h.get('chat-form').fire('submit');await settle();h.event({type:'agents-status',active:1});
  h.event(approval(25,{threadId:'child-thread'}));h.event({type:'notification',method:'turn/completed',params:{threadId:'thread-1',turn:{id:'turn-1',status:'completed'}}});assert.equal(h.get('connection-label').textContent,'승인 대기');
  h.event({type:'notification',method:'serverRequest/resolved',params:{requestId:25}});assert.equal(h.get('connection-label').textContent,'에이전트 작업 중');
  h.event({type:'agents-status',active:0});assert.equal(h.get('connection-label').textContent,'로컬 작업 완료');
  h.event({type:'agents-status',active:1});h.event({type:'notification',method:'turn/completed',params:{turn:{id:'failed-parent',status:'failed'}}});assert.equal(h.get('connection-badge').dataset.phase,'agents');h.event({type:'agents-status',active:0});assert.equal(h.get('connection-label').textContent,'작업 오류');
  h.event({type:'agents-status',active:1});h.event({type:'notification',method:'turn/completed',params:{turn:{id:'stopped-parent',status:'cancelled'}}});h.event({type:'agents-status',active:0});assert.equal(h.get('connection-label').textContent,'작업 중단');
});

test('restoring a saved chat is idle rather than a new completion or a successful connection test',async()=>{
  const h=await boot({messages:[{role:'assistant',text:'Previous answer'}]});assert.equal(h.get('connection-label').textContent,'로컬 대기');assert.equal(h.get('connection-badge').dataset.state,'idle');
  for(const [status,label] of [['interrupted','이전 작업 중단'],['error','이전 작업 오류']]){
    const restored=await boot({messages:[],override:async method=>{if(method==='chat:resume')return {conversation:{id:'saved-thread',status,messages:[]}};}});assert.equal(restored.get('connection-label').textContent,label);assert.notEqual(restored.get('connection-badge').dataset.state,'connected');
  }
});

test('web summary collapses thousands of whitespace characters to one bounded preview while preserving raw result',async()=>{
  const data={title:'Navigation page',sourceURL:'https://example.test/',text:'  '+('Navigation\n\n\t  item\r\n\u00a0 '.repeat(800))+'  '};
  const h=await boot();notify(h,'item/completed',item({result:result(data)}));
  const body=h.messages()[0].children[1],summary=body.children[0].textContent,preview=summary.split('\n').at(-1),details=body.children[1];
  assert.ok(preview.length<=280);assert.doesNotMatch(preview,/\s{2,}|[\r\n\t]/);assert.ok(preview.endsWith('…'));assert.equal(summary.split('\n').length,4);assert.equal(details.open,false);
  const raw=details.children[1].textContent;const parsed=JSON.parse(raw.slice(raw.indexOf('{')));assert.equal(JSON.parse(parsed.content[0].text).text,data.text);
  const history='mcpToolCall\nmydex_web\nbrowser_open\n상태: completed\n'+JSON.stringify(result(data));const restored=await boot({messages:[{role:'tool',text:history,toolMeta:{type:'mcpToolCall',id:'preview',server:'mydex_web',tool:'browser_open',status:'completed'}}]});assert.equal(restored.messages()[0].children[1].children[0].textContent,summary);assert.equal(restored.messages()[0].children[1].children[1].children[1].textContent,history);
});
