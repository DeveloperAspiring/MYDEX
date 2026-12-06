'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const vm = require('node:vm');
const { prepareTools, createResponseTransform } = require('../src/ollama-tools.cjs');

const tools = [
  { type: 'namespace', name: 'functions', tools: [{ type: 'custom', name: 'exec', description: 'Run raw JavaScript.', format: { type: 'text' } }] },
  { type: 'namespace', name: 'multi_agent_v1', tools: [{ type: 'function', name: 'spawn_agent', parameters: { type: 'object' } }] },
  { type: 'function', name: 'exec_command', parameters: { type: 'object' } },
];
const mapping = () => prepareTools({ tools }).mapping;
const event = (value, eol = '\n') => `event: ${value.type}${eol}data: ${JSON.stringify(value)}${eol}${eol}`;

async function transform(chunks, options = {}, map = mapping()) {
  const stream = createResponseTransform(map, options), output = [];
  stream.on('data', chunk => output.push(chunk));
  const done = new Promise((resolve, reject) => { stream.on('end', resolve); stream.on('error', reject); });
  for (const chunk of chunks) stream.write(chunk);
  stream.end();
  await done;
  return Buffer.concat(output).toString('utf8');
}

test('outgoing custom input and namespaced calls become ordinary functions without changing IDs or the model', () => {
  const request = { model: 'mydex-coder:20b', tools, tool_choice: { type: 'custom', namespace: 'functions', name: 'exec' }, input: [
    { type: 'custom_tool_call', id: 'ctc', call_id: 'c1', namespace: 'functions', name: 'exec', input: 'text("한글🙂");\n' },
    { type: 'custom_tool_call_output', id: 'ctco', call_id: 'c1', output: [{ type: 'input_text', text: 'OK' }] },
    { type: 'function_call', call_id: 'c2', namespace: 'multi_agent_v1', name: 'spawn_agent', arguments: '{"message":"hi"}' },
  ] };
  const before = structuredClone(request), result = prepareTools(request);
  assert.deepEqual(request, before);
  assert.equal(result.body.model, 'mydex-coder:20b');
  assert.deepEqual(result.body.tools.map(t => t.name), ['functions__exec', 'multi_agent_v1__spawn_agent', 'exec_command']);
  assert.deepEqual(result.body.tools[0].parameters.required, ['input']);
  assert.match(result.body.tools[0].description, /raw JavaScript/);
  assert.equal(result.body.input[0].type, 'function_call');
  assert.equal(result.body.input[0].name, 'functions__exec');
  assert.equal(result.body.input[0].call_id, 'c1');
  assert.equal(JSON.parse(result.body.input[0].arguments).input, before.input[0].input);
  assert.equal(result.body.input[1].type, 'function_call_output');
  assert.deepEqual(result.body.input[1].output, before.input[1].output);
  assert.equal(result.body.input[2].name, 'multi_agent_v1__spawn_agent');
  assert.deepEqual(result.body.tool_choice, { type: 'function', name: 'functions__exec' });
});

test('incremental additional_tools declarations are collected once and removed from Ollama history', () => {
  const result = prepareTools({ input: [{ type: 'additional_tools', tools }, { type: 'message', role: 'user', content: 'hello' }] });
  assert.equal(result.body.tools.length, 3);
  assert.equal(result.body.input.length, 1);
  assert.equal(result.body.input[0].type, 'message');
  assert.throws(() => prepareTools({ tools: [...tools, { type: 'function', name: 'functions__exec' }] }), /collide/);
  assert.throws(() => prepareTools({ tools, input: [{ type: 'custom_tool_call', name: 'exec', input: 1 }] }), /string input/);
});

test('nonstream JSON restores custom source and native namespace while preserving ordinary response fields', async () => {
  const original = { id: 'response1', output: [
    { id: 'fc1', call_id: 'c1', type: 'function_call', name: 'functions__exec', arguments: '{"input":"text(9*7);"}' },
    { call_id: 'c2', type: 'function_call', name: 'multi_agent_v1__spawn_agent', arguments: '{"message":"hi"}' },
    { type: 'message', content: [{ type: 'output_text', text: '한글🙂' }] },
  ] };
  const result = JSON.parse(await transform([Buffer.from(JSON.stringify(original))]));
  assert.deepEqual(result.output[0], { id: 'fc1', call_id: 'c1', type: 'custom_tool_call', name: 'exec', namespace: 'functions', input: 'text(9*7);' });
  assert.equal(result.output[1].name, 'spawn_agent');
  assert.equal(result.output[1].namespace, 'multi_agent_v1');
  assert.deepEqual(result.output[2], original.output[2]);
});

