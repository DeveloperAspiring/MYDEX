'use strict';

const { EventEmitter } = require('node:events');
const { spawn } = require('node:child_process');
const { StringDecoder } = require('node:string_decoder');
const fs = require('node:fs');
const path = require('node:path');
const { NATIVE_METHODS, validateNativeRequest, selectedMcpServers, validateElicitationContent, localSkills } = require('./native-features.cjs');
const { inspectDataImage, LIMITS:IMAGE_LIMITS } = require('./local-image-input.cjs');
const { prepareResume, validateNativeDatabases, ensureNativeDirectory } = require('./native-history.cjs');

const PROVIDER_ID = 'mydex_local';
const REQUEST_METHODS = new Set(['initialize', 'thread/start', 'thread/resume', 'thread/read', 'thread/list', 'thread/unsubscribe', 'turn/start', 'turn/steer', 'turn/interrupt', 'model/list']);
const APPROVAL_METHODS = new Map([
  ['item/commandExecution/requestApproval', 'command'],
  ['item/fileChange/requestApproval', 'file'],
  ['execCommandApproval', 'legacy'],
  ['applyPatchApproval', 'legacy'],
]);

function normalizeCollaborationMode(value,model) {
  if (!value || typeof value !== 'object' || Array.isArray(value) || !['plan','default'].includes(value.mode) || Object.keys(value).some(key=>!['mode','settings'].includes(key))) throw new Error('Choose Plan or implementation mode.');
  const settings=value.settings??{};
  if(!settings||typeof settings!=='object'||Array.isArray(settings)||Object.keys(settings).some(key=>!['model','reasoning_effort','developer_instructions'].includes(key)))throw new Error('Collaboration mode settings are invalid.');
  if(settings.model!==undefined&&(typeof settings.model!=='string'||settings.model!==model))throw new Error('Collaboration mode must keep the selected local model.');
  if(settings.reasoning_effort!==undefined&&settings.reasoning_effort!==null||settings.developer_instructions!==undefined&&settings.developer_instructions!==null)throw new Error('Collaboration mode cannot override local reasoning or instructions.');
  return {mode:value.mode,settings:{model,reasoning_effort:null,developer_instructions:null}};
}

function localUrl(value) {
  const url = new URL(value);
  if (!['http:', 'https:'].includes(url.protocol) || !['127.0.0.1', '[::1]', '::1'].includes(url.hostname) || url.username || url.password || url.search || url.hash) {
    throw new Error('Engine baseUrl must be an explicit loopback HTTP API URL.');
  }
  return url.toString().replace(/\/$/, '');
}

function childEnvironment({ home, apiKeyEnv, extraEnv = {}, parentEnv = process.env }) {
  const allowed = /^(PATH|PATHEXT|SYSTEMROOT|WINDIR|COMSPEC|TEMP|TMP|USERPROFILE|HOMEDRIVE|HOMEPATH|LOCALAPPDATA|APPDATA|PROGRAMFILES|PROGRAMFILES\(X86\)|PROGRAMDATA|NUMBER_OF_PROCESSORS|PROCESSOR_ARCHITECTURE|OS|TERM|LANG|LC_ALL|COLORTERM|NO_COLOR)$/i;
  const env = {};
  for (const [key, value] of Object.entries(parentEnv)) if (allowed.test(key) && value !== undefined) env[key] = value;
  for (const [key, value] of Object.entries(extraEnv)) if ((allowed.test(key) || /^MYDEX_[A-Z0-9_]+$/.test(key)) && value !== undefined) env[key] = String(value);
  if (apiKeyEnv) {
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(apiKeyEnv)) throw new Error('Invalid API key environment variable name.');
    const value = extraEnv[apiKeyEnv] ?? parentEnv[apiKeyEnv];
    if (!value) throw new Error(`Local API environment variable is not set: ${apiKeyEnv}`);
    env[apiKeyEnv] = String(value);
  }
  env.CODEX_HOME = home;
  // Redirect only this owned child's state paths; the user's environment and
  // installed Codex profile remain untouched. Windows known-folder discovery
  // may still use the OS profile, so automatic skill instructions are disabled
  // separately and only explicit project/data skill mentions are sent.
  const profile = path.join(home, 'profile');
  env.USERPROFILE = profile;
  env.HOMEDRIVE = path.parse(profile).root.replace(/[\\/]$/, '');
  env.HOMEPATH = profile.slice(env.HOMEDRIVE.length);
  env.APPDATA = path.join(profile, 'AppData', 'Roaming');
  env.LOCALAPPDATA = path.join(profile, 'AppData', 'Local');
  env.NO_COLOR = '1';
  return env;
}

