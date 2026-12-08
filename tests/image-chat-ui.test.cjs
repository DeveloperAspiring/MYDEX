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
  return {get,created,calls,event:receive,window,saved:()=>saved,context:()=>window.MydexLocal.context(),messages:()=>get('messages').children.filter(node=>node!==get('empty-state')),close(){for(const fn of unload)fn();},async choose(value){get('composer-reasoning').value=value;get('composer-reasoning').fire('change');await settle();},async send(value='Next synthetic request'){get('prompt').value=value;get('prompt').focus();get('chat-form').fire('submit');await settle();}};
}

const image=(id='image-1',extra={})=>({id,name:'한글 그림.png',mimeType:'image/png',bytes:100,width:10,height:10,previewDataUrl:'data:image/png;base64,AAAA',...extra});
const calls=(h,name)=>h.calls.filter(call=>call.method===name);
const choose=async h=>{h.get('image-choose').fire('click');await settle();};
const cards=h=>h.get('image-attachments').children;
const remove=async(h,index=0)=>{cards(h)[index].children.at(-1).fire('click');await settle();};
const file=(extra={})=>({name:'캡처.png',type:'image/png',size:100,...extra});
const paste=async(h,files)=>{let prevented=false;h.get('prompt').fire('paste',{clipboardData:{items:files.map(file=>({kind:'file',getAsFile:()=>file}))},preventDefault(){prevented=true;}});await settle();return prevented;};

test('image-only request sends IDs, keeps existing reasoning and stop/send behavior, and clears only after acknowledgment',async()=>{
 let release;const h=await boot({override:async method=>method==='attachments:choose'?{attachments:[image()],canceled:false}:method==='chat:send'?new Promise(resolve=>{release=()=>resolve({turn:{id:'image-turn'}});}):undefined});
 assert.equal(h.get('send-button').disabled,true);await choose(h);assert.equal(cards(h).length,1);assert.equal(h.get('send-button').disabled,false);assert.match(h.get('image-hint').textContent,/1\/4/);
 await h.send('');assert.equal(calls(h,'chat:send').length,1);const params=calls(h,'chat:send')[0].params;assert.deepEqual(JSON.parse(JSON.stringify(params)),{threadId:'thread-1',text:'',imageIds:['image-1']});assert.equal(cards(h).length,1);assert.equal(h.get('image-choose').disabled,true);assert.equal(h.get('stop-button').hidden,false);assert.equal(h.get('composer-reasoning').disabled,true);
 release();await settle();assert.equal(cards(h).length,0);assert.equal(h.messages().at(-1).children.at(-1).className,'message-images');h.event({type:'notification',method:'turn/completed',params:{threadId:'thread-1',turn:{id:'image-turn',status:'completed'}}});assert.equal(h.get('send-button').hidden,false);assert.equal(h.get('composer-reasoning').disabled,false);h.close();
});

test('failed send preserves text and image draft for retry without a duplicated optimistic bubble',async()=>{
 const h=await boot({override:async method=>{if(method==='attachments:choose')return {attachments:[image()]};if(method==='chat:send')throw Error('합성 전송 실패');}});await choose(h);await h.send('보존할 요청');assert.equal(h.get('prompt').value,'보존할 요청');assert.equal(cards(h).length,1);assert.equal(h.messages().filter(node=>node.className==='message message--user').length,1);assert.equal(h.get('image-choose').disabled,false);assert.match(h.get('conversation-status').textContent,/전송 실패/);h.close();
});

test('picker cancel keeps draft and individual remove restores empty send state',async()=>{
 let canceled=false;const h=await boot({override:async method=>method==='attachments:choose'?{attachments:canceled?[]:[image()],canceled}:undefined});await choose(h);canceled=true;h.get('prompt').value='초안';await choose(h);assert.equal(cards(h).length,1);assert.equal(h.get('prompt').value,'초안');await remove(h);assert.equal(cards(h).length,0);h.get('prompt').value='';h.get('prompt').fire('input');assert.equal(h.get('send-button').disabled,true);h.close();
});

test('pending picker blocks duplicate pickers, sends, switching and reasoning saves',async()=>{
 let release;const h=await boot({override:async method=>method==='attachments:choose'?new Promise(resolve=>{release=resolve;}):undefined});h.get('prompt').value='초안';await choose(h);await choose(h);await h.send();h.window.MydexLocal.newConversation();h.window.MydexLocal.selectProject('C:/workspace/other');h.window.MydexLocal.openConversation('other');await h.choose('high');assert.equal(calls(h,'attachments:choose').length,1);assert.equal(calls(h,'chat:send').length,0);assert.equal(calls(h,'chat:deselect').length,0);assert.equal(calls(h,'projects:select').length,1);assert.equal(calls(h,'settings:save').length,0);assert.equal(h.get('new-chat-button').disabled,true);assert.match(h.get('image-status').textContent,/준비/);assert.equal(h.context().busy,true);release({attachments:[image()]});await settle();assert.equal(cards(h).length,1);assert.equal(h.get('new-chat-button').disabled,false);h.close();
});

