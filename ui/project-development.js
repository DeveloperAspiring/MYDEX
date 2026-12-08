'use strict';

(() => {
  const doc=document,byId=id=>doc.getElementById(id);
  const button=(label,action,kind='secondary-button')=>{const node=doc.createElement('button');node.type='button';node.className=kind;node.textContent=label;node.addEventListener('click',action);return node;};
  const el=(tag,className,text)=>{const node=doc.createElement(tag);if(className)node.className=className;if(text!=null)node.textContent=text;return node;};
  const invoke=(method,p={})=>{if(!window.mydex?.invoke)throw Error('앱 연결을 사용할 수 없습니다.');return window.mydex.invoke(method,p);};

  function mount(){
    const git=byId('git-view');if(!git||byId('git-development-panel'))return;
    const panel=el('section','git-development-panel');panel.id='git-development-panel';panel.setAttribute('aria-label','Git 개발 작업');
    const heading=el('h3','', '브랜치와 변경 작업'),status=el('p','git-development-status','로컬 Git 브랜치와 worktree를 불러오는 중입니다.');status.setAttribute('role','status');status.setAttribute('aria-live','polite');
    const branchRow=el('div','git-development-controls'),branch=doc.createElement('select');branch.id='git-development-branch';branch.setAttribute('aria-label','기존 브랜치 선택');const setupLabel=el('label','git-development-setup-optin'),setupOptin=doc.createElement('input');setupOptin.id='git-development-setup-optin';setupOptin.type='checkbox';setupLabel.append(setupOptin,el('span','','만든 뒤 저장소 setup 실행 검토'));branchRow.append(branch,button('Worktree 만들기',createWorktree,'primary-button'),setupLabel);
    const list=el('nav','git-development-files');list.id='git-development-files';list.setAttribute('aria-label','Git 변경 파일');
    const hunkView=el('div','git-development-hunks');hunkView.id='git-development-hunks';
    const commitForm=doc.createElement('form');commitForm.id='git-development-commit-form';const message=doc.createElement('input');message.id='git-development-commit-message';message.placeholder='커밋 메시지';message.maxLength=200;message.setAttribute('aria-label','커밋 메시지');const commit=doc.createElement('button');commit.type='submit';commit.className='secondary-button';commit.textContent='스테이징 변경 커밋';commitForm.append(message,commit);
    const worktreeSelect=doc.createElement('select');worktreeSelect.id='git-development-worktree';worktreeSelect.setAttribute('aria-label','대화와 변경을 옮길 worktree');const handoff=button('대화와 변경 옮기기',moveConversation);const handoffRow=el('div','git-development-controls');handoffRow.append(worktreeSelect,handoff);
    const envArea=el('div','git-development-environment');envArea.id='git-development-environment';
    panel.append(heading,status,branchRow,el('h4','', '현재 변경'),list,hunkView,commitForm,el('h4','', '대화 worktree 이동'),handoffRow,envArea);git.append(panel);
    async function refresh(){
      try{const [branches,worktrees,gitStatus]=await Promise.all([invoke('git:branches'),invoke('git:worktrees'),invoke('git:status')]);branch.replaceChildren();for(const item of branches.branches||[]){const option=doc.createElement('option');option.value=item.name;option.textContent=item.name+(item.current?' · 현재':'');branch.append(option);}worktreeSelect.replaceChildren();for(const item of worktrees.worktrees||[]){const option=doc.createElement('option');option.value=item.workspace;option.textContent=(item.current?'현재 · ':'')+(item.branch||'분리 HEAD')+' — '+item.workspace;worktreeSelect.append(option);}handoff.disabled=worktreeSelect.options.length<2;await renderFiles(gitStatus);status.textContent=`${gitStatus.branch||'Git 저장소'} · ${(gitStatus.entries||[]).length}개 변경 · worktree ${(worktrees.worktrees||[]).length}개`;await renderEnvironment();}
      catch(error){status.textContent=error?.message||String(error);status.dataset.tone='error';}
    }
    async function renderFiles(gitStatus){
      list.replaceChildren();
      for(const entry of gitStatus.entries||[]){
        const sides=[];
        if(entry.staged)sides.push(true);
        if(!entry.staged||entry.status[1]!==' ')sides.push(false);
        for(const staged of sides){
          const row=el('div','git-development-file');
          const name=button(entry.status+'  '+entry.path+(sides.length>1?(staged?' · 스테이징됨':' · 작업 폴더'):''),()=>showChanges(entry.path,staged),'text-button');
          name.dataset.path=entry.path;row.append(name);list.append(row);
        }
      }
      if(!(gitStatus.entries||[]).length)list.append(el('p','panel-empty','미커밋 변경이 없습니다.'));
    }
    async function showChanges(path,staged){
      try{const result=await invoke('git:changes',{path,staged});hunkView.replaceChildren();hunkView.dataset.path=path;hunkView.dataset.staged=String(staged);hunkView.dataset.hash=result.hash;
        const fileActions=el('div','git-development-controls');
        const changeFile=async action=>{
          try{
            if(action==='revert'&&!window.confirm(path+' 파일의 선택한 변경을 되돌릴까요?'))return;
            if(action==='revert')await invoke('git:revert',{path,staged,expectedHash:result.hash,confirmed:true});
            else await invoke('git:stage',{path,staged:!staged,expectedHash:result.stageHash});
            await refresh();await showChanges(path,staged);
          }catch(e){status.textContent=e.message;}
        };
        fileActions.append(button(staged?'파일 스테이징 해제':'파일 스테이징',()=>changeFile('stage')),button('파일 변경 되돌리기',()=>changeFile('revert')));
        hunkView.append(fileActions);
        for(const hunk of result.hunks||[]){const card=el('article','git-dev-hunk');card.dataset.hunkIndex=String(hunk.index);card.append(el('strong','',`${path} · ${hunk.oldStart} → ${hunk.newStart}`));const lines=el('div','git-dev-lines');for(const line of hunk.lines||[]){const row=el('div','git-dev-line'),anchor=button(`${line.side==='old'?'-':'+'} ${line.line}: ${line.text}`,()=>openFeedback(path,line,row),'text-button');anchor.dataset.side=line.side;anchor.dataset.line=String(line.line);row.append(anchor);lines.append(row);}card.append(lines);const actions=el('div','git-development-controls');if(staged)actions.append(button('Unstage hunk',()=>applyHunk(hunk,'unstage')));else actions.append(button('Stage hunk',()=>applyHunk(hunk,'stage')));actions.append(button('되돌리기',()=>applyHunk(hunk,'revert')));card.append(actions);hunkView.append(card);}
        if(!result.hunks?.length)hunkView.append(el('p','panel-empty','표시할 텍스트 diff가 없습니다.'));if(result.truncated)status.textContent='diff 표시가 제한되었습니다. 새로고침 후 변경을 다시 확인하세요.';
      }catch(error){status.textContent=error?.message||String(error);}
    }
    async function applyHunk(hunk,action){const path=hunkView.dataset.path,staged=hunkView.dataset.staged==='true',expectedHash=hunkView.dataset.hash;if(action==='revert'&&!window.confirm(`이 변경 조각을 되돌릴까요?\n\n${path}\n${(hunk.preview||[]).join('')}`))return;try{await invoke('git:patch',{path,staged,hunkIndex:hunk.index,expectedHash,action,...(action==='revert'?{confirmed:true}:{})});await refresh();await showChanges(path,staged);}catch(error){status.textContent=error?.message||String(error);}}
    function openFeedback(path,line,row){for(const open of row.parentNode.querySelectorAll('.git-dev-feedback'))open.remove();const form=doc.createElement('form');form.className='git-dev-feedback';const label=el('label','',`검토 메모 · ${line.side==='old'?'삭제 전':'현재'} ${line.line}행`),note=doc.createElement('textarea');note.rows=2;note.maxLength=4000;note.required=true;note.placeholder='이 줄에 대한 의견을 입력하세요';note.setAttribute('aria-label','선택한 줄의 검토 메모');const submit=doc.createElement('button');submit.type='submit';submit.className='secondary-button';submit.textContent='요청에 추가';label.append(note);form.append(label,submit);form.addEventListener('submit',event=>{event.preventDefault();if(!note.value.trim())return;addFeedback(path,line,note.value.trim());form.remove();});row.append(form);note.focus();}
    function addFeedback(path,line,note){const side=line.side==='old'?'삭제 전':'현재',prompt=`\n\n코드 검토 메모 — ${path}:${line.line} (${side} 줄)\n선택한 코드: ${line.text}\n의견: ${note}`;const product=window.MydexProduct,composer=byId('prompt'),draft=composer?.value||'';if(product?.setPrompt)product.setPrompt(draft+prompt);else if(composer){composer.value=draft+prompt;composer.dispatchEvent(new Event('input',{bubbles:true}));composer.focus();}status.textContent='선택한 파일·줄과 메모를 기존 요청에 추가했습니다.';}
    async function createWorktree(){let result;try{result=await invoke('git:worktree:create',{branch:branch.value});}catch(error){status.textContent=error?.message||String(error);return;}window.dispatchEvent(new CustomEvent('mydex:worktree-created',{detail:result}));status.textContent=`${result.branch} worktree 만들기 완료 · ${result.workspace}`;
      try{if(!window.MydexProduct?.selectWorkspace)throw Error('새 프로젝트 전환 도구가 없습니다.');await window.MydexProduct.selectWorkspace(result.workspace);const prompt=`${result.branch} 브랜치의 새 worktree ${result.workspace}에서 작업을 이어가 주세요.`,composer=byId('prompt'),draft=composer?.value||'';if(window.MydexProduct?.setPrompt)window.MydexProduct.setPrompt(`${draft}${draft.trim()?'\n\n':''}${prompt}`);else if(composer){composer.value=`${draft}${draft.trim()?'\n\n':''}${prompt}`;composer.dispatchEvent(new Event('input',{bubbles:true}));}if(setupOptin.checked){const env=await invoke('project:environment');if(env.available&&env.setupAction){const threadId=await window.MydexProduct.ensureChat();if(!window.confirm(`저장소가 정의한 setup 명령을 새 worktree에서 실행할까요?\n\n${env.setupAction.title}\n\n${env.setupAction.command}`)){status.textContent='worktree는 만들었습니다. setup 명령은 실행하지 않았습니다.';return;}await invoke('project:environment:run',{actionId:env.setupAction.id,confirmed:true,threadId,expectedHash:env.hash});status.textContent='worktree를 만들고 확인한 setup 명령을 실행했습니다.';}else status.textContent='worktree는 만들었습니다. 저장소가 명시한 setup 작업이 없습니다.';}await refresh();}
      catch(error){status.textContent=`worktree는 만들었습니다 (${result.workspace}). 프로젝트 전환 또는 setup 실행을 마치지 못했습니다: ${error?.message||String(error)}. 프로젝트를 선택한 뒤 아래에서 setup을 다시 시도하세요.`;}}
    async function moveConversation(){const product=window.MydexProduct,threadId=product?.getThreadId?.(),target=worktreeSelect.value;if(!threadId){status.textContent='옮길 대화를 먼저 선택하세요.';return;}if(!target||target===product?.getWorkspace?.()){status.textContent='다른 worktree를 선택하세요.';return;}try{const preview=await invoke('git:handoff:preview'),files=(preview.files||[]).map(file=>`${file.status} ${file.path}`).join('\n')||'변경 파일 없음';if(!window.confirm(`현재 대화와 다음 파일을 선택한 worktree로 이동할까요?\n\n${target}\n\n${files}\n\n대상 브랜치의 기준 파일이 다르면 충돌을 막기 위해 중단합니다.`))return;const result=await invoke('git:handoff',{threadId,destination:target,expectedStatusHash:preview.snapshotHash});window.dispatchEvent(new CustomEvent('mydex:chat-worktree-handoff',{detail:result}));if(product?.openChat)await product.openChat(threadId);await refresh();status.textContent=`${result.changes.length}개 변경과 대화를 옮겼습니다.`+(result.recoveryPath?' 복구 백업: '+result.recoveryPath:'');}catch(error){status.textContent=error?.message||String(error);}}
    commitForm.addEventListener('submit',async event=>{event.preventDefault();if(!message.value.trim())return;try{const result=await invoke('git:changes',{staged:true});if(!result.diff){status.textContent='커밋할 스테이징 변경이 없습니다.';return;}if(!window.confirm(`다음 스테이징 변경을 커밋할까요?\n\n${message.value.trim()}\n\n${result.diff.slice(0,3000)}`))return;await invoke('git:commit',{message:message.value,expectedHash:result.hash});message.value='';await refresh();}catch(error){status.textContent=error?.message||String(error);}});
    async function renderEnvironment(){envArea.replaceChildren();try{const result=await invoke('project:environment');if(!result.available){envArea.append(el('p','field-help','저장소에 .mydex/environment.json이 없습니다.'));return;}envArea.append(el('h4','', '저장소에서 제공한 환경 작업'));for(const action of result.actions||[]){const card=el('div','git-development-action'),title=el('strong','',action.title),run=button('명령 검토 후 실행',async()=>{try{if(!window.confirm(`이 저장소가 정의한 명령을 현재 worktree에서 실행할까요?\n\n${action.title}\n\n${action.command}`))return;const threadId=window.MydexProduct?.getThreadId?.();if(!threadId)throw Error('환경 작업을 실행할 대화를 먼저 선택하세요.');await invoke('project:environment:run',{actionId:action.id,confirmed:true,threadId,expectedHash:result.hash});status.textContent='환경 명령 실행을 시작했습니다.';}catch(error){status.textContent=error?.message||String(error);}});card.append(title,run);envArea.append(card);}}catch(error){envArea.append(el('p','field-help',error?.message||String(error)));}}
    let shownWorkspace;
    function refreshVisible(){
      const workspace=window.MydexProduct?.getWorkspace();
      if(!git.hidden && !byId('workbench-panel')?.hidden && workspace && workspace!==shownWorkspace){shownWorkspace=workspace;hunkView.replaceChildren();refresh();}
    }
    if(typeof MutationObserver==='function'){
      const observer=new MutationObserver(refreshVisible);observer.observe(git,{attributes:true,attributeFilter:['hidden']});
      if(byId('workbench-panel'))observer.observe(byId('workbench-panel'),{attributes:true,attributeFilter:['hidden']});
    }
    window.addEventListener('mydex-context',refreshVisible);
    byId('workbench-refresh')?.addEventListener('click',()=>{if(!git.hidden)refresh();});
    refreshVisible();panel.addEventListener('mydex:refresh',refresh);
  }
  if(doc.readyState==='loading')doc.addEventListener('DOMContentLoaded',mount,{once:true});else mount();
  window.MydexProjectDevelopment=Object.freeze({refresh:()=>byId('git-development-panel')?.dispatchEvent(new Event('mydex:refresh'))});
})();
