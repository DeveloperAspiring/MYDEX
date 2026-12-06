'use strict';

const { Transform } = require('node:stream');
const {inspectImageInputs}=require('./local-image-input.cjs');

const MAX_BYTES = 16 * 1024 * 1024;
const own = (object, key) => Object.prototype.hasOwnProperty.call(object, key);
const nativeKey = (name, namespace) => JSON.stringify([namespace ?? null, name]);
const wireName = (name, namespace) => namespace ? `${namespace}__${name}` : name;
const isExec = entry => entry.type === 'custom' && entry.name === 'exec' && (!entry.namespace || entry.namespace === 'functions');
const EXEC_ARGUMENT_ERROR = 'MYDEX_INVALID_TOOL_ARGUMENTS: exec requires only {"input":"raw JavaScript source"}. The requested source was not executed. Return a new call with valid arguments. For delegation, call the advertised agent function directly, or check the current exec ALL_TOOLS and use its exact tools name.';
const REJECTED_EXEC_INPUT = `throw new Error(${JSON.stringify(EXEC_ARGUMENT_ERROR)});`;

function localDescription(tool, namespace, name) {
  let description = tool.description ?? '';
  if (namespace === 'multi_agent_v1') {
    // JSON parameters already describe this function. A second TypeScript
    // invocation wrapper encourages accidental double-wrapping of arguments.
    description = description.split('exec tool declaration:')[0].trim();
    if (tool.name === 'spawn_agent') {
      const start = description.indexOf('Spawn a sub-agent');
      if (start >= 0) description = description.slice(start);
    }
    return `${description}\nMydex local invocation: call ${name} directly as a separate function call. To orchestrate it through exec, first inspect that invocation's ALL_TOOLS and use the exact tools name it exposes. Omit model and reasoning_effort to inherit the configured local model. Only one live child is allowed; close a completed child before starting another.`;
  }
  if (tool.type === 'custom' && tool.name === 'exec') {
    description = description.replace(/- All nested tools are available on the global `tools` object[^\n]*\n?/g, '')
      .replace(/Some deferred nested tools may be omitted from this description\.[\s\S]*?To find one, filter `ALL_TOOLS` by `name` and `description`\./g, 'Only the tools listed in this exec runtime\'s ALL_TOOLS are callable inside the isolate.');
    return `Mydex code mode: call an advertised function directly, or orchestrate nested calls using only the exact tools names present in this invocation's ALL_TOOLS. Availability can differ by invocation; inspect ALL_TOOLS before assuming a nested tool exists.\n${description}`;
  }
  return description;
}

