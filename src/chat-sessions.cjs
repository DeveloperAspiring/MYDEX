'use strict';
const {EventEmitter}=require('node:events');


// Each active chat keeps its own app-server connection. The catalog and approval
// store have a single writer in the Electron main process.
class ChatSessions extends EventEmitter {
  constructor(first,create) {
    super();
    this.current=first;
    this.first=first;
    this.create=create;
    this.controllers=new Set();
    this.owners=new Map();
    this.pendingViews=new Map();
    this.store=first.store;
    this.changing=Promise.resolve();this.closing=false;
    this.idleTimers=new Map();
    const RoleAgents=require('./role-agents.cjs').RoleAgents;
    this.roles=new RoleAgents({dataRoot:this.store.root,conversations:first.conversations,sessions:this,getModels:async()=>{const result=await first.listModels();return result.models.map(model=>typeof model==='string'?model:model?.id).filter(value=>typeof value==='string'&&value);},getSettings:()=>first.settings(true),emit:event=>this.emit('event',event)});
    this.add(first);
  }
  add(c) {
    c.sessions=this;
    c.conversations=this.first.conversations;
    c.features.workflows=this.first.features.workflows;
    c.features.scheduler.store=c.features.workflows;
    const disk=this.store;
    let pinned;
    c.store={root:disk.root,file:disk.file,workspace:disk.workspace,
      get:()=>{let value=disk.get();if(pinned){let workspaceAvailable=false;try{workspaceAvailable=require('node:fs').statSync(pinned).isDirectory();}catch{}value={...value,workspace:pinned,workspaceAvailable};}if(c.roleProfile)value={...value,model:c.roleProfile.model,reasoningEffort:c.roleProfile.effort,reasoningSupport:c.roleProfile.reasoningSupport};return value;},
      save:value=>{const saved=c===this.current&&!c.roleProfile?disk.save(value):{...value};pinned=saved.workspace;return saved;}};
    c.pinWorkspace=value=>{pinned=value;c.workspaceBound=typeof value==='string';};
    this.controllers.add(c);
    const cards=new Map();
    this.pendingViews.set(c,cards);
    c.on('event',event=>{
      this.roles?.childEvent(c,event);
      if(['approval','user-input','mcp-input'].includes(event.type)) cards.set(String(event.id),event);
      if(event.type==='notification' && event.method==='serverRequest/resolved')cards.delete(String(event.params.requestId));
      if(event.type==='engine-exit')cards.clear();
      if(c!==this.current && event.type==='turn-progress' && !event.active && !this.closing){
        this.scheduleRelease(c);
      }
      if(event.type==='turn-progress'&&!event.active)this.roles?._schedule();
      const threadId=event.threadId ?? event.params?.threadId ?? event.params?.conversationId;
      const root=c.permissionLineage.get(threadId)??threadId;
      const foreignTurn=c.activeTurn&&c.activeTurn.threadId!==c.viewThreadId;
      const foreground=c===this.current && (!root || root===c.viewThreadId || !c.conversations.hasChat(root)) &&
        !(foreignTurn && !root && ['agents-status','tool-diagnostic','error'].includes(event.type));
      if(foreground || event.type==='history-changed') this.emit('event',event);
      else if(event.type==='turn-progress' || event.type==='approval' || event.type==='user-input')
        this.emit('event',{type:'background-activity',threadId:event.threadId??event.params?.threadId});
    });
    return c;
  }
  scheduleRelease(c) {
    if(this.closing || c===this.current || !this.controllers.has(c))return;
    clearTimeout(this.idleTimers.get(c));
    const timer=setTimeout(()=>{this.idleTimers.delete(c);this.release(c).catch(error=>this.emit('event',{type:'background-activity',message:error.message}));},30000);
    timer.unref?.();this.idleTimers.set(c,timer);
  }
  ownsEmptyChat(c){
    return [...c.threads].some(id=>c.conversations.hasChat(id)&&c.conversations.chat(id).messages.length===0);
  }
  inUse(c) {
    const queueStarting=[...(c.conversationFlow?.shared.dispatching.values()??[])].some(ticket=>ticket.controller===c);
    return c.features.busy() || queueStarting || !!c.projectMemory?.jobs.size || c.features.dispatches.size>0 || [...(c.terminals?.sessions.values()??[])].some(s=>s.active);
  }
  roleTransportConfigured(){
    try{require('./role-transport.cjs').roleTransportConfig({enginePath:this.first.enginePath,nodePath:this.first.web.nodePath});return true;}catch{return false;}
  }
  rolesParentBusy(threadId,job){
    const parent=this.owner(threadId),paused=job?.source==='parent'&&job.pausedTurnId&&parent?.activeTurn?.threadId===threadId&&parent.activeTurn.turnId===job.pausedTurnId;
    return [...this.controllers].some(c=>c!==parent&&this.inUse(c))||!!(parent&&this.inUse(parent)&&!paused);
  }
  owner(threadId) {
    const c=this.owners.get(threadId);
    if(c && this.controllers.has(c) && c.threads.has(threadId))return c;
    return [...this.controllers].find(ctx=>ctx.threads.has(threadId));
  }
  fresh(workspace) {
    const c=this.add(this.create());c.pinWorkspace(workspace);return c;
  }
  async show(c,workspace) {
    this.current=c;
    c.pinWorkspace(workspace);c.store.save(c.settings(true));
    const project=c.conversations.ensureProject(workspace);
    c.conversations.selectProject(project.id);
  }
  async navigate(method,p) {
    const last=this.current;
    if(last.threadPending || last.attachmentsPending || last.turnPending) throw Error('요청이 접수된 뒤 다시 전환하세요.');
    if(method==='projects:relink'){
      if(!p||typeof p!=='object'||Array.isArray(p)||Object.keys(p).join(',')!=='projectId'||typeof p.projectId!=='string')throw Error('다시 연결할 프로젝트를 확인하세요.');
      const busy=[...this.controllers].some(c=>this.inUse(c)||c.activeTurn||c.turnPending||c.threadPending||c.attachmentsPending||c.starting||c.stopping||c.permissionPending?.size||c.engine?.pending?.size);
      if(busy)throw Error('모든 대화와 로컬 작업이 끝난 뒤 프로젝트 폴더를 다시 연결하세요.');
      return this.current.invoke(method,p);
    }
    if(method==='chat:start'&&last.historyLanding&&!last.workspaceBound&&!p.projectId)throw Error('프로젝트 폴더를 선택하세요.');
    const id=p.threadId;
    const project=method==='chat:resume'?last.conversations.project(last.conversations.chat(id).projectId):
      method==='projects:select'?last.conversations.ensureProject(p.path):
      p.projectId?last.conversations.project(p.projectId):last.historyProject();
    if(!project)return last.invoke(method,p);
    if(method==='chat:resume'&&!last.conversations.projectAvailable(project.id))throw Error('프로젝트 폴더를 찾을 수 없습니다. 먼저 프로젝트 폴더를 다시 연결하세요.');
    let next=method==='chat:resume'?this.owner(id):null;
    const roleJob=method==='chat:resume'?this.roles.jobForChild(id):null;
    if(roleJob&&(!next||!next.roleProfile)){next=this.fresh(project.path);next.roleProfile={model:roleJob.actualModel??roleJob.model,effort:roleJob.effort,reasoningSupport:roleJob.reasoningSupport};}
    if(next && !next.conversations.isSameProjectPath(project.path,next.settings(true).workspace) && this.inUse(next)) throw Error('기존 작업이 끝난 뒤 대화를 인계하세요.');
    if(!next)next=this.inUse(last)||this.ownsEmptyChat(last)||last.roleProfile||method==='chat:start'&&last.threads.size>0?this.fresh(project.path):last;
    if(next.engine && !next.conversations.isSameProjectPath(next.settings(true).workspace,project.path)){
      if(this.inUse(next))throw Error('작업 중인 실행 환경을 변경할 수 없습니다.');
      await next.stop();
    }
    await this.show(next,project.path);
    try{
      let result;
      if(method==='chat:resume' && next.threads.has(id)){
        next.flushHistory(id);
        result={thread:{id,cwd:project.path},conversation:next.conversations.selectChat(id)};
      }else result=await next.invoke(method,p);
      const selected=result?.thread?.id ?? (method==='chat:resume'?id:null);
      if(selected){this.owners.set(selected,next);next.viewThreadId=selected;}
      else if(method==='chat:deselect'||method==='projects:select')next.viewThreadId=null;
      if(method==='chat:resume'){
        result.progress=next.progressSnapshot(id);
        result.pendingCards=[...this.pendingViews.get(next)].filter(([key,card])=>(next.engine?.approvals?.has(key)||next.permissionRequests.has(key))&&(card.params?.threadId===id||card.params?.conversationId===id)).map(([,card])=>card);
      }
      if(last!==next && !this.inUse(last)) await this.release(last);
      return result;
    }catch(error){
      if(next!==last){await this.show(last,last.settings(true).workspace);if(!this.inUse(next))await this.release(next);}
      throw error;
    }
  }
  async release(c) {
    if(c===this.current || this.inUse(c) || this.ownsEmptyChat(c))return;
    await c.stop();
    if(c===this.first)return;
    this.controllers.delete(c);this.pendingViews.delete(c);
    for(const [id,owner] of this.owners)if(owner===c)this.owners.delete(id);
  }
  async invoke(method,p={}) {
    if(method.startsWith('role-agents:'))return this.invokeRoles(method,p);
    if(['projects:select','projects:relink','chat:resume','chat:start','chat:deselect'].includes(method)){
      const result=this.changing.then(()=>this.navigate(method,p));
      this.changing=result.catch(()=>{});return result;
    }
    if(['chats:delete','projects:delete','web:session-clear','web:save','settings:save'].includes(method) &&
       [...this.controllers].some(c=>c!==this.current && this.inUse(c)))throw Error('다른 대화의 실행이 끝난 뒤 설정이나 저장 기록을 변경하세요.');
    if(method==='chat:send'){
      const conversation=this.first.conversations.chat(p.threadId),project=this.first.conversations.project(conversation.projectId),actual=require('./conversations.cjs').canonicalProject(project.path),current=this.current.settings(true);
      if(!this.first.conversations.isSameProjectPath(actual,current.workspace)){
        const transition=this.changing.then(()=>this.navigate('chat:resume',{threadId:p.threadId}));this.changing=transition.catch(()=>{});await transition;
      }
    }
    let c=this.current;
    if(c.roleProfile&&method==='settings:save')throw Error('역할 대화에서는 프로젝트 기본 설정을 변경할 수 없습니다. 역할 대화를 닫은 뒤 프로젝트 설정에서 변경하세요.');
    if(method==='pty:get' && p.threadId && p.threadId!==c.viewThreadId)return null;
    if(method.startsWith('conversation-flow:') && p.threadId && p.threadId!==c.viewThreadId)throw Error('대화가 바뀌었습니다. 해당 대화를 다시 선택하세요.');
    if(method==='git:handoff' && [...this.controllers].some(other=>other!==c&&this.inUse(other)&&[c.settings().workspace,p.destination].some(w=>typeof w==='string'&&other.conversations.isSameProjectPath(other.settings(true).workspace,w))))throw Error('인계할 폴더에서 실행 중인 다른 대화를 먼저 완료하세요.');
    if(method==='chat:send' && c.activeTurn && c.activeTurn.threadId!==p.threadId && c.viewThreadId===p.threadId){
      if(c.threads.has(p.threadId))throw Error('현재 엔진에서 다른 대화가 진행 중입니다. 실행이 끝난 뒤 이 대화에 전송하세요.');
      const owner=this.owner(p.threadId);
      if(owner&&owner!==c)throw Error('대화가 바뀌었습니다. 해당 대화를 다시 선택하세요.');
      const project=c.conversations.project(c.conversations.chat(p.threadId).projectId);
      const fresh=this.fresh(project.path);
      await this.show(fresh,project.path);fresh.viewThreadId=p.threadId;
      try{await fresh.loadConversation(p.threadId);}catch(error){await this.show(c,project.path);await this.release(fresh);throw error;}
      this.owners.set(p.threadId,fresh);c=fresh;
    }
    let deletedProjectRoles=[];
    if(method==='projects:delete'){
      const project=c.conversations.project(p.projectId);const ids=c.conversations.load().chats.filter(chat=>chat.projectId===project.id).map(chat=>chat.id);this.roles.assertCanDelete(ids);
      deletedProjectRoles=this.roles.jobsForProject(project.id);
    }
    const deletedChildRole=method==='chats:delete'?this.roles.jobForChild(p.threadId):null;
    let linkedChildren=[];
    if(method==='chats:delete'){
      this.roles.assertCanDelete([p.threadId]);
      linkedChildren=this.roles.childrenForParent(p.threadId);
    }
    let handoff=null;
    if(method==='chat:send'){
      handoff=this.roles.takeContext(p.threadId);
      if(handoff)c.roleContext=handoff.text;
    }
    if(method==='chat:cancel' && c.activeTurn && (p.threadId!==c.activeTurn.threadId||p.turnId&&p.turnId!==c.activeTurn.turnId))throw Error('중단하려는 대화나 작업이 변경되었습니다.');
    if(p.threadId && ['chat:send','chat:cancel','chat:status','pty:open','pty:get','pty:write','pty:resize','pty:close'].includes(method)){
      const owner=this.owner(p.threadId);
      if(owner && owner!==c)throw Error('대화가 바뀌었습니다. 해당 대화를 다시 선택하세요.');
    }
    let result,error;
    const messageCount=method==='chat:send'?c.conversations.chat(p.threadId).messages.length:0;
    try{result=await c.invoke(method,p);}
    catch(caught){error=caught;}
    finally{if(handoff)c.roleContext=null;}
    if(handoff){const accepted=!error||c.conversations.chat(p.threadId).messages.length>messageCount;if(accepted)this.roles.markContextDelivered(handoff.jobIds);}
    if(error)throw error;
    if(method==='chats:delete'){
      for(const job of linkedChildren){
        const child=this.owner(job.childThreadId);
        if(child?.roleProfile&&!this.inUse(child)){
          await child.stop();child.roleProfile=null;
          if(child!==this.current&&!this.ownsEmptyChat(child))await this.release(child);
        }
      }
      this.roles.removeChats([p.threadId]);
      const owner=this.owners.get(p.threadId);if(deletedChildRole&&owner?.roleProfile&&!this.inUse(owner)){await owner.stop();owner.roleProfile=null;}
      if(owner&&!this.inUse(owner)&&owner!==this.current)await this.release(owner);
    }
    if(method==='projects:delete'&&result?.deleted){
      for(const job of deletedProjectRoles){const child=this.owner(job.childThreadId);if(child?.roleProfile&&!this.inUse(child)){await child.stop();child.roleProfile=null;if(child!==this.current)await this.release(child);}}
      this.roles.removeProject(result.projectId);
    }
    return result;
  }
  async invokeRoles(method,p={}){
    if(p.threadId){
      const currentId=this.current.viewThreadId,child=this.roles.jobForChild(currentId);
      const childListing=['role-agents:list','role-agents:context'].includes(method)&&p.threadId===currentId&&child;
      const linkedChild=child&&child.parentThreadId===p.threadId&&['role-agents:status','role-agents:result','role-agents:followup','role-agents:cancel'].includes(method);
      if(!childListing&&!linkedChild){
        const {project}=this.roles.parentProject(p.threadId);
        if(currentId!==p.threadId||this.owner(p.threadId)!==this.current||!this.current.conversations.isSameProjectPath(this.current.settings(true).workspace,project.path))throw Error('현재 열려 있는 부모 대화에서만 역할 작업을 실행할 수 있습니다.');
      }else if(this.owner(currentId)!==this.current)throw Error('현재 열려 있는 역할 대화를 확인할 수 없습니다.');
    }
    if(p.projectId){
      const project=this.first.conversations.project(p.projectId),current=this.current.historyProject();
      if(!current||!this.current.conversations.isSameProjectPath(current.path,project.path))throw Error('현재 프로젝트의 역할 설정만 변경할 수 있습니다.');
    }
    switch(method){
      case 'role-agents:list':return this.roles.list(p);
      case 'role-agents:context':return this.roles.context(p);
      case 'role-agents:status':return this.roles.status(p);
      case 'role-agents:result':return this.roles.result(p);
      case 'role-agents:preferences:get':return this.roles.preferencesGet(p);
      case 'role-agents:preferences:save':return this.roles.preferencesSave(p);
      case 'role-agents:dispatch':return this.roles.dispatch(p,{source:'user'});
      case 'role-agents:followup':return this.roles.followup(p);
      case 'role-agents:cancel':return this.roles.cancel(p);
      default:throw Error('지원하지 않는 역할 작업입니다.');
    }
  }
  async startRoleChat(job){
    const c=this.fresh(job.workspace),parent=this.owner(job.parentThreadId),before=JSON.parse(JSON.stringify(this.first.conversations.load()));
    c.roleProfile={model:job.model,effort:job.effort,reasoningSupport:job.reasoningSupport};
    c.backgroundLoad=true;let started,threadId;
    try{started=await c.invoke('chat:start');threadId=started?.thread?.id;}
    finally{
      this.first.conversations.mutate(data=>{data.selectedProjectId=before.selectedProjectId;for(const project of data.projects){const prior=before.projects.find(value=>value.id===project.id);if(prior){project.lastThreadId=prior.lastThreadId;project.updatedAt=prior.updatedAt;}}});c.backgroundLoad=false;
    }
    if(typeof threadId!=='string'||!threadId)throw Error('The local engine did not create a role chat.');
    c.viewThreadId=threadId;this.owners.set(threadId,c);this.roles.linkChild(job,c,threadId);
    const roleTitle={implementation:'구현',verification:'검증',troubleshooting:'문제 해결'}[job.role],summary=job.task.split(/[\r\n]/,1)[0].trim().replace(/\s+/g,' ').slice(0,84);
    await c.invoke('chats:rename',{threadId,title:summary?`${roleTitle} · ${summary}`:roleTitle});
    const prompt=this.roles.childPrompt(job,parent);
    if(job.status==='cancelled')return {controller:c,threadId,turnId:null};
    const result=await c.invoke('chat:send',{threadId,text:prompt});
    return {controller:c,threadId,turnId:result?.turn?.id??c.activeTurn?.turnId??null};
  }
  async resumeRoleChat(job){
    let c=this.roles.controllers.get(job.childThreadId)??this.owner(job.childThreadId);
    if(c&&this.controllers.has(c))return c;
    c=this.fresh(job.workspace);c.roleProfile={model:job.actualModel??job.model,effort:job.effort,reasoningSupport:job.reasoningSupport};c.backgroundLoad=true;
    try{await c.loadConversation(job.childThreadId);c.viewThreadId=job.childThreadId;this.owners.set(job.childThreadId,c);this.roles.controllers.set(job.childThreadId,c);return c;}catch(error){await this.release(c);throw error;}finally{c.backgroundLoad=false;}
  }
  roleController(job){return this.resumeRoleChat(job);}
  async cancelRoleChat(job){
    const child=job.childThreadId?this.owner(job.childThreadId):null;
    if(!child)return {cancelled:true};
    if(child.activeTurn?.threadId===job.childThreadId){
      await child.invoke('chat:cancel',{threadId:job.childThreadId,turnId:child.activeTurn.turnId});
      return {cancelled:true};
    }
    if(child!==this.current){
      await child.stop();
      if(!this.inUse(child)){this.controllers.delete(child);this.pendingViews.delete(child);this.owners.delete(job.childThreadId);}
    }
    return {cancelled:true};
  }
  async existingChatRun(workflow) {
    const id=workflow.targetThreadId, catalog=this.first.conversations;
    const chat=catalog.chat(id), project=catalog.project(chat.projectId);
    if(!catalog.isSameProjectPath(project.path,workflow.workspace)) throw Error('예약 작업 대상 프로젝트가 변경되었습니다.');
    const owner=this.owner(id);
    if(owner?.activeTurn || owner?.turnPending || owner?.engine?.liveTurns?.size) return {deferred:true};
    let c=owner;
    if(!c || !this.controllers.has(c)){
      c=this.fresh(project.path);
    }
    c.backgroundLoad=c!==this.current;
    try{
      if(!c.threads.has(id)) await c.loadConversation(id);
      this.owners.set(id,c);
      c.features.workflows.mark(workflow.id,'running',{threadId:id});
      c.features.runs.set(id,workflow.id);
      await c.invoke('chat:send',{threadId:id,text:workflow.prompt});
      return {threadId:id};
    }catch(e){c.features.finishWorkflow(id,'failed');throw e;}
    finally{c.backgroundLoad=false;}
  }
  async close() {
    this.closing=true;await this.roles.close();for(const timer of this.idleTimers.values())clearTimeout(timer);this.idleTimers.clear();
    for(const c of this.controllers)c.features.stopScheduler();
    await Promise.allSettled([...this.controllers].map(async c=>{await c.features.drained();await c.stop();}));
  }
}
module.exports={ChatSessions};
