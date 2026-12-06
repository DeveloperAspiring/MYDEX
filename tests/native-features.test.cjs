'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const { NativeFeatures, validateNativeRequest, validateLocalMcpServers, validateElicitationContent, localSkills, localSkillRead } = require('../src/native-features.cjs');
const { Engine } = require('../src/engine.cjs');
const { validate, writeEngineConfig } = require('../src/settings.cjs');

function fixture(t) {
  const runs = path.resolve(__dirname, '../.build/test-runs/tool-check/native-features-unit'); fs.mkdirSync(runs, { recursive: true });
  const root = fs.mkdtempSync(path.join(runs, 'unit-')), workspace = path.join(root, 'workspace'), data = path.join(root, 'data'), home = path.join(data, 'engine');
  fs.mkdirSync(workspace, { recursive: true }); fs.mkdirSync(home, { recursive: true });
  const engine = new EventEmitter();
  engine.options = { cwd: workspace, home, executablePath: process.execPath, model: 'local-fixture' };
  engine.calls = []; engine.liveTurns = new Map(); engine.state = 'ready'; engine.redact = text => String(text);
  engine.threadOptions = () => ({ cwd: workspace, model: 'local-fixture', modelProvider: 'mydex_local', sandbox: 'workspace-write', approvalPolicy: 'on-request', approvalsReviewer: 'user', config: { model_provider: 'mydex_local' } });
  engine.request = async (method, params) => { engine.calls.push({ method, params }); if (method === 'thread/read') return { thread: { id: params.threadId, cwd: workspace, modelProvider: 'mydex_local' } }; if (method === 'thread/fork') return { thread: { id: 'forked', cwd: workspace }, modelProvider: 'mydex_local' }; return {}; };
  const native = new NativeFeatures({ engine, workspace, shellPath: process.execPath });
  t.after(() => native.dispose());
  return { root, data, home, workspace, engine, native };
}

test('terminal uses fixed sandbox/cwd, bounded output, streamed UTF-8 and explicit connection-owned cancellation', async t => {
  const { engine, native, workspace } = fixture(t);
  let finish;
  engine.request = async (method, params) => {
    engine.calls.push({ method, params });
    if (method === 'command/exec/terminate') { finish({ exitCode: 1, stdout: '', stderr: '' }); return {}; }
    validateNativeRequest(method, params, engine.options);
    return new Promise(resolve => { finish = resolve; });
  };
  const pending = native.terminalRun({ command: 'fixture only' });
  const request = engine.calls[0];
  assert.equal(request.params.cwd, workspace);
  assert.deepEqual(request.params.sandboxPolicy, { type: 'workspaceWrite', writableRoots: [workspace], networkAccess: false });
  assert.equal(request.params.timeoutMs, 15000);
  await assert.rejects(native.terminalRun({ command: 'second' }), /already running/);
  const bytes = Buffer.from('한글🙂');
  for (const chunk of [bytes.subarray(0, 2), bytes.subarray(2)]) engine.emit('notification', { method: 'command/exec/outputDelta', params: { processId: request.params.processId, stream: 'stdout', deltaBase64: chunk.toString('base64'), capReached: false } });
  engine.emit('notification', { method: 'command/exec/outputDelta', params: { processId: request.params.processId, stream: 'stderr', deltaBase64: Buffer.from('limited').toString('base64'), capReached: true } });
  assert.equal((await native.terminalCancel()).ok, true);
  const result = await pending;
  assert.equal(result.stdout, '한글🙂'); assert.equal(result.stderr, 'limited'); assert.equal(result.truncated, true); assert.equal(result.cancelled, true);
  assert.equal((await native.terminalCancel()).ok, false);
  for (const change of [{ cwd: path.dirname(workspace) }, { env: { TOKEN: 'x' } }, { disableTimeout: true }, { sandboxPolicy: { type: 'dangerFullAccess' } }, { timeoutMs: 60001 }]) assert.throws(() => validateNativeRequest('command/exec', { ...request.params, ...change }, engine.options));
});

