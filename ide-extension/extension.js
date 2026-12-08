'use strict';
const vscode=require('vscode'),http=require('node:http'),path=require('node:path');
function activate(context){
  let connection=null,timer,poll,view;
  async function call(action,data={},client=connection){
    if(!client)throw Error('Mydex: 로컬 대화 연결을 먼저 실행하세요.');
    return new Promise((resolve,reject)=>{
      const body=Buffer.from(JSON.stringify(data));
      const req=http.request({hostname:'127.0.0.1',port:client.port,path:'/'+action,method:'POST',agent:false,headers:{authorization:'Bearer '+client.token,'content-type':'application/json','content-length':body.length}},res=>{
        let size=0,chunks=[];res.on('data',chunk=>{size+=chunk.length;if(size>2200000){res.destroy();reject(Error('응답 크기 초과'));}else chunks.push(chunk);});
        res.on('end',()=>{try{const value=JSON.parse(Buffer.concat(chunks).toString('utf8'));if(res.statusCode!==200)throw Error(value.error);resolve(value);}catch(e){reject(e);}});
        res.on('error',reject);
      });
      req.setTimeout(30000,()=>req.destroy(Error('Mydex 연결 시간이 초과되었습니다.')));req.on('error',reject);req.end(body);
    });
  }
  function relative(uri){
    if(!connection||uri?.scheme!=='file')return null;
    const name=path.relative(connection.root,uri.fsPath);return name && !path.isAbsolute(name)&&name!=='..'&&!name.startsWith('..'+path.sep)?name.split(path.sep).join('/'):null;
  }
  async function publish(){
    if(!connection||!vscode.workspace.isTrusted)return;
    const editor=vscode.window.activeTextEditor,active=relative(editor?.document.uri),files=new Set(active?[active]:[]);
    for(const group of vscode.window.tabGroups.all)for(const tab of group.tabs){const name=relative(tab.input?.uri);if(name&&files.size<8)files.add(name);}
    const selection=active&&!editor.selection.isEmpty?{path:active,line:editor.selection.start.line+1,text:editor.document.getText(editor.selection).slice(0,16000)}:null;
    return call('context',{files:[...files],selection});
  }
  function schedule(){clearTimeout(timer);if(connection)timer=setTimeout(()=>publish().catch(()=>{}),250);}
  function add(name,fn){context.subscriptions.push(vscode.commands.registerCommand('mydex.'+name,async()=>{try{return await fn();}catch(e){vscode.window.showErrorMessage('Mydex · '+e.message);}}));}
  add('connect',async()=>{
    if(!vscode.workspace.isTrusted)throw Error('신뢰하는 로컬 프로젝트를 여세요.');
    const folders=(vscode.workspace.workspaceFolders||[]).filter(f=>f.uri.scheme==='file');
    const folder=folders.length===1?folders[0]:await vscode.window.showWorkspaceFolderPick();if(!folder)return;
    const code=await vscode.window.showInputBox({prompt:'Mydex의 IDE 연결 코드를 입력하세요. 이 프로젝트의 열린 파일과 선택한 코드가 공유됩니다.',password:true,ignoreFocusOut:true});
    if(!code)return;
    const match=/^(\d{1,5})\.([A-Za-z0-9_-]{32})$/.exec(code.trim());if(!match||+match[1]>65535)throw Error('연결 코드를 확인하세요.');
    const client={port:+match[1],token:match[2],root:folder.uri.fsPath};
    const result=await call('pair',{workspace:client.root},client);client.token=result.token;connection=client;await publish();vscode.window.showInformationMessage('Mydex 대화에 연결했습니다.');
  });
  add('context',publish);
  async function chat(focus=true){
    clearTimeout(poll);
    const client=connection,result=await call('chat');
    if(client!==connection)return;if(!view){view=vscode.window.createOutputChannel('Mydex 대화');context.subscriptions.push(view);}view.clear();view.appendLine(result.title);for(const m of result.messages)view.appendLine('\n'+(m.role==='user'?'나':'Mydex')+'\n'+m.text);if(focus)view.show(true);
    if(result.status==='running' && connection===client)poll=setTimeout(()=>chat(false).catch(()=>{}),1200);
    return result;}
  add('chat',chat);
  add('send',async()=>{const target=await call('chat');const text=await vscode.window.showInputBox({prompt:'Mydex · '+target.title,ignoreFocusOut:true});if(text?.trim()){await publish();await call('send',{threadId:target.threadId,text});await chat();}});
  add('disconnect',async()=>{if(connection)await call('disconnect').catch(()=>{});connection=null;view?.clear();});
  context.subscriptions.push(vscode.window.onDidChangeTextEditorSelection(schedule),vscode.window.onDidChangeActiveTextEditor(schedule),vscode.window.tabGroups.onDidChangeTabs(schedule),{dispose:()=>{clearTimeout(timer);clearTimeout(poll);connection=null;}});
}
module.exports={activate};
