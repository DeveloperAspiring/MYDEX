'use strict';
(()=>{
  const root=document.documentElement;
  const sidebar=document.getElementById('sidebar');
  const strip=document.getElementById('app-titlebar');
  if(!sidebar||!strip||typeof window.mydex?.invoke!=='function')return;
  const canvas=document.createElement('canvas');
  canvas.width=canvas.height=1;
  const context=canvas.getContext('2d',{willReadFrequently:true});
  let queued=false,inFlight=false,dirty=false,lastApplied='';

  // Reading a pixel converts resolved color-mix()/color(srgb ...) values to
  // the same opaque sRGB bytes used by the native caption background.
  function opaqueHex(cssColor){
    if(!context||typeof cssColor!=='string')throw Error('제목 표시줄 색상을 읽을 수 없습니다.');
    context.fillStyle='#010203';context.fillStyle=cssColor;
    const first=context.fillStyle;
    context.fillStyle='#040506';context.fillStyle=cssColor;
    if(first!==context.fillStyle)throw Error('지원하지 않는 제목 표시줄 색상입니다.');
    context.clearRect(0,0,1,1);context.fillRect(0,0,1,1);
    const pixel=context.getImageData(0,0,1,1).data;
    if(pixel[3]!==255)throw Error('제목 표시줄에는 불투명한 색상이 필요합니다.');
    return '#'+Array.from(pixel.slice(0,3),value=>value.toString(16).padStart(2,'0')).join('');
  }

  async function sync(){
    queued=false;
    if(inFlight){dirty=true;return;}
    inFlight=true;
    try{
      const style=getComputedStyle(sidebar);
      const palette={color:opaqueHex(style.backgroundColor),symbolColor:opaqueHex(style.color)};
      const key=palette.color+palette.symbolColor;
      if(key===lastApplied)return;
      const result=await window.mydex.invoke('ui:titlebar',palette);
      strip.dataset.nativeTitlebar=result?.applied?'ready':'unsupported';
      if(result?.applied){
        lastApplied=key;
        strip.dataset.captionColor=result.color;
        strip.dataset.captionSymbolColor=result.symbolColor;
      }
    }catch(error){
      strip.dataset.nativeTitlebar='error';
      // This is nonblocking, but keep failure visible to diagnostics.
      console.warn('Mydex 제목 표시줄 색상 적용 실패:',error?.message??error);
    }finally{
      inFlight=false;
      if(dirty){dirty=false;schedule();}
    }
  }
  function schedule(){
    if(queued)return;
    queued=true;
    if(document.visibilityState!=='hidden'&&typeof requestAnimationFrame==='function')requestAnimationFrame(sync);else setTimeout(sync,0);
  }
  if(typeof MutationObserver==='function')new MutationObserver(schedule).observe(root,{attributes:true,attributeFilter:['data-appearance']});
  const media=typeof matchMedia==='function'?matchMedia('(prefers-color-scheme: dark)'):null;
  if(typeof media?.addEventListener==='function')media.addEventListener('change',schedule);
  else if(typeof media?.addListener==='function')media.addListener(schedule);
  if(typeof window.mydex.onEvent==='function')window.mydex.onEvent(event=>{if(event?.type==='native-theme-changed')schedule();});
  // A hidden BrowserWindow can throttle animation frames. Apply the saved
  // renderer theme immediately, before main shows the first native caption.
  sync();
})();
