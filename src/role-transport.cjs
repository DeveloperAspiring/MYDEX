'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');

// Uppercase is outside the supported grammar for user-registered MCP IDs.
const ROLE_SERVER_ID = 'mydex_RoleBridge';
const MESSAGE = 'Mydex local role request';
const FRAME_LIMIT = 512 * 1024;
const ROLES = ['implementation', 'verification', 'troubleshooting'];
const EFFORTS = ['inherit', 'default', 'none', 'low', 'medium', 'high'];
const INPUT = {
  type: 'object', required: ['role', 'task'], additionalProperties: false,
  properties: {
    role: { type: 'string', enum: ROLES },
    task: { type: 'string', minLength: 1, maxLength: 100000 },
    model: { type: 'string', minLength: 1, maxLength: 256 },
    effort: { type: 'string', enum: EFFORTS },
  },
};
const FORM = { type: 'object', properties: { reply: { type: 'string' } }, required: ['reply'] };
const TOOL = {
  name: 'delegate',
  description: 'Delegate a bounded task to a local role chat using this project’s configured role model. Mydex returns the child chat ID and result or queue status. Automatic role delegation must be enabled in this project.',
  inputSchema: INPUT,
};

function roleTransportConfig({ enginePath, nodePath }) {
  const runtime = path.join(path.dirname(enginePath), 'mydex-web');
  const entry = path.join(runtime, 'role-transport.cjs');
  const packaged = process.versions.electron || fs.existsSync(entry);
  const script = packaged ? entry : __filename;
  const executable = packaged ? path.join(runtime, 'node.exe') : nodePath ?? process.execPath;
  if (!path.isAbsolute(executable) || !path.isAbsolute(script) ||
      !fs.statSync(executable).isFile() || !fs.statSync(script).isFile()) {
    throw Error('The bundled local role runtime is missing.');
  }
  // Only this app-owned server has an automatic approval rule. A role job still
  // requires the host’s project opt-in and the native caller’s active parent turn.
  return 'mcp_servers.' + ROLE_SERVER_ID + '={command=' + JSON.stringify(executable) +
    ',args=[' + JSON.stringify(script) + '],env_vars=[],enabled=true,enabled_tools=["delegate"],omit_tools_from=["code_mode","deferred"],' +
    'tools={delegate={approval_mode="approve"}},startup_timeout_sec=10,tool_timeout_sec=3600}';
}

function plain(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}
function validId(value) {
  return typeof value === 'string' && value.length > 0 && value.length <= 200 && !/[\x00-\x1f\x7f]/.test(value);
}
function validatedArguments(value) {
  if (!plain(value) || Object.keys(value).some(key => !Object.hasOwn(INPUT.properties, key)) ||
      !ROLES.includes(value.role) || typeof value.task !== 'string' || !value.task.trim() ||
      Buffer.byteLength(value.task) > 100000 || (value.model !== undefined &&
      (typeof value.model !== 'string' || !value.model.trim() || value.model.length > 256 || /[\x00-\x1f\x7f]/.test(value.model))) ||
      (value.effort !== undefined && !EFFORTS.includes(value.effort))) {
    throw Error('Invalid local role or task.');
  }
  return value;
}

function roleRequestFromElicitation(params) {
  const binding = params?._meta?.mydexRole;
  if (params?.serverName !== ROLE_SERVER_ID || params.mode !== 'form' || params.message !== MESSAGE ||
      params.environmentId != null || !plain(binding) || binding.version !== 1 ||
      !validId(binding.threadId) || binding.threadId !== params.threadId ||
      !validId(binding.turnId) || binding.turnId !== params.turnId || !validId(binding.callId)) {
    throw Error('The native engine could not identify the parent role request.');
  }
  return { namespace: 'mydex_roles', tool: 'delegate', threadId: binding.threadId, turnId: binding.turnId,
    callId: binding.callId, arguments: validatedArguments(binding.arguments) };
}

