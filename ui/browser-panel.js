'use strict';

(() => {
  const $ = id => document.getElementById(id);
  const ui = {
    panel:$('browser-panel'), toggle:$('browser-tab'), host:$('browser-panel-host'),
    form:$('browser-address-form'), address:$('browser-address'), title:$('browser-page-title'),
    back:$('browser-back'), forward:$('browser-forward'), reload:$('browser-reload'), stop:$('browser-stop'),
    hide:$('browser-panel-hide'), resizer:$('browser-panel-resizer'), status:$('browser-panel-status'),
    empty:$('browser-panel-empty'), hint:$('browser-panel-width-hint'), workspace:document.querySelector?.('.workspace-content'),
    tabs:$('browser-tabs'), add:$('browser-tab-new'),
    manualStart:$('browser-manual-start'), agentResume:$('browser-agent-resume'), pairStart:$('browser-pair-start'), pairStop:$('browser-pair-stop'),
    sharedStatus:$('browser-shared-status'), pairPanel:$('browser-pair-code-panel'), pairCode:$('browser-pair-code'), pairCopy:$('browser-pair-copy'), pairExpiry:$('browser-pair-expiry'),
  };
  if(!ui.panel||!ui.toggle||!ui.host)return;
  const api=window.mydex;
  const storage={get(key,fallback){try{return localStorage.getItem(key)??fallback;}catch{return fallback;}},set(key,value){try{localStorage.setItem(key,String(value));}catch{}}};
  const savedWidth=Number(storage.get('mydex.browserPanel.width','480'));
  const state={visible:false,open:false,loading:false,pending:false,stopping:false,addressDirty:false,url:'',title:'',canGoBack:false,canGoForward:false,width:Number.isFinite(savedWidth)?savedWidth:480,resizing:false,layoutKey:null,layoutTimer:null,layoutRevision:0,destroyed:false};
  Object.assign(state,{tabs:[],activeTabId:null,maxTabs:8,revision:-1,tabNodes:new Map(),tabSerial:0,navigation:new Map(),stops:new Set(),interaction:0,pendingTabReveal:false});
  Object.assign(state,{manual:false,shared:{paired:false,waiting:false},pairCode:'',pairExpiry:0,pairTimer:null,pairBusy:false});
  const invoke=async(method,params={})=>{if(!api?.invoke)throw Error('앱 연결을 사용할 수 없습니다.');return api.invoke(method,params);};
  const notice=(message,tone='neutral')=>{ui.status.textContent=message;ui.status.dataset.tone=tone;};
  function clearPairCode(){clearTimeout(state.pairTimer);state.pairTimer=null;state.pairCode='';state.pairExpiry=0;ui.pairCode.value='';ui.pairPanel.hidden=true;ui.pairExpiry.textContent='';}
  function renderControls(){
    ui.manualStart.hidden=state.manual;ui.agentResume.hidden=!state.manual;
    ui.manualStart.disabled=state.pairBusy;ui.agentResume.disabled=state.pairBusy;
    ui.pairStart.hidden=state.shared.paired||state.shared.waiting;ui.pairStart.disabled=state.pairBusy;
    ui.pairStop.hidden=!state.shared.paired&&!state.shared.waiting;ui.pairStop.disabled=state.pairBusy;
    ui.sharedStatus.textContent=state.manual?'직접 조작 중입니다. 에이전트 작업은 일시 중지됩니다.':state.shared.paired?'외부 탭이 연결되었습니다. 동작마다 브라우저 확장에서 직접 승인해야 합니다.':state.shared.waiting?'연결 코드 입력을 기다리는 중입니다.':'에이전트가 브라우저를 조작합니다.';
    ui.pairPanel.hidden=!state.pairCode||state.shared.paired||Date.now()>=state.pairExpiry;
    if(!ui.pairPanel.hidden){const left=Math.max(0,Math.ceil((state.pairExpiry-Date.now())/1000));ui.pairExpiry.textContent=`이 코드는 ${left}초 뒤 만료됩니다. 외부 탭의 Mydex 확장 프로그램 창에 입력하세요.`;}
  }
  const errorMessage=error=>error?.message||String(error||'페이지를 열지 못했습니다.');
  const pageError=result=>{
    const code=typeof result.error==='string'?result.error:result.error?.code;
    if(code==='BROWSER_LOAD_FAILED')return '페이지를 불러오지 못했습니다'+(Number.isInteger(result.loadFailure?.code)?` (네트워크 오류 ${result.loadFailure.code})`:'')+'. 주소와 연결 상태를 확인해 주세요.';
    const messages={BROWSER_WRITE_NOT_ALLOWED:'사이트 전송 요청이 차단되었습니다. 이 프로젝트의 쓰기 허용 설정을 확인해 주세요.',WEB_BLOCKED_URL:'허용되지 않은 주소로의 연결을 차단했습니다.',BROWSER_OBSERVATION_LOST:'브라우저 연결이 끊겼습니다. 페이지를 다시 열어 주세요.',BROWSER_PAGE_HTTP_ERROR:'사이트가 HTTP 오류를 반환했습니다. 표시된 페이지를 확인해 주세요.'};
    return messages[code]||(typeof result.error==='string'?result.error:result.error?.message)||'페이지 작업을 완료하지 못했습니다.';
  };
  const setShellFlag=visible=>{$('app-shell')?.setAttribute('data-browser-panel-open',String(visible));};
  function widthLimit(){
    const available=ui.workspace?.getBoundingClientRect?.().width||window.innerWidth||1060;
    return {available,max:Math.max(320,Math.min(880,Math.floor(available-340)))};
  }
  function setWidth(value,persist=false){
    const limits=widthLimit();state.width=Math.max(320,Math.min(limits.max,Math.round(value)));
    ui.panel.style.width=state.width+'px';ui.resizer.setAttribute('aria-valuenow',String(state.width));
    ui.resizer.setAttribute('aria-valuemax',String(limits.max));ui.hint.hidden=limits.available>=700;
    if(persist)storage.set('mydex.browserPanel.width',state.width);
  }
  function modalOpen(){return !!document.querySelector?.('dialog[open]');}
  function render(){
    state.pending=state.loading||(state.navigation.get(state.activeTabId||'')||0)>0;
    state.stopping=state.stops.has(state.activeTabId);
    ui.panel.hidden=!state.visible;ui.resizer.hidden=!state.visible;setShellFlag(state.visible);
    ui.toggle.dataset.active=String(state.visible);ui.toggle.setAttribute('aria-expanded',String(state.visible));ui.toggle.setAttribute('aria-label',state.visible?'브라우저 패널 숨기기':'브라우저 패널 열기');
    ui.back.disabled=state.pending||!state.open||!state.canGoBack;ui.forward.disabled=state.pending||!state.open||!state.canGoForward;
    ui.reload.disabled=state.pending||!state.open||!state.url;ui.reload.hidden=state.loading;ui.stop.hidden=!state.loading;ui.stop.disabled=state.stopping;
    ui.form.querySelector?.('button[type="submit"]')?.toggleAttribute?.('disabled',state.pending);
    ui.title.textContent=state.title||'브라우저';ui.title.title=state.title||'브라우저';
    ui.empty.hidden=state.open&&!!state.url;ui.host.dataset.loading=String(state.loading);ui.host.setAttribute('aria-busy',String(state.loading));
    if(!state.addressDirty&&document.activeElement!==ui.address)ui.address.value=state.url;
    if(state.visible)setWidth(state.width);
    renderTabs();
  }
  function renderTabs(){
    if(!ui.tabs||!ui.add)return;
    const ids=new Set(state.tabs.map(tab=>tab.id));
    for(const [id,node] of state.tabNodes)if(!ids.has(id)){node.wrapper.remove();state.tabNodes.delete(id);}
    for(let index=0;index<state.tabs.length;index++){
      const tab=state.tabs[index];let node=state.tabNodes.get(tab.id);
      if(!node){
        const wrapper=document.createElement('div');wrapper.className='browser-page-tab';wrapper.setAttribute('role','presentation');wrapper.dataset.tabId=tab.id;
        const button=document.createElement('button');button.type='button';button.className='browser-page-tab-select';button.id='browser-page-tab-'+(++state.tabSerial);button.setAttribute('role','tab');button.setAttribute('aria-controls','browser-panel-host');
        const title=document.createElement('span');title.className='browser-page-tab-title';button.append(title);
        const close=document.createElement('button');close.type='button';close.className='browser-page-tab-close';close.textContent='×';
        button.addEventListener('click',()=>run('browser-panel:tab-select',{tabId:tab.id},{focusTab:true}));
        close.addEventListener('click',()=>run('browser-panel:tab-close',{tabId:tab.id},{focusTab:document.activeElement===close}));
        button.addEventListener('keydown',event=>{
          if(!['ArrowLeft','ArrowRight','Home','End','Delete'].includes(event.key))return;
          event.preventDefault();
          const current=state.tabs.findIndex(value=>value.id===tab.id);if(current<0)return;
          if(event.key==='Delete'){run('browser-panel:tab-close',{tabId:tab.id},{focusTab:true});return;}
          const target=event.key==='Home'?0:event.key==='End'?state.tabs.length-1:(current+(event.key==='ArrowRight'?1:-1)+state.tabs.length)%state.tabs.length;
          state.tabNodes.get(state.tabs[target].id)?.button.focus({preventScroll:true});run('browser-panel:tab-select',{tabId:state.tabs[target].id},{focusTab:true});
        });
        wrapper.append(button,close);node={wrapper,button,title,close};state.tabNodes.set(tab.id,node);
      }
      const active=tab.id===state.activeTabId,label=tab.title||tab.url||'새 탭';
      node.title.textContent=label;node.button.title=label;node.button.setAttribute('aria-label',label+(tab.loading?' · 불러오는 중':''));
      node.button.setAttribute('aria-selected',String(active));node.button.tabIndex=active?0:-1;node.wrapper.dataset.active=String(active);node.wrapper.dataset.loading=String(tab.loading===true);node.wrapper.dataset.error=String(!!tab.error);
      node.close.setAttribute('aria-label',label+' 탭 닫기');node.close.title='탭 닫기';node.close.tabIndex=active?0:-1;
      if(ui.tabs.children[index]!==node.wrapper)ui.tabs.insertBefore(node.wrapper,ui.tabs.children[index]||null);
    }
    const active=state.tabNodes.get(state.activeTabId);if(active)ui.host.setAttribute('aria-labelledby',active.button.id);else ui.host.removeAttribute?.('aria-labelledby');
    ui.host.setAttribute('role','tabpanel');
    ui.add.disabled=state.tabs.length>=state.maxTabs;ui.add.title=ui.add.disabled?`탭은 최대 ${state.maxTabs}개입니다. 사용 중인 탭을 닫아 주세요.`:'새 탭';
    revealActiveTab();
  }
  function revealActiveTab(){
    if(!state.pendingTabReveal||!state.visible||modalOpen()||document.visibilityState==='hidden')return;
    const selected=state.tabNodes.get(state.activeTabId);if(state.activeTabId&&!selected)return;
    state.pendingTabReveal=false;
    selected?.wrapper.scrollIntoView?.({block:'nearest',inline:'nearest'});
  }
  function layoutPayload(){
    const blocked=modalOpen()||document.visibilityState==='hidden'||state.resizing||!$('workbench-panel')?.hidden;
    const rect=ui.host.getBoundingClientRect();
    const left=Math.max(0,Math.ceil(rect.left)),top=Math.max(0,Math.ceil(rect.top));
    const right=Math.min(window.innerWidth||rect.right,Math.floor(rect.right)),bottom=Math.min(window.innerHeight||rect.bottom,Math.floor(rect.bottom));
    return {visible:!!(state.visible&&state.open&&state.url&&!blocked&&right>left&&bottom>top),bounds:{x:left,y:top,width:Math.max(0,right-left),height:Math.max(0,bottom-top)}};
  }
  async function flushLayout(){
    clearTimeout(state.layoutTimer);state.layoutTimer=null;if(state.destroyed)return;
    revealActiveTab();
    const payload=layoutPayload(),key=JSON.stringify(payload);if(key===state.layoutKey)return;
    state.layoutKey=key;const revision=++state.layoutRevision;
    try{await invoke('browser-panel:layout',payload);}catch(error){if(revision===state.layoutRevision){state.layoutKey=null;notice(errorMessage(error),'error');}}
  }
  function refreshLayout(immediate=false){
    if(state.destroyed)return;
    clearTimeout(state.layoutTimer);
    if(immediate)return flushLayout();
    state.layoutTimer=setTimeout(flushLayout,35);
  }
  function apply(value){
    const result=value?.state||value||{},wasOpen=state.open;
    if(Number.isSafeInteger(result.revision)&&result.revision>=0){if(result.revision<state.revision)return false;state.revision=result.revision;}
    else if(state.revision>=0)return false;
    const previousTab=state.activeTabId;
    if(Array.isArray(result.tabs)){
      const seen=new Set();state.tabs=result.tabs.slice(0,8).filter(tab=>tab&&typeof tab.id==='string'&&tab.id.length>0&&tab.id.length<=200&&!/[\u0000-\u001f]/.test(tab.id)&&!seen.has(tab.id)&&seen.add(tab.id)).map(tab=>({id:tab.id,title:typeof tab.title==='string'?tab.title.slice(0,1000):'',url:typeof tab.url==='string'?tab.url.slice(0,4096):'',loading:tab.loading===true,error:tab.error}));
      state.activeTabId=typeof result.activeTabId==='string'&&seen.has(result.activeTabId)?result.activeTabId:null;
    }
    if(result.maxTabs===8)state.maxTabs=8;
    for(const key of ['open','loading','canGoBack','canGoForward'])if(typeof result[key]==='boolean')state[key]=result[key];
    if(typeof result.url==='string')state.url=result.url;
    if(typeof result.title==='string')state.title=result.title;
    if(typeof result.manual==='boolean')state.manual=result.manual;
    if(result.shared&&typeof result.shared==='object'){
      state.shared={paired:result.shared.paired===true,waiting:result.shared.waiting===true};
      if(state.shared.paired||(!state.shared.waiting&&state.pairCode))clearPairCode();
    }
    if(previousTab!==state.activeTabId){state.addressDirty=false;ui.address.value=state.url;state.pendingTabReveal=true;}
    if(result.error)notice(pageError(result),'error');
    else notice(state.loading?'페이지를 불러오는 중입니다.':state.tabs.length>=state.maxTabs?'탭은 최대 8개입니다. 새 탭을 열려면 사용 중인 탭을 닫아 주세요.':state.open&&state.url?'에이전트와 같은 페이지를 보고 있습니다.':'주소를 입력해 웹페이지를 여세요.');
    if(!wasOpen&&state.open&&!state.visible)show({focus:false});
    render();renderControls();refreshLayout();return true;
  }
  async function run(method,params={},options={}){
    const tabAction=['browser-panel:tab-new','browser-panel:tab-select','browser-panel:tab-close'].includes(method),stop=method==='browser-panel:stop';
    const target=typeof params.tabId==='string'?params.tabId:state.activeTabId,key=target||'';
    if(!tabAction&&!stop&&state.pending)return;
    if(stop&&state.stops.has(target))return;
    const interaction=++state.interaction;
    if(stop)state.stops.add(target);else if(!tabAction)state.navigation.set(key,(state.navigation.get(key)||0)+1);
    render();
    try{
      const result=await invoke(method,params),applied=apply(result),reply=result?.state||result;
      const sameSelection=reply&&Object.hasOwn(reply,'activeTabId')&&reply.activeTabId===state.activeTabId;
      if((applied||sameSelection)&&interaction===state.interaction){
        if(options.focusAddress){ui.address.focus();ui.address.select?.();}
        else if(options.focusTab){const node=state.tabNodes.get(state.activeTabId);if(node)node.button.focus({preventScroll:true});else ui.add?.focus();}
      }
      return result;
    }catch(error){if(interaction===state.interaction&&(tabAction||!target||target===state.activeTabId))notice(errorMessage(error),'error');}
    finally{if(stop)state.stops.delete(target);else if(!tabAction){const count=(state.navigation.get(key)||1)-1;if(count>0)state.navigation.set(key,count);else state.navigation.delete(key);}render();refreshLayout();}
  }
  function show({focus=true}={}){
    if(!$('workbench-panel')?.hidden)$('workbench-close')?.click();
    state.visible=true;storage.set('mydex.browserPanel.visible','true');render();refreshLayout(true);
    if(focus){ui.address.focus();ui.address.select?.();}
  }
  function hide(){
    state.visible=false;storage.set('mydex.browserPanel.visible','false');render();refreshLayout(true);
    invoke('browser-panel:hide').catch(error=>notice(errorMessage(error),'error'));
  }
  function normalizeAddress(raw){
    let value=String(raw||'').trim();if(!value)throw Error('웹 주소를 입력하세요.');
    if(value.length>4096||/[\u0000-\u0020\u007f]/.test(value))throw Error('웹 주소의 공백과 길이를 확인하세요.');
    if(!/^https?:\/\//i.test(value)){
      const hostPort=/^(?:[a-z0-9.-]+|\[[a-f0-9:]+\]):\d+(?:[/?#]|$)/i.test(value);
      if(/^[a-z][a-z0-9+.-]*:/i.test(value)&&!hostPort)throw Error('http 또는 https 웹 주소를 입력하세요.');
      value='https://'+value;
    }
    let url;try{url=new URL(value);}catch{throw Error('올바른 웹 주소를 입력하세요.');}
    if(!['http:','https:'].includes(url.protocol)||url.username||url.password)throw Error('계정 정보가 없는 http 또는 https 주소만 열 수 있습니다.');
    return url.href;
  }
  ui.toggle.addEventListener('click',()=>state.visible?hide():show());ui.hide.addEventListener('click',hide);
  async function controlAction(method,params={}){state.pairBusy=true;renderControls();try{const result=await invoke('browser-panel:'+method,params);apply(result);return result;}catch(error){notice(errorMessage(error),'error');return null;}finally{state.pairBusy=false;renderControls();}}
  ui.manualStart.addEventListener('click',()=>controlAction('manual',{enabled:true}));
  ui.agentResume.addEventListener('click',()=>controlAction('manual',{enabled:false}));
  ui.pairStart.addEventListener('click',async()=>{
    state.pairBusy=true;renderControls();try{
      const result=await invoke('browser-panel:pair');if(typeof result?.code!=='string'||result.code.length>80)throw Error('연결 코드를 만들지 못했습니다.');
      state.pairCode=result.code;state.pairExpiry=Date.now()+120000;ui.pairCode.value=state.pairCode;ui.pairPanel.hidden=false;renderControls();
      clearTimeout(state.pairTimer);state.pairTimer=setTimeout(()=>{clearPairCode();renderControls();notice('외부 탭 연결 코드가 만료되었습니다. 다시 연결하세요.');},120000);
      await invoke('browser-panel:state').then(apply);
    }catch(error){clearPairCode();notice(errorMessage(error),'error');}finally{state.pairBusy=false;renderControls();}
  });
  ui.pairStop.addEventListener('click',async()=>{clearPairCode();await controlAction('unpair');});
  ui.pairCopy.addEventListener('click',async()=>{try{await navigator.clipboard.writeText(state.pairCode);ui.pairCopy.textContent='복사됨';setTimeout(()=>{ui.pairCopy.textContent='복사';},1200);}catch{ui.pairCode.focus();ui.pairCode.select();notice('연결 코드를 선택했습니다. Ctrl+C로 복사하세요.');}});
  ui.address.addEventListener('input',()=>{state.addressDirty=true;++state.interaction;});
  ui.address.addEventListener('blur',()=>{if(!state.addressDirty)ui.address.value=state.url;});
  ui.form.addEventListener('submit',event=>{
    event.preventDefault();if(state.pending)return;
    if(state.open&&state.url&&!state.addressDirty){run('browser-panel:reload',state.activeTabId?{tabId:state.activeTabId}:{});return;}
    let url;try{url=normalizeAddress(ui.address.value);}catch(error){notice(errorMessage(error),'error');ui.address.focus();return;}
    state.addressDirty=false;ui.address.blur?.();notice('페이지를 여는 중입니다.');run('browser-panel:open',{url,newTab:false,...(state.activeTabId?{tabId:state.activeTabId}:{})});
  });
  for(const [button,method] of [[ui.back,'back'],[ui.forward,'forward'],[ui.reload,'reload'],[ui.stop,'stop']])button.addEventListener('click',()=>{state.addressDirty=false;run('browser-panel:'+method,state.activeTabId?{tabId:state.activeTabId}:{});});
  ui.add?.addEventListener('click',()=>run('browser-panel:tab-new',{}, {focusAddress:true}));
  let drag=null;
  ui.resizer.addEventListener('pointerdown',event=>{
    if(event.button!==0)return;event.preventDefault();drag={x:event.clientX,width:state.width,pointerId:event.pointerId};state.resizing=true;
    ui.resizer.setPointerCapture?.(event.pointerId);document.documentElement.classList.add('browser-panel-resizing');refreshLayout(true);
  });
  ui.resizer.addEventListener('pointermove',event=>{if(!drag||event.pointerId!==drag.pointerId)return;setWidth(drag.width+drag.x-event.clientX);refreshLayout();});
  function finishResize(){if(!drag)return;drag=null;state.resizing=false;document.documentElement.classList.remove('browser-panel-resizing');setWidth(state.width,true);refreshLayout(true);}
  ui.resizer.addEventListener('pointerup',finishResize);ui.resizer.addEventListener('pointercancel',finishResize);ui.resizer.addEventListener('lostpointercapture',finishResize);
  ui.resizer.addEventListener('keydown',event=>{if(!['ArrowLeft','ArrowRight','Home','End'].includes(event.key))return;event.preventDefault();setWidth(event.key==='Home'?320:event.key==='End'?widthLimit().max:state.width+(event.key==='ArrowLeft'?32:-32),true);refreshLayout(true);});
  window.addEventListener('resize',()=>{if(state.visible)setWidth(state.width);refreshLayout();});
  document.addEventListener('visibilitychange',()=>refreshLayout(true));
  document.addEventListener('keydown',event=>{if((event.ctrlKey||event.metaKey)&&event.key.toLowerCase()==='l'&&state.visible&&!modalOpen()){event.preventDefault();ui.address.focus();ui.address.select?.();}});
  const unsubscribe=api?.onEvent?.(event=>{if(event?.type==='browser-panel-state')apply(event);if(event?.type==='browser-panel-focus-address'){show();}});
  const resizeObserver=typeof ResizeObserver==='function'?new ResizeObserver(()=>refreshLayout()):null;resizeObserver?.observe(ui.host);
  const observer=typeof MutationObserver==='function'?new MutationObserver(records=>{
    if(records.some(r=>r.target===$('workbench-panel')&&!$('workbench-panel').hidden)&&state.visible)hide();
    if(state.visible&&records.some(r=>r.target===document.documentElement||r.target===$('app-shell')))setWidth(state.width);
    refreshLayout(true);
  }):null;
  for(const dialog of document.querySelectorAll?.('dialog')||[])observer?.observe(dialog,{attributes:true,attributeFilter:['open']});
  if($('workbench-panel'))observer?.observe($('workbench-panel'),{attributes:true,attributeFilter:['hidden']});
  observer?.observe(document.documentElement,{attributes:true,attributeFilter:['data-appearance','style']});
  if($('app-shell'))observer?.observe($('app-shell'),{attributes:true,attributeFilter:['data-sidebar-collapsed']});
  window.MydexBrowserPanel=Object.freeze({show,hide,refreshLayout,isVisible:()=>state.visible,apply});
  render();if(storage.get('mydex.browserPanel.visible','false')==='true')show({focus:false});
  invoke('browser-panel:state').then(apply).catch(error=>notice(errorMessage(error),'error'));
  window.addEventListener('beforeunload',()=>{state.destroyed=true;clearTimeout(state.layoutTimer);clearTimeout(state.pairTimer);resizeObserver?.disconnect();observer?.disconnect();if(typeof unsubscribe==='function')unsubscribe();},{once:true});
})();
