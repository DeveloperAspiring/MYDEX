'use strict';
const {EventEmitter}=require('node:events');
const fs=require('node:fs');
const path=require('node:path');
const crypto=require('node:crypto');
const {Engine}=require('./engine.cjs');
const {SettingsStore,validate,writeEngineConfig,applyReasoningControls}=require('./settings.cjs');
const {localRequest,modelIds}=require('./policy.cjs');
const {LocalProxy}=require('./local-proxy.cjs');
const {ConversationStore,canonicalProject}=require('./conversations.cjs');
const {AppFeatures}=require('./app-features.cjs');
const {WebIntegration}=require('./web-integration.cjs');
const {ApprovalPolicyStore,eligibleExecution}=require('./approval-policy.cjs');
const {ChatAttachments}=require('./chat-attachments.cjs');

class Controller extends EventEmitter {
  constructor({dataRoot,defaultWorkspace,enginePath,pickWorkspace,pickImages,saveExport,setAppearance,webOptions={},EngineClass=Engine,historyLanding=false}){
    super();this.dataRoot=dataRoot;this.enginePath=enginePath;this.pickWorkspace=pickWorkspace;this.setAppearance=setAppearance;this.historyLanding=historyLanding===true;
    this.store=new SettingsStore(dataRoot,this.historyLanding?null:defaultWorkspace,{emptyWorkspace:this.historyLanding});this.workspaceBound=!this.historyLanding;this.EngineClass=EngineClass;
    this.attachments=new ChatAttachments(dataRoot);this.pickImages=pickImages;this.attachmentsPending=false;
    this.web=new WebIntegration({dataRoot,enginePath,...webOptions});
    this.threads=new Set();this.completedTurns=new Set();this.turnRoots=new Map();this.reviewResults=new Map();this.reviewScopes=new Map();this.activeTurn=null;this.turnPending=false;this.threadPending=false;this.stopping=false;this.generation=0;this.cleanup=Promise.resolve();
    this.conversations=new ConversationStore(dataRoot);this.pendingAssistant=new Map();this.historyTimer=null;this.historyFailure=null;this.offeredTools=[];
    this.features=new AppFeatures(this,{saveExport});
    this.permissions=new ApprovalPolicyStore(dataRoot);this.permissionPending=new Map();this.permissionRequests=new Map();this.permissionNonce=crypto.randomBytes(12).toString('hex');this.permissionSequence=0;this.permissionResolved=new Set();this.permissionLineage=new Map();this.trustedWebEngine=null;this.permissionFailure=null;
    this.terminals=new (require('./interactive-terminal.cjs').InteractiveTerminals)(this);
    this.turnProgress=new Map();this.progressRevision=0;this.statusQueries=new Map();
  }
  get flow(){return this.conversationFlow ??= new (require('./conversation-flow.cjs').ConversationFlow)(this);}
  get development(){return this.projectDevelopment ??= new (require('./project-development.cjs').ProjectDevelopment)(this,{terminalRun:(...args)=>this.terminals.runCommand(...args)});}
  turnKey(threadId,turnId){return threadId+':'+turnId;}
  publicTurn(turn){return {id:turn?.rootTurnId||turn?.id,status:turn?.status,...(turn?.error&&typeof turn.error.message==='string'?{error:{message:this.redactHistory(turn.error.message).slice(0,2048)}}:{})};}
  reviewStarted(threadId,target){this.reviewPending??=new Map();this.reviewPending.set(threadId,target);}
  reviewAccepted(threadId,target,result){
    this.reviewPending?.delete(threadId);const turnId=result?.turn?.rootTurnId||result?.turn?.id;
    if(typeof turnId==='string'){this.reviewScopes.set(threadId+':'+turnId,target);this.reviewResults.delete(threadId+':'+turnId);}
  }
  reviewFailed(threadId,error){
    this.reviewPending?.delete(threadId);if(!this.conversations.hasChat(threadId))return;
    const id='review-failed-'+crypto.randomUUID(),message=String(error?.message??error).slice(0,2000);
    this.conversations.reviewEvent(threadId,{itemId:id,phase:'failed',target:'review',text:'코드 리뷰를 시작하지 못했습니다.\n'+message});
  }
  childrenActive(){return [...(this.engine?.liveTurns?.values()??[])].filter(turn=>!this.conversations.hasChat(turn.threadId)).length;}
  progressSnapshot(threadId,extra={}){
    const chat=this.conversations.chat(threadId),saved=this.turnProgress.get(threadId),status=chat.status==='running'?'running':chat.status==='interrupted'?'interrupted':['failed','error'].includes(chat.status)?'failed':'idle';
    return {type:'turn-progress',threadId,turnId:saved?.turnId??null,status:saved?.status??status,phase:saved?.phase??(status==='running'?'waiting':status==='idle'?'idle':status),active:saved?.active??status==='running',activeChildren:this.childrenActive(),revision:saved?.revision??this.progressRevision,generation:this.generation,startedAt:saved?.startedAt??null,updatedAt:saved?.updatedAt??new Date().toISOString(),lastActivityAt:saved?.lastActivityAt??null,source:'snapshot',confirmation:'cached',...extra};
  }
  progress(threadId,turnId,phase,{source='native',newTurn=false}={}){
    if(!this.conversations.hasChat(threadId))return;
    const previous=this.turnProgress.get(threadId),terminal=['completed','failed','interrupted'].includes(phase),now=new Date().toISOString();
    if(!newTurn&&previous?.turnId&&turnId&&previous.turnId!==turnId)return;
    if(!newTurn&&previous&&!previous.active&&!terminal)return;
    const value={type:'turn-progress',threadId,turnId:newTurn?(turnId??null):(turnId??previous?.turnId??null),status:terminal?(phase==='completed'?'idle':phase):'running',phase,active:!terminal,activeChildren:this.childrenActive(),revision:++this.progressRevision,generation:this.generation,startedAt:newTurn?now:previous?.startedAt??now,updatedAt:now,lastActivityAt:phase==='stopping'?previous?.lastActivityAt??now:now,source};
    this.turnProgress.set(threadId,value);if(this.turnProgress.size>256)for(const [id,record]of this.turnProgress){if(!record.active&&id!==threadId){this.turnProgress.delete(id);break;}}
    this.emit('event',value);return value;
  }
  finishKnownTurn(threadId,turnId,status,{source='native'}={}){
    if(!this.conversations.hasChat(threadId))return false;
    if(typeof turnId!=='string'||!turnId)return false;
    const key=this.turnKey(threadId,turnId),previous=this.turnProgress.get(threadId);
    if(this.completedTurns.has(key))return false;
    if(this.activeTurn?.threadId===threadId&&this.activeTurn.turnId!==turnId||previous?.active&&previous.turnId&&previous.turnId!==turnId)return false;
    this.completedTurns.add(key);if(this.completedTurns.size>2048)this.completedTurns.delete(this.completedTurns.values().next().value);
    const normalized=['interrupted','cancelled','canceled','declined'].includes(status)?'interrupted':status==='completed'?'completed':'failed';
    if(this.activeTurn?.threadId===threadId&&this.activeTurn.turnId===turnId)this.activeTurn=null;
    if(this.engine?.liveTurns?.get(threadId)?.turnId===turnId)this.engine.liveTurns.delete(threadId);
    // turnPending owns the still-pending turn/start RPC, not the event's thread.
    // Only that request's finally block may release it.
    this.features.finishWorkflow(threadId,normalized);
    this.flushHistory(threadId);const conversation=this.conversations.finishTurn(threadId,normalized);this.historyChanged(conversation.projectId,threadId);
    this.progress(threadId,turnId,normalized,{source});
    if(normalized==='completed' && this.conversationFlow?.get({threadId}).contributeMemories){
      this.projectMemory??=new (require('./project-memory.cjs').ProjectMemory)(this);
      const generation=this.generation;
      this.projectMemory.learn(threadId,turnId)?.then(()=>{
        if(generation===this.generation && !this.activeTurn && !this.turnPending)this.conversationFlow.onTurnFinished(threadId,normalized);
        this.sessions?.scheduleRelease(this);
      }).catch(error=>this.features.error(error));
    }else this.conversationFlow?.onTurnFinished(threadId,normalized);
    return true;
  }
  async status(params){
    if(Object.keys(params).some(key=>!['threadId','turnId'].includes(key))||typeof params.threadId!=='string'||params.turnId!==undefined&&(typeof params.turnId!=='string'||!params.turnId||params.turnId.length>200))throw Error('진행 상태 조회 값을 확인하세요.');
    this.conversations.chat(params.threadId);
    const key=params.threadId,existing=this.statusQueries.get(key);if(existing)return existing;
    const query=this.reconcileStatus(params).finally(()=>{if(this.statusQueries.get(key)===query)this.statusQueries.delete(key);});this.statusQueries.set(key,query);return query;
  }
  async reconcileStatus({threadId,turnId}){
    const engine=this.engine,generation=this.generation,snapshot=this.progressSnapshot(threadId),expected=snapshot.turnId;
    if(!engine||engine.state!=='ready'||typeof engine.request!=='function'||turnId!==undefined&&expected!==turnId)return snapshot;
    const current=()=>this.engine===engine&&this.generation===generation&&this.progressSnapshot(threadId).turnId===expected;
    try{
      // The lightweight read never returns transcript/hidden reasoning to the renderer.
      // Only a matching terminal turn from the native history can repair a missed completion.
      const children=[...(engine.liveTurns?.values()??[])].filter(value=>!this.conversations.hasChat(value.threadId)),uncertainChildren=children.some(value=>this.permissionLineage.get(value.threadId)!==threadId);let incomplete=false;
      const allTargets=[...(this.activeTurn?.threadId===threadId?[this.activeTurn]:[]),...(engine.liveTurns?.values()??[])].filter((value,index,all)=>value&&(value.threadId===threadId||this.permissionLineage.get(value.threadId)===threadId)&&all.findIndex(other=>other.threadId===value.threadId&&other.turnId===value.turnId)===index),targets=allTargets.slice(0,16),deadline=Date.now()+5000;
      if(!targets.length)return this.progressSnapshot(threadId,{confirmation:uncertainChildren?'unavailable':'cached',checkedAt:new Date().toISOString(),...(uncertainChildren?{checkError:'일부 자식 에이전트의 종료 상태를 확인하지 못했습니다. 해당 작업 상태는 유지합니다.'}:{})});
      const read=(target,includeTurns)=>{const remaining=deadline-Date.now();if(remaining<100)throw Error('Local state check budget exceeded.');return engine.request('thread/read',{threadId:target.threadId,includeTurns},{timeoutMs:Math.min(2500,remaining)});};
      for(const target of targets){
        const brief=await read(target,false);if(!current())return this.progressSnapshot(threadId);
        if(brief?.thread?.id!==target.threadId)throw Error('Unexpected local thread state.');
        if(brief.thread.status?.type==='active')continue;
        const detail=await read(target,true);if(!current())return this.progressSnapshot(threadId);
        if(detail?.thread?.id!==target.threadId||!Array.isArray(detail.thread.turns))throw Error('Unexpected local turn state.');
        const native=detail.thread.turns.find(value=>value.id===target.turnId);if(!native||!['completed','failed','interrupted','cancelled','canceled'].includes(native.status)){incomplete=true;continue;}
        if(target.threadId===threadId){this.finishKnownTurn(threadId,target.turnId,native.status,{source:'reconciled'});}
        else if(engine.liveTurns?.get(target.threadId)?.turnId===target.turnId)engine.liveTurns.delete(target.threadId);
      }
      if(this.engine!==engine||this.generation!==generation)return this.progressSnapshot(threadId);
      this.emit('event',{type:'agents-status',active:this.childrenActive()});return this.progressSnapshot(threadId,{source:'reconciled',confirmation:incomplete||uncertainChildren||allTargets.length>targets.length?'unavailable':'native',checkedAt:new Date().toISOString(),...(incomplete||uncertainChildren||allTargets.length>targets.length?{checkError:'일부 작업의 종료 상태를 확인하지 못했습니다. 해당 작업 상태는 유지합니다.'}:{})});
    }catch{return this.progressSnapshot(threadId,{confirmation:'unavailable',checkedAt:new Date().toISOString(),checkError:'로컬 엔진의 진행 상태를 확인하지 못했습니다. 작업 상태는 유지합니다.'});}
  }
  permissionOwner(threadId){
    if(typeof threadId!=='string'||!this.conversations.hasChat(threadId))throw Error('저장된 대화의 승인 정책만 사용할 수 있습니다.');
    const chat=this.conversations.chat(threadId),project=this.conversations.project(chat.projectId);
    return {threadId:chat.id,projectId:project.id,workspace:canonicalProject(project.path)};
  }
  pendingPermissionOwner(request,engine){
    const p=request.params??{},threadId=p.threadId??p.conversationId;
    if(typeof threadId!=='string'||p.threadId!==undefined&&p.conversationId!==undefined&&p.threadId!==p.conversationId)return null;
    try{
      const root=this.conversations.hasChat(threadId)?threadId:this.permissionLineage.get(threadId);
      if(!root)return null;const owner=this.permissionOwner(root);
      if(!engine?.options?.cwd||canonicalProject(engine.options.cwd)!==owner.workspace)return null;
      return owner;
    }catch{return null;}
  }
  observePermissionLineage(event){
    if(event.method!=='thread/started')return;const thread=event.params?.thread,spawn=thread?.source?.subAgent?.thread_spawn;
    if(typeof thread?.id!=='string'||!thread.id||thread.id.length>200||/[\u0000-\u0020\u007f]/.test(thread.id)||this.conversations.hasChat(thread.id))return;
    this.permissionLineage.delete(thread.id);
    if(!spawn||typeof spawn.parent_thread_id!=='string'||!Number.isInteger(spawn.depth)||spawn.depth<1||spawn.depth>16||thread.modelProvider!=='mydex_local'||this.permissionLineage.size>=256)return;
    const owner=this.pendingPermissionOwner({params:{threadId:spawn.parent_thread_id}},this.engine);
    try{if(owner&&canonicalProject(thread.cwd)===owner.workspace)this.permissionLineage.set(thread.id,owner.threadId);}catch{}
  }
  permissionFingerprint(request){return crypto.createHash('sha256').update(JSON.stringify(request)).digest('hex');}
  permissionEntry(requestId){
    if(!['string','number'].includes(typeof requestId)||String(requestId).length>200)throw Error('승인 요청 ID가 올바르지 않습니다.');
    const entry=this.permissionRequests.get(String(requestId)),request=entry&&this.engine?.approvals?.get(String(entry.request.id));
    if(!entry||entry.engine!==this.engine||entry.generation!==this.generation||entry.request!==request||entry.fingerprint!==this.permissionFingerprint(request)||this.permissionResolved.has(String(entry.request.id)))throw Error('이 승인 요청은 더 이상 대기 중이 아닙니다.');
    return entry;
  }
  permissionEligible(entry){return !!this.pendingPermissionOwner(entry.request,entry.engine)&&eligibleExecution(entry.request,{trustedWeb:this.trustedWebEngine===entry.engine&&entry.engine.localMcpServers?.some(s=>s.id==='mydex_web')});}
  permissionResolvedEvent(entry){
    const key=String(entry.request.id);this.permissionPending.delete(key);this.permissionRequests.delete(entry.publicId);this.permissionResolved.add(key);
    const threadId=entry.request.params?.threadId??entry.request.params?.conversationId;
    if(this.activeTurn&&this.activeTurn.threadId===threadId&&this.turnProgress.get(threadId)?.phase==='approval'&&![...this.permissionPending.values()].some(value=>(value.request.params?.threadId??value.request.params?.conversationId)===threadId))this.progress(threadId,this.activeTurn.turnId,'tool');
    this.emit('event',{type:'notification',method:'serverRequest/resolved',params:{requestId:entry.publicId,threadId:entry.request.params?.threadId??entry.request.params?.conversationId}});
  }
  respondPermission(entry,params){
    this.permissionEntry(entry.publicId);const reply={...params,requestId:entry.request.id};
    const result=entry.request.method==='mcpServer/elicitation/request'?entry.engine.respondElicitation(reply):entry.engine.respondApproval(reply);
    this.permissionResolvedEvent(entry);return result;
  }
  autoPermission(entry){
    try{
      this.permissionEntry(entry.publicId);if(this.permissionFailure||!this.permissionEligible(entry))return false;
      const owner=this.pendingPermissionOwner(entry.request,entry.engine);if(this.permissions.get(owner).chat.effectiveMode!=='allow')return false;
      this.respondPermission(entry,entry.request.method==='mcpServer/elicitation/request'?{requestId:entry.request.id,action:'accept',content:{}}:{requestId:entry.request.id,decision:'accept'});return true;
    }catch(error){this.emit('event',{type:'error',message:this.redactHistory(error.message)});return false;}
  }
  drainPermissions(){for(const entry of [...this.permissionPending.values()]){if(entry.engine.approvals?.get(String(entry.request.id))!==entry.request)this.permissionResolvedEvent(entry);else this.autoPermission(entry);}}
  clearPermissionState(){for(const entry of [...this.permissionPending.values()])this.permissionResolvedEvent(entry);this.permissionPending.clear();this.permissionRequests.clear();this.permissionResolved.clear();this.permissionLineage.clear();this.trustedWebEngine=null;}
  receivePermission(event,engine){
    if(this.conversations.deletedChat(event.params?.threadId??event.params?.conversationId))return;
    const key=String(event.id),request=engine.approvals?.get(key);
    if(this.engine!==engine)return;
    const ownerThread=event.params?.threadId??event.params?.conversationId;
    if(this.activeTurn&&this.activeTurn.threadId===ownerThread)this.progress(ownerThread,this.activeTurn.turnId,'approval');
    if(event.method==='item/tool/requestUserInput'){this.emit('event',{...event,type:'user-input'});return;}
    if(!request)return;
    if(this.permissionResolved.has(key))return;
    const fingerprint=this.permissionFingerprint(request),existing=this.permissionPending.get(key);
    if(existing){if(existing.fingerprint===fingerprint&&existing.engine===engine&&existing.generation===this.generation)existing.request=request;else{this.permissionResolvedEvent(existing);this.emit('event',{type:'error',message:'중복 승인 요청의 내용이 변경되어 응답하지 않았습니다. 작업을 중단한 뒤 다시 요청하세요.'});}return;}
    const entry={request,fingerprint,engine,generation:this.generation,publicId:'approval-'+this.permissionNonce+'-'+(++this.permissionSequence)};this.permissionPending.set(key,entry);this.permissionRequests.set(entry.publicId,entry);
    if(this.autoPermission(entry))return;
    const owner=this.pendingPermissionOwner(request,engine),eligible=this.permissionEligible(entry);
    this.emit('event',{...event,id:entry.publicId,method:request.method,params:request.params,type:request.method==='mcpServer/elicitation/request'?'mcp-input':'approval',...(eligible?{executionPermission:{eligible:true,threadId:owner.threadId}}:{})});
  }
  permissionResponse(params,kind){
    const allowed=kind==='web'?['requestId','action','content','scope']:['requestId','decision','scope'];
    if(Object.keys(params).some(k=>!allowed.includes(k)))throw Error('승인 응답 필드가 올바르지 않습니다.');
    const entry=this.permissionEntry(params.requestId),web=entry.request.method==='mcpServer/elicitation/request';
    if((kind==='web')!==web||entry.request.method==='item/tool/requestUserInput')throw Error('승인 응답 종류가 일치하지 않습니다.');
    const decision=web?params.action:params.decision;
    if(!['accept','decline','cancel'].includes(decision))throw Error('이번 실행의 허용·거절·취소를 선택하세요.');
    if(!web&&decision==='accept'&&Object.hasOwn(entry.request.params,'availableDecisions')&&(!Array.isArray(entry.request.params.availableDecisions)||!entry.request.params.availableDecisions.includes('accept')))throw Error('이 요청은 이번 실행 허용을 지원하지 않습니다.');
    if(params.scope!==undefined&&(params.scope!=='chat'||decision!=='accept'||!this.permissionEligible(entry)))throw Error('이 요청에는 채팅 전체 허용을 적용할 수 없습니다.');
    if(params.scope==='chat'&&web&&params.content!==undefined&&(!params.content||typeof params.content!=='object'||Array.isArray(params.content)||Object.keys(params.content).length))throw Error('실행 승인에 입력 값을 추가할 수 없습니다.');
    const reply={...params};delete reply.scope;
    if(params.scope!=='chat')return this.respondPermission(entry,reply);
    const owner=this.pendingPermissionOwner(entry.request,entry.engine),previous=this.permissions.snapshot();
    this.permissions.set({chatMode:'allow'},owner);
    let result;try{result=this.respondPermission(entry,reply);}catch(error){try{this.permissions.replace(previous);}catch(rollback){this.permissionFailure=rollback;this.emit('event',{type:'error',message:rollback.message});}throw error;}
    this.permissionFailure=null;this.emit('event',{type:'permissions-changed'});this.drainPermissions();return {...result,policy:this.permissions.get(owner)};
  }
  key(settings){
    if(!settings.apiKeyEnv)return undefined;
    const value=process.env[settings.apiKeyEnv];
    if(!value)throw Error('로컬 API 키 환경변수가 설정되지 않았습니다: '+settings.apiKeyEnv);
    try{require('node:http').validateHeaderValue('authorization','Bearer '+value);}catch{throw Error('로컬 API 키 환경변수 값에 지원하지 않는 문자가 있습니다.');}
    return value;
  }
  settings(allowMissingWorkspace=false){
    const value=this.store.get();
    if(!allowMissingWorkspace&&(!this.workspaceBound||!value.workspaceAvailable||this.conversations.isWorkspaceDeleted(value.workspace)))throw Error('프로젝트 폴더를 선택하거나 다시 연결하세요.');
    return value;
  }
  historyProject(){
    const selected=this.conversations.selectedProject();
    if(this.historyLanding)return selected;
    const settings=this.settings(true);
    if(this.conversations.isWorkspaceDeleted(settings.workspace))return selected;
    if(fs.statSync(settings.workspace,{throwIfNoEntry:false})?.isDirectory()){
      const project=this.conversations.ensureProject(settings.workspace);
      if(!this.backgroundLoad && project.id!==selected?.id)this.conversations.selectProject(project.id);
      return project;
    }
    return selected??(this.historyLanding?null:this.conversations.isWorkspaceDeleted(this.store.workspace)?null:this.conversations.ensureProject(this.store.workspace));
  }
  historyChanged(projectId,threadId){this.emit('event',{type:'history-changed',projectId,threadId:threadId??null});}
  guardSwitch(){if(this.activeTurn||this.turnPending||this.threadPending||this.attachmentsPending||this.engine?.liveTurns?.size||this.features.terminalPending||this.features.startingWorkflow)throw Error('현재 응답과 로컬 에이전트가 끝나거나 중단된 뒤 프로젝트·대화를 변경하세요.');if(this.historyFailure)throw this.historyFailure;}
  async deleteConversation(params){
    if(!params||typeof params!=='object'||Array.isArray(params)||Object.keys(params).sort().join(',')!=='confirmed,threadId'||params.confirmed!==true||typeof params.threadId!=='string'||!params.threadId||params.threadId.length>200||/[\u0000-\u001f]/.test(params.threadId))throw Error('삭제할 대화 ID와 명시적 삭제 확인이 필요합니다.');
    this.guardSwitch();this.features.guard();
    if(this.starting||this.stopping||this.statusQueries.size||this.features.dispatches.size||this.features.runs.size||this.permissionPending.size||this.engine?.approvals?.size||this.engine?.pending?.size)throw Error('진행 중인 프로젝트 작업이 끝난 뒤 대화를 삭제하세요.');
    const id=params.threadId,existing=this.conversations.deletedChat(id);if(!existing)this.conversations.chat(id);
    if(this.conversations.load().chats.some(chat=>chat.status==='running'||chat.messages.some(message=>['pending','streaming'].includes(message.status))))throw Error('진행 중인 대화는 삭제할 수 없습니다.');
    this.threadPending=true;
    try{
      // Stop the idle child before unlinking rollouts, so in-memory history cannot
      // recreate them. Failure to stop aborts before the catalog deletion.
      await this.stop();
      if(this.historyFailure)throw this.historyFailure;
      const record=this.conversations.deleteChat(id),result=this.cleanupDeletedConversation(record);
      this.flow.deleteChat(id);
      const selectedThreadId=this.conversations.load().projects.find(p=>p.id===record.projectId)?.lastThreadId??null;
      this.historyChanged(record.projectId,selectedThreadId);this.emit('event',{type:'permissions-changed'});
      return {deleted:true,threadId:id,projectId:record.projectId,selectedThreadId,...result};
    }finally{this.threadPending=false;}
  }
  cleanupDeletedConversation(record){
      const id=record.threadId,warnings=[];
      const {cleanupNative,cleanupImages}=require('./chat-deletion.cjs');
      const sessions=cleanupNative(this.dataRoot,id),images=cleanupImages(this.dataRoot,record.imageIds,this.conversations.load().chats);
      warnings.push(...sessions.warnings,...images.warnings);
      let permissionsRemoved=false;
      try{const policy=this.permissions.snapshot();if(policy.overrides.some(x=>x.threadId===id)){policy.overrides=policy.overrides.filter(x=>x.threadId!==id);this.permissions.replace(policy);}permissionsRemoved=true;}catch(error){warnings.push('대화 승인 정책 정리 실패: '+error.message);}
      for(const [key,entry]of this.pendingAssistant)if(entry.threadId===id)this.pendingAssistant.delete(key);
      this.threads.delete(id);this.turnProgress.delete(id);this.statusQueries.delete(id);
      for(const key of this.completedTurns)if(key.startsWith(id+':'))this.completedTurns.delete(key);
      for(const [child,owner]of this.permissionLineage)if(child===id||owner===id)this.permissionLineage.delete(child);
      if(!warnings.length)try{this.conversations.completeDeletion(id);}catch(error){warnings.push('부속 정리 완료 상태 저장 실패: '+error.message);}
      return {cleanup:{catalogRemoved:true,sessions:{removed:sessions.removed,missing:sessions.missing},images:{removed:images.removed,shared:images.shared,missing:images.missing},permissionsRemoved,retryable:warnings.length>0,limitations:['네이티브 SQLite 색인·백업·내보낸 파일·프로젝트 파일은 정리하지 않습니다.']},...(warnings.length?{warnings}: {})};
  }
  async deleteProject(params){
    if(!params||typeof params!=='object'||Array.isArray(params)||Object.keys(params).sort().join(',')!=='confirmed,projectId'||params.confirmed!==true||typeof params.projectId!=='string'||!params.projectId||params.projectId.length>200||/[\u0000-\u001f]/.test(params.projectId))throw Error('삭제할 프로젝트 ID와 명시적 삭제 확인이 필요합니다.');
    this.guardSwitch();this.features.guard();
    if(this.starting||this.stopping||this.statusQueries.size||this.features.dispatches.size||this.features.runs.size||this.permissionPending.size||this.engine?.approvals?.size||this.engine?.pending?.size)throw Error('진행 중인 프로젝트 작업이 끝난 뒤 프로젝트를 삭제하세요.');
    if(this.conversations.load().chats.some(c=>c.status==='running'||c.messages.some(m=>['pending','streaming'].includes(m.status))))throw Error('진행 중인 프로젝트는 삭제할 수 없습니다.');
    const id=params.projectId,existing=this.conversations.deletedProject(id),project=existing?null:this.conversations.project(id);
    // Validate workflow storage before removing catalog data. Cleanup itself follows the atomic catalog commit.
    const workflows=this.features.workflows.list().workflows,workflowIds=existing?.workflowIds??workflows.filter(w=>this.conversations.isSameProjectPath(w.workspace,project.path)).map(w=>w.id);
    this.threadPending=true;
    try{
      await this.stop();if(this.historyFailure)throw this.historyFailure;
      const record=this.conversations.deleteProject(id,{workflowIds}),warnings=[],records=(this.conversations.load().deletedChats??[]).filter(c=>c.projectId===id),cleanup={catalogRemoved:true,conversations:records.length,sessions:{removed:0},images:{removed:0,shared:0,missing:0},workflowsRemoved:0,retryable:false,limitations:['실제 프로젝트 폴더·소스 파일·네이티브 SQLite 색인·백업·내보낸 파일·브라우저 세션과 웹 설정은 정리하지 않습니다.']};
      for(const chat of records)if(chat.cleanupPending){
        try{const result=this.cleanupDeletedConversation(chat);cleanup.sessions.removed+=result.cleanup.sessions.removed;for(const key of ['removed','shared','missing'])cleanup.images[key]+=result.cleanup.images[key];warnings.push(...(result.warnings??[]));}catch(error){warnings.push('대화 부속 정리 실패: '+error.message);}
      }
      try{const live=this.features.workflows.load(),ids=new Set(record.workflowIds),next={...live,workflows:live.workflows.filter(w=>!ids.has(w.id))};cleanup.workflowsRemoved=live.workflows.length-next.workflows.length;if(cleanup.workflowsRemoved)this.features.workflows.commit(next);}catch(error){warnings.push('프로젝트 자동 작업 정리 실패: '+error.message);}
      if(!warnings.length)try{this.conversations.completeProjectDeletion(id);}catch(error){warnings.push('프로젝트 정리 완료 상태 저장 실패: '+error.message);}
      cleanup.retryable=warnings.length>0;
      const selected=this.conversations.selectedProject();this.historyChanged(selected?.id??null,selected?.lastThreadId??null);this.emit('event',{type:'permissions-changed'});this.features.changed();
      this.flow.deleteProject(id);
      return {deleted:true,projectId:id,deletedThreadIds:records.map(c=>c.threadId),selectedProjectId:selected?.id??null,selectedThreadId:selected?.lastThreadId??null,cleanup,...(warnings.length?{warnings}: {})};
    }finally{this.threadPending=false;}
  }
  historyError(error){
    if(!this.historyFailure){this.historyFailure=Error('대화 자동 저장에 실패했습니다. 저장 공간·권한을 확인한 뒤 앱을 다시 시작하세요. '+error.message);this.emit('event',{type:'error',message:this.historyFailure.message});}
    if(this.activeTurn&&this.engine)this.engine.interrupt(this.activeTurn).catch(()=>{});
  }
  redactHistory(text){
    let value=String(text??'');if(this.engine)value=this.engine.redact?this.engine.redact(value):value;
    try{const settings=this.settings(true),key=settings.apiKeyEnv?process.env[settings.apiKeyEnv]:null;if(key)value=value.split(key).join('[REDACTED]');}catch{}
    return value;
  }
  boundedToolText(text){const value=this.redactHistory(text),bytes=Buffer.from(value,'utf8');return bytes.length<=65536?value:bytes.subarray(0,65536).toString('utf8').replace(/\uFFFD$/,'')+'\n[이하 생략: 도구 결과 저장은 64KB로 제한됩니다.]';}
  mcpFailed(item){
    const failed=value=>value&&typeof value==='object'&&(value.isError===true||value.error!==undefined&&value.error!==null&&value.error!==false);
    if(['failed','error'].includes(item.status)||failed(item)||failed(item.result)||failed(item.result?.structuredContent))return true;
    for(const part of [...(Array.isArray(item.result?.content)?item.result.content.slice(0,64):[]),...(Array.isArray(item.contentItems)?item.contentItems.slice(0,64):[])]){
      if(!['text','inputText'].includes(part?.type)||typeof part.text!=='string'||part.text.length>65536)continue;
      try{if(failed(JSON.parse(part.text)))return true;}catch{}
    }
    return false;
  }
  mcpHistoryValue(value,depth=0,budget={nodes:2048,characters:131072}){
    if(depth>8||--budget.nodes<0||budget.characters<=0)return '[이하 생략]';
    if(typeof value==='string'){
      if(/^[\s]*[\[{]/.test(value)){
        if(value.length>65536)return '[큰 JSON 결과는 저장에서 생략됩니다.]';
        try{return JSON.stringify(this.mcpHistoryValue(JSON.parse(value),depth+1,budget)).slice(0,65536);}catch{}
      }
      const text=value.slice(0,Math.min(65536,budget.characters));budget.characters-=text.length;
      return this.redactHistory(text);
    }
    if(Array.isArray(value))return value.slice(0,64).map(v=>this.mcpHistoryValue(v,depth+1,budget));
    if(value&&typeof value==='object'){
      if((value.type==='image'||value.type==='input_image'||typeof value.mimeType==='string'&&value.mimeType.startsWith('image/'))&&(typeof value.data==='string'||typeof value.image_url==='string'))return {type:'image',mimeType:typeof value.mimeType==='string'?value.mimeType:'image/png',imageDataOmitted:true};
      const result=Object.create(null);
      for(const key of Object.keys(value).slice(0,64)){
        if(budget.nodes<0||budget.characters<=0)break;
        if(key.length>128)continue;budget.characters-=key.length;
        result[key]=/^(?:password|passwd|passphrase|api[_-]?key|authorization|proxy-authorization|cookie|set-cookie|access[_-]?token|refresh[_-]?token|client[_-]?secret|csrf(?:token)?|session(?:id|token)?)$/i.test(key)?'[REDACTED]':this.mcpHistoryValue(value[key],depth+1,budget);
      }
      return result;
    }
    return ['number','boolean'].includes(typeof value)||value===null?value:null;
  }
  saveMcpTool(threadId,item,turnId,started){
    // Only fixed metadata fields are persisted. No native arguments, raw result,
    // URL or error object is copied into toolMeta.
    if(typeof item.id!=='string'||!/^[A-Za-z0-9_.-]{1,200}$/.test(item.id)||this.redactHistory(item.id)!==item.id)return;
    if(started&&this.completedTurns.has(this.turnKey(threadId,turnId)))return;
    const interrupted=['interrupted','cancelled','canceled','declined'].includes(item.status);
    const status=interrupted?'interrupted':this.mcpFailed(item)?'failed':started?'inProgress':'completed';
    const toolMeta={type:'mcpToolCall',id:item.id,status};
    for(const key of ['server','tool'])if(typeof item[key]==='string'&&/^[A-Za-z_][A-Za-z0-9_.-]{0,127}$/.test(item[key])&&this.redactHistory(item[key])===item[key])toolMeta[key]=item[key];
    if(Number.isFinite(item.durationMs)&&item.durationMs>=0&&item.durationMs<=86400000)toolMeta.durationMs=item.durationMs;
    if(status==='failed')toolMeta.isError=true;
    const parts=['mcpToolCall',toolMeta.server,toolMeta.tool,'상태: '+status];
    if(!started){
      const budget={nodes:2048,characters:131072};
      if(item.result!==undefined)parts.push(JSON.stringify(this.mcpHistoryValue(item.result,0,budget)));
      if(item.error!==undefined&&item.error!==null)parts.push(JSON.stringify(this.mcpHistoryValue({error:item.error},0,budget)));
      if(Array.isArray(item.contentItems))for(const part of item.contentItems.slice(0,64))if(['inputText','text'].includes(part?.type)&&typeof part.text==='string')parts.push(this.mcpHistoryValue(part.text,0,budget));
    }
    this.conversations.tool(threadId,{itemId:item.id,turnId,text:this.boundedToolText(parts.filter(Boolean).join('\n')),toolMeta});
  }
  flushHistory(threadId){
    clearTimeout(this.historyTimer);this.historyTimer=null;
    for(const [key,entry] of this.pendingAssistant){
      if(threadId&&entry.threadId!==threadId)continue;
      if(!this.conversations.hasChat(entry.threadId)){this.pendingAssistant.delete(key);continue;}
      const previous=this.conversations.chat(entry.threadId).messages.find(m=>m.role==='assistant'&&m.itemId===entry.itemId)?.text??'';
      this.conversations.assistant(entry.threadId,{itemId:entry.itemId,turnId:entry.turnId,text:this.redactHistory(previous+entry.text)});
      this.pendingAssistant.delete(key);
    }
    if(this.pendingAssistant.size)this.scheduleHistory();
  }
  scheduleHistory(){if(this.historyTimer||this.historyFailure)return;this.historyTimer=setTimeout(()=>{this.historyTimer=null;try{this.flushHistory();}catch(error){this.historyError(error);}},150);}
  async selectProject(project){
    const actual=canonicalProject(project.path),previous=this.settings(true),selected=this.conversations.selectedProject();
    if(path.resolve(previous.workspace)!==path.resolve(actual)||selected?.id!==project.id)await this.stop();
    const saved=this.store.save({...previous,workspace:actual});this.workspaceBound=true;
    try{this.conversations.selectProject(project.id);}catch(error){try{this.store.save(previous);}catch{}throw error;}
    this.historyChanged(project.id,project.lastThreadId);return {id:project.id,name:project.name,path:saved.workspace,updatedAt:project.updatedAt};
  }
  async loadConversation(threadId){
    const conversation=this.conversations.chat(threadId),project=this.conversations.project(conversation.projectId);
    canonicalProject(project.path);
    if(!this.backgroundLoad)await this.selectProject(project);
    const engine=await this.ensureEngine();const result=await engine.resumeThread(threadId);
    if(result?.thread?.id!==threadId)throw Error('로컬 엔진이 다른 대화를 반환하여 재개하지 않았습니다.');
    if(result.thread.cwd&&path.resolve(result.thread.cwd)!==path.resolve(project.path))throw Error('저장된 대화의 작업 폴더가 일치하지 않습니다.');
    if(result.modelProvider&&result.modelProvider!=='mydex_local')throw Error('로컬 제공자와 일치하지 않아 대화를 재개하지 않았습니다.');
    if(result.thread.historyMode&&conversation.nativeHistoryMode!==result.thread.historyMode)this.conversations.mutate(data=>{data.chats.find(c=>c.id===threadId).nativeHistoryMode=result.thread.historyMode;});
    this.threads.add(threadId);const selected=this.backgroundLoad?conversation:this.conversations.selectChat(threadId);this.historyChanged(project.id,threadId);
    return {...result,conversation:selected};
  }
  notification(event){
    const deletedId=event.params?.threadId??event.params?.conversationId??event.params?.thread?.id;
    if(this.conversations.deletedChat(deletedId)){
      this.engine?.liveTurns?.delete(deletedId);
      for(const key of this.engine?.finishedTurns??[])if(key.startsWith(deletedId+':'))this.engine.finishedTurns.delete(key);
      return;
    }
    this.observePermissionLineage(event);
    const p=event.params??{},id=p.threadId,item=p.item,actualTurnId=p.turn?.id??p.turnId,rootTurnId=p.turn?.rootTurnId,turnMapKey=typeof id==='string'&&typeof actualTurnId==='string'?id+':'+actualTurnId:null;
    if(event.method==='turn/started'&&turnMapKey){const root=typeof rootTurnId==='string'?rootTurnId:actualTurnId;this.turnRoots.set(turnMapKey,root);this.turnRoots.set(id+':'+root,root);const target=this.reviewPending?.get(id);if(target){this.reviewScopes.set(id+':'+root,target);this.reviewPending.delete(id);}}
    const turnId=turnMapKey?this.turnRoots.get(turnMapKey)??actualTurnId:actualTurnId,own=typeof id==='string'&&this.conversations.hasChat(id),previous=this.turnProgress.get(id),current=this.activeTurn&&this.activeTurn.threadId===id?this.activeTurn.turnId:previous?.active?previous.turnId:null;
    if(own&&typeof turnId==='string'){
      if(event.method==='turn/started'&&(this.completedTurns.has(this.turnKey(id,turnId))||current&&current!==turnId))return;
      if(event.method!=='turn/started'&&current&&current!==turnId)return;
      if(event.method==='turn/completed'&&!current&&previous?.turnId&&previous.turnId!==turnId)return;
    }
    if(event.method==='serverRequest/resolved'){const key=String(p.requestId),entry=this.permissionPending.get(key);if(entry)this.permissionResolvedEvent(entry);else this.permissionResolved.add(key);}
    if(event.method==='turn/completed')for(const entry of [...this.permissionPending.values()]){const active=this.engine?.liveTurns?.get(id),same=active&&(active.turnId===turnId||active.rootTurnId===turnId);if((entry.request.params?.threadId===id||entry.request.params?.conversationId===id)&&(!active||same)&&(entry.request.params?.turnId===undefined||entry.request.params.turnId===turnId||active?.turnId===entry.request.params.turnId))this.permissionResolvedEvent(entry);}
    if(own&&event.method==='turn/started'){
      this.activeTurn={threadId:id,turnId,nativeTurnId:actualTurnId};if(!previous?.active||previous.turnId!==turnId)this.progress(id,turnId,'waiting',{newTurn:true});
    }
    if(own&&current&&(!turnId||turnId===current)){
      if(event.method.startsWith('item/reasoning/')&&typeof p.delta==='string'&&p.delta.length)this.progress(id,current,'thinking');
      else if(event.method==='item/agentMessage/delta'&&typeof p.delta==='string'&&p.delta.length)this.progress(id,current,'responding');
      else if(['item/started','item/completed'].includes(event.method)&&['commandExecution','fileChange','mcpToolCall','dynamicToolCall','collabAgentToolCall','subAgentActivity','sleep'].includes(item?.type))this.progress(id,current,event.method==='item/started'?'tool':'waiting');
    }
    try{
      if(own){
        if(event.method==='turn/started')this.conversations.markStarted(id,p.turn?.id);
        else if(event.method==='item/agentMessage/delta'&&typeof p.itemId==='string'&&typeof p.delta==='string'){
          const key=id+':'+p.itemId,entry=this.pendingAssistant.get(key)??{threadId:id,itemId:p.itemId,turnId:p.turnId,text:''};entry.text+=p.delta;this.pendingAssistant.set(key,entry);this.scheduleHistory();
        }else if(event.method==='item/completed'&&item?.type==='agentMessage'&&(!item.phase||item.phase==='final_answer'||item.phase==='commentary')){
          this.pendingAssistant.delete(id+':'+item.id);const review=this.reviewResults.get(id+':'+turnId),text=this.redactHistory(item.text??'');if(!(item.phase==null&&review===text))this.conversations.assistant(id,{itemId:item.id,turnId,text,completed:true});
        }else if(event.method==='item/completed'&&item?.type==='enteredReviewMode'){
          const target=typeof item.review==='string'?item.review.slice(0,20000):'검토 범위';this.conversations.reviewEvent(id,{itemId:item.id,turnId,phase:'entered',target,text:'코드 리뷰 시작 · '+target});
        }else if(event.method==='item/completed'&&item?.type==='exitedReviewMode'){
          const text=this.redactHistory(typeof item.review==='string'?item.review:'');this.reviewResults.set(id+':'+turnId,text);if(this.reviewResults.size>64)this.reviewResults.delete(this.reviewResults.keys().next().value);this.conversations.reviewEvent(id,{itemId:item.id,turnId,phase:'exited',target:this.reviewScopes.get(id+':'+turnId)?.type??'review',text});
        }else if(['item/started','item/completed'].includes(event.method)&&item?.type==='mcpToolCall'){
          this.saveMcpTool(id,item,p.turnId,event.method==='item/started');
        }else if(event.method==='item/completed'&&['commandExecution','fileChange'].includes(item?.type)){
          const text=item.type==='commandExecution'?`명령: ${item.command??''}\n상태: ${item.status??''}${item.exitCode==null?'':', 종료 코드: '+item.exitCode}\n출력:\n${item.aggregatedOutput??''}`:`파일 변경:\n${(item.changes??[]).map(c=>`${c.path}\n${typeof c.diff==='string'?c.diff:''}`).join('\n')}\n상태: ${item.status??''}`;
          this.conversations.tool(id,{itemId:item.id,turnId:p.turnId,text:this.boundedToolText(text)});
        }else if(event.method==='item/completed'&&['plan','imageView','sleep','collabAgentToolCall','subAgentActivity','dynamicToolCall'].includes(item?.type)){
          const parts=[item.type,item.tool,item.text,item.path,item.status];
          if(item.agentsStates)parts.push(JSON.stringify(item.agentsStates));
          if(item.result)parts.push(JSON.stringify(item.result));
          if(item.contentItems)parts.push(item.contentItems.filter(c=>['inputText','text'].includes(c.type)).map(c=>c.text).join('\n'));
          this.conversations.tool(id,{itemId:item.id,turnId:p.turnId,text:this.boundedToolText(parts.filter(Boolean).join('\n'))});
        }else if(event.method==='turn/plan/updated'){
          const text=[p.explanation,...(p.plan||[]).map(step=>`${step.status}: ${step.step}`)].filter(Boolean).join('\n');
          this.conversations.tool(id,{itemId:'plan-'+p.turnId,turnId:p.turnId,text:this.boundedToolText(text)});
        }else if(event.method==='thread/goal/updated'){
          this.conversations.tool(id,{itemId:'goal-'+id,text:this.boundedToolText(`목표: ${p.goal?.objective??''}\n상태: ${p.goal?.status??''}`)});
        }else if(event.method==='turn/completed'){this.finishKnownTurn(id,turnId,p.turn?.status??'failed');this.reviewScopes.delete(id+':'+turnId);for(const key of [...this.turnRoots.keys()])if(key.startsWith(id+':')&&this.turnRoots.get(key)===turnId)this.turnRoots.delete(key);}
        else if(event.method==='error'&&p.willRetry===false&&turnId&&current===turnId)this.finishKnownTurn(id,turnId,'failed');
      }
    }catch(error){this.historyError(error);}
    const childTurns=[...(this.engine?.liveTurns?.values()??[])].filter(turn=>!this.conversations.hasChat(turn.threadId));
    this.emit('event',{type:'agents-status',active:childTurns.length});
    // Reasoning text stays out of the renderer and Mydex's conversation store.
    // The copied native engine may keep its own protocol history for resume.
    if(!event.method.startsWith('item/reasoning/')&&item?.type!=='reasoning'){
      const publicParams={...p,...(p.turn?{turn:this.publicTurn(p.turn)}:{}),...(event.method==='turn/started'&&turnId?{turnId}:{})};
      if(item?.type==='userMessage'&&Array.isArray(item.content))publicParams.item={...item,content:item.content.map(block=>['image','localImage','input_image','image_url'].includes(block?.type)?{type:'image',imageDataOmitted:true}:block)};
      this.emit('event',{type:'notification',...event,params:publicParams});
    }
  }
  async invoke(method,params={}){
    if(!params||typeof params!=='object'||Array.isArray(params))throw Error('요청 형식이 올바르지 않습니다.');
    if(['chat:fork','chat:branch-before-last','chat:export'].includes(method))this.attachments.verifyMessages(this.conversations.chat(params.threadId).messages);
    if(method.startsWith('pty:'))return this.terminals.invoke(method,params);
    if(method==='chat:steer'){
      const {threadId,text,expectedTurnId}=params;
      if(!this.activeTurn||this.activeTurn.threadId!==threadId||this.activeTurn.turnId!==expectedTurnId||typeof text!=='string'||!text.trim()||text.length>100000)throw Error('현재 실행 중인 대화와 작업을 확인하세요.');
      const result=await this.engine.sendTurn({threadId,text,expectedTurnId});
      if(result.turnId!==expectedTurnId)throw Error('엔진이 지시를 반영한 작업을 확인할 수 없습니다.');
      this.conversations.mutate(data=>{const chat=data.chats.find(row=>row.id===threadId);chat.messages.push({id:crypto.randomUUID(),turnId:expectedTurnId,role:'user',text:this.redactHistory(text),status:'completed',createdAt:new Date().toISOString()});});
      this.historyChanged(this.conversations.chat(threadId).projectId,threadId);return result;
    }
    if(method.startsWith('conversation-flow:'))return this.flow.invoke(method,params);
    if((method.startsWith('git:')||method.startsWith('project:environment')) && !['git:status','git:diff','git:log'].includes(method))return this.development.invoke(method,params);
    switch(method){
      case 'chats:delete':return this.deleteConversation(params);
      case 'projects:delete':return this.deleteProject(params);
      case 'attachments:choose':{
        if(Object.keys(params).length)throw Error('이미지 선택에는 파일 경로를 전달할 수 없습니다.');
        this.guardSwitch();if(typeof this.pickImages!=='function')throw Error('이미지 선택 창을 사용할 수 없습니다.');this.attachmentsPending=true;
        try{const files=await this.pickImages();if(files===null||files===undefined||Array.isArray(files)&&!files.length)return {attachments:[],canceled:true};return {attachments:this.attachments.fromFiles(files),canceled:false};}finally{this.attachmentsPending=false;}
      }
      case 'attachments:import':{
        this.guardSwitch();if(Object.keys(params).some(k=>k!=='images'))throw Error('이미지 데이터만 첨부할 수 있습니다.');
        return {attachments:this.attachments.import(params.images)};
      }
      case 'attachments:preview':{
        if(Object.keys(params).sort().join(',')!=='id')throw Error('이미지 첨부 ID를 확인하세요.');return this.attachments.preview(params.id);
      }
      case 'permissions:get':{
        if(Object.keys(params).some(k=>k!=='threadId'))throw Error('승인 정책 조회 필드를 확인하세요.');
        return this.permissions.get(params.threadId===undefined?undefined:this.permissionOwner(params.threadId));
      }
      case 'permissions:set':{
        if(Object.keys(params).some(k=>!['defaultMode','threadId','chatMode'].includes(k))||!['defaultMode','chatMode'].some(k=>Object.hasOwn(params,k)))throw Error('변경할 승인 정책을 지정하세요.');
        const owner=params.threadId===undefined?undefined:this.permissionOwner(params.threadId);
        const policy=this.permissions.set({defaultMode:params.defaultMode,chatMode:params.chatMode},owner);this.permissionFailure=null;this.emit('event',{type:'permissions-changed'});this.drainPermissions();return policy;
      }
      case 'ui:appearance':{
        if(!['system','light','dark'].includes(params.theme))throw Error('지원하지 않는 화면 테마입니다.');
        const result=this.setAppearance?await this.setAppearance(params.theme):{nativeSupported:false};
        return {...result,theme:params.theme};
      }
      case 'settings:get':return this.settings(true);
      case 'web:status':return this.web.status(this.settings().workspace);
      case 'web:documents-status':{
        this.guardSwitch();if(this.sessions?.browserRoutes)await this.sessions.browserRoutes.prepare(this.settings().workspace);if(Object.keys(params).length)throw Error('문서 색인 상태 요청에는 인수를 넣지 마세요.');return this.web.documentAction('status',this.settings().workspace);
      }
      case 'web:documents-refresh':{
        this.guardSwitch();if(this.sessions?.browserRoutes)await this.sessions.browserRoutes.prepare(this.settings().workspace);if(Object.keys(params).length)throw Error('문서 색인 갱신에는 인수를 넣지 마세요.');this.threadPending=true;
        try{await this.stop();return await this.web.documentAction('refresh',this.settings().workspace);}finally{this.threadPending=false;}
      }
      case 'web:session-clear':{
        this.guardSwitch();if(Object.keys(params).length)throw Error('세션 비우기에는 인수를 넣지 마세요.');const workspace=this.settings().workspace;this.threadPending=true;
        try{await this.stop();return this.web.clearSession(workspace);}finally{this.threadPending=false;}
      }
      case 'web:save':{
        this.guardSwitch();const workspace=this.settings().workspace;
        this.web.validate(params,workspace);
        if(params.enabled&&!this.web.runtimeAvailable())throw Error('웹 도구 런타임이 없습니다. 웹 도구가 포함된 Mydex 배포를 사용하세요.');
        this.threadPending=true;
        try{await this.stop();const result=this.web.save(params,workspace);this.emit('event',{type:'features-changed'});return result;}
        finally{this.threadPending=false;}
      }
      case 'settings:save':{
        this.guardSwitch();const previous=this.settings(true),value=validate({...previous,...params},this.store.workspace,{allowMissingWorkspace:true});
        if(typeof value.workspace==='string'&&this.conversations.isWorkspaceDeleted(value.workspace)&&!this.conversations.isSameProjectPath(value.workspace,previous.workspace??''))throw Error('삭제한 프로젝트 폴더는 프로젝트 추가에서 명시적으로 다시 추가하세요.');
        let workspaceAvailable=false;try{workspaceAvailable=typeof value.workspace==='string'&&fs.statSync(value.workspace).isDirectory();}catch{}
        const explicitlyBound=!this.historyLanding||this.workspaceBound||(typeof params.workspace==='string'&&params.workspace!==previous.workspace);
        const project=!workspaceAvailable||!explicitlyBound||this.conversations.isWorkspaceDeleted(value.workspace)?null:this.conversations.ensureProject(value.workspace);this.threadPending=true;
        try{await this.stop();const saved=this.store.save(value);
          try{if(project){this.conversations.selectProject(project.id);this.workspaceBound=true;}}catch(error){try{this.store.save(previous);}catch{}throw error;}
          this.historyChanged(project?.id??null,project?.lastThreadId??null);return saved;
        }finally{this.threadPending=false;}
      }
      case 'projects:list':return this.conversations.listProjects();
      case 'chats:recent':if(Object.keys(params).some(k=>k!=='includeArchived'))throw Error('최근 대화 조회 옵션을 확인하세요.');return this.conversations.recentChats(params);
      case 'chats:get':if(Object.keys(params).join(',')!=='threadId'||typeof params.threadId!=='string')throw Error('대화 ID를 확인하세요.');return this.conversations.chatDetails(params.threadId);
      case 'projects:relink':{
        this.guardSwitch();if(Object.keys(params).join(',')!=='projectId'||typeof params.projectId!=='string')throw Error('다시 연결할 프로젝트를 확인하세요.');
        const project=this.conversations.project(params.projectId),selected=this.conversations.selectedProject();
        const chosen=await this.pickWorkspace?.();if(!chosen)return {canceled:true,projectId:project.id};
        this.guardSwitch();
        if(this.sessions&&[...this.sessions.controllers].some(c=>this.sessions.inUse(c)||c.activeTurn||c.permissionPending?.size||c.engine?.pending?.size))throw Error('다른 대화나 로컬 작업이 진행 중입니다. 작업이 끝난 뒤 다시 연결하세요.');
        const {WorkspaceServices}=require('./workspace-services.cjs'),candidate=new WorkspaceServices({workspace:chosen,protectedPaths:[this.dataRoot]}),root=path.resolve(this.dataRoot),relative=path.relative(root,candidate.realWorkspace),reverse=path.relative(candidate.realWorkspace,root);
        if(relative===''||(!relative.startsWith('..'+path.sep)&&relative!=='..'&&!path.isAbsolute(relative))||reverse===''||(!reverse.startsWith('..'+path.sep)&&reverse!=='..'&&!path.isAbsolute(reverse)))throw Error('앱 전용 데이터 폴더를 프로젝트로 선택할 수 없습니다.');
        this.threadPending=true;
        try{
          for(const c of this.sessions?.controllers??[this]){
            if(c.engine&&this.conversations.isSameProjectPath(c.engine.options.cwd,project.path))await c.stop();
          }
          const updated=this.conversations.relinkProject(project.id,chosen);if(selected?.id===updated.id){const previous=this.settings(true);try{this.store.save({...previous,workspace:updated.path});if(this.workspaceBound)this.pinWorkspace?.(updated.path);}catch(error){this.conversations.restoreProjectPath(updated.id,project.path);throw error;}}this.historyChanged(updated.id,updated.lastThreadId);return {canceled:false,projectId:updated.id,id:updated.id,name:updated.name,path:updated.path,updatedAt:updated.updatedAt,available:true};}
        finally{this.threadPending=false;}
      }
      case 'projects:select':{this.guardSwitch();const project=this.conversations.ensureProject(params.path);this.threadPending=true;try{return await this.selectProject(project);}finally{this.threadPending=false;}}
      case 'chats:list':{const project=this.historyProject();if(params.projectId===undefined&&!project)return {chats:[],selectedThreadId:null};return this.conversations.listChats(params.projectId??project.id,{includeArchived:params.includeArchived===true});}
      case 'chat:deselect':{this.guardSwitch();const project=this.historyProject();this.conversations.deselect();this.historyChanged(project?.id??null,null);return {selectedThreadId:null};}
      case 'chat:resume':{
        this.guardSwitch();this.conversations.chat(params.threadId);this.threadPending=true;
        try{return await this.loadConversation(params.threadId);}finally{this.threadPending=false;}
      }
      case 'workspace:pick':{const value=await this.pickWorkspace?.();return {path:value??null};}
      case 'tools:list':return {model:this.settings(true).model,tools:this.offeredTools};
      case 'models:list':return this.listModels();
      case 'connection:test':return this.testConnection();
      case 'chat:start':{
        this.guardSwitch();if(this.historyLanding&&!this.workspaceBound&&!params.projectId)throw Error('프로젝트 폴더를 선택하세요.');let project=this.historyProject();
        if(!project&&!params.projectId)throw Error('프로젝트를 먼저 추가하거나 선택하세요.');
        this.threadPending=true;
        try{if(params.projectId&&params.projectId!==project?.id){project=this.conversations.project(params.projectId);await this.selectProject(project);}
          const engine=await this.ensureEngine();const result=await engine.startThread();
          if(typeof result?.thread?.id!=='string')throw Error('로컬 엔진이 대화 ID를 반환하지 않았습니다.');
          this.threads.add(result.thread.id);const conversation=this.conversations.createChat(result.thread.id,project.id,{nativeHistoryMode:result.thread.historyMode});this.historyChanged(project.id,result.thread.id);return {...result,conversation};
        }finally{this.threadPending=false;}
      }
      case 'chat:send':{
        if(Object.keys(params).some(k=>!['threadId','text','skillPaths','imageIds'].includes(k)))throw Error('메시지 입력 필드를 확인하세요.');
        const conversation=this.conversations.chat(params.threadId),project=this.conversations.project(conversation.projectId);
        const actual=canonicalProject(project.path),activeWorkspace=canonicalProject(this.settings(true).workspace);
        if(!this.conversations.isSameProjectPath(actual,activeWorkspace))throw Error('대화 프로젝트가 현재 실행 폴더와 다릅니다. 대화를 다시 열어 작업 폴더를 맞추세요.');
        if(this.activeTurn||this.turnPending||this.threadPending||this.attachmentsPending||this.engine?.liveTurns?.size||this.features.terminalPending)throw Error('현재 응답 또는 로컬 에이전트가 진행 중입니다.');
        if(this.historyFailure)throw this.historyFailure;
        const images=this.attachments.resolveIds(params.imageIds===undefined?[]:params.imageIds);
        this.attachments.verifyMessages(conversation.messages);
        if(typeof params.text!=='string'||!params.text.trim()&&!images.length||params.text.length>1000000)throw Error('메시지 길이를 확인하세요.');
        this.turnPending=true;let requestBegan=false;
        try{
          if(!this.threads.has(params.threadId)){this.threadPending=true;try{await this.loadConversation(params.threadId);}finally{this.threadPending=false;}this.turnPending=true;}
          const engine=await this.ensureEngine();
          // Recheck after asynchronous engine setup, before either history or native input changes.
          const checked=this.attachments.resolveIds(images.map(image=>image.metadata.id));this.attachments.verifyMessages(conversation.messages);
          this.conversations.beginTurn(params.threadId,this.redactHistory(params.text),checked.map(image=>image.metadata),{select:!this.sessions||(this===this.sessions.current && this.viewThreadId===params.threadId)});requestBegan=true;this.historyChanged(conversation.projectId,params.threadId);this.progress(params.threadId,null,'waiting',{newTurn:true});
          const roleContext=typeof this.roleContext==='string'?this.roleContext:'';this.roleContext=null;
          const options={threadId:params.threadId,text:params.text+(this.sessions?.ide?.context(this,params.threadId)||'')+roleContext,...(params.skillPaths!==undefined?{skillPaths:params.skillPaths}:{}),...(checked.length?{images:checked.map(image=>image.dataUrl)}:{})};
          const result=await engine.sendTurn(await this.flow.prepareTurn(options));
          if(typeof result?.turn?.id!=='string'||!result.turn.id||result.turn.id.length>200||!['inProgress','completed','failed','interrupted','cancelled','canceled'].includes(result.turn.status))throw Error('로컬 엔진이 유효한 작업 상태를 반환하지 않았습니다.');
          if(!this.completedTurns.has(this.turnKey(params.threadId,result.turn.id))){
            this.conversations.markStarted(params.threadId,result.turn.id);
            if(result.turn.status==='inProgress'){this.activeTurn={threadId:params.threadId,turnId:result.turn.id};const progress=this.turnProgress.get(params.threadId);if(progress?.turnId!==result.turn.id)this.progress(params.threadId,result.turn.id,'waiting',{source:'turn-reply'});}
            else this.finishKnownTurn(params.threadId,result.turn.id,result.turn.status,{source:'turn-reply'});
          }
          if(this.historyFailure)throw this.historyFailure;return {...result,turn:this.publicTurn(result.turn)};
        }catch(error){
          if(!requestBegan)throw error;
          const known=this.turnProgress.get(params.threadId);
          if(!this.historyFailure&&this.activeTurn?.threadId===params.threadId&&this.engine?.state==='ready'&&known?.active){
            // An acknowledged native start remains real work even if its RPC reply
            // was lost. Preserve cancellation and do not offer a duplicate send.
            return {turn:{id:this.activeTurn.turnId,status:'inProgress'},progress:this.progressSnapshot(params.threadId),warning:'작업 시작 응답 대신 확인된 로컬 실행 상태를 사용했습니다.'};
          }
          if(!this.historyFailure&&known?.turnId&&!known.active&&this.completedTurns.has(this.turnKey(params.threadId,known.turnId)))return {turn:{id:known.turnId,status:known.phase==='completed'?'completed':known.phase==='interrupted'?'interrupted':'failed'},progress:this.progressSnapshot(params.threadId)};
          // A failed start with no native acknowledgement must not leave an
          // unknown background request able to start after the UI reports failure.
          try{await this.engine?.stop();}catch{}
          try{if(this.conversations.chat(params.threadId).status==='running')this.conversations.finishTurn(params.threadId,'failed');if(this.activeTurn?.threadId===params.threadId)this.activeTurn=null;this.progress(params.threadId,known?.turnId,'failed',{source:'turn-reply'});}catch(persistError){this.historyError(persistError);}throw error;
        }
        finally{this.turnPending=false;}
      }
      case 'chat:status':return this.status(params);
      case 'chat:cancel':{
        if(!this.engine||(!this.activeTurn&&!this.engine.liveTurns?.size))throw Error('중단할 응답이 없습니다.');
        const active=this.activeTurn,previous=active&&this.turnProgress.get(active.threadId)?.phase;
        if(active)this.progress(active.threadId,active.turnId,'stopping');
        try{
          const result=await(this.engine.interruptAll?this.engine.interruptAll(active):this.engine.interrupt(active));
          if(active&&result?.failed?.some(value=>value.threadId===active.threadId&&value.turnId===active.turnId)&&this.activeTurn?.turnId===active.turnId)this.progress(active.threadId,active.turnId,previous==='stopping'?'waiting':previous??'waiting');
          return result;
        }catch(error){if(active&&this.activeTurn?.turnId===active.turnId)this.progress(active.threadId,active.turnId,previous==='stopping'?'waiting':previous??'waiting');throw error;}
      }
      case 'approval:respond':{
        if(!this.engine)throw Error('로컬 엔진이 실행 중이 아닙니다.');
        return this.permissionResponse(params,'native');
      }
      case 'elicitation:respond':{if(!this.engine)throw Error('로컬 엔진이 실행 중이 아닙니다.');return this.permissionResponse(params,'web');}
      case 'input:respond':{
        if(!this.engine)throw Error('로컬 엔진이 실행 중이 아닙니다.');
        const request=this.engine.approvals?.get(String(params.requestId)),result=this.engine.respondInput(params),threadId=request?.params?.threadId;
        if(this.activeTurn&&this.activeTurn.threadId===threadId&&this.turnProgress.get(threadId)?.phase==='approval')this.progress(threadId,this.activeTurn.turnId,'waiting');return result;
      }
      default:return this.features.invoke(method,params);
    }
  }
  async listModels(){
    const s=this.store.get();const key=this.key(s);
    const response=await localRequest(s.baseUrl,'/models',{timeoutMs:s.timeoutMs,headers:key?{authorization:'Bearer '+key}:{}});
    if(response.status<200||response.status>=300)throw Error('로컬 모델 목록 요청 실패 (HTTP '+response.status+'). 모델 ID를 직접 입력할 수 있습니다.');
    let data;try{data=JSON.parse(response.body.toString('utf8'));}catch{throw Error('로컬 서버가 JSON 모델 목록을 반환하지 않았습니다.');}
    return {models:modelIds(data)};
  }
  async testConnection(){
    const s=this.store.get();
    if(!s.model){const result=await this.listModels();return {ok:true,...result,inferenceChecked:false,message:'로컬 모델 목록 연결을 확인했습니다. 모델을 선택한 뒤 다시 테스트하면 Responses 응답을 확인합니다.'};}
    const key=this.key(s);
    const response=await localRequest(s.baseUrl,'/responses',{method:'POST',timeoutMs:s.timeoutMs,headers:{'content-type':'application/json',...(key?{authorization:'Bearer '+key}:{})},body:JSON.stringify(applyReasoningControls({model:s.model,input:'Reply with OK.',max_output_tokens:8,stream:false,store:false},s))});
    if(response.status<200||response.status>=300)throw Error('로컬 Responses 요청 실패 (HTTP '+response.status+'). API 주소와 모델·프로토콜을 확인하세요.');
    let data;try{data=JSON.parse(response.body.toString('utf8'));}catch{throw Error('서버가 JSON Responses 응답을 반환하지 않았습니다.');}
    if(!Array.isArray(data.output)&&typeof data.output_text!=='string')throw Error('서버의 Responses 응답 형식이 호환되지 않습니다.');
    return {ok:true,inferenceChecked:true,message:'로컬 Responses 응답을 확인했습니다. 도구 호출·스트리밍 호환은 실제 대화에서 별도로 확인합니다.'};
  }
  async ensureEngine(){
    const configuration=this.settings();if(typeof configuration.workspace!=='string'||!configuration.workspaceAvailable)throw Error('프로젝트 폴더를 선택하거나 다시 연결하세요.');canonicalProject(configuration.workspace);
    if(this.engine?.state==='ready')return this.engine;
    if(this.starting)return this.starting;
    this.starting=this._startEngine().finally(()=>{this.starting=null;});return this.starting;
  }
  roleToolVisible(threadId){
    const active=this.activeTurn;
    if(!active||active.threadId!==threadId||!this.sessions?.roles||this.roleProfile||
      this.reviewPending?.has(threadId)||this.reviewScopes.has(this.turnKey(threadId,active.turnId)))return false;
    try{
      const {project}=this.sessions.roles.parentProject(threadId);
      return this.sessions.roles.project(project.id).row.enabled===true;
    }catch{return false;}
  }
  async dynamicRoleTool(request){
    try{
      if(!this.sessions?.roles||this.roleProfile||request.namespace!=='mydex_roles'||request.tool!=='delegate'||typeof request.threadId!=='string'||typeof request.turnId!=='string'||this.activeTurn?.threadId!==request.threadId||this.activeTurn?.turnId!==request.turnId)throw Error('역할 도구 요청의 부모 대화나 작업을 확인할 수 없습니다.');
      if(!this.roleToolVisible(request.threadId))throw Error('현재 프로젝트와 작업에서 자동 역할 위임이 비활성화되어 있습니다.');
      const input=request.arguments;if(!input||typeof input!=='object'||Array.isArray(input))throw Error('역할 위임 입력 형식이 올바르지 않습니다.');
      const allowed=new Set(['role','task','model','effort']);if(Object.keys(input).some(key=>!allowed.has(key)))throw Error('역할 위임 입력 필드를 확인하세요.');
      return await this.sessions.roles.delegate({...input,threadId:request.threadId},{pausedTurnId:request.turnId});
    }catch(error){return {schemaVersion:1,status:'failed',error:String(error.message??error).slice(0,1000)};}
  }
  async _startEngine(){
    if(!this.historyProject())throw Error('프로젝트를 먼저 추가하거나 선택하세요.');
    const generation=this.generation+1;
    await this.stop();
    if(generation!==this.generation)throw Error('로컬 엔진 시작이 취소되었습니다.');
    const configuration=this.settings();
    if(this.sessions?.browserRoutes && this.web.status(configuration.workspace).enabled)await this.sessions.browserRoutes.prepare(configuration.workspace);
    const s=this.web.engineSettings(configuration);if(!s.model)throw Error('모델 ID를 입력하고 저장하세요.');
    this.offeredTools=[];this.emit('event',{type:'tool-catalog',model:s.model,tools:[]});
    if(!fs.existsSync(this.enginePath))throw Error('복사한 로컬 엔진을 찾을 수 없습니다. 배포 폴더를 확인하세요.');
    const proxy=new LocalProxy(s,{apiKey:this.key(s),roleToolVisible:threadId=>this.roleToolVisible(threadId),onTools:tools=>{if(this.proxy!==proxy)return;this.offeredTools=tools;this.emit('event',{type:'tool-catalog',model:s.model,tools});},onToolDiagnostic:diagnostic=>{if(this.proxy===proxy)this.emit('event',{type:'tool-diagnostic',...diagnostic});}});this.proxy=proxy;
    let engine;
    try{
      const baseUrl=await proxy.start();const home=path.join(this.dataRoot,'engine');
      if(generation!==this.generation)throw Error('로컬 엔진 시작이 취소되었습니다.');
      // Keep the shared history home independent from concurrently running project proxies.
      const processConfig=this.sessions ? require('./settings.cjs').nativeProcessConfig(s,baseUrl) : undefined;
      let roleTransportEnabled=false;
      if(processConfig&&!this.roleProfile){
        const bridge=require('./role-transport.cjs').roleTransportConfig({enginePath:this.enginePath,nodePath:this.web.nodePath});
        processConfig.push(bridge);roleTransportEnabled=true;
      }
      if(processConfig) writeEngineConfig(home,{...s,model:'mydex-local',contextWindow:16384,timeoutMs:60000,localMcpServers:[]},'http://127.0.0.1:1/v1');
      else writeEngineConfig(home,s,baseUrl);
      engine=new this.EngineClass({executablePath:this.enginePath,home,processConfig,cwd:s.workspace,baseUrl,model:s.model,timeoutMs:s.timeoutMs,contextWindow:s.contextWindow,localMcpServers:s.localMcpServers??[],roleTransportEnabled,disableNativeAgents:!!this.roleProfile,dynamicToolHandler:request=>this.dynamicRoleTool(request)});
      this.engine=engine;
      const builtin=s.localMcpServers?.find(server=>server.id==='mydex_web');
      if(builtin&&builtin.enabled===true&&builtin.workspace===this.web.project(s.workspace)&&this.web.status(s.workspace).enabled&&builtin.command===this.web.nodePath&&builtin.args?.length===3&&builtin.args[0]===this.web.entryPath&&builtin.args[1]==='--config'&&builtin.args[2]===path.join(this.dataRoot,'web-runtime',this.web.id(s.workspace)+'.json'))this.trustedWebEngine=engine;
      engine.on('notification',event=>{if(this.engine===engine)this.notification(event);});
      engine.on('serverRequest',event=>{if(this.engine===engine)this.receivePermission(event,engine);});
      engine.on('diagnostic',event=>{if(this.engine===engine&&event.type==='engine-error')this.emit('event',{type:'error',message:event.message});});
      engine.on('exit',event=>{
        if(this.engine!==engine)return;
        this.features.engineEnded();
        try{this.flushHistory();this.interruptSavedTurns();}catch(error){this.historyError(error);}
        this.engine=null;if(this.proxy===proxy)this.proxy=null;
        this.clearPermissionState();
        this.cleanup=proxy.stop().catch(()=>{});
        this.activeTurn=null;this.turnPending=false;this.threads.clear();
        for(const [threadId,progress]of this.turnProgress)if(progress.active)this.progress(threadId,progress.turnId,'interrupted');
        this.emit('event',{type:'agents-status',active:0});
        if(!this.stopping)this.emit('event',{type:'engine-exit',message:'로컬 엔진이 종료되었습니다. 다시 전송하면 새로 시작합니다.',...event});
      });
      await engine.start();
      if(generation!==this.generation||this.engine!==engine)throw Error('로컬 엔진 시작이 취소되었습니다.');
      return engine;
    }catch(error){
      if(this.engine===engine)this.engine=null;if(this.proxy===proxy)this.proxy=null;
      await engine?.stop();await proxy.stop();throw error;
    }
  }
  interruptSavedTurns(){
    const active=new Set([...this.turnProgress].filter(([,p])=>p.active).map(([id])=>id));
    if(this.activeTurn)active.add(this.activeTurn.threadId);
    this.conversations.interruptRunning(this.sessions?active:undefined);
  }
  async stop(){
    this.stopping=true;this.generation++;this.projectMemory?.stop();
    this.clearPermissionState();
    try{
      await this.features.engineStopping();
      try{this.flushHistory();this.interruptSavedTurns();}catch(error){this.historyError(error);}
      const engine=this.engine,proxy=this.proxy;this.engine=null;this.proxy=null;await engine?.stop();await proxy?.stop();await this.cleanup;this.threads.clear();this.completedTurns.clear();this.activeTurn=null;this.turnPending=false;
      for(const [threadId,progress]of this.turnProgress)if(progress.active)this.progress(threadId,progress.turnId,'interrupted');
      this.offeredTools=[];this.emit('event',{type:'agents-status',active:0});this.emit('event',{type:'tool-catalog',tools:[]});
    }
    finally{this.stopping=false;}
  }
}
module.exports={Controller};
