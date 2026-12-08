'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { atomicWrite } = require('./settings.cjs');
const { validateMetadataList } = require('./chat-attachments.cjs');

const CHAT_STATUSES = new Set(['idle', 'running', 'interrupted', 'error']);
const MESSAGE_STATUSES = new Set(['pending', 'streaming', 'completed', 'interrupted', 'error']);
const ROLES = new Set(['user', 'assistant', 'tool', 'system']);
const MCP_STATUSES = new Set(['inProgress','completed','failed','interrupted']);
const MCP_FIELDS = new Set(['type','id','server','tool','status','durationMs','isError']);
const identifier = value => typeof value==='string' && /^[A-Za-z0-9_.-]{1,200}$/.test(value);
const toolName = value => typeof value==='string' && /^[A-Za-z_][A-Za-z0-9_.-]{0,127}$/.test(value);
const messageStatus = status => ({inProgress:'pending',completed:'completed',failed:'error',interrupted:'interrupted'})[status];
function validateToolMeta(value,itemId){
  if(!value||typeof value!=='object'||Array.isArray(value)||Object.keys(value).some(key=>!MCP_FIELDS.has(key))||value.type!=='mcpToolCall'||!identifier(value.id)||value.id!==itemId||!MCP_STATUSES.has(value.status))throw Error('MCP 도구 저장 정보가 올바르지 않습니다.');
  if(value.server!==undefined&&!toolName(value.server)||value.tool!==undefined&&!toolName(value.tool)||value.durationMs!==undefined&&(!Number.isFinite(value.durationMs)||value.durationMs<0||value.durationMs>86400000)||value.isError!==undefined&&(value.isError!==true||value.status!=='failed'))throw Error('MCP 도구 저장 필드가 올바르지 않습니다.');
}
function interruptMessage(message){
  message.status='interrupted';
  if(message.toolMeta?.status==='inProgress')message.toolMeta.status='interrupted';
}
const clone = value => JSON.parse(JSON.stringify(value));
const now = () => new Date().toISOString();
const validId = value => typeof value === 'string' && value.length > 0 && value.length <= 200 && !/[\u0000-\u001f]/.test(value);
const label = text => Array.from(String(text).trim().replace(/\s+/g, ' ')).slice(0, 64).join('') || '새 대화';
const directoryAvailable = value => { try { return typeof value==='string'&&fs.statSync(value).isDirectory(); } catch { return false; } };

function canonicalProject(value) {
  if (typeof value !== 'string' || !path.isAbsolute(value)) throw Error('기존 프로젝트의 절대 경로를 선택하세요.');
  let actual;try{actual=fs.realpathSync.native(path.resolve(value));}catch{throw Error('프로젝트 폴더를 찾을 수 없습니다. 다시 연결하세요.');}
  if (!fs.statSync(actual).isDirectory()) throw Error('프로젝트 폴더를 찾을 수 없습니다.');
  return actual;
}
const pathKey = value => process.platform === 'win32' ? path.resolve(value).toLowerCase() : path.resolve(value);
const projectPathHash = value => {let actual=path.resolve(value);try{actual=fs.realpathSync.native(actual);}catch{}return crypto.createHash('sha256').update(pathKey(actual)).digest('hex');};

class ConversationStore {
  constructor(dataRoot, { write = atomicWrite } = {}) { this.file = path.join(dataRoot, 'conversations.json'); this.write = write; this.data = null; }

  load() {
    if (this.data) return this.data;
    if (!fs.existsSync(this.file)) { this.data = { version: 1, selectedProjectId: null, projects: [], chats: [] }; return this.data; }
    let data;
    try {
      if (fs.statSync(this.file).size > 64*1024*1024) throw Error('저장소 크기 제한을 초과했습니다.');
      data = JSON.parse(fs.readFileSync(this.file, 'utf8')); this.validate(data);
    } catch (error) { throw Error('대화 저장소를 읽을 수 없습니다. 기존 파일을 덮어쓰지 않았습니다: '+error.message); }
    const recovered = clone(data); let changed = false;
    for (const chat of recovered.chats) {
      if (chat.status === 'running') { chat.status = 'interrupted'; chat.updatedAt = now(); changed = true; }
      for (const message of chat.messages) if (message.status === 'pending' || message.status === 'streaming') { interruptMessage(message); changed = true; }
    }
    if (changed) this._commit(recovered); else this.data = data;
    return this.data;
  }

