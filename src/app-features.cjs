'use strict';
const path=require('node:path'),fs=require('node:fs');
const {WorkflowStore,WorkflowScheduler}=require('./local-workflows.cjs');
const equalPath=(a,b)=>!!a&&!!b&&path.resolve(a).toLowerCase()===path.resolve(b).toLowerCase();
const TOOL_INFO=[
  ['exec','코드 실행','격리된 V8에서 JavaScript로 로컬 도구를 조합합니다.'],['wait','코드 실행 대기','실행 중인 코드 셀의 후속 결과를 받습니다.'],
  ['exec_command','명령 실행','파일 읽기·검색·빌드·테스트·Git 등 로컬 명령을 승인·샌드박스 정책에 따라 실행합니다.'],['write_stdin','프로세스 입력','실행 중인 명령에 입력을 보내고 결과를 확인합니다.'],
  ['request_user_input','사용자에게 질문','선택지·자유 입력을 받아 로컬 작업을 이어갑니다.'],['view_image','로컬 이미지 읽기','로컬 이미지를 로드합니다. 이미지 이해는 선택한 로컬 모델과 비전 프로젝터 지원에 따라 달라집니다.'],
  ['get_goal','목표 조회','이 대화의 로컬 목표 상태를 읽습니다.'],['create_goal','목표 생성','사용자가 명시한 장기 목표를 이 대화에 생성합니다.'],['update_goal','목표 갱신','완료·중단 등 목표 상태를 갱신합니다.'],
  ['multi_agent_v1.spawn_agent','자식 에이전트 생성','같은 로컬 모델을 상속하는 자식 작업을 생성합니다. 동시 자식은 1개입니다.'],
  ['multi_agent_v1.send_input','자식에게 메시지','로컬 자식 작업에 추가 지시를 전달합니다.'],['multi_agent_v1.wait_agent','자식 결과 대기','자식 작업이 끝나기를 기다립니다.'],
  ['multi_agent_v1.close_agent','자식 종료','로컬 자식 작업을 종료합니다.'],['multi_agent_v1.resume_agent','자식 재개','종료된 자식 작업을 재개합니다.']
];
class AppFeatures{
  constructor(controller,{saveExport}={}){
    this.c=controller;this.saveExport=saveExport;this.runs=new Map();this.dispatches=new Set();this.workflowAbort=new AbortController();
    this.workflows=new WorkflowStore(controller.dataRoot);
    this.uiBusy=false;
    const foreground=()=>this.c.sessions?.current?.features??this;
    this.scheduler=new WorkflowScheduler({
      store:this.workflows,
      isBusy:w=>w?.targetThreadId&&this.c.sessions?false:foreground().busy()||foreground().uiBusy,
      isProjectActive:workspace=>!this.c.conversations.isWorkspaceDeleted(workspace)&&equalPath(workspace,foreground().c.settings(true).workspace),
      run:id=>foreground().runWorkflow(id),
      onError:error=>foreground().error(error)
    });
  }
  busy(){return !!(this.c.activeTurn||this.c.turnPending||this.c.threadPending||this.c.attachmentsPending||this.c.engine?.liveTurns?.size||this.c.starting||this.c.stopping||this.terminalPending||this.startingWorkflow);}
  guard(){if(this.busy())throw Error('진행 중인 작업을 끝내거나 중단한 뒤 변경하세요.');if(this.c.historyFailure)throw this.c.historyFailure;}
  error(error){this.c.emit('event',{type:'feature-error',message:String(error.message).slice(0,1000)});}
  changed(){this.c.emit('event',{type:'features-changed'});}
  workspace(){const {WorkspaceServices}=require('./workspace-services.cjs');return new WorkspaceServices({workspace:this.c.settings().workspace,protectedPaths:[this.c.dataRoot]});}
  async native(){
    const engine=await this.c.ensureEngine();
    if(this.nativeEngine!==engine){const {NativeFeatures}=require('./native-features.cjs');this.nativeService=new NativeFeatures({engine,workspace:this.c.settings().workspace});this.nativeEngine=engine;}
    return this.nativeService;
  }
  capabilities(){
    const {LOCAL_CAPABILITIES}=require('./native-features.cjs');
    const native=LOCAL_CAPABILITIES??{};
    const settings=this.c.settings(true),configured=(settings.localMcpServers||[]).filter(s=>s.enabled&&equalPath(s.workspace,settings.workspace));
    const hasWorkspace=this.c.workspaceBound!==false&&!!settings.workspace&&settings.workspaceAvailable!==false;
    const folderReason=hasWorkspace?'':'프로젝트 폴더를 선택하거나 다시 연결하세요.';
    const tools=TOOL_INFO.map(([name,label,description])=>({name,label,description,available:hasWorkspace,reason:folderReason,source:'native',observed:this.c.offeredTools.some(t=>t.name===name)}));
    tools.push({name:'native_patch_helper',label:'파일 패치',description:'기존 명령 도구의 승인·샌드박스 안에서 native 패치를 실행합니다. 패치당 12KB 제한.',available:hasWorkspace,reason:folderReason,source:'helper'});
    tools.push({name:'local_mcp',label:'로컬 MCP 도구·리소스',description:'이 프로젝트에 등록·활성화한 stdio 서버가 제공하는 도구입니다.',available:configured.length>0,reason:configured.length?'':'로컬 stdio 서버가 아직 등록되지 않았습니다.',source:'mcp'});
    let web={enabled:false,runtimeAvailable:false,browserEnabled:false};
    if(hasWorkspace){try{web=this.c.web.status(settings.workspace);}catch{}}
    const docsMode=web.provider==='docs';
    const webLabels={web_search:'웹 검색',web_fetch:'웹 본문 읽기',browser_open:'Chromium 페이지 열기',browser_read:'브라우저 페이지 읽기',browser_click:'페이지 요소 클릭',browser_fill:'페이지 입력',browser_close:'브라우저 닫기',browser_upload:'프로젝트 파일 업로드 선택',browser_session_clear:'앱 전용 로그인 세션 비우기',browser_tabs:'브라우저 탭 목록·전환·닫기'};
    const visualLabels={browser_screenshot:['화면 이미지 관찰','현재 페이지의 PNG 화면과 CSS 좌표 배율·일회용 관찰 ID를 반환합니다. 이미지 지원 로컬 모델이 필요합니다.'],browser_snapshot:['페이지 구조 관찰','현재 탭의 프레임·접근성 구조와 일회용 관찰 ID를 반환합니다.'],browser_click_at:['화면 좌표 클릭','최신 관찰 ID와 CSS 좌표로 페이지 안을 클릭합니다.'],browser_scroll:['페이지 스크롤','최신 관찰의 위치에서 휠 스크롤합니다. 스크롤 뒤에는 다시 관찰해야 합니다.'],browser_hover:['페이지 호버','최신 관찰의 CSS 좌표로 포인터를 이동합니다.'],browser_drag:['페이지 드래그','페이지 안에서 포인터를 눌러 이동합니다. 사이트별 HTML5 끌어놓기 결과는 별도 확인합니다.'],browser_press_key:['페이지 키보드','Enter·Tab·방향키 등 페이지 안의 키를 입력합니다. 시스템·브라우저 단축키는 제한됩니다.'],browser_type_text:['페이지 문자 입력','포커스가 확인된 편집 영역에 한글 등 최대 2048자를 입력합니다.']};
    const visualConnected=typeof this.c.web.browserBridge==='function';
    for(const [name,[label,description]]of Object.entries(visualLabels))tools.push({name:'mcp__mydex_web__'+name,label,description,available:!!(visualConnected&&web.enabled&&web.runtimeAvailable&&web.browserEnabled),reason:!visualConnected?'오른쪽 브라우저가 연결되어 있지 않습니다.':!web.enabled?'이 프로젝트의 웹 도구를 활성화하세요.':!web.runtimeAvailable?'웹 런타임이 없습니다.':!web.browserEnabled?'Chromium 도구가 꺼져 있습니다.':'',source:'web_mcp'});
    for(const [name,label]of Object.entries(webLabels)){
      const writeReady=name!=='browser_upload'||(web.allowBrowserWrites&&web.allowedWriteOrigins?.length);
      if(name==='browser_tabs'){
        const connected=typeof this.c.web.browserBridge==='function';
        tools.push({name:'mcp__mydex_web__'+name,label,description:'오른쪽 Chromium의 탭 목록을 확인하고 선택하거나 닫습니다. 탭은 최대8개이며 앱을 닫으면 정리됩니다.',available:!!(connected&&web.enabled&&web.runtimeAvailable&&web.browserEnabled),reason:!connected?'오른쪽 브라우저가 연결되어 있지 않습니다.':!web.enabled?'이 프로젝트의 웹 도구를 활성화하세요.':!web.runtimeAvailable?'웹 런타임이 없습니다.':!web.browserEnabled?'Chromium 도구가 꺼져 있습니다.':'',source:'web_mcp'});
        continue;
      }
      tools.push({name:'mcp__mydex_web__'+name,label:docsMode&&name==='web_search'?'공식 문서 검색':label,description:docsMode&&name==='web_search'?'선택한 공식 문서의 로컬 SQLite 색인만 검색합니다. 질의 중 네트워크 요청은 없습니다. 문서는 영어이므로 한국어 질문은 영어 대응 질의를 함께 넣고 API 식별자를 그대로 포함하세요. 색인 갱신은 설정에서 수동 실행합니다.':name==='browser_upload'?'허용한 사이트에서 프로젝트 안의 일반 파일을 선택합니다. 최대3개·각8MiB·합16MiB.':name==='browser_session_clear'?'이 프로젝트의 앱 전용 로그인 세션을 비웁니다.':name.startsWith('browser_')?'별도 Chromium에서 읽기·로그인·입력을 수행합니다. POST는 등록한 쓰기 허용 사이트에만 전송합니다.':'DeepSeek API 없이 검색 공급자와 웹사이트에 접근합니다. 검색어·URL은 인터넷으로 전송됩니다.',available:!!(web.enabled&&web.runtimeAvailable&&(!name.startsWith('browser_')||web.browserEnabled)&&writeReady),reason:!web.enabled?'설정에서 이 프로젝트의 웹 도구를 활성화하세요.':!web.runtimeAvailable?'웹 런타임이 없습니다.':!web.browserEnabled&&name.startsWith('browser_')?'Chromium 도구가 꺼져 있습니다.':!writeReady?'브라우저 쓰기를 켜고 전송할 사이트를 등록하세요.':'',source:'web_mcp'});
    }
    return {tools,features:{workspace:true,git:true,terminal:true,skills:true,automations:true,fork:true,compact:true,review:true,localMcp:true,...native},model:settings.model,scope:'local_native_and_explicit_stdio_servers',limitations:['텍스트 모델에서는 이미지 이해를 지원하지 않습니다.','음성·이미지 생성에는 별도 로컬 모델 서버가 필요합니다.','앱 종료 중 자동 작업은 실행되지 않습니다.']};
  }
  async registered(threadId){this.c.conversations.chat(threadId);if(!this.c.threads.has(threadId))await this.c.loadConversation(threadId);return this.native();}
  async runWorkflow(id){
    if(this.workflowAbort.signal.aborted)throw Error('앱을 종료하는 동안 작업을 시작할 수 없습니다.');
    if(this.uiDirty&&!this.workflows.get(id).targetThreadId)throw Error('미저장 파일과 입력 중인 요청을 먼저 정리하세요.');
    const task=this.dispatchWorkflow(id);this.dispatches.add(task);try{return await task;}finally{this.dispatches.delete(task);}
  }
  async workflowStep(action){
    const signal=this.workflowAbort.signal;if(signal.aborted)throw Error('앱 종료로 작업 시작을 취소했습니다.');
    let onAbort;
    const aborted=new Promise((_,reject)=>{onAbort=()=>reject(Error('앱 종료로 작업 시작을 취소했습니다.'));signal.addEventListener('abort',onAbort,{once:true});});
    try{const value=await Promise.race([Promise.resolve().then(()=>{if(signal.aborted)throw Error('작업 시작이 취소되었습니다.');return action();}),aborted]);if(signal.aborted)throw Error('작업 시작이 취소되었습니다.');return value;}
    finally{signal.removeEventListener('abort',onAbort);}
  }
  async dispatchWorkflow(id){
    const w=this.workflows.get(id);
    if(w.targetThreadId && this.c.sessions) return this.c.sessions.existingChatRun(w);
    this.guard();if(!fs.statSync(w.workspace,{throwIfNoEntry:false})?.isDirectory())throw Error('저장된 작업의 프로젝트 폴더가 없습니다.');
    if(this.c.conversations.deletedWorkflow(id)||this.c.conversations.isWorkspaceDeleted(w.workspace))throw Error('삭제한 프로젝트의 작업은 실행할 수 없습니다. 남은 정리를 완료한 뒤 새 작업을 만드세요.');
    this.startingWorkflow=true;this.c.threadPending=true;
    let threadId;
    try{
      const project=this.c.conversations.ensureProject(w.workspace);await this.workflowStep(()=>this.c.selectProject(project));
      const engine=await this.workflowStep(()=>this.c.ensureEngine()),created=await this.workflowStep(()=>engine.startThread());threadId=created?.thread?.id;
      if(typeof threadId!=='string')throw Error('작업 대화를 시작하지 못했습니다.');
      this.c.threads.add(threadId);this.c.conversations.createChat(threadId,project.id,{nativeHistoryMode:created.thread.historyMode});this.c.conversations.renameChat(threadId,w.name);
      this.workflows.mark(id,'running',{threadId});this.runs.set(threadId,id);this.c.historyChanged(project.id,threadId);this.changed();
    }finally{this.c.threadPending=false;this.startingWorkflow=false;}
    try{await this.workflowStep(()=>this.c.invoke('chat:send',{threadId,text:w.prompt}));return {threadId};}
    catch(error){this.finishWorkflow(threadId,'failed');throw error;}
  }
  finishWorkflow(threadId,status){const id=this.runs.get(threadId);if(!id)return;this.runs.delete(threadId);try{this.workflows.mark(id,status==='completed'?'completed':status==='interrupted'?'interrupted':'failed');this.changed();}catch(error){this.error(error);}}
  start(){try{this.scheduler.start();}catch(error){this.error(error);}}
  stopScheduler(){this.scheduler.stop();this.workflowAbort.abort();}
  async drained(){await Promise.allSettled([...this.dispatches]);}
  async engineStopping(){
    for(const id of [...this.runs.keys()])this.finishWorkflow(id,'interrupted');
    if(this.nativeService&&this.nativeEngine===this.c.engine){
      const service=this.nativeService;this.nativeService=null;this.nativeEngine=null;
      try{await Promise.race([service.dispose(),new Promise(resolve=>{const timer=setTimeout(resolve,1000);timer.unref?.();})]);}catch{}
    }
  }
  engineEnded(){for(const id of [...this.runs.keys()])this.finishWorkflow(id,'interrupted');if(this.nativeService){this.nativeService.dispose().catch(()=>{});this.nativeService=null;this.nativeEngine=null;}}
  registerFork(original,response,messages,title){
    const id=response?.thread?.id;if(typeof id!=='string'||id===original.id||this.c.conversations.hasChat(id)||this.c.conversations.deletedChat(id))throw Error('새 분기 대화 ID가 올바르지 않습니다.');
    return this.c.conversations.mutate(data=>{
      const stamp=new Date().toISOString(),value={...JSON.parse(JSON.stringify(original)),id,title:Array.from(title).slice(0,120).join(''),titleEdited:true,createdAt:stamp,updatedAt:stamp,status:'idle',archived:false,pinned:false,nativeHistoryMode:response.thread.historyMode??original.nativeHistoryMode??'legacy',messages:JSON.parse(JSON.stringify(messages))};
      data.chats.push(value);data.selectedProjectId=original.projectId;const project=data.projects.find(p=>p.id===original.projectId);project.lastThreadId=id;project.updatedAt=stamp;return value;
    });
  }
  async invoke(method,p){
    switch(method){
      case 'chats:delete':this.guard();return this.c.deleteConversation(p);
      case 'projects:delete':this.guard();return this.c.deleteProject(p);
      case 'ui:activity':if(typeof p.busy!=='boolean'||(p.dirty!==undefined&&typeof p.dirty!=='boolean'))throw Error('화면 활동 상태가 올바르지 않습니다.');this.uiBusy=p.busy;this.uiDirty=p.dirty===true;return {ok:true};
      case 'tools:capabilities':return this.capabilities();
      case 'chats:rename':this.guard();{const result=this.c.conversations.renameChat(p.threadId,p.title);this.c.historyChanged(result.projectId,result.id);return result;}
      case 'chats:archive':this.guard();{const result=this.c.conversations.archiveChat(p.threadId,p.archived);this.c.historyChanged(result.projectId,result.id);return result;}
      case 'chats:pin':this.guard();{const result=this.c.conversations.pinChat(p.threadId,p.pinned);this.c.historyChanged(result.projectId,result.id);return result;}
      case 'chats:search':return this.c.conversations.searchChats({query:p.query,projectId:p.projectId});
      case 'chat:export':{const result=this.c.conversations.exportChat(p.threadId,p.format==='markdown'?'md':p.format);return {fileName:result.filename??result.fileName,content:result.content};}
      case 'export:save':{
        if(typeof p.fileName!=='string'||path.basename(p.fileName)!==p.fileName||/[\\/\u0000-\u001f]/.test(p.fileName)||p.fileName.length>200||typeof p.content!=='string'||Buffer.byteLength(p.content)>64*1024*1024)throw Error('내보내기 형식이 올바르지 않습니다.');
        if(!this.saveExport)throw Error('데스크톱 저장 대화상자를 사용할 수 없습니다.');return {path:await this.saveExport(p)};
      }
      case 'workspace:tree':return this.workspace().tree(p);
      case 'workspace:read':return this.workspace().read(p);
      case 'workspace:write':this.guard();return this.workspace().write(p);
      case 'workspace:search':return this.workspace().search(p);
      case 'workspace:image':return this.workspace().image(p);
      case 'git:status':return this.workspace().gitStatus();
      case 'git:diff':return this.workspace().gitDiff(p);
      case 'git:log':return this.workspace().gitLog();
      case 'terminal:run':{
        this.guard();this.terminalPending=true;this.c.emit('event',{type:'terminal-status',running:true});
        try{return await(await this.native()).terminalRun(p);}finally{this.terminalPending=false;this.c.emit('event',{type:'terminal-status',running:false});}
      }
      case 'terminal:cancel':return (await this.native()).terminalCancel();
      case 'skills:list':{const {localSkills}=require('./native-features.cjs');return {skills:localSkills({workspace:this.c.settings().workspace,home:path.join(this.c.dataRoot,'engine')})};}
      case 'skills:read':{const {localSkillRead}=require('./native-features.cjs');return localSkillRead({workspace:this.c.settings().workspace,home:path.join(this.c.dataRoot,'engine')},p.id??p.path);}
      case 'mcp:save':{
        this.guard();const next={...this.c.settings(true),localMcpServers:p.servers};return this.c.invoke('settings:save',next);
      }
      case 'elicitation:respond':if(!this.c.engine)throw Error('로컬 엔진이 실행 중이 아닙니다.');return this.c.engine.respondElicitation(p);
      case 'chat:fork':case 'chat:branch-before-last':{
        this.guard();this.c.threadPending=true;
        try{
          let original=this.c.conversations.chat(p.threadId),service=await this.registered(p.threadId);original=this.c.conversations.chat(p.threadId);
          let messages=original.messages;
          const before=method==='chat:branch-before-last';
          const index=messages.findLastIndex(m=>m.role==='user');
          if(before&&(original.nativeHistoryMode!=='paginated'||index<0||!messages[index].turnId))throw Error('이 대화의 저장 방식이나 마지막 요청 정보로는 이전 요청 분기를 지원하지 않습니다. 일반 분기는 사용할 수 있습니다.');
          const response=await service.forkThread(p.threadId),newId=response?.thread?.id;
          try{
            if(before){await service.revertThread({threadId:newId,beforeTurnId:messages[index].turnId});messages=messages.slice(0,index);}
            const conversation=this.registerFork(original,response,messages,original.title+(before?' · 이전 요청 분기':' · 분기'));
            this.c.threads.add(newId);this.c.historyChanged(original.projectId,newId);return {...response,conversation};
          }catch(error){this.c.engine?.request('thread/unsubscribe',{threadId:newId}).catch(()=>{});throw error;}
        }finally{this.c.threadPending=false;}
      }
      case 'chat:compact':case 'chat:review':{
        this.guard();this.c.threadPending=true;
        try{const service=await this.registered(p.threadId);if(method==='chat:compact')return {ok:true,...await service.compactThread(p.threadId)};
          const chat=this.c.conversations.chat(p.threadId),project=this.c.conversations.project(chat.projectId),workspace=this.c.settings().workspace;
          if(!this.c.threads.has(p.threadId)||!equalPath(project.path,workspace)||!equalPath(service.workspace,workspace))throw Error('현재 프로젝트에 등록된 대화를 선택하세요.');
          if(this.c.activeTurn||this.c.turnPending||this.c.engine?.liveTurns?.size||this.c.historyFailure)throw Error('진행 중인 작업이나 대화 오류를 먼저 확인하세요.');
          const target=this.reviewTarget(p.target);
          if(target.type==='commit')target.sha=this.verifyReviewCommit(workspace,target.sha);
          this.c.reviewStarted(p.threadId,target);
          try{const result=await service.reviewThread({threadId:p.threadId,target});if(!result?.reviewThreadId||result.reviewThreadId!==p.threadId)throw Error('리뷰가 선택한 대화에 연결되지 않았습니다.');this.c.reviewAccepted(p.threadId,target,result);return result;}
          catch(error){this.c.reviewFailed(p.threadId,error);throw error;}
        }
        finally{this.c.threadPending=false;}
      }
      case 'workflows:list':return this.workflows.list();
      case 'workflows:save':this.guard();{if(p.targetThreadId){const owner=this.c.permissionOwner(p.targetThreadId);if(!equalPath(owner.workspace,this.c.settings().workspace))throw Error('이 프로젝트의 대화를 선택하세요.');}const result=this.workflows.save(p,this.c.settings().workspace);this.changed();return result;}
      case 'workflows:remove':this.guard();{const result=this.workflows.remove(p.id);this.changed();return result;}
      case 'workflows:run':return this.runWorkflow(p.id);
      default:throw Error('지원하지 않는 로컬 앱 작업입니다.');
    }
  }
  reviewTarget(value){
    if(value===undefined)return {type:'uncommittedChanges'};
    if(!value||typeof value!=='object'||Array.isArray(value))throw Error('검토 범위를 확인하세요.');
    const fields={uncommittedChanges:[],baseBranch:['branch'],commit:['sha'],custom:['instructions']},keys=Object.keys(value);
    if(!Object.hasOwn(fields,value.type)||keys.some(key=>key!=='type'&&!fields[value.type].includes(key))||fields[value.type].some(key=>!Object.hasOwn(value,key)))throw Error('검토 범위 필드가 올바르지 않습니다.');
    const target={type:value.type};
    if(value.type==='baseBranch'){if(typeof value.branch!=='string'||!/^[A-Za-z0-9][A-Za-z0-9._/-]{0,199}$/.test(value.branch))throw Error('기준 브랜치를 확인하세요.');target.branch=value.branch;}
    if(value.type==='commit'){if(typeof value.sha!=='string'||!/^[a-f0-9]{7,64}$/i.test(value.sha))throw Error('7~64자리 16진수 커밋 SHA를 입력하세요.');target.sha=value.sha;}
    if(value.type==='custom'){if(typeof value.instructions!=='string'||!value.instructions.trim()||value.instructions.length>20000)throw Error('검토 지시를 입력하세요. (최대 20,000자)');target.instructions=value.instructions;}
    return target;
  }
  verifyReviewCommit(workspace,sha){
    const {WorkspaceServices}=require('./workspace-services.cjs');
    const service=new WorkspaceServices({workspace,protectedPaths:[this.c.dataRoot]});
    const result=service.runGit(['rev-parse','--verify','--end-of-options',`${sha}^{commit}`],{allowFailure:true});
    const full=result?.stdout.trim();
    if(result?.status!==0||!/^([a-f0-9]{40}|[a-f0-9]{64})$/i.test(full??''))throw Error('검토할 커밋이 현재 프로젝트 Git 기록에 없거나 SHA가 모호합니다. Git 로그에서 커밋을 다시 선택하세요.');
    return full.toLowerCase();
  }
}
module.exports={AppFeatures,TOOL_INFO};
