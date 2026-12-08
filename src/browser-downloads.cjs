'use strict';

const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const {WorkspaceServices} = require('./workspace-services.cjs');

const MAX_BYTES = 64 * 1024 * 1024;
const MAX_RECENT = 16;
const directory = 'Mydex-downloads';
const deny = event => event.preventDefault();

function safeName(value) {
  const name = String(value || 'download').replace(/[\\/<>:"|?*\u0000-\u001f\u007f]/g, '_')
    .slice(0, 150).replace(/[. ]+$/g, '');
  return !name || /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(name) ? 'download' : name;
}

class BrowserDownloads {
  constructor({policy,owner}) {
    this.policy = policy;
    this.owner = owner;
    this.active = new Set();
    this.completed = [];
    this.closed = false;
    this.lastIssue = null;
  }

  attach(session) {
    this.session = session;
    this.listener = (event,item,contents) => {
      try { this.receive(event,item,contents); } catch { event.preventDefault(); }
    };
    session.on('will-download',this.listener);
  }

  receive(event,item,contents) {
    const member = this.owner(contents?.id), page = member?.page;
    if (!this.policy.config.allowDownloads || this.closed || !page || page.closed || page.retiring ||
        page.view !== member.view || page.view.webContents !== contents || this.active.size >= MAX_RECENT ||
        item.getTotalBytes() > MAX_BYTES) return deny(event);

    const pageURL = new URL(contents.getURL()), target = new URL(item.getURL());
    if (!['http:', 'https:'].includes(pageURL.protocol)) return deny(event);
    let source;
    if (target.protocol === 'blob:' && target.origin === pageURL.origin) source = pageURL;
    else if (['http:', 'https:'].includes(target.protocol)) source = target;
    else return deny(event);

    this.workspace ??= new WorkspaceServices({workspace:this.policy.config.workspace,
      protectedPaths:this.policy.config.protectedUploadRoots ?? []});
    this.stage ??= fs.mkdtempSync(path.join(os.tmpdir(),'mydex-download-'));
    const file = path.join(this.stage,crypto.randomUUID() + '.part');
    const signal = page.policy.lifecycle.signal;
    const allowed = page.policy.checkedUrl(source.href,undefined,signal,true).then(()=>true,()=>false);
    const record = {file,item,page,allowed,name:safeName(item.getFilename()),source:source.origin + source.pathname.slice(0,400)};
    item.setSavePath(file);
    this.lastIssue = null;
    this.active.add(record);
    record.done = new Promise(resolve => {
      item.once('done',(_event,state) => {
        this.finish(record,state).finally(resolve);
      });
    });
    item.on('updated',()=>{ if (item.getReceivedBytes() > MAX_BYTES) item.cancel(); });
    allowed.then(ok=>{ if (!ok && this.active.has(record)) { try { item.cancel(); } catch {} } });
  }

  async finish(record,state) {
    try {
      if (this.closed || record.page.closed || record.page.retiring || record.page.policy.lifecycle.signal.aborted) return;
      if (state !== 'completed' || !await record.allowed) {
        this.lastIssue = {name:record.name,status:state==='cancelled'?'cancelled':'blocked_or_interrupted'};
        return;
      }
      if (this.closed || record.page.closed || record.page.retiring || record.page.policy.lifecycle.signal.aborted) return;
      const stat = fs.lstatSync(record.file);
      if (!stat.isFile() || stat.nlink !== 1 || stat.size > MAX_BYTES) throw Error('Invalid download');
      const final = this.publish(record.file,record.name);
      this.completed.push({name:path.basename(final.path),path:final.path,bytes:final.stat.size,
        source:record.source,completedAt:Date.now()});
      if (this.completed.length > MAX_RECENT) this.completed.shift();
    } catch {
      this.lastIssue = {name:record.name,status:'save_failed'};
    } finally {
      this.active.delete(record);
      try { fs.unlinkSync(record.file); } catch {}
      if (this.closed && !this.active.size && this.stage) { try { fs.rmdirSync(this.stage); } catch {} }
    }
  }

  publish(source,name) {
    const workspace = this.workspace;
    const dest = workspace.resolve(directory,{allowMissing:true});
    if (!dest.stat) fs.mkdirSync(dest.absolute);
    if (!workspace.resolve(directory).stat.isDirectory()) throw Error('Invalid download folder');
    const tmp = workspace.resolve(directory + '/.mydex-' + crypto.randomUUID() + '.part',{allowMissing:true});
    fs.copyFileSync(source,tmp.absolute,fs.constants.COPYFILE_EXCL);
    const ext = path.extname(name), base = name.slice(0,name.length-ext.length);
    try {
      for (let i=0;i<=999;i++) {
        const candidate = directory + '/' + (i ? base + ' ('+i+')' + ext : name);
        const target = workspace.resolve(candidate,{allowMissing:true});
        if (target.stat) continue;
        try { fs.linkSync(tmp.absolute,target.absolute); }
        catch(error) {
          if(error.code==='EEXIST')continue;
          // On filesystems without hard links, still create a new file exclusively.
          if(!['ENOSYS','ENOTSUP','EPERM','EINVAL'].includes(error.code))throw error;
          try { fs.copyFileSync(tmp.absolute,target.absolute,fs.constants.COPYFILE_EXCL); }
          catch(copyError) { if(copyError.code==='EEXIST')continue; throw copyError; }
        }
        fs.unlinkSync(tmp.absolute);
        return workspace.resolve(candidate);
      }
      throw Error('Download filename unavailable');
    } finally {
      try { fs.unlinkSync(tmp.absolute); } catch {}
    }
  }

  metadata() { return this.completed.slice(); }
  status() { return {active:this.active.size,lastIssue:this.lastIssue}; }

  async close() {
    if (this.closed) return;
    this.closed = true;
    if(this.session){
      this.session.on('will-download',deny);
      this.session.removeListener?.('will-download',this.listener);
    }
    const active = [...this.active];
    for (const r of active) { try { r.item.cancel(); } catch {} }
    if(active.length){
      let timer;
      await Promise.race([Promise.allSettled(active.map(r=>r.done)),new Promise(r=>{timer=setTimeout(r,2000);})]);
      clearTimeout(timer);
    }
    for (const r of active) { try { fs.unlinkSync(r.file); } catch {} }
    if(this.stage){ try { fs.rmdirSync(this.stage); } catch {} }
    this.completed = [];
  }
}
module.exports = {BrowserDownloads,MAX_BROWSER_DOWNLOAD_BYTES:MAX_BYTES};
