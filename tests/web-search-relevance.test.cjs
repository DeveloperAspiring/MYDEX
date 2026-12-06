'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {WebService}=require('../src/web-tools.cjs');
const path=require('node:path');
const runtimeModules=path.join(process.env.MYDEX_WEB_RUNTIME_DIR||path.resolve(__dirname,'../.build/inputs/web'),'node_modules');
function service(t){const s=new WebService({enabled:true,browserEnabled:false,runtimeModules});t.after(()=>s.close());return s;}
test('keyless search parses official Lite titles, destination URLs and matching snippets',async t=>{
 const s=service(t),seen=[];s.request=async url=>{seen.push(url);return {status:200,headers:{'content-type':'text/html'},body:Buffer.from('<table><tr><td><a class="result-link" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fnodejs.org%2Flearn%2Fread">Reading files with Node.js</a></td></tr><tr><td class="result-snippet">Use fs.readFile for files.</td></tr></table>')};};
 const r=await s.call('web_search',{queries:['Node.js readFile documentation']});assert.equal(new URL(seen[0]).hostname,'lite.duckduckgo.com');assert.equal(new URL(seen[0]).searchParams.get('q'),'Node.js readFile documentation');assert.equal(r.results[0].url,'https://nodejs.org/learn/read');assert.equal(r.results[0].snippet,'Use fs.readFile for files.');assert.equal(r.providers[0],'duckduckgo');
});
test('site constraints discard unrelated sources instead of calling nonempty results success',async t=>{
 const s=service(t);s.request=async url=>({status:200,headers:{'content-type':'text/html'},body:Buffer.from(url.includes('duckduckgo')?'<table><tr><td><a class="result-link" href="https://unrelated.example/">Not official</a></td></tr><tr><td><a class="result-link" href="https://nodejs.org/learn/read">Official readFile</a></td></tr><tr><td class="result-snippet">Read a file.</td></tr></table>':'<rss><channel><item><title>Wrong</title><link>https://unrelated.example/</link></item></channel></rss>')});
 const r=await s.call('web_search',{queries:['site:nodejs.org reading files']});assert.equal(r.results.length,1);assert.equal(new URL(r.results[0].url).hostname,'nodejs.org');
 s.request=async()=>({status:200,headers:{'content-type':'text/html'},body:Buffer.from('<a class="result-link" href="https://unrelated.example/">Irrelevant</a>')});await assert.rejects(s.call('web_search',{queries:['site:nodejs.org reading files']}),e=>e.code==='WEB_SEARCH_UNAVAILABLE');
});
