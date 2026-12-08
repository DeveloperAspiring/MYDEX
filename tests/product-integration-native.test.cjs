'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const { Controller } = require('../src/controller.cjs');
const { createProductResponses, createProductRoot, productGit, waitFor, writeGitReviewFixture } = require('./product-integration-fixture.cjs');

const executablePath = process.env.MYDEX_ENGINE_EXE;
const native = { skip: !executablePath, timeout: 45_000 };

async function start(t) {
  const { ChatSessions } = require('../src/chat-sessions.cjs');
  assert.ok(path.isAbsolute(executablePath), 'Use the explicit portable MYDEX_ENGINE_EXE.');
  assert.ok(!executablePath.split(/[\\/]/).some(part => /^(WindowsApps|\.codex)$/i.test(part)));
  const project = createProductRoot();
  const fixture = await createProductResponses();
  const create = (overrides = {}) => new Controller({
    dataRoot: project.dataRoot, defaultWorkspace: project.workspace, enginePath: executablePath, ...overrides,
  });
  const controller = create();
  const sessions = new ChatSessions(controller, create);
  const events = [];
  sessions.on('event', event => events.push(event));
  t.after(async () => {
    try {
      controller.features.stopScheduler();
      await sessions.close();
      await controller.stop();
    } finally {
      await fixture.close();
      project.cleanup();
    }
  });
  await sessions.invoke('settings:save', { baseUrl: fixture.baseUrl, model: fixture.model, workspace: project.workspace, timeoutMs: 17_000 });
  const invoke = (method, params = {}) => sessions.invoke(method, params);
  const chat = async () => (await invoke('chat:start')).thread.id;
  const progress = (threadId, phase, mark = 0) => waitFor(() => events.slice(mark).find(event =>
    event.type === 'turn-progress' && event.threadId === threadId && event.phase === phase), 'Expected ' + phase + ' for ' + threadId);
  const send = (threadId, text) => invoke('chat:send', { threadId, text });
  return { chat, controller, events, fixture, invoke, progress, project, send, sessions };
}

test('product chats keep independent running turns and target cancel to the owning conversation', native, async t => {
  const { invoke, chat, progress, send, fixture, events } = await start(t);
  const a = await chat();
  const first = await send(a, 'MYDEX_HOLD_A');
  const heldA = await fixture.waitForPrompt('MYDEX_HOLD_A');
  const b = await chat();
  assert.notEqual(a, b);
  const second = await send(b, 'MYDEX_HOLD_B');
  const heldB = await fixture.waitForPrompt('MYDEX_HOLD_B');
  assert.notEqual(first.turn.id, second.turn.id);
  await invoke('chat:resume', { threadId: a });
  assert.equal((await invoke('chat:status', { threadId: a })).active, true);
  await invoke('chat:resume', { threadId: b });
  assert.equal((await invoke('chat:status', { threadId: b })).active, true);

  const beforeCancel = events.length;
  await invoke('chat:cancel', { threadId: b });
  assert.equal((await progress(b, 'interrupted', beforeCancel)).turnId, second.turn.id);
  await waitFor(() => heldB.closed, 'Cancelling B should close its held stream.');
  assert.equal(heldA.closed, false);
  await invoke('chat:resume', { threadId: a });
  assert.equal((await invoke('chat:status', { threadId: a })).turnId, first.turn.id);

  const beforeRelease = events.length;
  heldA.release('MYDEX_PRODUCT_REPLY A completed');
  const finished = await progress(a, 'completed', beforeRelease);
  assert.equal(finished.turnId, first.turn.id);
  assert.deepEqual(heldA.user.filter(input => input.startsWith('MYDEX_')), ['MYDEX_HOLD_A']);
  assert.deepEqual(heldB.user.filter(input => input.startsWith('MYDEX_')), ['MYDEX_HOLD_B']);
  assert.deepEqual(fixture.errors, []);
});