test('fork/compact/review validate local thread ownership and keep cloud/rollback unavailable', async t => {
  const { engine, native, workspace } = fixture(t);
  assert.equal((await native.forkThread('local-thread')).thread.id, 'forked');
  const fork = engine.calls.find(call => call.method === 'thread/fork').params;
  assert.equal(fork.modelProvider, 'mydex_local'); assert.equal(fork.cwd, workspace); assert.equal(fork.sandbox, 'workspace-write');
  assert.deepEqual(await native.compactThread('local-thread'), { accepted: true, threadId: 'local-thread' });
  await native.reviewThread({ threadId: 'local-thread', target: { type: 'commit', sha: 'abcdef0' } });
  assert.deepEqual(engine.calls.at(-1).params.target, { type: 'commit', sha: 'abcdef0' });
  await assert.rejects(native.reviewThread({ threadId: 'local-thread', target: { type: 'baseBranch', branch: '--remote' } }), /branch/);
  engine.liveTurns.set('busy', { threadId: 'busy', turnId: 'turn' }); await assert.rejects(native.compactThread('busy'), /active/);
  engine.request = async () => ({ thread: { id: 'foreign', cwd: workspace, modelProvider: 'openai' } });
  await assert.rejects(native.forkThread('foreign'), /workspace\/provider/);
  assert.equal(native.capabilities().rollback, false); assert.equal(native.capabilities().skillsReadRpc, false);
  assert.equal(native.capabilities().revertBranch, true);
  await assert.rejects(native.revertThread({ threadId: 'foreign', beforeTurnId: 'turn' }), /new local branch/);
});

test('skill listing/reading touches only project and isolated data roots and selected skills use native user input', async t => {
  const { workspace, home, data, engine, native } = fixture(t);
  const projectSkill = path.join(workspace, '.agents/skills/one/SKILL.md'), dataSkill = path.join(data, 'skills/two/SKILL.md');
  for (const [file, name] of [[projectSkill, 'project-skill'], [dataSkill, 'data-skill']]) { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, `---\nname: ${name}\ndescription: Local fixture\n---\nLOCAL_SKILL_CONTENT\n`); }
  const outside = path.join(workspace, 'unlisted/SKILL.md'); fs.mkdirSync(path.dirname(outside)); fs.writeFileSync(outside, 'OUTSIDE');
  const skills = await native.skillsList(); assert.equal(skills.length, 2); assert.equal(engine.calls.length, 0, 'listing must not invoke native global skill discovery');
  assert.match((await native.skillsRead(skills[0].id)).content, /LOCAL_SKILL_CONTENT/);
  await assert.rejects(native.skillsRead(outside), /local workspace\/data/);
  const actual = new Engine({ executablePath: process.execPath, home, cwd: workspace, model: 'local-fixture', baseUrl: 'http://127.0.0.1:1234/v1' });
  actual.request = async (method, params) => ({ method, params });
  const turn = await actual.sendTurn({ threadId: 'thread', text: 'Use this chosen skill.', skillPaths: [projectSkill] });
  assert.deepEqual(turn.params.input[1], { type: 'skill', name: 'project-skill', path: projectSkill });
  assert.equal(turn.params.input[0].type, 'text');
  await assert.rejects(actual.sendTurn({ threadId: 'thread', text: 'No.', skillPaths: [outside] }), /outside/);
});

test('local MCP settings allow explicit stdio registrations only in the exact selected workspace', t => {
  const { workspace, home, root } = fixture(t);
  const server = { id: 'fixture', command: process.execPath, args: ['fixture.cjs'], workspace, enabled: true };
  const valid = validate({ model: 'local', workspace, localMcpServers: [server] }, workspace);
  const config = writeEngineConfig(home, { ...valid, timeoutMs: 1000 }, 'http://127.0.0.1:1234/v1');
  assert.match(config, /\[mcp_servers\."fixture"\]/); assert.match(config, /env_vars = \[\]/);
  assert.ok(!config.includes('bearer_token')); assert.ok(!config.includes('http_headers'));
  const second = path.join(root, 'second'); fs.mkdirSync(second);
  assert.ok(!writeEngineConfig(home, { ...valid, workspace: second }, 'http://127.0.0.1:1234/v1').includes('[mcp_servers.'));
  assert.ok(!writeEngineConfig(home, { ...valid, localMcpServers: [{ ...server, enabled: false }] }, 'http://127.0.0.1:1234/v1').includes('[mcp_servers.'));
  for (const change of [{ command: 'node' }, { command: '\\\\server\\share\\tool.exe' }, { args: ['--url=https://remote.test'] }, { url: 'http://127.0.0.1:1234' }, { env: { KEY: 'secret' } }, { enabled: undefined }]) assert.throws(() => validateLocalMcpServers([{ ...server, ...change }]));
});

