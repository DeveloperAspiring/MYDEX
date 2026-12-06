'use strict';
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');

function streamResponse(res, sequence, model, items, text) {
  res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' });
  const response = { id: 'resp_controller_'+sequence, object: 'response', created_at: 1, status: 'in_progress', model, output: [] };
  const event = (type, extra) => res.write('event: '+type+'\ndata: '+JSON.stringify({ type, ...extra })+'\n\n');
  event('response.created', { response });
  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    event('response.output_item.added', { output_index: i, item: item.type === 'message' ? { ...item, content: [] } : { ...item, arguments: '' } });
    if (item.type === 'message') {
      event('response.content_part.added', { output_index: i, item_id: item.id, content_index: 0, part: { type: 'output_text', text: '', annotations: [] } });
      event('response.output_text.delta', { output_index: i, item_id: item.id, content_index: 0, delta: text });
      event('response.output_text.done', { output_index: i, item_id: item.id, content_index: 0, text });
    } else event('response.function_call_arguments.delta', { output_index: i, item_id: item.id, delta: item.arguments });
    event('response.output_item.done', { output_index: i, item });
  }
  event('response.completed', { response: { ...response, status: 'completed', output: items, usage: { input_tokens: 10, output_tokens: 5, total_tokens: 15 } } });
  res.end();
}

async function createResponsesFixture({ workspace, model = 'mydex-fixture', apiKey, withTool = true, marker = 'MYDEX_CONTROLLER_TOOL_OK' }) {
  fs.mkdirSync(workspace, { recursive: true });
  const fixtureFile = path.join(workspace, 'mydex-fixture.txt');
  fs.writeFileSync(fixtureFile, marker+'\n');
  const sockets = new Set();
  const state = { requests: [], streamRequests: 0, toolIssued: false, toolOutputSeen: false, model, marker, workspace, fixtureFile };
  const server = http.createServer((req, res) => {
    const authorized = !apiKey || req.headers.authorization === 'Bearer '+apiKey;
    if (!authorized) { res.writeHead(401); res.end('{"error":{"message":"Fixture key required"}}'); return; }
    if (req.method === 'GET' && req.url === '/v1/models') { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ data: [{ id: model, object: 'model' }] })); return; }
    if (req.method !== 'POST' || req.url !== '/v1/responses') { res.writeHead(404); res.end(); return; }
    const chunks = []; let size = 0;
    req.on('data', c => { size += c.length; if (size > 16*1024*1024) req.destroy(); else chunks.push(c); });
    req.on('end', () => {
      let body; try { body = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { res.writeHead(400); res.end('JSON required'); return; }
      const inputs=Array.isArray(body.input)?body.input:[];
      const messages=role=>inputs.filter(item=>item.type==='message'&&item.role===role).flatMap(item=>(item.content??[]).filter(part=>['input_text','output_text'].includes(part.type)).map(part=>part.text));
      state.requests.push({ model: body.model, stream: body.stream, hasReasoning: Object.hasOwn(body, 'reasoning'), hasServiceTier: Object.hasOwn(body, 'service_tier'), store: body.store, authorizationProvided: Boolean(req.headers.authorization), authorizationValid: authorized, userMessages:messages('user'),assistantMessages:messages('assistant'),hasFunctionOutputMarker:inputs.some(item=>item.type==='function_call_output'&&JSON.stringify(item.output).includes(marker)) });
      if (body.model !== model) { res.writeHead(404); res.end('{"error":{"message":"Fixture model missing"}}'); return; }
      const text = state.toolOutputSeen ? '로컬 도구 확인 완료: '+marker : '로컬 응답 확인 완료';
      if (!body.stream) { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ id: 'resp_check', object: 'response', status: 'completed', model, output: [{ id: 'msg_check', type: 'message', role: 'assistant', status: 'completed', content: [{ type: 'output_text', text: 'OK', annotations: [] }] }], output_text: 'OK' })); return; }
      state.streamRequests++;
      if (withTool && !state.toolIssued) {
        const tools = [];
        for (const t of body.tools || []) if (t?.type === 'namespace') for (const sub of t.tools || []) tools.push({ ...sub, namespace: t.name }); else tools.push(t);
        const tool = tools.find(t => t?.name === 'exec_command') || tools.find(t => t?.name === 'shell_command');
        if (!tool) { res.writeHead(500); res.end('{"error":{"message":"No shell tool was offered"}}'); return; }
        state.toolIssued = true;
        const command = `Get-Content -LiteralPath '${fixtureFile.replaceAll("'", "''")}'`;
        const args = tool.name === 'exec_command' ? { cmd: command, workdir: workspace, max_output_tokens: 1000 } : { command, workdir: workspace, timeout_ms: 10000 };
        streamResponse(res, state.streamRequests, model, [{ id: 'fc_controller_1', type: 'function_call', call_id: 'call_controller_1', name: tool.name, arguments: JSON.stringify(args), ...(tool.namespace ? { namespace: tool.namespace } : {}) }]);
      } else {
        state.toolOutputSeen ||= JSON.stringify(body.input || []).includes(marker);
        const finalText = state.toolOutputSeen ? '로컬 도구 확인 완료: '+marker : text;
        streamResponse(res, state.streamRequests, model, [{ id: 'msg_controller_'+state.streamRequests, type: 'message', role: 'assistant', status: 'completed', content: [{ type: 'output_text', text: finalText, annotations: [] }] }], finalText);
      }
    });
  });
  server.on('connection', s => { sockets.add(s); s.on('close', () => sockets.delete(s)); });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  return { baseUrl: `http://127.0.0.1:${server.address().port}/v1`, state, async close() { const done = new Promise(resolve => server.close(resolve)); for (const s of sockets) s.destroy(); await done; } };
}

module.exports = { createResponsesFixture };