test('product terminal streams real Windows PTY output, accepts keys and resize, and keeps ownership by chat', native, async t => {
  const { invoke, chat, events } = await start(t);
  const a = await chat();
  const b = await chat();
  await invoke('chat:resume', { threadId: a });
  const opened = await invoke('pty:open', { threadId: a, rows: 24, cols: 80 });
  assert.equal(opened.threadId, a);
  assert.equal(opened.active, true);
  assert.equal(await invoke('pty:get', { threadId: b }), null);
  await assert.rejects(invoke('pty:write', { threadId: b, data: 'exit\r' }));

  const snapshot = () => invoke('pty:get', { threadId: a });
  const output = async () => Buffer.from((await snapshot()).output, 'base64').toString('utf8');
  await waitFor(async () => /PS .+>/.test(await output()), 'The native PowerShell prompt did not stream.');
  await invoke('pty:resize', { threadId: a, rows: 29, cols: 105 });
  await invoke('pty:write', { threadId: a, data: "[Console]::WriteLine('MYDEX_' + 'PTY_WIDTH=' + [Console]::WindowWidth)\r" });
  await waitFor(async () => (await output()).includes('MYDEX_PTY_WIDTH=105'), 'PTY did not report the resized width after receiving input.');
  assert.ok(events.some(event => event.type === 'pty-output' && event.threadId === a && event.id === opened.id));
  assert.ok(!events.some(event => event.type === 'pty-output' && event.threadId === b));
  assert.equal((await snapshot()).id, opened.id);
  await invoke('pty:close', { threadId: a });
  await waitFor(async () => !(await snapshot()).active, 'PTY close never completed.');
  assert.ok(events.some(event => event.type === 'pty-exit' && event.threadId === a && event.id === opened.id));
  await assert.rejects(invoke('pty:write', { threadId: a, data: 'exit\r' }));
});

test('calendar schedule advances after one due execution in its saved chat without changing the current chat', native, async t => {
  const { invoke, chat, fixture, controller, events } = await start(t);
  const target = await chat();
  const current = await chat();
  const store = controller.features.workflows;
  const initial = new Date(2026, 11, 7, 9, 15);
  let clock = Number(initial);
  store.clock = () => clock;
  const next = new Date(2026, 11, 7, 9, 16);
  const saved = await invoke('workflows:save', { name: 'One product calendar run', prompt: 'MYDEX_CALENDAR_DUE',
    enabled: true, intervalMinutes: 0, targetThreadId: target, schedule: { type: 'weekly', time: '09:16', weekdays: [initial.getDay()] } });
  assert.equal(saved.nextRunAt, Number(next));
  const initialChatList = await invoke('chats:list');
  assert.equal(initialChatList.selectedThreadId, current);
  assert.equal(initialChatList.chats.length, 2);

  clock = Number(next);
  await controller.features.scheduler.tick();
  const terminalFailures = events.filter(event => event.type === 'feature-error');
  assert.deepEqual(terminalFailures, []);
  await fixture.waitForPrompt('MYDEX_CALENDAR_DUE');
  const after = await waitFor(async () => (await invoke('workflows:list')).workflows.find(workflow =>
    workflow.id === saved.id && workflow.lastStatus === 'completed'), 'Scheduled prompt did not complete in the saved chat.');
  assert.equal(after.lastStatus, 'completed');
  assert.equal(after.threadId, target);
  assert.ok(after.nextRunAt > clock);
  assert.equal((await invoke('chats:list')).selectedThreadId, current);
  assert.equal((await invoke('chats:list')).chats.length, 2);
  await controller.features.scheduler.tick();
  assert.equal(fixture.requests.filter(request => request.last === 'MYDEX_CALENDAR_DUE').length, 1);
  assert.ok(fs.existsSync(path.join(controller.dataRoot, 'workflows.json')));
});

