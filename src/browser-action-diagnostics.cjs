'use strict';

const LIMIT = 16;
function safePath(value) {
  try {
    const url = new URL(value);
    return ['http:', 'https:'].includes(url.protocol) ? (url.origin + url.pathname).slice(0, 320) : '';
  } catch { return ''; }
}

function cleanText(value, redact) {
  const text = String(value ?? '').slice(0, 4096).replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/https?:\/\/[^\s"'<>]+/gi, safePath)
    .replace(/\bBearer\s+[\w.+=/-]+/gi, 'Bearer [redacted]')
    .replace(/\b(password|token|api[_-]?key|authorization|cookie|set-cookie)\s*[:=]\s*[^\s,]+/gi, '$1=[redacted]');
  return redact(text).replace(/\s+/g, ' ').trim().slice(0, 300);
}

class BrowserActionDiagnostics {
  constructor({redact = String} = {}) {
    this.redact = redact;
    this.serial = 0;
    this.reset();
  }

  reset() {
    this.action = null;
    this.console = [];
    this.requests = [];
    this.pending = new Map();
  }

  begin(name) { this.action = {action:name, actionId:++this.serial}; }

  add(list, record, action) {
    if (list.length >= LIMIT) list.shift();
    list.push({action:action?.action ?? null, actionId:action?.actionId ?? null, at:Date.now(), ...record});
  }

  consoleMessage(level, message, source) {
    if (level !== 'warning' && level !== 'error') return;
    this.add(this.console,{level, text:cleanText(message,this.redact), source:this.redact(safePath(source))},this.action);
  }

  event(method,p) {
    if (!p.requestId) return;
    if (method === 'Network.requestWillBeSent') {
      this.pending.set(p.requestId,{path:this.redact(safePath(p.request?.url)), type:String(p.type || 'other').slice(0,24), action:this.action});
      if (this.pending.size > 128) this.pending.delete(this.pending.keys().next().value);
      return;
    }
    const request = this.pending.get(p.requestId);
    if (method === 'Network.responseReceived' && Number(p.response?.status) >= 400) {
      this.add(this.requests,{status:Number(p.response.status), path:this.redact(safePath(p.response.url)),
        type:request?.type ?? 'other'},request?.action);
    } else if (method === 'Network.loadingFailed') {
      this.add(this.requests,{status:null, path:request?.path ?? '', type:request?.type ?? 'other',
        error:cleanText(p.errorText,this.redact)},request?.action);
    }
    if (method === 'Network.loadingFinished' || method === 'Network.loadingFailed') this.pending.delete(p.requestId);
  }

  snapshot() {
    return {recentConsole:this.console.slice(),failedRequests:this.requests.slice(),
      lastAction:this.action?.action ?? null,lastActionId:this.action?.actionId ?? null};
  }
}
module.exports = {BrowserActionDiagnostics,safeBrowserDiagnosticPath:safePath};