class Engine extends EventEmitter {
  constructor(options) {
    super();
    if (!options || !path.isAbsolute(options.executablePath || '') || !path.isAbsolute(options.home || '') || !path.isAbsolute(options.cwd || '')) throw new Error('Engine requires absolute executablePath, home and cwd.');
    if (typeof options.model !== 'string' || !options.model.trim()) throw new Error('Choose a local model before starting the engine.');
    this.options = { ...options, baseUrl: localUrl(options.baseUrl), model: options.model.trim() };
    this.options.contextWindow = options.contextWindow ?? 16384;
    this.dynamicToolHandler=typeof options.dynamicToolHandler==='function'?options.dynamicToolHandler:null;
    this.roleTransportEnabled=options.roleTransportEnabled===true;
    this.disableNativeAgents=options.disableNativeAgents===true;
    if (!Number.isInteger(this.options.contextWindow) || this.options.contextWindow < 1024 || this.options.contextWindow > 262144) throw new Error('Invalid local context window.');
    this.localMcpServers = selectedMcpServers(options.localMcpServers ?? [], options.cwd);
    this.timeoutMs = Number.isFinite(options.timeoutMs) ? Math.max(100, options.timeoutMs) : 30000;
    this.pending = new Map();
    this.approvals = new Map();
    this.liveTurns = new Map();
    this.finishedTurns = new Set();
    this.nextId = 1;
    this.state = 'stopped';
    this.child = null;
    this._startPromise = null;
    this._stopPromise = null;
    this._secrets = Object.entries({ ...process.env, ...(options.extraEnv || {}) }).filter(([k, v]) => v && (k === options.apiKeyEnv || /(?:TOKEN|SECRET|API_KEY|PASSWORD)/i.test(k))).map(([, v]) => String(v)).filter(v => v.length >= 4).sort((a, b) => b.length - a.length);
    this._secrets.push(this.options.baseUrl);
  }