test('product steering uses the live native turn and drains the edited queue into separate turns', native, async t => {
  const { invoke, chat, events, progress, fixture, send } = await start(t);
  const a = await chat();
  const first = await send(a, 'MYDEX_HOLD_A');
  const held = await fixture.waitForPrompt('MYDEX_HOLD_A');
  const initialQueue = await invoke('conversation-flow:queue:add', { threadId: a, text: 'MYDEX_QUEUE_FIRST' });
  const both = await invoke('conversation-flow:queue:add', { threadId: a, text: 'MYDEX_QUEUE_SECOND' });
  const secondId = both.queue.find(item => item.text === 'MYDEX_QUEUE_SECOND').id;
  await invoke('conversation-flow:queue:edit', { threadId: a, queueId: secondId, text: 'MYDEX_QUEUE_EDITED' });
  const reordered = await invoke('conversation-flow:queue:move', { threadId: a, queueId: secondId, position: 1 });
  assert.deepEqual(reordered.queue.map(item => item.text), ['MYDEX_QUEUE_EDITED', initialQueue.queue[0].text]);

  await assert.rejects(invoke('chat:steer', { threadId: a, text: 'MYDEX_STALE_STEER', expectedTurnId: '01a25034-f432-7b40-96a7-35a6b46dd682' }));
  const steered = await invoke('chat:steer', { threadId: a, text: 'MYDEX_STEER', expectedTurnId: first.turn.id });
  assert.equal(steered.turnId, first.turn.id);
  assert.ok(!fixture.requests.some(request => request.last.startsWith('MYDEX_QUEUE_')));
  const mark = events.length;
  held.release();
  const steerRequest = await fixture.waitForPrompt('MYDEX_STEER');
  const queuedSecond = await fixture.waitForPrompt('MYDEX_QUEUE_EDITED');
  const queuedFirst = await fixture.waitForPrompt('MYDEX_QUEUE_FIRST');
  assert.ok(steerRequest.user.includes('MYDEX_HOLD_A'));
  assert.ok(fixture.requests.indexOf(steerRequest) < fixture.requests.indexOf(queuedSecond));
  assert.ok(fixture.requests.indexOf(queuedSecond) < fixture.requests.indexOf(queuedFirst));
  const completed = await waitFor(() => {
    const matching = events.slice(mark).filter(event => event.type === 'turn-progress' && event.threadId === a && event.phase === 'completed');
    return matching.length === 3 && matching;
  }, 'Steered and queued turns did not complete separately.');
  assert.equal(completed[0].turnId, first.turn.id);
  assert.equal(new Set(completed.map(event => event.turnId)).size, 3);
  await waitFor(async () => !(await invoke('conversation-flow:get', { threadId: a })).queue.length, 'Accepted queue entries were not removed.');
  assert.ok(!fixture.requests.some(request => request.user.includes('MYDEX_STALE_STEER')));
});

test('native plan items stream and finish before an explicit return to implementation mode', native, async t => {
  const { invoke, chat, fixture, events, progress, send } = await start(t);
  const a = await chat();
  await assert.rejects(invoke('conversation-flow:mode:set', { threadId: a, mode: 'plan', confirmed: false }));
  await invoke('conversation-flow:mode:set', { threadId: a, mode: 'plan', confirmed: true });
  const mark = events.length;
  const started = await send(a, 'MYDEX_NATIVE_PLAN');
  const provider = await fixture.waitForPrompt('MYDEX_NATIVE_PLAN');
  assert.ok(provider.isPlan, 'The native engine did not select its Plan instructions.');
  await progress(a, 'completed', mark);
  const plan = events.slice(mark).filter(event => event.type === 'notification' && event.params?.turnId === started.turn.id);
  assert.ok(plan.some(event => event.method === 'item/plan/delta' && event.params.delta.includes('Inspect the fixture')));
  assert.ok(plan.some(event => event.method === 'item/completed' && event.params.item?.type === 'plan' &&
    event.params.item.text.includes('Confirm the result')));

  await invoke('conversation-flow:mode:set', { threadId: a, mode: 'default', confirmed: true });
  const executeMark = events.length;
  await send(a, 'MYDEX_IMPLEMENT_REVIEWED_PLAN');
  const execution = await fixture.waitForPrompt('MYDEX_IMPLEMENT_REVIEWED_PLAN');
  await progress(a, 'completed', executeMark);
  assert.equal(execution.isPlan, false);
});

test('explicit project memory reaches an opted-in sibling chat and stays out of fresh opt-out and other-project requests', native, async t => {
  const { invoke, chat, fixture, events, progress, project, send } = await start(t);
  const owner = await chat();
  const sibling = await chat();
  const control = await chat();
  const title = 'Product check fact', text = 'The local project marker is MEMORY_PRODUCT_CANARY.';
  await assert.rejects(invoke('conversation-flow:memory:settings', { threadId: owner, readMemories: false, contributeMemories: true }));
  await invoke('chat:resume', { threadId: owner });
  await assert.rejects(invoke('conversation-flow:memory:add', { threadId: owner, title, text, confirmed: true }));
  await invoke('conversation-flow:memory:settings', { threadId: owner, readMemories: false, contributeMemories: true });
  const memory = await invoke('conversation-flow:memory:add', { threadId: owner, title, text, confirmed: true });
  assert.ok(memory.id);
  await invoke('chat:resume', { threadId: sibling });
  assert.equal((await invoke('conversation-flow:get', { threadId: sibling })).readMemories, false);
  await invoke('conversation-flow:memory:settings', { threadId: sibling, readMemories: true, contributeMemories: false });

  const requested = async (id, prompt) => {
    await invoke('chat:resume', { threadId: id });
    const mark = events.length;
    await send(id, prompt);
    await progress(id, 'completed', mark);
    return waitFor(() => fixture.requests.find(request => request.last.endsWith(prompt)), 'No request for ' + prompt);
  };
  const included = await requested(sibling, 'MYDEX_MEMORY_OPT_IN');
  assert.ok(included.last.includes(text));
  const excluded = await requested(control, 'MYDEX_MEMORY_DEFAULT_OFF');
  assert.ok(excluded.user.every(input => !input.includes('MEMORY_PRODUCT_CANARY')));
  await invoke('projects:select', { path: project.otherWorkspace });
  const other = await chat();
  await invoke('conversation-flow:memory:settings', { threadId: other, readMemories: true, contributeMemories: false });
  assert.deepEqual((await invoke('conversation-flow:get', { threadId: other })).memories, []);
  const otherRequest = await requested(other, 'MYDEX_MEMORY_OTHER_PROJECT');
  assert.ok(otherRequest.user.every(input => !input.includes('MEMORY_PRODUCT_CANARY')));
});




