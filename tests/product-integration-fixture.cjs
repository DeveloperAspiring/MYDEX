'use strict';

const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');

const model = 'mydex-product-fixture';

async function waitFor(read, description, ms = 12_000) {
  const deadline = Date.now() + ms;
  do {
    const value = await read();
    if (value) return value;
    await delay(25);
  } while (Date.now() < deadline);
  assert.fail(description);
}

function openResponsesStream(res, id, responseModel = model) {
  res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
  const response = { id: 'resp_product_' + id, object: 'response', model: responseModel, status: 'in_progress', output: [] };
  const emit = (type, extra) => res.write('event: ' + type + '\ndata: ' + JSON.stringify({ type, ...extra }) + '\n\n');
  emit('response.created', { response });
  return value => {
    let item = value;
    if (typeof value === 'string') {
      const item_id = 'msg_product_' + id;
      const part = { type: 'output_text', text: value, annotations: [] };
      item = { id: item_id, type: 'message', role: 'assistant', status: 'completed', content: [part] };
      emit('response.output_item.added', { output_index: 0, item: { ...item, content: [] } });
      emit('response.content_part.added', { output_index: 0, item_id, content_index: 0, part: { ...part, text: '' } });
      emit('response.output_text.delta', { output_index: 0, item_id, content_index: 0, delta: value });
      emit('response.output_text.done', { output_index: 0, item_id, content_index: 0, text: value });
    } else {
      emit('response.output_item.added', { output_index: 0, item: { ...item, arguments: '' } });
      emit('response.function_call_arguments.delta', { output_index: 0, item_id: item.id, delta: item.arguments });
    }
    emit('response.output_item.done', { output_index: 0, item });
    emit('response.completed', { response: { ...response, status: 'completed', output: [item], usage: { input_tokens: 3, output_tokens: 2, total_tokens: 5 } } });
    res.end();
  };
}

function textMessages(body, role) {
  return (body.input ?? []).filter(item => item.type === 'message' && item.role === role)
    .flatMap(item => item.content ?? []).filter(part => typeof part.text === 'string').map(part => part.text);
}

async function createProductResponses({ models = [model], onStream } = {}) {
  const requests = [];
  const memoryRequests = [];
  const sockets = new Set();
  const errors = [];
  const server = http.createServer(async (req, res) => {
    if (req.method === 'GET' && req.url === '/v1/models') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ data: models.map(id => ({ id, object: 'model' })) }));
      return;
    }
    if (req.method !== 'POST' || req.url !== '/v1/responses') {
      res.writeHead(404).end();
      return;
    }
    try {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const body = JSON.parse(Buffer.concat(chunks));
      assert.ok(models.includes(body.model), 'Unexpected local fixture model ' + body.model);
      if (!body.stream) {
        let text = 'OK';
        if (body.instructions?.includes('reusable project facts')) {
          const sample = JSON.parse(body.input);
          memoryRequests.push({ body, sample });
          text = JSON.stringify(sample.some(entry => entry.text.includes('MYDEX_LEARN_AUTOMATIC')) ? [
            { title: 'Fixture naming', text: 'The fixture file suffix is AUTOMATIC_MEMORY_CANARY.' },
          ] : []);
        }
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ id: 'resp_product_check', object: 'response', status: 'completed', model, output_text: text, output: [
          { id: 'msg_product_check', type: 'message', role: 'assistant', status: 'completed', content: [{ type: 'output_text', text, annotations: [] }] },
        ] }));
        return;
      }
      const user = textMessages(body, 'user');
      const developer = textMessages(body, 'developer');
      const last = user.at(-1) ?? '';
      const isPlan = developer.at(-1)?.includes('# Plan Mode (Conversational)') || false;
      const id = requests.length + 1;
      const response = { body, user, developer, last, isPlan, closed: false, released: false };
      requests.push(response);
      const finish = openResponsesStream(res, id, body.model);
      response.release = text => {
        if (response.closed || response.released) return;
        response.released = true;
        finish(text ?? 'MYDEX_PRODUCT_REPLY ' + last);
      };
      res.on('close', () => { response.closed = true; });
      if (onStream) { await onStream(response, requests); return; }
      if (/^MYDEX_HOLD_[AB]$/.test(last) || last.startsWith('MYDEX_IDE_EDITOR_TEST')) return;
      if (last.startsWith('MYDEX_CROSS_APPROVAL_A') && !requests.slice(0, -1).some(request => request.last.startsWith('MYDEX_CROSS_APPROVAL_A'))) {
        const offered = (body.tools ?? []).flatMap(tool => tool.type === 'namespace' ?
          (tool.tools ?? []).map(child => ({ ...child, namespace: tool.name })) : [tool]);
        const tool = offered.find(entry => entry.name === 'exec_command');
        assert.ok(tool, 'Bundled native exec_command was not advertised.');
        response.release({ id: 'fc_product_approval', type: 'function_call', call_id: 'call_product_approval', name: tool.name,
          ...(tool.namespace ? { namespace: tool.namespace } : {}), arguments: JSON.stringify({
            cmd: "[Console]::WriteLine('UNAPPROVED_FIXTURE_COMMAND')", sandbox_permissions: 'require_escalated',
            justification: 'May the synthetic fixture print a fixed marker?',
          }) });
        return;
      }
      if (last === 'MYDEX_NATIVE_PLAN') {
        response.release(isPlan ? '<proposed_plan>\n1. Inspect the fixture.\n2. Confirm the result.\n</proposed_plan>' : 'WRONG_PLAN_MODE');
        return;
      }
      response.release();
    } catch (error) {
      errors.push(error);
      res.destroy(error);
    }
  });
  server.on('connection', socket => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  return {
    baseUrl: 'http://127.0.0.1:' + server.address().port + '/v1',
    model,
    requests,
    memoryRequests,
    errors,
    waitForPrompt(text) { return waitFor(() => requests.find(request => request.last === text), 'No provider request for ' + text); },
    async close() {
      const closed = new Promise(resolve => server.close(resolve));
      for (const socket of sockets) socket.destroy();
      await closed;
    },
  };
}