  redact(value) {
    let text = String(value);
    for (const secret of this._secrets) text = text.split(secret).join('[REDACTED]');
    return text.replace(/\bBearer\s+[^\s"',;]+/gi, 'Bearer [REDACTED]').replace(/\bsk-[A-Za-z0-9_-]{10,}/g, '[REDACTED]');
  }

  start() {
    if (this.state === 'ready') return Promise.resolve(this.initialization);
    if (this._startPromise) return this._startPromise;
    this._startPromise = this._start().finally(() => { this._startPromise = null; });
    return this._startPromise;
  }

  async _start() {
    if (this.state === 'stopping') await this._stopPromise;
    const { executablePath, home, cwd, apiKeyEnv, extraEnv } = this.options;
    ensureNativeDirectory(home);
    validateNativeDatabases(home);
    ensureNativeDirectory(path.join(home, 'profile', 'AppData', 'Roaming'));
    ensureNativeDirectory(path.join(home, 'profile', 'AppData', 'Local'));
    if (!fs.statSync(cwd).isDirectory()) throw new Error('Workspace directory does not exist.');
    this.state = 'starting';
    this.liveTurns.clear();this.finishedTurns.clear();
    this.buffer = '';
    this.stderrBuffer = '';
    this.decoder = new StringDecoder('utf8');
    const spawnFactory = this.options.spawnFactory || spawn;
    const child = spawnFactory(executablePath, ['app-server', '--stdio', '--strict-config', ...(this.options.processConfig ?? []).flatMap(value=>['-c',value])], {
      cwd, windowsHide: true, shell: false, stdio: ['pipe', 'pipe', 'pipe'],
      env: childEnvironment({ home, apiKeyEnv, extraEnv }),
    });
    this.child = child;
    child.stdout.on('data', chunk => { if (this.child === child) this._consume(chunk); });
    child.stderr.on('data', chunk => {
      if (this.child !== child) return;
      const text = this.redact(chunk.toString('utf8')).slice(0, 4096);
      if (text.trim()) this.emit('diagnostic', { type: 'stderr', message: text });
    });
    child.on('error', error => { if (this.child === child) this._failed(error); });
    child.stdin.on('error', error => { if (this.child === child) this._failed(error); });
    child.on('close', (code, signal) => {
      if (this.child === child) {
        this.child = null;
        this.state = 'stopped';
        this._rejectPending(new Error(`Local engine exited (${code ?? signal ?? 'closed'}).`));
        this.approvals.clear();
        this.liveTurns.clear();
        this.emit('exit', { code, signal });
      }
    });
    try {
      this.initialization = await this.request('initialize', {
        clientInfo: { name: 'mydex_local_desktop', title: 'MyDex', version: '0.3.1' },
        capabilities: { experimentalApi: true, explicitGatewayOauth: true, requestAttestation: false, requiredHumanApproval: true },
      });
      this._write({ method: 'initialized', params: {} });
      this.state = 'ready';
      return this.initialization;
    } catch (error) {
      await this.stop();
      throw error;
    }
  }

  _consume(chunk) {
    this.buffer += this.decoder.write(chunk);
    if (Buffer.byteLength(this.buffer, 'utf8') > 32 * 1024 * 1024) {
      this._failed(new Error('Local engine frame exceeds the supported size.'));
      this.stop().catch(() => {});
      return;
    }
    let newline;
    while ((newline = this.buffer.indexOf('\n')) !== -1) {
      const line = this.buffer.slice(0, newline).trim();
      this.buffer = this.buffer.slice(newline + 1);
      if (!line) continue;
      let message;
      try { message = JSON.parse(line); }
      catch { this.emit('diagnostic', { type: 'invalid-frame', message: 'Ignored a non-JSON engine output line.' }); continue; }
      this._message(message);
    }
  }

  _message(message) {
    if (!message || typeof message !== 'object' || Array.isArray(message)) return;
    if (typeof message.method === 'string') {
      if (message.id !== undefined && message.id !== null) {
        if(message.method==='mcpServer/elicitation/request'&&message.params?.serverName===require('./role-transport.cjs').ROLE_SERVER_ID){
          const bridge=require('./role-transport.cjs');
          let request;try{if(!this.roleTransportEnabled||!this.dynamicToolHandler)throw Error('Role transport is unavailable.');request=bridge.roleRequestFromElicitation(message.params);if(this.liveTurns.get(request.threadId)?.turnId!==request.turnId)throw Error('Role request is not bound to a live parent turn.');}catch{try{this._write({id:message.id,result:{action:'decline'}});}catch{}return;}
          Promise.resolve().then(()=>this.dynamicToolHandler(request)).then(value=>{try{this._write({id:message.id,result:bridge.roleElicitationResult(value)});}catch{}},()=>{try{this._write({id:message.id,result:{action:'decline'}});}catch{}});return;
        }
        if (message.method === 'mcpServer/elicitation/request' && (message.params?.mode !== 'form' || !this.localMcpServers.some(server => server.id === message.params?.serverName))) {
          this._write({ id: message.id, result: { action: 'decline' } });
          return;
        }
        this.approvals.set(String(message.id), { id: message.id, method: message.method, params: message.params || {} });
        this.emit('serverRequest', { id: message.id, method: message.method, params: message.params || {} });
      } else {
        const p=message.params??{},turnId=p.turn?.id,rootTurnId=p.turn?.rootTurnId;
        if(message.method==='serverRequest/resolved')this.approvals.delete(String(p.requestId));
        const turnIds=new Set([turnId,rootTurnId].filter(value=>typeof value==='string'&&value)),turnKeys=[...turnIds].map(value=>p.threadId+':'+value);
        if(message.method==='turn/completed'){
          for(const key of turnKeys){this.finishedTurns.add(key);if(this.finishedTurns.size>2048)this.finishedTurns.delete(this.finishedTurns.values().next().value);}
          const current=this.liveTurns.get(p.threadId);
          const currentIds=new Set([current?.turnId,current?.rootTurnId].filter(value=>typeof value==='string'));
          for(const [key,request] of this.approvals)if(request.params?.threadId===p.threadId&&(!current||[...currentIds].some(value=>turnIds.has(value)))&&(request.params.turnId===undefined||turnIds.has(request.params.turnId)||currentIds.has(request.params.turnId)))this.approvals.delete(key);
        }
        if(this.state!=='stopping'&&typeof p.threadId==='string'&&typeof turnId==='string'){
          if(message.method==='turn/started'&&!turnKeys.some(key=>this.finishedTurns.has(key)))this.liveTurns.set(p.threadId,{threadId:p.threadId,turnId,rootTurnId:typeof rootTurnId==='string'?rootTurnId:turnId});
          else if(message.method==='turn/completed'){
            const current=this.liveTurns.get(p.threadId),currentIds=new Set([current?.turnId,current?.rootTurnId].filter(value=>typeof value==='string'));
            if(current&&[...currentIds].some(value=>turnIds.has(value)))this.liveTurns.delete(p.threadId);
          }
        }
        this.emit('notification', { method: message.method, params: message.params || {} });
      }
      return;
    }
    const pending = this.pending.get(String(message.id));
    if (!pending) return;
    this.pending.delete(String(message.id));
    clearTimeout(pending.timer);
    if (message.error) {
      const error = new Error(this.redact(message.error.message || 'Local engine request failed.'));
      error.code = message.error.code;
      pending.reject(error);
    } else pending.resolve(message.result);
  }

  _write(message) {
    if (!this.child || !this.child.stdin.writable || this.state === 'stopping' || this.state === 'stopped') throw new Error('Local engine is not running.');
    this.child.stdin.write(JSON.stringify(message) + '\n');
  }

  request(method, params = {}, options = {}) {
    if (!REQUEST_METHODS.has(method) && !NATIVE_METHODS.has(method)) return Promise.reject(new Error(`Engine method is not available in the local-only client: ${method}`));
    if (NATIVE_METHODS.has(method)) { try { validateNativeRequest(method, params, this.options); } catch (error) { return Promise.reject(error); } }
    if (this.state !== 'ready' && !(this.state === 'starting' && method === 'initialize')) return Promise.reject(new Error('Local engine is not ready.'));
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const persistentTerminal = method === 'command/exec' && params.tty === true && params.disableTimeout === true;
      const timer = persistentTerminal ? null : setTimeout(() => {
        this.pending.delete(String(id));
        reject(new Error(`Local engine ${method} timed out. The request was not retried.`));
      }, method === 'command/exec' && Number.isInteger(options.timeoutMs) ? Math.min(65000, Math.max(this.timeoutMs, options.timeoutMs)) : method==='thread/read'&&Number.isInteger(options.timeoutMs)?Math.max(100,Math.min(5000,options.timeoutMs)):this.timeoutMs);
      this.pending.set(String(id), { resolve, reject, timer });
      try { this._write({ id, method, params }); }
      catch (error) { clearTimeout(timer); this.pending.delete(String(id)); reject(error); }
    });
  }

