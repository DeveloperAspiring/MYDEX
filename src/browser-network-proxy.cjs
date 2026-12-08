'use strict';
// A TCP forward proxy, not a TLS terminator. Chromium owns HTTPS and cookies.
const http=require('node:http'),net=require('node:net'),crypto=require('node:crypto');
const {once}=require('node:events');
const fail=code=>Object.assign(Error('Native browser destination was blocked.'),{code});
const safeURL=value=>{try{const u=new URL(value);return u.origin+u.pathname;}catch{return '';}};
class BrowserNetworkProxy{
 constructor(policy,{connectTimeoutMs=10000,onBlocked=()=>{}}={}){this.policy=policy;this.connectTimeoutMs=connectTimeoutMs;this.onBlocked=onBlocked;this.sockets=new Set();this.controllers=new Set();this.devRequests=new Map();this.closed=false;this.username=crypto.randomBytes(16).toString('hex');this.password=crypto.randomBytes(32).toString('hex');this.realm='Mydex-'+crypto.randomBytes(16).toString('hex');this.authorization='Basic '+Buffer.from(this.username+':'+this.password).toString('base64');this.stats={connections:0,connectTunnels:0,httpRequests:0,blocked:0,activeSockets:0};this.onAbort=()=>this.close().catch(()=>{});policy.lifecycle.signal.addEventListener('abort',this.onAbort,{once:true});}
 async start(){if(this.server)return this.ready;this.server=http.createServer({maxHeaderSize:16384},(req,res)=>this.http(req,res).catch(()=>{if(!res.headersSent)res.writeHead(502);res.end();}));this.server.on('connect',(req,socket,head)=>this.tunnel(req,socket,head).catch(()=>socket.destroy()));this.server.on('upgrade',(_req,socket)=>socket.destroy());this.server.on('clientError',(_error,socket)=>socket.destroy());this.server.on('connection',socket=>this.track(socket));this.ready=new Promise((resolve,reject)=>{this.server.once('error',reject);this.server.listen(0,'127.0.0.1',()=>{this.port=this.server.address().port;resolve();});});await this.ready;return this;}
 track(socket){this.sockets.add(socket);this.stats.activeSockets=this.sockets.size;socket.on('error',()=>{});socket.once('close',()=>{this.sockets.delete(socket);this.stats.activeSockets=this.sockets.size;});return socket;}
 auth(req){const supplied=req.headers['proxy-authorization'];return typeof supplied==='string'&&supplied.length===this.authorization.length&&crypto.timingSafeEqual(Buffer.from(supplied),Buffer.from(this.authorization));}
 authenticate(req,target){if(this.auth(req))return true;const headers={'Proxy-Authenticate':'Basic realm="'+this.realm+'"','Connection':'close','Content-Length':'0'};if(target instanceof http.ServerResponse){target.writeHead(407,headers);target.end();}else target.end('HTTP/1.1 407 Proxy Authentication Required\r\nProxy-Authenticate: '+headers['Proxy-Authenticate']+'\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');return false;}
 proxyConfig(){if(!this.port||this.closed)throw fail('BROWSER_PROXY_CLOSED');return {mode:'fixed_servers',proxyRules:'http://127.0.0.1:'+this.port,proxyBypassRules:'<-loopback>'};}
 login(authInfo,callback){if(!authInfo?.isProxy||authInfo.host!=='127.0.0.1'||Number(authInfo.port)!==this.port||authInfo.realm!==this.realm||this.closed)return false;callback(this.username,this.password);return true;}
 // Electron authorizes the requesting tab and frame. CONNECT only carries an
 // authority. Keep TLS grants live for Chromium handshake retries until the
 // request completes, its frame changes, or the connection deadline expires.
 authorizeDevRequest(id, url, method, isCurrent) {
   if (!Number.isSafeInteger(id) || this.closed) throw fail('BROWSER_ROUTING_UNAVAILABLE');
   const now = Date.now();
   for (const [key, request] of this.devRequests) {
     if (request.expires <= now) this.devRequests.delete(key);
   }
   if (this.devRequests.size >= 512 && !this.devRequests.has(id)) throw fail('BROWSER_REQUEST_BLOCKED');
   const realtime = ['ws:', 'wss:'].includes(url.protocol);
   const webProtocol = url.protocol === 'wss:' ? 'https:' : url.protocol === 'ws:' ? 'http:' : url.protocol;
   const webURL = new URL(webProtocol + '//' + url.host + url.pathname + url.search);
   const authority = url.hostname + ':' + (url.port || (webProtocol === 'https:' ? '443' : '80'));
   this.devRequests.set(id, {webURL, method, authority, tunnel: realtime || webProtocol === 'https:',
     expires: now + this.connectTimeoutMs, isCurrent});
 }
 findDevRequest(match) {
   for (const [id, request] of this.devRequests) {
     if (request.expires <= Date.now() || !request.isCurrent()) {
       this.devRequests.delete(id);
     } else if (match(request)) {
       if (!request.tunnel) this.devRequests.delete(id);
       return request;
     }
   }
 }
 async connect(value, downstream, approval) {
   if (this.closed || downstream.destroyed) throw fail('BROWSER_PROXY_CLOSED');
   const controller = new AbortController();
   this.controllers.add(controller);
   const onClose = () => controller.abort();
   downstream.once('close', onClose);
   const signal = AbortSignal.any([this.policy.lifecycle.signal, controller.signal, AbortSignal.timeout(this.connectTimeoutMs)]);
   try {
     const {url, answer, addresses = [answer]} = await this.policy.checkedUrl(value, undefined, signal, Boolean(approval));
     if (!['http:', 'https:'].includes(url.protocol)) throw fail('WEB_BLOCKED_URL');
     const port = Number(url.port || (url.protocol === 'https:' ? 443 : 80));
     if (!port) throw fail('WEB_BLOCKED_URL');
     for (const target of addresses) {
       signal.throwIfAborted();
       if (approval && (approval.expires <= Date.now() || !approval.isCurrent())) throw fail('BROWSER_ROUTING_UNAVAILABLE');
       if (!net.isIP(target?.address)) throw fail('WEB_BLOCKED_URL');
       const socket = this.track(net.connect({host: target.address, port, family: target.family}));

       try {
         await once(socket, 'connect', {signal});
         signal.throwIfAborted();
         this.stats.connections++;
         return {socket, url};
       } catch (error) {
         socket.destroy();
         if (!['ECONNREFUSED', 'EADDRNOTAVAIL', 'EAFNOSUPPORT', 'ENETUNREACH'].includes(error.code)) throw error;
       }
     }
     throw fail('BROWSER_PROXY_CONNECT_FAILED');
   } finally {
     downstream.removeListener('close', onClose);
     this.controllers.delete(controller);
   }
 }
 blocked(error,value){this.stats.blocked++;try{this.onBlocked({code:/^[A-Z][A-Z0-9_]{0,79}$/.test(error.code||'')?error.code:'BROWSER_PROXY_BLOCKED',sourceURL:safeURL(value)});}catch{}}
 async tunnel(req, socket, head) {
   if (!this.authenticate(req, socket)) return;
   let value;
   try {
     const authority = req.url.toLowerCase();
     if (authority.length > 512 || !/^(?:\[[0-9a-f:.]+\]|[a-z0-9.-]+):[0-9]{1,5}$/.test(authority)) throw fail('WEB_BLOCKED_URL');
     const approved = this.findDevRequest(request => request.tunnel && request.authority === authority);
     value = approved?.webURL.href ?? ('https://' + authority + '/');
     const {socket: upstream} = await this.connect(value, socket, approved);
     if (socket.destroyed) return upstream.destroy();
     this.stats.connectTunnels++;
     socket.write('HTTP/1.1 200 Connection Established\r\n\r\n');
     if (head.length) upstream.write(head);
     socket.once('close', () => upstream.destroy());
     upstream.once('close', () => socket.destroy());
     socket.pipe(upstream);
     upstream.pipe(socket);
   } catch (error) {
     this.blocked(error, value);
     if (!socket.destroyed) socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
   }
 }
 async http(req, res) {
   if (!this.authenticate(req, res)) return;
   let upstream;
   try {
     if (req.headers.upgrade || !/^http:\/\//i.test(req.url)) throw fail('WEB_BLOCKED_URL');
     const destination = new URL(req.url);
     const approved = this.findDevRequest(request => !request.tunnel && request.method === req.method && request.webURL.href === destination.href);
     const {socket, url} = await this.connect(req.url, req.socket, approved);
     const headers = {...req.headers, host: url.host};
     for (const key of ['proxy-authorization','proxy-connection','connection','keep-alive','upgrade','te','trailer','transfer-encoding']) delete headers[key];
     const agent = new http.Agent({keepAlive: false});
     agent.createConnection = () => socket;
     res.once('close', () => agent.destroy());
     upstream = http.request(url, {method: req.method, headers, agent}, incoming => {
       const output = {...incoming.headers};
       for (const key of ['connection','keep-alive','proxy-authenticate','transfer-encoding']) delete output[key];
       res.writeHead(incoming.statusCode, output);
       incoming.on('error', () => res.destroy());
       incoming.pipe(res);
     });
     this.stats.httpRequests++;
     const abort = () => { upstream.destroy(); socket.destroy(); };
     req.on('aborted', abort);
     res.once('close', abort);
     upstream.on('error', () => {
       if (!res.headersSent) res.writeHead(502);
       res.end();
     });
     req.pipe(upstream);
   } catch (error) {
     this.blocked(error, req.url);
     upstream?.destroy();
     if (!res.headersSent) res.writeHead(403);
     res.end();
   }
 }
 snapshot(){return {transport:'chromium-native-via-checked-proxy',tls:'end-to-end-no-mitm',...this.stats};}
 close(){if(this.closing)return this.closing;this.closed=true;this.devRequests.clear();this.policy.lifecycle.signal.removeEventListener('abort',this.onAbort);for(const controller of this.controllers)controller.abort();for(const socket of this.sockets)socket.destroy();this.closing=(async()=>{if(this.server){await this.ready.catch(()=>{});if(this.server.listening)await new Promise(resolve=>this.server.close(resolve));}this.sockets.clear();this.stats.activeSockets=0;})();return this.closing;}
}
module.exports={BrowserNetworkProxy};