function createProductRoot(base = path.resolve(__dirname, '../.build/test-runs')) {
  fs.mkdirSync(base, { recursive: true });
  const root = fs.mkdtempSync(path.join(fs.realpathSync(base), 'product-integration-'));
  const workspace = path.join(root, 'workspace-a');
  const otherWorkspace = path.join(root, 'workspace-b');
  for (const directory of [workspace, otherWorkspace]) fs.mkdirSync(directory);
  return {
    root,
    workspace,
    otherWorkspace,
    dataRoot: path.join(root, 'app-data'),
    cleanup() {
      assert.equal(path.dirname(fs.realpathSync(root)), fs.realpathSync(base));
      assert.match(path.basename(root), /^product-integration-/);
      fs.rmSync(root, { recursive: true, force: true, maxRetries: 9, retryDelay: 100 });
    },
  };
}

function productGit(cwd, args) {
  const nil = process.platform === 'win32' ? 'NUL' : os.devNull;
  const envKeys = ['PATH', 'SystemRoot', 'WINDIR', 'PATHEXT', 'TEMP', 'TMP'];
  const env = Object.fromEntries(envKeys.filter(key => process.env[key]).map(key => [key, process.env[key]]));
  Object.assign(env, { GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: nil, GIT_CONFIG_SYSTEM: nil });
  const result = spawnSync('git', ['-c', 'core.hooksPath=' + nil, '-c', 'core.autocrlf=false',
    '-c', 'user.name=Mydex product fixture', '-c', 'user.email=fixture@example.invalid', ...args],
  { cwd, env, windowsHide: true, shell: false, encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr || String(result.error));
  return result.stdout;
}

function writeGitReviewFixture(workspace) {
  productGit(workspace, ['init', '-q', '-b', 'main']);
  productGit(workspace, ['config', '--local', 'user.name', 'Mydex product fixture']);
  productGit(workspace, ['config', '--local', 'user.email', 'fixture@example.invalid']);
  const file = path.join(workspace, 'review-fixture.txt');
  const before = Array.from({ length: 24 }, (_, index) => 'line ' + (index + 1));
  fs.writeFileSync(file, before.join('\n') + '\n');
  productGit(workspace, ['add', '--', path.basename(file)]);
  productGit(workspace, ['commit', '-qm', 'Seed product review fixture']);
  const after = [...before];
  after[1] = 'first scoped change';
  after[20] = 'second scoped change';
  fs.writeFileSync(file, after.join('\n') + '\n');
  return { file, before, after };
}

module.exports = { createProductResponses, createProductRoot, productGit, waitFor, writeGitReviewFixture };
