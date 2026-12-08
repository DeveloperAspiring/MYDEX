'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { EventEmitter } = require('node:events');
const { WorkspaceServices } = require('./workspace-services.cjs');

const NATIVE_METHODS = new Set(['command/exec', 'command/exec/terminate', 'command/exec/write', 'command/exec/resize', 'thread/fork', 'thread/revert', 'thread/compact/start', 'review/start', 'skills/list', 'skills/extraRoots/set', 'mcpServerStatus/list']);
const OUTPUT_CAP = 256 * 1024;
const LOCAL_CAPABILITIES = Object.freeze({ terminal: true, fork: true, revertBranch: true, revertBranchRequiresHistoryMode: 'paginated', compact: true, review: true, skills: true, localMcp: true, rollback: false, skillsReadRpc: false, contextWindowConfigurable: true, source: 'copied-engine-target-protocol', localModelRequired: Object.freeze(['compact', 'review']), terminalTimeoutMs: 15000, terminalMaxTimeoutMs: 60000, outputBytesCap: OUTPUT_CAP });
const own = (value, key) => Object.prototype.hasOwnProperty.call(value, key);
const remote = value => /[a-z][a-z0-9+.-]*:\/\//i.test(value) || /^(?:\\\\|\/\/)/.test(value);

function localPath(value, label, { directory = false } = {}) {
  if (typeof value !== 'string' || !path.isAbsolute(value) || remote(value) || /[\u0000-\u001f]/.test(value)) throw new Error(`${label} must be an absolute local path.`);
  const real = fs.realpathSync(value);
  if (remote(real) || (directory ? !fs.statSync(real).isDirectory() : !fs.statSync(real).isFile())) throw new Error(`${label} is not available locally.`);
  return real;
}
function pathSyntax(value, label) {
  if (typeof value !== 'string' || !path.isAbsolute(value) || remote(value) || /[\u0000-\u001f]/.test(value)) throw new Error(`${label} must be an absolute local path.`);
  return path.resolve(value);
}
function samePath(a, b) { return path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase(); }
function inside(base, file) { const relative = path.relative(base, file); return !relative || (!relative.startsWith('..' + path.sep) && relative !== '..' && !path.isAbsolute(relative)); }

function localSkillRoots({ workspace, home }) {
  const selected = localPath(workspace, 'Workspace', { directory: true });
  const data = fs.realpathSync(path.dirname(home));
  return [[selected, path.join(selected, '.agents', 'skills')], [data, path.join(data, 'skills')]].flatMap(([base, folder]) => {
    if (!fs.existsSync(folder)) return [];
    const real = fs.realpathSync(folder);
    if (!inside(base, real)) throw new Error('Local skill roots cannot point outside the workspace/data directory.');
    // Reuse the project reader's system/auth/global-root and link protections.
    // In particular, selecting USERPROFILE must not enumerate ~/.agents/skills.
    try { new WorkspaceServices({ workspace: folder }); } catch { return []; }
    return [real];
  });
}

