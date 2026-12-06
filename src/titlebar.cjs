'use strict';

const TITLEBAR_HEIGHT=32;
const COLOR=/^#[0-9a-f]{6}$/i;

function validateTitlebarPalette(value){
  if(!value||typeof value!=='object'||Array.isArray(value)||![Object.prototype,null].includes(Object.getPrototypeOf(value)))throw Error('제목 표시줄 색상 형식이 올바르지 않습니다.');
  const keys=Reflect.ownKeys(value);
  if(keys.length!==2||!keys.includes('color')||!keys.includes('symbolColor'))throw Error('제목 표시줄에는 배경색과 기호색만 지정할 수 있습니다.');
  for(const key of keys){
    const descriptor=Object.getOwnPropertyDescriptor(value,key);
    if(!descriptor||!Object.hasOwn(descriptor,'value')||typeof descriptor.value!=='string'||!COLOR.test(descriptor.value))throw Error('불투명한 6자리 HEX 색상이 필요합니다.');
  }
  return {color:value.color.toLowerCase(),symbolColor:value.symbolColor.toLowerCase()};
}

class TitlebarController{
  constructor(window){
    this.window=window;
    this.applied=null;
    this.ready=new Promise(resolve=>{this.resolveReady=resolve;});
  }
  apply(value){
    const palette=validateTitlebarPalette(value);
    const nativeSupported=typeof this.window?.setTitleBarOverlay==='function';
    if(!nativeSupported||this.window.isDestroyed())return {nativeSupported,applied:false,...palette,height:TITLEBAR_HEIGHT};
    this.window.setTitleBarOverlay({...palette,height:TITLEBAR_HEIGHT});
    this.applied={nativeSupported:true,applied:true,...palette,height:TITLEBAR_HEIGHT};
    this.resolveReady(this.applied);
    return {...this.applied};
  }
  async waitUntilApplied(timeoutMs=2000){
    let timer;
    try{return await Promise.race([this.ready,new Promise(resolve=>{timer=setTimeout(()=>resolve(null),timeoutMs);})]);}
    finally{clearTimeout(timer);}
  }
}

module.exports={TITLEBAR_HEIGHT,validateTitlebarPalette,TitlebarController};
