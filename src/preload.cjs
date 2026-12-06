'use strict';
const {contextBridge,ipcRenderer}=require('electron');
// Only palette updates are exposed; native window controls remain OS owned.
const allowed=new Set(['ui:activity','ui:appearance','settings:get','settings:save','connection:test','models:list','tools:list','tools:capabilities','workspace:pick','projects:list','projects:select','chats:list','chats:rename','chats:archive','chats:pin','chats:search','chat:export','export:save','chat:resume','chat:deselect','chat:start','chat:send','chat:cancel','chat:fork','chat:branch-before-last','chat:compact','chat:review','approval:respond','input:respond','elicitation:respond','workspace:tree','workspace:read','workspace:write','workspace:search','workspace:image','git:status','git:diff','git:log','terminal:run','terminal:cancel','skills:list','skills:read','mcp:save','workflows:list','workflows:save','workflows:remove','workflows:run']);
allowed.add('web:status');allowed.add('web:save');allowed.add('web:session-clear');allowed.add('web:documents-status');allowed.add('web:documents-refresh');
allowed.add('ui:titlebar');
allowed.add('permissions:get');allowed.add('permissions:set');
allowed.add('chat:status');
for(const action of ['state','open','back','forward','reload','stop','layout','hide','close','tab-new','tab-select','tab-close'])allowed.add('browser-panel:'+action);
for(const action of ['get','choose','reset'])allowed.add('brand:'+action);
for(const action of ['choose','import','preview'])allowed.add('attachments:'+action);
allowed.add('chats:delete');
allowed.add('projects:delete');
contextBridge.exposeInMainWorld('mydex',{
  invoke(method,params={}){if(!allowed.has(method))return Promise.reject(Error('지원하지 않는 작업입니다.'));return ipcRenderer.invoke('mydex:invoke',{method,params}).then(result=>{if(!result.ok)throw Error(result.error);return result.value;});},
  onEvent(handler){if(typeof handler!=='function')throw Error('이벤트 처리기가 필요합니다.');const listener=(_event,value)=>handler(value);ipcRenderer.on('mydex:event',listener);return ()=>ipcRenderer.removeListener('mydex:event',listener);}
});