test('typed MCP form responses validate required fields and reject URL/unknown-server requests without widening permissions', t => {
  const { workspace, home } = fixture(t);
  const server = { id: 'fixture', command: process.execPath, args: [], workspace, enabled: true };
  const engine = new Engine({ executablePath: process.execPath, home, cwd: workspace, model: 'local', baseUrl: 'http://127.0.0.1:1234/v1', localMcpServers: [server] });
  const writes = [], seen = []; engine._write = message => writes.push(message); engine.on('serverRequest', message => seen.push(message));
  const schema = { type: 'object', properties: { choice: { type: 'string', enum: ['one', 'two'] }, count: { type: 'integer', minimum: 0, maximum: 5 }, ok: { type: 'boolean' } }, required: ['choice'] };
  engine._message({ id: 1, method: 'mcpServer/elicitation/request', params: { mode: 'form', serverName: 'fixture', requestedSchema: schema } });
  assert.throws(() => engine.respondElicitation({ requestId: 1, action: 'accept', content: { choice: 'other' } }), /options/);
  assert.throws(() => engine.respondElicitation({ requestId: 1, action: 'accept', content: { choice: 'one', count: 0.5 } }), /number/);
  assert.throws(() => engine.respondElicitation({ requestId: 1, action: 'accept', content: { choice: 'one', extra: 'x' } }), /unknown/);
  engine.respondElicitation({ requestId: 1, action: 'accept', content: { choice: 'one', count: 2, ok: true } });
  assert.deepEqual({ ...writes.at(-1).result.content }, { choice: 'one', count: 2, ok: true });
  engine._message({ id: 2, method: 'mcpServer/elicitation/request', params: { mode: 'url', serverName: 'fixture', url: 'https://remote.test' } });
  engine._message({ id: 3, method: 'mcpServer/elicitation/request', params: { mode: 'form', serverName: 'unregistered', requestedSchema: schema } });
  assert.equal(seen.length, 1); assert.deepEqual(writes.slice(-2).map(write => write.result), [{ action: 'decline' }, { action: 'decline' }]);
  assert.throws(() => validateElicitationContent(schema, {}), /Required/);
  assert.throws(() => engine.respondApproval({ requestId: 4, decision: 'accept' }), /no longer/);
});

test('skills reject hard-linked files and never enumerate the original-profile global agents root', async t => {
  const { root, workspace, home } = fixture(t);
  const source = path.join(root, 'private-fixture.txt'), linked = path.join(workspace, '.agents/skills/linked/SKILL.md');
  fs.writeFileSync(source, 'PRIVATE_FIXTURE_MUST_NOT_BE_READ'); fs.mkdirSync(path.dirname(linked), { recursive: true }); fs.linkSync(source, linked);
  assert.equal(localSkills({ workspace, home }).length, 0);
  assert.throws(() => localSkillRead({ workspace, home }, linked), /local workspace\/data/);
  const engine = new Engine({ executablePath: process.execPath, home, cwd: workspace, model: 'local', baseUrl: 'http://127.0.0.1:1234/v1' });
  await assert.rejects(engine.sendTurn({ threadId: 'local', text: 'fixture', skillPaths: [linked] }), /outside/);
  const profile = path.join(root, 'fake-profile'), globalSkill = path.join(profile, '.agents/skills/private/SKILL.md'); fs.mkdirSync(path.dirname(globalSkill), { recursive: true }); fs.writeFileSync(globalSkill, 'GLOBAL_FIXTURE_MUST_NOT_BE_ENUMERATED');
  const previous = process.env.USERPROFILE;
  try { process.env.USERPROFILE = profile; assert.equal(localSkills({ workspace: profile, home }).length, 0); }
  finally { if (previous === undefined) delete process.env.USERPROFILE; else process.env.USERPROFILE = previous; }
});

test('unavailable MCP registrations remain readable but active selected startup and save enforce local files', t => {
  const { root, workspace, home } = fixture(t);
  const other = path.join(root, 'unavailable-project'), registration = { id: 'unavailable', command: path.join(root, 'missing.exe'), args: [], workspace: other, enabled: true };
  const settings = validate({ model: 'local', workspace, localMcpServers: [registration], contextWindow: 8192 }, workspace);
  assert.equal(settings.localMcpServers[0].id, 'unavailable'); assert.equal(settings.contextWindow, 8192);
  assert.ok(!writeEngineConfig(home, settings, 'http://127.0.0.1:1234/v1').includes('[mcp_servers.'));
  assert.throws(() => writeEngineConfig(home, { ...settings, localMcpServers: [{ ...registration, workspace }] }, 'http://127.0.0.1:1234/v1'));
  const config = writeEngineConfig(home, settings, 'http://127.0.0.1:1234/v1');
  assert.match(config, /model_context_window = 8192/); assert.match(config, /model_auto_compact_token_limit = 6144/); assert.match(config, /review_model = "local"/);
  for (const contextWindow of [0, 1023, 262145, 16384.5]) assert.throws(() => validate({ model: 'local', workspace, contextWindow }, workspace), /컨텍스트/);
});
