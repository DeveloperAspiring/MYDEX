'use strict';

(() => {
  const $=id=>document.getElementById(id),api=window.mydex,local=window.MydexLocal,product=window.MydexProduct;
  const screen=$('pty-screen'),open=$('pty-open'),close=$('pty-close'),attach=$('pty-attach-output'),status=$('pty-status');
  if(!screen||!api?.invoke||!window.Terminal)return;
  const decoder=new TextDecoder(),encoder=new TextEncoder();
  let terminal=null,observer=null,disposeData=null,threadId=null,projectId=null,sessionId=null,sequence=0,active=false,busy=false,request=0,lastOutput='';
  const message=error=>error?.message||String(error||'터미널 작업을 완료하지 못했습니다.');
  function setStatus(value,tone='neutral'){status.textContent=value;status.dataset.tone=tone;}
  function emitBusy(){window.dispatchEvent(new CustomEvent('mydex-pty-status',{detail:{threadId,active:active||busy}}));}
  function current(){const ctx=local?.context?.()??{};return {threadId:ctx.threadId??product?.getThreadId?.()??null,projectId:ctx.projectId??product?.getProjectId?.()??null,busy:!!ctx.busy};}
  function decode(encoded){try{const bytes=Uint8Array.from(atob(encoded||''),char=>char.charCodeAt(0));return decoder.decode(bytes);}catch{return '';}}
  function decodeBytes(encoded){try{return Uint8Array.from(atob(encoded||''),char=>char.charCodeAt(0));}catch{return new Uint8Array();}}
  function createTerminal(){
    if(terminal)return terminal;
    terminal=new window.Terminal({cols:80,rows:24,convertEol:true,cursorBlink:true,scrollback:2500,theme:{background:'#080a0c',foreground:'#d6d6d6',cursor:'#e5e5e5',selectionBackground:'#505c6b'}});terminal.open(screen);
    disposeData=terminal.onData(data=>{if(!active||!threadId)return;api.invoke('pty:write',{threadId,data}).catch(error=>setStatus(message(error),'error'));});
    observer=new ResizeObserver(()=>fit());observer.observe(screen);return terminal;
  }
  function fit(){
    if(!terminal)return;const rect=screen.getBoundingClientRect();if(rect.width<40||rect.height<60)return;
    const canvas=document.createElement('canvas'),ctx=canvas.getContext('2d');if(ctx)ctx.font='13px Consolas, "Courier New", monospace';
    const cellWidth=ctx?Math.max(6,ctx.measureText('W').width):8,cellHeight=17,cols=Math.max(10,Math.min(500,Math.floor((rect.width-18)/cellWidth))),rows=Math.max(2,Math.min(200,Math.floor((rect.height-18)/cellHeight)));
    if(terminal.cols!==cols||terminal.rows!==rows){terminal.resize(cols,rows);if(active&&threadId)api.invoke('pty:resize',{threadId,cols,rows}).catch(()=>{});}
  }
  function clearTerminal(){if(terminal){terminal.reset();terminal.clear();}lastOutput='';}
  function applySnapshot(value){
    if(!value||value.threadId!==threadId){active=false;sessionId=null;sequence=0;clearTerminal();setStatus('이 대화에 연결된 터미널이 없습니다.');sync();return;}
    sessionId=value.id;sequence=Number(value.sequence)||0;active=value.active===true;clearTerminal();lastOutput=decode(value.output);if(lastOutput)terminal?.write(lastOutput);
    setStatus(active?'터미널이 이 대화에 연결되었습니다.':'터미널이 종료되었습니다.');sync();emitBusy();
  }
  function sync(){open.disabled=busy||!threadId||current().busy;close.disabled=busy||!active;attach.disabled=busy||!threadId||!lastOutput;screen.dataset.active=String(active);}
  async function attachCurrent(){
    const ctx=current(),myRequest=++request;threadId=ctx.threadId;projectId=ctx.projectId;
    if(!threadId){active=false;sessionId=null;clearTerminal();setStatus('터미널을 열려면 대화를 선택하세요.');sync();emitBusy();return null;}
    createTerminal();fit();sync();
    try{const snapshot=await api.invoke('pty:get',{threadId});if(myRequest!==request)return null;if(snapshot?.active)applySnapshot(snapshot);else{active=false;sessionId=snapshot?.id??null;sequence=Number(snapshot?.sequence)||0;clearTerminal();lastOutput=decode(snapshot?.output);if(lastOutput)terminal?.write(lastOutput);setStatus('이 대화의 터미널이 종료되었습니다. 열기를 눌러 새 세션을 시작하세요.');sync();emitBusy();}return snapshot;}
    catch(error){if(myRequest===request){active=false;sessionId=null;clearTerminal();setStatus(message(error),'error');sync();emitBusy();}return null;}
  }
  async function openTerminal(){
    const ctx=current();if(ctx.busy){setStatus('진행 중인 모델 작업이 끝난 뒤 터미널을 여세요.','error');return;}
    if(!ctx.threadId){if(!ctx.projectId||typeof product?.ensureChat!=='function'){setStatus('터미널을 열려면 프로젝트 대화를 시작하세요.','error');return;}try{await product.ensureChat();}catch(error){setStatus(message(error),'error');return;}const fresh=current();ctx.threadId=fresh.threadId;ctx.projectId=fresh.projectId;}
    threadId=ctx.threadId;projectId=ctx.projectId;createTerminal();fit();busy=true;sync();emitBusy();
    try{const snapshot=await api.invoke('pty:open',{threadId,cols:terminal.cols,rows:terminal.rows});applySnapshot(snapshot);terminal.focus();}
    catch(error){setStatus(message(error),'error');}finally{busy=false;sync();emitBusy();}
  }
  async function closeTerminal(){if(!threadId||!active)return;busy=true;sync();try{await api.invoke('pty:close',{threadId});setStatus('터미널 종료를 요청했습니다.');}catch(error){setStatus(message(error),'error');}finally{busy=false;sync();}}
  async function attachOutput(){
    if(!threadId||!product?.setPrompt)return;
    try{const snapshot=await api.invoke('pty:get',{threadId});const output=decode(snapshot?.output);if(!output){setStatus('붙일 터미널 출력이 없습니다.');return;}const prefix=product.getPrompt?.()||'',block='[사용자가 선택한 터미널 출력]\n'+output.slice(-32000)+'\n[/터미널 출력]';product.setPrompt(prefix?prefix+'\n\n'+block:block);setStatus('최근 터미널 출력을 입력창에 붙였습니다. 전송 전에 확인하세요.');}
    catch(error){setStatus(message(error),'error');}
  }
  function onEvent(event){
    if(!event||event.threadId!==threadId)return;
    if(event.type==='pty-output'&&event.id===sessionId){const next=Number(event.sequence)||0;if(next<=sequence)return;if(next!==sequence+1){attachCurrent();return;}sequence=next;const bytes=decodeBytes(event.delta);if(bytes.length){terminal?.write(bytes);lastOutput+=decoder.decode(bytes,{stream:true});if(lastOutput.length>262144)lastOutput=lastOutput.slice(-262144);}active=true;setStatus('터미널 사용 중');sync();emitBusy();}
    else if(event.type==='pty-exit'&&event.id===sessionId){active=false;setStatus(event.error?`터미널 오류: ${event.error}`:`터미널 종료 · 코드 ${event.exitCode??'알 수 없음'}`,event.error?'error':'neutral');sync();emitBusy();}
  }
  open.addEventListener('click',openTerminal);close.addEventListener('click',closeTerminal);attach.addEventListener('click',attachOutput);
  const unsubscribe=api.onEvent?.(onEvent);window.addEventListener('mydex-context',event=>{
    const next=event.detail??{},nextThread=next.threadId??null,nextProject=next.projectId??null,previousThread=threadId,previousProject=projectId,wasActive=active;
    if(nextThread===threadId&&nextProject===projectId){sync();return;}
    if(wasActive&&previousThread&&previousProject===nextProject)api.invoke('pty:close',{threadId:previousThread}).catch(()=>{});
    request++;threadId=nextThread;projectId=nextProject;active=false;sessionId=null;sequence=0;clearTerminal();setStatus(threadId?'선택한 대화의 터미널을 확인하는 중입니다.':'터미널을 열려면 대화를 선택하세요.');sync();emitBusy();
    if(threadId&&document.getElementById('terminal-view')&&!document.getElementById('terminal-view').hidden)attachCurrent();
  });
  window.addEventListener('mydex-pty-refresh',attachCurrent);window.addEventListener('beforeunload',()=>{request++;observer?.disconnect();disposeData?.dispose?.();terminal?.dispose();if(typeof unsubscribe==='function')unsubscribe();},{once:true});
  window.MydexInteractiveTerminal=Object.freeze({attachCurrent,open:openTerminal,close:closeTerminal,terminal:()=>terminal,context:()=>({threadId,projectId,active,sequence})});
  const ctx=current();threadId=ctx.threadId;projectId=ctx.projectId;sync();
})();
