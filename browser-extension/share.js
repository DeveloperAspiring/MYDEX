'use strict';
const $ = id => document.getElementById(id);
const params = new URLSearchParams(location.hash.slice(1));
const target = {tabId:Number(params.get('tab'))};
const site = params.get('origin');
$('site').textContent = site;
let session = null, pending = null, nextPoll, result = null, deciding = false;

// Runs only in the top frame's isolated extension world. References never leave this document.
function inspectPage(site, action) {
  if (location.origin !== site) throw Error('사이트가 바뀌었습니다. 새로 연결하세요.');
  const fields = 'input[type="text"],input:not([type]),input[type="search"],textarea';
  const buttons = 'button,a[href],[role="button"],input[type="submit"]';
  const visible = el => el.isConnected && el.getClientRects().length && !el.closest('[hidden],[inert],[aria-hidden="true"]') &&
    (el.checkVisibility?.({checkOpacity:true,checkVisibilityCSS:true}) ?? true);
  const sensitive = el => el.matches('[autocomplete*="password"],[autocomplete="one-time-code"],[autocomplete^="cc-"]');
  const label = el => (el.getAttribute('aria-label') || el.labels?.[0]?.innerText || el.innerText ||
    el.getAttribute('placeholder') || el.getAttribute('title') || el.tagName).trim().slice(0, 100);
  const state = globalThis.mydexTabControls ??= {prefix:crypto.getRandomValues(new Uint32Array(2)).reduce((s,n)=>s+n.toString(16).padStart(8,'0'),''),
    next:0, ids:new WeakMap(), controls:new Map()};
  if (action) {
    const el = state.controls.get(action.selector);
    if (!el || !visible(el) || el.disabled || sensitive(el) || label(el) !== action.label) throw Error('항목이 바뀌었습니다.');
    if (action.kind === 'click' && el.matches(buttons)) el.click();
    else if (action.kind === 'fill' && el.matches(fields) && !el.readOnly) {
      const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
      Object.getOwnPropertyDescriptor(proto,'value').set.call(el,action.text);
      el.dispatchEvent(new Event('input',{bubbles:true}));el.dispatchEvent(new Event('change',{bubbles:true}));
    } else throw Error('지원하지 않는 항목입니다.');
    return {performed:true};
  }
  const controls = [];
  state.controls.clear();
  for (const el of document.querySelectorAll(buttons + ',' + fields)) {
    if (controls.length === 60) break;
    if (!visible(el) || el.disabled || sensitive(el)) continue;
    if (!state.ids.has(el)) state.ids.set(el,'shared-' + state.prefix + '-' + (++state.next));
    const selector = state.ids.get(el);
    state.controls.set(selector,el);
    controls.push({selector,kind:el.matches(fields)?'fill':'click',label:label(el)});
  }
  const walker = document.createTreeWalker(document.body || document.documentElement,NodeFilter.SHOW_TEXT);
  let text = '', scanned = 0;
  while (walker.nextNode() && text.length < 6000 && ++scanned < 12000) {
    const node = walker.currentNode, el = node.parentElement, part = node.nodeValue.trim();
    if (part && el && !el.closest('script,style,noscript,input,textarea,select,[contenteditable]') && visible(el)) text += part + '\n';
  }
  return {title:document.title,url:location.origin + location.pathname,text:text.slice(0,6000),controls};
}

async function page(action) {
  const [frame] = await chrome.scripting.executeScript({target, func:inspectPage, args:[site,action || null]});
  if (!frame?.result) throw Error('원본 탭이 닫혔거나 다른 사이트로 이동했습니다.');
  return frame.result;
}
async function send(s, msg) {
  const response = await fetch(s.url,{method:'POST',headers:{'content-type':'application/json',authorization:'Bearer ' + s.token},
    body:JSON.stringify(msg),credentials:'omit',redirect:'error',cache:'no-store',signal:AbortSignal.timeout(5000)});
  if (!response.ok) throw Error('Mydex 연결이 만료되었거나 작업이 변경되었습니다.');
  return response.json();
}
function finish(message) {
  clearTimeout(nextPoll);
  const old = session;
  session = pending = result = null;
  if (old) send(old,{type:'disconnect'}).catch(()=>{});
  $('status').textContent=message;$('request').hidden=$('stop').hidden=true;$('connect').hidden=false;
}
async function sync(s) {
  if (s !== session || deciding) return;
  try {
    const completed = result;
    const reply = await send(s,{type:'sync',page:await page(),result:completed});
    if (s !== session || deciding) return;
    if (result === completed) result=null;
    pending=reply.proposal;
    $('request').hidden=!pending;
    $('details').textContent=pending ? (pending.kind==='click'?'클릭':'입력') + ' · ' + pending.label +
      (pending.kind==='fill'?'\n'+pending.text:'') : '';
    $('status').textContent='선택한 탭을 공유 중입니다.';
    clearTimeout(nextPoll);nextPoll=setTimeout(()=>sync(s),1200);
  } catch(error) {if(s===session)finish(error.message);}
}
$('connect').onsubmit=async event=>{
  event.preventDefault();if(session)return;
  const code=$('code').value.trim().match(/^(\d{1,5})\.([0-9a-f]{48})$/);
  if(!code||Number(code[1])>65535){$('status').textContent='올바른 연결 코드를 입력하세요.';return;}
  const s={url:'http://127.0.0.1:'+code[1]+'/share',token:code[2]};
  $('code').value='';$('connect').hidden=true;
  try {
    await page();
    const reply=await send(s,{type:'connect',origin:site});s.token=reply.session;
    session=s;$('stop').hidden=false;await sync(s);
  }catch(error){finish(error.message);}
};
async function decide(accept) {
  const s=session,p=pending;
  if(!s||!p||deciding)return;
  deciding=true;pending=null;clearTimeout(nextPoll);$('request').hidden=true;
  let status='declined';
  if(accept){
    status='uncertain';
    try{await send(s,{type:'claim',id:p.id});if(s===session && (await page(p)).performed)status='performed';}catch{}
  }
  deciding=false;
  if(s===session){result={id:p.id,status};await sync(s);}
}
$('accept').onclick=()=>decide(true);$('decline').onclick=()=>decide(false);
$('stop').onclick=()=>finish('탭 공유를 종료했습니다.');
window.addEventListener('pagehide',()=>finish('탭 공유를 종료했습니다.'));
