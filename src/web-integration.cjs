'use strict';
const fs=require('node:fs');
const path=require('node:path');
const crypto=require('node:crypto');
const {execFile}=require('node:child_process');
const {nativeOriginList}=require('./web-tools.cjs');
const {atomicWrite}=require('./settings.cjs');
const {protectedRoots}=require('./workspace-services.cjs');
const {VISUAL_BROWSER_ACTIONS}=require('./browser-visual-result.cjs');
const WEB_TOOLS=['web_search','web_fetch','browser_open','browser_read','browser_click','browser_fill','browser_close','browser_upload','browser_session_clear','browser_tabs',...VISUAL_BROWSER_ACTIONS];
const DEFAULT_WEB={enabled:false,browserEnabled:true,provider:'auto',browserPath:'',searxngUrl:'',allowBrowserWrites:false,allowedWriteOrigins:[],devOrigins:[],realtimeOrigins:[],allowDownloads:false,popupOrigins:[],persistSession:false,headless:true};
function validateWeb(input,{checkBrowser=true}={}){
  if(!input||typeof input!=='object'||Array.isArray(input)||Object.keys(input).some(k=>!Object.hasOwn(DEFAULT_WEB,k)&&k!=='documentCollections'))throw Error('웹 설정 형식이 올바르지 않습니다.');
  const value={...DEFAULT_WEB,...input};
  if(typeof value.enabled!=='boolean'||typeof value.browserEnabled!=='boolean'||!['auto','bing','duckduckgo','searxng','docs'].includes(value.provider))throw Error('웹 사용 여부와 검색 공급자를 확인하세요.');
  if(value.provider==='docs'){
    const choices=value.documentCollections??['node','mdn','python'];
    if(!Array.isArray(choices)||choices.length<1||choices.length>3||choices.some(id=>!['node','mdn','python'].includes(id)))throw Error('공식 문서 모음은 1~3개 선택하세요.');
    value.documentCollections=[...new Set(choices)];
  }else delete value.documentCollections;
  for(const field of ['allowBrowserWrites','persistSession','headless'])if(typeof value[field]!=='boolean')throw Error('브라우저 쓰기·세션 보관·창 표시 설정을 확인하세요.');
  if(!Array.isArray(value.allowedWriteOrigins)||value.allowedWriteOrigins.length>32)throw Error('쓰기 허용 사이트는 최대32개까지 입력하세요.');
  value.allowedWriteOrigins=[...new Set(value.allowedWriteOrigins.map(origin=>{if(typeof origin!=='string'||origin.length>2048)throw Error('쓰기 허용 사이트 주소를 확인하세요.');let url;try{url=new URL(origin);}catch{throw Error('쓰기 허용 사이트는 http(s)://호스트:포트 형식으로 입력하세요.');}if(!['http:','https:'].includes(url.protocol)||url.username||url.password||url.search||url.hash||url.pathname!=='/'||url.hostname.includes('*'))throw Error('쓰기 허용 사이트에는 계정·경로·와일드카드를 넣을 수 없습니다.');return url.origin;}))];
  if(typeof value.allowDownloads!=='boolean')throw Error('다운로드 허용 여부를 확인하세요.');
  const labels = {popupOrigins:'팝업', devOrigins:'개발 서버', realtimeOrigins:'WebSocket'};
  for (const [field, label] of Object.entries(labels)) {
    try { value[field] = nativeOriginList(field, value[field]); }
    catch { throw Error(label + ' 주소의 호스트·포트와 프로토콜을 확인하세요.'); }
  }
  if(typeof value.browserPath!=='string'||typeof value.searxngUrl!=='string')throw Error('브라우저 경로와 검색 주소를 확인하세요.');
  value.browserPath=value.browserPath.trim();value.searxngUrl=value.searxngUrl.trim();
  if(value.browserPath){
    if(!path.isAbsolute(value.browserPath)||/^[/\\]{2}/.test(value.browserPath)||!value.browserPath.toLowerCase().endsWith('.exe'))throw Error('설치된 로컬 Chromium 실행 파일(.exe)을 입력하세요.');
    const exists=fs.statSync(value.browserPath,{throwIfNoEntry:false})?.isFile();
    if(checkBrowser&&value.enabled&&value.browserEnabled&&!exists)throw Error('설치된 로컬 Chromium 실행 파일(.exe)을 입력하세요.');
    value.browserPath=exists?fs.realpathSync(value.browserPath):path.resolve(value.browserPath);
  }
  if(value.searxngUrl){
    let url;try{url=new URL(value.searxngUrl);}catch{throw Error('SearXNG 주소를 확인하세요.');}
    if(url.protocol!=='http:'||!['127.0.0.1','[::1]'].includes(url.hostname)||url.username||url.password||url.search||url.hash||url.pathname!=='/')throw Error('SearXNG는 같은 PC의 http://127.0.0.1:포트 기본 주소를 입력하세요.');
    value.searxngUrl=url.origin;
  }
  if(value.enabled&&value.provider==='searxng'&&!value.searxngUrl)throw Error('SearXNG 서버 주소를 입력하세요.');
  return value;
}
class WebIntegration{
  constructor({dataRoot,enginePath,runtimeRoot,nodePath,entryPath,allowLocalOrigins=[],browserBridge}){
    this.dataRoot=dataRoot;this.file=path.join(dataRoot,'web-settings.json');this.documentFile=path.join(dataRoot,'document-search-settings.json');
    const packaged=path.join(path.dirname(enginePath),'mydex-web');
    this.runtimeRoot=runtimeRoot??(fs.existsSync(packaged)?packaged:path.resolve(__dirname,'../../../web-runtime'));
    this.nodePath=nodePath??(fs.existsSync(path.join(this.runtimeRoot,'node.exe'))?path.join(this.runtimeRoot,'node.exe'):process.execPath);
    this.entryPath=entryPath??(fs.existsSync(path.join(this.runtimeRoot,'web-mcp.cjs'))?path.join(this.runtimeRoot,'web-mcp.cjs'):path.join(__dirname,'web-mcp.cjs'));
    // Test-only origins are supplied by the trusted host, never accepted over UI IPC.
    this.allowLocalOrigins=[...allowLocalOrigins];
    this.browserBridge=browserBridge;
  }
  project(workspace){return fs.realpathSync(workspace);}
  id(workspace){return crypto.createHash('sha256').update(this.project(workspace).toLowerCase()).digest('hex').slice(0,24);}
  read(){if(!fs.existsSync(this.file))return {version:1,projects:{}};let data;try{data=JSON.parse(fs.readFileSync(this.file,'utf8'));}catch{throw Error('웹 설정 파일이 손상되었습니다.');}if(data.version!==1||!data.projects||typeof data.projects!=='object'||Array.isArray(data.projects))throw Error('웹 설정 파일 형식이 올바르지 않습니다.');return data;}
  readDocumentSettings(){if(!fs.existsSync(this.documentFile))return {version:1,projects:{}};let data;try{data=JSON.parse(fs.readFileSync(this.documentFile,'utf8'));}catch{throw Error('문서 검색 설정 파일이 손상되었습니다.');}if(data.version!==1||!data.projects||typeof data.projects!=='object'||Array.isArray(data.projects))throw Error('문서 검색 설정 파일 형식이 올바르지 않습니다.');return data;}
  runtimeAvailable(){return [this.nodePath,this.entryPath,path.join(this.runtimeRoot,'node_modules','playwright-core','package.json'),path.join(this.runtimeRoot,'node_modules','cheerio','package.json'),path.join(this.runtimeRoot,'node_modules','tough-cookie','package.json')].every(p=>fs.statSync(p,{throwIfNoEntry:false})?.isFile());}
  documentRuntimeAvailable(){return this.runtimeAvailable()&&[path.join(path.dirname(this.entryPath),'web-tools.cjs'),path.join(path.dirname(this.entryPath),'document-index.cjs')].every(p=>fs.statSync(p,{throwIfNoEntry:false})?.isFile());}
  sessionFile(workspace){return path.join(this.dataRoot,'web-sessions',this.id(workspace)+'.json');}
  assertSessionLocation(value,workspace){if(value.persistSession){const relative=path.relative(this.project(workspace),path.resolve(this.sessionFile(workspace)));if(relative===''||(!relative.startsWith('..'+path.sep)&&relative!=='..'&&!path.isAbsolute(relative)))throw Error('로그인 세션은 프로젝트 밖에 보관해야 합니다. 더 구체적인 프로젝트 폴더를 선택하거나 세션 보관을 끄세요.');}}
  validate(input,workspace){const value=validateWeb(input);this.assertSessionLocation(value,workspace);return value;}
  status(workspace){
    const key=this.id(workspace),saved=this.read().projects[key],documentSettings=this.readDocumentSettings().projects[key];
    const base=validateWeb(saved?.settings??DEFAULT_WEB,{checkBrowser:false});
    const value=documentSettings?.enabled===true?validateWeb({...base,...documentSettings.settings,provider:'docs',documentCollections:documentSettings.collections},{checkBrowser:false}):base;
    return {...value,sessionSaved:fs.existsSync(this.sessionFile(workspace)),runtimeAvailable:this.runtimeAvailable(),tools:WEB_TOOLS.filter(name=>(value.browserEnabled||!name.startsWith('browser_'))&&(!(name==='browser_tabs'||VISUAL_BROWSER_ACTIONS.includes(name))||typeof this.browserBridge==='function')),scope:'local_qwen_optional_internet',workspace:this.project(workspace)};
  }
  save(input,workspace){
    const value=this.validate(input,workspace);if(value.enabled&&!this.runtimeAvailable())throw Error('웹 도구 런타임이 없습니다. 웹 도구가 포함된 Mydex 배포를 사용하세요.');
    if(value.enabled&&value.provider==='docs'&&!this.documentRuntimeAvailable())throw Error('공식 문서 검색 런타임이 없습니다. 문서 검색이 포함된 Mydex 배포를 사용하세요.');
    const key=this.id(workspace),project=this.project(workspace);
    if(value.provider==='docs'){
      const data=this.readDocumentSettings();data.projects[key]={workspace:project,enabled:true,collections:value.documentCollections,settings:value};atomicWrite(this.documentFile,JSON.stringify(data,null,2));
    }else{
      const data=this.read();const saved={...value};delete saved.documentCollections;data.projects[key]={workspace:project,settings:saved};atomicWrite(this.file,JSON.stringify(data,null,2));
      const docs=this.readDocumentSettings();delete docs.projects[key];atomicWrite(this.documentFile,JSON.stringify(docs,null,2));
    }
    return this.status(workspace);
  }
  panelConfig(workspace){
    const value=this.status(workspace);
    this.assertSessionLocation(value,workspace);
    if(!value.runtimeAvailable)throw Error('웹 도구 런타임이 없어 시작하지 않았습니다.');
    const config={enabled:true,browserEnabled:value.browserEnabled,provider:value.provider,searxngUrl:value.searxngUrl,executablePath:value.browserPath,runtimeModules:path.join(this.runtimeRoot,'node_modules'),timeoutMs:25000,maxChars:18000,allowLocalOrigins:this.allowLocalOrigins,devOrigins:value.devOrigins,realtimeOrigins:value.realtimeOrigins,allowDownloads:value.allowDownloads,popupOrigins:value.popupOrigins,workspace:this.project(workspace),allowBrowserWrites:value.allowBrowserWrites,allowedWriteOrigins:value.allowedWriteOrigins,persistSession:value.persistSession,headless:value.headless,sessionFile:this.sessionFile(workspace),protectedUploadRoots:[...protectedRoots(),this.dataRoot]};
    if(value.provider==='docs'){config.documentRoot=path.join(this.dataRoot,'documents');config.documentCollections=value.documentCollections;}
    return {...config,browserEnabled:true};
  }
  registration(workspace){
    const value=this.status(workspace);if(!value.enabled)return null;
    const configFile=path.join(this.dataRoot,'web-runtime',this.id(workspace)+'.json');
    const config={...this.panelConfig(workspace),browserEnabled:value.browserEnabled};
    if(value.browserEnabled&&this.browserBridge)config.nativeBrowserBridge=this.browserBridge(config);
    atomicWrite(configFile,JSON.stringify(config,null,2));
    return {id:'mydex_web',command:this.nodePath,args:[this.entryPath,'--config',configFile],workspace:this.project(workspace),enabled:true};
  }
  engineSettings(settings){
    const registration=this.registration(settings.workspace);if(!registration)return settings;
    if(settings.localMcpServers?.some(server=>server.id==='mydex_web'))throw Error('mydex_web ID는 내장 웹 도구용입니다. 등록한 서버의 ID를 변경하세요.');
    return {...settings,localMcpServers:[...(settings.localMcpServers??[]),registration]};
  }
  async documentAction(mode,workspace){
    if(!['status','refresh'].includes(mode))throw Error('지원하지 않는 문서 색인 작업입니다.');
    const settings=this.status(workspace);if(!settings.enabled||settings.provider!=='docs')throw Error('문서 검색 모드를 저장한 뒤 사용할 수 있습니다.');
    const registration=this.registration(workspace),configFile=registration.args[2];
    return new Promise((resolve,reject)=>execFile(registration.command,[registration.args[0],'--docs-'+mode,configFile],{windowsHide:true,timeout:mode==='refresh'?195000:30000,maxBuffer:1024*1024},(err,stdout,stderr)=>{
      if(err){reject(Error((stderr||err.message||'문서 색인 작업에 실패했습니다.').trim().slice(0,1200)));return;}
      try{resolve(JSON.parse(stdout));}catch{reject(Error('문서 색인 작업에서 올바른 JSON 상태를 받지 못했습니다.'));}
    }));
  }
  clearSession(workspace){const file=this.sessionFile(workspace),stat=fs.lstatSync(file,{throwIfNoEntry:false});if(stat){if(!stat.isFile()||stat.isSymbolicLink()||stat.nlink>1)throw Error('일반 앱 전용 세션 파일만 비울 수 있습니다.');const root=fs.realpathSync(this.dataRoot),parent=fs.realpathSync(path.dirname(file)),relative=path.relative(root,parent);if(relative.startsWith('..')||path.isAbsolute(relative))throw Error('앱 전용 세션 경로를 확인하세요.');fs.unlinkSync(file);}return this.status(workspace);}
}
module.exports={WebIntegration,validateWeb,WEB_TOOLS,DEFAULT_WEB};