/** Returns a new request plus a per-request wire-name -> native-tool Map. */
function prepareTools(request) {
  if (!request || typeof request !== 'object' || Array.isArray(request)) throw new Error('Invalid tool request.');
  const body = structuredClone(request);
  const imageInputs=inspectImageInputs(body);
  const mapping = new Map();
  const native = new Map();
  const definitions = new Map();

  function register(name, namespace, type) {
    if (typeof name !== 'string' || !name || (namespace != null && (typeof namespace !== 'string' || !namespace))) throw new Error('Invalid tool identity.');
    const exposed = wireName(name, namespace);
    const entry = { name, ...(namespace ? { namespace } : {}), type };
    const previous = mapping.get(exposed);
    if (previous && nativeKey(previous.name, previous.namespace) !== nativeKey(name, namespace)) throw new Error('Flattened tool names collide.');
    if (previous && previous.type !== type) throw new Error('Conflicting native tool types.');
    mapping.set(exposed, entry);
    native.set(nativeKey(name, namespace), exposed);
    return exposed;
  }

  function flatten(tools, namespace) {
    if (!Array.isArray(tools)) throw new Error('Invalid tool definitions.');
    for (const tool of tools) {
      if (!tool || typeof tool !== 'object' || Array.isArray(tool)) throw new Error('Invalid tool definition.');
      if (tool.type === 'namespace') {
        if (namespace || typeof tool.name !== 'string' || !tool.name) throw new Error('Unsupported nested tool namespace.');
        flatten(tool.tools, tool.name);
        continue;
      }
      if (!['custom', 'function'].includes(tool.type)) {
        // The caller enforces its hosted-tool policy before using this adapter.
        definitions.set(Symbol(), tool);
        continue;
      }
      const name = register(tool.name, namespace ?? tool.namespace, tool.type);
      let converted;
      if (tool.type === 'custom') {
        const inputKind = tool.name === 'exec' ? 'raw JavaScript source' : 'raw tool input';
        converted = {
          type: 'function', name,
          description: `${localDescription(tool, namespace ?? tool.namespace, name)}\nPass ${inputKind} as the JSON string field input. Call this function with arguments {"input":"..."}; preserve source text and newlines exactly. Do not add an arguments wrapper inside this arguments object.`,
          parameters: { type: 'object', properties: { input: { type: 'string', description: inputKind } }, required: ['input'], additionalProperties: false },
        };
      } else {
        converted = { ...tool, name };
        if ((namespace ?? tool.namespace) === 'multi_agent_v1') converted.description = localDescription(tool, namespace ?? tool.namespace, name);
        delete converted.namespace;
      }
      const previous = definitions.get(name);
      if (previous && JSON.stringify(previous) !== JSON.stringify(converted)) throw new Error('Conflicting tool definitions.');
      definitions.set(name, converted);
    }
  }

  const declared = own(body, 'tools');
  if (declared) flatten(body.tools);
  const input = Array.isArray(body.input) ? body.input : null;
  let additional = false;
  if (input) {
    for (const item of input) if (item?.type === 'additional_tools') { flatten(item.tools); additional = true; }
    body.input = input.filter(item => item?.type !== 'additional_tools').map(item => {
      if (!item || typeof item !== 'object' || Array.isArray(item)) return item;
      if (item.type === 'custom_tool_call') {
        if (typeof item.input !== 'string') throw new Error('Custom tool history requires string input.');
        const name = register(item.name, item.namespace, 'custom');
        const converted = { ...item, type: 'function_call', name, arguments: JSON.stringify({ input: item.input }) };
        delete converted.input; delete converted.namespace;
        return converted;
      }
      if (item.type === 'custom_tool_call_output') {
        const converted = { ...item, type: 'function_call_output' };
        if (typeof item.name === 'string') converted.name = native.get(nativeKey(item.name, item.namespace)) ?? wireName(item.name, item.namespace);
        delete converted.namespace;
        return converted;
      }
      if (['function_call', 'function_call_output'].includes(item.type) && typeof item.name === 'string') {
        const converted = { ...item, name: native.get(nativeKey(item.name, item.namespace)) ?? wireName(item.name, item.namespace) };
        delete converted.namespace;
        return converted;
      }
      return item;
    });
  }
  if (declared || additional) body.tools = [...definitions.values()];
  if (body.tool_choice && typeof body.tool_choice === 'object' && ['function', 'custom'].includes(body.tool_choice.type)) {
    const choice = body.tool_choice;
    body.tool_choice = { ...choice, type: 'function', name: native.get(nativeKey(choice.name, choice.namespace)) ?? wireName(choice.name, choice.namespace) };
    delete body.tool_choice.namespace;
  }
  if (Buffer.byteLength(JSON.stringify(body), 'utf8') > MAX_BYTES) throw new Error('Tool request exceeds the 16 MB size bound.');
  return { body, mapping, imageInputs };
}

function customInput(argumentsText, { allowNested = false, onNormalize } = {}) {
  if (typeof argumentsText !== 'string') throw new Error('Incomplete custom tool arguments.');
  let value;
  try { value = JSON.parse(argumentsText); } catch { throw new Error('Invalid custom tool arguments JSON.'); }
  if (allowNested && value && typeof value === 'object' && !Array.isArray(value) && Object.keys(value).length === 1 && own(value, 'arguments')) {
    const nested = value.arguments;
    if (nested && typeof nested === 'object' && !Array.isArray(nested) && Object.keys(nested).length === 1 && typeof nested.input === 'string') {
      onNormalize?.();
      return nested.input;
    }
  }
  if (!value || typeof value !== 'object' || Array.isArray(value) || typeof value.input !== 'string' || Object.keys(value).length !== 1) throw new Error('Custom tool arguments require only a string input field.');
  return value.input;
}

class ResponseTransform extends Transform {
  constructor(mapping, { contentType = 'application/json', maxBytes = MAX_BYTES, onDiagnostic } = {}) {
    super();
    if (!(mapping instanceof Map)) throw new Error('Tool mapping must be a Map.');
    if (!Number.isSafeInteger(maxBytes) || maxBytes < 1 || maxBytes > MAX_BYTES) throw new Error('Invalid tool response size bound.');
    this.mapping = mapping;
    this.native = new Map([...mapping.values()].map(value => [nativeKey(value.name, value.namespace), value]));
    this.needsConversion = [...mapping.values()].some(value => value.type === 'custom' || value.namespace);
    this.sse = /^text\/event-stream(?:\s*;|\s*$)/i.test(contentType);
    this.maxBytes = maxBytes;
    this.bytes = 0;
    this.buffer = '';
    this.jsonChunks = [];
    this.decoder = new TextDecoder('utf-8', { fatal: true });
    this.pending = new Set();
    this.byId = new Map();
    this.byIndex = new Map();
    if (onDiagnostic !== undefined && typeof onDiagnostic !== 'function') throw new Error('Invalid tool diagnostic callback.');
    this.onDiagnostic = onDiagnostic;
    this.reported = new Set();
  }

