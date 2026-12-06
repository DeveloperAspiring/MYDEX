'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');
const {TITLEBAR_HEIGHT,validateTitlebarPalette,TitlebarController}=require('../src/titlebar.cjs');

test('native caption palette accepts exactly two opaque hex colors',()=>{
  assert.deepEqual(validateTitlebarPalette({color:'#FdFdFd',symbolColor:'#171717'}),{color:'#fdfdfd',symbolColor:'#171717'});
  for(const value of [null,[],{},'#ffffff',{color:'#fff',symbolColor:'#000000'},{color:'#ffffff00',symbolColor:'#000000'},{color:'red',symbolColor:'#000000'},{color:'#ffffff',symbolColor:'#000000',height:32},{color:'#ffffff',symbolColor:'#000000',command:'close'},Object.assign(Object.create({}),{color:'#ffffff',symbolColor:'#000000'})])assert.throws(()=>validateTitlebarPalette(value));
  assert.throws(()=>validateTitlebarPalette({get color(){throw Error('getter must not execute');},symbolColor:'#000000'}),/불투명/);
  assert.throws(()=>validateTitlebarPalette({color:'#ffffff',symbolColor:'#000000',[Symbol('extra')]:true}));
});

test('native overlay preserves fixed height and applies measured colors before ready',async()=>{
  const calls=[];
  const controller=new TitlebarController({isDestroyed:()=>false,setTitleBarOverlay:value=>calls.push(value)});
  const ready=controller.waitUntilApplied(100);
  const result=controller.apply({color:'#FDFDFD',symbolColor:'#171717'});
  assert.deepEqual(calls,[{color:'#fdfdfd',symbolColor:'#171717',height:TITLEBAR_HEIGHT}]);
  assert.equal((await ready).applied,true);
  assert.deepEqual(result,{nativeSupported:true,applied:true,color:'#fdfdfd',symbolColor:'#171717',height:32});
  assert.throws(()=>controller.apply({color:'#fff',symbolColor:'#171717'}));
  assert.equal(calls.length,1);
});

test('missing overlay method, destroyed window and bounded first-render wait remain safe',async()=>{
  const missing=new TitlebarController({isDestroyed:()=>false});
  assert.equal(missing.apply({color:'#ffffff',symbolColor:'#000000'}).nativeSupported,false);
  assert.equal(await missing.waitUntilApplied(2),null);
  const destroyed=new TitlebarController({isDestroyed:()=>true,setTitleBarOverlay(){throw Error('must not run');}});
  assert.equal(destroyed.apply({color:'#ffffff',symbolColor:'#000000'}).applied,false);
});

const source=fs.readFileSync(path.join(__dirname,'../ui/titlebar.js'),'utf8');
const settle=async()=>{await Promise.resolve();await Promise.resolve();await Promise.resolve();};
function boot({invoke,alpha=255}={}){
  const strip={dataset:{}},root={},sidebar={},calls=[],frames=[],events={},observer={};
  let background='color(srgb 0.992 0.992 0.992)',text='rgb(23, 23, 23)',fill='#010203';
  const pixels={'color(srgb 0.992 0.992 0.992)':[253,253,253,alpha],'rgb(23, 23, 23)':[23,23,23,255],'color(srgb 0.063 0.063 0.063)':[16,16,16,255],'rgb(240, 240, 240)':[240,240,240,255]};
  const context={set fillStyle(value){if(pixels[value]||/^#[0-9a-f]{6}$/.test(value))fill=value;},get fillStyle(){return fill;},clearRect(){},fillRect(){},getImageData(){return {data:Uint8ClampedArray.from(pixels[fill]||[1,2,3,255])};}};
  const document={documentElement:root,visibilityState:'hidden',getElementById:id=>id==='sidebar'?sidebar:id==='app-titlebar'?strip:null,createElement:()=>({getContext:()=>context})};
  const sandbox={document,window:{mydex:{invoke:async(method,params)=>{calls.push({method,params});return invoke?invoke(method,params):{applied:true,nativeSupported:true,...params};},onEvent:handler=>{events.native=handler;}}},getComputedStyle:()=>({backgroundColor:background,color:text}),MutationObserver:class{constructor(callback){observer.callback=callback;}observe(element,options){observer.element=element;observer.options=options;}},matchMedia:()=>({addEventListener:(name,handler)=>{events.media=handler;}}),requestAnimationFrame:callback=>frames.push(callback),setTimeout,console:{warn(){}}};
  vm.runInNewContext(source,sandbox,{filename:'titlebar.js'});
  return {document,strip,calls,events,observer,frames,setDark(){background='color(srgb 0.063 0.063 0.063)';text='rgb(240, 240, 240)';},async frame(){for(const callback of frames.splice(0))callback();await settle();}};
}

test('saved renderer theme uses measured sRGB pixels before hidden window animation frames',async()=>{
  const h=boot();
  assert.equal(h.frames.length,0);
  assert.equal(h.calls.length,1);
  assert.equal(h.calls[0].method,'ui:titlebar');
  assert.equal(JSON.stringify(h.calls[0].params),JSON.stringify({color:'#fdfdfd',symbolColor:'#171717'}));
  await settle();
  assert.equal(h.strip.dataset.nativeTitlebar,'ready');
  assert.equal(h.strip.dataset.captionColor,'#fdfdfd');
  assert.equal(h.observer.element,h.document.documentElement);
  assert.equal(JSON.stringify(h.observer.options.attributeFilter),'["data-appearance"]');
});

test('theme changes coalesce and native/OS notifications apply only changed palette',async()=>{
  const h=boot();await settle();h.document.visibilityState='visible';h.setDark();
  h.observer.callback();h.events.media();h.events.native({type:'native-theme-changed'});
  assert.equal(h.frames.length,1);await h.frame();
  assert.equal(h.calls.length,2);
  assert.equal(h.calls[1].params.color,'#101010');
  assert.equal(h.calls[1].params.symbolColor,'#f0f0f0');
  h.events.native({type:'native-theme-changed'});await h.frame();
  assert.equal(h.calls.length,2);
});

test('palette changed during pending IPC is applied after first result',async()=>{
  let release;
  const h=boot({invoke:(_method,params)=>new Promise(resolve=>{release=()=>resolve({applied:true,...params});})});
  h.document.visibilityState='visible';h.setDark();h.observer.callback();await h.frame();
  assert.equal(h.calls.length,1);release();await settle();await h.frame();
  assert.equal(h.calls.length,2);assert.equal(h.calls[1].params.color,'#101010');release();await settle();
});

test('transparent colors never reach native overlay and unsupported native API is explicit',async()=>{
  const transparent=boot({alpha:128});await settle();
  assert.equal(transparent.calls.length,0);assert.equal(transparent.strip.dataset.nativeTitlebar,'error');
  const missing=boot({invoke:async()=>({applied:false,nativeSupported:false})});await settle();
  assert.equal(missing.strip.dataset.nativeTitlebar,'unsupported');
});
