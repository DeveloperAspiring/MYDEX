'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { Controller } = require('../src/controller.cjs');
const { createResponsesFixture } = require('./helpers/responses-fixture.cjs');
const enginePath = process.env.MYDEX_ENGINE_EXE;

test('Controller + private proxy + copied native engine complete a local tool turn', { skip: !enginePath, timeout: 45000 }, async t => {
  const runRoot = path.resolve(__dirname, '../.build/test-runs/agents/engine-impl/controller-runs'); fs.mkdirSync(runRoot, { recursive: true });
  const root = fs.mkdtempSync(path.join(runRoot, 'native-'));
  const workspace = path.join(root, 'workspace'); const dataRoot = path.join(root, 'data');
  const apiKey = crypto.randomBytes(20).toString('hex');
  const previousKey = process.env.MYDEX_CONTROLLER_FIXTURE_KEY;
  process.env.MYDEX_CONTROLLER_FIXTURE_KEY = apiKey;
  const fixture = await createResponsesFixture({ workspace, apiKey });
  const c = new Controller({ dataRoot, defaultWorkspace: workspace, enginePath });
  const events = [];
  c.on('event', e => {
    events.push(e);
    if (e.type === 'approval') {
      const known = e.method === 'item/commandExecution/requestApproval' && JSON.stringify(e.params).includes('Get-Content') && JSON.stringify(e.params).includes('mydex-fixture.txt');
      c.invoke('approval:respond', { requestId: e.id, decision: known ? 'accept' : 'decline' }).catch(() => {});
    }
  });
  t.after(async () => { await c.stop(); await fixture.close(); if (previousKey === undefined) delete process.env.MYDEX_CONTROLLER_FIXTURE_KEY; else process.env.MYDEX_CONTROLLER_FIXTURE_KEY = previousKey; fs.rmSync(root, { recursive: true, force: true }); });
  await c.invoke('settings:save', { baseUrl: fixture.baseUrl, model: fixture.state.model, workspace, timeoutMs: 15000, apiKeyEnv: 'MYDEX_CONTROLLER_FIXTURE_KEY' });
  assert.deepEqual(await c.invoke('models:list'), { models: [{ id: fixture.state.model }] });
  assert.equal((await c.invoke('connection:test')).inferenceChecked, true);
  const { thread } = await c.invoke('chat:start');
  const done = new Promise((resolve, reject) => {
    const timer = setTimeout(() => { c.off('event', onEvent); reject(new Error('Controller native turn timed out.')); }, 25000);
    function onEvent(e) { if (e.type === 'notification' && e.method === 'turn/completed') { clearTimeout(timer); c.off('event', onEvent); resolve(e.params); } }
    c.on('event', onEvent);
  });
  await c.invoke('chat:send', { threadId: thread.id, text: 'Read the controlled mydex-fixture.txt with a local tool, then report success.' });
  assert.equal((await done).turn.status, 'completed');
  assert.equal(fixture.state.toolOutputSeen, true);
  assert.equal(fixture.state.streamRequests, 2);
  assert.ok(events.some(e => e.type === 'notification' && e.method === 'item/agentMessage/delta' && e.params.delta.includes('로컬 도구 확인 완료')));
  for (const req of fixture.state.requests) { assert.equal(req.hasReasoning, false); assert.equal(req.hasServiceTier, false); assert.equal(req.store, false); assert.equal(req.model, fixture.state.model); assert.equal(req.authorizationValid, true); }
  assert.equal(fs.existsSync(path.join(dataRoot, 'engine', 'auth.json')), false);
  assert.ok(!fs.readFileSync(path.join(dataRoot, 'settings.json'), 'utf8').includes(apiKey));
  assert.ok(!fs.readFileSync(path.join(dataRoot, 'engine', 'config.toml'), 'utf8').includes(apiKey));
  t.diagnostic(JSON.stringify({ upstreamRequests: fixture.state.requests.length, streamRequests: 2, toolOutputSeen: true, fieldsRemoved: ['reasoning', 'service_tier'], store: false, selectedLocalKeyInjected: true, authFileCreated: false }));
});
