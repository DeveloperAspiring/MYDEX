'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),http=require('node:http'),zlib=require('node:zlib');
const {LIMITS,inspectDataImage,inspectImageInputs,imageApiError}=require('../src/local-image-input.cjs');
const {prepareTools}=require('../src/ollama-tools.cjs'),{LocalProxy}=require('../src/local-proxy.cjs');
function crc32(bytes){let n=0xffffffff;for(const byte of bytes){n^=byte;for(let j=0;j<8;j++)n=(n>>>1)^((n&1)?0xedb88320:0);}return (n^0xffffffff)>>>0;}
function chunk(type,data){const tag=Buffer.from(type),size=Buffer.alloc(4),crc=Buffer.alloc(4);size.writeUInt32BE(data.length);crc.writeUInt32BE(crc32(Buffer.concat([tag,data])));return Buffer.concat([size,tag,data,crc]);}
function png({width=1,height=1,padding=0}={}){const ihdr=Buffer.alloc(13);ihdr.writeUInt32BE(width);ihdr.writeUInt32BE(height,4);ihdr[8]=8;ihdr[9]=2;return Buffer.concat([Buffer.from('89504e470d0a1a0a','hex'),chunk('IHDR',ihdr),...(padding?[chunk('tEXt',Buffer.alloc(padding,65))]:[]),chunk('IDAT',zlib.deflateSync(Buffer.from([0,255,0,0]))),chunk('IEND',Buffer.alloc(0))]);}
const data=(bytes,mime='image/png')=>'data:'+mime+';base64,'+bytes.toString('base64');
const image=url=>({type:'input_image',image_url:url});
const invalid=fn=>assert.throws(fn,error=>error.code==='MYDEX_IMAGE_INPUT_INVALID'&&!error.message.includes('PRIVATE'));
// Two-pixel owned fixtures, encoded once from the synthetic PNG with FFmpeg.
const jpeg=Buffer.from('/9j//gAPTGF2YzYzLjEuMTAyAP/bAEMACAQEBAQEBQUFBQUFBgYGBgYGBgYGBgYGBgcHBwgICAcHBwYGBwcICAgICQkJCAgICAkJCgoKDAwLCw4ODhERFP/EAFsAAQEAAAAAAAAAAAAAAAAAAAEHAQEBAQAAAAAAAAAAAAAAAAAAAgUQAAEFAQEAAAAAAAAAAAAAAACxAQJyAzIzEQAABwEAAAAAAAAAAAAAAAAAAQMCBLJzNP/AABEIAAIAAgMBEgACEgADEgD/2gAMAwEAAhEDEQA/AKnp6Ss6hp3KzqaUbmRzZUgjcyObKkJkdCuj7GEjoW0fYx//2Q==','base64');
const webp=Buffer.from('UklGRjQAAABXRUJQVlA4ICgAAABwAQCdASoCAAIAAgA0JZQCdAGIQAD+9olnqtCbdyp78ooo+E3YGAAA','base64');