test('paste and drop import binary image data without passing native paths to the model',async()=>{
 let index=0;const h=await boot({override:async(method,params)=>method==='attachments:import'?{attachments:params.images.map(item=>image('import-'+(++index),{name:item.name}))}:undefined});assert.equal(await paste(h,[file({path:'C:/secret/image.png'})]),true);assert.equal(cards(h).length,1);h.get('chat-form').fire('drop',{dataTransfer:{files:[file({name:'두번째.webp',type:'image/webp'})]}});await settle();assert.equal(cards(h).length,2);const params=calls(h,'attachments:import')[0].params;assert.deepEqual(Object.keys(params.images[0]).sort(),['dataUrl','name']);await h.send('분석');assert.equal(JSON.stringify(calls(h,'chat:send')[0].params).includes('secret'),false);assert.deepEqual(Array.from(calls(h,'chat:send')[0].params.imageIds),['import-1','import-2']);h.close();
});

for(const [label,bad,pattern] of [['unsupported',file({type:'image/svg+xml'}),/PNG, JPEG, WebP/],['oversized',file({size:2*1024*1024+1}),/2 MiB/],['empty',file({size:0}),/2 MiB/],['unreadable',file({fail:true}),/읽지 못/]])test(label+' paste reports Korean error and keeps previous valid draft',async()=>{
 const h=await boot({override:async method=>method==='attachments:choose'?{attachments:[image()]}:undefined});await choose(h);await paste(h,[bad]);assert.equal(cards(h).length,1);assert.match(h.get('image-status').textContent,pattern);assert.equal(calls(h,'attachments:import').length,0);assert.equal(h.get('image-choose').disabled,false);h.close();
});

test('four-image limit blocks overflow, keeps existing cards, and permits removal',async()=>{
 const h=await boot({override:async method=>method==='attachments:choose'?{attachments:[image('a'),image('b'),image('c'),image('d')]}:undefined});await choose(h);assert.equal(cards(h).length,4);assert.equal(h.get('image-choose').disabled,true);await paste(h,[file()]);assert.match(h.get('image-status').textContent,/최대 4개/);assert.equal(calls(h,'attachments:import').length,0);await remove(h);assert.equal(cards(h).length,3);assert.equal(h.get('image-choose').disabled,false);h.close();
});

test('unsafe preview and filename markup never enter HTML or an image source',async()=>{
 const h=await boot({override:async method=>method==='attachments:choose'?{attachments:[image('unsafe',{name:'<img onerror=alert(1)>',previewDataUrl:'file:///C:/secret.png'})]}:undefined});await choose(h);assert.equal(cards(h).length,0);assert.match(h.get('image-status').textContent,/미리보기/);assert.equal(h.created.some(node=>node.src?.startsWith('file:')),false);h.close();
});

test('new chat and project changes discard prior image drafts',async()=>{
 const h=await boot({override:async method=>method==='attachments:choose'?{attachments:[image()]}:undefined});await choose(h);await h.window.MydexLocal.newConversation();assert.equal(cards(h).length,0);await choose(h);await h.window.MydexLocal.selectProject('C:/workspace/other');assert.equal(cards(h).length,0);h.close();
});

test('history reopens thumbnails, missing or malformed metadata remains a placeholder, and unsafe previews are rejected',async()=>{
 const name='<script>합성 이름</script>';const h=await boot({messages:[{role:'user',text:'설명',attachments:[image('ok',{name,previewDataUrl:undefined}),image('unsafe',{previewDataUrl:undefined}),image('missing',{previewDataUrl:undefined}),{name:'손상된 첨부'}]}],override:async(method,params)=>{if(method==='attachments:preview'){if(params.id==='missing')throw Error('missing');return image(params.id,{name,...(params.id==='unsafe'?{previewDataUrl:'data:image/svg+xml;base64,AAAA'}:{})});}}});const list=h.messages()[0].children.at(-1);assert.equal(list.children.length,4);assert.equal(calls(h,'attachments:preview').length,3);assert.match(list.textContent,/<script>합성 이름<\/script>/);assert.equal(list.children[0].children[0].children[0].tagName,'img');assert.equal(list.children[1].children[0].children[0].tagName,'span');assert.equal(list.children[2].children[0].children[0].tagName,'span');assert.equal(list.children[3].children[0].children[0].tagName,'span');h.close();
});

test('delayed previews and picker results cannot repaint a newer context or a destroyed view',async()=>{
 let preview,chooseRelease,changed=false;const h=await boot({messages:[{role:'user',text:'기록',attachments:[image('past',{previewDataUrl:undefined})]}],override:async method=>method==='attachments:preview'?new Promise(resolve=>{preview=resolve;}):method==='attachments:choose'?new Promise(resolve=>{chooseRelease=resolve;}):method==='projects:list'&&changed?{projects:[{id:'other',path:'C:/workspace/other',name:'other'}],selectedProjectId:'other'}:undefined});const oldPreview=h.messages()[0].children.at(-1).children[0].children[0];await choose(h);changed=true;h.event({type:'history-changed'});await settle();chooseRelease({attachments:[image('late')]});preview(image('past'));await settle();assert.equal(cards(h).length,0);assert.equal(oldPreview.children[0].tagName,'span');assert.equal(h.get('image-choose').disabled,false);h.close();
});