function localSkills(options) {
  const found = [], visited = new Set();
  function walk(root, folder, depth, reader) {
    if (depth > 4 || found.length >= 256) return;
    const real = fs.realpathSync(folder);
    if (!inside(root, real) || visited.has(real)) return;
    visited.add(real);
    for (const entry of fs.readdirSync(real, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      if (entry.isSymbolicLink()) continue;
      const file = path.join(real, entry.name);
      let resolved, stat; try { resolved = fs.realpathSync(file); stat = fs.statSync(resolved); } catch { continue; }
      if (!inside(root, resolved)) continue;
      if (stat.isDirectory()) walk(root, resolved, depth + 1, reader);
      else if (stat.isFile() && stat.nlink <= 1 && entry.name.toLowerCase() === 'skill.md' && stat.size <= 1024 * 1024 && found.length < 256) {
        let content; try { content = new TextDecoder('utf-8', { fatal: true }).decode(reader.bytes(path.relative(root, resolved), { maxBytes: 1024 * 1024 }).bytes); } catch { continue; }
        const front = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(content)?.[1] ?? '';
        const field = name => { const raw = new RegExp('^' + name + ':\\s*(.+)$', 'm').exec(front)?.[1]?.trim(); return raw?.replace(/^(["'])(.*)\1$/, '$2'); };
        found.push({ id: crypto.createHash('sha256').update(resolved).digest('hex').slice(0, 24), name: (field('name') || path.basename(path.dirname(resolved))).slice(0, 200), description: (field('description') || '').slice(0, 2000), path: resolved });
      }
    }
  }
  for (const root of localSkillRoots(options)) walk(root, root, 0, new WorkspaceServices({ workspace: root }));
  return found;
}

function localSkillRead(options, idOrPath) {
  const skills = localSkills(options);
  const skill = skills.find(value => value.id === idOrPath || value.path === idOrPath);
  if (!skill) throw new Error('Choose a skill in the local workspace/data skill list.');
  const real = fs.realpathSync(skill.path);
  const root = localSkillRoots(options).find(root => inside(root, real));
  if (!root || fs.statSync(real).size > 1024 * 1024) throw new Error('The local skill is outside its allowed root or too large.');
  const bytes = new WorkspaceServices({ workspace: root }).bytes(path.relative(root, real), { maxBytes: 1024 * 1024 }).bytes;
  return { skill, content: new TextDecoder('utf-8', { fatal: true }).decode(bytes) };
}

function validateLocalMcpServers(value = [], { checkFiles = false } = {}) {
  if (!Array.isArray(value) || value.length > 16) throw new Error('Local MCP servers must be a list of at most 16 registrations.');
  const ids = new Set();
  return value.map(server => {
    if (!server || typeof server !== 'object' || Array.isArray(server) || Object.keys(server).some(key => !['id', 'command', 'args', 'workspace', 'enabled'].includes(key))) throw new Error('Only local stdio MCP registration fields are supported.');
    if (typeof server.id !== 'string' || !/^[a-z][a-z0-9_-]{0,39}$/.test(server.id) || ['codex_apps', 'openai', 'chatgpt'].includes(server.id) || ids.has(server.id)) throw new Error('Choose a unique local MCP ID.');
    ids.add(server.id);
    const command = checkFiles ? localPath(server.command, 'MCP executable') : pathSyntax(server.command, 'MCP executable');
    if (process.platform === 'win32' && !/\.exe$/i.test(command)) throw new Error('A local MCP command must be an executable file.');
    if (!Array.isArray(server.args) || server.args.length > 64 || server.args.some(arg => typeof arg !== 'string' || arg.length > 4096 || /[\u0000-\u001f]/.test(arg) || remote(arg)) || Buffer.byteLength(JSON.stringify(server.args)) > 32768) throw new Error('MCP arguments must be bounded local strings without URLs or UNC paths.');
    if (typeof server.enabled !== 'boolean') throw new Error('A local MCP registration requires an explicit enabled choice.');
    return { id: server.id, command, args: [...server.args], workspace: checkFiles ? localPath(server.workspace, 'MCP workspace', { directory: true }) : pathSyntax(server.workspace, 'MCP workspace'), enabled: server.enabled };
  });
}

function selectedMcpServers(servers, workspace) {
  const checked = validateLocalMcpServers(servers);
  if (!checked.length) return [];
  const selected = pathSyntax(workspace, 'Workspace');
  return validateLocalMcpServers(checked.filter(server => server.enabled && samePath(server.workspace, selected)), { checkFiles: true });
}

function validateNativeRequest(method, params, options) {
  const p = params ?? {};
  if (!p || typeof p !== 'object' || Array.isArray(p)) throw new Error('Invalid native feature request.');
  const {validatePtyRequest,ownedId}=require('./interactive-terminal.cjs');
  if (ownedId(p.processId) || ['command/exec/write','command/exec/resize'].includes(method)) return validatePtyRequest(method,p,options);
  if (method === 'command/exec') {
    const allowed = new Set(['command', 'cwd', 'processId', 'sandboxPolicy', 'timeoutMs', 'outputBytesCap', 'streamStdoutStderr']);
    if (Object.keys(p).some(key => !allowed.has(key)) || !Array.isArray(p.command) || !p.command.length || p.command.length > 16 || p.command.some(arg => typeof arg !== 'string' || arg.includes('\0')) || Buffer.byteLength(JSON.stringify(p.command)) > 32000) throw new Error('Terminal commands require a bounded argv vector.');
    if (!samePath(localPath(p.cwd, 'Terminal workspace', { directory: true }), localPath(options.cwd, 'Workspace', { directory: true }))) throw new Error('Terminal cwd must remain the selected workspace.');
    const policy = p.sandboxPolicy;
    if (!policy || policy.type !== 'workspaceWrite' || policy.networkAccess !== false || !Array.isArray(policy.writableRoots) || policy.writableRoots.length !== 1 || !samePath(policy.writableRoots[0], options.cwd) || Object.keys(policy).some(key => !['type', 'networkAccess', 'writableRoots'].includes(key))) throw new Error('Terminal execution requires the local workspace sandbox with network disabled.');
    if (!/^mydex-terminal-[a-f0-9]{24}$/.test(p.processId ?? '') || !Number.isInteger(p.timeoutMs) || p.timeoutMs < 1000 || p.timeoutMs > 60000 || p.outputBytesCap !== OUTPUT_CAP || p.streamStdoutStderr !== true) throw new Error('Terminal limits cannot be disabled or widened.');
  } else if (method === 'command/exec/terminate') {
    if (Object.keys(p).some(key => key !== 'processId') || !/^mydex-terminal-[a-f0-9]{24}$/.test(p.processId ?? '')) throw new Error('Choose a connection-owned terminal process.');
  } else if (method === 'skills/list') {
    if (!Array.isArray(p.cwds) || p.cwds.length !== 1 || !samePath(p.cwds[0], options.cwd)) throw new Error('Skills must use the selected local workspace.');
  } else if (method === 'skills/extraRoots/set') {
    const root = path.join(path.dirname(options.home), 'skills');
    if (!Array.isArray(p.extraRoots) || p.extraRoots.some(value => !samePath(value, root))) throw new Error('Only isolated data/skills may be added.');
  } else if (method === 'thread/fork') {
    if (p.modelProvider !== 'mydex_local' || p.model !== options.model || !samePath(p.cwd, options.cwd) || p.sandbox !== 'workspace-write' || p.approvalPolicy !== 'on-request' || p.approvalsReviewer !== 'user' || p.path != null || p.experimentalPredictionMode || p.attachToSource) throw new Error('Forks must preserve the local model, workspace and permissions.');
  } else if (method === 'thread/revert') {
    if (Object.keys(p).some(key => !['threadId', 'beforeTurnId'].includes(key)) || [p.threadId, p.beforeTurnId].some(value => typeof value !== 'string' || !value || value.length > 200 || /[\u0000-\u001f]/.test(value))) throw new Error('Choose a bounded local thread and turn ID.');
  } else if (method === 'review/start') {
    if (!['uncommittedChanges', 'baseBranch', 'commit', 'custom'].includes(p.target?.type) || p.delivery !== 'inline') throw new Error('Only inline local review targets are supported.');
  }
}

function validateElicitationContent(schema, content) {
  if (!schema || schema.type !== 'object' || !schema.properties || typeof schema.properties !== 'object' || Array.isArray(schema.properties) || Object.keys(schema.properties).length > 64) throw new Error('Unsupported MCP form schema.');
  if (!content || typeof content !== 'object' || Array.isArray(content) || ![Object.prototype, null].includes(Object.getPrototypeOf(content))) throw new Error('MCP form content must be an object.');
  const required = schema.required ?? [];
  if (!Array.isArray(required) || required.some(key => typeof key !== 'string' || !own(schema.properties, key) || !own(content, key))) throw new Error('Required MCP form fields are missing.');
  const values = Object.create(null);
  function field(rule, value) {
    if (!rule || typeof rule !== 'object') throw new Error('Unsupported MCP form field.');
    const choices = rule.enum ?? rule.oneOf?.map(option => option.const) ?? rule.anyOf?.map(option => option.const);
    if (choices && (!Array.isArray(choices) || choices.some(choice => typeof choice !== 'string') || !choices.includes(value))) throw new Error('Choose one of the MCP form options.');
    const type = rule.type ?? (choices ? 'string' : null);
    if (type === 'string') {
      if (typeof value !== 'string' || value.length > Math.min(rule.maxLength ?? 10000, 10000) || value.length < (rule.minLength ?? 0)) throw new Error('Invalid MCP text field.');
    } else if (type === 'boolean') {
      if (typeof value !== 'boolean') throw new Error('Invalid MCP boolean field.');
    } else if (type === 'number' || type === 'integer') {
      if (typeof value !== 'number' || !Number.isFinite(value) || (type === 'integer' && !Number.isInteger(value)) || value < (rule.minimum ?? -Infinity) || value > (rule.maximum ?? Infinity)) throw new Error('Invalid MCP number field.');
    } else if (type === 'array') {
      if (!Array.isArray(value) || value.length > Math.min(rule.maxItems ?? 100, 100) || value.length < (rule.minItems ?? 0)) throw new Error('Invalid MCP list field.');
      value.forEach(item => field(rule.items, item));
    } else throw new Error('Unsupported MCP form field type.');
  }
  for (const key of Object.keys(content)) {
    if (!own(schema.properties, key)) throw new Error('An MCP answer refers to an unknown field.');
    field(schema.properties[key], content[key]); values[key] = structuredClone(content[key]);
  }
  if (Buffer.byteLength(JSON.stringify(values)) > 200000) throw new Error('MCP form content is too large.');
  return values;
}

class NativeFeatures extends EventEmitter {
  constructor({ engine, workspace, shellPath } = {}) {
    super();
    if (!engine || typeof engine.request !== 'function' || !engine.options) throw new Error('A local engine is required.');
    this.engine = engine;
    this.workspace = localPath(workspace, 'Workspace', { directory: true });
    new WorkspaceServices({ workspace: this.workspace });
    if (!samePath(this.workspace, localPath(engine.options.cwd, 'Engine workspace', { directory: true }))) throw new Error('Native features cannot switch the engine workspace.');
    this.shellPath = shellPath ?? path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    this.skills = new Map();
    this.forkedThreads = new Set();
    this.onNotice = notice => this.output(notice);
    engine.on('notification', this.onNotice);
  }

  capabilities() {
    return { ...LOCAL_CAPABILITIES, localModelRequired: [...LOCAL_CAPABILITIES.localModelRequired] };
  }

  output(notice) {
    const run = this.terminal;
    if (!run || notice.method !== 'command/exec/outputDelta' || notice.params?.processId !== run.processId) return;
    const p = notice.params;
    if (!['stdout', 'stderr'].includes(p.stream) || typeof p.deltaBase64 !== 'string') return;
    const bytes = Buffer.from(p.deltaBase64, 'base64');
    const available = OUTPUT_CAP - run[p.stream + 'Bytes'];
    if (bytes.length > available || p.capReached) run.truncated = true;
    const part = bytes.subarray(0, Math.max(0, available));
    run[p.stream].push(part); run[p.stream + 'Bytes'] += part.length;
    this.emit('terminal', { type: 'output', processId: run.processId, stream: p.stream, deltaBase64: part.toString('base64'), truncated: run.truncated });
  }

  async terminalRun({ command, timeoutMs = 15000 } = {}) {
    if (this.terminal) throw new Error('A local terminal command is already running.');
    if (typeof command !== 'string' || !command.trim() || command.includes('\0') || Buffer.byteLength(command) > 24000 || !Number.isInteger(timeoutMs) || timeoutMs < 1000 || timeoutMs > 60000) throw new Error('Enter a bounded local command and timeout of 1–60 seconds.');
    const run = { processId: 'mydex-terminal-' + crypto.randomBytes(12).toString('hex'), stdout: [], stderr: [], stdoutBytes: 0, stderrBytes: 0, truncated: false, cancelled: false };
    this.terminal = run;
    this.emit('terminal', { type: 'started', processId: run.processId });
    try {
      const result = await this.engine.request('command/exec', {
        command: [this.shellPath, '-NoLogo', '-NoProfile', '-NonInteractive', '-Command', command], cwd: this.workspace, processId: run.processId,
        sandboxPolicy: { type: 'workspaceWrite', writableRoots: [this.workspace], networkAccess: false }, timeoutMs, outputBytesCap: OUTPUT_CAP, streamStdoutStderr: true,
      }, { timeoutMs: timeoutMs + 5000 });
      if (!result || !Number.isInteger(result.exitCode)) throw new Error('The native terminal returned an invalid result.');
      const stdout = run.stdoutBytes ? Buffer.concat(run.stdout).toString('utf8') : result.stdout ?? '';
      const stderr = run.stderrBytes ? Buffer.concat(run.stderr).toString('utf8') : result.stderr ?? '';
      const value = { processId: run.processId, stdout: this.engine.redact(stdout), stderr: this.engine.redact(stderr), exitCode: result.exitCode, truncated: run.truncated, cancelled: run.cancelled };
      this.emit('terminal', { type: 'completed', ...value }); return value;
    } finally { if (this.terminal === run) this.terminal = null; }
  }

  async terminalCancel() {
    const run = this.terminal;
    if (!run) return { ok: false, processId: null };
    run.cancelled = true;
    await this.engine.request('command/exec/terminate', { processId: run.processId });
    return { ok: true, processId: run.processId };
  }

  async localThread(threadId) {
    if (typeof threadId !== 'string' || !threadId || threadId.length > 200) throw new Error('Choose a local thread.');
    const result = await this.engine.request('thread/read', { threadId, includeTurns: false });
    const thread = result?.thread;
    if (!thread || thread.id !== threadId || !thread.cwd || !samePath(localPath(thread.cwd, 'Thread workspace', { directory: true }), this.workspace) || (thread.modelProvider && thread.modelProvider !== 'mydex_local')) throw new Error('The thread does not belong to this local workspace/provider.');
    if (this.engine.liveTurns?.has(threadId)) throw new Error('Wait for the active local turn to finish.');
    return thread;
  }

  async forkThread(threadId) {
    await this.localThread(threadId);
    const result = await this.engine.request('thread/fork', { ...this.engine.threadOptions(), threadId, ephemeral: false, excludeTurns: false, attachToSource: false });
    if (!result?.thread?.id || !samePath(result.thread.cwd ?? result.cwd ?? this.workspace, this.workspace) || (result.modelProvider && result.modelProvider !== 'mydex_local')) throw new Error('The native fork did not preserve the local workspace/provider.');
    this.forkedThreads.add(result.thread.id);
    return result;
  }

  async revertThread({ threadId, beforeTurnId } = {}) {
    // Never rewrite the source chat: only a new branch created by this facade
    // can be pruned. This affects conversation history, never working files.
    if (!this.forkedThreads.has(threadId)) throw new Error('Create a new local branch before pruning conversation history.');
    if (typeof beforeTurnId !== 'string' || !beforeTurnId || beforeTurnId.length > 200 || /[\u0000-\u001f]/.test(beforeTurnId)) throw new Error('Choose the turn before which to branch.');
    const thread = await this.localThread(threadId);
    if (thread.historyMode !== 'paginated') throw new Error('Pruned branches require paginated history; existing legacy chats are preserved without migration.');
    return this.engine.request('thread/revert', { threadId, beforeTurnId });
  }

  async compactThread(threadId) { await this.localThread(threadId); await this.engine.request('thread/compact/start', { threadId }); return { accepted: true, threadId }; }

  async reviewThread({ threadId, target = { type: 'uncommittedChanges' } } = {}) {
    await this.localThread(threadId);
    if (!target || typeof target !== 'object' || Array.isArray(target) || !['uncommittedChanges', 'baseBranch', 'commit', 'custom'].includes(target.type)) throw new Error('Choose a local review target.');
    const value = { type: target.type };
    if (target.type === 'baseBranch') { if (typeof target.branch !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._/-]{0,199}$/.test(target.branch)) throw new Error('Invalid local base branch.'); value.branch = target.branch; }
    if (target.type === 'commit') { if (typeof target.sha !== 'string' || !/^[a-f0-9]{7,64}$/i.test(target.sha)) throw new Error('Invalid local commit SHA.'); value.sha = target.sha; }
    if (target.type === 'custom') { if (typeof target.instructions !== 'string' || !target.instructions.trim() || target.instructions.length > 20000) throw new Error('Invalid local review instructions.'); value.instructions = target.instructions; }
    return this.engine.request('review/start', { threadId, delivery: 'inline', target: value });
  }

  skillRoots() {
    return localSkillRoots({ workspace: this.workspace, home: this.engine.options.home });
  }

  async skillsList() {
    this.skills.clear();
    for (const skill of localSkills({ workspace: this.workspace, home: this.engine.options.home })) this.skills.set(skill.id, skill);
    return [...this.skills.values()];
  }

  async skillsRead(idOrPath) {
    return localSkillRead({ workspace: this.workspace, home: this.engine.options.home }, idOrPath);
  }

  async dispose() { try { if (this.terminal && this.engine.state === 'ready') await this.terminalCancel(); } finally { this.engine.off('notification', this.onNotice); } }
}

module.exports = { NativeFeatures, LOCAL_CAPABILITIES, NATIVE_METHODS, validateNativeRequest, validateLocalMcpServers, selectedMcpServers, validateElicitationContent, localSkills, localSkillRead };
