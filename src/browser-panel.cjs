'use strict';
const crypto=require('node:crypto'),fs=require('node:fs');
const {WebService,toolDefinitions}=require('./web-tools.cjs');
const {BrowserPage,selector,navigationState}=require('./browser-page.cjs');
const {BrowserPanelBridge}=require('./browser-panel-bridge.cjs');
const {boundBrowserObservation}=require('./browser-observation.cjs');
const {browserResultMetadata}=require('./browser-visual-result.cjs');
const {NativeBrowserNetwork}=require('./browser-native-network.cjs');
const {BrowserDownloads}=require('./browser-downloads.cjs');
const fail=(message,code='BROWSER_PANEL')=>Object.assign(Error(message),{code});
const plain=v=>!!v&&typeof v==='object'&&!Array.isArray(v);
const fields=(args,allowed)=>{if(!plain(args)||Object.keys(args).some(k=>!allowed.includes(k)))throw fail('Invalid browser action arguments.','WEB_INVALID_ARGS');};
const empty={open:false,url:'',title:'',loading:false,canGoBack:false,canGoForward:false,error:null};

class BrowserProject{
  constructor(panel,policy,ready){this.panel=panel;this.policy=policy;this.config=policy.config;this.ready=ready;this.origins=new Map();this.restoredOrigins=new Set();this.sensitiveValues=policy.sensitiveValues;this.pages=new Set();this.members=new Map();this.closed=false;this.partition='mydex-panel-'+crypto.randomBytes(16).toString('hex');}
  ensureSession(){
    if(this.closed)throw fail('Browser project changed.','BROWSER_PROJECT_CHANGED');
    if(this.session)return this.session;
    const session=this.panel.sessionApi.fromPartition(this.partition,{cache:true});this.session=session;
    session.setPermissionRequestHandler((_wc,_permission,callback)=>callback(false));session.setPermissionCheckHandler(()=>false);
    this.downloads=new BrowserDownloads({policy:this.policy,owner:id=>this.members.get(id)??null});this.downloads.attach(session);
    this.network=new NativeBrowserNetwork({session,policy:this.policy,owner:details=>this.members.get(details.webContentsId)??null,onBlocked:detail=>{this.lastNetworkBlock=detail;}});
    return session;
  }
  register(page,view){this.members.set(view.webContents.id,{page,view});}
  unregister(page,view){const id=view?.webContents?.id;if(this.members.get(id)?.page===page)this.members.delete(id);}
  isVisible(page){return this.panel.project===this&&!this.closed&&this.panel.activePage()===page&&this.panel.visible;}
  async loadSession(policy,context){if(!this.loaded)this.loaded=(async()=>{const saved=policy.loadSession();if(saved){for(const origin of saved.origins)this.origins.set(origin.origin,origin);await context.addCookies(saved.cookies);}})();return this.loaded;}
  async captureOrigins(){await Promise.all([...this.pages].map(page=>page.captureOrigin(page.view,this.origins)));}
  save({force=false}={}){
    if(!this.context||this.closed&&!force)return Promise.resolve();if(this.saving&&!force)return this.saving;
    const previous=this.saving;let promise;promise=(previous??Promise.resolve()).catch(()=>{}).then(()=>this.policy.saveSession(this.context)).finally(()=>{if(this.saving===promise)this.saving=null;});this.saving=promise;return promise;
  }
  async dispose({save=true}={}){
    if(this.disposing)return this.disposing;
    const saved=save?this.save({force:true}).catch(()=>{}):Promise.resolve();this.closed=true;this.policy.lifecycle.abort();
    for(const page of this.pages)page.policy?.lifecycle.abort();
    this.disposing=(async()=>{await saved;await this.downloads?.close();await Promise.allSettled([...this.pages].map(page=>page.destroy({save:false})));this.pages.clear();this.members.clear();await this.network?.close();await this.saving?.catch(()=>{});if(this.session)try{await this.session.clearStorageData();}catch{}this.session=null;await this.policy.close();})();return this.disposing;
  }
}

const {SharedBrowserTab}=require('./shared-browser-tab.cjs');