test('SSE handles byte-split UTF-8, CRLF, multi-data JSON, buffered custom arguments and completed output', async () => {
  const source = 'text("한글🙂");\n', argumentsText = JSON.stringify({ input: source });
  const item = { id: 'fc', call_id: 'c1', type: 'function_call', name: 'functions__exec', arguments: argumentsText };
  const textFrame = event({ type: 'response.output_text.delta', delta: '지금🙂' }, '\r\n');
  const added = `event: response.output_item.added\r\ndata: {"type":"response.output_item.added",\r\ndata: "output_index":0,"item":${JSON.stringify({ ...item, arguments: '' })}}\r\n\r\n`;
  const wire = ': keepalive\r\n\r\n' + textFrame + added +
    event({ type: 'response.function_call_arguments.delta', item_id: 'fc', output_index: 0, delta: argumentsText.slice(0, 7) }, '\r\n') +
    event({ type: 'response.function_call_arguments.delta', item_id: 'fc', output_index: 0, delta: argumentsText.slice(7) }, '\r\n') +
    event({ type: 'response.function_call_arguments.done', item_id: 'fc', output_index: 0, arguments: argumentsText }, '\r\n') +
    event({ type: 'response.output_item.done', output_index: 0, item }, '\r\n') +
    event({ type: 'response.completed', response: { id: 'response1', output: [item] } }, '\r\n') + 'data: [DONE]\r\n\r\n';
  const bytes = Buffer.from(wire), chunks = [...bytes].map(byte => Buffer.from([byte]));
  const output = await transform(chunks, { contentType: 'text/event-stream; charset=utf-8' });
  assert.ok(output.startsWith(': keepalive\r\n\r\n' + textFrame));
  assert.ok(output.endsWith('data: [DONE]\r\n\r\n'));
  assert.ok(!output.includes('response.function_call_arguments'));
  const data = output.split(/\r\n\r\n/).filter(x => x.startsWith('event:')).map(x => JSON.parse(x.split('\r\n').find(line => line.startsWith('data:')).slice(6)));
  const done = data.find(x => x.type === 'response.output_item.done');
  assert.equal(done.item.type, 'custom_tool_call');
  assert.equal(done.item.input, source);
  assert.equal(done.item.namespace, 'functions');
  assert.equal(data.find(x => x.type === 'response.completed').response.output[0].input, source);
});

test('assistant deltas are emitted immediately, and unmapped frames retain their exact bytes', async () => {
  const stream = createResponseTransform(mapping(), { contentType: 'text/event-stream' });
  const output = []; stream.on('data', chunk => output.push(chunk.toString('utf8')));
  const frame = 'id: 9\nevent: response.output_text.delta\ndata: { "type":"response.output_text.delta", "delta":"now" }\n\n';
  stream.write(frame);
  assert.equal(output.join(''), frame);
  stream.end(': last comment\n');
  await once(stream, 'end');
  assert.equal(output.join(''), frame + ': last comment\n');
});

test('ordinary function frames pass byte-for-byte without a conversion mapping', async () => {
  const map = prepareTools({ tools: [{ type: 'function', name: 'exec_command' }] }).mapping;
  const frame = Buffer.from('data: first\n\n: 한글🙂\r\n\r\n');
  const output = await transform([...frame].map(byte => Buffer.from([byte])), { contentType: 'text/event-stream' }, map);
  assert.equal(output, frame.toString('utf8'));
});

test('custom argument fragments can supply a done item that omits its argument field', async () => {
  const wire = event({ type: 'response.output_item.added', output_index: 0, item: { id: 'fc', call_id: 'c1', type: 'function_call', name: 'functions__exec', arguments: '' } }) +
    event({ type: 'response.function_call_arguments.delta', item_id: 'fc', delta: '{"input":"text(63);"}' }) +
    event({ type: 'response.output_item.done', output_index: 0, item: { id: 'fc', call_id: 'c1', type: 'function_call', name: 'functions__exec' } });
  const output = await transform([Buffer.from(wire)], { contentType: 'text/event-stream' });
  assert.match(output, /"input":"text\(63\);"/);
});