test('loopback IDE pairing owns one project and synchronizes the current native chat', native, async t => {
  const { IdeBridge } = require('../src/ide-bridge.cjs');
  const { chat, fixture, project, sessions, events, progress, invoke } = await start(t);
  const ide = new IdeBridge(sessions);
  sessions.ide = ide;
  t.after(() => ide.close());
  const id = await chat();
  const file = 'ide-fixture.txt';
  fs.writeFileSync(path.join(project.workspace, file), 'IDE_FILE_CANARY\nIDE_SELECTION_CANARY\n');
  const [port, code] = (await ide.invoke('ide:pair', {})).code.split('.');
  const post = async (action, bearer, data = {}) => {
    const response = await fetch('http://127.0.0.1:' + port + '/' + action, { method: 'POST',
      headers: { authorization: 'Bearer ' + bearer, 'content-type': 'application/json' }, body: JSON.stringify(data) });
    return { status: response.status, body: await response.json() };
  };
  assert.equal((await post('pair', code, { workspace: project.otherWorkspace })).status, 400);
  const paired = await post('pair', code, { workspace: project.workspace });
  assert.equal(paired.status, 200);
  assert.equal((await post('pair', code, { workspace: project.workspace })).status, 403);
  const token = paired.body.token;
  assert.equal((await post('context', token, { files: ['../app-data/settings.json'] })).status, 400);
  const didShare = await post('context', token, { files: [file], selection: { path: file, line: 2, text: 'IDE_SELECTION_CANARY' } });
  assert.equal(didShare.status, 200);
  assert.deepEqual(didShare.body.files, [file]);
  assert.equal(didShare.body.selection, file);
  assert.equal((await post('send', token, { threadId: 'unowned', text: 'MYDEX_IDE_BAD' })).status, 400);

  const mark = events.length;
  const sent = await post('send', token, { threadId: id, text: 'MYDEX_IDE_SEND' });
  assert.equal(sent.status, 200);
  assert.equal(sent.body.threadId, id);
  await progress(id, 'completed', mark);
  const request = fixture.requests.find(value => value.last.startsWith('MYDEX_IDE_SEND'));
  assert.match(request?.last ?? '', /IDE_FILE_CANARY/);
  assert.match(request?.last ?? '', /L2\nIDE_SELECTION_CANARY/);
  const transcript = await post('chat', token);
  assert.equal(transcript.status, 200);
  assert.equal(transcript.body.threadId, id);
  assert.ok(transcript.body.messages.some(message => message.role === 'assistant' && message.text.startsWith('MYDEX_PRODUCT_REPLY')));

  await ide.invoke('ide:include', { enabled: false });
  const next = events.length;
  const plain = await post('send', token, { threadId: id, text: 'MYDEX_IDE_NO_CONTEXT' });
  assert.equal(plain.status, 200);
  assert.equal((await fixture.waitForPrompt('MYDEX_IDE_NO_CONTEXT')).last, 'MYDEX_IDE_NO_CONTEXT');
  await progress(id, 'completed', next);
  await invoke('projects:select', { path: project.otherWorkspace });
  assert.equal((await post('chat', token)).status, 403);
  await ide.invoke('ide:disconnect', {});
  assert.equal(ide.status().paired, false);
});



