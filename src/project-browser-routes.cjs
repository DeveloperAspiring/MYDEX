'use strict';
const path=require('node:path');
const {BrowserPanelBridge}=require('./browser-panel-bridge.cjs');
class ProjectBrowserRoutes {
  constructor(sessions,panel){this.sessions=sessions;this.panel=panel;this.routes=new Map();}
  key(workspace){return process.platform==='win32'?path.resolve(workspace).toLowerCase():path.resolve(workspace);}
  async prepare(workspace){
    const key=this.key(workspace);
    let route=this.routes.get(key);
    if(!route){
      const bridge=new BrowserPanelBridge({call:(name,args,options)=>{
        const c=this.sessions.current;
        if(this.key(c.settings().workspace)!==key)throw Error('이 웹 작업의 프로젝트를 먼저 선택하세요.');
        const settings=c.web.status(workspace);
        if(!settings.enabled||!settings.browserEnabled)throw Error('프로젝트 웹 브라우저가 꺼져 있습니다.');
        this.panel.configure(c.web.panelConfig(workspace));return this.panel.tool(name,args,options);
      }});
      route={bridge,ready:bridge.start()};this.routes.set(key,route);
      try{await route.ready;}catch(e){this.routes.delete(key);await bridge.close();throw e;}
    }else await route.ready;
    return route.bridge.descriptor();
  }
  descriptor(workspace){const route=this.routes.get(this.key(workspace));if(!route)throw Error('프로젝트 브라우저 연결을 준비하세요.');return route.bridge.descriptor();}
  async revoke(workspace){const key=this.key(workspace),route=this.routes.get(key);if(route){this.routes.delete(key);await route.bridge.close();}}
  async close(){await Promise.allSettled([...this.routes.values()].map(r=>r.bridge.close()));this.routes.clear();}
}
module.exports={ProjectBrowserRoutes};