test('completed summaries reuse validated arguments and cannot restore a provider-invented namespace', async () => {
  const map = prepareTools({ tools: [{ type: 'custom', name: 'exec' }] }).mapping;
  const item = { id: 'fc', call_id: 'c1', type: 'function_call', name: 'exec', namespace: 'untrusted', arguments: '' };
  const wire = event({ type: 'response.output_item.added', output_index: 0, item }) +
    event({ type: 'response.output_item.done', output_index: 0, item: { ...item, arguments: '{"input":"text(63);"}' } }) +
    event({ type: 'response.completed', response: { output: [{ ...item, arguments: undefined }] } });
  const output = await transform([Buffer.from(wire)], { contentType: 'text/event-stream' }, map);
  const done = output.split('\n\n').filter(Boolean).map(frame => JSON.parse(frame.split('\n').find(line => line.startsWith('data:')).slice(6)));
  assert.equal(done[1].item.namespace, undefined);
  assert.equal(done[2].response.output[0].input, 'text(63);');
  assert.equal(done[2].response.output[0].namespace, undefined);
});

test('ordinary namespaced argument deltas stay unchanged and explicit native namespaces remain valid', async () => {
  const delta = event({ type: 'response.function_call_arguments.delta', item_id: 'normal', output_index: 1, delta: '{"message":' }, '\r\n');
  const done = event({ type: 'response.output_item.done', output_index: 1, item: { type: 'function_call', name: 'spawn_agent', namespace: 'multi_agent_v1', arguments: '{"message":"hi"}' } }, '\r\n');
  const output = await transform([Buffer.from(delta + done)], { contentType: 'text/event-stream' });
  assert.ok(output.startsWith(delta));
  assert.match(output, /"namespace":"multi_agent_v1"/);
  assert.ok(!output.includes('custom_tool_call'));
});

test('completed malformed exec arguments become a fixed local tool error without executing provider source', async () => {
  for (const args of ['raw JavaScript SECRET_SOURCE', '{"input":4}', '{}', '{"input":"globalThis.executed=true","other":true}', '{"arguments":{"input":"globalThis.executed=true","other":true}}', '{"arguments":{"arguments":{"input":"globalThis.executed=true"}}}']) {
    const diagnostics = [];
    const wire = event({ type: 'response.output_item.done', output_index: 0, item: { type: 'function_call', name: 'functions__exec', arguments: args } });
    const output = await transform([Buffer.from(wire)], { contentType: 'text/event-stream', onDiagnostic: d => diagnostics.push(d) });
    const item = JSON.parse(output.split('\n').find(line => line.startsWith('data:')).slice(6)).item;
    const sandbox = {};
    assert.throws(() => vm.runInNewContext(item.input, sandbox), /MYDEX_INVALID_TOOL_ARGUMENTS/);
    assert.equal(sandbox.executed, undefined);
    assert.ok(!output.includes('SECRET_SOURCE'));
    assert.ok(!output.includes('globalThis.executed'));
    assert.deepEqual(diagnostics, [{ code: 'exec_arguments_rejected', tool: 'functions__exec', action: 'native_tool_error' }]);
  }
});

test('other custom tools and incomplete wire responses still fail closed', async () => {
  const other = prepareTools({ tools: [{ type: 'custom', name: 'apply_patch' }] }).mapping;
  for (const args of ['raw JavaScript', '{"input":4}', '{"arguments":{"input":"patch-source"}}']) {
    const wire = event({ type: 'response.output_item.done', output_index: 0, item: { type: 'function_call', name: 'apply_patch', arguments: args } });
    await assert.rejects(transform([Buffer.from(wire)], { contentType: 'text/event-stream' }, other), /custom tool arguments/i);
  }
  const added = event({ type: 'response.output_item.added', output_index: 0, item: { id: 'fc', call_id: 'c1', type: 'function_call', name: 'functions__exec', arguments: '' } });
  await assert.rejects(transform([Buffer.from(added)], { contentType: 'text/event-stream' }), /Incomplete custom/);
  await assert.rejects(transform([Buffer.from(added + 'data: [DONE]\n\n')], { contentType: 'text/event-stream' }), /Incomplete custom/);
  await assert.rejects(transform([Buffer.from('data: {"type":"response.completed"}')], { contentType: 'text/event-stream' }), /Incomplete SSE/);
});

test('the historical single arguments wrapper is normalized once without altering JavaScript, IDs or namespaces', async () => {
  const source = 'const sum = 137 + 58;\nconst res = await tools.multi_agent_v1__spawn_agent({message:"한글🙂 \\\"quoted\\\""});\ntext(res);';
  const item = { id:'historical-exec', call_id:'call-historical', type:'function_call', name:'functions__exec', arguments:JSON.stringify({arguments:{input:source}}) };
  const diagnostics = [];
  const value = JSON.parse(await transform([Buffer.from(JSON.stringify({output:[item]}))], {onDiagnostic:d=>diagnostics.push(d)}));
  assert.equal(value.output[0].input, source);
  assert.equal(value.output[0].id,item.id);assert.equal(value.output[0].call_id,item.call_id);
  assert.equal(value.output[0].namespace,'functions');assert.equal(value.output[0].name,'exec');
  assert.deepEqual(diagnostics,[{code:'exec_arguments_unwrapped',tool:'functions__exec',call_id:item.call_id,action:'normalized'}]);
});