test('attachments stay locked during agent, terminal, running and pending stop work',async()=>{
 const h=await boot({override:async method=>method==='attachments:choose'?{attachments:[image()]}:undefined});await choose(h);for(const event of [{type:'agents-status',active:1},{type:'terminal-status',running:true}]){h.event(event);assert.equal(h.get('image-choose').disabled,true);const removeButton=cards(h)[0].children.at(-1);assert.equal(removeButton.disabled,true);removeButton.fire('click');assert.equal(cards(h).length,1);h.event(event.type==='agents-status'?{type:'agents-status',active:0}:{type:'terminal-status',running:false});}await h.send('request');assert.equal(h.get('image-choose').disabled,true);h.close();
});


test('image draft and picker pending are included in workflow activity dirty and busy signals',async()=>{
 let pending=false,release;const h=await boot({override:async method=>method==='attachments:choose'?(pending?new Promise(resolve=>{release=resolve;}):{attachments:[image()]}):undefined});await choose(h);await new Promise(resolve=>setTimeout(resolve,130));let activity=calls(h,'ui:activity').at(-1).params;assert.equal(activity.dirty,true);assert.equal(activity.busy,true);assert.equal(h.context().imageDraft,true);await remove(h);await new Promise(resolve=>setTimeout(resolve,130));activity=calls(h,'ui:activity').at(-1).params;assert.equal(activity.dirty,false);pending=true;await choose(h);await new Promise(resolve=>setTimeout(resolve,130));activity=calls(h,'ui:activity').at(-1).params;assert.equal(activity.dirty,false);assert.equal(activity.busy,true);release({canceled:true,attachments:[]});await settle();h.close();
});

test('typed followup during pending send is preserved after successful acknowledgment',async()=>{
 let release;const h=await boot({override:async method=>method==='chat:send'?new Promise(resolve=>{release=resolve;}):undefined});await h.send('원래 요청');h.get('prompt').value='다음에 보낼 요청';release({turn:{id:'turn-1'}});await settle();assert.equal(h.get('prompt').value,'다음에 보낼 요청');h.close();
});

test('picker errors and malformed metadata preserve previous attachments and unlock input actions',async()=>{
 let count=0;const h=await boot({override:async method=>{if(method==='attachments:choose'){count++;if(count===1)return {attachments:[image()]};if(count===2)throw Error('합성 선택 실패');return {attachments:[image('broken',{bytes:NaN})]};}}});await choose(h);await choose(h);assert.equal(cards(h).length,1);assert.match(h.get('image-status').textContent,/합성 선택 실패/);await choose(h);assert.equal(cards(h).length,1);assert.match(h.get('image-status').textContent,/미리보기/);assert.equal(h.get('image-choose').disabled,false);h.close();
});

test('paste without file content keeps ordinary text paste behavior',async()=>{
 const h=await boot();assert.equal(await paste(h,[]),false);assert.equal(calls(h,'attachments:import').length,0);h.close();
});

test('attachment UI retains accessibility labels and styles refer to theme tokens',()=>{
 const css=fs.readFileSync(path.join(ui,'styles.css'),'utf8');assert.match(html,/id="image-choose"[^>]*type="button"[^>]*aria-label="이미지 첨부"/);assert.match(html,/id="image-status"[^>]*role="status"[^>]*aria-live="polite"/);assert.match(html,/aria-describedby="image-hint image-status"/);assert.match(css,/\.image-remove:focus-visible/);assert.match(css,/\.image-preview img\{[^}]*object-fit:contain/);assert.match(css,/@media\(max-width:620px\)/);assert.match(css,/\.image-card\{[^}]*background:var\(--bg\)/);
});


test('early terminal notification cannot resubmit image draft while native send acknowledgment is pending',async()=>{
 let release;const h=await boot({override:async(method,params,event)=>{if(method==='attachments:choose')return {attachments:[image()]};if(method==='chat:send'){event({type:'notification',method:'turn/started',params:{threadId:'thread-1',turn:{id:'early-turn'}}});event({type:'notification',method:'turn/completed',params:{threadId:'thread-1',turn:{id:'early-turn',status:'completed'}}});return new Promise(resolve=>{release=resolve;});}}});await choose(h);await h.send('원래 이미지 요청');assert.equal(h.get('send-button').disabled,true);assert.equal(h.get('image-choose').disabled,true);assert.equal(cards(h).length,1);h.get('chat-form').fire('submit');await settle();assert.equal(calls(h,'chat:send').length,1);release({turn:{id:'early-turn',status:'completed'}});await settle();assert.equal(cards(h).length,0);assert.equal(h.get('send-button').hidden,false);assert.equal(h.get('stop-button').hidden,true);assert.equal(h.get('image-choose').disabled,false);h.close();
});
