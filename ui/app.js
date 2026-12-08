'use strict';

(() => {
  const $ = (id) => document.getElementById(id);
  const ui = {
    form: $('settings-form'), baseUrl: $('base-url'), model: $('model-id'), apiKeyEnv: $('api-key-env'),
    timeoutMs: $('timeout-ms'), contextWindow: $('context-window'), reasoningEffort:$('reasoning-effort'), reasoningSupport:$('reasoning-support'), reasoningHelp:$('reasoning-help'), workspace: $('workspace'), save: $('save-button'), revert: $('revert-button'),
    test: $('test-button'), models: $('models-button'), modelOptions: $('model-options'), workspaceButton: $('workspace-button'),
    settingsStatus: $('settings-status'), conversationStatus: $('conversation-status'), badge: $('connection-badge'),
    connectionLabel: $('connection-label'), messages: $('messages'), empty: $('empty-state'), approvals: $('approvals'),
    chatForm: $('chat-form'), prompt: $('prompt'), send: $('send-button'), stop: $('stop-button'),
    newChat: $('new-chat-button'), workspaceCaption: $('workspace-caption'),
    projectList: $('project-list'), chatList: $('chat-list'), addProject: $('add-project-button'),
    historyStatus: $('history-status'), chatCount: $('chat-count'), projectName: $('project-name'), chatTitle: $('chat-title'), settingsPanel: $('settings-panel'),
    modelCaption: $('model-caption'), tokenUsage: $('token-usage'),
    toolList: $('tool-list'), toolCount: $('tool-count'), toolStatus: $('tool-status'),
    search: $('chat-search'), clearSearch: $('chat-search-clear'), archived: $('show-archived'), selectedChats: $('selected-chats-container'),
    policyDefault:$('permissions-default-mode'),policyDefaultSave:$('permissions-default-save'),policyDefaultStatus:$('permissions-default-status'),
    policyChat:$('permissions-chat-mode'),policyChatSave:$('permissions-chat-save'),policyChatStatus:$('permissions-chat-status'),policyChatName:$('permissions-chat-name'),policyRefresh:$('permissions-refresh'),
    progress:$('work-progress'),progressPhase:$('work-progress-phase'),progressTime:$('work-progress-time'),progressDetail:$('work-progress-detail'),progressRefresh:$('work-progress-refresh'),
    imageChoose:$('image-choose'),imageList:$('image-attachments'),imageStatus:$('image-status'),imageHint:$('image-hint'),
    composerReasoning:$('composer-reasoning'),composerReasoningControl:$('composer-reasoning-control'),composerReasoningStatus:$('composer-reasoning-status'),
    compactProgress:$('composer-progress'),compactPhase:$('composer-progress-phase'),compactTime:$('composer-progress-time'),compactStop:$('composer-progress-stop'),latest:$('messages-latest'),
    deleteChat:$('chat-delete'),deleteDialog:$('chat-delete-dialog'),deleteTitle:$('chat-delete-name'),deleteCancel:$('chat-delete-cancel'),deleteConfirm:$('chat-delete-confirm'),deleteStatus:$('chat-delete-status'),
    deletionPanel:$('deletion-cleanup-panel'),deletionList:$('deletion-cleanup-list'),deleteHeading:$('chat-delete-title'),deleteDescription:$('chat-delete-description'),
    projectDeleteDialog:$('project-delete-dialog'),projectDeleteHeading:$('project-delete-title'),projectDeleteName:$('project-delete-name'),projectDeleteCount:$('project-delete-count'),projectDeleteDescription:$('project-delete-description'),projectDeleteStatus:$('project-delete-status'),projectDeleteCancel:$('project-delete-cancel'),projectDeleteConfirm:$('project-delete-confirm'),
    emptyProject:$('empty-add-project'),emptyTitle:$('empty-title'),emptyDescription:$('empty-description'),emptyExamples:$('empty-examples'),
    historyActions:$('offline-history-actions'),historyNote:$('offline-history-note'),historyRelink:$('history-relink'),historyContinue:$('history-continue'),
  };
  const policy={key:null,loaded:false,contextReady:false,defaultMode:'ask',chat:null,defaultDirty:false,chatDirty:false,read:0,savingDefault:false,savingChat:false,chatSave:0};
  const bridge = window.mydex;
  const state = {
    loaded: false, saved: null, threadId: null, turnId: null, sending: false, running: false,
    operation: false, stopping: false, items: new Map(), approvals: new Map(), completedTurns: new Set(), lastAssistant: null,
    projectId: null, projects: [], chats: [], recentChats:[], historyRecord:null, historyOnly:false, explicitProjectSelection:false, resumeFailed: false, agentRunning: 0,
    projectChats: new Map(), historyButtons: [], searchQuery: '', searchResults: null, historyEpoch: 0, reviewResults:new Map(),
    terminalRunning: false,
    lastTokenUsage: null,
    badgeStatus:{label:'로컬 대기',status:'idle',phase:'idle'},
    sendEpoch:0,progress:null,progressGeneration:-1,progressRevision:-1,workStartedAt:null,lastLocalActivity:null,progressTimer:null,progressChecking:false,lastStatusCheckAt:0,progressCheck:0,destroyed:false,connectionLost:false,
    turnErrors:new Map(),
    images:[],imageBusy:false,sendPending:false,imageRequest:0,imageView:0,imageNotice:'',imageTone:'neutral',
    composing:false,followLatest:true,deleteTarget:null,deleteButtons:[],
    pendingDeletions:new Map(),deletionDetails:new Map(),cleanupButtons:[],
    projectDeleteTarget:null,projectDeleteButtons:[],pendingProjectDeletions:new Map(),projectDeletionDetails:new Map(),
    quickReasoning:{saving:false,pending:null,request:0,message:'',tone:'neutral',context:null,savedKey:null},
  };
  const text = (value) => typeof value === 'string' ? value : value == null ? '' : JSON.stringify(value, null, 2);
  const webToolLabels={web_search:'웹 검색',web_fetch:'웹 본문 읽기',browser_open:'Chromium 페이지 열기',browser_read:'브라우저 페이지 읽기',browser_click:'페이지 요소 클릭',browser_fill:'페이지 입력',browser_close:'브라우저 닫기',browser_upload:'프로젝트 파일 업로드 선택',browser_session_clear:'앱 전용 로그인 세션 비우기',browser_tabs:'브라우저 탭 관리',browser_screenshot:'브라우저 화면 캡처',browser_snapshot:'브라우저 구조 관찰',browser_click_at:'화면 위치 클릭',browser_scroll:'브라우저 스크롤',browser_hover:'마우스 올리기',browser_drag:'페이지 드래그',browser_press_key:'페이지 키보드 조작',browser_type_text:'페이지 문자 입력'};
  const messageOf = (error) => error?.message || text(error) || '알 수 없는 오류가 발생했습니다.';
  const defaults = { baseUrl: 'http://127.0.0.1:1234/v1', model: '', apiKeyEnv: '', timeoutMs: 60000, contextWindow: 16384, reasoningSupport:'unverified',reasoningEffort:'default',workspace: '' };
  function normalizeSettings(value) {
    const result = value?.settings || value || {};
    return { ...defaults, ...result, apiKeyEnv: result.apiKeyEnv || '', workspace: result.workspace || '' };
  }
  function readForm() {
    return { baseUrl: ui.baseUrl.value.trim().replace(/\/+$/, ''), model: ui.model.value.trim(),
      apiKeyEnv: ui.apiKeyEnv.value.trim(), timeoutMs: Number(ui.timeoutMs.value), contextWindow:Number(ui.contextWindow.value), reasoningSupport:ui.reasoningSupport.value,reasoningEffort:ui.reasoningEffort.value,workspace: ui.workspace.value.trim() };
  }
  function sameSettings(a, b) { return !!a && !!b && Object.keys(defaults).every((key) => a[key] === b[key]); }
  function dirty() { return !sameSettings(readForm(), state.saved); }
  function settingsStatus(message, tone = 'neutral') { ui.settingsStatus.textContent = message; ui.settingsStatus.dataset.tone = tone; }
  function conversationStatus(message, tone = 'neutral') { ui.conversationStatus.textContent = message; ui.conversationStatus.dataset.tone = tone; }
  function connectionStatus(label, status = 'idle', phase = status==='error'?'failed':'idle') {
    state.badgeStatus={label,status,phase};renderWorkBadge();
  }
  function renderWorkBadge(){
    let badge=state.badgeStatus;
    if(badge.phase!=='disconnected'){
      if(state.stopping||state.running&&state.progress?.phase==='stopping')badge={label:'중단 요청 중',status:'running',phase:'stopping'};
      else if(state.approvals.size){
        const approval=[...state.approvals.values()].some(card=>card.dataset.requestKind==='approval'||card.dataset.webTool);
        badge={label:approval?'승인 대기':'응답 대기',status:'idle',phase:approval?'approval':'input'};
      }
      else if(state.running||state.sending){const phase=state.progress?.phase||'waiting';badge={label:({waiting:'응답 대기 중',thinking:'생각 중',responding:'답변 작성 중',tool:'도구 실행 중',approval:'승인 대기',stopping:'중단 요청 중'})[phase]||'응답 대기 중',status:'running',phase:['waiting','thinking','responding','tool','approval','stopping'].includes(phase)?phase:'waiting'};}
      else if(state.agentRunning>0)badge={label:'에이전트 작업 중',status:'running',phase:'agents'};
      else if(state.terminalRunning)badge={label:'터미널 실행 중',status:'running',phase:'terminal'};
    }
    ui.connectionLabel.textContent=badge.label;ui.badge.dataset.state=badge.status;ui.badge.dataset.phase=badge.phase;
  }
  function fillForm(settings) {
    for (const key of Object.keys(defaults)) ui[key].value = settings[key] ?? defaults[key];
    updateReasoningControls();
    updateWorkspaceCaption();
  }
  function updateReasoningControls(){
    if(!ui.reasoningSupport)return;
    const configured=ui.reasoningSupport.value==='strata';
    if(!configured)ui.reasoningEffort.value='default';
    ui.reasoningEffort.disabled=!configured||!state.loaded||state.operation||state.running||state.sending||state.agentRunning>0||state.terminalRunning;
    ui.reasoningHelp.textContent=!configured?'서버 기본값을 사용하며 별도 추론 옵션을 보내지 않습니다. 지원하는 API 방식이 확인되면 변경하세요.':ui.reasoningEffort.value==='default'?'Strata Responses를 사용합니다. 서버 기본값은 별도 추론 옵션을 보내지 않습니다.':ui.reasoningEffort.value==='none'?'Strata에 추론 끄기를 요청합니다. 실제 동작은 모델과 서버의 지원에 따라 달라집니다.':'Strata에 선택한 추론 수준을 요청합니다. 높을수록 응답이 오래 걸릴 수 있습니다. 현재 Strata의 높음은 내부 xhigh 수준에 대응합니다.';
  }
  function updateWorkspaceCaption() {
    ui.modelCaption.textContent = state.saved?.model || '로컬 모델';
    ui.workspaceCaption.textContent = ui.workspace.value || '작업 폴더 미선택';
    ui.workspaceCaption.title = ui.workspace.value;
    renderTokenUsage();
    renderComposerReasoning();
  }
  const reasoningLabels={default:'기본값',none:'끄기',low:'낮음',medium:'보통',high:'높음'};
  function composerReasoningLocked(){return !state.loaded||!state.saved||state.running||state.sending||state.agentRunning>0||state.terminalRunning||state.operation||state.stopping||state.quickReasoning.saving||state.imageBusy;}
  function quickReasoningNotice(message='',tone='neutral'){state.quickReasoning.message=message;state.quickReasoning.tone=tone;renderComposerReasoning();}
  function renderComposerReasoning(){
    if(!ui.composerReasoning)return;
    const q=state.quickReasoning,context=JSON.stringify([state.projectId,state.threadId]),savedKey=JSON.stringify([state.saved?.reasoningSupport,state.saved?.reasoningEffort]);
    if(!q.saving&&(q.context!==context||q.savedKey!==savedKey)){q.message='';q.tone='neutral';}
    q.context=context;q.savedKey=savedKey;
    const effort=Object.hasOwn(reasoningLabels,q.pending)?q.pending:Object.hasOwn(reasoningLabels,state.saved?.reasoningEffort)?state.saved.reasoningEffort:'default';
    ui.composerReasoning.value=effort;
    const configured=state.saved?.reasoningSupport==='strata',unsaved=!!state.saved&&dirty(),locked=composerReasoningLocked();
    ui.composerReasoning.disabled=locked||!configured||unsaved;
    const base='모든 채팅에 저장되는 추론 수준입니다. 선택하면 즉시 저장하고 다음 요청부터 적용됩니다.';
    const help=q.saving?'추론 수준을 저장하는 중입니다.':unsaved?'설정에 저장하지 않은 변경이 있습니다. 설정에서 저장하거나 되돌린 뒤 변경하세요.':!configured?'설정 → 로컬 모델에서 지원하는 Strata Responses 추론 API 방식을 먼저 선택하세요.':locked?'현재 작업이 끝나면 추론 수준을 변경할 수 있습니다.':base;
    ui.composerReasoning.title=help===base?base:help+' '+base;ui.composerReasoningControl.title=ui.composerReasoning.title;ui.composerReasoningControl.dataset.saving=String(q.saving);ui.composerReasoningControl.ariaBusy=String(q.saving);
    ui.composerReasoningStatus.textContent=q.message;ui.composerReasoningStatus.dataset.tone=q.tone;ui.composerReasoningStatus.hidden=!q.message;
  }
  async function saveComposerReasoning(){
    const effort=ui.composerReasoning.value,q=state.quickReasoning;
    if(q.saving){renderComposerReasoning();return;}
    if(!Object.hasOwn(reasoningLabels,effort)){quickReasoningNotice('추론 수준을 확인해 주세요.','error');return;}
    if(composerReasoningLocked()){quickReasoningNotice('현재 작업이 끝나면 추론 수준을 변경할 수 있습니다.','warning');return;}
    if(state.saved.reasoningSupport!=='strata'){quickReasoningNotice('설정에서 Strata Responses 추론 API 방식을 먼저 선택하세요.','warning');return;}
    if(dirty()){quickReasoningNotice('설정의 미저장 변경을 저장하거나 되돌린 뒤 변경하세요.','warning');return;}
    if(effort===state.saved.reasoningEffort){renderComposerReasoning();return;}
    const previous=state.saved,context=JSON.stringify([state.projectId,state.threadId]),request=++q.request;
    q.saving=true;q.pending=effort;q.message='추론 설정 저장 중…';q.tone='neutral';state.operation=true;syncControls();
    try{
      const result=normalizeSettings(await invoke('settings:save',{...previous,reasoningEffort:effort}));
      if(state.destroyed||request!==q.request)return;
      if(context!==JSON.stringify([state.projectId,state.threadId])||state.saved!==previous){q.message='화면이 바뀌었습니다. 설정에서 저장된 값을 확인해 주세요.';q.tone='warning';return;}
      if(result.reasoningEffort!==effort||Object.keys(previous).some(key=>key!=='reasoningEffort'&&JSON.stringify(previous[key])!==JSON.stringify(result[key])))throw Error('저장된 설정이 예상과 다릅니다. 설정에서 현재 값을 다시 확인해 주세요.');
      state.saved=result;ui.reasoningEffort.value=effort;updateReasoningControls();updateWorkspaceCaption();
      q.message=`${reasoningLabels[effort]} 저장됨 · 다음 요청부터 적용`;q.tone='success';
      settingsStatus('추론 수준을 저장했습니다. 모든 채팅의 다음 요청부터 적용됩니다.','success');
    }catch(error){if(!state.destroyed&&request===q.request){q.message='추론 수준을 저장하지 못했습니다. '+messageOf(error);q.tone='error';}}
    finally{if(!state.destroyed&&request===q.request){q.saving=false;q.pending=null;state.operation=false;syncControls();}}
  }
  function renderTokenUsage() {
    const usage=state.lastTokenUsage, count=usage?.last?.totalTokens;
    if(!Number.isFinite(count)||count<0){ui.tokenUsage.hidden=true;ui.tokenUsage.textContent='';return;}
    const configured=state.saved?.contextWindow||defaults.contextWindow;
    ui.tokenUsage.textContent=`최근 턴 토큰 ${count.toLocaleString('ko-KR')} / 설정 문맥 ${configured.toLocaleString('ko-KR')}`;
    ui.tokenUsage.title=`최근 턴에서 보고된 토큰 사용량입니다. 현재 남은 문맥의 정확한 추정값이 아닙니다.${Number.isFinite(usage.modelContextWindow)?' 엔진 보고 문맥: '+usage.modelContextWindow.toLocaleString('ko-KR')+'.':''}`;
    ui.tokenUsage.hidden=false;
  }
  function syncControls() {
    announceProductContext();
    renderWorkBadge();
    const busy = state.running || state.sending || state.agentRunning > 0 || state.terminalRunning;
    const locked = !state.loaded || state.operation || busy || state.imageBusy;
    for (const control of [ui.baseUrl, ui.model, ui.apiKeyEnv, ui.timeoutMs, ui.contextWindow, ui.reasoningSupport,ui.workspaceButton, ui.save, ui.revert, ui.test, ui.models, ui.addProject]) control.disabled = locked;
    updateReasoningControls();
    for (const button of state.historyButtons) button.disabled = !state.loaded || state.operation || state.sending || state.imageBusy || state.terminalRunning;
    ui.newChat.disabled = !state.loaded || state.operation || state.sending || state.imageBusy || state.terminalRunning || !state.projectId;
    if(ui.emptyProject)ui.emptyProject.disabled=locked;
    ui.send.disabled = locked || !state.projectId || state.historyOnly || state.stopping || state.resumeFailed || (!ui.prompt.value.trim() && !state.images.length);
    ui.stop.disabled = state.stopping || state.running&&state.progress?.phase==='stopping' || !(state.agentRunning > 0 || (state.running && state.threadId && state.turnId));
    const chatActive=state.sending||state.running||state.agentRunning>0||state.stopping;
    ui.send.hidden=chatActive;ui.stop.hidden=!chatActive;
    ui.stop.ariaLabel=state.stopping||state.running&&state.progress?.phase==='stopping'?'중단 요청 중':ui.stop.disabled?'작업 준비 중 · 중단 대기':'작업 중단';
    ui.stop.title=ui.stop.ariaLabel;
    if(!chatActive&&document.activeElement===ui.stop)ui.send.focus();
    ui.prompt.disabled = !state.loaded;
    window.MydexWorkbench?.contextChanged();
    if(state.loaded&&!state.operation)permissionsContextChanged();
    renderProgress();scheduleProgressTick();
    renderComposerReasoning();renderImageDraft();syncDeleteControls();
  }

  // Model requests contain opaque IDs, never renderer file paths or preview bytes.
  const imageLimits={count:4,file:2*1024*1024,total:8*1024*1024};
  const imageMimes=new Set(['image/png','image/jpeg','image/webp']);
  const imageContext=()=>JSON.stringify([state.projectId,state.threadId]);
  const safeImageUrl=value=>typeof value==='string'&&value.length<=3*1024*1024&&/^data:image\/(?:png|jpeg|webp);base64,[A-Za-z0-9+/]+={0,2}$/.test(value);
  const imageSize=bytes=>bytes>=1024*1024?(bytes/1024/1024).toFixed(1)+' MiB':Math.max(1,Math.ceil(bytes/1024))+' KiB';
  function imageLocked(){return !state.loaded||state.operation||state.running||state.sending||state.stopping||state.agentRunning>0||state.terminalRunning||state.imageBusy;}
  function imageNotice(message='',tone='neutral'){state.imageNotice=message;state.imageTone=tone;renderImageDraft();}
  function resetImages(){state.images=[];state.imageRequest++;state.imageBusy=false;state.imageNotice='';state.imageTone='neutral';renderImageDraft();}
  function imageMetadata(value){
    if(!value||typeof value.id!=='string'||!/^[A-Za-z0-9_-]{1,128}$/.test(value.id)||typeof value.name!=='string'||!imageMimes.has(value.mimeType)||!Number.isSafeInteger(value.bytes)||value.bytes<=0||value.bytes>imageLimits.file)return null;
    return {id:value.id,name:value.name.slice(0,255),mimeType:value.mimeType,bytes:value.bytes,width:value.width,height:value.height,...(safeImageUrl(value.previewDataUrl)?{previewDataUrl:value.previewDataUrl}:{})};
  }
  function imageCard(image,removable=false){
    const card=document.createElement('div');card.className='image-card';
    const preview=document.createElement('div');preview.className='image-preview';
    const placeholder=document.createElement('span');placeholder.className='image-placeholder';placeholder.textContent='이미지 미리보기 없음';preview.append(placeholder);
    const show=url=>{if(!safeImageUrl(url))return;const img=document.createElement('img');img.src=url;img.alt=image.name||'첨부 이미지';img.loading='lazy';img.addEventListener('error',()=>{preview.replaceChildren(placeholder);});preview.replaceChildren(img);};
    show(image.previewDataUrl);
    const label=document.createElement('span');label.className='image-name';label.textContent=image.name||'찾을 수 없는 이미지';label.title=label.textContent;
    const size=document.createElement('span');size.className='image-size';size.textContent=Number.isSafeInteger(image.bytes)?imageSize(image.bytes):'첨부를 확인할 수 없습니다';
    card.append(preview,label,size);
    if(removable){const remove=document.createElement('button');remove.type='button';remove.className='image-remove';remove.textContent='×';remove.ariaLabel=image.name+' 첨부 제거';remove.title='첨부 제거';remove.disabled=imageLocked();remove.addEventListener('click',()=>{if(imageLocked())return;state.images=state.images.filter(item=>item.id!==image.id);imageNotice();syncControls();ui.imageChoose?.focus();});card.append(remove);}
    return {card,show};
  }
  function renderImageDraft(){
    if(!ui.imageList)return;
    ui.imageList.replaceChildren();ui.imageList.hidden=!state.images.length;
    for(const image of state.images)ui.imageList.append(imageCard(image,true).card);
    const locked=imageLocked();if(ui.imageChoose){ui.imageChoose.disabled=locked||state.images.length>=imageLimits.count;ui.imageChoose.ariaBusy=String(state.imageBusy);}
    ui.chatForm.dataset.imageBusy=String(state.imageBusy);
    if(ui.imageHint)ui.imageHint.textContent=state.images.length?state.images.length+'/4개 · '+imageSize(state.images.reduce((sum,image)=>sum+image.bytes,0))+' / 8 MiB':'PNG · JPEG · WebP · 최대 4개, 각 2 MiB';
    if(ui.imageStatus){ui.imageStatus.textContent=state.imageBusy?'이미지를 준비하고 있습니다…':state.imageNotice;ui.imageStatus.dataset.tone=state.imageTone;ui.imageStatus.hidden=!state.imageBusy&&!state.imageNotice;}
  }
  function renderMessageImages(rendered,values,load){
    if(!Array.isArray(values)||!values.length)return;
    const list=document.createElement('div');list.className='message-images';list.ariaLabel='첨부 이미지';rendered.article.append(list);
    const view=state.imageView,context=imageContext();
    for(const value of values.slice(0,imageLimits.count)){
      const image=imageMetadata(value),entry=imageCard(image||{name:typeof value?.name==='string'?value.name:'찾을 수 없는 이미지'});list.append(entry.card);
      if(load&&image)invoke('attachments:preview',{id:image.id}).then(result=>{if(state.destroyed||view!==state.imageView||context!==imageContext()||!entry.card.parentNode)return;const preview=imageMetadata(result);if(preview?.id===image.id)entry.show(preview.previewDataUrl);}).catch(()=>{});
    }
  }
  async function collectImages(action){
    if(imageLocked())return;
    if(state.images.length>=imageLimits.count){imageNotice('이미지는 한 번에 최대 4개까지 첨부할 수 있습니다.','error');return;}
    const request=++state.imageRequest,context=imageContext();state.imageBusy=true;state.imageNotice='';syncControls();
    try{
      const result=await action();
      if(state.destroyed||request!==state.imageRequest||context!==imageContext())return;
      if(result?.canceled)return;
      if(!Array.isArray(result?.attachments))throw Error('이미지 정보를 받지 못했습니다. 다시 선택해 주세요.');
      const incoming=result.attachments.map(imageMetadata);
      if(incoming.some(image=>!image||!image.previewDataUrl))throw Error('지원하는 이미지 미리보기를 불러오지 못했습니다.');
      const merged=[...state.images];for(const image of incoming)if(!merged.some(item=>item.id===image.id))merged.push(image);
      if(merged.length>imageLimits.count)throw Error('이미지는 한 번에 최대 4개까지 첨부할 수 있습니다.');
      if(merged.reduce((sum,image)=>sum+image.bytes,0)>imageLimits.total)throw Error('첨부 이미지의 합계는 8 MiB 이하여야 합니다.');
      state.images=merged;state.imageNotice=incoming.length?'이미지를 첨부했습니다. 요청과 함께 로컬 모델로 보냅니다.':'';state.imageTone='neutral';
    }catch(error){if(!state.destroyed&&request===state.imageRequest&&context===imageContext()){state.imageNotice='이미지를 첨부하지 못했습니다. '+messageOf(error);state.imageTone='error';}}
    finally{if(!state.destroyed&&request===state.imageRequest){state.imageBusy=false;syncControls();}}
  }
  function readImageFile(file){return new Promise((resolve,reject)=>{const reader=new FileReader();reader.onload=()=>resolve({name:file.name||'붙여넣은 이미지.png',dataUrl:reader.result});reader.onerror=()=>reject(Error('이미지 파일을 읽지 못했습니다.'));reader.onabort=()=>reject(Error('이미지 읽기가 취소되었습니다.'));reader.readAsDataURL(file);});}
  function importImageFiles(files){
    if(imageLocked())return;
    collectImages(async()=>{
      if(!files.length)throw Error('PNG, JPEG 또는 WebP 이미지 파일을 선택해 주세요.');
      if(files.length+state.images.length>imageLimits.count)throw Error('이미지는 한 번에 최대 4개까지 첨부할 수 있습니다.');
      let total=state.images.reduce((sum,image)=>sum+image.bytes,0);
      for(const file of files){if(!imageMimes.has(file.type))throw Error('PNG, JPEG, WebP 이미지만 첨부할 수 있습니다.');if(!file.size||file.size>imageLimits.file)throw Error('각 이미지는 2 MiB 이하여야 합니다.');total+=file.size;}
      if(total>imageLimits.total)throw Error('첨부 이미지의 합계는 8 MiB 이하여야 합니다.');
      const images=await Promise.all(files.map(readImageFile));return invoke('attachments:import',{images});
    });
  }

  const progressPhases=new Set(['waiting','thinking','responding','tool','approval','stopping','completed','failed','interrupted','idle']);
  const progressStatuses=new Set(['running','idle','interrupted','failed']);
  const dateValue=value=>typeof value==='string'&&Number.isFinite(Date.parse(value))?Date.parse(value):null;
  function renderProgress(){
    if(!ui.progress)return;
    const active=state.sending||state.running||state.agentRunning>0||state.stopping;
    ui.progress.hidden=!active;if(ui.compactProgress)ui.compactProgress.hidden=!active;if(!active)return;
    const now=Date.now(),p=state.progress,approval=state.approvals.size>0;
    const phase=state.stopping||state.running&&p?.phase==='stopping'?'stopping':approval?'approval':!state.running&&!state.sending&&state.agentRunning>0?'agents':state.sending&&!state.turnId?'preparing':p?.phase||'waiting';
    const labels={preparing:'작업 준비 중',waiting:'응답 대기 중',thinking:'생각 중',responding:'답변 작성 중',tool:'도구 실행 중',approval:'승인·입력 대기',stopping:'중단 요청 중',agents:'에이전트 작업 중'};
    ui.progress.dataset.phase=phase;ui.progressPhase.textContent=labels[phase]||'응답 대기 중';
    const started=dateValue(p?.startedAt)??state.workStartedAt??now,seconds=Math.max(0,Math.floor((now-started)/1000));
    ui.progressTime.textContent=seconds<60?`${seconds}초`:`${Math.floor(seconds/60)}분 ${String(seconds%60).padStart(2,'0')}초`;
    const last=dateValue(p?.lastActivityAt)??state.lastLocalActivity??started,quiet=Math.max(0,Math.floor((now-last)/1000));
    const details={preparing:'로컬 작업을 시작하고 있습니다.',waiting:'로컬 모델·서버의 첫 응답을 기다리고 있습니다.',thinking:'로컬 모델의 생각 신호를 받고 있습니다.',responding:'로컬 모델이 답변을 작성하고 있습니다.',tool:'도구 작업과 후속 응답을 기다리고 있습니다.',approval:'요청을 확인하거나 중단할 수 있습니다.',stopping:'실제 작업 종료를 확인하고 있습니다.',agents:`자식 에이전트 ${state.agentRunning}개가 작업 중입니다.`};
    ui.progressDetail.textContent=p?.checkError?'서버 상태를 확인하지 못했습니다. 중단하거나 다시 확인할 수 있습니다.':quiet>=15&&!['preparing','approval','stopping'].includes(phase)?`마지막 활동 ${quiet}초 전 · 상태를 확인하거나 중단할 수 있습니다.`:details[phase]||details.waiting;
    ui.progressRefresh.disabled=state.progressChecking||!state.threadId||!(state.turnId||state.agentRunning>0);
    ui.progressRefresh.textContent=state.progressChecking?'확인 중…':'상태 확인';
    if(ui.compactProgress){
      ui.compactProgress.dataset.phase=phase;
      ui.compactPhase.textContent=phase==='responding'?'생성 중':ui.progressPhase.textContent;
      ui.compactTime.textContent=ui.progressTime.textContent;
      ui.compactProgress.title=ui.progressDetail.textContent;
      ui.compactStop.disabled=ui.stop.disabled;ui.compactStop.title=ui.stop.title;ui.compactStop.ariaLabel=ui.stop.ariaLabel;
    }
    scrollToLatest();
  }
  function scheduleProgressTick(){
    if(state.destroyed)return;
    const active=state.sending||state.running||state.agentRunning>0||state.stopping;
    if(!active){if(state.progressTimer)clearTimeout(state.progressTimer);state.progressTimer=null;return;}
    if(state.progressTimer)return;
    state.progressTimer=setTimeout(()=>{state.progressTimer=null;if(state.destroyed)return;renderProgress();if(Date.now()-state.lastStatusCheckAt>=10000&&state.threadId&&(state.turnId||state.agentRunning>0))refreshTurnStatus();scheduleProgressTick();},1000);
    state.progressTimer?.unref?.();
  }
  function localProgress(phase){
    if(!state.running&&!state.sending)return;
    state.lastLocalActivity=Date.now();
    if(!state.progress)state.progress={phase};else state.progress.phase=phase;
    renderWorkBadge();renderProgress();
  }
  function applyProgress(value){
    if(!value||value.threadId!==state.threadId||!progressPhases.has(value.phase)||!progressStatuses.has(value.status)||typeof value.active!=='boolean'||!Number.isSafeInteger(value.activeChildren)||value.activeChildren<0||value.activeChildren>64||!Number.isSafeInteger(value.generation)||value.generation<0||!Number.isSafeInteger(value.revision)||value.revision<0)return false;
    if(value.active!==(value.status==='running')||value.active&&['completed','failed','interrupted','idle'].includes(value.phase))return false;
    if(value.generation<state.progressGeneration||value.generation===state.progressGeneration&&value.revision<state.progressRevision)return false;
    if(value.turnId!=null&&(typeof value.turnId!=='string'||!value.turnId||value.turnId.length>200))return false;
    if(state.turnId&&value.turnId&&state.turnId!==value.turnId)return false;
    if(value.active&&value.turnId&&state.completedTurns.has(value.turnId))return false;
    if(!state.turnId&&(state.running||state.sending)&&value.turnId&&state.completedTurns.has(value.turnId))return false;
    if(state.connectionLost)return false;
    if(state.sending&&!state.turnId&&value.source==='snapshot'&&!value.active)return false;
    state.progressGeneration=value.generation;state.progressRevision=value.revision;
    state.progress={phase:value.phase,status:value.status,turnId:value.turnId??null,startedAt:value.startedAt,lastActivityAt:value.lastActivityAt,checkError:typeof value.checkError==='string'?value.checkError.slice(0,200):null};
    state.agentRunning=value.activeChildren;
    if(value.active){state.running=true;state.connectionLost=false;if(value.turnId)state.turnId=value.turnId;}
    const terminal=['completed','failed','interrupted'].includes(value.phase);
    if(terminal&&(state.running||state.sending||value.turnId&&!state.completedTurns.has(value.turnId)))finishTurn({threadId:value.threadId,turn:{id:value.turnId,status:value.phase==='completed'?'completed':value.phase}});
    else syncControls();
    return true;
  }
  async function refreshTurnStatus(){
    if(state.destroyed||state.progressChecking||!state.threadId||!(state.turnId||state.agentRunning>0))return;
    const threadId=state.threadId,turnId=state.turnId,epoch=state.sendEpoch,request=++state.progressCheck;
    state.progressChecking=true;state.lastStatusCheckAt=Date.now();renderProgress();
    try{const result=await invoke('chat:status',{threadId,...(turnId?{turnId}:{})});if(request!==state.progressCheck||epoch!==state.sendEpoch||threadId!==state.threadId||turnId!==state.turnId)return;applyProgress(result);}
    catch(error){if(request===state.progressCheck&&epoch===state.sendEpoch&&threadId===state.threadId&&turnId===state.turnId){state.progress={...(state.progress||{phase:'waiting'}),checkError:'unavailable'};renderProgress();}}
    finally{if(request===state.progressCheck){state.progressChecking=false;renderProgress();}}
  }
  function policyContextKey(){return JSON.stringify([state.projectId,state.historyOnly?null:state.threadId,state.historyOnly?null:state.saved?.workspace||'']);}
  function policyStatus(element,message,tone='neutral'){if(element){element.textContent=message;element.dataset.tone=tone;}}
  function updatePolicyControls(){
    if(!ui.policyDefault)return;
    ui.policyDefault.disabled=!policy.loaded||policy.savingDefault;
    ui.policyDefaultSave.disabled=!policy.loaded||policy.savingDefault||!policy.defaultDirty;
    const current=policy.contextReady&&policy.chat?.threadId===state.threadId&&!!state.threadId;
    ui.policyChat.disabled=!policy.loaded||!current||policy.savingChat;
    ui.policyChatSave.disabled=!policy.loaded||!current||policy.savingChat||!policy.chatDirty;
    ui.policyRefresh.disabled=policy.savingDefault||policy.savingChat;
  }
  function setPolicyContext(){
    const key=policyContextKey();if(key===policy.key)return false;
    policy.key=key;policy.read++;policy.contextReady=false;policy.chat=null;policy.chatDirty=false;policy.chatSave++;policy.savingChat=false;
    ui.policyChat.value='inherit';
    const activeThread=state.historyOnly?null:state.threadId;
    ui.policyChatName.textContent=activeThread?(state.chats.find(chat=>chat.id===activeThread)?.title||'현재 채팅'):'대화를 시작하면 채팅별로 설정할 수 있습니다.';
    policyStatus(ui.policyChatStatus,activeThread?'현재 채팅의 정책을 확인하는 중입니다.':'현재 활성 채팅이 없습니다. 기본 정책은 설정할 수 있습니다.');
    updatePolicyControls();return true;
  }
  function permissionsContextChanged(){if(ui.policyDefault&&setPolicyContext())refreshPermissions();}
  function validatePolicy(value,threadId){
    if(!value||!['ask','allow'].includes(value.defaultMode))throw Error('승인 정책 응답을 확인할 수 없습니다.');
    const chat=value.chat;
    if(threadId){
      if(!chat||chat.threadId!==threadId||!['inherit','ask','allow'].includes(chat.mode)||!['ask','allow'].includes(chat.effectiveMode)||typeof chat.projectId!=='string'||typeof chat.workspace!=='string'||state.projectId&&chat.projectId!==state.projectId)throw Error('현재 채팅의 승인 정책을 확인할 수 없습니다.');
    }else if(chat!==null)throw Error('다른 채팅의 승인 정책이 반환되었습니다.');
    return {defaultMode:value.defaultMode,chat};
  }
  async function refreshPermissions({discard=false}={}){
    if(!ui.policyDefault||!state.saved)return;
    setPolicyContext();
    if(discard){policy.defaultDirty=false;policy.chatDirty=false;}
    const key=policy.key,threadId=state.historyOnly?null:state.threadId,request=++policy.read;
    try{
      const result=await invoke('permissions:get',threadId?{threadId}:{});
      if(request!==policy.read||key!==policyContextKey())return;
      const current=validatePolicy(result,threadId);policy.defaultMode=current.defaultMode;policy.chat=current.chat;policy.loaded=true;policy.contextReady=true;
      if(!policy.defaultDirty)ui.policyDefault.value=current.defaultMode;
      if(!policy.chatDirty)ui.policyChat.value=current.chat?.mode||'inherit';
      policyStatus(ui.policyDefaultStatus,policy.defaultDirty?'저장하지 않은 기본 정책 변경이 있습니다.':`저장된 기본 정책: ${current.defaultMode==='allow'?'지원 도구 자동 허용':'매번 확인'}`);
      const chat=current.chat;
      policyStatus(ui.policyChatStatus,chat?`현재 적용: ${chat.effectiveMode==='allow'?'지원 도구 자동 허용':'매번 확인'} · ${chat.mode==='inherit'?'기본 설정을 따릅니다.':'이 채팅의 별도 설정입니다.'}${policy.chatDirty?' 변경한 값은 아직 적용되지 않았습니다.':''}`:'현재 채팅이 없습니다. 기본 정책은 설정할 수 있습니다.');
    }catch(error){
      if(request!==policy.read||key!==policyContextKey())return;
      policy.contextReady=false;
      policyStatus(ui.policyDefaultStatus,messageOf(error)+' 저장값을 다시 불러오세요.','error');
      policyStatus(ui.policyChatStatus,'현재 적용 정책을 확인하지 못했습니다.','error');
    }finally{if(request===policy.read&&key===policyContextKey())updatePolicyControls();}
  }
  async function saveDefaultPolicy(){
    if(ui.policyDefaultSave.disabled)return;
    const defaultMode=ui.policyDefault.value;if(!['ask','allow'].includes(defaultMode))return;
    policy.savingDefault=true;updatePolicyControls();policyStatus(ui.policyDefaultStatus,'기본 정책을 저장하는 중입니다.');
    try{await invoke('permissions:set',{defaultMode});policy.defaultDirty=false;await refreshPermissions();if(policy.contextReady)policyStatus(ui.policyDefaultStatus,'기본 정책을 저장했습니다.','success');}
    catch(error){policyStatus(ui.policyDefaultStatus,messageOf(error)+' 변경한 값은 저장되지 않았습니다.','error');}
    finally{policy.savingDefault=false;updatePolicyControls();}
  }
  async function saveChatPolicy(){
    if(ui.policyChatSave.disabled)return;
    const threadId=state.threadId,chatMode=ui.policyChat.value,key=policy.key,save=++policy.chatSave;if(!threadId||!['inherit','ask','allow'].includes(chatMode))return;
    policy.savingChat=true;updatePolicyControls();policyStatus(ui.policyChatStatus,'현재 채팅의 정책을 적용하는 중입니다.');
    try{await invoke('permissions:set',{threadId,chatMode});if(save!==policy.chatSave||key!==policyContextKey())return;policy.chatDirty=false;await refreshPermissions();}
    catch(error){if(save===policy.chatSave&&key===policyContextKey())policyStatus(ui.policyChatStatus,messageOf(error)+' 변경한 값은 적용되지 않았습니다.','error');}
    finally{if(save===policy.chatSave){policy.savingChat=false;updatePolicyControls();}}
  }
  function validateSettings(settings) {
    if (!settings.baseUrl) throw new Error('API 주소를 입력하세요.');
    let endpoint;
    try { endpoint = new URL(settings.baseUrl); } catch { throw new Error('API 주소가 올바른 URL인지 확인하세요.'); }
    if (!['http:', 'https:'].includes(endpoint.protocol)) throw new Error('API 주소는 http 또는 https여야 합니다.');
    if (endpoint.username || endpoint.password || endpoint.search || endpoint.hash) throw new Error('API 주소에는 계정 정보, 쿼리, fragment를 넣을 수 없습니다.');
    if (!Number.isInteger(settings.timeoutMs) || settings.timeoutMs < 1000 || settings.timeoutMs > 300000) throw new Error('응답 제한 시간은 1,000~300,000ms로 입력하세요.');
    if (!Number.isInteger(settings.contextWindow) || settings.contextWindow < 1024 || settings.contextWindow > 262144) throw new Error('로컬 서버 문맥 크기는 1,024~262,144 토큰의 정수로 입력하세요.');
    if(!['unverified','strata'].includes(settings.reasoningSupport)||!['default','none','low','medium','high'].includes(settings.reasoningEffort))throw Error('추론 API 방식과 수준을 확인하세요.');
    if(settings.reasoningSupport!=='strata'&&settings.reasoningEffort!=='default')throw Error('추론 수준을 변경하려면 지원하는 Strata Responses 방식을 선택하세요.');
    if (settings.apiKeyEnv && !/^[A-Za-z_][A-Za-z0-9_]*$/.test(settings.apiKeyEnv)) throw new Error('API 키 대신 올바른 환경변수 이름을 입력하세요.');
    return settings;
  }
  async function invoke(method, params = {}) {
    if (!bridge?.invoke) throw new Error('앱 연결을 사용할 수 없습니다. Mydex 실행 프로그램으로 열어 주세요.');
    return bridge.invoke(method, params);
  }
  function scrollToLatest(force=false) {
    if(force)state.followLatest=true;
    if(state.followLatest)ui.messages.scrollTop=ui.messages.scrollHeight;
    if(ui.latest)ui.latest.hidden=state.followLatest;
  }
  function syncDeleteControls(){
    if(ui.deleteChat)ui.deleteChat.disabled=!state.threadId||deleteLocked();
    for(const button of state.deleteButtons)button.disabled=deleteLocked();
    for(const button of state.cleanupButtons)button.disabled=deleteLocked();
    for(const button of state.projectDeleteButtons)button.disabled=deleteLocked();
    if(ui.deleteConfirm)ui.deleteConfirm.disabled=deleteLocked();
    if(ui.projectDeleteConfirm)ui.projectDeleteConfirm.disabled=deleteLocked();
  }
  function deleteLocked(){return !state.loaded||state.running||state.sending||state.sendPending||state.stopping||state.agentRunning>0||state.terminalRunning||state.operation||state.imageBusy||policy.savingDefault||policy.savingChat||!!window.MydexWorkbench?.mutationBusy?.();}
  function closeDeleteDialog(){
    if(state.operation)return;
    const target=state.deleteTarget;state.deleteTarget=null;
    if(typeof ui.deleteDialog?.close==='function')ui.deleteDialog.close();else if(ui.deleteDialog)ui.deleteDialog.open=false;
    if(target?.trigger===ui.deleteChat&&window.MydexWorkbench?.focusChatActions)window.MydexWorkbench.focusChatActions();
    else if(target?.trigger?.isConnected)target.trigger.focus();else ui.prompt.focus();
    window.MydexWorkbench?.contextChanged();
  }
  function requestDeleteConversation(threadId=state.threadId,trigger=ui.deleteChat){
    if(deleteLocked()||ui.projectDeleteDialog?.open||!threadId)return;
    const chat=[...state.projectChats.values()].flat().find(chat=>chat.id===threadId)||state.chats.find(chat=>chat.id===threadId)||state.recentChats.find(chat=>chat.id===threadId)||state.searchResults?.find(chat=>chat.id===threadId);
    if(!chat)return;
    state.deleteTarget={threadId,projectId:chat.projectId||state.projectId,title:chat.title||'새 대화',trigger};
    ui.deleteHeading.textContent='대화를 삭제할까요?';ui.deleteConfirm.textContent='대화 삭제';
    ui.deleteDescription.textContent='앱의 대화 본문과 확인 가능한 대화 파일·미사용 첨부를 삭제합니다. 프로젝트 파일·내보낸 파일·백업·네이티브 SQLite 색인은 유지됩니다. 보관과 달리 되돌릴 수 없습니다.';
    ui.deleteTitle.textContent=state.deleteTarget.title;ui.deleteStatus.textContent='';
    if(!ui.deleteDialog.open){if(typeof ui.deleteDialog.showModal==='function')ui.deleteDialog.showModal();else ui.deleteDialog.open=true;}
    syncDeleteControls();ui.deleteCancel.focus();window.MydexWorkbench?.contextChanged();
  }
  function renderDeletionCleanup(){
    if(!ui.deletionPanel)return;
    state.cleanupButtons=[];ui.deletionList.replaceChildren();
    const entries=new Map(state.pendingDeletions);
    for(const [id,details]of state.deletionDetails)if(details.warnings.length&&!entries.has(id))entries.set(id,{threadId:id,projectId:details.projectId});
    const projectEntries=new Map(state.pendingProjectDeletions);
    for(const [id,details]of state.projectDeletionDetails)if(details.warnings.length&&!projectEntries.has(id))projectEntries.set(id,{projectId:id});
    ui.deletionPanel.hidden=!entries.size&&!projectEntries.size;
    for(const [threadId,entry]of entries){
      const details=state.deletionDetails.get(threadId),project=state.projects.find(project=>project.id===entry.projectId),retryable=state.pendingDeletions.has(threadId)||details?.retryable===true;
      const card=document.createElement('div');card.className='deletion-cleanup-card';
      const name=document.createElement('p');name.className='deletion-cleanup-name';name.textContent=details?.title||`${project?.name||'프로젝트'} · ${threadId}`;
      const status=document.createElement('p');status.className='field-help';status.textContent='대화 본문 삭제 완료 · '+(retryable?'부속 정리 재시도 가능':'부속 정리 재시도 대상 아님');
      const warnings=document.createElement('p');warnings.className='deletion-cleanup-warning';warnings.textContent=details?.warnings.length?details.warnings.join('\n'):'이전에 끝내지 못한 대화 파일·첨부·정책 정리를 다시 확인할 수 있습니다.';
      card.append(name,status,warnings);
      if(details?.limitations.length){const limits=document.createElement('p');limits.className='field-help';limits.textContent=details.limitations.join('\n');card.append(limits);}
      if(retryable){const retry=document.createElement('button');retry.type='button';retry.className='text-button';retry.textContent='정리 다시 시도';retry.ariaLabel=name.textContent+' 정리 다시 시도';retry.addEventListener('click',()=>requestCleanupRetry(threadId,retry));card.append(retry);state.cleanupButtons.push(retry);}
      ui.deletionList.append(card);
    }
    for(const [projectId]of projectEntries){
      const details=state.projectDeletionDetails.get(projectId),retryable=state.pendingProjectDeletions.has(projectId)||details?.retryable===true;
      const card=document.createElement('div');card.className='deletion-cleanup-card';card.dataset.projectId=projectId;
      const name=document.createElement('p');name.className='deletion-cleanup-name';name.textContent='프로젝트 · '+(details?.name||projectId);
      const status=document.createElement('p');status.className='field-help';status.textContent='프로젝트 등록·대화 본문 삭제 완료 · '+(retryable?'부속 정리 재시도 가능':'부속 정리 재시도 대상 아님');
      const warnings=document.createElement('p');warnings.className='deletion-cleanup-warning';warnings.textContent=details?.warnings.length?details.warnings.join('\n'):'이전에 끝내지 못한 프로젝트의 대화 파일·첨부·작업 설정 정리를 다시 확인할 수 있습니다.';
      card.append(name,status,warnings);
      if(details?.limitations.length){const limits=document.createElement('p');limits.className='field-help';limits.textContent=details.limitations.join('\n');card.append(limits);}
      if(retryable){const retry=document.createElement('button');retry.type='button';retry.className='text-button';retry.textContent='프로젝트 정리 다시 시도';retry.ariaLabel=name.textContent+' 정리 다시 시도';retry.addEventListener('click',()=>requestProjectCleanupRetry(projectId,retry));card.append(retry);state.cleanupButtons.push(retry);}
      ui.deletionList.append(card);
    }
    syncDeleteControls();
  }
  function requestCleanupRetry(threadId,trigger){
    if(deleteLocked()||ui.projectDeleteDialog?.open||!state.pendingDeletions.has(threadId)&&state.deletionDetails.get(threadId)?.retryable!==true)return;
    const details=state.deletionDetails.get(threadId),entry=state.pendingDeletions.get(threadId);
    state.deleteTarget={threadId,projectId:entry?.projectId||details?.projectId,title:details?.title||threadId,trigger,retry:true};
    ui.deleteHeading.textContent='남은 정리를 다시 시도할까요?';ui.deleteTitle.textContent=state.deleteTarget.title;ui.deleteConfirm.textContent='정리 다시 시도';
    ui.deleteDescription.textContent='대화 본문은 이미 삭제되었습니다. 같은 대화 ID의 확인 가능한 대화 파일·미사용 첨부·승인 정책 정리만 다시 시도합니다. 프로젝트 파일·내보낸 파일·백업·네이티브 SQLite 색인은 유지됩니다.';
    ui.deleteStatus.textContent=details?.warnings.join('\n')||'이전 실행에서 끝내지 못한 부속 정리가 있습니다.';
    if(!ui.deleteDialog.open){if(typeof ui.deleteDialog.showModal==='function')ui.deleteDialog.showModal();else ui.deleteDialog.open=true;}
    syncDeleteControls();ui.deleteCancel.focus();window.MydexWorkbench?.contextChanged();
  }
  async function confirmDeleteConversation(){
    const target=state.deleteTarget;if(!target||deleteLocked())return;
    const current=!target.retry&&state.threadId===target.threadId;
    state.operation=true;ui.deleteStatus.textContent=target.retry?'남은 정리를 다시 시도하는 중입니다…':'대화를 삭제하는 중입니다…';syncControls();
    try{
      const result=await invoke('chats:delete',{threadId:target.threadId,confirmed:true});
      if(result?.deleted!==true||result.threadId!==target.threadId)throw Error('대화 삭제 결과를 확인하지 못했습니다. 목록을 다시 확인해 주세요.');
      if(current){clearConversation();ui.prompt.value='';state.historyOnly=false;state.historyRecord=null;}
      const strings=value=>Array.isArray(value)?value.filter(value=>typeof value==='string'&&value.trim()).map(value=>value.slice(0,2000)):[];
      const warnings=strings(result.warnings),limitations=strings(result.cleanup?.limitations),retryable=result.cleanup?.retryable===true;
      if(warnings.length||retryable)state.deletionDetails.set(target.threadId,{title:target.title,projectId:result.projectId||target.projectId,warnings,limitations,retryable});else state.deletionDetails.delete(target.threadId);
      if(retryable)state.pendingDeletions.set(target.threadId,{threadId:target.threadId,projectId:result.projectId||target.projectId});else state.pendingDeletions.delete(target.threadId);
      renderDeletionCleanup();
      state.deleteTarget=null;
      if(typeof ui.deleteDialog.close==='function')ui.deleteDialog.close();else ui.deleteDialog.open=false;
      await refreshHistory();
      conversationStatus(warnings.length||retryable?'대화 본문은 삭제되었습니다. 부속 정리 경고를 ‘삭제 후 정리’에서 확인하세요.':target.retry?'남은 대화 정리를 완료했습니다.':'대화를 삭제했습니다.',warnings.length||retryable?'warning':'success');
      ui.prompt.focus();
    }catch(error){ui.deleteStatus.textContent=messageOf(error);conversationStatus(messageOf(error),'error');}
    finally{state.operation=false;syncControls();}
  }
  function closeProjectDeleteDialog(){
    if(state.operation)return;
    const target=state.projectDeleteTarget;state.projectDeleteTarget=null;
    if(typeof ui.projectDeleteDialog?.close==='function')ui.projectDeleteDialog.close();else if(ui.projectDeleteDialog)ui.projectDeleteDialog.open=false;
    if(target?.trigger?.isConnected)target.trigger.focus();else (state.projectId?ui.prompt:ui.addProject).focus();
    window.MydexWorkbench?.contextChanged();
  }
  function showProjectDeleteDialog(target){
    state.projectDeleteTarget=target;
    ui.projectDeleteHeading.textContent=target.retry?'프로젝트의 남은 정리를 다시 시도할까요?':'프로젝트를 삭제할까요?';
    ui.projectDeleteName.textContent=target.name;
    ui.projectDeleteCount.textContent=target.retry?'프로젝트 등록 정보와 대화 본문은 이미 삭제되었습니다.':Number.isSafeInteger(target.chatCount)?`저장된 대화 ${target.chatCount}개를 함께 삭제합니다. 보관된 대화도 포함됩니다.`:'이 프로젝트의 저장된 대화를 모두 함께 삭제합니다. 보관된 대화도 포함됩니다.';
    ui.projectDeleteDescription.textContent=target.retry?'같은 프로젝트 ID의 남은 대화 파일·미사용 첨부·작업 설정 정리만 다시 시도합니다. 실제 프로젝트 폴더와 소스 파일, 내보낸 파일·백업·네이티브 SQLite 색인은 유지됩니다.':'Mydex의 프로젝트 등록 정보와 저장된 대화를 삭제합니다. 실제 프로젝트 폴더와 소스 파일은 삭제하지 않습니다. 확인 가능한 대화 파일·미사용 첨부와 프로젝트 작업 설정을 정리하며, 내보낸 파일·백업·네이티브 SQLite 색인은 유지됩니다. 앱의 삭제된 대화는 되돌릴 수 없습니다.';
    ui.projectDeleteStatus.textContent=target.retry?(state.projectDeletionDetails.get(target.projectId)?.warnings.join('\n')||'이전 실행에서 끝내지 못한 부속 정리가 있습니다.') : '';
    ui.projectDeleteConfirm.textContent=target.retry?'프로젝트 정리 다시 시도':'프로젝트 삭제';
    if(!ui.projectDeleteDialog.open){if(typeof ui.projectDeleteDialog.showModal==='function')ui.projectDeleteDialog.showModal();else ui.projectDeleteDialog.open=true;}
    syncDeleteControls();ui.projectDeleteCancel.focus();window.MydexWorkbench?.contextChanged();
  }
  function requestDeleteProject(projectId,trigger){
    if(deleteLocked()||ui.deleteDialog?.open||ui.projectDeleteDialog?.open)return;
    const project=state.projects.find(project=>project.id===projectId);if(!project)return;
    if(projectId===state.projectId&&window.MydexWorkbench?.canSwitchContext&&!window.MydexWorkbench.canSwitchContext())return;
    showProjectDeleteDialog({projectId,name:project.name||'프로젝트',chatCount:project.chatCount,trigger});
  }
  function requestProjectCleanupRetry(projectId,trigger){
    if(deleteLocked()||ui.deleteDialog?.open||ui.projectDeleteDialog?.open||!state.pendingProjectDeletions.has(projectId)&&state.projectDeletionDetails.get(projectId)?.retryable!==true)return;
    showProjectDeleteDialog({projectId,name:state.projectDeletionDetails.get(projectId)?.name||projectId,trigger,retry:true});
  }
  async function confirmDeleteProject(){
    const target=state.projectDeleteTarget;if(!target||deleteLocked())return;
    const current=!target.retry&&(state.projectId===target.projectId||state.historyOnly&&state.historyRecord?.project?.id===target.projectId);
    state.operation=true;ui.projectDeleteStatus.textContent=target.retry?'프로젝트의 남은 정리를 확인하고 있습니다…':'프로젝트와 저장된 대화를 삭제하고 있습니다…';syncControls();
    try{
      const result=await invoke('projects:delete',{projectId:target.projectId,confirmed:true});
      if(result?.deleted!==true||result.projectId!==target.projectId)throw Error('프로젝트 삭제 결과를 확인하지 못했습니다. 목록을 다시 확인해 주세요.');
      if(current){clearConversation();ui.prompt.value='';state.projectId=null;state.historyOnly=false;state.historyRecord=null;state.saved=normalizeSettings(await invoke('settings:get'));fillForm(state.saved);}
      const strings=value=>Array.isArray(value)?value.filter(value=>typeof value==='string'&&value.trim()).map(value=>value.slice(0,2000)):[];
      const warnings=strings(result.warnings),limitations=strings(result.cleanup?.limitations),retryable=result.cleanup?.retryable===true;
      if(warnings.length||retryable)state.projectDeletionDetails.set(target.projectId,{name:target.name,warnings,limitations,retryable});else state.projectDeletionDetails.delete(target.projectId);
      if(retryable)state.pendingProjectDeletions.set(target.projectId,{projectId:target.projectId});else state.pendingProjectDeletions.delete(target.projectId);
      renderDeletionCleanup();state.projectDeleteTarget=null;
      if(typeof ui.projectDeleteDialog.close==='function')ui.projectDeleteDialog.close();else ui.projectDeleteDialog.open=false;
      await refreshHistory();
      conversationStatus(warnings.length||retryable?'프로젝트 등록 정보와 대화 본문은 삭제되었습니다. 부속 정리 경고를 ‘삭제 후 정리’에서 확인하세요.':target.retry?'프로젝트의 남은 정리를 완료했습니다.':'프로젝트 등록 정보와 저장된 대화를 삭제했습니다. 실제 폴더와 소스 파일은 유지됩니다.',warnings.length||retryable?'warning':'success');
      (state.projectId?ui.prompt:ui.addProject).focus();
    }catch(error){ui.projectDeleteStatus.textContent=messageOf(error);conversationStatus(messageOf(error),'error');}
    finally{state.operation=false;syncControls();}
  }
  function removeEmptyState() { ui.empty.hidden = true; }
  function addMessage(role, label, initial = '', key = null) {
    removeEmptyState();
    const article = document.createElement('article');
    article.className = `message message--${role}`;
    const heading = document.createElement('div'); heading.className = 'message-heading';
    const avatar = document.createElement('span'); avatar.className = 'avatar'; avatar.textContent = role === 'user' ? '나' : role === 'assistant' ? 'M' : '›';
    const title = document.createElement('span'); title.textContent = label;
    heading.append(avatar, title);
    const body = document.createElement('div'); body.className = 'message-body'; body.textContent = initial;
    article.append(heading, body); ui.messages.append(article);
    const item = { article, body, title, text: initial, streamed: false, role };
    if (role === 'assistant' && initial && window.MydexMarkdown) window.MydexMarkdown.render(body, initial);
    if (key) state.items.set(key, item);
    scrollToLatest();
    return item;
  }
  function addError(message,{threadId,turnId,generic=false}={}) {
    const content=text(message),valid=value=>typeof value==='string'&&value.length>0&&value.length<=200;
    if(!valid(threadId)||threadId!==state.threadId||!valid(turnId))return addMessage('error','작업 오류',content);
    const key=JSON.stringify([threadId,turnId]);let record=state.turnErrors.get(key);
    if(!record){record={placeholder:null,details:new Map()};state.turnErrors.set(key,record);if(state.turnErrors.size>32)state.turnErrors.delete(state.turnErrors.keys().next().value);}
    if(generic){if(record.details.size)return [...record.details.values()].at(-1);if(record.placeholder)return record.placeholder;return record.placeholder=addMessage('error','작업 오류',content);}
    if(record.details.has(content))return record.details.get(content);
    let item=record.placeholder;
    if(item){record.placeholder=null;item.text=content;item.body.textContent=content;}
    else item=addMessage('error','작업 오류',content);
    record.details.set(content,item);if(record.details.size>16)record.details.delete(record.details.keys().next().value);
    return item;
  }
  function clearConversation() {
    resetImages();state.imageView++;state.followLatest=true;if(ui.latest)ui.latest.hidden=true;
    for (const element of [...ui.messages.children]) if (element !== ui.empty) element.remove();
    ui.empty.hidden = false; state.items.clear(); state.reviewResults.clear();state.lastAssistant = null;
    state.turnErrors.clear();
    state.quickReasoning.request++;state.quickReasoning.pending=null;state.quickReasoning.saving=false;state.quickReasoning.message='';
    state.threadId = null; state.turnId = null; state.completedTurns.clear();
    state.sendEpoch++;state.progressCheck++;state.progressChecking=false;state.progress=null;state.running=false;state.sending=false;state.sendPending=false;state.stopping=false;state.agentRunning=0;state.workStartedAt=null;state.lastLocalActivity=null;state.connectionLost=false;renderProgress();scheduleProgressTick();
    state.lastTokenUsage=null;renderTokenUsage();
    state.resumeFailed = false; ui.chatTitle.textContent = '새 대화'; clearApprovals();
    connectionStatus('로컬 대기');
    conversationStatus('새 대화입니다. 저장된 로컬 모델로 작업을 시작하세요.');
    window.MydexWorkbench?.contextChanged();
  }
  function openSettings() {
    refreshPermissions();
    if (ui.settingsPanel.open) return;
    if (typeof ui.settingsPanel.showModal === 'function') ui.settingsPanel.showModal();
    else ui.settingsPanel.open = true;
    window.MydexBrowserPanel?.refreshLayout();
    window.MydexWorkbench?.contextChanged();
  }
  async function saveSettings() {
    if (state.running || state.sending || state.agentRunning > 0 || state.terminalRunning || state.operation || state.imageBusy) return;
    if (state.saved?.workspace !== ui.workspace.value.trim() && window.MydexWorkbench?.canSwitchContext && !window.MydexWorkbench.canSwitchContext()) return;
    state.operation = true; syncControls();
    try {
      const next = validateSettings(readForm());
      const changed = !sameSettings(next, state.saved);
      const payload={...next,workspace:next.workspace||null};
      if(next.workspace===(state.saved?.workspace||''))delete payload.workspace;
      const result = await invoke('settings:save', payload);
      const persisted=result&&Object.prototype.hasOwnProperty.call(result,'workspace')?result:{...state.saved,...result,workspace:next.workspace===(state.saved?.workspace||'')?(state.saved?.workspace||''):next.workspace};
      state.saved = normalizeSettings(persisted); fillForm(state.saved);
      if (changed&&!state.historyOnly) clearConversation();
      await refreshHistory();
      connectionStatus('연결 확인 전');
      settingsStatus('설정을 저장했습니다. 연결 테스트로 로컬 API를 확인하세요.', 'success');
    } catch (error) { settingsStatus(messageOf(error), 'error'); }
    finally { state.operation = false; syncControls(); }
  }
  function renderHistory() {
    ui.projectList.replaceChildren(); ui.chatList.replaceChildren();
    state.historyButtons = [];state.deleteButtons=[];state.projectDeleteButtons=[];
    ui.selectedChats.hidden = false;
    for (const project of state.projects) {
      if(state.searchQuery&&!state.searchResults?.some(chat=>chat.projectId===project.id))continue;
      const group = document.createElement('div'); group.className = 'project-node'; group.dataset.projectId = project.id;
      const row = document.createElement('div'); row.className = 'project-row';
      const button = document.createElement('button'); button.type = 'button'; button.className = 'project-select sidebar-item sidebar-row-focus';
      const label = document.createElement('span'); label.className = 'project-label'; label.textContent = project.name;
      if(project.available===false){const offline=document.createElement('small');offline.className='project-offline-mark';offline.textContent='폴더 없음';label.append(offline);}
      button.append(label); button.title = project.path; button.dataset.selected = String(project.id === state.projectId);
      button.disabled=project.available===false;
      button.addEventListener('click', () => selectProject(project.path)); state.historyButtons.push(button);
      if(project.available===false){const relink=document.createElement('button');relink.type='button';relink.className='project-relink-row';relink.textContent='↗';relink.title='폴더 다시 연결';relink.ariaLabel=(project.name||'프로젝트')+' 폴더 다시 연결';relink.dataset.projectId=project.id;relink.addEventListener('click',()=>relinkProject(project.id,relink));row.append(button,relink);}
      const removeProject=document.createElement('button');removeProject.type='button';removeProject.className='project-delete-row';removeProject.textContent='×';removeProject.title='프로젝트 삭제';removeProject.ariaLabel=(project.name||'프로젝트')+' 프로젝트 삭제';removeProject.dataset.projectId=project.id;
      removeProject.addEventListener('click',()=>requestDeleteProject(project.id,removeProject));state.projectDeleteButtons.push(removeProject);
      if(project.available!==false)row.append(button,removeProject);
      else row.append(removeProject);
      group.append(row);ui.projectList.append(group);
    }
    const history=state.searchResults||state.recentChats||[];
    for(const chat of history){
      const project=state.projects.find(p=>p.id===chat.projectId),offline=project?.available===false;
      const chatButton=document.createElement('button');chatButton.type='button';chatButton.className='history-button chat-button sidebar-item sidebar-row-focus';
      chatButton.textContent=chat.title||'새 대화';chatButton.dataset.pinned=String(!!chat.pinned);chatButton.dataset.status=chat.status||'idle';chatButton.dataset.selected=String(chat.id===state.threadId);chatButton.dataset.archived=String(!!chat.archived);chatButton.dataset.offline=String(offline);chatButton.dataset.threadId=chat.id;
      chatButton.title=`${chat.title||'새 대화'} · ${chat.projectName||project?.name||'프로젝트'} · ${chat.updatedAt||''}`;
      const stamp=document.createElement('small');stamp.textContent=[chat.pinned?'고정됨':'',chat.archived?'보관됨':'',offline?'폴더 다시 연결 필요':''].filter(Boolean).join(' · ')||chat.projectName||project?.name||'대화 기록';chatButton.append(stamp);
      chatButton.addEventListener('click',()=>openHistoryChat(chat));
      const chatRow=document.createElement('div');chatRow.className='chat-history-row';const remove=document.createElement('button');remove.type='button';remove.className='chat-delete-row';remove.textContent='×';remove.title='대화 삭제';remove.ariaLabel=(chat.title||'새 대화')+' 대화 삭제';remove.dataset.threadId=chat.id;remove.addEventListener('click',()=>requestDeleteConversation(chat.id,remove));state.deleteButtons.push(remove);state.historyButtons.push(chatButton);chatRow.append(chatButton,remove);ui.chatList.append(chatRow);
    }
    if(!history.length){const hint=document.createElement('p');hint.className='field-help';hint.textContent=state.searchQuery?'대화 기록이 없습니다.':state.projects.length?'아직 대화가 없습니다.':'폴더를 선택하면 대화를 시작할 수 있습니다.';ui.chatList.append(hint);}
    const project = state.projects.find(p => p.id === state.projectId);
    ui.projectName.textContent = project?.name || '프로젝트 미선택';
    ui.chatCount.textContent = `${history.length}개`;
    ui.historyStatus.textContent = state.searchQuery ? `${state.searchResults?.length || 0}개 검색 결과` : !state.projects.length?'프로젝트 폴더를 추가해 시작하세요.':!project?'대화 기록을 선택하거나 프로젝트 폴더를 추가하세요.':state.chats.length ? '대화 기록은 폴더와 별도로 이 컴퓨터에 저장됩니다.' : '이 프로젝트의 첫 대화를 시작하세요.';
    if(ui.emptyProject)ui.emptyProject.hidden=!!project;
    if(ui.emptyTitle)ui.emptyTitle.textContent=project?'무엇을 만들어 볼까요?':state.projects.length?'대화 기록을 선택하세요':'프로젝트 폴더를 추가하세요';
    if(ui.emptyDescription)ui.emptyDescription.textContent=project?'프로젝트에서 새 대화를 시작하세요.':'저장한 대화를 열거나 폴더를 선택해 새 대화를 시작하세요.';
    if(ui.emptyExamples)ui.emptyExamples.hidden=!project;
    if(!project){ui.workspaceCaption.textContent='작업 폴더 미선택';ui.workspaceCaption.title='프로젝트 폴더를 선택하거나 추가하세요.';}
    renderHistoryActions();
    syncControls();
  }
  async function refreshHistory() {
    const epoch = ++state.historyEpoch;
    const result = await invoke('projects:list');
    const projects = result.projects || [];
    const candidateProjectId=state.explicitProjectSelection&&!state.historyOnly?result.selectedProjectId:null;
    const [lists,recent] = await Promise.all([
      candidateProjectId?invoke('chats:list',{projectId:candidateProjectId,includeArchived:ui.archived.checked}).then(value=>[[candidateProjectId,value.chats||[]]]):[],
      invoke('chats:recent',{includeArchived:ui.archived.checked}),
    ]);
    const search = state.searchQuery ? await invoke('chats:search', {query:state.searchQuery}) : null;
    if (epoch !== state.historyEpoch) return result;
    const previousProject = state.projectId;
    state.projects = projects;
    {
      state.pendingDeletions=new Map((Array.isArray(result.pendingDeletions)?result.pendingDeletions:[]).filter(entry=>entry&&typeof entry.threadId==='string'&&entry.threadId&&typeof entry.projectId==='string').map(entry=>[entry.threadId,{threadId:entry.threadId,projectId:entry.projectId}]));
      for(const [id,details]of state.deletionDetails)if(details.retryable&&!state.pendingDeletions.has(id))state.deletionDetails.delete(id);
      state.pendingProjectDeletions=new Map((Array.isArray(result.pendingProjectDeletions)?result.pendingProjectDeletions:[]).filter(entry=>entry&&typeof entry.projectId==='string'&&entry.projectId).map(entry=>[entry.projectId,{projectId:entry.projectId}]));
      for(const [id,details]of state.projectDeletionDetails)if(details.retryable&&!state.pendingProjectDeletions.has(id))state.projectDeletionDetails.delete(id);
    }
    renderDeletionCleanup();state.projectId = state.historyOnly?null:state.explicitProjectSelection?(result.selectedProjectId||null):null; state.projectChats = new Map(lists);state.recentChats=recent?.chats||[];
    if(previousProject!==state.projectId){resetImages();state.imageView++;}
    state.chats = state.projectChats.get(state.projectId) || [];
    state.searchResults = search ? (search.chats || []).filter(chat => ui.archived.checked || !chat.archived) : null;
    if(state.historyOnly&&state.historyRecord){const summary=state.searchResults?.find(chat=>chat.id===state.threadId)||state.recentChats.find(chat=>chat.id===state.threadId);if(summary)state.historyRecord={...state.historyRecord,...summary,project:state.historyRecord.project};}
    renderHistory(); return result;
  }
  function renderCatalog(catalog) {
    const tools = catalog?.tools || []; ui.toolList.replaceChildren(); ui.toolCount.textContent = tools.length ? String(tools.length) : '—';
    for (const tool of tools) { const item = document.createElement('div'); item.className = 'tool-name'; item.textContent = tool.name; ui.toolList.append(item); }
    ui.toolStatus.textContent = tools.length ? '현재 모델 요청에서 확인한 도구입니다. 코드 실행 도구의 내부 도구는 해당 도구에서 불러옵니다.' : '대화를 시작하면 현재 모델에 제공된 도구를 표시합니다.';
    const count = $('sidebar-tools-count'); if (count) count.textContent = tools.length ? String(tools.length) : '—';
  }
  async function restoreConversation(threadId, historyOnly=false) {
    const result = await invoke(historyOnly?'chats:get':'chat:resume', {threadId});
    const conversation = result.conversation;
    if (!conversation || conversation.id !== threadId) throw new Error('저장된 대화 정보를 받지 못했습니다.');
    // Do not replace the current view until the native resume succeeded.
    const summary=historyOnly?(state.recentChats.find(chat=>chat.id===threadId)||state.searchResults?.find(chat=>chat.id===threadId)||{}):null;
    clearConversation(); state.threadId = threadId;state.historyOnly=historyOnly;state.historyRecord=historyOnly?{...summary,...conversation,project:result.project}:null;if(historyOnly)state.projectId=null;
    for (const message of conversation.messages || []) {
      const role = ['user','assistant','tool','system'].includes(message.role) ? message.role : 'system';
      const label = role === 'user' ? '나' : role === 'assistant' ? 'Mydex' : role === 'tool' ? '저장된 도구 작업' : '작업 기록';
      const meta=role==='tool'?savedMcpMeta(message.toolMeta):null;
      if(meta)renderTool({...meta,turnId:message.turnId,historyText:message.text||''},true);
      else if(role==='tool'&&typeof message.text==='string'&&message.text.startsWith('mcpToolCall\n'))renderLegacyMcpHistory(message.text);
      else {const rendered=addMessage(role,message.reviewEvent?(message.reviewEvent.phase==='exited'?'코드 리뷰 결과':'코드 리뷰'):label,message.text || '',message.reviewEvent?'review:'+message.itemId:null);if(role==='user')renderMessageImages(rendered,message.attachments,true);if(message.reviewEvent?.phase==='exited'&&window.MydexMarkdown)window.MydexMarkdown.render(rendered.body,message.text||'');if(message.reviewEvent?.phase==='exited'&&message.turnId)state.reviewResults.set(threadId+':'+message.turnId,message.text||'');}
    }
    ui.chatTitle.textContent = conversation.title || '저장된 대화';
    if(!historyOnly){state.saved = normalizeSettings(await invoke('settings:get')); fillForm(state.saved);}
    connectionStatus(conversation.status==='interrupted'?'이전 작업 중단':['error','failed'].includes(conversation.status)?'이전 작업 오류':'로컬 대기', ['error','failed'].includes(conversation.status)?'error':'idle',conversation.status==='interrupted'?'interrupted':['error','failed'].includes(conversation.status)?'failed':'idle');
    conversationStatus(historyOnly?'저장된 대화를 읽고 있습니다. 프로젝트 폴더를 연결하면 이어서 작업할 수 있습니다.':conversation.status === 'interrupted' ? '이전 작업이 중단되었습니다. 자동 재실행하지 않습니다. 이어서 요청할 수 있습니다.' : '저장된 대화를 복원했습니다. 이어서 질문할 수 있습니다.');
    if(!historyOnly&&result.progress?.active){state.progressGeneration=result.progress.generation;state.progressRevision=-1;state.running=true;state.turnId=result.progress.turnId;state.progress=result.progress;state.workStartedAt=Date.parse(result.progress.startedAt)||Date.now();connectionStatus('로컬 작업 중','running','running');}
    if(!historyOnly)for(const card of result.pendingCards??[])onEvent(card);
    await refreshHistory(); ui.prompt.focus();
  }
  function renderHistoryActions(){
    if(!ui.historyActions)return;const record=state.historyRecord,project=record?.project;
    ui.historyActions.hidden=!state.historyOnly||!record;
    if(!record)return;
    const offline=project?.available===false;ui.historyNote.textContent=offline?`이 대화의 폴더를 찾을 수 없습니다 · ${project.path||''}`:`${project?.name||'프로젝트'} · 저장된 대화`;
    ui.historyRelink.hidden=!offline;ui.historyRelink.disabled=state.operation;
    ui.historyContinue.hidden=offline;ui.historyContinue.disabled=state.operation||!project?.path;
    ui.workspaceCaption.textContent=offline?'폴더 연결 필요':project?.name||'저장된 대화';ui.workspaceCaption.title=project?.path||'';
  }
  function updateHistoryMetadata(threadId,patch={}){
    if(!state.historyOnly||state.historyRecord?.id!==threadId)return false;
    state.historyRecord={...state.historyRecord,...patch};if(typeof patch.title==='string')ui.chatTitle.textContent=patch.title||'저장된 대화';
    renderHistory();return true;
  }
  async function openHistoryChat(chat){
    if(ui.projectDeleteDialog?.open||state.sending||state.terminalRunning||state.operation||state.imageBusy)return;
    state.operation=true;syncControls();try{saveDraft();await restoreConversation(chat.id,true);restoreDraft();renderHistoryActions();}
    catch(error){conversationStatus('대화 기록을 열지 못했습니다: '+messageOf(error),'error');}
    finally{state.operation=false;renderHistoryActions();syncControls();}
  }
  async function relinkProject(projectId,trigger){
    if(state.operation||state.sending||state.terminalRunning||state.imageBusy)return;
    state.operation=true;syncControls();renderHistoryActions();try{
      const result=await invoke('projects:relink',{projectId});if(result?.canceled)return;
      if(result?.projectId!==projectId||result.available!==true)throw Error('연결된 폴더 정보를 확인하지 못했습니다.');
      const project=state.projects.find(item=>item.id===projectId);if(project)Object.assign(project,result);
      if(state.historyRecord?.project?.id===projectId)state.historyRecord.project={...state.historyRecord.project,...result};
      await refreshHistory();renderHistoryActions();
    }catch(error){conversationStatus('폴더를 다시 연결하지 못했습니다: '+messageOf(error),'error');}
    finally{state.operation=false;renderHistoryActions();syncControls();if(trigger?.isConnected)trigger.focus();}
  }
  async function continueHistoryChat(){
    const record=state.historyRecord,project=record?.project;if(!state.historyOnly||!record||project?.available===false||!project?.path||state.operation)return;
    try{requireSavedSettings();}catch(error){settingsStatus(messageOf(error),'warning');openSettings();return;}
    state.operation=true;syncControls();try{saveDraft();await invoke('projects:select',{path:project.path});state.explicitProjectSelection=true;state.projectId=project.id;state.historyOnly=false;state.historyRecord=null;await restoreConversation(record.id);restoreDraft();}
    catch(error){state.historyOnly=true;state.projectId=null;state.historyRecord={...record,project};conversationStatus('대화를 이어서 열지 못했습니다: '+messageOf(error),'error');}
    finally{state.operation=false;renderHistory();syncControls();}
  }
  const promptDrafts=new Map();
  function draftKey(){return state.threadId || (state.projectId?'new:'+state.projectId:null);}
  function saveDraft(){
    const key=draftKey();
    if(key){if(ui.prompt.value)promptDrafts.set(key,ui.prompt.value);else promptDrafts.delete(key);}
  }
  function restoreDraft(){ui.prompt.value=promptDrafts.get(draftKey())||'';}
  async function openConversation(threadId) {
    if (ui.projectDeleteDialog?.open || state.sending || state.terminalRunning || state.operation || state.imageBusy) return;
    try { requireSavedSettings(); } catch(error) { settingsStatus(messageOf(error),'warning'); openSettings(); return; }
    state.operation = true; syncControls();
    try { saveDraft();await restoreConversation(threadId);restoreDraft(); }
    catch(error) { connectionStatus('대화 재개 실패','error');conversationStatus('대화를 재개하지 못했습니다: '+messageOf(error),'error'); }
    finally { state.operation = false; syncControls(); }
  }
  async function selectProject(projectPath) {
    if (ui.projectDeleteDialog?.open || state.sending || state.terminalRunning || state.operation || state.imageBusy) return;
    if (state.saved?.workspace !== projectPath && window.MydexWorkbench?.canSwitchContext && !window.MydexWorkbench.canSwitchContext()) return;
    try { requireSavedSettings(); } catch(error) { settingsStatus(messageOf(error),'warning'); openSettings(); return; }
    state.operation = true; syncControls();
    try {
      saveDraft();
      await invoke('projects:select', {path:projectPath});
      state.explicitProjectSelection=true;state.historyOnly=false;state.historyRecord=null;
      state.saved = normalizeSettings(await invoke('settings:get')); fillForm(state.saved); clearConversation();
      const selection = await refreshHistory();
      if (selection.selectedThreadId) {
        try { await restoreConversation(selection.selectedThreadId); }
        catch(error) { state.resumeFailed = true;connectionStatus('대화 재개 실패','error'); conversationStatus('선택한 프로젝트의 대화를 재개하지 못했습니다: '+messageOf(error)+' 새 대화로 시작할 수 있습니다.','error'); }
      }
      restoreDraft();
    } catch(error) { conversationStatus(messageOf(error),'error'); }
    finally { state.operation = false; syncControls(); }
  }
  async function addProject() {
    if (ui.projectDeleteDialog?.open || state.running || state.sending || state.agentRunning > 0 || state.terminalRunning || state.operation || state.imageBusy) return;
    state.operation = true; syncControls(); let chosen;
    try { chosen = await invoke('workspace:pick'); }
    catch(error) { conversationStatus(messageOf(error),'error'); }
    finally { state.operation = false; syncControls(); }
    if (chosen?.path) await selectProject(chosen.path);
  }
  async function newConversation() {
    if (!state.projectId || ui.projectDeleteDialog?.open || state.sending || state.terminalRunning || state.operation || state.imageBusy) return;
    state.operation = true; syncControls();
    try { saveDraft();await invoke('chat:deselect'); clearConversation(); await refreshHistory(); restoreDraft();ui.prompt.focus(); }
    catch(error) { conversationStatus(messageOf(error),'error'); }
    finally { state.operation = false; syncControls(); }
  }
  function requireSavedSettings() {
    if (dirty()) throw new Error('변경한 설정을 먼저 저장하세요.');
    if (!state.saved?.baseUrl) throw new Error('로컬 API 주소를 먼저 저장하세요.');
  }
  function updateModels(result) {
    const list = result?.models || result?.data || [];
    ui.modelOptions.replaceChildren();
    const ids = [...new Set(list.map((value) => typeof value === 'string' ? value : value?.id).filter((id) => typeof id === 'string' && id.length > 0))];
    for (const id of ids) { const option = document.createElement('option'); option.value = id; ui.modelOptions.append(option); }
    return ids.length;
  }
  async function checkConnection() {
    if (state.operation || state.imageBusy || state.running || state.sending || state.agentRunning > 0 || state.terminalRunning) return;
    try { requireSavedSettings(); } catch (error) { settingsStatus(messageOf(error), 'warning'); return; }
    state.operation = true; syncControls(); connectionStatus('확인 중'); settingsStatus('저장된 API에 연결하고 있습니다.');
    try {
      const result = await invoke('connection:test');
      if (result?.ok === false) throw new Error(result.message || '로컬 API 연결에 실패했습니다.');
      if (Array.isArray(result?.models)) updateModels(result);
      connectionStatus('API 연결됨', 'connected');
      settingsStatus((result?.message || '로컬 API 응답을 확인했습니다.') + '\n모델의 도구 호출 지원은 실제 작업에서 확인하세요.', 'success');
    } catch (error) { connectionStatus('연결 실패', 'error'); settingsStatus(messageOf(error), 'error'); }
    finally { state.operation = false; syncControls(); }
  }
  async function listModels() {
    if (state.operation || state.imageBusy || state.running || state.sending || state.agentRunning > 0 || state.terminalRunning) return;
    try { requireSavedSettings(); } catch (error) { settingsStatus(messageOf(error), 'warning'); return; }
    state.operation = true; syncControls(); settingsStatus('모델 목록을 불러오고 있습니다.');
    try {
      const count = updateModels(await invoke('models:list'));
      settingsStatus(count ? `${count}개 모델을 불러왔습니다. 모델 ID 입력란에서 선택하거나 직접 입력하세요.` : '모델 목록이 비어 있습니다. 서버의 모델 ID를 직접 입력할 수 있습니다.', count ? 'success' : 'warning');
      ui.model.focus();
    } catch (error) { settingsStatus(messageOf(error) + '\n모델 ID는 직접 입력할 수 있습니다.', 'error'); }
    finally { state.operation = false; syncControls(); }
  }
  async function pickWorkspace() {
    if (state.operation || state.imageBusy || state.running || state.sending || state.agentRunning > 0 || state.terminalRunning) return;
    state.operation = true; syncControls();
    try {
      const result = await invoke('workspace:pick');
      if (result?.path) { ui.workspace.value = result.path; updateWorkspaceCaption(); settingsStatus('작업 폴더를 변경했습니다. 설정을 저장하세요.', 'warning'); }
    } catch (error) { settingsStatus(messageOf(error), 'error'); }
    finally { state.operation = false; syncControls(); }
  }
  async function sendMessage() {
    if (!state.loaded || state.running || state.sending || state.sendPending || state.stopping || state.agentRunning > 0 || state.terminalRunning || state.operation || state.imageBusy || state.resumeFailed) return;
    if(ui.projectDeleteDialog?.open)return;
    if(!state.projectId){conversationStatus('먼저 프로젝트를 선택하거나 폴더를 추가하세요.','warning');ui.addProject.focus();return;}
    const draft=ui.prompt.value,prompt=draft.trim(),images=[...state.images]; if (!prompt && !images.length) return;
    try {
      requireSavedSettings();
      if (!state.saved.model) throw new Error('서버의 모델 ID를 입력하고 저장하세요.');
      if (!state.saved.workspace) throw new Error('작업 폴더를 선택하고 저장하세요.');
    } catch (error) { settingsStatus(messageOf(error), 'warning'); openSettings(); return; }
    const epoch=++state.sendEpoch;
    state.quickReasoning.message='';
    state.progressCheck++;state.progressChecking=false;state.progress=null;state.workStartedAt=Date.now();state.lastLocalActivity=Date.now();state.lastStatusCheckAt=Date.now();state.connectionLost=false;state.stopping=false;
    state.sendPending=true;state.sending = true; state.running = true; syncControls();
    connectionStatus('로컬 작업 중','running','running');
    scrollToLatest(true);const pendingUser=addMessage('user', '나', prompt);renderMessageImages(pendingUser,images,false);let accepted=false;
    conversationStatus('로컬 모델의 응답을 기다리고 있습니다. 진행 상태와 중단 버튼을 확인할 수 있습니다.');
    try {
      if (!state.threadId) {
        const created = await invoke('chat:start', {projectId:state.projectId});
        if(epoch!==state.sendEpoch)return;
        promptDrafts.delete(draftKey());
        state.threadId = created?.thread?.id || created?.threadId;
        if (!state.threadId) throw new Error('대화 ID를 받지 못했습니다.');
      }
      const selectedSkills = window.MydexWorkbench?.selectedSkillPaths() || [];
      const response = await invoke('chat:send', { threadId: state.threadId, text: prompt, ...(images.length?{imageIds:images.map(image=>image.id)}:{}), ...(selectedSkills.length ? {skillPaths:selectedSkills} : {}) });
      if(epoch!==state.sendEpoch)return;
      accepted=true;state.sendPending=false;if(ui.prompt.value===draft)ui.prompt.value='';resetImages();
      state.sending=false;
      const id = response?.turn?.id || response?.turnId;
      if(id&&!state.completedTurns.has(id))state.turnId=id;
      const replyStatus=response?.turn?.status||response?.status;
      if(['completed','failed','interrupted','cancelled','canceled'].includes(replyStatus))finishTurn({threadId:state.threadId,turn:{...(response?.turn||{}),id,status:replyStatus}});
      else syncControls();
      await refreshHistory();
      if(epoch!==state.sendEpoch)return;
      ui.chatTitle.textContent = state.chats.find(c=>c.id===state.threadId)?.title || '새 대화';
    } catch (error) {
      if(epoch!==state.sendEpoch)return;
      if(!accepted)pendingUser.article.remove();
      const failedTurn=state.turnId||state.progress?.turnId;
      state.running = false; state.turnId = null;
      const message = messageOf(error); addError(message,{threadId:state.threadId,turnId:failedTurn}); conversationStatus(message, 'error'); connectionStatus('작업 오류', 'error');
    } finally { if(epoch===state.sendEpoch){state.sendPending=false;state.sending = false;syncControls();} }
  }
  async function stopTurn() {
    if (state.stopping || (!(state.threadId && state.turnId) && !state.agentRunning)) return;
    const epoch=state.sendEpoch,threadId=state.threadId;
    state.stopping = true; syncControls(); conversationStatus('작업 중단을 요청하고 있습니다…');
    try { await invoke('chat:cancel', { threadId: state.threadId, turnId: state.turnId }); }
    catch (error) { if(epoch===state.sendEpoch&&threadId===state.threadId)conversationStatus(messageOf(error), 'error'); }
    finally { if(epoch===state.sendEpoch&&threadId===state.threadId){state.stopping = false;syncControls();} }
  }
  function assistantItem(id, completed = false) {
    const key = id ? `item:${id}` : `assistant:${state.turnId || 'pending'}`;
    let item = state.items.get(key);
    if (!item && completed && state.lastAssistant && state.lastAssistant.article.dataset.pending === 'true') {
      item = state.lastAssistant; state.items.set(key, item);
    }
    if (!item) { item = addMessage('assistant', 'Mydex', '', key); item.article.dataset.pending = 'true'; }
    state.lastAssistant = item; return item;
  }
  function getTextContent(item) {
    if (typeof item?.text === 'string') return item.text;
    if (Array.isArray(item?.content)) return item.content.map((part) => part.text || part.output_text || '').join('');
    return '';
  }
  function renderTool(item, done = false) {
    const key = item.type==='mcpToolCall'?`tool:mcp:${JSON.stringify([item.turnId||null,item.id||item.callId||item.type])}`:`tool:${item.id || item.callId || item.type}`;
    let rendered = state.items.get(key);
    const command = item.command || item.tool || item.name || '';
    const label = ({fileChange:'파일 변경',commandExecution:'명령 실행',plan:'작업 계획',imageView:'로컬 이미지 보기',collabAgentToolCall:'로컬 에이전트',subAgentActivity:'로컬 에이전트 활동',sleep:'대기',functionCallOutput:'도구 결과'})[item.type] || '도구 실행';
    if (!rendered) rendered = addMessage('tool', label, '', key);
    if(item.type==='mcpToolCall'){
      if(!done&&rendered.mcpItem&&rendered.article.dataset.pending==='false')return;
      renderMcpTool(rendered,item,done);scrollToLatest();return;
    }
    const parts = [];
    if (command) parts.push(typeof command === 'string' ? command : text(command));
    if (item.cwd) parts.push(`폴더: ${item.cwd}`);
    if (item.path) parts.push(`파일: ${item.path}`);
    if (item.type === 'plan' && item.text) parts.push(item.text);
    if (item.type === 'collabAgentToolCall') {
      if (item.prompt) parts.push(item.prompt);
      if (item.agentsStates) parts.push(text(item.agentsStates));
    }
    if (item.type === 'subAgentActivity') parts.push(`${item.agentPath || ''} ${item.kind || ''}`.trim());
    if (item.durationMs != null) parts.push(`소요: ${item.durationMs}ms`);
    if (Array.isArray(item.changes)) for (const change of item.changes) parts.push(`${text(change.kind?.type || change.kind || '')} ${change.path || ''}`.trim());
    const output = item.aggregatedOutput ?? item.output ?? item.result ?? item.contentItems;
    if (output != null) parts.push(text(output));
    else if (rendered.streamed) parts.push(rendered.output || '');
    if (done && item.exitCode != null) parts.push(`종료 코드: ${item.exitCode}`);
    if (parts.length) { rendered.text = parts.join('\n'); rendered.body.textContent = rendered.text; }
    rendered.article.dataset.pending = done ? 'false' : 'true';
    if (done && item.status) rendered.title.textContent = `${label} · ${item.status}`;
    scrollToLatest();
  }
  function savedMcpMeta(meta){
    if(!meta||typeof meta!=='object'||Array.isArray(meta)||meta.type!=='mcpToolCall'||typeof meta.id!=='string'||!meta.id||meta.id.length>256)return null;
    if(Object.keys(meta).some(key=>!['type','id','server','tool','status','durationMs','isError'].includes(key)))return null;
    if(!['inProgress','completed','failed','interrupted'].includes(meta.status))return null;
    for(const key of ['server','tool'])if(meta[key]!=null&&(typeof meta[key]!=='string'||meta[key].length>128||!/^[a-zA-Z0-9_.:-]+$/.test(meta[key])))return null;
    if(meta.durationMs!=null&&(!Number.isFinite(meta.durationMs)||meta.durationMs<0||meta.durationMs>86400000))return null;
    if(meta.isError!=null&&meta.isError!==true)return null;
    return {...meta,status:meta.status==='inProgress'?'interrupted':meta.status};
  }
  function renderLegacyMcpHistory(raw){
    const rendered=addMessage('tool','저장된 MCP 도구 작업','');
    rendered.body.className='message-body mcp-tool-body';
    const description=document.createElement('div');description.className='mcp-tool-summary';description.textContent='이전 형식의 도구 기록입니다. 실행 결과는 원문에서 확인하세요.';
    const details=document.createElement('details');details.className='mcp-tool-raw';details.open=false;
    const summary=document.createElement('summary');summary.textContent='도구 원문 보기';
    const pre=document.createElement('pre');pre.textContent=raw;
    details.append(summary,pre);rendered.body.append(description,details);
    rendered.article.dataset.pending='false';
  }
  function mcpResultData(item){
    let result=item.result;
    if(!result&&typeof item.historyText==='string'){
      const jsonLine=item.historyText.split('\n').find(line=>line.startsWith('{'));
      if(jsonLine&&jsonLine.length<=100000)try{result=JSON.parse(jsonLine);}catch{}
    }
    if(result?.structuredContent&&typeof result.structuredContent==='object')return {result,data:result.structuredContent};
    const part=Array.isArray(result?.content)?result.content.find(part=>part.type==='text'&&typeof part.text==='string'):null;
    if(part&&part.text.length<=100000)try{return {result,data:JSON.parse(part.text)};}catch{}
    return {result,data:null};
  }
  function mcpDisplayResult(value){
    try{return JSON.stringify(value,function(key,item){if((key==='data'||key==='image_url')&&(this?.type==='image'||this?.type==='input_image'||typeof this?.mimeType==='string'&&this.mimeType.startsWith('image/')))return '[화면 이미지 데이터 생략]';return item;});}catch{return '도구 결과를 표시할 수 없습니다.';}
  }
  function renderMcpTool(rendered,item,done){
    const {result,data}=mcpResultData(item);
    const server=typeof item.server==='string'?item.server:'';
    const name=typeof item.tool==='string'?item.tool:'';
    const knownWeb=server==='mydex_web'&&Object.hasOwn(webToolLabels,name);
    const failed=mcpFailed(item,result);
    const interrupted=['interrupted','cancelled','canceled','declined'].includes(item.status);
    const status=failed?'failed':interrupted?'interrupted':done?'completed':'inProgress';
    const label=knownWeb?webToolLabels[name]:name||'MCP 도구';
    const statusLabel={inProgress:'실행 중',completed:'완료',failed:'실패',interrupted:'중단 · 완료 미확인'}[status];
    rendered.title.textContent=`${label} · ${statusLabel}`;
    rendered.article.dataset.toolStatus=status;
    rendered.article.dataset.pending=status==='inProgress'?'true':'false';
    rendered.mcpItem={...item};
    const raw=typeof item.historyText==='string'?item.historyText:[server&&`서버: ${server}`,name&&`도구: ${name}`,item.status&&`상태: ${item.status}`,result!=null?mcpDisplayResult(result):'',item.error!=null?text(item.error):''].filter(Boolean).join('\n');
    const parts=[];
    if(server)parts.push(`${server}${name?' · '+name:''}`);
    if(failed){
      const error=item.error||result?.error||data?.error;
      parts.push(`오류: ${text(error?.message||error||'도구가 오류를 반환했습니다. 원문을 확인하세요.').slice(0,1000)}`);
    }else if(data&&typeof data==='object'){
      if(typeof data.title==='string')parts.push(data.title.slice(0,240));
      if(typeof data.sourceURL==='string')parts.push(data.sourceURL.slice(0,1000));
      if(typeof data.text==='string'&&data.text){const preview=data.text.replace(/\s+/g,' ').trim();if(preview)parts.push(preview.length>280?preview.slice(0,279)+'…':preview);}
      if(Array.isArray(data.results))parts.push(`검색 결과 ${data.results.length}개`);
      if(name==='browser_tabs'&&Array.isArray(data.tabs)){const selected=data.tabs.find(tab=>tab.id===data.activeTabId);parts.push(`브라우저 탭 ${data.tabs.length}개${typeof selected?.title==='string'?' · 선택: '+selected.title.replace(/\s+/g,' ').slice(0,100):''}`);}
      if(name==='browser_screenshot'&&Number.isInteger(data.screenshot?.width)&&Number.isInteger(data.screenshot?.height))parts.push(`화면 캡처 ${data.screenshot.width} × ${data.screenshot.height}`);
      if(data.observation?.coordinateSpace==='viewport-css-pixels')parts.push('현재 페이지 관찰 기준으로 조작합니다.');
      if(data.contentReady===false)parts.push('페이지 본문이 아직 준비되지 않았습니다.');
      if(data.truncated===true)parts.push('도구 결과가 길이 제한으로 일부 생략되었습니다.');
    }
    if(Number.isFinite(item.durationMs)&&item.durationMs>=0)parts.push(`소요: ${Math.round(item.durationMs)}ms`);
    if(parts.length<2)parts.push(status==='inProgress'?'도구 응답을 기다리고 있습니다.':status==='interrupted'?'도구 완료를 확인하지 못했습니다. 자동으로 다시 실행하지 않습니다.':status==='completed'?'도구 실행이 끝났습니다.':'');
    const open=rendered.rawDetails?.open===true;
    rendered.body.textContent='';rendered.body.className='message-body mcp-tool-body';
    const summary=document.createElement('div');summary.className='mcp-tool-summary';summary.textContent=parts.filter(Boolean).join('\n');
    const details=document.createElement('details');details.className='mcp-tool-raw';details.open=open;
    const toggle=document.createElement('summary');toggle.textContent='도구 원문 보기';
    const pre=document.createElement('pre');pre.textContent=raw||'아직 반환된 원문이 없습니다.';
    details.append(toggle,pre);rendered.body.append(summary,details);rendered.rawDetails=details;rendered.text=raw;
  }
  function mcpFailed(item,result){
    // Match Controller.mcpFailed exactly: explicit error:0/error:'' still mean
    // an error; only absent, null and false are non-error sentinels.
    const failed=value=>value&&typeof value==='object'&&(value.isError===true||value.error!==undefined&&value.error!==null&&value.error!==false);
    if(['failed','error'].includes(item.status)||failed(item)||failed(result)||failed(result?.structuredContent))return true;
    for(const part of [...(Array.isArray(result?.content)?result.content.slice(0,64):[]),...(Array.isArray(item.contentItems)?item.contentItems.slice(0,64):[])]){
      if(!['text','inputText'].includes(part?.type)||typeof part.text!=='string'||part.text.length>65536)continue;
      try{if(failed(JSON.parse(part.text)))return true;}catch{}
    }
    return false;
  }
  function clearApprovals(threadId = null) {
    for (const [id,card] of state.approvals) if (!threadId || card.threadId === threadId) { card.remove(); state.approvals.delete(id); }
    ui.approvals.hidden = state.approvals.size === 0;
    renderWorkBadge();
  }
  function finishTurn(params) {
    const turn = params.turn || {}; const id = turn.id || params.turnId;
    if(params.threadId&&state.threadId&&params.threadId!==state.threadId)return false;
    if(id&&state.completedTurns.has(id)){
      const detail=turn.error?.message||params.error?.message;
      if((turn.status||params.status)==='failed'&&detail){const shown=addError(detail,{threadId:params.threadId||state.threadId,turnId:id});if(!state.running&&!state.sending&&state.badgeStatus.phase==='failed')conversationStatus(shown.text,'error');}
      return false;
    }
    if(id&&state.turnId&&id!==state.turnId){state.completedTurns.add(id);return false;}
    if (id) state.completedTurns.add(id);
    state.running = false;state.sending=state.sendPending;state.turnId = null; state.stopping = false;
    for (const item of new Set(state.items.values())) {
      if(item.mcpItem&&item.article.dataset.pending==='true')renderMcpTool(item,{...item.mcpItem,status:'interrupted'},true);
      if (item.role === 'assistant' && item.article.dataset.pending === 'true' && window.MydexMarkdown) window.MydexMarkdown.render(item.body,item.text);
      item.article.dataset.pending = 'false';
    }
    clearApprovals(params.threadId || state.threadId);
    const status = turn.status || params.status;
    if (status === 'failed') {
      const detail=turn.error?.message||params.error?.message,message=detail||'작업이 실패했습니다.';
      const shown=addError(message,{threadId:params.threadId||state.threadId,turnId:id,generic:!detail});conversationStatus(shown.text||message,'error');connectionStatus('작업 오류','error','failed');
    } else if (['interrupted','cancelled','canceled'].includes(status)){conversationStatus('작업을 중단했습니다.');connectionStatus('작업 중단','idle','interrupted');}
    else { conversationStatus(state.agentRunning ? '로컬 에이전트가 작업 중입니다. 중단 버튼으로 함께 멈출 수 있습니다.' : '작업이 끝났습니다. 이어서 질문할 수 있습니다.'); connectionStatus('로컬 작업 완료', 'connected','completed'); }
    syncControls();
    refreshHistory().catch(error => { ui.historyStatus.textContent = messageOf(error); });
    return true;
  }
  function onNotification(method, params = {}) {
    if (method === 'serverRequest/resolved') {
      for (const [id,card] of state.approvals) if (String(id) === String(params.requestId)) { card.remove(); state.approvals.delete(id); }
      ui.approvals.hidden = state.approvals.size === 0;renderWorkBadge(); return;
    }
    if(state.connectionLost)return;
    if (method === 'turn/completed' && params.threadId && params.threadId !== state.threadId) clearApprovals(params.threadId);
    if (params.threadId && state.threadId && params.threadId !== state.threadId) return;
    if(method==='thread/tokenUsage/updated'){
      if(!state.threadId||params.threadId!==state.threadId)return;
      state.lastTokenUsage=params.tokenUsage||null;renderTokenUsage();return;
    }
    if (method === 'turn/started') {
      const nextId=params.turn?.id||params.turnId;
      if(nextId&&state.completedTurns.has(nextId)||state.turnId&&nextId&&state.turnId!==nextId)return;
      state.turnId = params.turn?.id || params.turnId || state.turnId; state.running = true;
      state.connectionLost=false;state.workStartedAt??=Date.now();state.lastLocalActivity=Date.now();if(!state.progress)state.progress={phase:'waiting'};
      connectionStatus('로컬 작업 중','running','running');
      conversationStatus('로컬 모델의 응답을 기다리고 있습니다. 진행 상태와 중단 버튼을 확인할 수 있습니다.'); syncControls();
    } else if (method === 'turn/completed') finishTurn(params);
    else if (method === 'item/agentMessage/delta') {
      if(params.turnId&&state.turnId&&params.turnId!==state.turnId||params.turnId&&state.completedTurns.has(params.turnId))return;
      if(typeof params.delta!=='string'||!params.delta.length)return;
      localProgress('responding');
      const item = assistantItem(params.itemId || params.id); item.streamed = true;
      item.text += text(params.delta); item.body.textContent = item.text; scrollToLatest();
    } else if (method === 'item/started' || method === 'item/completed') {
      const item = params.item || {}; const done = method === 'item/completed';
      if(params.turnId&&state.turnId&&params.turnId!==state.turnId||params.turnId&&state.completedTurns.has(params.turnId))return;
      if(done&&(item.type==='enteredReviewMode'||item.type==='exitedReviewMode')){
        const exited=item.type==='exitedReviewMode',key='review:'+String(item.id||params.itemId||'review');
        if(exited){const result=typeof item.review==='string'?item.review:'';state.reviewResults.set(state.threadId+':'+(params.turnId||state.turnId||''),result);const rendered=addMessage('assistant','코드 리뷰 결과',result,key);rendered.body.textContent=result;if(window.MydexMarkdown)window.MydexMarkdown.render(rendered.body,result);rendered.article.dataset.pending='false';scrollToLatest();}
        else {const rendered=addMessage('system','코드 리뷰','코드 리뷰 시작 · '+(typeof item.review==='string'?item.review:'선택한 범위'),key);rendered.article.dataset.pending='false';scrollToLatest();}
      } else if (item.type === 'agentMessage') {
        const full=getTextContent(item);if(item.phase==null&&state.reviewResults.get(state.threadId+':'+(params.turnId||''))===full)return;if(full)localProgress('responding');
        const rendered = assistantItem(item.id, done);
        if (full) { rendered.text = full; rendered.body.textContent = full; }
        rendered.article.dataset.pending = done ? 'false' : 'true'; scrollToLatest();
        if (done && window.MydexMarkdown) window.MydexMarkdown.render(rendered.body, rendered.text);
      } else if (['commandExecution','fileChange','mcpToolCall','dynamicToolCall','functionCallOutput','plan','imageView','collabAgentToolCall','subAgentActivity','sleep'].includes(item.type)){localProgress(done?'waiting':'tool');renderTool(item.type==='mcpToolCall'?{...item,turnId:params.turnId||item.turnId||state.turnId||undefined}:item, done);}
    } else if (method === 'turn/plan/updated') {
      const plan = (params.plan || []).map(step => `${step.status === 'completed' ? '✓' : step.status === 'inProgress' ? '◉' : '○'} ${step.step}`).join('\n');
      renderTool({id:'plan-'+params.turnId,type:'plan',text:[params.explanation,plan].filter(Boolean).join('\n')},true);
    } else if (method === 'thread/goal/updated') {
      const goal = params.goal || {};
      renderTool({id:'goal-'+params.threadId,type:'plan',text:`목표: ${goal.objective || ''}\n상태: ${goal.status || ''}`},true);
    } else if (method === 'item/commandExecution/outputDelta') {
      const key = `tool:${params.itemId}`;
      let rendered = state.items.get(key);
      if (!rendered) rendered = addMessage('tool', '명령 실행', '', key);
      rendered.streamed = true; rendered.output = (rendered.output || '') + text(params.delta);
      rendered.body.textContent = rendered.output; scrollToLatest();
    } else if (method === 'error') {
      if(params.threadId&&params.threadId!==state.threadId)return;
      const message = params.error?.message || params.message || '모델 작업 중 오류가 발생했습니다.';
      addError(message,{threadId:params.threadId,turnId:params.turnId}); conversationStatus(message, 'error');
    }
  }
  function approvalDetails(params = {}) {
    const relevant = {};
    for (const key of ['reason', 'command', 'cwd', 'changes', 'availableDecisions', 'grantRoot', 'itemId', 'threadId']) if (params[key] != null) relevant[key] = params[key];
    return text(Object.keys(relevant).length ? relevant : params);
  }
  function showApproval(event) {
    if (state.approvals.has(event.id)) return;
    const card = document.createElement('div'); card.className = 'approval-card';
    card.dataset.requestKind='approval';
    card.threadId = event.params?.threadId || state.threadId;
    const title = document.createElement('p'); title.className = 'approval-title';
    title.textContent = event.method?.includes('fileChange') ? '파일 변경 승인이 필요합니다' : '작업 실행 승인이 필요합니다';
    const detail = document.createElement('pre'); detail.className = 'approval-detail'; detail.textContent = approvalDetails(event.params);
    const actions = document.createElement('div'); actions.className = 'approval-actions';
    const reject = document.createElement('button'); reject.className = 'secondary-button'; reject.textContent = '거절'; reject.type = 'button';
    const accept = document.createElement('button'); accept.className = 'primary-button'; accept.textContent = '이번 작업 허용'; accept.type = 'button';
    const supported = ['item/commandExecution/requestApproval','item/fileChange/requestApproval','execCommandApproval','applyPatchApproval'].includes(event.method)&&(!Object.hasOwn(event.params||{},'availableDecisions')||Array.isArray(event.params.availableDecisions)&&event.params.availableDecisions.includes('accept'));
    const chatEligible=supported&&event.executionPermission?.eligible===true&&typeof event.executionPermission.threadId==='string'&&event.executionPermission.threadId.length>0&&event.executionPermission.threadId.length<=200;
    const chatAllow=document.createElement('button');chatAllow.className='secondary-button approval-chat-allow';chatAllow.type='button';chatAllow.textContent='이 채팅에서 모두 허용';
    if(!supported) { accept.disabled = true; title.textContent = '허용할 수 없는 실행 요청 · 거절할 수 있습니다'; }
    const respond = async (decision,scope) => {
      if(scope==='chat'&&!chatEligible)return;
      reject.disabled = true; accept.disabled = true;chatAllow.disabled=true;
      try {
        await invoke('approval:respond', { requestId: event.id, decision,...(scope==='chat'?{scope:'chat'}:{}) });
        state.approvals.delete(event.id); card.remove(); ui.approvals.hidden = state.approvals.size === 0;
        renderWorkBadge();
        conversationStatus(scope==='chat'?'이 채팅의 지원 도구를 모두 허용했습니다. 설정 → 일반에서 변경할 수 있습니다.':decision === 'accept' ? '이번 작업을 허용했습니다.' : '작업을 거절했습니다.');refreshPermissions();
      } catch (error) { conversationStatus(messageOf(error), 'error'); reject.disabled = false; accept.disabled = !supported;chatAllow.disabled=false; }
    };
    reject.addEventListener('click', () => respond('decline')); accept.addEventListener('click', () => respond('accept'));
    actions.append(reject, accept);if(chatEligible){chatAllow.addEventListener('click',()=>respond('accept','chat'));actions.append(chatAllow);}
    card.append(title, detail, actions);
    if(chatEligible){const note=document.createElement('p');note.className='approval-scope-note';note.textContent='이번 허용은 이 요청만 실행합니다. 채팅 전체 허용은 명령·파일 변경·지원 웹 도구에 재실행 후에도 적용됩니다. 질문은 별도이며 설정 → 일반에서 해제할 수 있습니다.';card.append(note);}
    ui.approvals.append(card);
    state.approvals.set(event.id, card); ui.approvals.hidden = false;
    renderWorkBadge();
    conversationStatus('실행할 작업을 확인하고 허용 또는 거절하세요.');
  }
  function showUserInput(event) {
    if (state.approvals.has(event.id)) return;
    const card = document.createElement('div'); card.className = 'approval-card';
    card.threadId = event.params?.threadId || state.threadId;
    const heading = document.createElement('p'); heading.className = 'approval-title'; heading.textContent = '작업에 필요한 답변'; card.append(heading);
    const inputs = [];
    for (const question of (event.params?.questions || []).slice(0,10)) {
      const field = document.createElement('div'); field.className = 'question-field';
      const title = document.createElement('p'); title.textContent = question.question; field.append(title);
      const input = document.createElement('input'); input.type = question.isSecret ? 'password' : 'text'; input.maxLength = 8192;
      input.autocomplete = 'off'; input.placeholder = '답변을 입력하거나 선택하세요'; input.ariaLabel = question.question;
      for (const option of question.options || []) {
        const choice = document.createElement('button'); choice.type = 'button'; choice.className = 'question-option';
        choice.textContent = option.label; choice.title = option.description || '';
        choice.addEventListener('click', () => { input.value = option.label; input.focus(); }); field.append(choice);
      }
      field.append(input); card.append(field); inputs.push({question,input});
    }
    const actions = document.createElement('div'); actions.className = 'approval-actions';
    const skip = document.createElement('button'); skip.type = 'button'; skip.className = 'secondary-button'; skip.textContent = '답변 건너뛰기';
    const submit = document.createElement('button'); submit.type = 'button'; submit.className = 'primary-button'; submit.textContent = '답변 보내기';
    const respond = async (skipAnswers) => {
      const answers = {};
      if (!skipAnswers) for (const {question,input} of inputs) {
        if (!input.value.trim()) { conversationStatus('모든 질문에 답변하거나 건너뛰기를 선택하세요.','error'); input.focus(); return; }
        answers[question.id] = {answers:[input.value.trim()]};
      }
      skip.disabled = true; submit.disabled = true;
      try {
        await invoke('input:respond',{requestId:event.id,answers});
        for (const {input} of inputs) input.value = '';
        state.approvals.delete(event.id); card.remove(); ui.approvals.hidden = state.approvals.size === 0;
        renderWorkBadge();
        conversationStatus(skipAnswers ? '답변을 건너뛰었습니다.' : '답변을 로컬 엔진에 전달했습니다.');
      } catch(error) { conversationStatus(messageOf(error),'error'); skip.disabled = false; submit.disabled = false; }
    };
    skip.addEventListener('click',()=>respond(true)); submit.addEventListener('click',()=>respond(false));
    actions.append(skip,submit); card.append(actions); ui.approvals.append(card); ui.approvals.hidden = false;
    state.approvals.set(event.id,card);renderWorkBadge(); conversationStatus('질문을 확인하고 답변해 주세요.');
  }
  function onEvent(event) {
    if (!event || typeof event !== 'object') return;
    if(event.type==='ide-message'&&event.threadId===state.threadId){restoreConversation(state.threadId).catch(e=>conversationStatus(messageOf(e),'error'));return;}
    if(event.type==='memory-status'&&event.threadId===state.threadId){if(typeof CustomEvent==='function')window.dispatchEvent(new CustomEvent('mydex-flow-refresh'));return;}
    if (event.type === 'notification') onNotification(event.method, event.params);
    else if(event.type==='turn-progress')applyProgress(event);
    else if(event.type==='permissions-changed')refreshPermissions();
    else if (event.type === 'history-changed' || event.type==='background-activity') refreshHistory().catch(error => { ui.historyStatus.textContent = messageOf(error); });
    else if (event.type === 'tool-catalog') renderCatalog(event);
    else if (event.type === 'tool-diagnostic') {
      if(event.action==='normalized')conversationStatus('로컬 모델의 도구 인수 형식을 조정했습니다.');
      else if(event.action==='native_tool_error')conversationStatus('도구 인수 오류를 모델에 전달했습니다. 수정된 호출을 기다립니다.');
      else if(event.action==='preserved_validated_input')conversationStatus('중복된 도구 요약에는 이미 검증한 입력을 유지했습니다.');
      else conversationStatus('로컬 모델의 도구 응답 형식을 확인할 수 없습니다.','error');
    }
    else if (event.type === 'agents-status') { if(event.threadId&&state.threadId&&event.threadId!==state.threadId||Number.isSafeInteger(event.generation)&&event.generation<state.progressGeneration||state.connectionLost&&Number(event.active)>0)return;const previous = state.agentRunning; state.agentRunning = Math.max(0,Math.min(64,Number(event.active)||0)); if(previous && !state.agentRunning && !state.running){conversationStatus('로컬 에이전트 작업이 끝났습니다. 이어서 질문할 수 있습니다.');if(!['failed','interrupted','disconnected'].includes(state.badgeStatus.phase))connectionStatus('로컬 작업 완료','connected','completed');} syncControls(); }
    else if (event.type === 'terminal-status') { state.terminalRunning=!!(event.running??event.active);syncControls(); }
    else if (event.type === 'approval') showApproval(event);
    else if (event.type === 'user-input') showUserInput(event);
    else if (event.type === 'error' || event.type === 'engine-exit') {
      const message = event.message || '로컬 엔진 연결이 종료됐습니다.';
      const failedThread=state.threadId,failedTurn=state.turnId||state.progress?.turnId;
      state.running = false; state.sending = false; state.sendPending=false;state.turnId = null; state.resumeFailed = !!state.threadId;
      state.agentRunning=0;state.stopping=false;state.connectionLost=true;state.sendEpoch++;state.progressCheck++;state.progressChecking=false;state.progress=null;
      clearApprovals(); connectionStatus('연결 종료', 'error','disconnected'); conversationStatus(message, 'error'); addError(message,{threadId:failedThread,turnId:failedTurn}); syncControls();
    }
  }
  ui.form.addEventListener('submit', (event) => { event.preventDefault(); saveSettings(); });
  ui.revert.addEventListener('click', () => { if (state.saved) { fillForm(state.saved); settingsStatus('저장된 설정으로 되돌렸습니다.'); } });
  ui.test.addEventListener('click', checkConnection); ui.models.addEventListener('click', listModels);
  ui.workspaceButton.addEventListener('click', pickWorkspace);
  ui.chatForm.addEventListener('submit', (event) => { event.preventDefault(); if(!state.composing&&document.activeElement!==ui.composerReasoning)sendMessage(); });
  ui.composerReasoning?.addEventListener('change',saveComposerReasoning);
  ui.imageChoose?.addEventListener('click',()=>collectImages(()=>invoke('attachments:choose',{})));
  ui.prompt.addEventListener('paste',event=>{
    const files=Array.from(event.clipboardData?.items||[]).filter(item=>item.kind==='file').map(item=>item.getAsFile()).filter(Boolean);
    if(!files.length)return;event.preventDefault();if(imageLocked()){imageNotice('현재 작업이 끝나면 이미지를 첨부할 수 있습니다.','warning');return;}importImageFiles(files);
  });
  ui.chatForm.addEventListener('dragover',event=>{if(!Array.from(event.dataTransfer?.types||[]).includes('Files'))return;event.preventDefault();ui.chatForm.dataset.imageDrag=String(!imageLocked());if(event.dataTransfer)event.dataTransfer.dropEffect=imageLocked()?'none':'copy';});
  ui.chatForm.addEventListener('dragleave',()=>{ui.chatForm.dataset.imageDrag='false';});
  ui.chatForm.addEventListener('drop',event=>{const files=Array.from(event.dataTransfer?.files||[]);if(!files.length)return;event.preventDefault();ui.chatForm.dataset.imageDrag='false';if(imageLocked()){imageNotice('현재 작업이 끝나면 이미지를 첨부할 수 있습니다.','warning');return;}importImageFiles(files);});
  ui.prompt.addEventListener('input', syncControls);
  ui.prompt.addEventListener('compositionstart',()=>{state.composing=true;});
  ui.prompt.addEventListener('compositionend',()=>{state.composing=false;});
  ui.prompt.addEventListener('keydown',event=>{
    if(event.key!=='Enter'||event.isComposing||event.keyCode===229||state.composing||event.shiftKey||event.altKey)return;
    event.preventDefault();if(!event.repeat)sendMessage();
  });
  ui.messages.addEventListener('scroll',()=>{
    const {scrollHeight,clientHeight,scrollTop}=ui.messages;
    state.followLatest=!Number.isFinite(scrollHeight-clientHeight-scrollTop)||scrollHeight-clientHeight-scrollTop<=96;
    if(ui.latest)ui.latest.hidden=state.followLatest;
  });
  if(typeof ResizeObserver==='function'){
    let composerResizePending=false;
    const composerResizeObserver=new ResizeObserver(()=>{
      if(composerResizePending)return;
      const keepLatest=()=>{composerResizePending=false;if(state.followLatest)scrollToLatest();};
      if(typeof requestAnimationFrame==='function'){composerResizePending=true;requestAnimationFrame(keepLatest);}
      else keepLatest();
    });
    composerResizeObserver.observe(ui.chatForm);
  }
  ui.latest?.addEventListener('click',()=>scrollToLatest(true));
  ui.deleteChat?.addEventListener('click',()=>requestDeleteConversation());
  ui.deleteCancel?.addEventListener('click',closeDeleteDialog);
  ui.deleteDialog?.addEventListener('cancel',event=>{event.preventDefault();closeDeleteDialog();});
  ui.deleteConfirm?.addEventListener('click',confirmDeleteConversation);
  ui.projectDeleteCancel?.addEventListener('click',closeProjectDeleteDialog);
  ui.projectDeleteDialog?.addEventListener('cancel',event=>{event.preventDefault();closeProjectDeleteDialog();});
  ui.projectDeleteConfirm?.addEventListener('click',confirmDeleteProject);
  ui.emptyProject?.addEventListener('click',addProject);
  ui.historyRelink?.addEventListener('click',()=>{const projectId=state.historyRecord?.project?.id;if(projectId)relinkProject(projectId,ui.historyRelink);});
  ui.historyContinue?.addEventListener('click',continueHistoryChat);
  ui.compactStop?.addEventListener('click',stopTurn);
  ui.stop.addEventListener('click', stopTurn);
  ui.progressRefresh?.addEventListener('click',refreshTurnStatus);
  ui.newChat.addEventListener('click', newConversation);
  ui.policyDefault?.addEventListener('change',()=>{policy.defaultDirty=ui.policyDefault.value!==policy.defaultMode;policyStatus(ui.policyDefaultStatus,policy.defaultDirty?'변경한 기본 정책을 저장하세요.':'저장된 기본 정책과 같습니다.');updatePolicyControls();});
  ui.policyChat?.addEventListener('change',()=>{policy.chatDirty=ui.policyChat.value!==(policy.chat?.mode||'inherit');policyStatus(ui.policyChatStatus,policy.chatDirty?'변경한 정책을 현재 채팅에 적용하세요.':'현재 채팅의 저장된 정책과 같습니다.');updatePolicyControls();});
  ui.policyDefaultSave?.addEventListener('click',saveDefaultPolicy);ui.policyChatSave?.addEventListener('click',saveChatPolicy);ui.policyRefresh?.addEventListener('click',()=>refreshPermissions({discard:true}));
  ui.addProject.addEventListener('click', addProject);
  let searchTimer;
  ui.search.addEventListener('input', () => { clearTimeout(searchTimer); searchTimer = setTimeout(() => { state.searchQuery = ui.search.value.trim(); refreshHistory().catch(error => { ui.historyStatus.textContent = messageOf(error); }); }, 180); });
  ui.clearSearch.addEventListener('click', () => { clearTimeout(searchTimer); ui.search.value = ''; state.searchQuery = ''; refreshHistory().catch(error => { ui.historyStatus.textContent = messageOf(error); }); });
  ui.archived.addEventListener('change', () => refreshHistory().catch(error => { ui.historyStatus.textContent = messageOf(error); }));
  for (const field of [ui.baseUrl, ui.model, ui.apiKeyEnv, ui.timeoutMs, ui.contextWindow]) field.addEventListener('input', () => { if (state.loaded && dirty()) settingsStatus('저장하지 않은 변경 사항이 있습니다.', 'warning');renderComposerReasoning(); });
  for(const field of [ui.reasoningSupport,ui.reasoningEffort])for(const eventName of ['input','change'])field.addEventListener(eventName,()=>{updateReasoningControls();if(state.loaded&&dirty())settingsStatus('추론 설정을 변경했습니다. 저장한 뒤 다음 요청부터 적용됩니다.','warning');renderComposerReasoning();});
  async function initialize() {
    syncControls();
    if (!bridge?.invoke || !bridge?.onEvent) {
      settingsStatus('앱 연결을 사용할 수 없습니다. Mydex 실행 프로그램으로 열어 주세요.', 'error');
      conversationStatus('앱 연결을 초기화하지 못했습니다.', 'error'); return;
    }
    const unsubscribe = bridge.onEvent(onEvent);
    window.addEventListener('beforeunload', () => { state.destroyed=true;if(state.progressTimer)clearTimeout(state.progressTimer);state.progressTimer=null;state.progressCheck++;if (typeof unsubscribe === 'function') unsubscribe(); }, { once: true });
    try {
      state.saved = normalizeSettings(await invoke('settings:get')); fillForm(state.saved); state.operation = true;
      await refreshHistory();
      renderCatalog(await invoke('tools:list'));
      conversationStatus(state.projects.length?'대화 기록에서 저장한 대화를 열거나 프로젝트 폴더를 선택하세요.':'프로젝트 폴더를 추가해 시작하세요.');
      state.loaded = true;
      settingsStatus(state.saved.model ? '설정을 불러왔습니다. 연결 테스트 후 작업을 시작할 수 있습니다.' : '로컬 API 주소와 모델 ID를 설정하세요.');
    } catch (error) { settingsStatus(messageOf(error), 'error'); conversationStatus('설정을 불러오지 못했습니다. 앱을 다시 실행하세요.', 'error'); }
    finally { state.operation = false; syncControls(); }
  }
  let lastProductContext='';
  function announceProductContext(){
    if(!window.MydexProduct || typeof CustomEvent!=='function')return;
    const detail={threadId:state.historyOnly?null:state.threadId,projectId:state.projectId,workspace:state.historyOnly?null:state.saved?.workspace,running:state.historyOnly?false:state.running,turnId:state.historyOnly?null:state.turnId};
    const key=JSON.stringify(detail);
    if(key!==lastProductContext){lastProductContext=key;window.dispatchEvent(new CustomEvent('mydex-context',{detail}));}
  }
  const productHistorySafeMethods=new Set(['settings:get','projects:list','chats:list','chats:recent','chats:search','chats:get','tools:list']);
  const productInvoke=(method,params)=>state.historyOnly&&!productHistorySafeMethods.has(method)?Promise.reject(Error('저장된 대화 보기에서는 프로젝트 작업을 실행할 수 없습니다. 폴더를 연결하고 이어서 작업하세요.')):invoke(method,params);
  const productOpenChat=threadId=>state.historyOnly?Promise.reject(Error('저장된 대화를 읽는 중입니다. 폴더를 연결하고 이어서 작업하세요.')):openConversation(threadId);
  const productSelectWorkspace=projectPath=>state.historyOnly?Promise.reject(Error('저장된 대화를 읽는 중입니다. 프로젝트를 선택한 뒤 작업을 시작하세요.')):selectProject(projectPath);
  const localSelectProject=projectPath=>state.historyOnly?Promise.reject(Error('저장된 대화를 읽는 중입니다. 폴더를 연결하거나 새 프로젝트를 선택해 작업을 시작하세요.')):selectProject(projectPath);
  window.MydexProduct=Object.freeze({
    getThreadId:()=>state.historyOnly?null:state.threadId,getProjectId:()=>state.projectId,getWorkspace:()=>state.historyOnly?null:state.saved?.workspace,
    getRunning:()=>state.historyOnly?false:state.running,getTurnId:()=>state.historyOnly?null:state.turnId,refresh:refreshHistory,openChat:productOpenChat,
    selectWorkspace:productSelectWorkspace,invoke:productInvoke,setPrompt:value=>{if(state.historyOnly)return;ui.prompt.value=value;syncControls();ui.prompt.focus();},
    getPrompt:()=>ui.prompt.value,notify:conversationStatus,
    ensureChat:async()=>{
      if(state.historyOnly)throw Error('저장된 대화를 읽는 중입니다. 폴더를 연결하고 이어서 작업하세요.');
      if(state.threadId)return state.threadId;
      if(state.operation||state.sending||!state.projectId)throw Error('프로젝트를 선택하고 현재 요청이 접수될 때까지 기다리세요.');
      requireSavedSettings();state.operation=true;syncControls();
      try{const result=await invoke('chat:start',{projectId:state.projectId});promptDrafts.delete(draftKey());state.threadId=result.thread.id;
        await refreshHistory();return state.threadId;}finally{state.operation=false;syncControls();}
    }
  });
  window.MydexLocal = Object.freeze({
    context: () => ({loaded:state.loaded,busy:state.running || state.sending || state.operation || state.agentRunning > 0 || state.terminalRunning || state.imageBusy,threadId:state.historyOnly?null:state.threadId,historyThreadId:state.historyOnly?state.threadId:null,historyPreview:state.historyOnly,historyChat:state.historyOnly&&state.historyRecord?{id:state.historyRecord.id,title:state.historyRecord.title,pinned:!!state.historyRecord.pinned,archived:!!state.historyRecord.archived,status:state.historyRecord.status,updatedAt:state.historyRecord.updatedAt,projectId:state.historyRecord.project?.id||state.historyRecord.projectId}:null,projectId:state.projectId,projects:state.projects,chats:state.chats,settings:state.saved,dirty:dirty(),imageDraft:state.images.length>0,imageBusy:state.imageBusy,currentChat:state.historyOnly?null:state.chats.find(chat=>chat.id===state.threadId)}),
    refreshHistory, updateHistoryMetadata, openConversation:productOpenChat, newConversation, selectProject:localSelectProject, openSettings,refreshPermissions,requestDeleteConversation,requestDeleteProject,syncDeleteControls,
    notify:conversationStatus,
    registerRequest:(id,card)=>{state.approvals.set(id,card);ui.approvals.hidden=false;renderWorkBadge();},
    resolveRequest:(id)=>{state.approvals.delete(id);ui.approvals.hidden=state.approvals.size===0;renderWorkBadge();},
  });
  initialize();
})();