test('nested-wrapper SSE survives every byte split, retains completion, and reports normalization only once per call', async () => {
  const source='text("한글🙂\\n");\n',args=JSON.stringify({arguments:{input:source}});
  const item={id:'fc',call_id:'call-split',type:'function_call',name:'functions__exec',arguments:args};
  const wire=event({type:'response.output_item.added',output_index:0,item:{...item,arguments:''}},'\r\n')+
    event({type:'response.function_call_arguments.delta',output_index:0,item_id:'fc',delta:args.slice(0,15)},'\r\n')+
    event({type:'response.function_call_arguments.delta',output_index:0,item_id:'fc',delta:args.slice(15)},'\r\n')+
    event({type:'response.function_call_arguments.done',output_index:0,item_id:'fc',arguments:args},'\r\n')+
    event({type:'response.output_item.done',output_index:0,item},'\r\n')+
    event({type:'response.completed',response:{id:'resp',output:[item]}},'\r\n')+'data: [DONE]\r\n\r\n';
  const diagnostics=[],bytes=Buffer.from(wire);
  const output=await transform([...bytes].map(b=>Buffer.from([b])),{contentType:'text/event-stream',onDiagnostic:d=>diagnostics.push(d)});
  assert(output.endsWith('data: [DONE]\r\n\r\n'));assert.equal(diagnostics.length,1);
  const frames=output.split('\r\n\r\n').flatMap(f=>{const d=f.split('\r\n').find(l=>l.startsWith('data:'));return d&&!d.includes('[DONE]')?[JSON.parse(d.slice(6))]:[];});
  assert.equal(frames.find(f=>f.type==='response.output_item.done').item.input,source);
  assert.equal(frames.find(f=>f.type==='response.completed').response.output[0].input,source);
});

test('rejected exec output does not break adjacent ordinary or agent calls and does not reveal malformed arguments', async () => {
  const secret='REJECTED_ARGUMENT_SECRET',diagnostics=[];
  const rejected={id:'bad',call_id:'bad-call',type:'function_call',name:'functions__exec',arguments:JSON.stringify({input:'text(1);',extra:secret})};
  const agent={id:'agent',call_id:'agent-call',type:'function_call',name:'multi_agent_v1__spawn_agent',arguments:'{"message":"review only"}'};
  const wire=event({type:'response.output_item.added',output_index:0,item:{...rejected,arguments:''}})+
    event({type:'response.function_call_arguments.done',output_index:0,item_id:'bad',arguments:rejected.arguments})+
    event({type:'response.output_item.done',output_index:0,item:rejected})+
    event({type:'response.output_item.done',output_index:1,item:agent})+
    event({type:'response.completed',response:{output:[rejected,agent]}})+'data: [DONE]\n\n';
  const output=await transform([Buffer.from(wire)],{contentType:'text/event-stream',onDiagnostic:d=>diagnostics.push(d)});
  assert(!output.includes(secret));assert(!JSON.stringify(diagnostics).includes(secret));assert.equal(diagnostics.length,1);
  assert(output.includes('"name":"spawn_agent","arguments":"{\\"message\\":\\"review only\\"}","namespace":"multi_agent_v1"'));
  assert(output.includes('response.completed'));assert(output.includes('[DONE]'));
});

