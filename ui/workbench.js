'use strict';

(() => {
  const $ = id => document.getElementById(id);
  const api = window.mydex, local = window.MydexLocal;
  const ui = {
    shell:$('app-shell'), sidebar:$('sidebar'), resizer:$('sidebar-resizer'), collapse:$('sidebar-collapse'), show:$('sidebar-show'),
    settings:$('settings-panel'), settingsOpen:$('settings-open'), settingsClose:$('settings-close'),
    panel:$('workbench-panel'), panelTitle:$('workbench-title'), panelStatus:$('workbench-status'), panelRefresh:$('workbench-refresh'), panelClose:$('workbench-close'),
    fileTree:$('file-tree'), breadcrumb:$('file-breadcrumb'), editor:$('file-editor'), filePath:$('file-path'), fileContent:$('file-content'), fileSave:$('file-save'), fileStatus:$('file-editor-status'),
    workspaceSearchForm:$('workspace-search-form'), workspaceSearch:$('workspace-search'), searchResults:$('workspace-search-results'),
    gitSummary:$('git-summary'), gitFiles:$('git-files'), gitDiff:$('git-diff'), gitLog:$('git-log'),
    terminalForm:$('terminal-form'), terminalCommand:$('terminal-command'), terminalRun:$('terminal-run'), terminalStop:$('terminal-stop'), terminalOutput:$('terminal-output'),
    capabilityList:$('capability-list'), skillsList:$('skills-list'), skillContent:$('skill-content'), workflowList:$('workflow-list'),
    titleDialog:$('chat-action-dialog'), titleForm:$('chat-action-form'), titleValue:$('chat-action-value'),
    workflowDialog:$('workflow-dialog'), workflowForm:$('workflow-form'), workflowName:$('workflow-name'), workflowPrompt:$('workflow-prompt'), workflowInterval:$('workflow-interval'), workflowEnabled:$('workflow-enabled'), workflowStatus:$('workflow-status'),workflowTarget:$('workflow-current-chat'),workflowScheduleKind:$('workflow-schedule-kind'),workflowTime:$('workflow-time'),workflowTimeRow:$('workflow-time-row'),workflowIntervalRow:$('workflow-interval-row'),workflowWeekdays:$('workflow-weekdays'),workflowDayChecks:[0,1,2,3,4,5,6].map(day=>$('workflow-day-'+day)),
  };
  const tabs = {files:'workspace',search:'workspace',git:'git',terminal:'terminal',tools:null,skills:'skills',automation:'automations'};
  const titles = {files:'파일',search:'프로젝트 검색',git:'Git 변경',terminal:'터미널',tools:'로컬 도구',skills:'로컬 스킬',automation:'로컬 자동화'};
  const state = {capabilities:{features:{},tools:[]},capabilitiesLoaded:false,view:null,panelBusy:false,directory:'',file:null,fileDirty:false,workspace:null,projectId:undefined,terminalRunning:false,workflow:null,titleThread:null,mcpSettings:null,selectedSkills:new Map(),skillButtons:new Map(),actionLabels:new Map()};
  const context = () => local?.context() || {};
  const message = error => error?.message || String(error || '작업을 완료하지 못했습니다.');
  const call = async (method,params={}) => { if (!api?.invoke) throw Error('앱 연결을 사용할 수 없습니다.'); return api.invoke(method,params); };
  const element = (tag,className,value) => { const n=document.createElement(tag); if(className)n.className=className;if(value!=null)n.textContent=value;return n; };
  const notice = (value,tone='neutral') => { ui.panelStatus.textContent=value;ui.panelStatus.dataset.tone=tone; };
  const report = error => { notice(message(error),'error');local?.notify(message(error),'error'); };
  const busy = () => !!context().busy;
  let activityTimer, lastActivity;
  let windowFocused = typeof document.hasFocus === 'function' ? document.hasFocus() : true;
  function activityPayload(){
    const ctx=context(),dirty=!!(state.fileDirty||state.webSettingsDirty||$('prompt').value.trim()||ctx.imageDraft);
    return {busy:!!(dirty||ctx.imageBusy||state.panelBusy||state.terminalRunning||ui.settings.open||ui.titleDialog.open||ui.workflowDialog.open||$('chat-delete-dialog')?.open||$('project-delete-dialog')?.open||!windowFocused||document.visibilityState==='hidden'),dirty};
  }
  async function flushActivity(){clearTimeout(activityTimer);const payload=activityPayload();lastActivity=JSON.stringify(payload);await call('ui:activity',payload).catch(()=>{});return payload;}
  function reportActivity(){
    clearTimeout(activityTimer);
    activityTimer=setTimeout(()=>{
      const payload=activityPayload(),key=JSON.stringify(payload);
      if(key===lastActivity)return;lastActivity=key;call('ui:activity',payload).catch(()=>{});
    },100);
  }
  const feature = name => state.capabilities.features?.[name] === true;
  function showDialog(dialog) { if(dialog.open)return;if(typeof dialog.showModal==='function')dialog.showModal();else dialog.open=true;local?.syncDeleteControls?.();reportActivity(); }
  function closeDialog(dialog) { if(typeof dialog.close==='function')dialog.close();else dialog.open=false;local?.syncDeleteControls?.();reportActivity(); }
  function unavailable(name) { return state.capabilitiesLoaded ? `${titles[name] || name} 기능을 현재 엔진에서 사용할 수 없습니다.` : '로컬 기능의 지원 여부를 확인하고 있습니다.'; }
  function button(label,handler,className='secondary-button') { const n=element('button',className,label);n.type='button';n.addEventListener('click',handler);return n; }
  function contextChanged() {
    local?.syncDeleteControls?.();
    const ctx=context();
    const historyChat=ctx.historyPreview?ctx.historyChat:null,metadataChat=historyChat||ctx.currentChat;
    for(const [view,required] of Object.entries(tabs)){
      const tab=$(view+'-tab');if(!tab)continue;
      tab.disabled=!!required&&(!feature(required)||ctx.projectId===null);tab.title=ctx.projectId===null&&required?'프로젝트를 먼저 선택하거나 추가하세요.':tab.disabled?unavailable(view):titles[view];
      tab.dataset.active=String(state.view===view&&!ui.panel.hidden);
    }
    const hasMetadataChat=!!(ctx.threadId||historyChat?.id);
    for(const id of ['chat-rename','chat-pin','chat-archive','chat-export'])$(id).disabled=!ctx.loaded||!hasMetadataChat||ctx.busy;
    for(const [id,required] of [['chat-fork','fork'],['chat-compact','compact'],['chat-review','review'],['chat-branch-before-last','revertBranch']]){
      const n=$(id);if(!n)continue;n.disabled=!ctx.loaded||(id==='chat-review'?!ctx.projectId:!ctx.threadId)||ctx.busy||!feature(required);n.title=feature(required)?({'chat-fork':'현재 대화에서 분기','chat-compact':'현재 대화 문맥 정리','chat-review':'검토 범위를 선택해 코드 리뷰','chat-branch-before-last':'현재 대화를 보존하고 마지막 사용자 요청 이전의 새 대화를 만듭니다. 파일 변경은 되돌리지 않습니다.'})[id]:'현재 엔진에서 지원하지 않습니다.';
    }
    const roleAction=$('chat-delegate-role');if(roleAction){roleAction.disabled=!ctx.loaded||!ctx.projectId;roleAction.title=ctx.projectId?'현재 프로젝트에서 로컬 하위 역할 작업을 맡깁니다.':'먼저 프로젝트를 선택하세요.';}
    if(state.capabilities.features?.revertBranchRequiresHistoryMode&&ctx.currentChat?.nativeHistoryMode!==state.capabilities.features.revertBranchRequiresHistoryMode){
      $('chat-branch-before-last').disabled=true;$('chat-branch-before-last').title='이 대화는 이전 저장 방식입니다. 일반 분기는 사용할 수 있고, 이전 요청 분기는 새 저장 방식의 대화에서 지원합니다.';
    }
    $('chat-pin').dataset.active=String(!!metadataChat?.pinned);$('chat-pin').title=metadataChat?.pinned?'대화 고정 해제':'대화 고정';
    $('chat-archive').title=metadataChat?.archived?'대화 보관 해제':'대화 보관';
    for(const id of ['chat-pin','chat-archive']){const label=state.actionLabels.get(id);if(label)label.textContent=$(id).title;$(id).ariaLabel=$(id).title;}
    ui.fileSave.disabled=!state.fileDirty||busy()||state.panelBusy;
    ui.terminalRun.disabled=state.terminalRunning||busy()||!feature('terminal')||ctx.projectId===null;ui.terminalStop.disabled=!state.terminalRunning;
    if(ctx.settings?.workspace&&(ctx.settings.workspace!==state.workspace||ctx.projectId!==state.projectId)){
      state.projectId=ctx.projectId;state.workspace=ctx.settings.workspace;state.directory='';state.file=null;state.fileDirty=false;ui.editor.hidden=true;ui.fileTree.replaceChildren();ui.webSettingsRefresh?.();
      state.selectedSkills.clear();renderSkillChips();
      if(ctx.projectId===null&&state.view&&tabs[state.view]){ui.panel.hidden=true;$('chat-tab-button').dataset.active='true';}
      else if(state.view&&!ui.panel.hidden&&!state.panelBusy)loadView(state.view);
    }
    reportActivity();
  }
  async function runPanel(operation){
    if(state.panelBusy)return;state.panelBusy=true;ui.panelRefresh.disabled=true;contextChanged();
    try{return await operation();}catch(error){report(error);}finally{state.panelBusy=false;ui.panelRefresh.disabled=false;contextChanged();}
  }
  async function openPanel(view){
    if(toolPanel&&!toolPanel.hidden)closeConversationTools(false);
    window.MydexBrowserPanel?.hide();
    if(tabs[view]&&context().projectId===null){local?.notify('프로젝트를 먼저 선택하거나 추가하세요.','warning');return;}
    if(tabs[view]&&!feature(tabs[view])){local?.notify(unavailable(view),'error');return;}
    state.view=view;ui.panel.hidden=false;ui.panelTitle.textContent=titles[view];
    for(const name of Object.keys(tabs))$(name+'-view').hidden=name!==view;
    $('chat-tab-button').dataset.active='false';contextChanged();await loadView(view);
  }
  function closePanel(){ui.panel.hidden=true;$('chat-tab-button').dataset.active='true';if(toolPanel&&!toolPanel.hidden)closeConversationTools(false);contextChanged();}
  async function loadView(view){
    return runPanel(async()=>{
      notice('불러오는 중입니다.');
      if(view==='files')await loadDirectory(state.directory);
      else if(view==='git')await loadGit();
      else if(view==='tools')await loadCapabilities();
      else if(view==='skills')await loadSkills();
      else if(view==='automation')await loadWorkflows();
      else if(view==='terminal'){await window.MydexInteractiveTerminal?.attachCurrent?.();notice(context().settings?.workspace||'작업 폴더를 먼저 선택하세요.');}
      else if(view==='search'){notice('선택한 프로젝트 안에서 텍스트를 검색합니다.');ui.workspaceSearch.focus();}
    });
  }
  async function loadDirectory(relativePath=''){
    const result=await call('workspace:tree',{relativePath});state.directory=result.path??relativePath;ui.fileTree.replaceChildren();ui.breadcrumb.replaceChildren();
    const segments=state.directory.split('/').filter(Boolean);
    ui.breadcrumb.append(button('프로젝트',()=>runPanel(()=>loadDirectory('')),'text-button'));
    for(let i=0;i<segments.length;i++){const target=segments.slice(0,i+1).join('/');ui.breadcrumb.append(element('span','','/'),button(segments[i],()=>runPanel(()=>loadDirectory(target)),'text-button'));}
    for(const entry of result.entries||[]){
      const row=button(entry.name,()=>entry.type==='directory'?runPanel(()=>loadDirectory(entry.path)):/\.(png|jpe?g|gif|webp)$/i.test(entry.path)?openImage(entry.path):openFile(entry.path),'file-row');
      row.dataset.type=entry.type;row.title=entry.path;ui.fileTree.append(row);
    }
    if(!(result.entries||[]).length)ui.fileTree.append(element('p','panel-empty','이 폴더에 표시할 파일이 없습니다.'));
    notice(`${(result.entries||[]).length}개 항목 · ${context().settings?.workspace||''}`);
  }
  async function openFile(path){
    if(state.fileDirty){notice('현재 파일을 저장하거나 되돌린 후 파일을 다시 여세요.','error');return;}
    return runPanel(async()=>{
      const result=await call('workspace:read',{path});state.file=result;state.fileDirty=false;ui.editor.hidden=false;ui.fileContent.hidden=false;ui.imagePreview.hidden=true;ui.fileRevert.disabled=false;ui.filePath.textContent=result.path;ui.filePath.title=result.path;ui.fileContent.value=result.content;ui.fileStatus.textContent='로컬 파일을 읽었습니다. 저장할 때 외부 변경 여부를 확인합니다.';notice(result.path);ui.fileSave.disabled=true;
    });
  }
  async function openImage(path){
    if(state.fileDirty){notice('편집 중인 파일을 먼저 저장하거나 되돌리세요.','error');return;}
    return runPanel(async()=>{const result=await call('workspace:image',{path});if(typeof result.dataUrl!=='string'||!/^data:image\/(png|jpeg|gif|webp);base64,/i.test(result.dataUrl))throw Error('지원하는 로컬 이미지 형식이 아닙니다.');state.file={path:result.path,image:true};state.fileDirty=false;ui.editor.hidden=false;ui.fileContent.hidden=true;ui.imagePreview.src=result.dataUrl;ui.imagePreview.alt=result.path;ui.imagePreview.hidden=false;ui.filePath.textContent=result.path;ui.fileRevert.disabled=true;ui.fileStatus.textContent='로컬 이미지 미리보기입니다. 모델의 이미지 이해 지원과는 별개입니다.';notice(result.path);});
  }
  async function saveFile(){
    if(!state.file||!state.fileDirty||busy())return;
    return runPanel(async()=>{
      const result=await call('workspace:write',{path:state.file.path,content:ui.fileContent.value,expectedHash:state.file.hash});
      state.file={...state.file,...result,content:result.content??ui.fileContent.value};state.fileDirty=false;ui.fileStatus.textContent='파일을 저장했습니다.';notice('파일을 저장했습니다.');
    });
  }
  async function searchWorkspace(event){
    event?.preventDefault();const query=ui.workspaceSearch.value.trim();if(!query)return;
    return runPanel(async()=>{
      const result=await call('workspace:search',{query});ui.searchResults.replaceChildren();
      for(const match of result.matches||[]){
        const row=button('',async()=>{if(state.fileDirty){notice('현재 파일의 변경 내용을 먼저 저장하거나 되돌리세요.','error');return;}state.view='files';ui.panelTitle.textContent=titles.files;for(const name of Object.keys(tabs))$(name+'-view').hidden=name!=='files';await openFile(match.path);contextChanged();},'search-result');
        row.append(element('small','',`${match.path}:${match.line}`),element('span','',match.text));ui.searchResults.append(row);
      }
      if(!(result.matches||[]).length)ui.searchResults.append(element('p','panel-empty','검색 결과가 없습니다.'));
      notice(`${(result.matches||[]).length}개 결과${result.truncated?' · 결과가 많아 일부만 표시합니다.':''}`);
    });
  }
  async function loadGit(){
    const result=await call('git:status');ui.gitFiles.replaceChildren();ui.gitDiff.textContent='변경 파일을 선택하면 diff를 표시합니다.';ui.gitLog.hidden=true;
    ui.gitSummary.textContent=result.isRepository?`${result.branch||'현재 브랜치'} · ${(result.entries||[]).length}개 변경`:'이 프로젝트는 Git 저장소가 아닙니다.';
    for(const entry of result.entries||[]){const row=button('',()=>runPanel(()=>showDiff(entry.path,!!entry.staged)),'git-file');row.append(element('span','',entry.status||'M'),element('span','',entry.path));ui.gitFiles.append(row);}
    for(const id of ['git-unstaged','git-staged','git-history'])$(id).disabled=!result.isRepository;
    notice(result.isRepository?'조회만 수행합니다. Git 명령은 터미널에서 직접 실행할 수 있습니다.':'폴더를 바꾸거나 터미널에서 저장소를 준비하세요.');
  }
  async function showDiff(path,staged=false){const result=await call('git:diff',{...(path?{path}:{}),staged});ui.gitLog.hidden=true;ui.gitDiff.hidden=false;ui.gitDiff.textContent=result.diff||'표시할 변경이 없습니다.';notice(`${staged?'스테이징':'작업'} 변경${path?' · '+path:''}${result.truncated?' · 일부 표시':''}`);}
  async function gitHistory(){return runPanel(async()=>{const result=await call('git:log');ui.gitLog.replaceChildren();for(const commit of result.commits||[]){const row=element('div','git-commit');row.append(element('div','',commit.subject),element('small','',`${commit.id?.slice(0,10)||''} · ${commit.date||''}`));ui.gitLog.append(row);}ui.gitLog.hidden=false;ui.gitDiff.hidden=true;notice(`${(result.commits||[]).length}개 커밋`);});}
  async function runTerminal(event){
    event?.preventDefault();const command=ui.terminalCommand.value.trim();if(!command||state.terminalRunning)return;
    if(busy()){notice('진행 중인 모델 작업이 끝난 후 명령을 실행하세요.','error');return;}
    state.terminalRunning=true;contextChanged();ui.terminalOutput.textContent=`$ ${command}\n실행 중…`;notice('명령을 실행하고 있습니다.');
    try{const result=await call('terminal:run',{command});ui.terminalOutput.textContent=`$ ${command}\n${result.stdout||''}${result.stderr?'\n'+result.stderr:''}\n\n종료 코드: ${result.exitCode??'중단됨'}`;notice('명령 실행이 끝났습니다.');}
    catch(error){ui.terminalOutput.textContent=`$ ${command}\n${message(error)}`;report(error);}
    finally{state.terminalRunning=false;contextChanged();}
  }
  async function loadCapabilities(){
    const result=await call('tools:capabilities');state.capabilities={features:result.features||{},tools:result.tools||[]};state.capabilitiesLoaded=true;ui.capabilityList.replaceChildren();
    for(const tool of state.capabilities.tools){const card=element('div','capability-card'),head=element('div','capability-card-header'),availability=element('span','capability-state',tool.available?'사용 가능':'사용 불가');availability.dataset.available=String(!!tool.available);head.append(element('strong','',tool.label||tool.name),availability);card.append(head,element('p','',tool.description||''),element('code','',tool.name||''));if(!tool.available&&tool.reason)card.append(element('p','',tool.reason));ui.capabilityList.append(card);}
    if(!state.capabilities.tools.length)ui.capabilityList.append(element('p','panel-empty','현재 제공되는 도구 정보가 없습니다.'));
    notice('구현된 로컬 기능과 현재 모델에 제공된 도구 목록을 구분해 표시합니다.');contextChanged();
  }
  async function loadSkills(){
    const result=await call('skills:list');ui.skillsList.replaceChildren();ui.skillContent.replaceChildren();state.skillButtons.clear();
    for(const skill of result.skills||[]){const card=element('div','skill-card'),row=button('',()=>runPanel(async()=>{const detail=await call('skills:read',{id:skill.id});window.MydexMarkdown.render(ui.skillContent,detail.content||'');notice(detail.skill?.path||skill.path);}), 'skill-row');row.append(element('span','',skill.name),element('small','',skill.description||skill.path||''));const use=button(state.selectedSkills.has(skill.path)?'선택 해제':'요청에 함께 사용',()=>{if(state.selectedSkills.has(skill.path))state.selectedSkills.delete(skill.path);else state.selectedSkills.set(skill.path,skill.name);renderSkillChips();},'text-button');use.disabled=!skill.path;state.skillButtons.set(skill.path,use);card.append(row,use);ui.skillsList.append(card);}
    if(!(result.skills||[]).length)ui.skillsList.append(element('p','panel-empty','등록된 로컬 스킬이 없습니다. 프로젝트의 .agents/skills 폴더에서 스킬을 추가할 수 있습니다.'));
    notice(`${(result.skills||[]).length}개 로컬 스킬 · 내용을 읽어 확인할 수 있습니다.`);
  }
  function renderSkillChips(){if(!ui.skillChips)return;ui.skillChips.replaceChildren();for(const [path,name] of state.selectedSkills){const chip=button(name+' ×',()=>{state.selectedSkills.delete(path);renderSkillChips();},'skill-chip');chip.title=path+' · 선택 해제';ui.skillChips.append(chip);}for(const [path,control] of state.skillButtons)control.textContent=state.selectedSkills.has(path)?'선택 해제':'요청에 함께 사용';ui.skillChips.hidden=!state.selectedSkills.size;}
  async function loadWorkflows(){
    const result=await call('workflows:list');ui.workflowList.replaceChildren();
    for(const workflow of result.workflows||[]){
      const weekdays=['일','월','화','수','목','금','토'];const schedule=workflow.schedule?.type==='daily'?`매일 ${workflow.schedule.time}`:workflow.schedule?.type==='weekly'?`${workflow.schedule.weekdays.map(day=>weekdays[day]).join('·')} ${workflow.schedule.time}`:workflow.intervalMinutes?`${workflow.intervalMinutes}분마다`:'수동 실행';const target=workflow.targetThreadId?` · 대화별 ${workflow.targetThreadId===context().threadId?'(현재 대화)':'('+workflow.targetThreadId.slice(0,12)+')'}`:' · 프로젝트 유휴 시';
      const card=element('div','workflow-card');card.append(element('h4','',workflow.name),element('p','',workflow.prompt),element('p','',`${schedule}${target} · ${workflow.enabled?'활성':'중지'}${workflow.lastRunAt?'\n최근 실행: '+workflow.lastRunAt:''}${workflow.lastStatus?' · '+workflow.lastStatus:''}`));
      const actions=element('div','panel-actions');actions.append(button('지금 실행',()=>runWorkflow(workflow)),button('편집',()=>editWorkflow(workflow)),button('삭제',()=>runPanel(async()=>{await call('workflows:remove',{id:workflow.id});await loadWorkflows();})));
      card.append(actions);ui.workflowList.append(card);
    }
    if(!(result.workflows||[]).length)ui.workflowList.append(element('p','panel-empty','저장된 로컬 작업이 없습니다. 직접 작업을 만들어 보세요.'));
    notice('반복 작업은 앱이 켜져 있고 같은 프로젝트가 선택된 유휴 시간에만 실행됩니다.');
  }
  async function runWorkflow(workflow){
    if(!canSwitchContext())return;
    const activity=await flushActivity();
    if(activity.dirty){notice('입력 중인 메시지와 편집 중인 파일을 먼저 정리한 후 실행하세요.','error');local.notify('입력 중인 메시지와 편집 중인 파일을 먼저 정리한 후 실행하세요.','error');return;}
    return runPanel(async()=>{if(busy())throw Error('진행 중인 작업이 끝난 후 실행하세요.');await call('workflows:run',{id:workflow.id});await local.refreshHistory();notice('작업을 시작했습니다. 프로젝트 대화 목록에서 결과를 확인하세요.');await loadWorkflows();local.notify('로컬 작업을 시작했습니다. 대화 목록에서 확인할 수 있습니다.');});
  }
  function updateWorkflowSchedule(){const kind=ui.workflowScheduleKind.value;ui.workflowIntervalRow.hidden=kind!=='interval';ui.workflowTimeRow.hidden=kind==='interval';ui.workflowWeekdays.hidden=kind!=='weekly';}
  function editWorkflow(workflow=null){state.workflow=workflow;const ctx=context();ui.workflowName.value=workflow?.name||'';ui.workflowPrompt.value=workflow?.prompt||'';ui.workflowInterval.value=workflow?.intervalMinutes||60;ui.workflowEnabled.checked=!!workflow?.enabled;ui.workflowScheduleKind.value=workflow?.schedule?.type||'interval';ui.workflowTime.value=workflow?.schedule?.time||'09:00';for(const input of ui.workflowDayChecks)if(input)input.checked=workflow?.schedule?.type==='weekly'&&workflow.schedule.weekdays.includes(Number(input.value));ui.workflowTarget.replaceChildren();const idle=element('option','','프로젝트에서 다음 대화 선택');idle.value='';ui.workflowTarget.append(idle);if(ctx.threadId){const option=element('option','',`현재 대화 · ${ctx.currentChat?.title||ctx.threadId}`);option.value=ctx.threadId;ui.workflowTarget.append(option);}if(workflow?.targetThreadId&&workflow.targetThreadId!==ctx.threadId){const option=element('option','',`저장된 대화 유지 · ${workflow.targetThreadId}`);option.value=workflow.targetThreadId;ui.workflowTarget.append(option);}ui.workflowTarget.value=workflow?.targetThreadId||'';updateWorkflowSchedule();ui.workflowStatus.textContent='';showDialog(ui.workflowDialog);}
  async function saveWorkflow(event){
    event.preventDefault();const interval=Number(ui.workflowInterval.value);
    if(!ui.workflowName.value.trim()||!ui.workflowPrompt.value.trim()){ui.workflowStatus.textContent='작업 이름과 요청을 입력하세요.';return;}
    const kind=ui.workflowScheduleKind.value,schedule=kind==='interval'?undefined:{type:kind,time:ui.workflowTime.value,...(kind==='weekly'?{weekdays:ui.workflowDayChecks.filter(input=>input?.checked).map(input=>Number(input.value))}:{})};
    if(kind==='interval'&&(!Number.isInteger(interval)||interval<5)){ui.workflowStatus.textContent='반복 간격은 5분 이상이어야 합니다.';return;}
    if(kind==='weekly'&&!schedule.weekdays.length){ui.workflowStatus.textContent='요일을 하나 이상 선택하세요.';return;}
    if(kind!=='interval'&&!/^([01]\d|2[0-3]):[0-5]\d$/.test(schedule.time)){ui.workflowStatus.textContent='실행 시각을 확인하세요.';return;}
    try{await call('workflows:save',{...(state.workflow?.id?{id:state.workflow.id}:{}),name:ui.workflowName.value.trim(),prompt:ui.workflowPrompt.value.trim(),intervalMinutes:kind==='interval'?interval:0,enabled:ui.workflowEnabled.checked,...(schedule?{schedule}:{}),targetThreadId:ui.workflowTarget.value||null});closeDialog(ui.workflowDialog);await runPanel(loadWorkflows);}
    catch(error){ui.workflowStatus.textContent=message(error);}
  }
  function selectedChat(ctx=context()){return ctx.historyPreview?ctx.historyChat:ctx.currentChat;}
  function selectedThread(ctx=context()){return ctx.threadId||(ctx.historyPreview?ctx.historyChat?.id:null);}
  async function mutateChat(method,params={}){const ctx=context(),threadId=selectedThread(ctx);if(!threadId||ctx.busy)return false;try{await call(method,{threadId,...params});if(ctx.historyPreview)local.updateHistoryMetadata?.(threadId,params);await local.refreshHistory();return true;}catch(error){local.notify(message(error),'error');return false;}}
  function renameChat(){const ctx=context(),chat=selectedChat(ctx),threadId=selectedThread(ctx);if(!threadId||ctx.busy)return;state.titleThread=threadId;ui.titleValue.value=chat?.title||$('chat-title').textContent;showDialog(ui.titleDialog);ui.titleValue.focus();}
  async function saveTitle(event){event.preventDefault();const title=ui.titleValue.value.trim();if(!title)return;try{await call('chats:rename',{threadId:state.titleThread,title});closeDialog(ui.titleDialog);if(context().historyPreview)local.updateHistoryMetadata?.(state.titleThread,{title});await local.refreshHistory();if(context().threadId===state.titleThread||context().historyThreadId===state.titleThread)$('chat-title').textContent=title;}catch(error){local.notify(message(error),'error');}}
  async function exportChat(event){const ctx=context(),threadId=selectedThread(ctx);if(!threadId||ctx.busy)return;try{const result=await call('chat:export',{threadId,format:event?.shiftKey?'json':'markdown'});const saved=await call('export:save',result);local.notify(saved?.path?'대화를 저장했습니다: '+saved.path:'내보내기를 취소했습니다.');}catch(error){local.notify(message(error),'error');}}
  async function forkChat(){const ctx=context();if(!ctx.threadId||ctx.busy)return;try{const result=await call('chat:fork',{threadId:ctx.threadId});await local.refreshHistory();if(result.thread?.id)await local.openConversation(result.thread.id);}catch(error){local.notify(message(error),'error');}}
  async function branchBeforeLast(){
    const ctx=context();if(!ctx.loaded||!ctx.threadId||ctx.busy||!feature('revertBranch')||$('chat-branch-before-last').disabled)return;
    try{
      const result=await call('chat:branch-before-last',{threadId:ctx.threadId});
      if(typeof result.thread?.id!=='string')throw Error('새 분기의 대화 ID를 받지 못했습니다.');
      await local.refreshHistory();await local.openConversation(result.thread.id);
      if(context().threadId===result.thread.id)local.notify('원래 대화를 보존한 새 분기를 열었습니다. 파일 변경은 되돌리지 않았습니다.');
      if(state.moreMenu)state.moreMenu.open=false;
    }catch(error){local.notify(message(error),'error');}
  }
  async function compactChat(){if(await mutateChat('chat:compact'))local.notify('문맥 정리를 요청했습니다. 로컬 모델의 완료를 기다려 주세요.');}
  function canSwitchContext(){if(state.panelBusy){local.notify('로컬 패널의 작업이 끝난 후 프로젝트를 바꾸세요.','error');return false;}if(state.terminalRunning){local.notify('터미널 명령을 중단하거나 완료한 뒤 프로젝트를 바꾸세요.','error');return false;}if(state.webSettingsDirty){local.openSettings();local.notify('웹 설정을 저장하거나 저장값으로 되돌린 후 프로젝트를 바꾸세요.','error');return false;}if(state.fileDirty){openPanel('files');notice('편집한 파일을 저장하거나 되돌린 후 프로젝트를 바꾸세요.','error');local.notify('편집한 파일을 저장하거나 되돌린 후 프로젝트를 바꾸세요.','error');return false;}return true;}
  function setupLayout(){
    let width=275,collapsed=false,manualNarrowExpand=false;try{width=Math.max(240,Math.min(520,Number(localStorage.getItem('mydex.sidebarWidth'))||275));collapsed=localStorage.getItem('mydex.sidebarCollapsed')==='true';}catch{}
    function setWidth(value){width=Math.max(240,Math.min(520,Math.min(window.innerWidth-360,value)));ui.shell.style?.setProperty('--mydex-sidebar-width',width+'px');ui.resizer.ariaValueNow=String(width);try{localStorage.setItem('mydex.sidebarWidth',String(width));}catch{}}
    function applySidebar(){const hidden=collapsed||(window.innerWidth<1000&&!manualNarrowExpand);ui.shell.dataset.sidebarCollapsed=String(hidden);ui.show.hidden=!hidden;}
    function collapse(value){collapsed=value;manualNarrowExpand=!value;applySidebar();try{localStorage.setItem('mydex.sidebarCollapsed',String(value));}catch{}}
    setWidth(width);applySidebar();window.addEventListener('resize',applySidebar);ui.collapse.addEventListener('click',()=>collapse(true));ui.show.addEventListener('click',()=>collapse(false));
    let dragging=false;ui.resizer.addEventListener('pointerdown',event=>{dragging=true;ui.resizer.setPointerCapture?.(event.pointerId);event.preventDefault();});
    ui.resizer.addEventListener('pointermove',event=>{if(dragging)setWidth(event.clientX);});ui.resizer.addEventListener('pointerup',()=>{dragging=false;});ui.resizer.addEventListener('pointercancel',()=>{dragging=false;});
    ui.resizer.addEventListener('keydown',event=>{if(event.key==='ArrowLeft'||event.key==='ArrowRight'){event.preventDefault();setWidth(width+(event.key==='ArrowRight'?10:-10));}});
  }
  function setupAppearance(){
    const select=$('appearance-select');if(!select)return;
    const valid=value=>['system','light','dark'].includes(value)?value:'system';
    function apply(value,persist){
      const theme=valid(value);select.value=theme;
      if(document.documentElement)document.documentElement.dataset.appearance=theme;
      if(persist)try{localStorage.setItem('mydex.appearancePreference',theme);}catch{}
      // Caption support is optional on older local runtimes; the UI theme remains usable.
      call('ui:appearance',{theme}).catch(()=>{});
    }
    let saved;try{saved=localStorage.getItem('mydex.appearancePreference');}catch{}
    apply(saved,false);select.addEventListener('change',()=>apply(select.value,true));
  }
  function setupMcpSettings(){
    const section=element('details','advanced-settings'),summary=element('summary','','고급 · 로컬 MCP 서버');section.append(summary,element('p','field-help','로컬 실행 파일만 연결합니다. 서버는 지정한 프로젝트에서만 활성화됩니다.'));
    const field=element('textarea');field.rows=7;field.spellcheck=false;field.ariaLabel='로컬 MCP 서버 JSON';field.placeholder='[{"id":"local-tool","command":"C:\\\\tools\\\\server.exe","args":[],"workspace":"C:\\\\project","enabled":true}]';
    const status=element('p','field-help');const save=button('MCP 설정 저장',async()=>{save.disabled=true;try{const servers=JSON.parse(field.value||'[]');if(!Array.isArray(servers))throw Error('서버 목록은 JSON 배열이어야 합니다.');const result=await call('mcp:save',{servers});state.mcpSettings=result;field.value=JSON.stringify(result.localMcpServers||[],null,2);status.textContent='로컬 MCP 설정을 저장했습니다. 새 대화부터 적용됩니다.';await loadCapabilities();}catch(error){status.textContent=message(error);}finally{save.disabled=false;}});
    section.open=true;section.append(field,save,status);($('settings-advanced-content')||ui.settings.children[1]).append(section);state.mcpField=field;state.mcpStatus=status;
    call('settings:get').then(settings=>{state.mcpSettings=settings;field.value=JSON.stringify(settings.localMcpServers||[],null,2);}).catch(error=>{status.textContent=message(error);});
  }
  function setupWebSettings(){
    const section=element('details','advanced-settings web-settings');section.id='web-settings';
    section.append(element('summary','','웹 검색·브라우저'),element('p','field-help','추론은 설정한 로컬 모델을 유지합니다. 일반 웹 검색은 검색어와 요청 URL을 인터넷에 보냅니다. 공식 문서 모드는 선택한 문서 모음을 로컬에서 검색하고, 수동 갱신할 때만 공식 문서 사이트에 익명으로 요청합니다.'));
    const fields=element('div','web-settings-fields');
    const create=(tag,id,label)=>{const wrap=element('label','web-settings-field');const title=element('span','',label),input=element(tag);input.id=id;input.ariaLabel=label;wrap.append(title,input);fields.append(wrap);return input;};
    const enabled=create('input','web-enabled','이 프로젝트에서 웹 검색·본문 읽기 사용');enabled.type='checkbox';enabled.parentNode.className+=' web-settings-check';
    const browserEnabled=create('input','web-browser-enabled','Chromium 브라우저 도구 사용');browserEnabled.type='checkbox';browserEnabled.parentNode.className+=' web-settings-check';
    const provider=create('select','web-provider','검색 공급자');
    for(const [value,label] of [['auto','자동 (DuckDuckGo / Bing)'],['bing','Bing'],['duckduckgo','DuckDuckGo'],['searxng','로컬 SearXNG'],['docs','공식 문서 (로컬 색인)']]){const option=element('option','',label);option.value=value;provider.append(option);}
    const searxng=create('input','web-searxng-url','로컬 SearXNG 주소');searxng.type='url';searxng.placeholder='http://127.0.0.1:8080';searxng.autocomplete='off';
    const docCollections=element('div','web-doc-collections');docCollections.id='web-document-collections';docCollections.append(element('p','field-help','검색에 사용할 공식 문서 모음을 선택하세요.'));const docChecks=[];
    for(const [id,label] of [['node','Node.js 파일 시스템 API'],['mdn','MDN Web API'],['python','Python 표준 라이브러리']]){const wrap=element('label','web-settings-field web-settings-check'),check=element('input');check.type='checkbox';check.value=id;check.ariaLabel=label;wrap.append(check,element('span','',label));docCollections.append(wrap);docChecks.push(check);}fields.append(docCollections);
    const browserPath=create('input','web-browser-path','Chrome·Chromium 실행 파일 (선택)');browserPath.type='text';browserPath.placeholder='비워 두면 설치된 Chrome·Edge를 찾습니다';browserPath.autocomplete='off';
    const allowBrowserWrites=create('input','web-allow-writes','허용한 사이트에서 POST 제출·파일 전송 사용');allowBrowserWrites.type='checkbox';allowBrowserWrites.parentNode.className+=' web-settings-check';
    const allowedWriteOrigins=create('textarea','web-write-origins','쓰기 허용 사이트 (한 줄에 https://example.com)');allowedWriteOrigins.rows=3;allowedWriteOrigins.spellcheck=false;allowedWriteOrigins.placeholder='https://example.com\nhttps://accounts.example.com';allowedWriteOrigins.autocomplete='off';
    allowedWriteOrigins.parentNode.append(element('span','field-help','주소의 프로토콜·호스트·포트가 일치하는 사이트에서만 POST와 파일 전송을 허용합니다.'));
    const origins=(id,label,example)=>{
      const input=create('textarea',id,label);
      input.rows=2;input.spellcheck=false;input.placeholder=example;return input;
    };
    const devOrigins=origins('web-dev-origins','개발 서버 주소 (한 줄에 하나)','http://localhost:3000');
    const realtimeOrigins=origins('web-realtime-origins','같은 사이트에서 허용할 WebSocket 주소','ws://localhost:3000');
    const popupOrigins=origins('web-popup-origins','새 탭으로 열 팝업의 출발·도착 사이트','https://example.com');
    const allowDownloads=create('input','web-allow-downloads','프로젝트의 Mydex-downloads 폴더에 다운로드 허용');
    allowDownloads.type='checkbox';allowDownloads.parentNode.className+=' web-settings-check';
    const originLines=input=>[...new Set(input.value.split(/\r?\n/).map(line=>line.trim()).filter(Boolean))];
    const persistSession=create('input','web-persist-session','앱 전용 로그인 세션을 이 PC에 보관');persistSession.type='checkbox';persistSession.parentNode.className+=' web-settings-check';
    fields.append(element('p','field-help','쿠키·localStorage를 앱 전용 평문 파일에 저장합니다. 세션 보관을 끄면 이후 자동 보관을 중단합니다. 이미 보관된 세션은 아래 버튼으로 비울 수 있습니다.'));
    const headless=create('input','web-headless','브라우저 창 숨기기');headless.type='checkbox';headless.parentNode.className+=' web-settings-check';headless.parentNode.hidden=true;
    const browserDisplay=document.createElement('p');browserDisplay.className='field-help';browserDisplay.textContent='Chromium은 대화 오른쪽의 웹 패널에서 사용할 수 있습니다.';headless.parentNode.parentNode.append(browserDisplay);
    fields.append(element('p','field-help','오른쪽 웹 패널에서 페이지를 보고 직접 입력할 수 있습니다.'));
    const runtime=element('p','field-help');runtime.id='web-runtime-status';
    const status=element('p','field-help');status.id='web-settings-status';status.role='status';status.textContent='웹 설정을 불러오는 중입니다.';
    const actions=element('div','web-settings-actions');let loaded=false,saving=false,version=0;
    const value=()=>({enabled:enabled.checked===true,browserEnabled:browserEnabled.checked===true,provider:provider.value,browserPath:browserPath.value.trim(),searxngUrl:searxng.value.trim(),allowBrowserWrites:allowBrowserWrites.checked===true,allowedWriteOrigins:[...new Set(allowedWriteOrigins.value.split(/\r?\n/).map(value=>value.trim()).filter(Boolean))],devOrigins:originLines(devOrigins),popupOrigins:originLines(popupOrigins),realtimeOrigins:originLines(realtimeOrigins),allowDownloads:allowDownloads.checked===true,persistSession:persistSession.checked===true,headless:headless.checked===true,...(provider.value==='docs'?{documentCollections:docChecks.filter(check=>check.checked).map(check=>check.value)}:{})});
    let baseline='';
    const update=()=>{enabled.disabled=!loaded||saving;browserEnabled.disabled=!loaded||saving||!enabled.checked;provider.disabled=!loaded||saving||!enabled.checked;searxng.disabled=!loaded||saving||!enabled.checked||provider.value!=='searxng';searxng.parentNode.hidden=provider.value!=='searxng';docCollections.hidden=provider.value!=='docs';for(const check of docChecks)check.disabled=!loaded||saving||!enabled.checked||provider.value!=='docs';const browserDisabled=!loaded||saving||!enabled.checked||!browserEnabled.checked;for(const input of [devOrigins,realtimeOrigins,popupOrigins,allowDownloads])input.disabled=browserDisabled;browserPath.disabled=browserDisabled;allowBrowserWrites.disabled=browserDisabled;allowedWriteOrigins.disabled=browserDisabled||!allowBrowserWrites.checked;persistSession.disabled=browserDisabled;headless.disabled=browserDisabled;save.disabled=!loaded||saving;restore.disabled=saving;state.webSettingsDirty=loaded&&JSON.stringify(value())!==baseline;clearSession.disabled=!loaded||saving||state.webSettingsDirty;docStatusButton.disabled=!loaded||saving||!enabled.checked||provider.value!=='docs'||state.webSettingsDirty;docRefreshButton.disabled=!loaded||saving||!enabled.checked||provider.value!=='docs'||state.webSettingsDirty;reportActivity();};
    const apply=result=>{enabled.checked=result.enabled===true;browserEnabled.checked=result.browserEnabled===true;provider.value=['auto','bing','duckduckgo','searxng','docs'].includes(result.provider)?result.provider:'auto';browserPath.value=result.browserPath||'';searxng.value=result.searxngUrl||'';const selected=Array.isArray(result.documentCollections)?result.documentCollections:['node','mdn','python'];for(const check of docChecks)check.checked=selected.includes(check.value);allowBrowserWrites.checked=result.allowBrowserWrites===true;allowedWriteOrigins.value=Array.isArray(result.allowedWriteOrigins)?result.allowedWriteOrigins.filter(value=>typeof value==='string').join('\n'):'';for(const [input,list] of [[devOrigins,result.devOrigins],[realtimeOrigins,result.realtimeOrigins],[popupOrigins,result.popupOrigins]])input.value=Array.isArray(list)?list.join('\n'):'';
    allowDownloads.checked=result.allowDownloads===true;persistSession.checked=result.persistSession===true;headless.checked=result.headless!==false;runtime.textContent=result.runtimeAvailable?'웹 도구 실행 환경이 준비되어 있습니다. 문서 색인은 앱의 bundled Node 런타임에서 실행됩니다.':'웹 도구 실행 환경이 준비되지 않았습니다. 설치 상태를 확인하세요.';baseline=JSON.stringify(value());loaded=true;update();};
    const refresh=async(force=false)=>{if(saving||state.webSettingsDirty&&!force)return;const request=++version;try{const result=await call('web:status');if(request!==version||saving)return;apply(result);status.textContent=enabled.checked?'웹 도구 사용이 켜져 있습니다.':'웹 도구 사용이 꺼져 있습니다.';status.dataset.tone='neutral';}catch(error){if(request!==version)return;status.textContent=message(error);status.dataset.tone='error';loaded=false;update();}};
    const save=button('웹 설정 저장',async()=>{if(saving||!loaded)return;saving=true;++version;update();try{if(busy())throw Error('현재 작업을 끝내거나 중단한 뒤 웹 설정을 저장하세요.');const result=await call('web:save',value());apply(result);status.textContent='웹 설정을 저장했습니다. 새 대화나 다시 시작한 엔진부터 적용됩니다.';status.dataset.tone='success';await loadCapabilities();}catch(error){status.textContent=message(error);status.dataset.tone='error';}finally{saving=false;update();}});save.id='web-settings-save';
    const restore=button('저장값으로 되돌리기',()=>refresh(true));restore.id='web-settings-restore';
    const clearSession=button('이 프로젝트 로그인 세션 비우기',async()=>{if(saving||!loaded)return;if(state.webSettingsDirty){status.textContent='웹 설정을 저장하거나 저장값으로 되돌린 뒤 로그인 세션을 비우세요.';status.dataset.tone='error';return;}saving=true;++version;update();try{if(busy())throw Error('현재 작업을 끝내거나 중단한 뒤 로그인 세션을 비우세요.');const result=await call('web:session-clear');apply(result);status.textContent='이 프로젝트의 앱 전용 로그인 세션을 비웠습니다.';status.dataset.tone='success';}catch(error){status.textContent=message(error);status.dataset.tone='error';}finally{saving=false;update();}});clearSession.id='web-session-clear';
    const docIndexStatus=element('p','field-help');docIndexStatus.id='web-document-index-status';const showDocumentStatus=async()=>{saving=true;update();try{const result=await call('web:documents-status');docIndexStatus.textContent=(result.collections||[]).map(item=>{const failed=item.lastResult?.errors?.length?` · 마지막 갱신 오류 ${item.lastResult.errors.length}건`:'';return `${item.label}: ${item.documents}개 문서 · ${item.lastCrawl?new Date(item.lastCrawl).toLocaleString():'아직 갱신 안 됨'}${failed}`;}).join(' / ')||'선택한 문서 모음이 없습니다.';}catch(error){docIndexStatus.textContent=message(error);}finally{saving=false;update();}};
    const docStatusButton=button('색인 상태 확인',showDocumentStatus);docStatusButton.id='web-document-status';const docRefreshButton=button('공식 문서 색인 갱신',async()=>{saving=true;++version;update();docIndexStatus.textContent='공식 사이트에서 문서를 확인하고 색인하는 중입니다. 앱을 닫지 마세요.';try{if(busy())throw Error('현재 작업을 끝낸 뒤 문서 색인을 갱신하세요.');const result=await call('web:documents-refresh');docIndexStatus.textContent=`갱신 완료: 확인 ${result.checked}개 · 색인 ${result.indexed}개 · 변경 없음 ${result.unchanged}개 · 비활성화 ${result.removed}개`;if(result.errors?.length&&result.indexed+result.unchanged+result.removed===0)throw Error(`공식 문서 색인을 갱신하지 못했습니다. 실패 ${result.errors.length}건.`);status.textContent=result.errors?.length?`일부 페이지를 건너뛰었습니다 (${result.errors.length}).`:'공식 문서 색인을 갱신했습니다.';status.dataset.tone=result.errors?.length?'neutral':'success';}catch(error){docIndexStatus.textContent=message(error);status.textContent=message(error);status.dataset.tone='error';}finally{saving=false;update();}});docRefreshButton.id='web-document-refresh';actions.append(restore,save,clearSession,docStatusButton,docRefreshButton);
    for(const input of [enabled,browserEnabled,provider,searxng,browserPath,allowBrowserWrites,allowedWriteOrigins,devOrigins,realtimeOrigins,popupOrigins,allowDownloads,persistSession,headless,...docChecks])for(const event of ['input','change'])input.addEventListener(event,()=>{++version;update();status.textContent=state.webSettingsDirty?'저장하지 않은 웹 설정이 있습니다.':'저장된 웹 설정과 같습니다.';status.dataset.tone='neutral';});
    section.open=true;section.append(fields,runtime,docIndexStatus,actions,status);($('settings-web-content')||ui.settings.children[1]).append(section);ui.webSettingsRefresh=refresh;update();refresh();
  }
  function showMcpInput(event){
    if([...$('approvals').children].some(card=>card.dataset.mcpRequestId===String(event.id)))return;
    const params=event.params||{},card=element('div','approval-card'),heading=element('p','approval-title',params.message||'로컬 도구에 필요한 정보');card.threadId=params.threadId||context().threadId;card.append(heading);
    const schema=params.requestedSchema||params.schema;const fields=[];const unsupportedFields=Object.values(schema?.properties||{}).some(spec=>!['string','number','integer','boolean'].includes(spec.type));const urlMode=params.mode==='url'||!schema||schema.type!=='object'||unsupportedFields;
    const webToolLabels={web_search:'웹 검색',web_fetch:'웹 본문 읽기',browser_open:'Chromium 페이지 열기',browser_read:'브라우저 페이지 읽기',browser_click:'페이지 요소 클릭',browser_fill:'페이지 입력',browser_close:'브라우저 닫기',browser_upload:'프로젝트 파일 업로드 선택',browser_session_clear:'앱 전용 로그인 세션 비우기',browser_tabs:'브라우저 탭 관리'};
    const match=typeof params.message==='string'?/^Allow the mydex_web MCP server to run tool "([a-z_]+)"\?$/.exec(params.message):null;
    const emptySchema=schema?.type==='object'&&schema.properties&&typeof schema.properties==='object'&&!Array.isArray(schema.properties)&&Object.keys(schema.properties).length===0&&(!Object.hasOwn(schema,'required')||Array.isArray(schema.required)&&schema.required.length===0)&&Object.keys(schema).every(key=>['type','properties','required','additionalProperties'].includes(key))&&(!Object.hasOwn(schema,'additionalProperties')||schema.additionalProperties===false);
    const toolApproval=event.method==='mcpServer/elicitation/request'&&params.mode==='form'&&params.serverName==='mydex_web'&&emptySchema&&match&&match[0]===params.message&&Object.hasOwn(webToolLabels,match[1]);
    const chatEligible=toolApproval&&event.executionPermission?.eligible===true&&typeof event.executionPermission.threadId==='string'&&event.executionPermission.threadId.length>0&&event.executionPermission.threadId.length<=200;
    if(toolApproval){
      heading.textContent=`웹 도구 실행 승인 · ${webToolLabels[match[1]]}`;
      card.dataset.webTool=match[1];
      card.append(element('p','field-help',`mydex_web · ${match[1]} 도구를 실행하도록 허용할까요?`),element('p','field-help',chatEligible?'이번 허용은 이 요청만 실행합니다. 채팅 전체 허용은 명령·파일 변경·지원 웹 도구에 재실행 후에도 적용됩니다. 질문은 별도이며 설정 → 일반에서 해제할 수 있습니다.':'이번 한 번만 허용합니다. 거절하거나 취소하면 이번 요청을 실행하지 않습니다.'));
    }
    if(urlMode)card.append(element('p','field-help','외부 URL 또는 지원하지 않는 입력 형식입니다. 요청을 거절할 수 있습니다.'));
    else for(const [name,spec] of Object.entries(schema.properties||{})){
      const wrap=element('div','question-field'),label=element('p','',spec.title||name);if(spec.description)label.title=spec.description;wrap.append(label);let input;
      if(Array.isArray(spec.enum)){input=element('select');for(const value of spec.enum){const option=element('option','',String(value));option.value=String(value);input.append(option);}}
      else {input=element('input');input.type=spec.type==='boolean'?'checkbox':['number','integer'].includes(spec.type)?'number':'text';if(spec.type==='integer')input.step='1';if(spec.minimum!=null)input.min=String(spec.minimum);if(spec.maximum!=null)input.max=String(spec.maximum);if(spec.maxLength)input.maxLength=spec.maxLength;if(spec.default!=null){if(spec.type==='boolean')input.checked=!!spec.default;else input.value=String(spec.default);}}
      input.ariaLabel=spec.title||name;wrap.append(input);card.append(wrap);fields.push({name,spec,input});
    }
    const actions=element('div','approval-actions');
    async function respond(action,scope){if(scope==='chat'&&!chatEligible)return;const content={};if(action==='accept')for(const {name,spec,input} of fields){let value=spec.type==='boolean'?input.checked:['number','integer'].includes(spec.type)?Number(input.value):input.value;if((schema.required||[]).includes(name)&&spec.type!=='boolean'&&!String(input.value).trim()){local.notify('필수 항목을 입력하세요.','error');input.focus();return;}if(spec.type==='integer'&&!Number.isInteger(value)){local.notify('정수를 입력하세요.','error');return;}if(['number','integer'].includes(spec.type)&&!Number.isFinite(value)){local.notify('숫자를 입력하세요.','error');return;}if(Array.isArray(spec.enum))value=spec.enum.find(entry=>String(entry)===input.value);content[name]=value;}
      for(const b of actions.children)b.disabled=true;try{await call('elicitation:respond',{requestId:event.id,action,...(action==='accept'?{content}:{}),...(scope==='chat'?{scope:'chat'}:{})});card.remove();local.resolveRequest?.(event.id);$('approvals').hidden=!$('approvals').children.length;if(toolApproval){local.notify(scope==='chat'?'이 채팅의 지원 도구를 모두 허용했습니다. 설정 → 일반에서 변경할 수 있습니다.':action==='accept'?'이번 웹 도구 실행을 허용했습니다.':'이번 웹 도구 실행을 허용하지 않았습니다.');local.refreshPermissions?.();}}catch(error){local.notify(message(error),'error');for(const b of actions.children)b.disabled=false;}}
    actions.append(button(toolApproval?'이번 실행 거절':'거절',()=>respond('decline')));if(!urlMode)actions.append(button('취소',()=>respond('cancel')),button(toolApproval?'이번 도구 실행 허용':'정보 전달',()=>respond('accept'),'primary-button'));
    if(chatEligible)actions.append(button('이 채팅에서 모두 허용',()=>respond('accept','chat'),'secondary-button approval-chat-allow'));
    card.append(actions);$('approvals').append(card);local.registerRequest?.(event.id,card);$('approvals').hidden=false;card.dataset.mcpRequestId=String(event.id);
  }
  for(const view of Object.keys(tabs))$(view+'-tab')?.addEventListener('click',()=>openPanel(view));
  const toolPanel=$('conversation-tools-panel'),toolToggle=$('conversation-tools-toggle'),toolTabs=[['queue','conversation-tools-queue-tab'],['roles','conversation-tools-roles-tab'],['memory','conversation-tools-memory-tab']];
  let toolOpener=null;
  function fitConversationTools(){if(toolPanel.hidden)return;if(window.innerWidth>=1260){toolPanel.style.maxHeight='';return;}const area=$('workspace-content').getBoundingClientRect(),composer=$('chat-form').getBoundingClientRect(),approvals=$('approvals'),boundary=approvals&&!approvals.hidden?Math.min(approvals.getBoundingClientRect().top,composer.top):composer.top,available=Math.max(0,Math.floor(boundary-area.top-16));if(!approvals?.hidden&&available<128){closeConversationTools();return;}toolPanel.style.maxHeight=available+'px';}
  window.addEventListener('resize',fitConversationTools);if(typeof ResizeObserver==='function'){const toolFitObserver=new ResizeObserver(fitConversationTools);toolFitObserver.observe($('chat-form'));toolFitObserver.observe($('approvals'));toolFitObserver.observe($('image-attachments'));}
  function selectConversationTool(name,focus=false){for(const [key,id]of toolTabs){const tab=$(id),pane=$('conversation-tools-'+key);tab.ariaSelected=String(key===name);tab.tabIndex=key===name?0:-1;pane.hidden=key!==name;}if(focus)$(toolTabs.find(([key])=>key===name)?.[1])?.focus();}
  function closeConversationTools(restore=true){if(toolPanel.hidden)return;toolPanel.hidden=true;toolToggle.ariaExpanded='false';$('workspace-content').dataset.conversationToolsOpen='false';if(restore){const target=toolOpener?.isConnected&&!toolOpener.disabled?toolOpener:toolToggle;target.focus();}}
  function openConversationTools(name='queue'){if(!toolPanel.hidden){selectConversationTool(name,true);fitConversationTools();return;}toolOpener=document.activeElement;window.MydexBrowserPanel?.hide?.();if(!ui.panel.hidden)closePanel();toolPanel.hidden=false;toolToggle.ariaExpanded='true';$('workspace-content').dataset.conversationToolsOpen='true';selectConversationTool(name,true);requestAnimationFrame(fitConversationTools);}
  toolToggle.addEventListener('click',()=>toolPanel.hidden?openConversationTools():closeConversationTools());$('conversation-tools-close').addEventListener('click',()=>closeConversationTools());
  for(const [name,id]of toolTabs)$(id).addEventListener('click',()=>selectConversationTool(name));
  selectConversationTool('queue');
  $('conversation-tools-role-launch').addEventListener('click',event=>document.dispatchEvent(new CustomEvent('mydex:open-role-agents',{detail:{opener:event.currentTarget}})));
  toolPanel.addEventListener('keydown',event=>{if(event.key==='Escape'&&!event.isComposing&&!document.querySelector('dialog[open]')){event.preventDefault();closeConversationTools();return;}if(event.key==='ArrowRight'||event.key==='ArrowLeft'){const current=toolTabs.findIndex(([,id])=>$(id)===document.activeElement);if(current>=0){event.preventDefault();const next=(current+(event.key==='ArrowRight'?1:-1)+toolTabs.length)%toolTabs.length;selectConversationTool(toolTabs[next][0],true);}}});
  document.addEventListener('mydex:open-conversation-tools',event=>openConversationTools(event.detail?.tab||'queue'));
  $('chat-tab-button').addEventListener('click',closePanel);$('open-tools-button').addEventListener('click',()=>openPanel('tools'));
  ui.panelClose.addEventListener('click',closePanel);ui.panelRefresh.addEventListener('click',()=>state.view&&loadView(state.view));
  ui.settingsOpen.addEventListener('click',()=>local.openSettings());ui.settingsClose.addEventListener('click',()=>closeDialog(ui.settings));
  ui.fileContent.addEventListener('input',()=>{state.fileDirty=!!state.file&&ui.fileContent.value!==state.file.content;ui.fileStatus.textContent=state.fileDirty?'저장하지 않은 변경 사항이 있습니다.':'저장된 파일과 같습니다.';contextChanged();});ui.fileSave.addEventListener('click',saveFile);
  const revertFile=button('되돌리기',()=>{if(state.file&&!state.file.image){ui.fileContent.value=state.file.content;state.fileDirty=false;ui.fileStatus.textContent='읽어 온 내용으로 되돌렸습니다.';contextChanged();}});ui.fileRevert=revertFile;ui.editor.children[0].append(revertFile);
  ui.imagePreview=element('img','file-image-preview');ui.imagePreview.hidden=true;ui.editor.append(ui.imagePreview);
  ui.skillChips=element('div','selected-skill-chips');ui.skillChips.ariaLabel='요청에 사용할 로컬 스킬';ui.skillChips.hidden=true;const composer=$('chat-form');if(composer.insertBefore&&composer.children[2])composer.insertBefore(ui.skillChips,composer.children[2]);else composer.append(ui.skillChips);
  ui.workspaceSearchForm.addEventListener('submit',searchWorkspace);$('git-unstaged').addEventListener('click',()=>runPanel(()=>showDiff()));$('git-staged').addEventListener('click',()=>runPanel(()=>showDiff(undefined,true)));$('git-history').addEventListener('click',gitHistory);
  ui.terminalForm.addEventListener('submit',runTerminal);ui.terminalStop.addEventListener('click',async()=>{try{await call('terminal:cancel');notice('터미널 중단을 요청했습니다.');}catch(error){report(error);}});ui.workflowScheduleKind.addEventListener('change',updateWorkflowSchedule);
  $('chat-rename').addEventListener('click',renameChat);ui.titleForm.addEventListener('submit',saveTitle);for(const id of ['chat-action-close','chat-action-cancel'])$(id).addEventListener('click',()=>closeDialog(ui.titleDialog));
  $('chat-pin').addEventListener('click',()=>mutateChat('chats:pin',{pinned:!selectedChat()?.pinned}));
  $('chat-archive').addEventListener('click',async()=>{const ctx=context(),archived=!selectedChat(ctx)?.archived;if(await mutateChat('chats:archive',{archived})){if(archived&&!ctx.historyPreview)await local.newConversation();}});
  $('chat-export').addEventListener('click',exportChat);$('chat-fork').addEventListener('click',forkChat);$('chat-compact').addEventListener('click',compactChat);
  $('chat-export').title='Markdown으로 내보내기 · Shift+클릭은 JSON';
  const reviewButton=button('',()=>document.dispatchEvent(new Event('mydex:open-review')),'toolbar-icon icon-review');reviewButton.id='chat-review';reviewButton.title='검토 범위를 선택해 코드 리뷰';reviewButton.ariaLabel='코드 리뷰';$('chat-compact').parentNode.append(reviewButton);
  const roleButton=button('역할 작업 맡기기',event=>{openConversationTools('roles');document.dispatchEvent(new CustomEvent('mydex:open-role-agents',{detail:{opener:event.currentTarget}}));},'secondary-button role-agent-launch');roleButton.id='chat-delegate-role';roleButton.title='현재 프로젝트에서 하위 역할 대화에 작업 맡기기';roleButton.ariaLabel='역할 작업 맡기기';$('chat-compact').parentNode.append(roleButton);
  const moreMenu=element('details','chat-more-actions'),moreSummary=element('summary','toolbar-icon','···'),moreItems=element('div','chat-more-menu');moreSummary.ariaLabel='대화 추가 작업';moreSummary.title='대화 추가 작업';
  for(const [id,title] of [['chat-rename','대화 이름 변경'],['chat-pin','대화 고정'],['chat-archive','대화 보관'],['chat-delete','대화 삭제'],['chat-export','대화 내보내기']]){
    const action=$(id),label=element('span','chat-menu-label',title);action.className='chat-menu-button';action.append(label);action.addEventListener('click',()=>{moreMenu.open=false;});state.actionLabels.set(id,label);moreItems.append(action);
  }
  const branchButton=button('마지막 요청 전으로 분기',branchBeforeLast,'chat-menu-button');branchButton.id='chat-branch-before-last';branchButton.title='현재 대화를 보존하고 마지막 사용자 요청 이전의 새 대화를 만듭니다. 파일 변경은 되돌리지 않습니다.';
  moreItems.append(branchButton,element('p','field-help','원래 대화와 파일을 유지한 새 대화를 만듭니다.'));moreMenu.append(moreSummary,moreItems);$('chat-compact').parentNode.append(moreMenu);state.moreMenu=moreMenu;
  $('workflow-create').addEventListener('click',()=>editWorkflow());ui.workflowForm.addEventListener('submit',saveWorkflow);for(const id of ['workflow-close','workflow-cancel'])$(id).addEventListener('click',()=>closeDialog(ui.workflowDialog));
  for(const [id,prompt] of [['example-code','이 프로젝트의 코드 구조를 살펴보고 주요 파일을 설명해 주세요.'],['example-fix','이 프로젝트에서 확인할 문제가 있는지 살펴보고 원인과 해결 방법을 제안해 주세요.'],['example-feature','이 프로젝트에 새 기능을 추가하고 싶습니다. 먼저 구조를 살펴보고 필요한 질문을 해 주세요.']])$(id).addEventListener('click',()=>{$('prompt').value=prompt;$('prompt').dispatchEvent?.(new Event('input'));$('prompt').focus();});
  window.MydexWorkbench=Object.freeze({contextChanged,canSwitchContext,openPanel,selectedSkillPaths:()=>[...state.selectedSkills.keys()],focusChatActions:()=>moreSummary.focus(),mutationBusy:()=>!!(state.panelBusy||state.terminalRunning||ui.settings.open||ui.titleDialog.open||ui.workflowDialog.open)});
  setupLayout();setupAppearance();setupMcpSettings();setupWebSettings();contextChanged();
  loadCapabilities().catch(error=>{state.capabilitiesLoaded=true;notice('지원 기능을 확인하지 못했습니다: '+message(error),'error');contextChanged();});
  window.addEventListener('mydex-pty-status',event=>{state.terminalRunning=!!event.detail?.active;contextChanged();});
  const unsubscribe=api?.onEvent?.(event=>{
    if(event.type==='mcp-input')showMcpInput(event);
    if(event.type==='notification'&&event.method==='serverRequest/resolved')for(const card of [...$('approvals').children])if(card.dataset.mcpRequestId===String(event.params?.requestId))card.remove();
    if(event.type==='terminal-status'){state.terminalRunning=!!(event.running??event.active);contextChanged();}
    if(['features-changed','workbench-features-changed','workbench.features-changed'].includes(event.type)){loadCapabilities().catch(report);if(state.view==='automation'&&!ui.panel.hidden)runPanel(loadWorkflows);if(event.error)report(event.error);}
    if(event.type==='feature-error')report(event.message||'로컬 작업을 완료하지 못했습니다.');
  });
  window.addEventListener('beforeunload',()=>{if(typeof unsubscribe==='function')unsubscribe();},{once:true});
  window.addEventListener('focus',()=>{windowFocused=true;reportActivity();});window.addEventListener('blur',()=>{windowFocused=false;reportActivity();});document.addEventListener?.('visibilitychange',reportActivity);
  for(const dialog of [ui.settings,ui.titleDialog,ui.workflowDialog,$('chat-delete-dialog'),$('project-delete-dialog')])dialog?.addEventListener('close',()=>{local?.syncDeleteControls?.();reportActivity();});
  document.addEventListener?.('keydown',event=>{if(event.defaultPrevented||event.isComposing||$('chat-delete-dialog')?.open||$('project-delete-dialog')?.open)return;const openDialog=document.querySelector('dialog[open]');if(openDialog&&![ui.settings,ui.titleDialog,ui.workflowDialog].includes(openDialog))return;if(event.key==='Escape'){if(ui.settings.open)closeDialog(ui.settings);else if(ui.titleDialog.open)closeDialog(ui.titleDialog);else if(ui.workflowDialog.open)closeDialog(ui.workflowDialog);else closePanel();}if((event.ctrlKey||event.metaKey)&&event.key.toLowerCase()==='n'&&!ui.settings.open&&!ui.titleDialog.open&&!ui.workflowDialog.open&&!openDialog){event.preventDefault();local.newConversation();}});
})();
