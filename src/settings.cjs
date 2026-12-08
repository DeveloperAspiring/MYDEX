'use strict';
const fs=require('node:fs');
const path=require('node:path');
const crypto=require('node:crypto');
const {endpoint}=require('./policy.cjs');
const {validateLocalMcpServers,selectedMcpServers}=require('./native-features.cjs');
const DEFAULTS={baseUrl:'http://127.0.0.1:1234/v1',model:'',apiKeyEnv:'',timeoutMs:60000,contextWindow:16384,protocol:'responses',localMcpServers:[],reasoningEffort:'default',reasoningSupport:'unverified'};
const directoryAvailable=value=>{if(typeof value!=='string')return false;try{return fs.statSync(value).isDirectory();}catch{return false;}};
function reasoningSettings(input={}){
  const reasoningEffort=input.reasoningEffort===undefined?DEFAULTS.reasoningEffort:input.reasoningEffort,reasoningSupport=input.reasoningSupport===undefined?DEFAULTS.reasoningSupport:input.reasoningSupport;
  if(!['default','none','low','medium','high'].includes(reasoningEffort)||!['unverified','strata'].includes(reasoningSupport))throw Error('추론 설정 값을 확인하세요.');
  return {reasoningEffort,reasoningSupport};
}
function applyReasoningControls(body,settings){
  const {reasoningEffort,reasoningSupport}=reasoningSettings(settings);
  delete body.reasoning;delete body.reasoning_effort;delete body.service_tier;
  if(reasoningSupport==='strata'&&reasoningEffort!=='default')body.reasoning={effort:reasoningEffort};
  return body;
}

function validate(input,defaultWorkspace,{checkMcpFiles=false,allowMissingWorkspace=false}={}){
  if(!input||typeof input!=='object'||Array.isArray(input))throw Error('설정 형식이 올바르지 않습니다.');
  const baseUrl=endpoint(input.baseUrl??DEFAULTS.baseUrl);
  const model=String(input.model??'').trim();
  if(model.length>256||/[\u0000-\u001f\u007f]/.test(model))throw Error('모델 ID가 올바르지 않습니다.');
  const apiKeyEnv=String(input.apiKeyEnv??'').trim();
  if(apiKeyEnv&&!/^[A-Za-z_][A-Za-z0-9_]*$/.test(apiKeyEnv))throw Error('API 키는 값 대신 환경변수 이름을 입력하세요.');
  const timeoutMs=Number(input.timeoutMs??DEFAULTS.timeoutMs);
  if(!Number.isInteger(timeoutMs)||timeoutMs<1000||timeoutMs>300000)throw Error('제한 시간은 1,000~300,000ms 사이여야 합니다.');
  const contextWindow=Number(input.contextWindow??DEFAULTS.contextWindow);
  if(!Number.isInteger(contextWindow)||contextWindow<1024||contextWindow>262144)throw Error('컨텍스트 창은 1,024~262,144 tokens 범위의 정수여야 합니다.');
  const rawWorkspace=input.workspace===undefined?defaultWorkspace:input.workspace;
  if(rawWorkspace===null&&!allowMissingWorkspace)throw Error('프로젝트 폴더를 선택하세요.');
  const workspace=rawWorkspace===null?null:path.resolve(String(rawWorkspace));
  const workspaceStat=workspace&&directoryAvailable(workspace)?{isDirectory:()=>true}:null;
  if(workspace!==null&&(!path.isAbsolute(String(rawWorkspace))||(!workspaceStat?.isDirectory()&&!allowMissingWorkspace)))throw Error('존재하는 작업 폴더를 선택하세요.');
  if(input.protocol&&input.protocol!=='responses')throw Error('현재 버전은 Responses API를 지원합니다.');
  const localMcpServers=validateLocalMcpServers(input.localMcpServers??[]);
  if(checkMcpFiles&&workspaceStat?.isDirectory())selectedMcpServers(localMcpServers,workspace);
  return {baseUrl,model,apiKeyEnv,timeoutMs,contextWindow,workspace,protocol:'responses',localMcpServers,...reasoningSettings(input)};
}

function atomicWrite(file,data){
  fs.mkdirSync(path.dirname(file),{recursive:true});
  const temp=file+'.'+crypto.randomBytes(6).toString('hex')+'.tmp';
  try { fs.writeFileSync(temp,data,{encoding:'utf8',mode:0o600}); fs.renameSync(temp,file); }
  finally { if(fs.existsSync(temp))fs.unlinkSync(temp); }
}

