'use strict';
const fs=require('node:fs');
const path=require('node:path');
const {pathToFileURL}=require('node:url');
const {app,BrowserWindow,WebContentsView,ipcMain,session,dialog,nativeTheme,nativeImage}=require('electron');
const {Controller}=require('./controller.cjs');
const {verifyProfile}=require('./startup.cjs');
const {saveExportFile}=require('./safe-export.cjs');
const {BrowserPanel}=require('./browser-panel.cjs');
const {BrandImageStore}=require('./brand-image.cjs');
const {BrandActions}=require('./brand-actions.cjs');
const {ChatImagePicker}=require('./chat-image-picker.cjs');
const {TITLEBAR_HEIGHT,TitlebarController}=require('./titlebar.cjs');
const portableRoot=path.dirname(process.execPath);
const dataRoot=process.env.MYDEX_DATA_DIR?path.resolve(process.env.MYDEX_DATA_DIR):path.join(portableRoot,'data');
fs.mkdirSync(dataRoot,{recursive:true});
let profileError;
try{verifyProfile({argv:process.argv,dataRoot,nativeProfile:app.getPath('userData'),profileDirectory:'chromium-native'});}catch(error){profileError=error;}
if(profileError){
  fs.writeFileSync(path.join(dataRoot,'startup-error.log'),profileError.message);
  app.exit(1);
}else if(typeof app.requestSingleInstanceLock==='function'&&!app.requestSingleInstanceLock()){
  app.exit(0);
}else{
app.setName('Mydex');
if(nativeTheme&&typeof nativeTheme.themeSource==='string')nativeTheme.themeSource='system';
// Owl selects its native profile before JavaScript starts. The launcher sets
// --user-data-dir; changing app.setPath here would be too late.
app.commandLine.appendSwitch('disable-background-networking');
app.commandLine.appendSwitch('disable-component-update');
app.commandLine.appendSwitch('disable-domain-reliability');
app.commandLine.appendSwitch('no-default-browser-check');
// Keep native HTTPS/TLS in Chromium while forcing web traffic through the
// checked per-project proxy. UDP transports must not bypass that boundary.
app.commandLine.appendSwitch('disable-quic');
app.commandLine.appendSwitch('force-webrtc-ip-handling-policy','disable_non_proxied_udp');
app.commandLine.appendSwitch('disable-features','WebTransport');
// Keep the clean UI/preload layout compatible with the portable package.
const uiDirectory=path.join(process.resourcesPath,'mydex-ui');
const page=path.join(uiDirectory,'index.html');
const pageUrl=pathToFileURL(page).href;
let window,controller,browserPanel,brandActions,chatImagePicker,titlebar,quitting=false;
app.on('second-instance',()=>{if(window&&!window.isDestroyed()){if(window.isMinimized())window.restore();window.show();window.focus();}});

app.whenReady().then(async()=>{
  session.defaultSession.webRequest.onBeforeRequest((details,callback)=>{
    const allowed=details.url.startsWith(pathToFileURL(uiDirectory).href+'/');
    callback({cancel:!allowed});
  });
  session.defaultSession.setPermissionRequestHandler((_contents,_permission,callback)=>callback(false));
  session.defaultSession.setPermissionCheckHandler(()=>false);
  const setAppearance=theme=>{
    const nativeSupported=!!nativeTheme&&typeof nativeTheme.themeSource==='string';
    if(nativeSupported)nativeTheme.themeSource=theme;
    const dark=typeof nativeTheme?.shouldUseDarkColors==='boolean'?nativeTheme.shouldUseDarkColors:theme==='dark';
    if(window&&!window.isDestroyed()&&typeof window.setBackgroundColor==='function')window.setBackgroundColor(dark?'#181818':'#ffffff');
    return {nativeSupported,dark};
  };
  const allowLocalOrigins=[];
  if(process.env.MYDEX_BROWSER_TEST_ORIGIN){const u=new URL(process.env.MYDEX_BROWSER_TEST_ORIGIN);if(!['127.0.0.1','[::1]'].includes(u.hostname)||!['http:','https:'].includes(u.protocol)||u.origin!==process.env.MYDEX_BROWSER_TEST_ORIGIN)throw Error('Invalid owned browser test origin.');allowLocalOrigins.push(u.origin);}
  controller=new Controller({dataRoot,defaultWorkspace:path.join(portableRoot,'workspace'),enginePath:path.join(process.resourcesPath,'codex.exe'),pickImages:()=>chatImagePicker.pick(),webOptions:{allowLocalOrigins,browserBridge:config=>{if(!browserPanel)throw Error('브라우저가 아직 준비되지 않았습니다.');return browserPanel.configure(config);}},setAppearance,saveExport:async({fileName,content})=>{
    fs.mkdirSync(path.join(dataRoot,'exports'),{recursive:true});
    const result=await dialog.showSaveDialog(window,{title:'대화 내보내기',defaultPath:path.join(dataRoot,'exports',fileName),filters:[{name:'대화 기록',extensions:['md','json']} ]});
    if(result.canceled||!result.filePath)return null;
    return saveExportFile(result.filePath,content);
  },pickWorkspace:async()=>{
    const result=await dialog.showOpenDialog(window,{title:'로컬 작업 폴더',properties:['openDirectory']});return result.canceled?null:result.filePaths[0];
  }});
  window=new BrowserWindow({width:1440,height:940,minWidth:1060,minHeight:720,title:'Mydex · Local LLM',backgroundColor:nativeTheme?.shouldUseDarkColors?'#181818':'#ffffff',show:false,titleBarStyle:'hidden',titleBarOverlay:{color:nativeTheme?.shouldUseDarkColors?'#101010':'#fdfdfd',symbolColor:nativeTheme?.shouldUseDarkColors?'#ededed':'#171717',height:TITLEBAR_HEIGHT},autoHideMenuBar:true,webPreferences:{preload:path.join(process.resourcesPath,'mydex-preload.cjs'),nodeIntegration:false,contextIsolation:true,sandbox:true}});
  titlebar=new TitlebarController(window);
  if(typeof nativeTheme?.on==='function')nativeTheme.on('updated',()=>{if(!window.isDestroyed())window.webContents.send('mydex:event',{type:'native-theme-changed'});});
  if(process.env.MYDEX_BROWSER_TEST_ORIGIN)window.setTitle('Mydex · Browser QA');
  browserPanel=new BrowserPanel({window,WebContentsView,session,onState:value=>{if(!window.isDestroyed())window.webContents.send('mydex:event',{type:'browser-panel-state',...value});}});
  await browserPanel.start();
  brandActions=new BrandActions({store:new BrandImageStore({dataRoot,nativeImage}),dialog,window,browserPanel,onChange:value=>{if(!window.isDestroyed())window.webContents.send('mydex:event',{type:'brand-changed',...value});}});
  chatImagePicker=new ChatImagePicker({dialog,window,browserPanel,isBrandBusy:()=>brandActions.pickerActive});
  if(allowLocalOrigins.length&&process.env.MYDEX_TEST_MARKER)controller.web.registration(controller.settings(true).workspace);
  window.webContents.setWindowOpenHandler(()=>({action:'deny'}));
  window.webContents.on('will-navigate',(event,url)=>{if(url!==pageUrl)event.preventDefault();});
  controller.on('event',event=>{if(!window.isDestroyed())window.webContents.send('mydex:event',event);});
  ipcMain.handle('mydex:invoke',async(event,request)=>{
    if(event.sender!==window.webContents||event.senderFrame?.url!==pageUrl)return {ok:false,error:'허용되지 않은 화면입니다.'};
    try{
      const method=request?.method,params=request?.params??{};
      if(method==='ui:titlebar')return {ok:true,value:titlebar.apply(params)};
      if(brandActions.handles(method)){if(method!=='brand:get'&&(chatImagePicker.active||controller.attachmentsPending))throw Error('이미지 첨부가 끝난 뒤 변경하세요.');return {ok:true,value:await brandActions.invoke(method,params)};}
      if(typeof method==='string'&&method.startsWith('browser-panel:')){
        const action=method.slice('browser-panel:'.length);
        if(!['state','open','back','forward','reload','stop','layout','hide','close','tab-new','tab-select','tab-close'].includes(action))throw Error('지원하지 않는 웹 패널 작업입니다.');
        if(!['layout','hide','close'].includes(action))browserPanel.configure(controller.web.panelConfig(controller.settings(true).workspace));
        return {ok:true,value:await browserPanel.command(action,action==='layout'&&(brandActions.pickerActive||chatImagePicker.active)?{...params,visible:false}:params)};
      }
      if(method==='web:session-clear'){controller.guardSwitch();await browserPanel.command('close',{});}
      const value=await controller.invoke(method,params);
      if(['settings:save','projects:select','chat:resume','web:save'].includes(method))browserPanel.configure(controller.web.panelConfig(controller.settings(true).workspace));
      if(method==='web:save')browserPanel.bridge.rotate();
      return {ok:true,value};
    }
    catch(error){return {ok:false,error:String(error.message).slice(0,2000)};}
  });
  await window.loadFile(page);await titlebar.waitUntilApplied();window.show();window.focus();controller.features.start();
  if(process.env.MYDEX_TEST_MARKER)fs.writeFileSync(process.env.MYDEX_TEST_MARKER,JSON.stringify({title:window.getTitle(),url:window.webContents.getURL(),dataRoot,enginePath:controller.enginePath,singleInstanceApi:typeof app.requestSingleInstanceLock==='function'}));
}).catch(error=>{fs.writeFileSync(path.join(dataRoot,'startup-error.log'),String(error.stack??error));app.quit();});
app.on('window-all-closed',()=>app.quit());
app.on('before-quit',event=>{if(!quitting&&controller){event.preventDefault();quitting=true;controller.features.stopScheduler();Promise.allSettled([controller.stop(),controller.features.drained(),browserPanel?.destroy()]).finally(()=>app.quit());}});
}