test('bounded PNG/JPEG/WebP raster inputs expose actual dimensions',()=>{
  for(const [bytes,mime,width,height]of [[png(),'image/png',1,1],[jpeg,'image/jpeg',2,2],[webp,'image/webp',2,2]])assert.deepEqual(inspectDataImage(data(bytes,mime)),{mimeType:mime,bytes:bytes.length,width,height});
});
test('user and native MCP tool-output images retain bytes, IDs and content order',()=>{
  const url=data(png()),blocks=[{type:'input_text',text:'Controlled observation'},image(url)],request={model:'fixture',tools:[],input:[{role:'user',content:[image(url)]},{type:'function_call_output',call_id:'owned-call',output:blocks},{type:'custom_tool_call_output',call_id:'owned-custom',output:blocks}]},original=structuredClone(request),prepared=prepareTools(request);
  assert.deepEqual(request,original);assert.equal(prepared.imageInputs.count,3);assert.equal(prepared.imageInputs.bytes,png().length*3);assert.deepEqual(prepared.body.input[1],original.input[1]);assert.deepEqual(prepared.body.input[2],{...original.input[2],type:'function_call_output'});assert.equal(prepared.body.input[0].content[0].image_url,url);
  assert.deepEqual(inspectImageInputs({input:[{role:'user',content:[{type:'image_url',image_url:{url}}]}]}),{count:1,bytes:png().length});
});
test('external URLs, files, SVG, HTML, raw MCP content and invalid encodings are rejected',()=>{
  for(const url of ['https://example.invalid/PRIVATE.png','http://127.0.0.1/PRIVATE.png','file:///C:/PRIVATE.png','C:\\PRIVATE.png','data:image/svg+xml;base64,PHN2Zy8+','data:text/html;base64,PGh0bWw+','data:image/png;base64,AAAA','data:image/png;base64,AB==',data(png())+'='])invalid(()=>inspectImageInputs({input:[{role:'user',content:[image(url)]}]}));
  invalid(()=>inspectImageInputs({input:[{type:'function_call_output',output:[{type:'input_image',file_id:'PRIVATE',image_url:data(png())}]}]}));
  invalid(()=>inspectImageInputs({input:[{role:'user',content:[{type:'image',mimeType:'image/png',data:png().toString('base64')}]}]}));
  invalid(()=>inspectDataImage(data(png(),'image/jpeg')));
});
test('PNG chunk integrity, dimensions, pixel count and byte bounds fail explicitly',()=>{
  const corrupt=png();corrupt[corrupt.length-1]^=1;for(const bytes of [corrupt,png().subarray(0,-1),Buffer.concat([png(),Buffer.from([0])]),png({width:8193}),png({width:8192,height:8192}),png({width:0}),png({padding:LIMITS.perImageBytes})])invalid(()=>inspectDataImage(data(bytes)));
  assert.equal(inspectDataImage(data(png({width:8192,height:1}))).width,8192);
});
test('history aggregate image count and decoded byte limits never silently prune',()=>{
  const tiny=image(data(png())),request=n=>({input:[{type:'function_call_output',call_id:'history',output:Array.from({length:n},()=>tiny)}]});
  assert.equal(inspectImageInputs(request(32)).count,32);invalid(()=>inspectImageInputs(request(33)));
  const large=image(data(png({padding:1800000})));assert.equal(inspectImageInputs({input:[{role:'user',content:Array(4).fill(large)}]}).count,4);invalid(()=>inspectImageInputs({input:[{role:'user',content:Array(5).fill(large)}]}));
  const textRequest={input:[{type:'function_call',arguments:JSON.stringify({image_url:'https://example.invalid/PRIVATE'})},{type:'function_call_output',output:'{"type":"input_image","image_url":"https://example.invalid/PRIVATE"}'}]};assert.deepEqual(inspectImageInputs(textRequest),{count:0,bytes:0});assert.deepEqual(prepareTools(textRequest).body,textRequest);
});
test('upstream image errors have specific, safe Korean guidance and preserve failure',()=>{
  const error=imageApiError(400,JSON.stringify({error:{message:'This model does not support image input. PRIVATE data:image/png;base64,PRIVATE'}}));assert.equal(error.error.code,'MYDEX_IMAGE_INPUT_UNSUPPORTED');assert.match(error.error.message,/로컬 모델/);assert(!JSON.stringify(error).includes('PRIVATE'));
  assert.equal(imageApiError(401,'{"error":{"message":"unsupported vision PRIVATE"}}').error.code,'MYDEX_IMAGE_REQUEST_FAILED');assert.equal(imageApiError(400,'not JSON PRIVATE').error.code,'MYDEX_IMAGE_REQUEST_FAILED');
});
async function fixture(t,handler){const server=http.createServer(handler),sockets=new Set();server.on('connection',s=>{sockets.add(s);s.on('close',()=>sockets.delete(s));});await new Promise(r=>server.listen(0,'127.0.0.1',r));const proxy=new LocalProxy({baseUrl:'http://127.0.0.1:'+server.address().port+'/v1',model:'fixture',timeoutMs:3000,reasoningSupport:'unverified',reasoningEffort:'default'});await proxy.start();t.after(async()=>{await proxy.stop();for(const s of sockets)s.destroy();await new Promise(r=>server.close(r));});return proxy;}
const send=(proxy,input)=>fetch(proxy.baseUrl+'/responses',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({model:'fixture',input,tools:[]})});
test('local gateway forwards native tool images intact and rejects forbidden sources before upstream',async t=>{
  const seen=[],proxy=await fixture(t,(req,res)=>{const chunks=[];req.on('data',x=>chunks.push(x));req.on('end',()=>{seen.push(JSON.parse(Buffer.concat(chunks)));res.writeHead(200,{'content-type':'application/json'});res.end('{"id":"owned","output":[]}');});});
  const output=[{type:'input_text',text:'Owned'},image(data(png()))],input=[{type:'function_call_output',call_id:'actual-owned-call',output}];const response=await send(proxy,input);assert.equal(response.status,200);await response.arrayBuffer();assert.deepEqual(seen[0].input,input);assert.equal(seen[0].store,false);
  const rejected=await send(proxy,[{role:'user',content:[image('http://127.0.0.1/PRIVATE')]}]);assert.equal(rejected.status,400);const error=await rejected.json();assert.equal(error.error.code,'MYDEX_IMAGE_INPUT_INVALID');assert(!JSON.stringify(error).includes('PRIVATE'));assert.equal(seen.length,1);
});
test('unsupported vision and oversized upstream errors never echo prompt/image/reasoning',async t=>{
  let large=false;const proxy=await fixture(t,(req,res)=>{req.resume();res.writeHead(400,{'content-type':'application/json'});res.end(JSON.stringify({error:{message:large?'PRIVATE'.repeat(20000):'image input is unsupported PRIVATE'},reasoning:'PRIVATE',input:'data:image/png;base64,PRIVATE'}));});
  for(const expected of ['MYDEX_IMAGE_INPUT_UNSUPPORTED','MYDEX_IMAGE_REQUEST_FAILED']){const response=await send(proxy,[{role:'user',content:[image(data(png()))]}]);assert.equal(response.status,400);const error=await response.json();assert.equal(error.error.code,expected);assert(!JSON.stringify(error).includes('PRIVATE'));large=true;}
});
