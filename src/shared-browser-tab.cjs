'use strict';

const http = require('node:http');
const crypto = require('node:crypto');

const fail = code => Object.assign(new Error(code), {code});
const short = (value, limit) => typeof value === 'string' ? value.slice(0, limit) : '';
const selectorPattern = /^shared-[a-f0-9]{16}-[0-9]{1,6}$/;
const localHost = '127.0.0.1';

class SharedBrowserTab {
  constructor({onChange = () => {}, now = Date.now} = {}) {
    this.onChange = onChange;
    this.now = now;
  }

  async pair() {
    this.revoke();
    const server = http.createServer({requestTimeout: 5000, headersTimeout: 5000, maxHeaderSize: 4096},
      (req, res) => this.handle(server, req, res));
    const token = crypto.randomBytes(24).toString('hex');
    this.server = server;
    this.token = token;
    this.expires = this.now() + 120000;
    try {
      await new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(0, localHost, resolve);
      });
      if (this.server !== server) throw fail('BROWSER_PROJECT_CHANGED');
      this.timer = setInterval(() => {
        if (this.now() >= this.expires) this.revoke();
      }, 2000);
      this.timer.unref();
      this.onChange();
      return {code: server.address().port + '.' + token};
    } catch (error) {
      server.close();
      if (this.server === server) this.revoke();
      throw error;
    }
  }

  revoke() {
    clearInterval(this.timer);
    const server = this.server;
    this.server = null;
    this.token = this.client = this.snapshot = this.proposal = this.lastAction = null;
    if (server) {
      server.close();
      server.closeAllConnections();
      this.onChange();
    }
  }

  status() { return {paired: !!this.client, waiting: !!this.server && !this.client}; }

  async handle(server, req, res) {
    const reply = (code, data = {}) => {
      res.writeHead(code, {'Content-Type':'application/json', 'Cache-Control':'no-store'});
      res.end(JSON.stringify(data));
    };
    try {
      const origin = req.headers.origin;
      if (server !== this.server || this.now() >= this.expires ||
          req.headers.host !== localHost + ':' + server.address().port ||
          req.method !== 'POST' || req.url !== '/share' ||
          !/^chrome-extension:\/\/[a-p]{32}$/.test(origin || '') ||
          req.headers.authorization !== 'Bearer ' + this.token ||
          req.headers['content-type'] !== 'application/json') {
        req.resume();
        return reply(403);
      }
      const chunks = [];
      let length = 0;
      for await (const chunk of req) {
        length += chunk.length;
        if (length > 96 * 1024) return reply(413);
        chunks.push(chunk);
      }
      // A revoke or fresh pairing may occur while reading the body.
      if (server !== this.server || this.now() >= this.expires ||
          req.headers.authorization !== 'Bearer ' + this.token) return reply(403);
      const msg = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      if (msg.type === 'connect') {
        if (this.client || typeof msg.origin !== 'string') return reply(409);
        const site = new URL(msg.origin);
        if (!['https:', 'http:'].includes(site.protocol) || site.origin !== msg.origin) return reply(400);
        this.client = {extension: origin, origin: site.origin};
        this.expires = this.now() + 20000;
        this.token = crypto.randomBytes(24).toString('hex');
        this.onChange();
        return reply(200, {session: this.token});
      }
      if (!this.client || this.client.extension !== origin) return reply(403);
      if (msg.type === 'disconnect') {
        reply(200);
        setImmediate(() => { if (server === this.server) this.revoke(); });
        return;
      }
      if (msg.type === 'claim') {
        const p = this.proposal;
        if (!p || this.now() >= p.expires || p.id !== msg.id || p.claimed) return reply(409);
        p.claimed = true;
        return reply(200, {approved:true});
      }
      if (msg.type !== 'sync' || typeof msg.page !== 'object' || !msg.page) return reply(400);
      if (msg.result?.id === this.proposal?.id && msg.result && this.proposal &&
          ((msg.result.status === 'performed' && !this.proposal.claimed) ||
           (msg.result.status === 'declined' && this.proposal.claimed))) return reply(409);
      const url = new URL(msg.page.url);
      if (url.origin !== this.client.origin || url.username || url.password) return reply(403);
      if (!Array.isArray(msg.page.controls)) return reply(400);
      this.snapshot = {sourceURL:url.origin + url.pathname.slice(0, 1024), title:short(msg.page.title, 250),
        text:short(msg.page.text, 6000), controls:msg.page.controls.slice(0, 60)
          .filter(x => x && selectorPattern.test(x.selector) && ['click','fill'].includes(x.kind))
          .map(x => ({selector:x.selector, kind:x.kind, label:short(x.label, 100)}))};
      const p = this.proposal;
      if (p && msg.result?.id === p.id && ['performed','declined','uncertain'].includes(msg.result.status)) {
        this.lastAction = {id:p.id, status:msg.result.status};
        this.proposal = null;
      } else if (p && this.now() >= p.expires) {
        this.lastAction = {id:p.id, status:p.claimed ? 'uncertain' : 'expired'};
        this.proposal = null;
      }
      this.expires = this.now() + 20000;
      reply(200, {proposal:this.proposal && !this.proposal.claimed ? this.proposal : null});
    } catch {
      if (!res.headersSent && !res.destroyed) reply(400);
    }
  }

  tool(name, args) {
    if (!this.snapshot || this.now() >= this.expires) throw fail('BROWSER_SHARED_NOT_READY');
    if (name === 'browser_read') return {...this.snapshot, shared:true, lastAction:this.lastAction,
      pending:this.proposal ? {id:this.proposal.id, status:'awaiting_user'} : null};
    if (this.proposal) throw fail('BROWSER_SHARED_PENDING');
    const kind = name === 'browser_click' ? 'click' : name === 'browser_fill' ? 'fill' : null;
    const control = this.snapshot.controls.find(x => x.selector === args.selector && x.kind === kind);
    if (!control || (kind === 'fill' && (typeof args.text !== 'string' || args.text.length > 2048))) {
      throw fail('BROWSER_STALE_OBSERVATION');
    }
    this.proposal = {id:crypto.randomUUID(), ...control, ...(kind === 'fill' ? {text:args.text} : {}),
      expires:this.now() + 90000, claimed:false};
    return {id:this.proposal.id, shared:true, status:'awaiting_user', actionPerformed:false};
  }
}
module.exports = {SharedBrowserTab};