test('native conversation resumes after an actual Git worktree handoff and runs the reviewed setup command there', native, async t => {
  const { chat, events, fixture, invoke, progress, project, send } = await start(t);
  const review = writeGitReviewFixture(project.workspace);
  const relative = path.basename(review.file);
  fs.writeFileSync(review.file, review.before.join('\n') + '\n');
  productGit(project.workspace, ['branch', 'product-review']);
  const target = await invoke('git:worktree:create', { branch: 'product-review' });
  const id = await chat();
  const initial = events.length;
  await send(id, 'MYDEX_WORKTREE_SOURCE');
  await fixture.waitForPrompt('MYDEX_WORKTREE_SOURCE');
  await progress(id, 'completed', initial);

  fs.writeFileSync(review.file, review.after.join('\n') + '\n');
  const unstaged = await invoke('git:changes', { path: relative, staged: false });
  assert.equal(unstaged.hunks.length, 2);
  await invoke('git:patch', { path: relative, staged: false, hunkIndex: 0, expectedHash: unstaged.hash, action: 'stage' });
  const staged = await invoke('git:changes', { path: relative, staged: true });
  assert.match(staged.diff, /first scoped change/);
  assert.doesNotMatch(staged.diff, /second scoped change/);
  await invoke('git:patch', { path: relative, staged: true, hunkIndex: 0, expectedHash: staged.hash, action: 'unstage' });
  assert.equal(productGit(project.workspace, ['diff', '--cached']), '');
  const extra = 'untracked-fixture.txt';
  fs.writeFileSync(path.join(project.workspace, extra), 'handoff untracked fixture\n');

  const preview = await invoke('git:handoff:preview');
  const moved = await invoke('git:handoff', { threadId: id, destination: target.workspace, expectedStatusHash: preview.snapshotHash });
  assert.equal(moved.threadId, id);
  assert.deepEqual([...moved.changes].sort(), [relative, extra].sort());
  assert.equal(productGit(project.workspace, ['status', '--porcelain']), '');
  assert.equal(fs.readFileSync(path.join(target.workspace, relative), 'utf8'), review.after.join('\n') + '\n');
  assert.equal(fs.readFileSync(path.join(target.workspace, extra), 'utf8'), 'handoff untracked fixture\n');

  const resumed = await invoke('chat:resume', { threadId: id });
  assert.equal(resumed.thread.id, id);
  const after = events.length;
  await send(id, 'MYDEX_WORKTREE_TARGET');
  const provider = await fixture.waitForPrompt('MYDEX_WORKTREE_TARGET');
  await progress(id, 'completed', after);
  assert.ok(provider.user.includes('MYDEX_WORKTREE_SOURCE'), 'Native history no longer includes the original source turn.');
  assert.ok(provider.user.some(input => input.replaceAll('\\', '/').includes(target.workspace.replaceAll('\\', '/'))),
    'Provider did not receive the destination worktree as native context.');

  fs.mkdirSync(path.join(target.workspace, '.mydex'));
  const marker = 'setup-marker.txt';
  const command = "[IO.File]::WriteAllText((Join-Path (Get-Location) 'setup-marker.txt'), 'RUN_IN_TARGET')";
  fs.writeFileSync(path.join(target.workspace, '.mydex', 'environment.json'), JSON.stringify({ version: 1,
    actions: [{ id: 'qa-setup', title: 'Set up owned worktree fixture', command }],
  }));
  const environment = await invoke('project:environment');
  assert.equal(environment.actions[0].command, command);
  await assert.rejects(invoke('project:environment:run', { threadId: id, actionId: 'qa-setup', expectedHash: environment.hash }));
  assert.ok(!fs.existsSync(path.join(target.workspace, marker)));
  await invoke('project:environment:run', { threadId: id, actionId: 'qa-setup', expectedHash: environment.hash, confirmed: true });
  await waitFor(() => fs.existsSync(path.join(target.workspace, marker)), 'Approved setup command never created the owned fixture marker.');
  assert.equal(fs.readFileSync(path.join(target.workspace, marker), 'utf8'), 'RUN_IN_TARGET');
  assert.equal(fs.existsSync(path.join(project.workspace, marker)), false);
  await invoke('pty:close', { threadId: id });
  await waitFor(async () => !(await invoke('pty:get', { threadId: id })).active, 'Worktree setup terminal did not close.');
  fs.unlinkSync(path.join(target.workspace, marker));
  fs.unlinkSync(path.join(target.workspace, '.mydex', 'environment.json'));
  fs.rmdirSync(path.join(target.workspace, '.mydex'));

  const reversePreview = await invoke('git:handoff:preview');
  const reversed = await invoke('git:handoff', { threadId: id, destination: project.workspace, expectedStatusHash: reversePreview.snapshotHash });
  assert.equal(reversed.threadId, id);
  assert.deepEqual([...reversed.changes].sort(), [relative, extra].sort());
  assert.equal(productGit(target.workspace, ['status', '--porcelain']), '');
  assert.equal(fs.readFileSync(review.file, 'utf8'), review.after.join('\n') + '\n');
  assert.equal(fs.readFileSync(path.join(project.workspace, extra), 'utf8'), 'handoff untracked fixture\n');

  assert.equal((await invoke('chat:resume', { threadId: id })).thread.id, id);
  const back = events.length;
  await send(id, 'MYDEX_WORKTREE_RETURN');
  const returned = await fixture.waitForPrompt('MYDEX_WORKTREE_RETURN');
  await progress(id, 'completed', back);
  assert.ok(returned.user.includes('MYDEX_WORKTREE_SOURCE'));
  assert.ok(returned.user.includes('MYDEX_WORKTREE_TARGET'));
  const latestContext = returned.user.filter(input => input.startsWith('<environment_context>')).at(-1) || '';
  assert.ok(latestContext.replaceAll('\\', '/').includes(project.workspace.replaceAll('\\', '/')),
    'After the return handoff the latest native context must identify the starting worktree.');
});