class SettingsStore {
  constructor(dataRoot,workspace,{emptyWorkspace=false}={}){this.root=dataRoot;this.workspace=workspace===null?null:path.resolve(workspace);this.emptyWorkspace=emptyWorkspace;this.file=path.join(dataRoot,'settings.json');}
  get(){
    if(!fs.existsSync(this.file)){const workspace=this.emptyWorkspace?null:this.workspace;return {...DEFAULTS,localMcpServers:[],workspace,workspaceAvailable:directoryAvailable(workspace)};}
    let value;try{value=JSON.parse(fs.readFileSync(this.file,'utf8'));}catch{throw Error('로컬 설정 파일이 손상되었습니다. data/settings.json을 확인하세요.');}
    const settings=validate(value,this.workspace,{allowMissingWorkspace:true});
    return {...settings,workspaceAvailable:directoryAvailable(settings.workspace)};
  }
  save(input){const value=validate(input,this.workspace,{checkMcpFiles:true,allowMissingWorkspace:true});atomicWrite(this.file,JSON.stringify(value,null,2));return {...value,workspaceAvailable:directoryAvailable(value.workspace)};}
}

function writeEngineConfig(home,settings,baseUrl){
  if(!settings.model)throw Error('모델 ID를 입력한 뒤 저장하세요.');
  const q=JSON.stringify;
  const contextWindow=settings.contextWindow??DEFAULTS.contextWindow;
  if(!Number.isInteger(contextWindow)||contextWindow<1024||contextWindow>262144)throw Error('Invalid local context window.');
  const text=[`model = ${q(settings.model)}`,`review_model = ${q(settings.model)}`,`model_context_window = ${contextWindow}`,`model_auto_compact_token_limit = ${Math.floor(contextWindow*0.75)}`,'model_provider = "mydex_local"','approval_policy = "on-request"','sandbox_mode = "workspace-write"','cli_auth_credentials_store = "file"','web_search = "disabled"','',
    '[sandbox_workspace_write]','network_access = false','',
    '[analytics]','enabled = false','[feedback]','enabled = false','[otel]','exporter = "none"','metrics_exporter = "none"','trace_exporter = "none"','',
    '[agents]','enabled = true','max_concurrent_threads_per_session = 1','[features]','default_mode_request_user_input = true','code_mode = true','apps = false','plugins = false','memories = false','',
    '[skills]','include_instructions = false','',
    '[model_providers.mydex_local]','name = "Mydex local API"',`base_url = ${q(endpoint(baseUrl))}`,'wire_api = "responses"','requires_openai_auth = false','request_max_retries = 0','stream_max_retries = 0',`stream_idle_timeout_ms = ${settings.timeoutMs}`,'',
    '[model_providers.mydex_local.capabilities]','external_web_access = false','remote_compaction = "unsupported"',''
  ];
  for(const server of selectedMcpServers(settings.localMcpServers??[],settings.workspace))text.push(`[mcp_servers.${q(server.id)}]`,`command = ${q(server.command)}`,`args = ${JSON.stringify(server.args)}`,'enabled = true','env_vars = []','startup_timeout_sec = 10','tool_timeout_sec = 60','');
  const config=text.join('\n');
  require('./native-history.cjs').ensureNativeDirectory(home);
  atomicWrite(path.join(home,'config.toml'),config);
  return config;
}
// Each app-server process has its own loopback proxy and project MCP registrations.
function nativeProcessConfig(settings, baseUrl) {
  const servers=selectedMcpServers(settings.localMcpServers ?? [],settings.workspace);
  const q=JSON.stringify;
  const mcp=servers.map(s=>q(s.id)+' = { command = '+q(s.command)+', args = ['+s.args.map(a=>q(a)).join(', ')+'], enabled = true, env_vars = [], startup_timeout_sec = 10, tool_timeout_sec = 60 }');
  return ['model='+q(settings.model),'review_model='+q(settings.model),'model_providers.mydex_local.base_url='+q(endpoint(baseUrl)),
    'model_providers.mydex_local.stream_idle_timeout_ms='+settings.timeoutMs,'model_context_window='+settings.contextWindow,
    'model_auto_compact_token_limit='+Math.floor(settings.contextWindow*0.75),'mcp_servers={'+mcp.join(',')+'}'];
}
module.exports={nativeProcessConfig,DEFAULTS,validate,atomicWrite,SettingsStore,writeEngineConfig,reasoningSettings,applyReasoningControls};
