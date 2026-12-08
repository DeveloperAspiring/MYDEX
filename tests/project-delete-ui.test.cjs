'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const ui=path.join(__dirname,'../ui'),html=fs.readFileSync(path.join(ui,'index.html'),'utf8');
class Element{
  constructor(tag='div',document){this.tagName=tag;this.ownerDocument=document;this.children=[];this.dataset={};this.listeners={};this.value='';this.hidden=false;this.disabled=false;this._text='';this.style={setProperty(){}};this.classList={add(){},remove(){}};}
  append(...nodes){for(const node of nodes){node.remove();node.parentNode=this;this.children.push(node);}}
  replaceChildren(...nodes){for(const node of this.children)node.parentNode=null;this.children=[];this._text='';this.append(...nodes);}
  remove(){if(this.parentNode){this.parentNode.children=this.parentNode.children.filter(node=>node!==this);this.parentNode=null;}}
  set textContent(value){this.replaceChildren();this._text=String(value);}get textContent(){return this._text+this.children.map(node=>node.textContent).join('');}
  set innerHTML(value){throw Error('Unsafe HTML write: '+value);}
  addEventListener(name,fn){(this.listeners[name]??=[]).push(fn);}fire(name,extra={}){if(name==='click'&&this.disabled)return;for(const fn of this.listeners[name]??[])fn({preventDefault(){},...extra});}
  focus(){if(this.ownerDocument)this.ownerDocument.activeElement=this;}showModal(){this.open=true;}close(){this.open=false;}dispatchEvent(event){this.fire(event.type,event);}select(){}
}

const count=(h,method)=>h.calls.filter(call=>call.method===method);
const p1={id:'project-1',path:'C:/workspace/test',name:'Owned first project',chatCount:3},p2={id:'project-2',path:'C:/workspace/other',name:'Owned second project',chatCount:2};
const c1={id:'thread-1',projectId:p1.id,title:'Saved synthetic chat',status:'idle'},c2={id:'other-thread',projectId:p2.id,title:'Other saved chat',status:'idle'};
function fixture({last=false,warning=false,fail=false,pending=false}={}){
 let removed=false,attempts=0,retry=pending;
 return {get attempts(){return attempts;},async invoke(method,params){
  if(method==='projects:list')return {projects:removed?(last?[]:[p2]):pending?[]:last?[p1]:[p1,p2],selectedProjectId:removed||pending?null:p1.id,selectedThreadId:removed||pending?null:c1.id,...(retry?{pendingProjectDeletions:[{projectId:p1.id}]}:{})};
  if(method==='chats:list')return {chats:params.projectId===p1.id?[c1]:[c2]};
  if(method==='projects:delete'){attempts++;if(fail)throw Error('Owned project deletion failure');removed=true;retry=warning&&attempts===1;return {deleted:true,projectId:params.projectId,deletedThreadIds:[c1.id],selectedProjectId:null,selectedThreadId:null,cleanup:{retryable:retry,limitations:['프로젝트 폴더와 SQLite 색인은 유지됩니다.']},...(retry?{warnings:['합성 프로젝트 작업 설정 정리 실패: 잠긴 파일']}:{})};}
 }};
}

test('project row confirmation includes archived chat total, preserved folders and cancel focus',async()=>{
 const f=fixture(),h=await boot({override:f.invoke});const remove=h.created.findLast(n=>n.className==='project-delete-row'&&n.dataset.projectId===p1.id);assert(remove);remove.fire('click');assert.equal(h.get('project-delete-dialog').open,true);assert.equal(h.get('project-delete-name').textContent,p1.name);assert.match(h.get('project-delete-count').textContent,/3개/);assert.match(h.get('project-delete-count').textContent,/보관/);assert.match(h.get('project-delete-description').textContent,/실제 프로젝트 폴더와 소스 파일은 삭제하지 않습니다/);assert.equal(h.document.activeElement,h.get('project-delete-cancel'));h.get('project-delete-cancel').fire('click');assert.equal(h.get('project-delete-dialog').open,false);h.window.MydexLocal.requestDeleteProject(p1.id);h.get('project-delete-dialog').fire('cancel');assert.equal(h.get('project-delete-dialog').open,false);assert.equal(count(h,'projects:delete').length,0);h.close();
});

test('selected project deletion clears its chat and draft while leaving another project unselected',async()=>{
 const f=fixture(),h=await boot({override:f.invoke});h.get('prompt').value='Selected project draft';h.window.MydexLocal.requestDeleteProject(p1.id);h.get('project-delete-confirm').fire('click');await settle();assert.equal(count(h,'projects:delete').length,1);assert.equal(JSON.stringify(count(h,'projects:delete')[0].params),JSON.stringify({projectId:p1.id,confirmed:true}));assert.equal(h.context().projectId,null);assert.equal(h.context().threadId,null);assert.equal(h.messages().length,0);assert.equal(h.get('prompt').value,'');assert.equal(h.get('send-button').disabled,true);assert.equal(h.get('empty-add-project').hidden,false);assert.match(h.get('empty-title').textContent,/선택/);assert.equal(h.get('project-delete-dialog').open,false);assert.equal(h.context().projects.length,1);h.close();
});