class BrowserPanel{
  constructor({window,WebContentsView,session,onState=()=>{}}){this.window=window;this.View=WebContentsView;this.sessionApi=session;this.onState=onState;this.shared=new SharedBrowserTab({onChange:()=>this.emit()});this.manual=false;this.agentOperations=new Set();this.tabs=new Map();this.retiring=new Set();this.activeTabId=null;this.visible=false;this.bounds={x:0,y:0,width:0,height:0};this.revision=0;this.tail=Promise.resolve();this.cleanup=new Set();this.bridge=new BrowserPanelBridge({call:(...args)=>this.tool(...args)});this.closed=false;}
  get view(){return this.activePage()?.view??null;}
  get policy(){return this.activePage()?.policy??this.project?.policy;}
  get origins(){return this.project?.origins;}
  activePage(){return this.tabs.get(this.activeTabId)??null;}
  async start(){await this.bridge.start();return this.bridge.descriptor();}
  track(promise){const tracked=Promise.resolve(promise).catch(()=>{}).finally(()=>this.cleanup.delete(tracked));this.cleanup.add(tracked);return tracked;}
  configure(config){
    if(this.closed)throw fail('Browser panel is closed.');
    const clean={...config,enabled:true,browserEnabled:true,provider:'auto'};delete clean.nativeBrowserBridge;delete clean.documentCollections;delete clean.documentRoot;
    const policy=new WebService(clean),key=crypto.createHash('sha256').update(JSON.stringify(policy.config)).digest('hex');
    if(key===this.key&&!this.project?.policy.lifecycle.signal.aborted){policy.close().catch(()=>{});return this.bridge.descriptor();}
    const old=this.project;this.shared.revoke();this.manual=false;this.key=key;this.config=policy.config;this.bridge.rotate();this.hidePages();this.tabs.clear();this.activeTabId=null;
    this.tail=this.track(old?old.dispose():Promise.resolve());this.project=new BrowserProject(this,policy,this.tail);this.emit();return this.bridge.descriptor();
  }
  state(){
    const page=this.activePage(),active=page?.state()??empty;
    return {...active,manual:this.manual,shared:this.shared.status(),visible:this.visible,error:active.error??this.project?.routingError??null,tabs:[...this.tabs].map(([id,p])=>{const s=p.state();return {id,title:s.title,url:s.url,loading:s.loading,error:s.error};}),activeTabId:this.activeTabId,maxTabs:8,revision:this.revision};
  }
  emit(){this.revision++;this.applyLayout();const state=this.state();try{this.onState(state);}catch{}return state;}
  hidePages(){for(const page of this.tabs.values()){const view=page.view;if(view){view.setVisible?.(false);view.setBounds({x:0,y:0,width:0,height:0});}}}
  applyLayout(){for(const page of this.tabs?.values()??[]){page.bounds=this.bounds;page.applyLayout();}}
  layout({visible,bounds}={}){
    if(typeof visible!=='boolean')throw fail('Panel visibility must be explicit.','WEB_INVALID_ARGS');
    if(bounds){if(!plain(bounds)||Object.keys(bounds).length!==4||['x','y','width','height'].some(k=>!Object.hasOwn(bounds,k)||!Number.isFinite(bounds[k])))throw fail('Invalid browser bounds.','WEB_INVALID_ARGS');const content=this.window.getContentBounds?.()??{width:8192,height:8192};const x=Math.max(0,Math.min(Math.round(bounds.x),content.width)),y=Math.max(0,Math.min(Math.round(bounds.y),content.height));this.bounds={x,y,width:Math.max(0,Math.min(Math.round(bounds.width),content.width-x)),height:Math.max(0,Math.min(Math.round(bounds.height),content.height-y))};}
    this.visible=visible;return this.emit();
  }
  page(tabId){if(typeof tabId!=='string'||!/^tab-[a-f0-9]{32}$/.test(tabId))throw fail(tabId==null?'Open a browser tab first.':'Invalid browser tab ID.',tabId==null?'BROWSER_NOT_OPEN':'WEB_INVALID_ARGS');const page=this.tabs.get(tabId);if(!page)throw fail('Browser tab is no longer open.','BROWSER_TAB_NOT_FOUND');return page;}
  createTab(){
    if(this.closed||!this.project||this.project.closed)throw fail('Configure the browser project first.','BROWSER_PROJECT_CHANGED');if(this.tabs.size+[...this.retiring].filter(page=>page.project===this.project).length>=8)throw fail('A maximum of 8 browser tabs can be open. Close a tab first.','BROWSER_TAB_LIMIT');
    const project=this.project,id='tab-'+crypto.randomBytes(16).toString('hex');let page;
    page=new BrowserPage({window:this.window,WebContentsView:this.View,session:this.sessionApi,project,onState:value=>{if(this.project!==project||this.tabs.get(id)!==page)return;if(value.type){if(this.activeTabId===id)try{this.onState(value);}catch{}}else this.emit();}});page.configure(this.config);page.id=id;this.tabs.set(id,page);project.pages.add(page);this.activeTabId=id;page.bounds=this.bounds;this.emit();return page;
  }
  openPopup(page, details){
    // Capture ownership synchronously. All child navigations use the existing checked tab path.
    if(this.activePage()!==page || !this.project || page.project!==this.project || details.postBody)return;
    try{
      const from=new URL(page.view.webContents.getURL()),to=new URL(details.url);
      const allowed=this.config.popupOrigins??[];
      if(!['http:','https:'].includes(to.protocol)||to.username||to.password||!allowed.includes(from.origin)||!allowed.includes(to.origin))return;
      const project=this.project;
      this.performTool('browser_open',{url:to.href,newTab:true},{user:true}).catch(error=>{
        if(this.project===project){page.error=error.code??'BROWSER_LOAD_FAILED';this.emit();}
      });
    }catch{/* Chromium may request an empty or non-web popup. */}
  }
  selectTab(id){if(typeof id!=='string')throw fail('An explicit browser tab ID is required.','WEB_INVALID_ARGS');const page=this.page(id);this.activeTabId=page.id;return this.emit();}
  async closeTab(id){
    if(typeof id!=='string')throw fail('An explicit browser tab ID is required.','WEB_INVALID_ARGS');
    const page=this.page(id),ids=[...this.tabs.keys()],index=ids.indexOf(id);if(page.view){page.view.setVisible?.(false);page.view.setBounds({x:0,y:0,width:0,height:0});}
    const project=this.project;this.tabs.delete(id);this.retiring.add(page);page.retiring=true;if(this.activeTabId===id)this.activeTabId=[...this.tabs.keys()][Math.min(index,this.tabs.size-1)]??null;
    page.policy.lifecycle.abort();page.policy.browserBudget?.close();page.view?.webContents.stop();this.emit();
    const retirement=(async()=>{try{await page.captureOrigin(page.view,project.origins).catch(()=>{});await page.destroy({save:false});}finally{project.pages.delete(page);this.retiring.delete(page);}await project.save();})();
    await this.track(retirement);return this.emit();
  }
  async ensurePage(){const page=this.activePage()??this.createTab();await page.ensurePage();return page;}
  async resetPages({clear=false}={}){
    this.shared.revoke();const old=this.project;if(!old)throw fail('Configure the browser project first.','BROWSER_PROJECT_CHANGED');if(clear)old.policy.sessionEpoch++;
    this.hidePages();this.tabs.clear();this.activeTabId=null;
    const disposal=(async()=>{await old.dispose({save:!clear});if(clear){const file=old.policy.sessionPath();if(file&&fs.existsSync(file))fs.unlinkSync(file);old.sensitiveValues.clear();old.origins.clear();}})();
    this.tail=this.track(disposal);this.project=new BrowserProject(this,new WebService(this.config),disposal);this.emit();await disposal;return this.state();
  }
  async command(action,args={}){
    if(action==='pair'){fields(args,[]);return this.shared.pair();}
    if(action==='unpair'){fields(args,[]);this.shared.revoke();return this.emit();}
    if(action==='manual'){
      fields(args,['enabled']);if(typeof args.enabled!=='boolean')throw fail('Choose a browser control mode.','WEB_INVALID_ARGS');
      this.manual=args.enabled;
      if(this.manual){
        this.shared.revoke();
        // Finish admitted actions before reporting that the human has sole control.
        await Promise.allSettled([...this.agentOperations]);
      }
      return this.emit();
    }
    if(action==='state'){fields(args,[]);return this.emit();}
    if(action==='layout')return this.layout(args);
    if(action==='hide'){fields(args,[]);this.visible=false;return this.emit();}
    if(action==='tab-new'){fields(args,[]);const page=this.createTab();await page.ensurePage();return this.emit();}
    if(action==='tab-select'){fields(args,['tabId']);return this.selectTab(args.tabId);}
    if(action==='tab-close'){fields(args,['tabId']);return this.closeTab(args.tabId);}
    if(action==='close'){fields(args,[]);await this.resetPages();return this.emit();}
    if(action==='open'){fields(args,['url','tabId','newTab']);await this.tool('browser_open',{...args,newTab:Object.hasOwn(args,'newTab')?args.newTab:false},{user:true});return this.emit();}
    if(!['back','forward','reload','stop'].includes(action))throw fail('Unsupported browser panel action.','WEB_INVALID_ARGS');
    fields(args,['tabId']);const page=this.page(Object.hasOwn(args,'tabId')?args.tabId:this.activeTabId);
    if(action==='stop'){await page.command('stop',{});return this.emit();}
    await page.command(action,{});return this.emit();
  }
  metadata(result,tabId){
    const state=this.state(),redact=value=>this.project.policy.redactValue(value),tabs=state.tabs.map(tab=>({...tab,title:redact(tab.title),url:redact(tab.url)}));let value={...result,...(tabId?{tabId}:{}),activeTabId:state.activeTabId,tabs,maxTabs:8,revision:state.revision};
    if(tabId && result?.actionDiagnostics){
      value.downloads=redact(this.project?.downloads?.metadata()??[]);
      value.downloadStatus=redact(this.project?.downloads?.status()??{active:0,lastIssue:null});
    }
    if(value.screenshot){browserResultMetadata(value);return value;}
    return boundBrowserObservation(value);
  }
  tool(name,args={},options={}){
    if(options.user)return this.performTool(name,args,options);
    if(this.manual)return Promise.reject(fail('The user has control of the browser.','BROWSER_MANUAL_CONTROL'));
    const work=this.performTool(name,args,options);
    this.agentOperations.add(work);
    return work.finally(()=>this.agentOperations.delete(work));
  }
  performTool(name,args={},options={}){
    try{
      if(this.closed||!this.project)throw fail('Browser project changed.','BROWSER_PROJECT_CHANGED');
      const definition=toolDefinitions({...this.config,nativeBrowserBridge:{}}).find(t=>t.name===name);
      if(!definition||!name.startsWith('browser_')||!plain(args)||Object.keys(args).some(k=>!Object.hasOwn(definition.inputSchema.properties,k))||definition.inputSchema.required.some(k=>!Object.hasOwn(args,k)))throw fail('Invalid browser action arguments.','WEB_INVALID_ARGS');
      if(Object.hasOwn(args,'tabId')&&(typeof args.tabId!=='string'||!/^tab-[a-f0-9]{32}$/.test(args.tabId)))throw fail('Invalid browser tab ID.','WEB_INVALID_ARGS');
      options.signal?.throwIfAborted();
      if(Object.hasOwn(args,'shared')){
        if(typeof args.shared!=='boolean')throw fail('Expected a boolean shared flag.','WEB_INVALID_ARGS');
        if(args.shared){
          fields(args,name==='browser_read'?['shared']:name==='browser_click'?['shared','selector']:['shared','selector','text']);
          return Promise.resolve(this.shared.tool(name,args));
        }
        args={...args};delete args.shared;
      }
      if(name==='browser_close'||name==='browser_session_clear')return this.resetPages({clear:name==='browser_session_clear'}).then(()=>this.metadata(name==='browser_close'?{closed:true}:{cleared:true}));
      if(name==='browser_tabs'){
        const action=args.action===undefined?'list':args.action;if(!['list','select','close'].includes(action)||action==='list'&&args.tabId!==undefined)throw fail('Invalid browser tabs action.','WEB_INVALID_ARGS');
        if(action==='select')this.selectTab(args.tabId);else if(action==='close'){const project=this.project;return this.closeTab(args.tabId).then(()=>{if(this.project!==project)throw fail('Browser project changed.','BROWSER_PROJECT_CHANGED');return this.metadata({});});}
        return Promise.resolve(this.metadata({}));
      }
      if(args.newTab!==undefined&&typeof args.newTab!=='boolean'||args.newTab===true&&args.tabId!==undefined)throw fail('Choose a new tab or one existing tab.','WEB_INVALID_ARGS');
      const page=name==='browser_open'?(args.tabId!==undefined?this.page(args.tabId):args.newTab!==false||!this.activePage()?this.createTab():this.activePage()):this.page(args.tabId??this.activeTabId),project=this.project;
      const clean={...args};delete clean.tabId;delete clean.newTab;
      if(name==='browser_open')this.emit();
      return page.tool(name,clean,options).then(result=>{if(this.project!==project)throw fail('Browser project changed.','BROWSER_PROJECT_CHANGED');return this.metadata(result,page.id);});
    }catch(error){return Promise.reject(error);}
  }
  requestBody(value){return BrowserPage.prototype.requestBody.call(this,value);}
  cdp(...args){return BrowserPage.prototype.cdp.apply(this,args);}
  async destroy(){if(this.closed)return;this.closed=true;this.shared.revoke();this.bridge.rotate();this.hidePages();this.tabs.clear();this.activeTabId=null;await this.project?.dispose();await this.bridge.close();await Promise.all([...this.cleanup]);}
}
module.exports={BrowserPanel,selector,navigationState};
