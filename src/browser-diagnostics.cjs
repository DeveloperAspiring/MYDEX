'use strict';

// Only our fixed diagnostics and small typed metadata may cross the browser
// bridge. Never forward raw Chromium, page-script, network or credential errors.
const MESSAGES=Object.freeze({
  BROWSER_MANUAL_CONTROL:'The user has control of the browser. Wait for the user to return control.',
  BROWSER_SHARED_NOT_READY:'Pair the external tab and keep its sharing window open before reading it.',
  BROWSER_SHARED_PENDING:'An action is awaiting confirmation in the external tab sharing window.',
  BROWSER_SELECTOR:'The selector must match exactly one element. Read fresh page controls.',
  BROWSER_SELECTOR_INVALID:'The CSS selector is invalid. Use a selector returned by browser_read.',
  BROWSER_TARGET_NOT_FOUND:'No matching element appeared before the wait ended. Search with browser_read query or scope.',
  BROWSER_TARGET_AMBIGUOUS:'The selector matches multiple elements. Read fresh controls and choose one unique selector.',
  BROWSER_TARGET_DISABLED:'The matching element is disabled. Read its current state before acting.',
  BROWSER_TARGET_NOT_VISIBLE:'The matching element is not visible after scrolling and waiting. Read fresh controls.',
  BROWSER_ACTION_UNCERTAIN:'The click outcome could not be confirmed. Read the current page before retrying; the action was not repeated.',
  BROWSER_SCOPE_NOT_FOUND:'The requested page scope does not exist. Read the page without a scope or choose a current unique scope.',
  BROWSER_SCOPE_AMBIGUOUS:'The requested page scope matches multiple elements. Choose one unique scope.',
  BROWSER_SCOPE_INVALID:'The requested page scope is not a valid CSS selector.',
  BROWSER_PAGE_HTTP_ERROR:'Navigation reached an HTTP error page. The requested destination was not verified.',
  BROWSER_PAGE_ERROR:'Navigation reached a recognized site error page. The requested destination was not verified.',
  BROWSER_WRITE_NOT_ALLOWED:'This request writes to a site that is not explicitly allowed in this project. Reading a page does not grant write permission.',
  BROWSER_NOT_OPEN:'Open a browser page before reading or acting.',
  BROWSER_TAB_NOT_FOUND:'The requested browser tab does not exist. Read the current tab list.',
  BROWSER_TAB_CLOSED:'The requested browser tab was closed. Read the current tab list.',
  BROWSER_PROJECT_CHANGED:'The browser project changed. Read the current page before retrying.',
  BROWSER_PANEL_TIMEOUT:'The browser operation timed out. Read the current page before retrying an action.',
  BROWSER_LOAD_FAILED:'The main browser document could not be loaded. Check its address and network connection.',
  BROWSER_OBSERVATION_LOST:'The browser connection was lost. Reopen the page before continuing.',
  BROWSER_INTERCEPTION_LOST:'A browser frame could not retain its protected file-selection boundary. Reopen the browser before continuing.',
  BROWSER_NATIVE_PROXY_UNSUPPORTED:'This runtime cannot initialize the protected native browser network.',
  BROWSER_PROXY_CLOSED:'The protected browser connection is closed. Reopen the browser.',
  BROWSER_PROXY_CONNECT_FAILED:'The browser could not connect to the checked destination.',
  BROWSER_PROXY_BLOCKED:'The protected browser connection blocked this destination.',
  WEB_INVALID_ARGS:'Browser arguments are invalid or exceed their limits. Check the tool schema.',
  BROWSER_STALE_OBSERVATION:'The page or viewport changed. Capture a fresh browser screenshot or snapshot before another input.',
  BROWSER_COORDINATE_OUT_OF_BOUNDS:'The input coordinates must be inside the observed page viewport in CSS pixels.',
  BROWSER_VIEWPORT_UNAVAILABLE:'A rendered browser viewport is required for visual page actions.',
  BROWSER_SCREENSHOT_UNAVAILABLE:'This browser runtime cannot capture its isolated page viewport.',
  BROWSER_KEY_NOT_ALLOWED:'This key combination is not a supported page action.',
  BROWSER_FOCUS_NOT_EDITABLE:'The focused page element cannot receive text. Observe and focus an editable element first.',
  WEB_BLOCKED_URL:'The browser destination is blocked by the existing network policy.',
  WEB_TOO_LARGE:'The browser operation exceeded a bounded resource or output limit.',
});
const SAFE_CODES=new Set([...Object.keys(MESSAGES),
  'BROWSER_BRIDGE','BROWSER_BRIDGE_DENIED','BROWSER_BRIDGE_REVOKED','BROWSER_BRIDGE_SIZE',
  'BROWSER_INTERCEPTION_LOST','BROWSER_LOAD_FAILED','BROWSER_NAVIGATION_CHANGED','BROWSER_PANEL_UNSUPPORTED','BROWSER_PANEL','BROWSER_RENDERER_EXITED','BROWSER_REQUEST_BLOCKED','BROWSER_UPLOAD_PATH','BROWSER_ROUTING_UNAVAILABLE','BROWSER_TAB_LIMIT','BROWSER_DISABLED','BROWSER_NOT_INSTALLED','BROWSER_SESSION_INVALID',
  'WEB_ABORTED','WEB_CONFIG','WEB_CONTENT_TYPE','WEB_DISABLED','WEB_ERROR','WEB_HTTP_ERROR','WEB_INVALID_URL','WEB_REDIRECT_LIMIT','WEB_SEARCH_UNAVAILABLE',
  ...['Fetch.fulfillRequest','Fetch.failRequest','Fetch.enable','Network.enable','Network.setCacheDisabled','Network.setBypassServiceWorker','Network.setBlockedURLs','Page.enable','Page.addScriptToEvaluateOnNewDocument','Page.getFrameTree','Page.setInterceptFileChooserDialog','Target.setAutoAttach','Target.getTargetInfo','Target.closeTarget','Runtime.runIfWaitingForDebugger','Accessibility.getFullAXTree','Input.dispatchMouseEvent','Input.dispatchKeyEvent','Input.insertText'].map(method=>'BROWSER_CDP_'+method.replace(/[^a-z0-9]/ig,'_').toUpperCase()),
]);
function safeBrowserDetails(value){
  if(!value||typeof value!=='object'||Array.isArray(value))return undefined;
  const out={};
  if(Number.isInteger(value.networkErrorCode)&&value.networkErrorCode<0&&value.networkErrorCode>=-999)out.networkErrorCode=value.networkErrorCode;
  for(const [key,max]of [['matches',1000000],['waitedMs',30000],['httpStatus',599]])if(Number.isInteger(value[key])&&value[key]>=0&&value[key]<=max)out[key]=value[key];
  if(typeof value.retryable==='boolean')out.retryable=value.retryable;
  if(['browser_read','browser_open','browser_tabs','browser_screenshot','browser_snapshot','check_site_permissions'].includes(value.suggestedAction))out.suggestedAction=value.suggestedAction;
  if(['ok','unknown','http-error','site-error'].includes(value.pageState))out.pageState=value.pageState;
  return Object.keys(out).length?out:undefined;
}
function publicBrowserError(error){
  const raw=typeof error?.code==='string'?error.code:'';
  const code=SAFE_CODES.has(raw)?raw:'BROWSER_BRIDGE';
  const details=Object.hasOwn(MESSAGES,code)?safeBrowserDetails(error?.details):undefined;
  return {code,message:MESSAGES[code]||'The native browser action could not be completed.',...(details?{details}:{})};
}
function browserPageHealth({sourceURL,title,text,httpStatus}={}){
  const status=Number.isInteger(httpStatus)&&httpStatus>=100&&httpStatus<=599?httpStatus:null;
  let knownSite=false;
  try{knownSite=['comic.naver.com','m.comic.naver.com'].includes(new URL(sourceURL).hostname);}catch{}
  const body=String(text||'').replace(/\s+/g,' ').trim();
  const knownError=knownSite&&String(title||'').trim()==='네이버웹툰'&&body.length<1500
    &&body.includes('다시 한번 확인해 주세요')&&body.includes('지금 입력하신 주소의 페이지는 사라졌거나 다른 페이지로 변경되었습니다');
  const state=status!==null&&status>=400?'http-error':knownError?'site-error':status!==null?'ok':'unknown';
  return {state,httpStatus:status,isError:state==='http-error'||state==='site-error',taskVerified:false};
}
function assertBrowserDestination(result){
  const health=result?.pageHealth;if(!health?.isError)return;
  const code=health.state==='http-error'?'BROWSER_PAGE_HTTP_ERROR':'BROWSER_PAGE_ERROR';
  throw Object.assign(Error(MESSAGES[code]),{code,details:{...(health.httpStatus!==null?{httpStatus:health.httpStatus}:{}),pageState:health.state,retryable:false,suggestedAction:'browser_read'}});
}
module.exports={publicBrowserError,safeBrowserDetails,browserPageHealth,assertBrowserDestination};