  threadOptions() {
    const { cwd, model, baseUrl, apiKeyEnv } = this.options;
    const provider = { name: 'MyDex local API', base_url: baseUrl, wire_api: 'responses', requires_openai_auth: false, request_max_retries: 0, stream_max_retries: 0, stream_idle_timeout_ms: this.timeoutMs, capabilities: { external_web_access: false, remote_compaction: 'unsupported' } };
    if (apiKeyEnv) provider.env_key = apiKeyEnv;
    return {
      cwd, model, modelProvider: PROVIDER_ID,
      sandbox: 'workspace-write', approvalPolicy: 'on-request', approvalsReviewer: 'user',
      developerInstructions: 'Local-only Mydex. For file patch edits, call the bundled native patch helper through exec_command (retains the native sandbox and approval flow): node '+JSON.stringify(path.join(path.dirname(this.options.executablePath),'mydex-apply-patch.cjs'))+' --base64 <base64 UTF-8 *** Begin Patch ... *** End Patch>. Patch helper reads stdin too, but native Windows argv limit requires each patch <=12000 UTF-8 bytes; split larger patches. Use the selected project cwd. Do not run a cloud provider or change provider/model; spawned agents inherit the current local model.',
      config: { model_provider: PROVIDER_ID, model_providers: { [PROVIDER_ID]: provider }, review_model:model, model_context_window:this.options.contextWindow, model_auto_compact_token_limit:Math.floor(this.options.contextWindow*0.75), web_search: 'disabled', skills:{include_instructions:false}, agents:{enabled:!this.disableNativeAgents,max_concurrent_threads_per_session:1}, features:{default_mode_request_user_input:true,code_mode:true,apps:false,plugins:false,memories:false} },
    };
  }

  startThread() {
    return this.request('thread/start', { ...this.threadOptions(), allowProviderModelFallback: false, ephemeral: false, historyMode: 'paginated' });
  }

  async resumeThread(threadId) {
    if (this.state !== 'ready') throw Error('Local engine is not ready.');
    const rollout = prepareResume(this.options.home, this.options.cwd, threadId);
    return this.request('thread/resume', { ...this.threadOptions(), threadId, path: rollout, excludeTurns: true });
  }