test('opted-in automatic memory extraction persists only structured knowledge for a sibling chat', native, async t => {
  const { chat, events, fixture, invoke, progress, project, send } = await start(t);
  const a = await chat();
  await invoke('conversation-flow:memory:settings', { threadId: a, readMemories: true, contributeMemories: true });
  await invoke('conversation-flow:queue:add', { threadId: a, text: 'MYDEX_AUTOMATIC_MEMORY_QUEUE_FOLLOWUP' });
  const mark = events.length;
  await send(a, 'MYDEX_LEARN_AUTOMATIC with PRIVATE_TRANSCRIPT_TEST_CANARY');
  await progress(a, 'completed', mark);
  const memory = await waitFor(async () => (await invoke('conversation-flow:get', { threadId: a })).memories.find(item =>
    item.text.includes('AUTOMATIC_MEMORY_CANARY')), 'Opted-in native turn did not produce a structured project memory.');
  assert.equal(memory.title, 'Fixture naming');
  const [extraction] = fixture.memoryRequests;
  assert.equal(extraction.body.store, false);
  assert.ok(extraction.sample.some(message => message.speaker === 'assistant'));
  assert.ok(extraction.sample.some(message => message.speaker === 'user' && message.text.includes('PRIVATE_TRANSCRIPT_TEST_CANARY')));
  const state = fs.readFileSync(path.join(project.dataRoot, 'conversation-flow.json'), 'utf8');
  assert.match(state, /AUTOMATIC_MEMORY_CANARY/);
  assert.doesNotMatch(state, /PRIVATE_TRANSCRIPT_TEST_CANARY|MYDEX_LEARN_AUTOMATIC/);
  const followup = await waitFor(() => fixture.requests.find(request => request.last.endsWith('MYDEX_AUTOMATIC_MEMORY_QUEUE_FOLLOWUP')),
    'Queue never continued after approved automatic memory extraction.');
  assert.match(JSON.stringify(followup.body.input), /AUTOMATIC_MEMORY_CANARY/);
  await waitFor(() => fixture.memoryRequests.length === 2, 'The same-chat opted-in follow-up never finished.');

  const b = await chat();
  await invoke('conversation-flow:memory:settings', { threadId: b, readMemories: true, contributeMemories: false });
  const siblingMark = events.length;
  await send(b, 'MYDEX_AUTOMATIC_MEMORY_READER');
  const incoming = await waitFor(() => fixture.requests.find(request => JSON.stringify(request.body.input).includes('MYDEX_AUTOMATIC_MEMORY_READER')),
    'Sibling with project memory enabled did not reach the local provider.');
  await progress(b, 'completed', siblingMark);
  assert.match(JSON.stringify(incoming.body.input), /AUTOMATIC_MEMORY_CANARY/);
  assert.doesNotMatch(JSON.stringify(incoming.body.input), /PRIVATE_TRANSCRIPT_TEST_CANARY/);
  assert.equal(fixture.memoryRequests.length, 2);
});