  validate(data) {
    if (!data || data.version !== 1 || !Array.isArray(data.projects) || !Array.isArray(data.chats) || (data.selectedProjectId !== null && !validId(data.selectedProjectId))) throw Error('지원하지 않는 저장 형식입니다.');
    const projects = new Set(), threads = new Set(), projectPaths = new Set();
    for (const p of data.projects) {
      if (!p || !validId(p.id) || projects.has(p.id) || typeof p.path !== 'string' || !path.isAbsolute(p.path) || typeof p.name !== 'string' || typeof p.updatedAt !== 'string' || (p.lastThreadId !== null && !validId(p.lastThreadId))) throw Error('프로젝트 정보가 손상되었습니다.');
      const key = pathKey(p.path); if (projectPaths.has(key)) throw Error('프로젝트 경로가 중복됩니다.');
      projects.add(p.id); projectPaths.add(key);
    }
    for (const c of data.chats) {
      if(c?.nativeHistoryMode!==undefined&&!['legacy','paginated'].includes(c.nativeHistoryMode))throw Error('대화 저장 방식이 올바르지 않습니다.');
      if (!c || !validId(c.id) || threads.has(c.id) || !projects.has(c.projectId) || typeof c.title !== 'string' || c.title.length > 256 || typeof c.updatedAt !== 'string' || !CHAT_STATUSES.has(c.status) || !Array.isArray(c.messages)) throw Error('대화 정보가 손상되었습니다.');
      for(const key of ['archived','pinned','titleEdited'])if(c[key]!==undefined&&typeof c[key]!=='boolean')throw Error('대화 분류 정보가 손상되었습니다.');
      const ids = new Set();
      for (const m of c.messages) {
        if (!m || !validId(m.id) || ids.has(m.id) || !ROLES.has(m.role) || typeof m.text !== 'string' || m.text.length > 2000000 || typeof m.createdAt !== 'string' || !MESSAGE_STATUSES.has(m.status) || (m.turnId !== undefined && !validId(m.turnId))) throw Error('대화 메시지가 손상되었습니다.');
        if(m.toolMeta!==undefined){validateToolMeta(m.toolMeta,m.itemId);if(m.role!=='tool'||m.status!==messageStatus(m.toolMeta.status))throw Error('MCP 도구 저장 상태가 일치하지 않습니다.');}
        if(m.reviewEvent!==undefined&&(!m.reviewEvent||m.reviewEvent.type!=='review'||!['entered','exited','failed'].includes(m.reviewEvent.phase)||typeof m.reviewEvent.target!=='string'||m.reviewEvent.target.length>20000||m.role!==(m.reviewEvent.phase==='exited'?'assistant':'system')))throw Error('코드 리뷰 기록이 손상되었습니다.');
        if(m.attachments!==undefined){validateMetadataList(m.attachments);if(m.role!=='user')throw Error('사용자 메시지만 이미지 첨부를 저장할 수 있습니다.');}
        ids.add(m.id);
      }
      threads.add(c.id);
    }
    if (data.selectedProjectId !== null && !projects.has(data.selectedProjectId)) throw Error('선택한 프로젝트가 없습니다.');
    const removedProjects=new Set();
    if(data.deletedProjects!==undefined){
      if(!Array.isArray(data.deletedProjects))throw Error('프로젝트 삭제 기록이 손상되었습니다.');
      for(const p of data.deletedProjects){if(!p||Object.keys(p).some(k=>!['projectId','pathHash','workflowIds','cleanupPending'].includes(k))||!validId(p.projectId)||projects.has(p.projectId)||removedProjects.has(p.projectId)||!/^([a-f0-9]{64})$/.test(p.pathHash)||typeof p.cleanupPending!=='boolean'||!Array.isArray(p.workflowIds)||new Set(p.workflowIds).size!==p.workflowIds.length||p.workflowIds.some(id=>typeof id!=='string'||!/^[a-zA-Z0-9-]{1,100}$/.test(id)))throw Error('프로젝트 삭제 기록이 손상되었습니다.');removedProjects.add(p.projectId);}
    }
    if(data.deletedChats!==undefined){
      if(!Array.isArray(data.deletedChats))throw Error('삭제 기록이 손상되었습니다.');
      const deleted=new Set();for(const c of data.deletedChats){if(!c||Object.keys(c).some(k=>!['threadId','projectId','imageIds','cleanupPending'].includes(k))||!validId(c.threadId)||!projects.has(c.projectId)&&!removedProjects.has(c.projectId)||threads.has(c.threadId)||deleted.has(c.threadId)||typeof c.cleanupPending!=='boolean'||!Array.isArray(c.imageIds)||new Set(c.imageIds).size!==c.imageIds.length||c.imageIds.some(id=>typeof id!=='string'||!/^img-[a-f0-9]{64}$/.test(id)))throw Error('삭제 기록이 손상되었습니다.');deleted.add(c.threadId);}
    }
    for (const p of data.projects) if (p.lastThreadId !== null && !data.chats.some(c => c.id === p.lastThreadId && c.projectId === p.id)) throw Error('선택한 대화가 없습니다.');
  }