  _transform(chunk, encoding, callback) {
    try {
      const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, encoding);
      this.bytes += bytes.length;
      if (this.bytes > this.maxBytes) throw new Error('Tool response exceeds the 16 MB size bound.');
      if (!this.needsConversion) this.push(bytes);
      else if (!this.sse) this.jsonChunks.push(bytes);
      else { this.buffer += this.decoder.decode(bytes, { stream: true }); this.frames(); }
      callback();
    } catch (error) { callback(error); }
  }

  _flush(callback) {
    try {
      if (this.needsConversion && !this.sse) {
        let value;
        try { value = JSON.parse(this.decoder.decode(Buffer.concat(this.jsonChunks))); } catch { throw new Error('Invalid JSON tool response.'); }
        this.push(JSON.stringify(this.response(value)));
      } else if (this.needsConversion) {
        this.buffer += this.decoder.decode();
        this.frames();
        if (this.buffer && this.buffer.split(/\r\n|\r|\n/).some(line => line === 'data' || line.startsWith('data:'))) throw new Error('Incomplete SSE tool response frame.');
        if ([...this.pending].some(record => !record.finished)) throw new Error('Incomplete custom tool response.');
        if (this.buffer) this.push(this.buffer);
      }
      callback();
    } catch (error) { callback(error); }
  }

  entry(item) {
    return item && typeof item.name === 'string' ? this.mapping.get(item.name) ?? this.native.get(nativeKey(item.name, item.namespace)) : undefined;
  }

  record(item, index) {
    return (item?.id != null ? this.byId.get(item.id) : undefined) ?? (index != null ? this.byIndex.get(index) : undefined);
  }

  diagnostic(entry, item, code, action) {
    const callId = typeof item?.call_id === 'string' ? item.call_id.slice(0, 128) : undefined;
    const key = JSON.stringify([wireName(entry.name, entry.namespace), callId ?? item?.id ?? null, code]);
    if (this.reported.has(key)) return;
    this.reported.add(key);
    // A UI/observer failure must never change the model stream or execution.
    try { this.onDiagnostic?.({ code, tool: wireName(entry.name, entry.namespace), ...(callId ? { call_id: callId } : {}), action }); } catch {}
  }

  input(entry, argumentsText, item) {
    if (!isExec(entry)) return customInput(argumentsText);
    // Missing wire arguments and incomplete framing are transport/protocol
    // failures. Only a received, complete JSON-string field is recoverable.
    if (typeof argumentsText !== 'string') return customInput(argumentsText);
    try {
      return customInput(argumentsText, { allowNested: true, onNormalize: () => this.diagnostic(entry, item, 'exec_arguments_unwrapped', 'normalized') });
    } catch {
      this.diagnostic(entry, item, 'exec_arguments_rejected', 'native_tool_error');
      // Never interpolate, evaluate, or infer any part of the rejected source.
      // The known exec runtime receives only a fixed local error statement.
      return REJECTED_EXEC_INPUT;
    }
  }

  pinInput(entry, input, item, record) {
    if (!isExec(entry) || !record) return input;
    if (!own(record, 'resolvedInput')) record.resolvedInput = input;
    else if (record.resolvedInput !== input) {
      this.diagnostic(entry, item, 'exec_arguments_conflict', record.finished ? 'preserved_validated_input' : 'native_tool_error');
      // Before the done item is emitted, conflicting complete sources are
      // replaced by a fixed error. Later summaries may never change an input
      // that the native runtime has already received.
      if (!record.finished) record.resolvedInput = REJECTED_EXEC_INPUT;
    }
    return record.resolvedInput;
  }

  restore(item, { added = false, index } = {}) {
    if (!item || typeof item !== 'object' || Array.isArray(item) || !['function_call', 'custom_tool_call'].includes(item.type)) return item;
    const record = this.record(item, index);
    const entry = this.entry(item) ?? record?.entry;
    if (!entry) return item;
    let converted = { ...item, name: entry.name };
    if (entry.namespace) converted.namespace = entry.namespace;
    else delete converted.namespace;
    if (entry.type !== 'custom') return converted;
    let current = record;
    if (!current && (added || isExec(entry))) {
      current = { entry, item: { ...item }, arguments: typeof item.arguments === 'string' ? item.arguments : '', finished: false };
      this.pending.add(current);
      if (item.id != null) this.byId.set(item.id, current);
      if (index != null) this.byIndex.set(index, current);
    }
    converted = { ...current?.item, ...converted, type: 'custom_tool_call' };
    // The retained added item is untrusted provider data too: re-apply the
    // native identity after merging so an extra wire namespace cannot leak in.
    converted.name = entry.name;
    if (entry.namespace) converted.namespace = entry.namespace;
    else delete converted.namespace;
    // output_item.added carries no complete arguments. Only done/final output can
    // produce executable input, after validating the complete JSON wrapper.
    if (added) converted.input = '';
    else if (item.type === 'custom_tool_call') {
      if (typeof item.input !== 'string') throw new Error('Invalid custom tool response input.');
      converted.input = this.pinInput(entry, item.input, current?.item ?? item, current);
    } else {
      const complete = typeof item.arguments === 'string' && item.arguments.length ? item.arguments : current?.arguments;
      converted.input = this.pinInput(entry, this.input(entry, complete, current?.item ?? item), current?.item ?? item, current);
      if (current) current.arguments = complete;
    }
    delete converted.arguments;
    if (!added && current) current.finished = true;
    return converted;
  }

  response(value) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return value;
    return Array.isArray(value.output) ? { ...value, output: value.output.map((item, index) => this.restore(item, { index })) } : value;
  }

  event(value, eventName) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return value;
    const type = value.type ?? eventName;
    if (type === 'response.output_item.added') return { ...value, item: this.restore(value.item, { added: true, index: value.output_index }) };
    if (type === 'response.output_item.done') return { ...value, item: this.restore(value.item, { index: value.output_index }) };
    if (['response.function_call_arguments.delta', 'response.function_call_arguments.done'].includes(type)) {
      const record = this.record({ id: value.item_id }, value.output_index);
      if (!record) return value;
      if (type.endsWith('.delta')) {
        if (typeof value.delta !== 'string') throw new Error('Invalid custom tool argument delta.');
        record.arguments += value.delta;
      } else {
        if (typeof value.arguments !== 'string') throw new Error('Incomplete custom tool arguments.');
        this.pinInput(record.entry, this.input(record.entry, value.arguments, record.item), record.item, record);
        record.arguments = value.arguments;
      }
      return null;
    }
    if (value.response && typeof value.response === 'object') return { ...value, response: this.response(value.response) };
    return value;
  }

  frames() {
    let boundary;
    while ((boundary = /\r\n\r\n|\n\n|\r\r|\r\n\n|\n\r\n/.exec(this.buffer))) {
      const raw = this.buffer.slice(0, boundary.index);
      const separator = boundary[0];
      this.buffer = this.buffer.slice(boundary.index + separator.length);
      const lines = raw.split(/\r\n|\r|\n/);
      const data = [];
      let eventName;
      for (const line of lines) {
        if (line.startsWith('data:')) data.push(line.slice(5).replace(/^ /, ''));
        else if (line === 'data') data.push('');
        else if (line.startsWith('event:')) eventName = line.slice(6).replace(/^ /, '');
      }
      const payload = data.join('\n');
      if (!data.length || payload.trim() === '[DONE]') {
        if (payload.trim() === '[DONE]' && [...this.pending].some(record => !record.finished)) throw new Error('Incomplete custom tool response.');
        this.push(raw + separator);
        continue;
      }
      let value;
      try { value = JSON.parse(payload); } catch { throw new Error('Invalid JSON in SSE tool response.'); }
      const converted = this.event(value, eventName);
      if (converted === null) continue;
      if (JSON.stringify(converted) === JSON.stringify(value)) { this.push(raw + separator); continue; }
      const eol = raw.includes('\r\n') ? '\r\n' : raw.includes('\r') ? '\r' : '\n';
      let replaced = false;
      const rewritten = lines.filter(line => {
        if (!line.startsWith('data:') && line !== 'data') return true;
        if (replaced) return false;
        replaced = true; return true;
      }).map(line => line.startsWith('data:') || line === 'data' ? `data: ${JSON.stringify(converted)}` : line);
      this.push(rewritten.join(eol) + separator);
    }
  }
}

function createResponseTransform(mapping, options) { return new ResponseTransform(mapping, options); }

module.exports = { prepareTools, createResponseTransform };
