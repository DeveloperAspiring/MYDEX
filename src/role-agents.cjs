'use strict';

const fs=require('node:fs');
const path=require('node:path');
const crypto=require('node:crypto');
const {atomicWrite}=require('./settings.cjs');

const ROLES=Object.freeze({
  implementation:'Implement the requested change in the selected project. Inspect the relevant files, make the smallest complete implementation, and report changed files, decisions, and any checks run.',
  verification:'Independently verify the requested change in the selected project. Run only relevant checks, inspect the results, and report concrete evidence, failures, and remaining uncertainty.',
  troubleshooting:'Diagnose the reported problem in the selected project. Trace the likely cause, make a fix only when clearly requested by the parent task, and report evidence and remaining risks.',
});
const ROLE_NAMES=new Set(Object.keys(ROLES));
const EFFORTS=new Set(['inherit','default','none','low','medium','high']);
const STATES=new Set(['queued','starting','running','completed','failed','cancelled','interrupted']);
const id=()=>crypto.randomUUID();
const clone=value=>JSON.parse(JSON.stringify(value));
const validId=value=>typeof value==='string'&&value.length>0&&value.length<=200&&!/[\u0000-\u001f]/.test(value);
const bounded=(value,max,label)=>{if(typeof value!=='string'||!value.trim()||Buffer.byteLength(value,'utf8')>max)throw Error(label);return value.trim();};
const empty=()=>({version:1,projects:[],jobs:[],toolThreads:[]});

