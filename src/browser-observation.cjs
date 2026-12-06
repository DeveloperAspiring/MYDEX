'use strict';
const fail=(code,message,details)=>Object.assign(Error(message),{code,...(details?{details}:{})});
function validateBrowserReadOptions(value={}){
  if(!value||typeof value!=='object'||Array.isArray(value)||Object.keys(value).some(key=>!['query','scope','offset','limit','linksOnly'].includes(key)))throw fail('WEB_INVALID_ARGS','Invalid browser read options.');
  const query=value.query===undefined?'':value.query,scope=value.scope===undefined?'body':value.scope,offset=value.offset===undefined?0:value.offset,limit=value.limit===undefined?30:value.limit,linksOnly=value.linksOnly===undefined?false:value.linksOnly;
  if(typeof query!=='string'||query.length>200||/[\u0000-\u001f\u007f]/.test(query)||typeof scope!=='string'||!scope||scope.length>512||/[\u0000-\u001f\u007f]/.test(scope)||/^(?:css|xpath|text|role|id|data-testid)=|>>|:has-text\(|:text\(/i.test(scope)||!Number.isInteger(offset)||offset<0||offset>10000||!Number.isInteger(limit)||limit<1||limit>100||typeof linksOnly!=='boolean')throw fail('WEB_INVALID_ARGS','Browser read filters exceed their bounds or are not literal CSS/text values.');
  return {query,scope,offset,limit,linksOnly};
}

// This function is serialized into Chromium. Keep all dependencies local and
// return typed data errors: custom Error fields do not survive evaluate().
function observeBrowserDocument(body,options){
  const document=body.ownerDocument,win=document.defaultView,MAX_NODES=20000,MAX_CONTROLS=10000,MAX_DEPTH=64;
  const bound=(value,max)=>{const text=String(value??'');return text.length>max?text.slice(0,max).replace(/[\uD800-\uDBFF]$/,''):text;};
  let roots;try{roots=document.querySelectorAll(options.scope);}catch{return {observationError:{code:'BROWSER_SCOPE_INVALID',matches:0}};}
  if(roots.length!==1)return {observationError:{code:roots.length?'BROWSER_SCOPE_AMBIGUOUS':'BROWSER_SCOPE_NOT_FOUND',matches:Math.min(1000000,roots.length)}};
  const root=roots[0],query=options.query.toLocaleLowerCase(),page=[],controls=[];let scannedElements=0,scannedControls=0,total=0,scanTruncated=false,selectorOmissions=0;
  const shown=element=>{const rect=element.getBoundingClientRect(),style=win.getComputedStyle(element);return rect.width>0&&rect.height>0&&style.display!=='none'&&!['hidden','collapse'].includes(style.visibility)&&Number(style.opacity)!==0&&(!element.checkVisibility||element.checkVisibility({checkOpacity:true,checkVisibilityCSS:true}));};
  const label=element=>String(element.innerText||element.getAttribute('aria-label')||element.getAttribute('title')||element.getAttribute('placeholder')||element.getAttribute('name')||element.querySelector('img[alt]')?.getAttribute('alt')||'');
  const walker=document.createTreeWalker(root,win.NodeFilter.SHOW_ELEMENT);let current=root;
  while(current){
    if(scannedElements>=MAX_NODES){scanTruncated=true;break;}scannedElements++;
    const tag=current.tagName?.toLowerCase();
    if(['a','button','input','select','textarea'].includes(tag)){
      if(scannedControls>=MAX_CONTROLS){scanTruncated=true;break;}scannedControls++;
      if((!options.linksOnly||tag==='a')&&shown(current)){
        const text=label(current),href=tag==='a'?String(current.href||''):'';
        if(!query||text.toLocaleLowerCase().includes(query)||href.toLocaleLowerCase().includes(query)){
          const index=total++;if(index>=options.offset&&page.length<options.limit)page.push({element:current,index,text,href});
        }
      }
    }
    current=walker.nextNode();
  }
  const cssString=value=>'"'+String(value).replace(/\\/g,'\\\\').replace(/"/g,'\\"').replace(/[\r\n\f\u0000]/g,char=>'\\'+char.charCodeAt(0).toString(16)+' ')+'"';
  const idSelector=element=>element.id?(win.CSS?.escape?'#'+win.CSS.escape(element.id):'[id='+cssString(element.id)+']'):'';
  function selector(element){
    let checks=0;const unique=expression=>{if(!expression||expression.length>512||++checks>12)return false;try{const matches=document.querySelectorAll(expression);return matches.length===1&&matches[0]===element;}catch{return false;}};
    const id=idSelector(element);if(unique(id))return id;
    const tag=element.tagName.toLowerCase();if(unique(tag))return tag;
    for(const name of ['data-testid','name','aria-label','href']){const value=element.getAttribute(name);if(value&&value.length<=400){const expression=tag+'['+name+'='+cssString(value)+']';if(unique(expression))return expression;}}
    let node=element,pieces=[],depth=0;
    while(node&&node.nodeType===1&&depth++<MAX_DEPTH){
      const id=idSelector(node);if(id&&checks<10){const candidate=[id,...pieces].join(' > ');if(unique(candidate))return candidate;}
      const tag=node.tagName.toLowerCase();let before=0,after=0,steps=0;
      for(let sibling=node.previousElementSibling;sibling;sibling=sibling.previousElementSibling){if(++steps>MAX_NODES)return null;if(sibling.tagName===node.tagName)before++;}
      for(let sibling=node.nextElementSibling;sibling;sibling=sibling.nextElementSibling){if(++steps>MAX_NODES)return null;if(sibling.tagName===node.tagName)after++;}
      pieces.unshift(tag+(before||after?':nth-of-type('+(before+1)+')':''));
      if(pieces.join(' > ').length>512)return null;
      if(node===document.documentElement){const expression=pieces.join(' > ');return unique(expression)?expression:null;}
      node=node.parentElement;
    }
    return null;
  }
  for(const entry of page){
    const element=entry.element,css=selector(element);if(!css){selectorOmissions++;continue;}
    const tag=element.tagName.toLowerCase(),type=String(element.type||'');
    controls.push({index:entry.index,selector:css,tag,text:bound(entry.text,120),...(entry.text.length>120?{textTruncated:true}:{}),...(type?{type}:{}),...(tag==='a'&&/^https?:/.test(entry.href)?{href:bound(entry.href,2048),...(entry.href.length>2048?{hrefTruncated:true}:{})}:{}),...('value'in element&&!['password','file','hidden'].includes(type)?{value:bound(element.value,120)}:{}),...(element.disabled||element.matches(':disabled')||element.getAttribute('aria-disabled')==='true'?{disabled:true}:{}),...(element.readOnly?{readOnly:true}:{})});
  }
  const images={total:0,loaded:0,pending:0,failed:0,empty:0,scanned:0,scanTruncated:false,viewport:{total:0,loaded:0,pending:0,failed:0,empty:0},samples:[]},imageNodes=document.images||[];
  for(let i=0;i<imageNodes.length;i++){
    if(images.scanned>=MAX_NODES){images.scanTruncated=true;break;}images.scanned++;const image=imageNodes[i];if(root!==body&&!root.contains(image))continue;images.total++;
    const src=String(image.currentSrc||image.getAttribute('src')||''),state=!src?'empty':!image.complete?'pending':image.naturalWidth>0?'loaded':'failed';images[state]++;
    const r=image.getBoundingClientRect(),s=win.getComputedStyle(image),visible=r.width>0&&r.height>0&&r.bottom>0&&r.right>0&&r.top<win.innerHeight&&r.left<win.innerWidth&&s.display!=='none'&&!['hidden','collapse'].includes(s.visibility)&&Number(s.opacity)!==0&&(!image.checkVisibility||image.checkVisibility({checkOpacity:true,checkVisibilityCSS:true}));
    if(visible){images.viewport.total++;images.viewport[state]++;}
    if(images.samples.length<8&&(visible||state==='failed')){let source='';try{const u=new URL(src,document.baseURI);source=/^https?:$/.test(u.protocol)?u.origin+u.pathname:u.protocol;}catch{}images.samples.push({state,visible,width:Number(image.naturalWidth)||0,height:Number(image.naturalHeight)||0,source:bound(source,350)});}
  }
  const fullText=String(root.innerText||''),bodyText=root===body?fullText:String(body.innerText||''),text=bound(fullText,options.maxChars),textTruncated=fullText.length>text.length,examined=page.length,end=options.offset+examined,hasMore=end<total,controlsTruncated=options.offset>0||hasMore||scanTruncated||selectorOmissions>0;
  return {text,controls,images,textTruncated,controlsTruncated,truncated:textTruncated||controlsTruncated,scanTruncated,selectorOmissions,scannedElements,scannedControls,healthText:bound(bodyText,1501),controlsPage:{offset:options.offset,limit:options.limit,total,returned:controls.length,hasMore,nextOffset:hasMore?end:null,query:options.query,scope:options.scope,linksOnly:options.linksOnly,totalExact:!scanTruncated,examined,omitted:selectorOmissions}};
}

function observationFailure(error){
  const messages={BROWSER_SCOPE_INVALID:'The requested scope is not valid CSS.',BROWSER_SCOPE_NOT_FOUND:'The requested scope does not exist. Read without a scope or choose a fresh unique scope.',BROWSER_SCOPE_AMBIGUOUS:'The requested scope matches multiple elements. Choose one unique scope.'};
  return fail(error.code,messages[error.code]||'The browser document could not be observed.',{matches:Math.min(1000000,Math.max(0,Number(error.matches)||0)),retryable:error.code==='BROWSER_SCOPE_NOT_FOUND',suggestedAction:'browser_read'});
}

async function waitForBrowserTarget(locator,{signal,timeoutMs=2000}={}){
  const started=Date.now(),duration=Number.isFinite(timeoutMs)?Math.max(0,Math.min(2000,timeoutMs)):2000,deadline=started+duration;let matches=0,last='BROWSER_TARGET_NOT_FOUND';
  const observe=promise=>{let timer,abort;return Promise.race([promise,new Promise((_,reject)=>{timer=setTimeout(()=>reject(fail('BROWSER_OBSERVATION_TIMEOUT','Browser observation timed out.')),Math.max(0,deadline-Date.now()));abort=()=>reject(signal.reason);signal?.addEventListener('abort',abort,{once:true});if(signal?.aborted)abort();})]).finally(()=>{clearTimeout(timer);signal?.removeEventListener('abort',abort);});};
  const error=(code,retryable)=>fail(code,({BROWSER_SELECTOR_INVALID:'The CSS selector is invalid. Read fresh browser controls.',BROWSER_TARGET_NOT_FOUND:'No matching element appeared before the wait ended. Read fresh controls.',BROWSER_TARGET_AMBIGUOUS:'The selector matches multiple elements. Choose one unique selector.',BROWSER_TARGET_DISABLED:'The matching element is disabled.',BROWSER_TARGET_NOT_VISIBLE:'The matching element is not visible after scrolling and waiting.'})[code],{matches:Math.min(1000000,Math.max(0,matches)),retryable,suggestedAction:'browser_read',waitedMs:Math.min(30000,Date.now()-started)});
  while(true){
    signal?.throwIfAborted();try{matches=await observe(locator.count());}catch(reason){signal?.throwIfAborted();if(reason.code==='BROWSER_OBSERVATION_TIMEOUT')throw error(last,true);throw error('BROWSER_SELECTOR_INVALID',false);}
    if(!Number.isInteger(matches)||matches<0){matches=0;throw error('BROWSER_SELECTOR_INVALID',false);}
    if(matches>1)throw error('BROWSER_TARGET_AMBIGUOUS',false);
    if(matches===1){
      let state;try{state=await observe(locator.evaluate(element=>{if(!element||element.isConnected===false)return {found:false};element.scrollIntoView?.({block:'center',inline:'nearest',behavior:'instant'});const win=element.ownerDocument.defaultView,rect=element.getBoundingClientRect(),style=win.getComputedStyle(element);return {found:true,disabled:!!element.disabled||element.matches(':disabled')||element.getAttribute('aria-disabled')==='true'||!!element.closest('[inert]'),visible:rect.width>0&&rect.height>0&&style.display!=='none'&&!['hidden','collapse'].includes(style.visibility)&&Number(style.opacity)!==0&&(!element.checkVisibility||element.checkVisibility({checkOpacity:true,checkVisibilityCSS:true}))};}));}catch(reason){signal?.throwIfAborted();if(reason.code==='BROWSER_OBSERVATION_TIMEOUT')throw error(last,true);state={found:false};}
      if(state?.found&&state.visible&&!state.disabled){signal?.throwIfAborted();let fresh;try{fresh=await observe(locator.count());}catch(reason){signal?.throwIfAborted();if(reason.code==='BROWSER_OBSERVATION_TIMEOUT')throw error(last,true);throw error('BROWSER_SELECTOR_INVALID',false);}if(fresh===1)return {matches:1,waitedMs:Date.now()-started};matches=fresh;if(fresh>1)throw error('BROWSER_TARGET_AMBIGUOUS',false);last='BROWSER_TARGET_NOT_FOUND';}
      else last=state?.found?(state.disabled?'BROWSER_TARGET_DISABLED':'BROWSER_TARGET_NOT_VISIBLE'):'BROWSER_TARGET_NOT_FOUND';
    }else last='BROWSER_TARGET_NOT_FOUND';
    if(Date.now()>=deadline)throw error(last,true);
    await new Promise((resolve,reject)=>{const abort=()=>{clearTimeout(timer);reject(signal.reason);},timer=setTimeout(()=>{signal?.removeEventListener('abort',abort);resolve();},Math.min(75,Math.max(0,deadline-Date.now())));signal?.addEventListener('abort',abort,{once:true});if(signal?.aborted)abort();});
  }
}

function boundBrowserObservation(result,maxBytes=60000){
  if(result?.screenshot){const screenshot=validateBrowserScreenshot(result.screenshot),metadata={...result};delete metadata.screenshot;return {...boundBrowserObservation(metadata,maxBytes),screenshot};}
  const bound=(value,max)=>String(value).slice(0,max).replace(/[\uD800-\uDBFF]$/,'');let removed=false;
  while(Buffer.byteLength(JSON.stringify(result))>maxBytes){
    result.truncated=true;
    if(result.controls?.length>1){result.controls.pop();removed=true;result.controlsTruncated=true;}
    else if(result.text?.length>256){result.text=bound(result.text,Math.floor(result.text.length*.8));result.textTruncated=true;}
    else if(result.controls?.length){result.controls.pop();removed=true;result.controlsTruncated=true;}
    else throw fail('WEB_TOO_LARGE','Browser result exceeds its complete output budget.');
  }
  const page=result.controlsPage;
  if(page&&Array.isArray(result.controls)){
    if(removed){const last=result.controls.at(-1);const next=Number.isInteger(last?.index)?last.index+1:page.offset;page.hasMore=next<page.total;page.nextOffset=page.hasMore&&result.controls.length?next:null;page.outputLimited=true;if(page.hasMore&&!result.controls.length)page.paginationBlocked=true;}
    page.returned=result.controls.length;
    result.controlsTruncated=!!(result.controlsTruncated||page.offset>0||page.hasMore||page.totalExact===false||page.omitted>0);
    result.textTruncated=!!result.textTruncated;result.truncated=!!(result.truncated||result.textTruncated||result.controlsTruncated);
  }
  // Updating the small metadata can add bytes at the exact boundary.
  if(Buffer.byteLength(JSON.stringify(result))>maxBytes){if(result.text?.length>256){result.text=bound(result.text,Math.max(256,result.text.length-512));result.textTruncated=true;result.truncated=true;return boundBrowserObservation(result,maxBytes);}if(result.controls?.length){result.controls.pop();result.controlsTruncated=true;if(page){const next=result.controls.at(-1)?.index+1||page.offset;page.hasMore=next<page.total;page.nextOffset=page.hasMore&&result.controls.length?next:null;page.returned=result.controls.length;page.outputLimited=true;if(page.hasMore&&!result.controls.length)page.paginationBlocked=true;}return boundBrowserObservation(result,maxBytes);}throw fail('WEB_TOO_LARGE','Browser metadata exceeds its complete output budget.');}
  return result;
}
const SCREENSHOT_MAX_BYTES=2*1024*1024;
function validateBrowserScreenshot(value){
  if(!value||value.mimeType!=='image/png'||typeof value.data!=='string'||value.data.length>Math.ceil(SCREENSHOT_MAX_BYTES/3)*4||!/^[A-Za-z0-9+/]*={0,2}$/.test(value.data))throw fail('WEB_TOO_LARGE','Invalid or oversized browser PNG.');
  const bytes=Buffer.from(value.data,'base64');if(bytes.length<33||bytes.length>SCREENSHOT_MAX_BYTES||bytes.toString('base64')!==value.data||!bytes.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10]))||bytes.toString('ascii',12,16)!=='IHDR')throw fail('WEB_TOO_LARGE','Invalid or oversized browser PNG.');
  const width=bytes.readUInt32BE(16),height=bytes.readUInt32BE(20);
  if(width!==value.width||height!==value.height||width<1||height<1||width>1600||height>1600||!Number.isFinite(value.scaleX)||value.scaleX<=0||!Number.isFinite(value.scaleY)||value.scaleY<=0)throw fail('WEB_INVALID_ARGS','Browser PNG dimensions or coordinate scale are invalid.');
  return {mimeType:'image/png',data:value.data,width,height,scaleX:value.scaleX,scaleY:value.scaleY};
}
// Fixed, product-owned observation code. It never reads field values or cookies.
function observeVisualDocument({key}){
  let state=globalThis[key];
  if(!state){
    state={revision:0,documents:new WeakSet(),observers:[],trackedFrames:0,crossOriginFrames:0,elements:new WeakMap(),nextElement:1};
    Object.defineProperty(globalThis,key,{value:state,configurable:false});
  }
  const bump=()=>{state.revision++;},currentDocuments=[];
  const attach=(win,depth=0)=>{
    if(depth>4){state.coverageTruncated=true;return;}
    let doc;try{doc=win.document;void doc.documentElement;}catch{state.crossOriginFrames++;return;}
    if(!state.documents.has(doc)&&state.trackedFrames>=16){state.coverageTruncated=true;return;}currentDocuments.push(doc);
    if(!state.documents.has(doc)){
      state.documents.add(doc);state.trackedFrames++;
      const observer=new win.MutationObserver(bump);observer.observe(doc,{childList:true,subtree:true,attributes:true,characterData:true});state.observers.push(observer);
      win.addEventListener('scroll',bump,true);win.addEventListener('resize',bump);doc.addEventListener('load',bump,true);doc.addEventListener('focusin',bump,true);doc.fonts?.addEventListener?.('loadingdone',bump);
    }
    if(win.frames.length>16)state.coverageTruncated=true;for(let i=0;i<Math.min(win.frames.length,16);i++)try{attach(win.frames[i],depth+1);}catch{state.crossOriginFrames++;}
  };
  state.crossOriginFrames=0;state.coverageTruncated=false;attach(globalThis);for(const observer of state.observers)if(observer.takeRecords().length)bump();
  // scrollTop/Left change synchronously; the scroll event may wait for a frame.
  // Inspect current bounded offsets so that event delivery cannot validate an
  // old coordinate token during that gap. Values never include field contents.
  let scanned=0;const offsets=[];
  for(const doc of currentDocuments){const walker=doc.createTreeWalker(doc.documentElement,1);let node=doc.documentElement;while(node){if(scanned++>=5000){state.coverageTruncated=true;break;}const top=Number(node.scrollTop)||0,left=Number(node.scrollLeft)||0;if(top||left){if(offsets.length>=256){state.coverageTruncated=true;break;}if(!state.elements.has(node))state.elements.set(node,state.nextElement++);offsets.push([state.elements.get(node),top,left]);}node=walker.nextNode();}if(scanned>=5000)break;}
  let focused=document.activeElement,focusKnown=true;const focus=[];
  for(let depth=0;focused&&depth<8;depth++){
    if(!state.elements.has(focused))state.elements.set(focused,state.nextElement++);focus.push(state.elements.get(focused));
    if(focused.shadowRoot?.activeElement){focused=focused.shadowRoot.activeElement;continue;}
    if(['IFRAME','FRAME'].includes(focused.tagName)){try{if(!focused.contentDocument){focusKnown=false;break;}focused=focused.contentDocument.activeElement;continue;}catch{focusKnown=false;break;}}
    break;
  }
  const type=String(focused?.type||'').toLowerCase(),editable=focusKnown&&!!focused&&!focused.disabled&&!focused.readOnly&&!focused.closest?.('[inert]')&&(focused.isContentEditable||focused.tagName==='TEXTAREA'||focused.tagName==='INPUT'&&['text','search','email','url','tel','password','number'].includes(type));
  return {url:location.href,revision:state.revision,width:innerWidth,height:innerHeight,deviceScaleFactor:devicePixelRatio||1,scrollX,scrollY,visualScale:visualViewport?.scale||1,offsetX:visualViewport?.offsetLeft||0,offsetY:visualViewport?.offsetTop||0,scrollFingerprint:JSON.stringify(offsets),trackedFrames:state.trackedFrames,crossOriginFrames:state.crossOriginFrames,revisionCoverageTruncated:state.coverageTruncated,focusKey:focus.join(':'),editable,password:editable&&type==='password',revisionCoverage:'top-and-reachable-frame-DOM/focus/scroll(up to5000 nodes/256 offsets)/resize/image/font; not pixel identity'};
}
module.exports={validateBrowserReadOptions,observeBrowserDocument,observationFailure,waitForBrowserTarget,boundBrowserObservation,SCREENSHOT_MAX_BYTES,validateBrowserScreenshot,observeVisualDocument};
