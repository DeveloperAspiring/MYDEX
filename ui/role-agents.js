'use strict';
(function(){
  function childListingView(result,threadId){
    const isChild=result?.currentIsChild===true,job=(result?.jobs||[]).find(value=>value.childThreadId===threadId||value.jobId===result.jobId)||null;
    if(!isChild)return {isChild:false,showNewJobAction:true,jobs:result?.jobs||[],childContext:null};
    return {isChild:true,showNewJobAction:false,jobs:[],childContext:{...(job||{}),parentThreadId:result.parentThreadId??job?.parentThreadId,jobId:result.jobId??job?.jobId,childThreadId:result.childThreadId??threadId,role:result.role??job?.role,status:result.status??job?.status}};
  }
  if(typeof module==='object'&&module.exports){module.exports={childListingView};return;}
  const $=id=>document.getElementById(id),api=window.mydex,local=window.MydexLocal;
  const ui={dialog:$('role-agents-dialog'),form:$('role-agents-form'),close:$('role-agents-close'),cancel:$('role-agents-cancel'),submit:$('role-agents-submit'),role:$('role-agents-role'),task:$('role-agents-task'),status:$('role-agents-status'),enabled:$('role-agents-enabled'),prefs:$('role-agents-preferences'),prefsList:$('role-agents-preference-list'),prefsSave:$('role-agents-preferences-save'),capability:$('role-agents-capability-note'),panel:$('role-agents-root')};
  if(!ui.dialog||!ui.panel)return;
  const roles={implementation:'코드 작성',verification:'검증',troubleshooting:'문제 해결'},efforts={inherit:'프로젝트 기본값',default:'기본값',none:'끄기',low:'낮음',medium:'보통',high:'높음'},states={queued:'대기 중',starting:'시작 중',running:'진행 중',completed:'완료',failed:'실패',cancelled:'취소됨',interrupted:'중단됨'};
  let opener=null,opened=null,prefs=null,prefsDirty=false,panelToken=0,dialogToken=0,returnParent=null,childContext=null;
  const context=()=>local?.context?.()||{};
  const product=()=>window.MydexProduct;
  const safeMessage=e=>String(e?.message||e||'역할 작업을 완료하지 못했습니다.');
  const invoke=(method,params)=>api.invoke(method,params);
  const roleText=role=>roles[role]||'역할 작업';
  function setStatus(value,tone=''){ui.status.textContent=value;ui.status.dataset.tone=tone;}
  function setBusy(value){ui.submit.disabled=value;ui.submit.textContent=value?'전송 중…':'작업 맡기기';ui.form.setAttribute('aria-busy',String(value));}
  function selectedContext(){const c=context();return {threadId:c.threadId||null,projectId:c.projectId,workspace:c.settings?.workspace||null};}
  function matchesOpened(allowCreated=false){const c=selectedContext();return c.projectId===opened?.projectId&&c.workspace===opened?.workspace&&(!opened?.threadId||c.threadId===opened.threadId||allowCreated&&!!c.threadId);}
  function close(){if(ui.dialog.close)ui.dialog.close();else ui.dialog.open=false;}
  function modelSelect(value){const select=document.createElement('select');select.setAttribute('aria-label','기본 로컬 모델');const inherited=document.createElement('option');inherited.value='';inherited.textContent='프로젝트 기본값 · '+(prefs?.defaultModel||'미선택');select.append(inherited);for(const model of prefs?.models||[]){const option=document.createElement('option');option.value=model;option.textContent=model;select.append(option);}if(value&&!Array.from(select.options).some(option=>option.value===value)){const stale=document.createElement('option');stale.value=value;stale.textContent=value+' · 목록에서 확인되지 않음';select.append(stale);}select.value=value||'';return select;}
  function effortSelect(value){const select=document.createElement('select');select.setAttribute('aria-label','기본 추론 수준');for(const [key,label]of Object.entries(efforts)){const option=document.createElement('option');option.value=key;option.textContent=label;select.append(option);}select.value=Object.hasOwn(efforts,value)?value:'inherit';return select;}
  function renderPreferences(){
    if(!prefs)return;ui.enabled.checked=!!prefs.automaticEnabled;ui.prefsList.replaceChildren();
    for(const [key,label]of Object.entries(roles)){
      const pref=prefs.roles?.[key]||{model:null,effort:'inherit'},card=document.createElement('fieldset');card.className='role-agent-pref-card';const legend=document.createElement('legend');legend.textContent=label;card.append(legend);
      const modelLabel=document.createElement('label');modelLabel.textContent='모델';const model=modelSelect(pref.model);model.dataset.role=key;model.dataset.preference='model';modelLabel.append(model);
      const effortLabel=document.createElement('label');effortLabel.textContent='추론 수준';const effort=effortSelect(pref.effort);effort.dataset.role=key;effort.dataset.preference='effort';effortLabel.append(effort);
      card.append(modelLabel,effortLabel);ui.prefsList.append(card);
    }
    ui.capability.textContent=prefs.reasoningSupport==='strata'?'추론 수준은 현재 서버 설정에 따라 적용됩니다.':'이 서버의 추론 제어 방식이 확인되지 않아 선택한 역할에는 서버 기본값이 전달될 수 있습니다.';syncSelectedRole();
    prefsDirty=false;
  }
  function syncSelectedRole(){const value=prefs?.roles?.[ui.role.value]||{};const model=$('role-agents-selected-model'),effort=$('role-agents-selected-effort');if(model)model.textContent=value.model||prefs?.defaultModel||'미선택';if(effort)effort.textContent=efforts[value.effort]||'프로젝트 기본값';}
  function collectPreferences(){
    const next={};for(const role of Object.keys(roles)){const model=ui.prefsList.querySelector('[data-role="'+role+'"][data-preference="model"]'),effort=ui.prefsList.querySelector('[data-role="'+role+'"][data-preference="effort"]');next[role]={model:model?.value||null,effort:effort?.value||'inherit'};}
    return {projectId:opened.projectId,enabled:ui.enabled.checked,roles:next};
  }
  async function loadPreferences(){
    const token=++dialogToken,ctx=opened;ui.submit.disabled=true;setStatus('프로젝트 역할 기본값을 불러오는 중입니다.');
    try{const value=await invoke('role-agents:preferences:get',{projectId:ctx.projectId});if(!ui.dialog.open||ctx!==opened||token!==dialogToken)return;prefs=value;renderPreferences();let availability='수동 하위 역할 작업은 현재 대화에서 사용할 수 있습니다.';if(ctx.threadId)try{const list=await invoke('role-agents:list',{threadId:ctx.threadId});if(!ui.dialog.open||ctx!==opened||token!==dialogToken)return;availability=list.automaticAvailable?'현재 대화에는 자동 역할 위임 도구도 연결되어 있습니다.':(prefs.automaticEnabled?'현재 대화에는 자동 위임 도구가 연결되지 않았습니다. 수동 역할 작업은 사용할 수 있습니다.':'자동 역할 위임은 프로젝트 설정에서 켤 수 있습니다.');}catch{}ui.capability.textContent=availability+' '+(prefs.reasoningSupport==='strata'?'선택한 추론 수준은 현재 서버 설정에 따라 적용됩니다.':'추론 제어 방식이 확인되지 않아 서버 기본값이 전달될 수 있습니다.');setStatus('역할과 작업을 선택하세요.');}
    catch(error){if(ctx===opened&&token===dialogToken)setStatus(safeMessage(error),'error');}
    finally{if(token===dialogToken)ui.submit.disabled=false;}
  }
  async function savePreferences(showMessage=true){
    if(!prefs||!matchesOpened(true))throw Error('프로젝트가 바뀌었습니다. 역할 설정을 다시 여세요.');
    const result=await invoke('role-agents:preferences:save',collectPreferences());prefs=result;renderPreferences();
    if(showMessage)setStatus('프로젝트 역할 기본값을 저장했습니다.','success');
    return result;
  }
  async function open(event){
    const ctx=selectedContext();if(ctx.projectId==null||!ctx.workspace){local?.notify?.('먼저 프로젝트를 선택하세요.','error');return;}
    if(ui.dialog.open){ui.role.focus();return;}
    opener=event.currentTarget;opened=ctx;prefs=null;prefsDirty=false;ui.form.reset();ui.role.value='implementation';ui.task.value='';setStatus('');ui.prefsList.replaceChildren();ui.enabled.checked=false;ui.prefs.open=false;
    if(ui.dialog.showModal)ui.dialog.showModal();else ui.dialog.open=true;ui.role.focus();await loadPreferences();
  }
  async function refreshPanel(){
    const token=++panelToken,c=selectedContext(),productContext=product();
    if(!c.threadId){ui.panel.hidden=true;childContext=null;const headerLauncher=$('chat-delegate-role'),launcher=$('conversation-tools-role-launch');if(headerLauncher)headerLauncher.hidden=false;if(launcher)launcher.hidden=false;return;}
    try{
      let result;
      try{result=await invoke('role-agents:list',{threadId:c.threadId});}
      catch(error){if(productContext?.getThreadId?.()!==c.threadId) return;try{const relation=await invoke('role-agents:context',{threadId:c.threadId});if(token!==panelToken)return;childContext=relation;returnParent=relation?.parentThreadId?{threadId:relation.parentThreadId,jobId:relation.jobId}:null;renderJobs([],c.threadId);return;}catch{ui.panel.hidden=true;return;}}
      if(token!==panelToken||productContext?.getThreadId?.()!==c.threadId)return;
      const view=childListingView(result,c.threadId);
      if(view.isChild){let relation=view.childContext;try{relation={...relation,...await invoke('role-agents:context',{threadId:c.threadId})};}catch{}if(token!==panelToken||productContext?.getThreadId?.()!==c.threadId)return;childContext=relation;returnParent=relation.parentThreadId?{threadId:relation.parentThreadId,jobId:relation.jobId}:null;renderJobs([],c.threadId);return;}
      returnParent=null;childContext=null;renderJobs(view.jobs,c.threadId);
    }catch(error){if(token===panelToken){ui.panel.hidden=true;local?.notify?.(safeMessage(error),'error');}}
  }
  function action(label,handler,className='secondary-button'){const button=document.createElement('button');button.type='button';button.className=className;button.textContent=label;button.addEventListener('click',handler);return button;}
  function renderJobs(jobs,currentThread){
    const launcher=$('conversation-tools-role-launch');if(launcher)launcher.hidden=!!childContext||jobs.length>0;
    const headerLauncher=$('chat-delegate-role');if(headerLauncher)headerLauncher.hidden=!!childContext;
    ui.panel.replaceChildren();const heading=document.createElement('header');heading.className='role-agents-panel-heading';const title=document.createElement('strong');title.textContent='하위 역할 작업';heading.append(title);
    if(returnParent)heading.append(action('부모 대화로 돌아가기',()=>product()?.openChat?.(returnParent.threadId)));
    if(!childContext&&jobs.length)heading.append(action('새 작업 맡기기',event=>open({currentTarget:event.currentTarget})));
    ui.panel.append(heading);
    if(childContext){const card=document.createElement('article');card.className='role-agent-job';const h=document.createElement('h3');h.textContent=roleText(childContext.role)+' · '+(states[childContext.status]||'하위 대화');const task=document.createElement('p');task.textContent=childContext.task||'하위 대화';card.append(h,task);if(childContext.status==='completed'&&childContext.result){const detail=document.createElement('details'),summary=document.createElement('summary'),body=document.createElement('pre');summary.textContent='결과 보기';body.textContent=childContext.result;detail.append(summary,body);card.append(detail);}ui.panel.append(card);ui.panel.hidden=false;syncEmptyState();return;}
    const renderJob=job=>{
      const card=document.createElement('article');card.className='role-agent-job';card.dataset.status=job.status||'';
      const top=document.createElement('div');top.className='role-agent-job-head';const h=document.createElement('h3');h.textContent=roleText(job.role);const status=document.createElement('span');status.className='role-agent-job-status';status.textContent=states[job.status]||job.status;status.dataset.status=job.status;top.append(h,status);
      const meta=document.createElement('p');meta.className='role-agent-job-meta';const actualEffort=efforts[job.effort]||job.effort||'기본값',requestedEffort=efforts[job.requestedEffort]||job.requestedEffort||'기본값';meta.textContent='모델: '+(job.actualModel||job.model||'확인 중')+' · 적용된 추론: '+actualEffort+(requestedEffort!==actualEffort?' · 요청: '+requestedEffort:'');
      const task=document.createElement('p');task.className='role-agent-job-task';task.textContent=job.task||'';
      card.append(top,meta,task);
      if(job.result||job.error){const detail=document.createElement('details');detail.className='role-agent-job-result';const summary=document.createElement('summary');summary.textContent=job.status==='completed'?'내용 보기':'상태 자세히 보기';const body=document.createElement('pre');body.textContent=job.result||job.error||'';detail.append(summary,body);card.append(detail);}
      const actions=document.createElement('div');actions.className='role-agent-job-actions';
      if(job.childThreadId)actions.append(action('하위 대화 열기',()=>product()?.openChat?.(job.childThreadId)));
      if(['queued','starting','running'].includes(job.status))actions.append(action('작업 취소',async()=>{try{await invoke('role-agents:cancel',{threadId:currentThread,jobId:job.jobId});await refreshPanel();}catch(error){local?.notify?.(safeMessage(error),'error');}},'text-button'));
      if(['completed','failed','interrupted'].includes(job.status))actions.append(action('추가 지시',()=>showFollowup(card,job,currentThread)));
      if(actions.childNodes.length)card.append(actions);return card;
    };
    const ranked=[...jobs].sort((a,b)=>Number(['queued','starting','running'].includes(b.status))-Number(['queued','starting','running'].includes(a.status))||String(b.updatedAt||'').localeCompare(String(a.updatedAt||'')));
    if(ranked.length){ui.panel.append(renderJob(ranked[0]));if(ranked.length>1){const history=document.createElement('details');history.className='role-agent-job-history';const summary=document.createElement('summary');summary.textContent='이전 역할 작업 '+(ranked.length-1)+'개';history.append(summary);for(const job of ranked.slice(1))history.append(renderJob(job));ui.panel.append(history);}}
    ui.panel.hidden=jobs.length===0;
    syncEmptyState();
  }
  function syncEmptyState(){const empty=$('empty-state'),messages=$('messages');if(!empty||!messages)return;const hasConversation=[...messages.children].some(node=>node!==empty);empty.hidden=hasConversation||!ui.panel.hidden;}
  function showFollowup(card,job,threadId){
    if(card.querySelector('.role-agent-followup'))return;const form=document.createElement('form');form.className='role-agent-followup';const label=document.createElement('label');label.textContent='하위 대화에 추가할 지시';const textarea=document.createElement('textarea');textarea.rows=3;textarea.maxLength=100000;textarea.required=true;label.append(textarea);const status=document.createElement('p');status.className='field-help';status.setAttribute('role','status');const buttons=document.createElement('div');buttons.className='panel-actions';const cancel=action('취소',()=>form.remove());const submit=document.createElement('button');submit.type='submit';submit.className='primary-button';submit.textContent='추가 지시 보내기';buttons.append(cancel,submit);form.append(label,status,buttons);card.append(form);textarea.focus();
    form.addEventListener('submit',async event=>{event.preventDefault();const text=textarea.value;if(!text.trim()){status.textContent='추가 지시를 입력하세요.';textarea.focus();return;}submit.disabled=true;status.textContent='추가 지시를 보내고 있습니다.';try{await invoke('role-agents:followup',{threadId,jobId:job.jobId,text});await refreshPanel();}catch(error){status.textContent=safeMessage(error);submit.disabled=false;}});
  }
  document.addEventListener('mydex:open-role-agents',event=>open({currentTarget:event.detail?.opener||$('chat-delegate-role')}));
  $('role-agents-close').addEventListener('click',close);$('role-agents-cancel').addEventListener('click',close);
  ui.dialog.addEventListener('close',()=>{panelToken++;dialogToken++;setBusy(false);if(opener?.isConnected)opener.focus();opener=null;opened=null;});
  ui.role.addEventListener('change',syncSelectedRole);
  ui.prefsList.addEventListener('change',()=>{prefsDirty=true;});
  ui.enabled.addEventListener('change',()=>{prefsDirty=true;});
  ui.prefsSave.addEventListener('click',async()=>{ui.prefsSave.disabled=true;try{await savePreferences();}catch(error){setStatus(safeMessage(error),'error');}finally{ui.prefsSave.disabled=false;}});
  ui.form.addEventListener('submit',async event=>{
    event.preventDefault();if(ui.submit.disabled)return;const task=ui.task.value;if(!task.trim()){setStatus('맡길 작업을 입력하세요.','error');ui.task.focus();return;}if(!matchesOpened()){setStatus('현재 대화나 프로젝트가 바뀌었습니다. 작업을 다시 여세요.','error');return;}
    const initial={...opened},role=ui.role.value,token=++dialogToken;setBusy(true);setStatus('역할 작업을 접수하고 있습니다.');
    try{
      if(prefsDirty)await savePreferences(false);
      const productApi=product();let threadId=initial.threadId;
      if(!threadId){threadId=await productApi?.ensureChat?.();if(!threadId||!matchesOpened(true)||context().threadId!==threadId)throw Error('현재 프로젝트가 바뀌어 작업을 맡기지 않았습니다.');}
      if(!matchesOpened(true)||context().threadId!==threadId)throw Error('현재 대화나 프로젝트가 바뀌어 작업을 맡기지 않았습니다.');
      const result=await invoke('role-agents:dispatch',{threadId,role,task});
      if(token!==dialogToken)return;if(!matchesOpened(true)||context().threadId!==threadId)throw Error('다른 대화를 열었습니다. 역할 작업은 원래 부모 대화에 연결되었습니다.');
      close();local?.notify?.(roleText(role)+' 역할 작업을 '+(states[result.status]||'대기 중')+' 상태로 접수했습니다.','neutral');await refreshPanel();
    }catch(error){if(token!==dialogToken)return;setStatus(safeMessage(error),'error');}
    finally{if(token===dialogToken)setBusy(false);}
  });
  window.addEventListener('mydex-context',()=>{if(ui.dialog.open&&!matchesOpened(true))setStatus('프로젝트나 대화가 바뀌었습니다. 다시 확인해 주세요.','error');refreshPanel();});
  api?.onEvent?.(event=>{if(event.type==='role-agents-changed'){const c=selectedContext();if(event.threadId===c.threadId||event.projectId===c.projectId)refreshPanel();}});
  $('role-agents-role')?.insertAdjacentHTML?.('afterend','<p class="role-agent-selected" id="role-agents-selected">선택된 기본값 · 모델 <span id="role-agents-selected-model">—</span> · 추론 <span id="role-agents-selected-effort">프로젝트 기본값</span></p>');
  window.MydexRoleAgents=Object.freeze({open,refresh:refreshPanel});
  refreshPanel();
})();