test('deleting the other project preserves selected transcript, text and image draft',async()=>{
 let removed=false;const image={id:'owned-image',name:'fixture.png',mimeType:'image/png',bytes:40,previewDataUrl:'data:image/png;base64,AAAA'};
 const h=await boot({override:async(method,params)=>{if(method==='projects:list')return {projects:removed?[p1]:[p1,p2],selectedProjectId:p1.id,selectedThreadId:c1.id};if(method==='chats:list')return {chats:[params.projectId===p1.id?c1:c2]};if(method==='attachments:choose')return {attachments:[image]};if(method==='projects:delete'){removed=true;return {deleted:true,projectId:p2.id,deletedThreadIds:[c2.id],selectedProjectId:p1.id,selectedThreadId:c1.id};}}});const nodes=h.messages();h.get('prompt').value='Keep draft';h.get('image-choose').fire('click');await settle();h.window.MydexLocal.requestDeleteProject(p2.id);h.get('project-delete-confirm').fire('click');await settle();assert.equal(h.context().projectId,p1.id);assert.equal(h.context().threadId,c1.id);assert.equal(h.messages()[0],nodes[0]);assert.equal(h.messages()[1],nodes[1]);assert.equal(h.get('prompt').value,'Keep draft');assert.equal(h.get('image-attachments').children.length,1);assert.equal(count(h,'chat:resume').length,1);assert.equal(h.saved().model,'local-qwen');h.close();
});

test('last project deletion exposes add-folder CTA and cannot start an implicit project or native turn',async()=>{
 const f=fixture({last:true}),h=await boot({override:f.invoke});h.window.MydexLocal.requestDeleteProject(p1.id);h.get('project-delete-confirm').fire('click');await settle();assert.equal(h.context().projects.length,0);assert.match(h.get('empty-title').textContent,/추가/);assert.equal(h.get('empty-add-project').hidden,false);assert.equal(h.get('new-chat-button').disabled,true);assert.equal(h.get('workspace-caption').textContent,'작업 폴더 미선택');await h.send('No implicit project');assert.equal(count(h,'chat:start').length,0);assert.equal(count(h,'chat:send').length,0);assert.equal(count(h,'projects:select').length,1);assert.match(h.get('conversation-status').textContent,/프로젝트/);assert.equal(h.get('save-button').disabled,false);assert.equal(h.get('models-button').disabled,false);h.close();
});

test('fresh empty profile can configure models and add a folder while project-specific tools remain disabled',async()=>{
 const h=await boot({restore:false,settings:{model:''},override:async(method)=>{if(method==='projects:list')return {projects:[],selectedProjectId:null,selectedThreadId:null};if(method==='tools:capabilities')return {features:{workspace:true,terminal:true},tools:[]};if(method==='workspace:pick')return {path:null};}});assert.notEqual(h.get('settings-panel').open,true);h.get('settings-open').fire('click');assert.equal(h.get('settings-panel').open,true);assert.equal(h.get('save-button').disabled,false);assert.equal(h.get('files-tab').disabled,true);assert.equal(h.get('terminal-run').disabled,true);assert.equal(h.get('send-button').disabled,true);h.get('settings-panel').close();h.get('empty-add-project').fire('click');await settle();assert.equal(count(h,'workspace:pick').length,1);assert.equal(count(h,'projects:select').length,0);h.close();
});

test('failed project deletion preserves current chat and modal for an explicit retry',async()=>{
 let fail=true,removed=false;const f=fixture();const h=await boot({override:async(method,params)=>{if(method==='projects:delete'&&fail)throw Error('Owned failure');return f.invoke(method,params);}});const nodes=h.messages();h.window.MydexLocal.requestDeleteProject(p1.id);h.get('project-delete-confirm').fire('click');await settle();assert.equal(h.get('project-delete-dialog').open,true);assert.match(h.get('project-delete-status').textContent,/Owned failure/);assert.equal(h.context().threadId,c1.id);assert.equal(h.messages()[0],nodes[0]);fail=false;h.get('project-delete-confirm').fire('click');await settle();assert.equal(h.get('project-delete-dialog').open,false);assert.equal(count(h,'projects:delete').length,2);h.close();
});