test('concurrent projects isolate the app-server, terminal, file readers, IDE context and approval requests', native, async t => {
  const { IdeBridge } = require('../src/ide-bridge.cjs');
  const { invoke, chat, project, progress, events, fixture, send, sessions } = await start(t);
  const ide = new IdeBridge(sessions);
  sessions.ide = ide;
  t.after(() => ide.close());

  const name = 'scope-fixture.txt';
  fs.writeFileSync(path.join(project.workspace, name), 'PROJECT_A_SCOPE_CANARY');
  fs.writeFileSync(path.join(project.otherWorkspace, name), 'PROJECT_B_SCOPE_CANARY');
  const a = await chat();
  const firstOwner = sessions.current;
  const [port, code] = (await ide.invoke('ide:pair', {})).code.split('.');
  const ideRequest = async (action, key, payload = {}) => {
    const response = await fetch('http://127.0.0.1:' + port + '/' + action, { method: 'POST',
      headers: { authorization: 'Bearer ' + key, 'content-type': 'application/json' }, body: JSON.stringify(payload) });
    return { status: response.status, body: await response.json() };
  };
  const paired = await ideRequest('pair', code, { workspace: project.workspace });
  assert.equal(paired.status, 200);
  const token = paired.body.token;
  assert.equal((await ideRequest('context', token, { files: [name] })).status, 200);
  await send(a, 'MYDEX_CROSS_APPROVAL_A');
  const approval = await waitFor(() => events.find(event => event.type === 'approval' && event.params?.threadId === a),
    'Project A escalated fixture did not expose its own real native approval.');
  assert.match(approval.params.command ?? '', /UNAPPROVED_FIXTURE_COMMAND/);

  await invoke('projects:select', { path: project.otherWorkspace });
  const b = await chat();
  assert.notEqual(sessions.current, firstOwner);
  assert.notEqual(sessions.current.engine, firstOwner.engine);
  assert.equal(sessions.current.engine.options.cwd, project.otherWorkspace);
  assert.equal(firstOwner.engine.options.cwd, project.workspace);
  assert.equal((await ideRequest('chat', token)).status, 403);
  await assert.rejects(invoke('approval:respond', { requestId: approval.id, decision: 'decline' }));
  assert.equal(firstOwner.activeTurn.threadId, a);
  assert.equal((await invoke('workspace:read', { path: name })).content, 'PROJECT_B_SCOPE_CANARY');
  await assert.rejects(invoke('workspace:read', { path: path.join(project.workspace, name) }));
  const bStart = events.length;
  await send(b, 'MYDEX_PROJECT_B_TURN');
  const bProvider = await fixture.waitForPrompt('MYDEX_PROJECT_B_TURN');
  await progress(b, 'completed', bStart);
  assert.ok(bProvider.user.some(value => value.startsWith('<environment_context>') && value.includes(project.otherWorkspace)));
  assert.ok(bProvider.user.every(value => !value.includes('PROJECT_A_SCOPE_CANARY')));
  const bTerminal = await invoke('pty:open', { threadId: b });
  const output = async () => Buffer.from((await invoke('pty:get', { threadId: b })).output, 'base64').toString('utf8');
  await waitFor(async () => /PS .+>/.test(await output()), 'Project B shell did not start.');
  await invoke('pty:write', { threadId: b, data: "[Console]::WriteLine((Get-Content -LiteralPath 'scope-fixture.txt'))\r" });
  await waitFor(async () => (await output()).includes('PROJECT_B_SCOPE_CANARY'), 'Project B shell did not read its own worktree file.');
  assert.doesNotMatch(await output(), /PROJECT_A_SCOPE_CANARY/);
  await assert.rejects(invoke('pty:close', { threadId: a }));
  assert.equal((await invoke('pty:get', { threadId: b })).id, bTerminal.id);
  await invoke('pty:close', { threadId: b });

  const restored = await invoke('chat:resume', { threadId: a });
  assert.equal(sessions.current, firstOwner);
  assert.ok(restored.pendingCards.some(card => card.id === approval.id));
  assert.equal((await invoke('workspace:read', { path: name })).content, 'PROJECT_A_SCOPE_CANARY');
  const aFinish = events.length;
  await invoke('approval:respond', { requestId: approval.id, decision: 'decline' });
  await progress(a, 'completed', aFinish);
  const aRequests = fixture.requests.filter(request => request.last.startsWith('MYDEX_CROSS_APPROVAL_A'));
  assert.ok(aRequests.length >= 2);
  assert.match(aRequests[0].last, /PROJECT_A_SCOPE_CANARY/);
  assert.doesNotMatch(aRequests[0].last, /PROJECT_B_SCOPE_CANARY/);
  assert.ok(aRequests.slice(1).some(request => (request.body.input ?? []).some(item => item.type === 'function_call_output')));
});