function roleElicitationResult(value) {
  // Omit the parent prompt and host paths from the tool result. Preserve the
  // stable job IDs so the chat can still locate a longer result in the panel.
  const response = {};
  for (const key of ['schemaVersion', 'status', 'jobId', 'parentThreadId', 'childThreadId', 'role', 'model',
    'actualModel', 'requestedEffort', 'effort', 'error', 'message', 'result']) {
    const entry = value?.[key];
    if (typeof entry === 'string') response[key] = entry.slice(0, key === 'result' ? 24000 : 1500);
    else if (entry === null || typeof entry === 'number') response[key] = entry;
  }
  if (!response.status) throw Error('The role runtime returned an invalid job.');
  return { action: 'accept', content: { reply: JSON.stringify(response) } };
}

function serve(input = process.stdin, output = process.stdout) {
  let buffer = '';
  const pending = new Map();
  const write = frame => output.write(JSON.stringify({ jsonrpc: '2.0', ...frame }) + '\n');
  const finish = (id, text, isError = false) => write({ id, result: { isError, content: [{ type: 'text', text }] } });
  function handle(frame) {
    const { id, method, params } = frame;
    if (!method) {
      const request = pending.get(id);
      if (!request) return;
      pending.delete(id);
      clearTimeout(request.timer);
      const reply = frame.result?.action === 'accept' && frame.result?.content?.reply;
      if (typeof reply === 'string') finish(request.id, reply);
      else finish(request.id, 'The local parent role request was declined or interrupted.', true);
      return;
    }
    if (method === 'notifications/cancelled') {
      for (const [key, request] of pending) if (request.id === params?.requestId) {
        clearTimeout(request.timer);
        pending.delete(key);
        write({ method: 'notifications/cancelled', params: { requestId: key } });
      }
      return;
    }
    if (id === undefined) return;
    if (method === 'initialize') {
      write({ id, result: { protocolVersion: '2025-06-18', capabilities: { tools: {} },
        serverInfo: { name: ROLE_SERVER_ID, version: '1' } } });
    } else if (method === 'tools/list') write({ id, result: { tools: [TOOL] } });
    else if (method === 'ping') write({ id, result: {} });
    else if (method === 'tools/call' && params?.name === 'delegate') {
      const metadata = params._meta;
      const turn = metadata?.['x-codex-turn-metadata'];
      let args;
      try { args = validatedArguments(params.arguments); } catch (error) { finish(id, error.message, true); return; }
      if (!validId(metadata?.callId) || !validId(metadata.threadId) || !validId(turn?.turn_id) ||
          metadata.threadId !== turn.thread_id || pending.size >= 4) {
        finish(id, 'The native engine could not identify the active parent call.', true); return;
      }
      const key = randomUUID();
      const timer = setTimeout(() => {
        pending.delete(key);
        write({ method: 'notifications/cancelled', params: { requestId: key } });
        finish(id, 'The local role request timed out. Check the job in Mydex before retrying.', true);
      }, 3599 * 1000);
      pending.set(key, { id, timer });
      write({ id: key, method: 'elicitation/create', params: { mode: 'form', message: MESSAGE,
        requestedSchema: FORM, _meta: { mydexRole: { version: 1, threadId: metadata.threadId, turnId: turn.turn_id,
          callId: metadata.callId, arguments: args } } } });
    } else write({ id, error: { code: -32601, message: 'Unsupported local role operation.' } });
  }
  input.setEncoding('utf8');
  input.on('data', chunk => {
    buffer += chunk;
    let end;
    while ((end = buffer.indexOf('\n')) !== -1) {
      const line = buffer.slice(0, end);
      buffer = buffer.slice(end + 1);
      if (!line.trim()) continue;
      if (Buffer.byteLength(line) > FRAME_LIMIT) { input.destroy(); break; }
      try { handle(JSON.parse(line)); }
      catch { write({ id: null, error: { code: -32600, message: 'Invalid local role request.' } }); }
    }
    if (Buffer.byteLength(buffer) > FRAME_LIMIT) input.destroy();
  });
  input.on('close', () => {
    for (const { timer } of pending.values()) clearTimeout(timer);
    pending.clear();
  });
}

if (require.main === module) serve();
module.exports = { ROLE_SERVER_ID, roleTransportConfig, roleRequestFromElicitation, roleElicitationResult };