for(const type of ['agents-status','terminal-status'])test(type+' prevents project deletion through row and programmatic request',async()=>{
 const f=fixture(),h=await boot({override:f.invoke});h.event({type,active:1,running:true});const remove=h.created.findLast(n=>n.className==='project-delete-row'&&n.dataset.projectId===p1.id);assert.equal(remove.disabled,true);h.window.MydexLocal.requestDeleteProject(p1.id);assert.notEqual(h.get('project-delete-dialog').open,true);assert.equal(count(h,'projects:delete').length,0);h.close();
});

test('root turn and settings modal block project deletion',async()=>{
 const f=fixture(),h=await boot({override:f.invoke});await h.send();h.window.MydexLocal.requestDeleteProject(p1.id);assert.notEqual(h.get('project-delete-dialog').open,true);h.event({type:'notification',method:'turn/completed',params:{threadId:c1.id,turn:{id:'turn-1',status:'completed'}}});h.get('settings-open').fire('click');h.window.MydexLocal.requestDeleteProject(p1.id);assert.notEqual(h.get('project-delete-dialog').open,true);assert.equal(count(h,'projects:delete').length,0);h.close();
});

test('pending native image picker refuses project deletion until the picker resolves',async()=>{
 let release;const f=fixture(),h=await boot({override:async(method,params)=>{if(method==='attachments:choose')return new Promise(resolve=>{release=resolve;});return f.invoke(method,params);}});h.get('image-choose').fire('click');await settle();h.window.MydexLocal.requestDeleteProject(p1.id);assert.notEqual(h.get('project-delete-dialog').open,true);assert.equal(count(h,'projects:delete').length,0);release({attachments:[]});await settle();h.window.MydexLocal.requestDeleteProject(p1.id);assert.equal(h.get('project-delete-dialog').open,true);h.get('project-delete-cancel').fire('click');h.close();
});

test('project modal blocks send and context switches; an in-flight deletion is submitted only once',async()=>{
 let release;const f=fixture(),h=await boot({override:async(method,params)=>{if(method==='projects:delete')return new Promise(resolve=>{release=()=>resolve({deleted:true,projectId:p1.id,deletedThreadIds:[c1.id]});});return f.invoke(method,params);}});h.window.MydexLocal.requestDeleteProject(p1.id);await h.send();await h.window.MydexLocal.newConversation();await h.window.MydexLocal.selectProject(p2.path);assert.equal(count(h,'chat:send').length,0);assert.equal(count(h,'chat:deselect').length,0);assert.equal(count(h,'projects:select').length,1);h.get('project-delete-confirm').fire('click');await settle();h.get('project-delete-confirm').fire('click');h.get('project-delete-cancel').fire('click');assert.equal(h.get('project-delete-dialog').open,true);assert.equal(count(h,'projects:delete').length,1);release();await settle();h.close();
});

test('partial project cleanup reports exact warnings and retries the same ID without recreating its body',async()=>{
 const f=fixture({warning:true,last:true}),h=await boot({override:f.invoke});h.window.MydexLocal.requestDeleteProject(p1.id);h.get('project-delete-confirm').fire('click');await settle();assert.equal(h.context().threadId,null);assert.equal(h.messages().length,0);assert.equal(h.get('deletion-cleanup-panel').hidden,false);assert.match(h.get('deletion-cleanup-list').textContent,/잠긴 파일/);assert.match(h.get('deletion-cleanup-list').textContent,/본문 삭제 완료/);const retry=h.created.findLast(n=>n.textContent==='프로젝트 정리 다시 시도');retry.fire('click');assert.equal(h.get('project-delete-dialog').open,true);assert.match(h.get('project-delete-count').textContent,/이미 삭제/);assert.equal(h.document.activeElement,h.get('project-delete-cancel'));h.get('project-delete-confirm').fire('click');await settle();assert.equal(count(h,'projects:delete').length,2);assert.equal(count(h,'projects:delete')[1].params.projectId,p1.id);assert.equal(h.get('deletion-cleanup-panel').hidden,true);assert.equal(count(h,'chat:resume').length,1);h.close();
});

test('reopened metadata-only pending project cleanup remains accessible with no registered projects',async()=>{
 const f=fixture({pending:true}),h=await boot({restore:false,override:f.invoke});assert.equal(h.context().projects.length,0);assert.equal(h.get('deletion-cleanup-panel').hidden,false);assert.match(h.get('deletion-cleanup-list').textContent,/project-1/);const retry=h.created.findLast(n=>n.textContent==='프로젝트 정리 다시 시도');retry.fire('click');h.get('project-delete-dialog').fire('cancel');assert.equal(count(h,'projects:delete').length,0);retry.fire('click');h.get('project-delete-confirm').fire('click');await settle();assert.equal(count(h,'projects:delete')[0].params.projectId,p1.id);assert.equal(h.get('deletion-cleanup-panel').hidden,true);h.close();
});