  async sendTurn({ threadId, text, skillPaths = [], images = [], collaborationMode, expectedTurnId, clientUserMessageId }) {
    if (typeof threadId !== 'string' || !threadId || typeof text !== 'string' || text.length>1000000) return Promise.reject(new Error('Choose a thread and enter a message.'));
    if(!Array.isArray(images)||images.length>4)throw new Error('Choose at most four bounded local images.');
    let imageBytes=0;for(const image of images){imageBytes+=inspectDataImage(image).bytes;if(imageBytes>IMAGE_LIMITS.totalImageBytes)throw new Error('Local images exceed 8 MiB.');}
    if(!text.trim()&&!images.length)throw new Error('Choose a thread and enter a message.');
    let selected;
    try {
      if (!Array.isArray(skillPaths) || skillPaths.length > 16 || skillPaths.some(value => typeof value !== 'string')) throw new Error('Choose at most 16 local skill paths.');
      const available = skillPaths.length ? localSkills({ workspace: this.options.cwd, home: this.options.home }) : [];
      selected = [...new Set(skillPaths)].map(value => { const skill = available.find(item => item.path === value); if (!skill) throw new Error('The selected skill is outside the local skill roots.'); return { type: 'skill', name: skill.name, path: skill.path }; });
    } catch (error) { return Promise.reject(error); }
    const dataSkills = path.join(path.dirname(this.options.home), 'skills');
    if (selected.some(skill => { const relative = path.relative(dataSkills, skill.path); return relative && relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative); })) await this.request('skills/extraRoots/set', { extraRoots: [dataSkills] });
    const input=[...(text.trim()?[{ type: 'text', text, text_elements: [] }]:[]), ...images.map(url=>({type:'image',url})), ...selected];
    const mode=collaborationMode===undefined?undefined:normalizeCollaborationMode(collaborationMode,this.options.model);
    if(expectedTurnId!==undefined){
      if(typeof expectedTurnId!=='string'||!expectedTurnId||expectedTurnId.length>200||/[\u0000-\u001f]/.test(expectedTurnId))throw new Error('Choose the active turn to steer.');
      if(clientUserMessageId!==undefined&&(typeof clientUserMessageId!=='string'||!clientUserMessageId||clientUserMessageId.length>200||/[\u0000-\u001f]/.test(clientUserMessageId)))throw new Error('The message identifier is invalid.');
      const params={threadId,input,expectedTurnId,...(clientUserMessageId?{clientUserMessageId}:{}),...(mode?{collaborationMode:mode}:{})};
      return this.request('turn/steer',params);
    }
    return this.request('turn/start', { threadId, input, ...(mode?{collaborationMode:mode}:{}) });
  }

  steerTurn({threadId,text,expectedTurnId,skillPaths=[],images=[],collaborationMode,clientUserMessageId}={}){
    return this.sendTurn({threadId,text,expectedTurnId,skillPaths,images,collaborationMode,clientUserMessageId});
  }

  interrupt(value={}) {
    const {threadId}=value,turnId=value.nativeTurnId??value.turnId;
    if (!threadId || !turnId) return Promise.reject(new Error('No active turn to interrupt.'));
    return this.request('turn/interrupt', { threadId, turnId });
  }

  async interruptAll(rootActive) {
    const targets=new Map();
    for(const value of [...this.liveTurns.values(),rootActive])if(value&&typeof value.threadId==='string'&&value.threadId&&typeof (value.nativeTurnId??value.turnId)==='string'&&(value.nativeTurnId??value.turnId))targets.set(value.threadId+':'+(value.nativeTurnId??value.turnId),{threadId:value.threadId,turnId:value.nativeTurnId??value.turnId});
    const turns=[...targets.values()],results=await Promise.allSettled(turns.map(value=>this.interrupt(value)));
    return {interrupted:turns.filter((_,i)=>results[i].status==='fulfilled'),failed:turns.flatMap((value,i)=>results[i].status==='rejected'?[{...value,message:this.redact(results[i].reason?.message??results[i].reason)}]:[])};
  }

  respondApproval({ requestId, decision }) {
    const request = this.approvals.get(String(requestId));
    if (!request) throw new Error('This approval request is no longer pending.');
    if (!['accept', 'decline', 'cancel'].includes(decision)) throw new Error('Only a one-time approval, decline, or cancel is supported.');
    const type = APPROVAL_METHODS.get(request.method);
    if (!type) {
      if (decision === 'accept') throw new Error('This request type is not supported. It cannot be approved.');
      this._write({ id: request.id, error: { code: -32601, message: 'This request type is not supported by the local desktop client.' } });
    } else {
      const value = type === 'legacy' ? (decision === 'accept' ? 'approved' : decision === 'cancel' ? 'abort' : { denied: { rejection: 'Declined in MyDex.' } }) : decision;
      this._write({ id: request.id, result: { decision: value } });
    }
    this.approvals.delete(String(requestId));
    return { ok: true };
  }

  respondInput({requestId,answers}) {
    const request=this.approvals.get(String(requestId));
    if(!request||request.method!=='item/tool/requestUserInput')throw new Error('This input request is no longer pending or is not a question.');
    if(!answers||typeof answers!=='object'||Array.isArray(answers)||![Object.prototype,null].includes(Object.getPrototypeOf(answers)))throw new Error('Answers must be a question-ID mapping.');
    const questions=request.params?.questions;
    if(!Array.isArray(questions)||questions.length>20)throw new Error('The question request is invalid.');
    const ids=new Set();
    for(const question of questions){if(!question||typeof question.id!=='string'||!question.id||question.id.length>200||ids.has(question.id))throw new Error('The question request is invalid.');ids.add(question.id);}
    const values=Object.create(null),secrets=[];
    for(const id of Object.keys(answers)){
      if(!ids.has(id))throw new Error('An answer refers to an unknown question.');
      const answer=answers[id];
      if(!answer||typeof answer!=='object'||Array.isArray(answer)||Object.keys(answer).some(key=>key!=='answers')||!Array.isArray(answer.answers)||answer.answers.length>20||answer.answers.some(value=>typeof value!=='string'||value.length>10000))throw new Error('Each answer must contain a bounded string list.');
      values[id]={answers:[...answer.answers]};
      if(questions.find(question=>question.id===id).isSecret)secrets.push(...answer.answers.filter(Boolean));
    }
    if(Buffer.byteLength(JSON.stringify(values),'utf8')>200000)throw new Error('The input response is too large.');
    // Never emit or persist answers. Secret values also redact later error/diagnostic text.
    for(const value of secrets)if(!this._secrets.includes(value))this._secrets.push(value);
    this._secrets.sort((a,b)=>b.length-a.length);
    this._write({id:request.id,result:{answers:values}});
    this.approvals.delete(String(requestId));return {ok:true};
  }

  respondElicitation({ requestId, action, content } = {}) {
    const request = this.approvals.get(String(requestId));
    if (!request || request.method !== 'mcpServer/elicitation/request' || request.params?.mode !== 'form' || !this.localMcpServers.some(server => server.id === request.params.serverName)) throw new Error('This local MCP form is no longer pending or supported.');
    if (!['accept', 'decline', 'cancel'].includes(action)) throw new Error('Choose a one-time MCP form action.');
    const result = { action };
    if (action === 'accept') result.content = validateElicitationContent(request.params.requestedSchema, content ?? {});
    this._write({ id: request.id, result });
    this.approvals.delete(String(requestId)); return { ok: true };
  }

  _rejectPending(error) {
    for (const entry of this.pending.values()) { clearTimeout(entry.timer); entry.reject(error); }
    this.pending.clear();
  }

  _failed(error) {
    const safe = new Error(this.redact(error.message));
    this._rejectPending(safe);
    this.emit('diagnostic', { type: 'engine-error', message: safe.message });
    // A dead stdio channel cannot finish its tracked turns. Stop only this owned
    // process so the controller's existing exit path clears busy/child state.
    this.stop().catch(()=>{});
  }

  stop() {
    if (this._stopPromise) return this._stopPromise;
    this._stopPromise = this._stop().finally(() => { this._stopPromise = null; });
    return this._stopPromise;
  }

  async _stop() {
    this.liveTurns.clear();
    this.finishedTurns.clear();
    const child = this.child;
    if (!child) { this.state = 'stopped'; return; }
    this.state = 'stopping';
    this._rejectPending(new Error('Local engine stopped.'));
    this.approvals.clear();
    await new Promise(resolve => {
      let done = false;
      const finish = () => { if (done) return; done = true; clearTimeout(force); clearTimeout(deadline); resolve(); };
      child.once('close', finish);
      const force = setTimeout(() => { try { child.kill(); } catch {} }, 750);
      const deadline = setTimeout(() => { try { child.kill('SIGKILL'); } catch {} finish(); }, 2500);
      try { child.stdin.end(); } catch { finish(); }
    });
    if (this.child === child) this.child = null;
    this.state = 'stopped';
  }
}

module.exports = { Engine, PROVIDER_ID, childEnvironment };