test('loopback browser routing rejects a hidden workspace descriptor, restores it on return and revokes it on clear or quit', async t => {
  const { ProjectBrowserRoutes } = require('../src/project-browser-routes.cjs');
  const { forwardBrowserCall } = require('../src/browser-panel-bridge.cjs');
  const root = createProductRoot();
  const browserCalls = [];
  const sessions = { current: null };
  function select(workspace) {
    sessions.current = { settings: () => ({ workspace }),
      web: { status: () => ({ enabled: true, browserEnabled: true }), panelConfig: value => ({ workspace: value }) } };
  }
  const panel = {
    configure(value) { this.scope = value.workspace; },
    tool(action) { browserCalls.push({ action, workspace: this.scope }); return { text: path.basename(this.scope) }; },
  };
  const routes = new ProjectBrowserRoutes(sessions, panel);
  t.after(async () => { await routes.close(); root.cleanup(); });
  select(root.workspace);
  const a = await routes.prepare(root.workspace);
  assert.deepEqual(await forwardBrowserCall(a, 'browser_read', {}), { text: 'workspace-a' });
  select(root.otherWorkspace);
  const b = await routes.prepare(root.otherWorkspace);
  await assert.rejects(forwardBrowserCall(a, 'browser_read', {}));
  assert.deepEqual(await forwardBrowserCall(b, 'browser_read', {}), { text: 'workspace-b' });
  assert.equal(browserCalls.length, 2, 'Hidden workspace reached the visible panel.');
  select(root.workspace);
  assert.deepEqual(routes.descriptor(root.workspace), a);
  assert.deepEqual(await forwardBrowserCall(a, 'browser_read', {}), { text: 'workspace-a' });
  await routes.revoke(root.workspace);
  await assert.rejects(forwardBrowserCall(a, 'browser_read', {}));
  const regenerated = await routes.prepare(root.workspace);
  assert.notDeepEqual(regenerated, a);
  assert.deepEqual(await forwardBrowserCall(regenerated, 'browser_read', {}), { text: 'workspace-a' });
  await routes.close();
  await assert.rejects(forwardBrowserCall(regenerated, 'browser_read', {}));
  await assert.rejects(forwardBrowserCall(b, 'browser_read', {}));
});

test('a cold scheduled chat and a cold foreground chat both start while preserving both native IDs', native, async t => {
  const { invoke, chat, fixture, controller, events, progress, send } = await start(t);
  const a = await chat();
  const b = await chat();
  assert.equal((await invoke('chats:list')).selectedThreadId, b);
  const store = controller.features.workflows;
  let now = Number(new Date(2026, 11, 7, 9, 15));
  store.clock = () => now;
  const workflow = await invoke('workflows:save', { name: 'Parallel cold target fixture', prompt: 'MYDEX_HOLD_A',
    enabled: true, targetThreadId: a, schedule: { type: 'daily', time: '09:16' } });
  now = workflow.nextRunAt;
  await controller.features.scheduler.tick();
  const heldA = await fixture.waitForPrompt('MYDEX_HOLD_A');
  assert.equal((await invoke('chats:list')).selectedThreadId, b);

  const firstB = await send(b, 'MYDEX_HOLD_B');
  const heldB = await fixture.waitForPrompt('MYDEX_HOLD_B');
  assert.equal(heldA.closed, false);
  assert.equal((await invoke('chat:status', { threadId: b })).turnId, firstB.turn.id);
  const resumedA = await invoke('chat:resume', { threadId: a });
  assert.equal(resumedA.thread.id, a);
  assert.equal(resumedA.progress.active, true);
  const aMark = events.length;
  heldA.release('MYDEX_CRON_A_COMPLETE');
  await progress(a, 'completed', aMark);
  assert.equal((await invoke('workflows:list')).workflows.find(item => item.id === workflow.id).threadId, a);
  assert.equal(heldB.closed, false);

  const resumedB = await invoke('chat:resume', { threadId: b });
  assert.equal(resumedB.thread.id, b);
  assert.equal(resumedB.progress.turnId, firstB.turn.id);
  assert.equal(resumedB.progress.active, true);
  const bMark = events.length;
  heldB.release('MYDEX_FOREGROUND_B_COMPLETE');
  await progress(b, 'completed', bMark);
});
