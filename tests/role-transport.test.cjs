'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { Controller } = require('../src/controller.cjs');
const { ChatSessions } = require('../src/chat-sessions.cjs');
const { validateLocalMcpServers } = require('../src/native-features.cjs');
const { ROLE_SERVER_ID, roleRequestFromElicitation, roleElicitationResult } = require('../src/role-transport.cjs');
const { hideRoleTool } = require('../src/tool-catalog.cjs');
const { createProductRoot, createProductResponses, waitFor } = require('./product-integration-fixture.cjs');

test('hiding the reserved role tool preserves personal MCP tools and prior tool results', () => {
  const namespace = 'mcp__' + ROLE_SERVER_ID;
  const role = { type: 'namespace', name: namespace, tools: [{ type: 'function', name: 'delegate' }] };
  const personal = { type: 'namespace', name: 'mcp__personal', tools: [{ type: 'function', name: 'delegate' }] };
  const history = { type: 'function_call', namespace, name: 'delegate', arguments: '{}', call_id: 'earlier' };
  const output = { type: 'function_call_output', call_id: 'earlier', output: 'Completed earlier' };
  const choice = { type: 'function', name: namespace + '__delegate' };
  const request = { tools: [role, personal], tool_choice: choice, input: [history, output,
    { type: 'additional_tools', tools: [choice, personal] }] };
  hideRoleTool(request);
  assert.deepEqual(request.tools, [personal]);
  assert.deepEqual(request.input, [history, output, { type: 'additional_tools', tools: [personal] }]);
  assert.equal(request.tool_choice, 'auto');
});

test('role MCP accepts only the reserved native server and a matching active call binding', () => {
  const binding = { version: 1, threadId: 'parent', turnId: 'turn', callId: 'call',
    arguments: { role: 'verification', task: 'Check the fixture' } };
  const params = { mode: 'form', serverName: ROLE_SERVER_ID, message: 'Mydex local role request',
    threadId: 'parent', turnId: 'turn', _meta: { mydexRole: binding } };
  assert.throws(() => validateLocalMcpServers([{ id: ROLE_SERVER_ID, enabled: true, command: process.execPath,
    args: [], workspace: __dirname }]));
  assert.deepEqual(roleRequestFromElicitation(params).arguments, binding.arguments);
  for (const change of [{ threadId: 'other' }, { turnId: 'other' }, { turnId: null }, { serverName: 'custom' },
    { mode: 'url' }, { environmentId: 'elsewhere' }, { message: 'Unrelated form' }]) {
    assert.throws(() => roleRequestFromElicitation({ ...params, ...change }));
  }
  for (const change of [{ threadId: 'other' }, { role: 'administrator' }, { task: 'a'.repeat(100001) },
    { task: '　　' }, { effort: 'unknown' }, { callId: 'forged' }]) {
    assert.throws(() => roleRequestFromElicitation({ ...params, _meta: { mydexRole: {
      ...binding, arguments: { ...binding.arguments, ...change } } } }));
  }
  const result = JSON.parse(roleElicitationResult({ status: 'completed', jobId: 'job', result: 'x'.repeat(80000),
    workspace: 'PRIVATE', task: 'PRIVATE' }).content.reply);
  assert.equal(result.jobId, 'job');
  assert.ok(result.result.length <= 24000);
  assert.equal(result.workspace, undefined);
  assert.equal(result.task, undefined);
});