test('project names use text nodes and dialog has an explicit description and cancel default',async()=>{
 const bad={...p1,name:'<img src=x onerror=fail> + 한글'};const h=await boot({restore:false,override:async method=>method==='projects:list'?{projects:[bad],selectedProjectId:p1.id,selectedThreadId:null}:undefined});h.window.MydexLocal.requestDeleteProject(p1.id);assert.equal(h.get('project-delete-name').textContent,bad.name);assert.match(html,/project-delete-dialog[^>]+aria-describedby="project-delete-description"/);assert.match(html,/id="project-delete-dialog" class="[^"]*chat-delete-dialog[^"]*"/);assert.match(html,/project-delete-cancel[^>]+autofocus/);h.close();
});
const settle=async()=>{for(let i=0;i<4;i++)await new Promise(resolve=>setImmediate(resolve));};
async function boot({settings={},override,restore=true,messages}={}){
  const document={},elements=new Map([...html.matchAll(/id="([^"]+)"/g)].map(match=>[match[1],new Element('div',document)])),created=[],calls=[],handlers=[],unload=[];
  const get=id=>elements.get(id)||created.find(node=>node.id===id),receive=event=>{for(const handler of handlers)handler(event);};
  document.documentElement=new Element('html',document);document.body=new Element('body',document);document.activeElement=document.body;document.getElementById=get;document.createElement=tag=>{const node=new Element(tag,document);created.push(node);return node;};document.createTextNode=value=>{const node=new Element('#text',document);node.textContent=value;return node;};document.addEventListener=()=>{};
  get('messages').append(get('empty-state'));get('settings-panel').append(new Element(),new Element());const editorHeader=new Element();editorHeader.append(get('file-path'),get('file-save'));get('file-editor').append(editorHeader);const actions=new Element();for(const id of ['chat-rename','chat-pin','chat-archive','chat-export','chat-fork','chat-compact'])actions.append(get(id));
  const chat={id:'thread-1',projectId:'project-1',title:'Saved synthetic chat',status:'idle',messages:messages||[{role:'user',text:'Existing synthetic question'},{role:'assistant',text:'Existing synthetic answer'}]},project={id:'project-1',path:'C:/workspace/test',name:'test'};
  let saved={baseUrl:'http://127.0.0.1:18080/v1',model:'local-qwen',apiKeyEnv:'TEST_LOCAL_KEY',workspace:project.path,timeoutMs:60000,contextWindow:32768,reasoningSupport:'strata',reasoningEffort:'default',protocol:'responses',localMcpServers:[{id:'local-mcp',command:'C:/local/node.exe',args:['synthetic.cjs'],enabled:true}],...settings};
  const bridge={onEvent(fn){handlers.push(fn);return()=>{};},async invoke(method,params){calls.push({method,params});if(override){const value=await override(method,params,receive);if(value!==undefined)return value;}if(method==='settings:get')return saved;if(method==='settings:save')return saved={...params};if(method==='projects:list')return {projects:[project],selectedProjectId:project.id,...(restore?{selectedThreadId:chat.id}:{})};if(method==='chats:list')return {chats:[chat]};if(method==='chat:resume')return {conversation:chat};if(method==='chat:start')return {thread:{id:'new-thread'}};if(method==='chat:send')return {turn:{id:'turn-1'}};return {};}};
  const window={mydex:bridge,innerWidth:1200,addEventListener(name,fn){if(name==='beforeunload')unload.push(fn);}},context=vm.createContext({window,document,URL,console,Map,Set,Promise,setTimeout,clearTimeout,FileReader:class{readAsDataURL(file){if(file.fail){this.onerror();return;}this.result=file.dataUrl||'data:image/png;base64,AAAA';this.onload();}},Event:class{constructor(type){this.type=type;}},navigator:{clipboard:{writeText:async()=>{}}},localStorage:{getItem(){return null;},setItem(){}}});
  for(const name of ['markdown.js','app.js','workbench.js'])vm.runInContext(fs.readFileSync(path.join(ui,name),'utf8'),context,{filename:name});await settle();
  const initialProject=window.MydexLocal.context().projects[0];
  if(initialProject)await window.MydexLocal.selectProject(initialProject.path);
  return {get,created,calls,event:receive,window,document,saved:()=>saved,context:()=>window.MydexLocal.context(),messages:()=>get('messages').children.filter(node=>node!==get('empty-state')),close(){for(const fn of unload)fn();},async choose(value){get('composer-reasoning').value=value;get('composer-reasoning').fire('change');await settle();},async send(value='Next synthetic request'){get('prompt').value=value;get('prompt').focus();get('chat-form').fire('submit');await settle();}};
}