  _commit(next) {
    this.validate(next);
    const serialized=JSON.stringify(next,null,2);
    if(Buffer.byteLength(serialized,'utf8')>64*1024*1024)throw Error('대화 저장소의 64MB 크기 제한을 초과했습니다. 기존 저장 내용을 유지했습니다.');
    try { this.write(this.file, serialized); }
    catch (error) { throw Error('대화를 저장하지 못했습니다: '+error.message); }
    this.data = next;
  }
  mutate(fn) { const next = clone(this.load()); const result = fn(next); this._commit(next); return clone(result === undefined ? null : result); }
  project(id) { const p = this.load().projects.find(p => p.id === id); if (!p) throw Error('알 수 없는 프로젝트입니다.'); return clone(p); }
  projectAvailable(id) { const p=this.project(id);return directoryAvailable(p.path); }
  chat(id) { const c = this.load().chats.find(c => c.id === id); if (!c) throw Error('이 앱에 저장된 대화만 열 수 있습니다.'); return clone(c); }
  hasChat(id) { return this.load().chats.some(c => c.id === id); }
  deletedChat(id){const record=this.load().deletedChats?.find(c=>c.threadId===id);return record?clone(record):null;}
  deleteChat(id){
    const previous=this.deletedChat(id);if(previous)return previous;
    const chat=this.chat(id);if(chat.status==='running'||chat.messages.some(m=>['pending','streaming'].includes(m.status)))throw Error('진행 중인 대화는 삭제할 수 없습니다.');
    return this.mutate(d=>{const record={threadId:id,projectId:chat.projectId,imageIds:[...new Set(chat.messages.flatMap(m=>(m.attachments??[]).map(a=>a.id)))],cleanupPending:true};d.chats=d.chats.filter(c=>c.id!==id);const p=d.projects.find(p=>p.id===chat.projectId);if(p.lastThreadId===id)p.lastThreadId=null;(d.deletedChats??=[]).push(record);return record;});
  }
  completeDeletion(id){return this.mutate(d=>{const record=d.deletedChats?.find(c=>c.threadId===id);if(!record)throw Error('삭제 기록이 없습니다.');record.cleanupPending=false;record.imageIds=[];return record;});}
  selectedProject() { const d = this.load(); return d.selectedProjectId ? this.project(d.selectedProjectId) : null; }
  deletedProject(id){const p=this.load().deletedProjects?.find(p=>p.projectId===id);return p?clone(p):null;}
  deletedWorkflow(id){return (this.load().deletedProjects??[]).some(p=>p.workflowIds.includes(id));}
  isWorkspaceDeleted(directory){const d=this.load(),hash=projectPathHash(directory);return !d.projects.some(p=>projectPathHash(p.path)===hash)&&(d.deletedProjects??[]).some(p=>p.pathHash===hash);}
  isSameProjectPath(a,b){return projectPathHash(a)===projectPathHash(b);}
  deleteProject(id,{workflowIds=[]}={}){
    const previous=this.deletedProject(id);if(previous)return previous;
    const project=this.project(id),chats=this.load().chats.filter(c=>c.projectId===id);
    if(chats.some(c=>c.status==='running'||c.messages.some(m=>['pending','streaming'].includes(m.status))))throw Error('진행 중인 프로젝트는 삭제할 수 없습니다.');
    return this.mutate(d=>{
      const record={projectId:id,pathHash:projectPathHash(project.path),workflowIds:[...workflowIds],cleanupPending:true};
      for(const chat of chats)(d.deletedChats??=[]).push({threadId:chat.id,projectId:id,imageIds:[...new Set(chat.messages.flatMap(m=>(m.attachments??[]).map(a=>a.id)))],cleanupPending:true});
      d.chats=d.chats.filter(c=>c.projectId!==id);d.projects=d.projects.filter(p=>p.id!==id);
      if(d.selectedProjectId===id)d.selectedProjectId=null;(d.deletedProjects??=[]).push(record);return record;
    });
  }
  completeProjectDeletion(id){return this.mutate(d=>{const p=d.deletedProjects?.find(p=>p.projectId===id);if(!p)throw Error('프로젝트 삭제 기록이 없습니다.');p.cleanupPending=false;p.workflowIds=[];return p;});}