const enginePath = process.env.MYDEX_ENGINE_EXE;
test('saved pre-role parent uses its original native turn for a serial, model-routed role handoff', {
  skip: !enginePath, timeout: 60000,
}, async t => {
  assert.ok(path.isAbsolute(enginePath) && !enginePath.split(/[\\/]/).some(part => /^(WindowsApps|\.codex)$/i.test(part)));
  const project = createProductRoot();
  const primary = 'mydex-product-fixture', verifier = 'mydex-verify-fixture';
  const marker = 'VERIFIED_BY_LOCAL_CHILD';
  const namespace = 'mcp__' + ROLE_SERVER_ID;
  const modelCalls = [];
  let reviewing = false;
  const hasRole = request => request.body.tools.some(tool => tool.name?.includes(ROLE_SERVER_ID));
  const fixture = await createProductResponses({ models: [primary, verifier], onStream(request, requests) {
    assert.equal(requests.filter(entry => !entry.released && !entry.closed).length, 1,
      'Only one local inference stream may be pending');
    modelCalls.push(request.body.model);
    if (request.body.model === verifier) {
      assert.equal(hasRole(request), false, 'Child received a delegation tool');
      request.release(marker);
      return;
    }
    if (reviewing) return;
    if (request.last.startsWith('Ordinary parent turn with delegation off')) {
      assert.equal(hasRole(request), false, 'Disabled parent received a delegation tool');
      assert.ok(request.body.tools.some(tool => tool.name?.endsWith('exec_command')), 'Native shell definition was lost');
      request.release('OK ' + request.last);
      return;
    }
    if (request.last === 'Remember the fixture apple.') {
      request.release('SAVED_APPLE');
      return;
    }
    assert.ok(request.user.includes('Remember the fixture apple.'), 'Saved native transcript was lost');
    const previous = request.body.input.find(item => item.type === 'function_call_output' && item.call_id === 'call_role_native');
    if (previous) {
      assert.match(JSON.stringify(previous), new RegExp(marker));
      request.release('Parent received ' + marker);
      return;
    }
    const direct = request.body.tools.find(tool => tool.type === 'function' && tool.name === namespace + '__delegate');
    const namespaced = request.body.tools.find(tool => tool.type === 'namespace' && tool.name === namespace);
    assert.ok(direct || namespaced?.tools.some(tool => tool.name === 'delegate'), 'The resumed parent did not receive the stdio role tool.');
    request.release({ type: 'function_call', id: 'fc_role_native', call_id: 'call_role_native',
      name: direct?.name ?? 'delegate', ...(namespaced ? { namespace } : {}),
      arguments: JSON.stringify({ role: 'verification', task: 'Verify the fixture apple.' }) });
  } });
  const make = (overrides = {}) => new Controller({ dataRoot: project.dataRoot, enginePath, defaultWorkspace: project.workspace, ...overrides });
  const legacy = make();
  let parent, sessions;
  t.after(async () => {
    try {
      await sessions?.close();
      legacy.features.stopScheduler();
      await legacy.stop();
    } finally {
      await fixture.close();
      project.cleanup();
    }
  });
  const settings = { model: primary, baseUrl: fixture.baseUrl, workspace: project.workspace, reasoningSupport: 'strata', timeoutMs: 15000 };
  await legacy.invoke('settings:save', settings);
  // A standalone controller has no role manager/tool registrations, like 0.15.
  const created = await legacy.invoke('chat:start', {});
  parent = created.thread.id;
  await legacy.invoke('chat:send', { threadId: parent, text: 'Remember the fixture apple.' });
  await waitFor(() => legacy.conversations.chat(parent).messages.some(message => message.text === 'SAVED_APPLE' && message.status === 'completed'),
    'Seed chat did not finish.');
  assert.equal(fixture.requests[0].body.tools.some(tool => tool.name?.includes(ROLE_SERVER_ID)), false);
  legacy.features.stopScheduler();
  await legacy.stop();

  const controller = make();
  sessions = new ChatSessions(controller, make);
  const restored = await sessions.invoke('chat:resume', { threadId: parent });
  assert.equal(restored.thread.id, parent);
  async function ordinaryTurn(index) {
    const text = 'Ordinary parent turn with delegation off ' + index;
    await sessions.invoke('chat:send', { threadId: parent, text });
    await waitFor(() => {
      if (fixture.errors.length) throw fixture.errors[0];
      return !controller.activeTurn && controller.conversations.chat(parent).messages.some(message => message.text === 'OK ' + text && message.status === 'completed');
    }, 'Disabled parent turn did not finish');
  }
  await ordinaryTurn(1);
  await sessions.invoke('role-agents:preferences:save', { projectId: created.conversation.projectId, enabled: true,
    roles: { verification: { model: verifier, effort: 'low' } } });
  const turn = await sessions.invoke('chat:send', { threadId: parent, text: 'Please delegate verification of the fixture apple.' });
  await waitFor(() => {
    if (fixture.errors.length) throw fixture.errors[0];
    const history = controller.conversations.chat(parent);
    assert.notEqual(history.status, 'failed', JSON.stringify(history.messages.slice(-2)));
    return !controller.activeTurn && history.messages.find(message => message.turnId === turn.turn.id &&
      message.text === 'Parent received ' + marker && message.status === 'completed');
  }, 'Role result did not reach its original parent turn.', 24000);
  assert.deepEqual(fixture.errors, []);
  assert.deepEqual(modelCalls, [primary, primary, primary, verifier, primary]);
  assert.equal(fixture.requests[3].body.reasoning.effort, 'low');
  const { jobs } = await sessions.invoke('role-agents:list', { threadId: parent });
  assert.equal(jobs.length, 1);
  assert.equal(jobs[0].status, 'completed');
  assert.equal(jobs[0].parentThreadId, parent);
  assert.notEqual(jobs[0].childThreadId, parent);
  assert.equal(jobs[0].result, marker);

  reviewing = true;
  const beforeReview = fixture.requests.length;
  await sessions.invoke('chat:review', { threadId: parent, target: { type: 'custom', instructions: 'Review the fixture apple.' } });
  const reviewRequest = await waitFor(() => fixture.requests[beforeReview], 'Native review did not request inference');
  assert.equal(hasRole(reviewRequest), false, 'Opted-in native review received a delegation tool');
  const denied = await controller.dynamicRoleTool({ namespace: 'mydex_roles', tool: 'delegate', threadId: parent,
    turnId: controller.activeTurn.turnId, arguments: { role: 'verification', task: 'Review must never dispatch this job.' } });
  assert.equal(denied.status, 'failed');
  reviewRequest.release(JSON.stringify({ findings: [], overall_correctness: 'patch is correct',
    overall_explanation: 'Fixture review completed.', overall_confidence_score: 1 }));
  await waitFor(() => !controller.activeTurn && controller.conversations.chat(parent).messages.some(message =>
    message.reviewEvent?.phase === 'exited'), 'Native review did not finish');
  reviewing = false;
  assert.equal((await sessions.invoke('role-agents:list', { threadId: parent })).jobs.length, 1);
  await sessions.invoke('role-agents:preferences:save', { projectId: created.conversation.projectId, enabled: false, roles: {} });
  await ordinaryTurn(2);
});