class RoleAgents {
  constructor({dataRoot,conversations,sessions,getModels,getSettings,emit=()=>{}}={}){
    if(!dataRoot||!conversations||!sessions)throw Error('Role agents require the local data root, conversation store, and chat sessions.');
    this.file=path.join(dataRoot,'role-agents.json');this.conversations=conversations;this.sessions=sessions;this.getModels=getModels;this.getSettings=getSettings;this.emit=emit;
    this.queue=[];this.active=null;this.controllers=new Map();this.waiters=new Map();this.closed=false;
    this.state=this.read();let recovered=false;for(const job of this.state.jobs)if(['queued','starting','running'].includes(job.status)){job.status='interrupted';job.result=null;job.error='The app restarted before this role chat was confirmed complete. Retry explicitly to continue.';job.updatedAt=new Date().toISOString();recovered=true;}if(recovered)this.save();
  }
  read(){
    if(!fs.existsSync(this.file))return empty();
    try{
      if(fs.statSync(this.file).size>8*1024*1024)throw Error('Role record limit exceeded.');
      const value=JSON.parse(fs.readFileSync(this.file,'utf8'));
      if(!value||value.version!==1||!Array.isArray(value.projects)||!Array.isArray(value.jobs)||value.projects.length>10000||value.jobs.length>10000||value.toolThreads!==undefined&&(!Array.isArray(value.toolThreads)||value.toolThreads.length>100000||value.toolThreads.some(threadId=>!validId(threadId))))throw Error('Role record format is invalid.');
      const projects=new Set();for(const row of value.projects){if(!row||!validId(row.projectId)||projects.has(row.projectId)||typeof row.workspace!=='string'||!path.isAbsolute(row.workspace)||typeof row.enabled!=='boolean'||!row.roles||typeof row.roles!=='object'||Array.isArray(row.roles))throw Error('Role preferences are invalid.');projects.add(row.projectId);for(const [name,pref]of Object.entries(row.roles)){if(!ROLE_NAMES.has(name)||!pref||typeof pref!=='object'||(pref.model!==null&&typeof pref.model!=='string')||!EFFORTS.has(pref.effort))throw Error('Role preference entry is invalid.');}}
      const jobs=new Set();for(const job of value.jobs){if(!job||!validId(job.jobId)||jobs.has(job.jobId)||!validId(job.parentThreadId)||job.childThreadId!==null&&!validId(job.childThreadId)||!validId(job.projectId)||!ROLE_NAMES.has(job.role)||!STATES.has(job.status)||typeof job.workspace!=='string'||!path.isAbsolute(job.workspace)||typeof job.task!=='string'||typeof job.createdAt!=='string'||typeof job.updatedAt!=='string'||typeof job.model!=='string'||typeof job.effort!=='string'||job.result!==null&&typeof job.result!=='string')throw Error('Role job entry is invalid.');jobs.add(job.jobId);}
      return value;
    }catch(error){throw Error('Role job storage could not be read safely: '+error.message);}
  }
  save(){const serialized=JSON.stringify(this.state,null,2);if(Buffer.byteLength(serialized,'utf8')>7*1024*1024)throw Error('역할 작업 저장소가 7MiB 한도를 넘었습니다. 완료 작업을 정리한 뒤 다시 시도하세요.');atomicWrite(this.file,serialized);}
  project(projectId){
    const project=this.conversations.project(projectId),workspace=path.resolve(project.path);
    let row=this.state.projects.find(value=>value.projectId===projectId);
    if(!row){row={projectId,workspace,enabled:false,roles:Object.fromEntries([...ROLE_NAMES].map(name=>[name,{model:null,effort:'inherit'}])),updatedAt:new Date().toISOString()};this.state.projects.push(row);}
    else if(!this.conversations.isSameProjectPath(row.workspace,workspace)){
      // Model choices belong to the project; automatic delegation was enabled for a specific folder.
      row.workspace=workspace;row.enabled=false;row.updatedAt=new Date().toISOString();this.save();
    }
    return {project,row};
  }
  async preferencesGet(params={}){
    const projectId=params.projectId??this.parentProject(params.threadId).project.id;
    const {project,row}=this.project(projectId);
    let modelList=[];try{modelList=await this.getModels?.(project.path)??[];}catch{}
    const settings=this.getSettings?.(project.path)??{};
    return {projectId,workspace:project.path,enabled:row.enabled,automaticEnabled:row.enabled,automaticAvailable:this.sessions.roleTransportConfigured?.()===true,roles:clone(row.roles),models:modelList,defaultModel:settings.model??'',defaultEffort:settings.reasoningSupport==='strata'?settings.reasoningEffort??'default':'default',reasoningSupport:settings.reasoningSupport??'unverified',nativeThreadsOnly:false};
  }
  async preferencesSave(params={}){
    if(Object.keys(params).some(key=>!['projectId','enabled','roles'].includes(key))||typeof params.projectId!=='string'||typeof params.enabled!=='boolean'||!params.roles||typeof params.roles!=='object'||Array.isArray(params.roles))throw Error('Choose role preferences for a project.');
    const {project,row}=this.project(params.projectId);
    if(Object.keys(params.roles).some(key=>!ROLE_NAMES.has(key)))throw Error('Unknown role profile.');
    const models=await this.getModels?.(project.path)??[],known=new Set(models);
    const roles={...row.roles};
    for(const [name,pref]of Object.entries(params.roles)){
      if(!pref||typeof pref!=='object'||Array.isArray(pref)||Object.keys(pref).some(key=>!['model','effort'].includes(key)))throw Error('Role preference fields are invalid.');
      const model=pref.model===undefined?roles[name]?.model??null:pref.model;
      const effort=pref.effort===undefined?roles[name]?.effort??'inherit':pref.effort;
      if(model!==null&&(typeof model!=='string'||model.length>256||/[\u0000-\u001f\u007f]/.test(model)||known.size&&!known.has(model)))throw Error('Choose a model returned by this project’s local model server.');
      if(!EFFORTS.has(effort))throw Error('Choose a supported reasoning effort.');
      roles[name]={model,effort};
    }
    row.roles=roles;row.enabled=params.enabled;row.updatedAt=new Date().toISOString();this.save();this.changed(row.projectId);return this.preferencesGet({projectId:row.projectId});
  }
  parentProject(threadId){
    if(!validId(threadId))throw Error('Choose a saved parent chat.');
    const chat=this.conversations.chat(threadId),project=this.conversations.project(chat.projectId);
    if(chat.roleAgentParentThreadId||chat.roleAgentJobId||this.state.jobs.some(job=>job.childThreadId===threadId))throw Error('역할 대화는 새 역할 작업의 부모가 될 수 없습니다.');
    return {chat,project};
  }
  validateDispatch(params,{source='user'}={}){
    if(!params||typeof params!=='object'||Array.isArray(params)||Object.keys(params).some(key=>!['threadId','role','task','model','effort','source'].includes(key)))throw Error('Role dispatch fields are invalid.');
    const {chat,project}=this.parentProject(params.threadId);
    if(!ROLE_NAMES.has(params.role))throw Error('Choose implementation, verification, or troubleshooting.');
    const task=bounded(params.task,40000,'역할 작업은 40KB 이하로 입력하세요.');
    if(params.source!==undefined&&params.source!==source)throw Error('역할 작업 요청 출처를 확인할 수 없습니다.');
    if(source==='parent'){
      const preference=this.project(project.id).row;
      if(!preference.enabled)throw Error('이 프로젝트에서 모델의 역할 위임이 꺼져 있습니다. 역할 설정에서 모델 위임을 켜세요.');
    }
    const preference=this.project(project.id).row.roles[params.role];
    const settings=this.getSettings?.(project.path)??{};
    const requestedModel=params.model??preference.model??settings.model;
    const requestedEffort=params.effort??preference.effort??'inherit';
    if(typeof requestedModel!=='string'||!requestedModel.trim()||requestedModel.length>256||/[\u0000-\u001f\u007f]/.test(requestedModel))throw Error('이 역할에 사용할 로컬 모델을 선택하세요.');
    if(!EFFORTS.has(requestedEffort))throw Error('지원되는 추론 단계를 선택하세요.');
    const actualEffort=settings.reasoningSupport==='strata'?(requestedEffort==='inherit'?settings.reasoningEffort??'default':requestedEffort):'default';
    return {chat,project,task,role:params.role,model:requestedModel,requestedEffort,actualEffort,reasoningSupport:settings.reasoningSupport??'unverified',source};
  }
  async dispatch(params,{source='user',pausedTurnId=null}={}){
    const values=this.validateDispatch(params,{source});
    const known=await this.getModels?.(values.project.path)??[];
    const selectedModel=params.model??this.project(values.project.id).row.roles[values.role].model;
    if(selectedModel!==null&&selectedModel!==undefined&&!known.includes(values.model))throw Error('선택한 역할 모델이 로컬 모델 서버의 현재 모델 목록에 없습니다. 모델 연결을 확인하고 다시 선택하세요.');
    const parentController=this.sessions.owner(values.chat.id)??this.sessions.first;
    const task=parentController.redactHistory?.(values.task)??values.task;
    if(!this.conversations.hasChat(values.chat.id)||!this.conversations.isSameProjectPath(this.conversations.project(values.chat.projectId).path,values.project.path))throw Error('부모 대화가 변경되어 역할 작업을 시작하지 않았습니다.');
    if(source==='parent'&&(!pausedTurnId||parentController.activeTurn?.threadId!==values.chat.id||parentController.activeTurn.turnId!==pausedTurnId))throw Error('부모 대화 작업이 끝나거나 변경되어 역할 작업을 시작하지 않았습니다.');
    const outstanding=this.state.jobs.filter(job=>job.parentThreadId===values.chat.id&&['queued','starting','running'].includes(job.status));
    if(outstanding.length>=4)throw Error('이 부모 대화에는 역할 작업을 최대 4개까지 대기 또는 실행할 수 있습니다. 기존 작업이 끝난 뒤 다시 시도하세요.');
    if(this.state.jobs.filter(job=>['queued','starting','running'].includes(job.status)).length>=32)throw Error('역할 대기열이 가득 찼습니다. 실행 중인 역할 작업이 끝난 뒤 다시 시도하세요.');
    const now=new Date().toISOString(),job={schemaVersion:1,jobId:id(),parentThreadId:values.chat.id,childThreadId:null,projectId:values.project.id,workspace:path.resolve(values.project.path),role:values.role,model:values.model,requestedEffort:values.requestedEffort,effort:values.actualEffort,reasoningSupport:values.reasoningSupport,status:'queued',task,result:null,error:null,source:values.source,createdAt:now,updatedAt:now,deliveredAt:null,turnId:null,pausedTurnId};
    this.state.jobs.push(job);this.trim();this.save();this.queue.push(job.jobId);this.changed(job.projectId,job.parentThreadId,job.jobId);this._schedule();return this.public(job);
  }
  trim(){const terminal=this.state.jobs.filter(job=>!['queued','starting','running'].includes(job.status));const remove=terminal.slice(0,Math.max(0,terminal.length-64));const ids=new Set(remove.map(job=>job.jobId));this.state.jobs=this.state.jobs.filter(job=>!ids.has(job.jobId));if((this.state.toolThreads??[]).length>100000)this.state.toolThreads=this.state.toolThreads.slice(-100000);}
  find(threadId,jobId){this.parentProject(threadId);const jobs=this.state.jobs.filter(job=>job.parentThreadId===threadId);if(jobId===undefined)return jobs;if(!validId(jobId))throw Error('Role job ID is invalid.');const job=jobs.find(value=>value.jobId===jobId);if(!job)throw Error('This role job does not belong to the selected parent chat.');return [job];}
  public(job){return {schemaVersion:1,jobId:job.jobId,parentThreadId:job.parentThreadId,childThreadId:job.childThreadId,projectId:job.projectId,workspace:job.workspace,role:job.role,model:job.model,actualModel:job.actualModel??job.model,requestedEffort:job.requestedEffort,effort:job.effort,status:job.status,task:job.task,result:job.result,error:job.error,source:job.source,createdAt:job.createdAt,updatedAt:job.updatedAt,deliveredAt:job.deliveredAt};}
  list(params={}){
    const child=this.jobForChild(params.threadId),parentThreadId=child?.parentThreadId??params.threadId;
    const jobs=this.find(parentThreadId).map(job=>this.public(job));
    return {parentThreadId,childThreadId:child?.childThreadId??null,currentIsChild:!!child,...(child?{jobId:child.jobId,role:child.role,status:child.status}:{}),automaticAvailable:this.sessions.roleTransportConfigured?.()===true,jobs};
  }
  context(params={}){
    if(!validId(params.threadId))throw Error('역할 대화 ID가 올바르지 않습니다.');
    const job=this.jobForChild(params.threadId);
    if(!job)throw Error('선택한 대화는 연결된 역할 대화가 아닙니다.');
    return {parentThreadId:job.parentThreadId,jobId:job.jobId,role:job.role,status:job.status,task:job.task,result:job.result,childThreadId:job.childThreadId};
  }
  childrenForParent(threadId){return this.state.jobs.filter(job=>job.parentThreadId===threadId&&job.childThreadId);}
  jobsForProject(projectId){return this.state.jobs.filter(job=>job.projectId===projectId);}
  result(params={}){const jobs=this.find(params.threadId,params.jobId);if(!jobs.length)throw Error('Choose a role job.');return this.public(jobs[0]);}
  status(params={}){return this.result(params);}
  changed(projectId,threadId,jobId){this.emit({type:'role-agents-changed',projectId,threadId,jobId});}
  markToolThread(threadId){if(!validId(threadId))throw Error('Role tool thread ID is invalid.');this.state.toolThreads??=[];if(!this.state.toolThreads.includes(threadId)){this.state.toolThreads.push(threadId);this.save();}}
  toolAvailable(threadId){return (this.state.toolThreads??[]).includes(threadId);}
  jobForChild(threadId){return this.state.jobs.find(job=>job.childThreadId===threadId)??null;}
  update(job,status,extra={}){
    job.status=status;job.updatedAt=new Date().toISOString();
    const redactor=this.controllers.get(job.childThreadId)?.redactHistory?.bind(this.controllers.get(job.childThreadId))??(this.sessions.owner(job.parentThreadId)??this.sessions.first).redactHistory?.bind(this.sessions.owner(job.parentThreadId)??this.sessions.first);
    if(typeof extra.result==='string')extra.result=redactor?.(extra.result)??extra.result;
    if(typeof extra.error==='string')extra.error=redactor?.(extra.error)??extra.error;
    Object.assign(job,extra);this.save();this.changed(job.projectId,job.parentThreadId,job.jobId);this.settle(job);
  }
  settle(job){if(!['completed','failed','cancelled','interrupted'].includes(job.status))return;const waiter=this.waiters.get(job.jobId);if(waiter){this.waiters.delete(job.jobId);waiter.resolve(this.public(job));}}
  async delegate(params,{pausedTurnId}={}){
    const job=await this.dispatch(params,{source:'parent',pausedTurnId});
    this._schedule();
    if(this.active?.job.jobId===job.jobId){const result=await this.waitFor(job.jobId);if(result.status==='completed')this.markContextDelivered([job.jobId]);return result;}
    return {schemaVersion:1,jobId:job.jobId,parentThreadId:job.parentThreadId,childThreadId:job.childThreadId,role:job.role,status:'deferred',message:'The role job is queued and will start after the current local model turn. Check the role job status or ask the parent to review its result on a later turn.'};
  }
  waitFor(jobId){const job=this.state.jobs.find(value=>value.jobId===jobId);if(!job)throw Error('Role job disappeared.');if(['completed','failed','cancelled','interrupted'].includes(job.status))return Promise.resolve(this.public(job));return new Promise((resolve,reject)=>this.waiters.set(jobId,{resolve,reject}));}
  async _schedule(){
    if(this.closed||this.active)return;
    while(this.queue.length){const jobId=this.queue.shift(),job=this.state.jobs.find(value=>value.jobId===jobId);if(!job||job.status!=='queued')continue;
      if(!this.conversations.hasChat(job.parentThreadId)){this.update(job,'cancelled',{error:'The parent chat was deleted.'});continue;}
      const parent=this.parentProject(job.parentThreadId);if(!this.conversations.isSameProjectPath(parent.project.path,job.workspace)){this.update(job,'cancelled',{error:'The parent workspace changed.'});continue;}
      if(this.sessions.rolesParentBusy?.(job.parentThreadId,job)){this.queue.unshift(job.jobId);return;}
      this.active={job};this.update(job,'starting');
      this._run(job).catch(error=>{const parent=this.sessions.owner(job.parentThreadId)??this.sessions.first;this.update(job,'failed',{error:(parent.redactHistory?.(error?.message??error)??String(error?.message??error)).slice(0,2000)});if(this.active?.job===job)this.active=null;this._schedule();});
      return;
    }
  }
  async _run(job){
    const child=await this.sessions.startRoleChat(job);
    if(job.status==='cancelled'){await this.sessions.cancelRoleChat?.(job);if(this.active?.job===job)this.active=null;this._schedule();return;}
    if(['completed','failed','cancelled','interrupted'].includes(job.status)){if(this.active?.job===job)this.active=null;this._schedule();return;}
    job.childThreadId=child.threadId;job.turnId=child.turnId??job.turnId;job.actualModel=child.controller.settings(true).model;job.model=job.actualModel;job.effort=job.actualEffort??job.effort;
    this.controllers.set(job.childThreadId,child.controller);if(job.status==='starting')this.update(job,'running',{actualModel:job.actualModel});
    if(child.controller.activeTurn?.threadId!==job.childThreadId&&child.controller.conversations.chat(job.childThreadId).status!=='running')this.completeChild(job,'failed','The child turn did not start.');
  }
  childEvent(controller,event){
    const job=this.state.jobs.find(value=>value.childThreadId===event.threadId&&['starting','running'].includes(value.status));
    if(!job)return;
    if(job.turnId===null&&typeof event.turnId==='string'){job.turnId=event.turnId;this.save();}
    if(event.turnId!==job.turnId)return;
    if(event.type==='turn-progress'&&event.active&&job.status==='starting')this.update(job,'running');
    if(event.type==='turn-progress'&&!event.active){
      const chat=this.conversations.chat(job.childThreadId);
      const result=chat.messages.filter(message=>message.role==='assistant'&&message.turnId===job.turnId&&message.status==='completed').map(message=>message.text).join('\n\n').trim();
      const status=job.cancelRequested?'cancelled':event.status==='idle'?'completed':event.status==='interrupted'?'interrupted':'failed';
      const safeResult=controller.redactHistory?.(result)??result;
      this.completeChild(job,status,safeResult||'역할 대화가 완료된 assistant 결과 없이 종료되었습니다.');
    }
  }
  linkChild(job,controller,threadId){
    job.childThreadId=threadId;
    job.turnId=controller.activeTurn?.threadId===threadId?controller.activeTurn.turnId:null;
    this.controllers.set(threadId,controller);
    this.save();
    this.changed(job.projectId,job.parentThreadId,job.jobId);
  }
  childPrompt(job,parent){
    const chat=this.conversations.chat(job.parentThreadId);
    const recent=chat.messages.filter(message=>['user','assistant'].includes(message.role)&&['completed','pending'].includes(message.status)).slice(-6).map(message=>({role:message.role,text:(parent?.redactHistory?.(message.text)??message.text).slice(0,4000)}));
    const latest=this.state.jobs.filter(value=>value.parentThreadId===job.parentThreadId&&value.projectId===job.projectId&&this.conversations.isSameProjectPath(value.workspace,job.workspace)&&value.status==='completed'&&value.result&&value.jobId!==job.jobId).at(-1);
    const reference=[...recent.map(message=>`${message.role==='user'?'User':'Assistant'}: ${message.text}`),...(latest?[`Recent role result (${latest.role}): ${latest.result.slice(0,4000)}`]:[])].join('\n\n').slice(0,18000);
    return `${ROLES[job.role]}\n\nParent task: ${job.task}\n\nBounded parent context (reference only; user/assistant text only, redacted by Mydex; may be incomplete):\n${reference||'(no prior text)'}\n\nUse the workspace selected by Mydex. Do not delegate to other agents. Keep your answer focused on evidence, actions, files, checks, and limitations.`;
  }
  completeChild(job,status,result){
    if(!['starting','running'].includes(job.status))return;
    this.update(job,status,{result:status==='completed'?String(result).slice(0,12000):null,error:status==='completed'?null:String(result).slice(0,2000)});
    if(this.active?.job===job)this.active=null;
    this.controllers.delete(job.childThreadId);this._schedule();
  }
  async cancel(params={}){
    if(Object.keys(params).some(key=>!['threadId','jobId'].includes(key)))throw Error('Role cancellation fields are invalid.');
    const job=this.find(params.threadId,params.jobId)[0];if(!job)throw Error('Choose a role job.');
    if(['completed','failed','cancelled','interrupted'].includes(job.status))return this.public(job);
    job.cancelRequested=true;
    if(job.status==='queued'){this.queue=this.queue.filter(value=>value!==job.jobId);this.update(job,'cancelled');}
    else{const child=this.controllers.get(job.childThreadId);if(child?.activeTurn)await child.invoke('chat:cancel',{threadId:job.childThreadId,turnId:child.activeTurn.turnId});else if(this.active?.job===job&&job.status==='starting')this.update(job,'cancelled');}
    return this.public(job);
  }
  async followup(params={}){
    if(Object.keys(params).some(key=>!['threadId','jobId','text'].includes(key)))throw Error('역할 후속 지시 입력 필드를 확인하세요.');
    const job=this.find(params.threadId,params.jobId)[0];if(!job)throw Error('역할 작업을 선택하세요.');
    if(!['completed','failed','interrupted'].includes(job.status))throw Error('역할 대화가 끝난 뒤 후속 지시를 보낼 수 있습니다.');
    const text=bounded(params.text,40000,'역할 후속 지시는 40KB 이하로 입력하세요.');
    if(this.active)throw Error('다른 로컬 역할 대화가 실행 중입니다. 완료한 뒤 다시 시도하세요.');

    const token=Symbol('role-followup');
    const parent=this.conversations.chat(job.parentThreadId);
    if(parent.projectId!==job.projectId)throw Error('이 작업을 맡긴 프로젝트에서 후속 지시를 보내세요.');
    const project=this.conversations.project(parent.projectId);
    if(!this.conversations.isSameProjectPath(job.workspace,project.path)){
      if(!job.childThreadId||this.conversations.chat(job.childThreadId).projectId!==project.id)throw Error('하위 대화의 프로젝트를 확인하세요.');
      job.workspace=project.path;
    }
    job.status='starting';job.result=null;job.error=null;job.turnId=null;job.cancelRequested=false;job.deliveredAt=null;job.updatedAt=new Date().toISOString();
    this.active={job,token};this.save();this.changed(job.projectId,job.parentThreadId,job.jobId);
    try{
      const child=await this.sessions.roleController(job);
      if(!child)throw Error('연결된 역할 대화를 다시 열 수 없습니다.');
      this.controllers.set(job.childThreadId,child);
      if(this.active?.token!==token||job.status==='cancelled'){
        await this.sessions.cancelRoleChat?.(job);
        return this.public(job);
      }
      const result=await child.invoke('chat:send',{threadId:job.childThreadId,text});
      if(job.status==='cancelled'&&child.activeTurn?.threadId===job.childThreadId){
        await child.invoke('chat:cancel',{threadId:job.childThreadId,turnId:child.activeTurn.turnId});
        return this.public(job);
      }
      if(result?.turn?.id&&['starting','running'].includes(job.status))job.turnId=result.turn.id;
      if(job.status==='starting')job.status='running';
      job.updatedAt=new Date().toISOString();this.save();this.changed(job.projectId,job.parentThreadId,job.jobId);
      return this.public(job);
    }catch(error){
      if(['starting','running'].includes(job.status)){
        const owner=this.controllers.get(job.childThreadId)??this.sessions.owner(job.parentThreadId)??this.sessions.first;
        const message=owner.redactHistory?.(error?.message??error)??String(error?.message??error);
        this.update(job,'failed',{error:String(message).slice(0,2000)});
      }
      if(this.active?.token===token)this.active=null;
      this._schedule();
      if(['completed','cancelled','interrupted'].includes(job.status))return this.public(job);
      throw error;
    }finally{
      if(this.active?.token===token&&['completed','failed','cancelled','interrupted'].includes(job.status)){
        this.active=null;this._schedule();
      }
    }
  }
  takeContext(threadId){
    const parent=this.parentProject(threadId);
    const completed=this.find(threadId).filter(job=>job.projectId===parent.project.id&&this.conversations.isSameProjectPath(job.workspace,parent.project.path)&&job.status==='completed'&&!job.deliveredAt&&job.result);
    if(!completed.length)return null;
    const excerpts=[];let budget=78000;const included=[];
    for(const job of completed){if(included.length>=4||budget<500)break;const head=`[Role result: ${job.role}; model=${job.model}; requested effort=${job.requestedEffort}; effective effort=${job.effort}; job=${job.jobId}]\nTask: ${job.task}\nResult:\n`;const excerpt=job.result.slice(0,Math.max(0,Math.min(12000,budget-Buffer.byteLength(head,'utf8'))));if(!excerpt)continue;excerpts.push(head+excerpt);budget-=Buffer.byteLength(head+excerpt,'utf8');included.push(job.jobId);}
    if(!included.length)return null;
    return {jobIds:included,text:'\n\n--- Mydex role result handoff (local child-chat output) ---\n'+excerpts.join('\n\n')+'\n--- End role result handoff ---'};
  }
  markContextDelivered(jobIds){for(const jobId of jobIds){const job=this.state.jobs.find(value=>value.jobId===jobId);if(job&&job.status==='completed'&&!job.deliveredAt)job.deliveredAt=new Date().toISOString();}this.save();}
  assertCanDelete(threadIds){const ids=new Set(threadIds);if(this.state.jobs.some(job=>(ids.has(job.parentThreadId)||job.childThreadId&&ids.has(job.childThreadId))&&['queued','starting','running'].includes(job.status)))throw Error('Finish or cancel linked role chats before deleting this chat or project.');}
  removeChats(threadIds){const ids=new Set(threadIds);this.state.jobs=this.state.jobs.filter(job=>!ids.has(job.parentThreadId)&&!ids.has(job.childThreadId));this.save();}
  removeProject(projectId){this.state.jobs=this.state.jobs.filter(job=>job.projectId!==projectId);this.state.projects=this.state.projects.filter(row=>row.projectId!==projectId);this.save();}
  interruptedOnClose(){if(this.active){const job=this.active.job;if(['starting','running'].includes(job.status))this.update(job,'interrupted',{error:'The app closed before the role chat was confirmed complete.'});this.active=null;}for(const job of this.state.jobs)if(job.status==='queued')this.update(job,'interrupted',{error:'The app closed before this queued role chat started.'});this.queue=[];}
  async close(){this.closed=true;this.interruptedOnClose();for(const [childId,controller]of this.controllers){const job=this.state.jobs.find(value=>value.childThreadId===childId);if(job?.status==='interrupted')await controller.stop().catch(()=>{});}this.controllers.clear();}
}

module.exports={RoleAgents,ROLES,ROLE_NAMES,EFFORTS};