  ensureProject(directory) {
    const actual = canonicalProject(directory), key = pathKey(actual);
    const existing = this.load().projects.find(p => pathKey(p.path) === key);
    if (existing) return clone(existing);
    return this.mutate(d => {
      const p = { id: crypto.randomUUID(), name: path.basename(actual) || actual, path: actual, updatedAt: now(), lastThreadId: null };
      d.projects.push(p); if (!d.selectedProjectId) d.selectedProjectId = p.id; return p;
    });
  }
  relinkProject(id,directory) {
    const actual=canonicalProject(directory),project=this.project(id);
    const duplicate=this.load().projects.find(p=>p.id!==id&&projectPathHash(p.path)===projectPathHash(actual));
    if(duplicate)throw Error('이 폴더는 이미 다른 프로젝트에 연결되어 있습니다.');
    return this.mutate(d=>{const value=d.projects.find(p=>p.id===id);value.path=actual;value.name=path.basename(actual)||actual;value.updatedAt=now();return value;});
  }
  restoreProjectPath(id,previousPath) {
    if(typeof previousPath!=='string'||!path.isAbsolute(previousPath))throw Error('프로젝트 이전 경로를 확인할 수 없습니다.');
    return this.mutate(d=>{const value=d.projects.find(p=>p.id===id);if(!value)throw Error('알 수 없는 프로젝트입니다.');value.path=previousPath;value.name=path.basename(previousPath)||previousPath;value.updatedAt=now();return value;});
  }
  selectProject(id) { this.project(id); return this.mutate(d => { d.selectedProjectId = id; return d.projects.find(p => p.id === id); }); }
  listProjects() {
    const d=this.load(),selected=d.projects.find(p=>p.id===d.selectedProjectId),pendingDeletions=(d.deletedChats??[]).filter(c=>c.cleanupPending===true).map(({threadId,projectId})=>({threadId,projectId})),pendingProjectDeletions=(d.deletedProjects??[]).filter(p=>p.cleanupPending===true).map(({projectId})=>({projectId}));
    return {projects:d.projects.map(({id,name,path,updatedAt})=>({id,name,path,updatedAt,available:directoryAvailable(path),chatCount:d.chats.filter(c=>c.projectId===id).length})).sort((a,b)=>b.updatedAt.localeCompare(a.updatedAt)),selectedProjectId:d.selectedProjectId,selectedThreadId:selected?.lastThreadId||null,...(pendingDeletions.length?{pendingDeletions}:{}),...(pendingProjectDeletions.length?{pendingProjectDeletions}:{})};
  }
  recentChats({includeArchived=false}={}) {
    if(typeof includeArchived!=='boolean')throw Error('보관 대화 표시 옵션이 올바르지 않습니다.');
    const d=this.load(),projects=new Map(d.projects.map(p=>[p.id,p]));
    return {chats:d.chats.filter(c=>includeArchived||!c.archived).map(c=>({id:c.id,projectId:c.projectId,projectName:projects.get(c.projectId)?.name??'',title:c.title,updatedAt:c.updatedAt,status:c.status,archived:!!c.archived,pinned:!!c.pinned})).sort((a,b)=>Number(b.pinned)-Number(a.pinned)||b.updatedAt.localeCompare(a.updatedAt)||a.id.localeCompare(b.id))};
  }
  chatDetails(id) { const conversation=this.chat(id),project=this.project(conversation.projectId);return {conversation,project:{id:project.id,name:project.name,path:project.path,available:this.projectAvailable(project.id)}}; }
  listChats(projectId,{includeArchived=false}={}) { if(typeof includeArchived!=='boolean')throw Error('보관 대화 표시 옵션이 올바르지 않습니다.');const p = this.project(projectId);const chats=this.load().chats.filter(c => c.projectId === projectId&&(includeArchived||!c.archived)).map(({ id, projectId,title, updatedAt, status,archived,pinned,nativeHistoryMode }) => ({ id, projectId,title, updatedAt, status,archived:!!archived,pinned:!!pinned,nativeHistoryMode:nativeHistoryMode??'legacy' })).sort((a,b) => Number(b.pinned)-Number(a.pinned)||b.updatedAt.localeCompare(a.updatedAt)||a.id.localeCompare(b.id));return {chats,selectedThreadId:chats.some(c=>c.id===p.lastThreadId)?p.lastThreadId:null}; }
  deselect() { const p = this.selectedProject(); if (!p) return null; return this.mutate(d => { d.projects.find(x => x.id === p.id).lastThreadId = null; return null; }); }
  selectChat(id) { const c = this.chat(id); return this.mutate(d => { d.selectedProjectId = c.projectId; d.projects.find(p => p.id === c.projectId).lastThreadId = id;const selected=d.chats.find(x => x.id === id);if(selected.archived)selected.archived=false;return selected; }); }
  createChat(id, projectId, metadata={}) {
    if (!validId(id) || this.hasChat(id)||this.deletedChat(id)) throw Error('대화 ID가 올바르지 않거나 이미 존재합니다.'); this.project(projectId);
    return this.mutate(d => { const stamp = now(), c = { id, projectId, title: '새 대화', createdAt: stamp, updatedAt: stamp, status: 'idle', messages: [],archived:false,pinned:false,...(metadata.nativeHistoryMode?{nativeHistoryMode:metadata.nativeHistoryMode}:{}) }; d.chats.push(c); d.selectedProjectId = projectId; const p = d.projects.find(p => p.id === projectId); p.lastThreadId = id; p.updatedAt = stamp; return c; });
  }
  beginTurn(id, text, attachments=[], {select=true}={}) {
    validateMetadataList(attachments);
    if (typeof text !== 'string' || !text.trim()&&!attachments.length || text.length > 1000000) throw Error('메시지 길이를 확인하세요.'); this.chat(id);
    return this.mutate(d => { const c = d.chats.find(c => c.id === id), stamp = now(); if (!c.titleEdited&&c.messages.every(m => m.role !== 'user')) c.title = label(text||attachments[0]?.name); const m = { id: crypto.randomUUID(), role: 'user', text, createdAt: stamp, status: 'pending',...(attachments.length?{attachments:clone(attachments)}:{}) }; c.messages.push(m);c.archived=false;c.status = 'running'; c.updatedAt = stamp; const p = d.projects.find(p => p.id === c.projectId); if(select){p.lastThreadId=id;d.selectedProjectId=c.projectId;}p.updatedAt=stamp;return m; });
  }
  renameChat(id,title){this.chat(id);if(typeof title!=='string')throw Error('대화 제목을 입력하세요.');const clean=title.trim().replace(/\s+/g,' ');if(!clean||Array.from(clean).length>128||/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(clean))throw Error('대화 제목은 1~128자의 일반 텍스트여야 합니다.');return this.mutate(d=>{const c=d.chats.find(c=>c.id===id);c.title=clean;c.titleEdited=true;c.updatedAt=now();return c;});}
  archiveChat(id,archived){this.chat(id);if(typeof archived!=='boolean')throw Error('보관 상태는 true 또는 false여야 합니다.');return this.mutate(d=>{const c=d.chats.find(c=>c.id===id);c.archived=archived;c.updatedAt=now();const p=d.projects.find(p=>p.id===c.projectId);if(archived&&p.lastThreadId===id)p.lastThreadId=null;return c;});}
  pinChat(id,pinned){this.chat(id);if(typeof pinned!=='boolean')throw Error('고정 상태는 true 또는 false여야 합니다.');return this.mutate(d=>{const c=d.chats.find(c=>c.id===id);c.pinned=pinned;c.updatedAt=now();return c;});}
  searchChats({query,projectId}={}){
    if(typeof query!=='string'||query.length>200)throw Error('검색어는 200자 이하의 텍스트여야 합니다.');const q=query.trim().toLowerCase();if(!q)return {chats:[],truncated:false};if(projectId!==undefined)this.project(projectId);
    const data=this.load(),found=[];let scanned=0,truncated=false;
    for(const c of data.chats){if(projectId!==undefined&&c.projectId!==projectId)continue;const p=data.projects.find(p=>p.id===c.projectId),texts=[c.title,p.name,p.path,...c.messages.map(m=>m.text)];let snippet='';
      for(const text of texts){scanned+=text.length;if(scanned>8*1024*1024){truncated=true;break;}const index=text.toLowerCase().indexOf(q);if(index>=0){snippet=text.slice(Math.max(0,index-50),index+150).replace(/\s+/g,' ');break;}}
      if(snippet)found.push({id:c.id,projectId:c.projectId,projectName:p.name,title:c.title,updatedAt:c.updatedAt,status:c.status,pinned:!!c.pinned,archived:!!c.archived,snippet});
      if(found.length>=100||truncated){truncated=true;break;}
    }
    return {chats:found.sort((a,b)=>Number(b.pinned)-Number(a.pinned)||b.updatedAt.localeCompare(a.updatedAt)),truncated};
  }
  exportChat(id,format){
    const c=this.chat(id),p=this.project(c.projectId);if(!['json','md'].includes(format))throw Error('내보내기 형식은 json 또는 md여야 합니다.');
    const slug=Array.from(c.title.replace(/[<>:"/\\|?*\u0000-\u001f\u007f]/g,'_').replace(/[. ]+$/,'')).slice(0,70).join('')||'conversation',suffix=crypto.createHash('sha256').update(c.id).digest('hex').slice(0,10);
    const filename=`chat-${slug}-${suffix}.${format}`;
    if(format==='json')return {format,filename,content:JSON.stringify({version:1,exportedAt:now(),project:{id:p.id,name:p.name,path:p.path},conversation:c},null,2)};
    const heading=value=>String(value).replace(/[\\`*_{}\[\]<>#|]/g,'\\$&').replace(/[\r\n]/g,' '),roles={user:'사용자',assistant:'Mydex',tool:'도구',system:'시스템'};
    const lines=[`# ${heading(c.title)}`,'',`프로젝트: ${heading(p.name)}`,`대화 ID: ${heading(c.id)}`,''];
    for(const m of c.messages){lines.push(`## ${roles[m.role]??m.role}`,'',m.text,'');for(const a of m.attachments??[])lines.push(`이미지 첨부: ${heading(a.name)} (${a.mimeType}, ${a.width}×${a.height}, ${a.bytes} bytes, ID: ${a.id})`,'');}
    return {format,filename,content:lines.join('\n')};
  }
  markStarted(id, turnId) { if (!validId(turnId)) return; this.chat(id); return this.mutate(d => { const c = d.chats.find(c => c.id === id); c.status = 'running'; const user = [...c.messages].reverse().find(m => m.role === 'user' && m.status === 'pending'); if (user) { user.turnId = turnId; user.status = 'completed'; } return c; }); }
  assistant(id, { itemId, turnId, text, append = false, completed = false }) {
    if (!validId(itemId) || (turnId !== undefined && !validId(turnId)) || typeof text !== 'string') return; this.chat(id);
    return this.mutate(d => { const c = d.chats.find(c => c.id === id); let m = c.messages.find(m => m.role === 'assistant' && m.itemId === itemId); if (!m) { m = { id: crypto.randomUUID(), itemId, role: 'assistant', text: '', createdAt: now(), status: 'streaming', ...(turnId ? { turnId } : {}) }; c.messages.push(m); } m.text = append ? m.text+text : text; if (m.text.length > 2000000) throw Error('응답 저장 크기 제한을 초과했습니다.'); m.status = completed ? 'completed' : 'streaming'; c.updatedAt = now(); return m; });
  }
  reviewEvent(id,{itemId,turnId,phase,target='review',text}={}){
    if(!validId(itemId)||(turnId!==undefined&&!validId(turnId))||!['entered','exited','failed'].includes(phase)||typeof target!=='string'||target.length>20000||typeof text!=='string'||text.length>2000000)return;
    this.chat(id);return this.mutate(data=>{const chat=data.chats.find(c=>c.id===id);if(chat.messages.some(m=>m.role!=='user'&&m.itemId===itemId))return chat.messages.find(m=>m.itemId===itemId);const role=phase==='exited'?'assistant':'system',message={id:crypto.randomUUID(),itemId,role,text,createdAt:now(),status:'completed',reviewEvent:{type:'review',phase,target},...(turnId?{turnId}:{})};chat.messages.push(message);chat.updatedAt=now();return message;});
  }
  tool(id, { itemId, turnId, text, toolMeta }) {
    if (!validId(itemId) || (turnId!==undefined&&!validId(turnId)) || typeof text !== 'string') return;
    if(toolMeta!==undefined)validateToolMeta(toolMeta,itemId);
    this.chat(id);
    return this.mutate(d => {
      const c=d.chats.find(c=>c.id===id);
      let m=c.messages.find(m=>m.role==='tool'&&m.itemId===itemId&&(turnId===undefined||m.turnId===undefined||m.turnId===turnId));
      if(m&&!m.toolMeta&&toolMeta?.status==='inProgress'&&m.status!=='pending')return m;
      if(m?.toolMeta){
        // A delayed start must not restart a completed, failed or recovered call.
        if(!toolMeta||toolMeta.status==='inProgress'&&m.toolMeta.status!=='inProgress'||m.toolMeta.status==='failed'&&toolMeta.status!=='failed'||m.toolMeta.status==='completed'&&toolMeta.status==='interrupted')return m;
      }
      if(!m){m={id:crypto.randomUUID(),itemId,role:'tool',text,createdAt:now(),status:'completed',...(turnId?{turnId}:{})};c.messages.push(m);}else m.text=text;
      if(turnId)m.turnId=turnId;
      if(toolMeta){m.toolMeta={...m.toolMeta,...clone(toolMeta)};m.status=messageStatus(toolMeta.status);}
      c.updatedAt=now();return m;
    });
  }
  finishTurn(id, status = 'completed') { this.chat(id); return this.mutate(d => { const c = d.chats.find(c => c.id === id); c.status = status === 'completed' ? 'idle' : status === 'interrupted' ? 'interrupted' : 'error'; c.updatedAt = now(); for (const m of c.messages) if (m.status === 'pending' || m.status === 'streaming') {if(m.toolMeta)interruptMessage(m);else m.status = status === 'completed' ? 'completed' : status === 'interrupted' ? 'interrupted' : 'error';} const p = d.projects.find(p => p.id === c.projectId); p.updatedAt = c.updatedAt; return c; }); }
  interruptRunning(owned) { const affected=c=>(!owned||owned.has(c.id))&&(c.status === 'running'||c.messages.some(m=>m.toolMeta?.status==='inProgress')); const d = this.load(); if (!d.chats.some(affected)) return; return this.mutate(next => { for (const c of next.chats) if (affected(c)) { c.status = 'interrupted'; c.updatedAt = now(); for (const m of c.messages) if (m.status === 'pending' || m.status === 'streaming') interruptMessage(m); } }); }
}

module.exports = { ConversationStore, canonicalProject };