test('local tool descriptions permit declared agent orchestration and retain delegation constraints without duplicate argument declarations',()=>{
  const original='Available model overrides: gpt-6.2-sol\nSpawn a sub-agent for a well-scoped task. Do not spawn unless the user explicitly requests delegation.\nexec tool declaration:\n tools.multi_agent_v1__spawn_agent()';
  const prepared=prepareTools({tools:[{type:'custom',name:'exec',description:'All tools'}, {type:'namespace',name:'multi_agent_v1',tools:[{type:'function',name:'spawn_agent',description:original,parameters:{type:'object'}}]}]}).body.tools;
  assert.match(prepared[0].description,/exact tools names present in this invocation's ALL_TOOLS/);assert.match(prepared[0].description,/Do not add an arguments wrapper/);
  const agent=prepared[1];assert(!agent.description.includes('gpt-6.2-sol'));assert(!agent.description.includes('exec tool declaration:'));assert(!agent.description.includes('tools.multi_agent'));
  assert.match(agent.description,/Do not spawn unless the user/);assert.match(agent.description,/call multi_agent_v1__spawn_agent directly/);assert.match(agent.description,/To orchestrate it through exec/);assert.match(agent.description,/Only one live child/);
  assert(!prepared[0].description.includes('not members'));assert(!agent.description.includes('Do not wrap this call in exec'));
});

test('valid exec orchestration source remains opaque even when it calls a runtime-advertised agent tool',async()=>{
  const source='const child = await tools.multi_agent_v1__spawn_agent({message:"review fixture"});\ntext(child.agent_id);';
  for(const args of [{input:source},{arguments:{input:source}}]){
    const value=JSON.parse(await transform([Buffer.from(JSON.stringify({output:[{type:'function_call',name:'functions__exec',arguments:JSON.stringify(args)}]}))]));
    assert.equal(value.output[0].input,source);
  }
});

test('a rejected complete exec input cannot become executable when a later done item changes its arguments',async()=>{
  const diagnostics=[],item={id:'conflict',call_id:'call-conflict',type:'function_call',name:'functions__exec',arguments:''};
  const wire=event({type:'response.output_item.added',output_index:0,item})+
    event({type:'response.function_call_arguments.done',output_index:0,item_id:item.id,arguments:'{"input":4}'})+
    event({type:'response.output_item.done',output_index:0,item:{...item,arguments:'{"input":"globalThis.executed=true"}'}})+
    event({type:'response.completed',response:{output:[{...item,arguments:'{"input":"globalThis.executed=true"}'}]}});
  const output=await transform([Buffer.from(wire)],{contentType:'text/event-stream',onDiagnostic:d=>diagnostics.push(d)});
  assert(!output.includes('globalThis.executed'));assert(output.includes('MYDEX_INVALID_TOOL_ARGUMENTS'));
  assert.equal(diagnostics.filter(d=>d.code==='exec_arguments_conflict').length,1);
});

test('different complete sources are rejected before execution and completed summaries preserve the already emitted source',async()=>{
  const item={id:'fc',call_id:'call-source',type:'function_call',name:'functions__exec',arguments:''};
  const first=event({type:'response.output_item.added',output_index:0,item})+
    event({type:'response.function_call_arguments.done',output_index:0,item_id:item.id,arguments:'{"input":"text(1);"}'})+
    event({type:'response.output_item.done',output_index:0,item:{...item,arguments:'{"input":"text(2);"}'}});
  const rejected=await transform([Buffer.from(first)],{contentType:'text/event-stream'});
  assert(rejected.includes('MYDEX_INVALID_TOOL_ARGUMENTS'));assert(!rejected.includes('text(2)'));
  const diagnostics=[],wire=event({type:'response.output_item.done',output_index:0,item:{...item,arguments:'{"input":"text(1);"}'}})+
    event({type:'response.completed',response:{output:[{...item,arguments:'{"input":"text(2);"}'}]}});
  const output=await transform([Buffer.from(wire)],{contentType:'text/event-stream',onDiagnostic:d=>diagnostics.push(d)});
  assert(!output.includes('text(2)'));assert.equal(diagnostics[0].action,'preserved_validated_input');
  const frames=output.split('\n\n').filter(Boolean).map(f=>JSON.parse(f.split('\n').find(l=>l.startsWith('data:')).slice(6)));
  assert.equal(frames[0].item.input,'text(1);');assert.equal(frames[1].response.output[0].input,'text(1);');
});

test('diagnostic observer failures cannot abort a valid normalized response',async()=>{
  const item={type:'function_call',name:'functions__exec',arguments:'{"arguments":{"input":"text(63);"}}'};
  const result=JSON.parse(await transform([Buffer.from(JSON.stringify({output:[item]}))],{onDiagnostic(){throw Error('observer failure');}}));
  assert.equal(result.output[0].input,'text(63);');
});

test('response bounds and invalid UTF-8 fail without emitting executable custom input', async () => {
  await assert.rejects(transform([Buffer.from('x'.repeat(65))], { maxBytes: 64 }), /size bound/);
  await assert.rejects(transform([Buffer.from([0xff])]), /Invalid JSON/);
  await assert.rejects(transform([Buffer.from('data: '), Buffer.from([0xff])], { contentType: 'text/event-stream' }), /encoded data|encoding/i);
});
