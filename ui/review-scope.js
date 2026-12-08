'use strict';
(function(){
  const validSha=value=>/^[a-f0-9]{7,64}$/i.test(value);
  function targetFor(type,values){
    if(type==='uncommittedChanges')return {type};
    if(type==='baseBranch'){if(typeof values.branch!=='string'||!values.branch)throw Error('기준 브랜치를 선택하세요.');return {type,branch:values.branch};}
    if(type==='commit'){const sha=String(values.sha||'').trim();if(!validSha(sha))throw Error('7~64자리 16진수 커밋 SHA를 입력하거나 목록에서 선택하세요.');return {type,sha};}
    if(type==='custom'){const instructions=String(values.instructions||'');if(!instructions.trim()||instructions.length>20000)throw Error('검토 지시를 입력하세요. (최대 20,000자)');return {type,instructions};}
    throw Error('검토 범위를 선택하세요.');
  }
  if(typeof module==='object'&&module.exports){module.exports={targetFor,validSha};return;}
  const $=id=>document.getElementById(id),api=window.mydex,local=window.MydexLocal;
  const ui={dialog:$('review-scope-dialog'),form:$('review-scope-form'),close:$('review-scope-close'),cancel:$('review-scope-cancel'),submit:$('review-scope-submit'),status:$('review-scope-status'),options:$('review-scope-options'),branchRow:$('review-branch-row'),branch:$('review-branch'),commitRow:$('review-commit-row'),commit:$('review-commit'),sha:$('review-sha'),instructionRow:$('review-instructions-row'),instructions:$('review-instructions')};
  if(!ui.dialog)return;
  let opener=null,openContext=null,loading=null,request=0;
  const context=()=>local?.context?.()||{};
  const selected=()=>ui.form.querySelector('input[name="review-scope"]:checked')?.value||'uncommittedChanges';
  function status(text,tone=''){ui.status.textContent=text;ui.status.dataset.tone=tone;}
  function setBusy(value){ui.submit.disabled=value;ui.submit.textContent=value?'준비 중…':'검토 시작';ui.form.setAttribute('aria-busy',String(value));}
  function show(){ui.dialog.showModal?.();if(!ui.dialog.open)ui.dialog.open=true;local?.contextChanged?.();ui.form.querySelector('input[name="review-scope"]')?.focus();}
  function close(){if(ui.dialog.close)ui.dialog.close();else ui.dialog.open=false;setBusy(false);local?.contextChanged?.();}
  function active(){return context().projectId===openContext?.projectId&&context().settings?.workspace===openContext?.workspace&&(!openContext?.threadId||context().threadId===openContext.threadId);}
  function renderOptions(){const type=selected();request++;loading=null;ui.submit.disabled=false;ui.branchRow.hidden=type!=='baseBranch';ui.commitRow.hidden=type!=='commit';ui.instructionRow.hidden=type!=='custom';status('');if(type==='baseBranch')loadBranches();if(type==='commit')loadCommits();}
  async function loadBranches(){
    if(loading?.kind==='branches')return;const token=++request,ctx=openContext;loading={kind:'branches',token};ui.branch.replaceChildren();const placeholder=document.createElement('option');placeholder.value='';placeholder.textContent='브랜치 불러오는 중…';ui.branch.append(placeholder);ui.branch.disabled=true;ui.submit.disabled=true;status('로컬 브랜치를 불러오는 중입니다.');
    try{const result=await api.invoke('git:branches');if(!ui.dialog.open||ctx!==openContext||token!==request||selected()!=='baseBranch')return;ui.branch.replaceChildren();for(const branch of result.branches||[]){const option=document.createElement('option');option.value=branch.name;option.textContent=branch.name+(branch.current?' · 현재':'');ui.branch.append(option);}ui.branch.disabled=false;ui.submit.disabled=false;status((result.branches||[]).length?'로컬 브랜치에서 비교 대상을 고르세요.':'비교할 로컬 브랜치가 없습니다.',(result.branches||[]).length?'':'error');}
    catch(error){if(ctx!==openContext||token!==request)return;ui.branch.replaceChildren();ui.branch.disabled=true;ui.submit.disabled=false;status(error?.message||String(error),'error');}
    finally{if(loading?.token===token)loading=null;}
  }
  async function loadCommits(){
    if(loading?.kind==='commits')return;const token=++request,ctx=openContext;loading={kind:'commits',token};ui.commit.replaceChildren();const placeholder=document.createElement('option');placeholder.value='';placeholder.textContent='커밋 불러오는 중…';ui.commit.append(placeholder);ui.commit.disabled=true;status('최근 커밋을 불러오는 중입니다.');
    try{const result=await api.invoke('git:log');if(!ui.dialog.open||ctx!==openContext||token!==request||selected()!=='commit')return;ui.commit.replaceChildren();const empty=document.createElement('option');empty.value='';empty.textContent=(result.commits||[]).length?'커밋을 선택하세요':'커밋 기록이 없습니다. SHA를 직접 입력하세요.';ui.commit.append(empty);for(const commit of result.commits||[]){const option=document.createElement('option');option.value=commit.id;option.textContent=(commit.subject||'(제목 없음)')+' · '+commit.id.slice(0,10);ui.commit.append(option);}ui.commit.disabled=false;status((result.commits||[]).length?'최근 커밋에서 선택하거나 SHA를 직접 입력하세요.':'7~64자리 SHA를 직접 입력하세요.');}
    catch(error){if(ctx!==openContext||token!==request)return;ui.commit.replaceChildren();ui.commit.disabled=true;status(error?.message||String(error),'error');}
    finally{if(loading?.token===token)loading=null;}
  }
  function open(event){const ctx=context();if(ctx.projectId==null||!ctx.settings?.workspace){local?.notify?.('먼저 프로젝트를 선택하세요.','error');return;}opener=event.currentTarget;openContext={threadId:ctx.threadId||null,projectId:ctx.projectId,workspace:ctx.settings.workspace};ui.form.reset();ui.form.querySelector('input[value="uncommittedChanges"]').checked=true;ui.branch.replaceChildren();ui.commit.replaceChildren();ui.branch.disabled=false;ui.commit.disabled=false;ui.sha.value='';ui.instructions.value='';status('');renderOptions();show();}
  document.addEventListener('mydex:open-review',event=>open({currentTarget:$('chat-review')}));
  ui.options.addEventListener('change',renderOptions);
  ui.commit.addEventListener('change',()=>{if(ui.commit.value)ui.sha.value=ui.commit.value;});
  ui.sha.addEventListener('input',()=>{if(validSha(ui.sha.value.trim()))ui.commit.value='';});
  ui.close.addEventListener('click',close);ui.cancel.addEventListener('click',close);
  ui.dialog.addEventListener('close',()=>{request++;loading=null;setBusy(false);local?.contextChanged?.();if(opener?.isConnected)opener.focus();opener=null;});
  ui.form.addEventListener('submit',async event=>{
    event.preventDefault();if(ui.submit.disabled)return;
    if(!active()){status('현재 대화나 프로젝트가 바뀌었습니다. 닫고 리뷰를 다시 여세요.','error');return;}
    let target;try{target=targetFor(selected(),{branch:ui.branch.value,sha:ui.sha.value.trim()||ui.commit.value,instructions:ui.instructions.value});}catch(error){status(error.message,'error');(selected()==='commit'?ui.sha:selected()==='baseBranch'?ui.branch:selected()==='custom'?ui.instructions:ui.options).focus();return;}
    const ctx={...openContext},token=++request;setBusy(true);status('선택한 범위의 리뷰를 시작하고 있습니다.');
    try{const product=window.MydexProduct;if(!ctx.threadId){const created=await product?.ensureChat?.();if(token!==request)return;if(!created||!active()||context().threadId!==created)throw Error('현재 프로젝트가 바뀌어 리뷰를 시작하지 않았습니다.');ctx.threadId=created;}const result=await api.invoke('chat:review',{threadId:ctx.threadId,target});if(token!==request)return;if(!active()||context().threadId!==ctx.threadId)throw Error('현재 대화나 프로젝트가 바뀌어 결과를 화면에 적용하지 않았습니다.');if(!result?.reviewThreadId)throw Error('로컬 엔진이 리뷰 시작을 확인하지 못했습니다.');close();local?.notify?.('선택한 범위의 로컬 리뷰를 시작했습니다.','neutral');}
    catch(error){if(token!==request)return;status(error?.message||String(error),'error');}
    finally{if(token===request)setBusy(false);}
  });
  window.MydexReviewScope=Object.freeze({open,targetFor,validSha});
})();
