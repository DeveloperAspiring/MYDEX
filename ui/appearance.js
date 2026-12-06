'use strict';

(() => {
  const $=id=>document.getElementById(id),api=window.mydex;
  const sections=['general','model','web','advanced'];
  const tabs=sections.map(name=>({name,button:$('settings-tab-'+name),pane:$('settings-'+name)})).filter(item=>item.button&&item.pane);
  let active='general';
  function attr(element,name,value){if(element?.setAttribute)element.setAttribute(name,String(value));else if(element)element[name]=String(value);}
  function showSection(name,{focus=false}={}){
    if(!tabs.some(item=>item.name===name))name='general';active=name;
    for(const item of tabs){const selected=item.name===name;item.pane.hidden=!selected;item.button.tabIndex=selected?0:-1;attr(item.button,'aria-selected',selected);if(selected&&focus)item.button.focus();}
    window.MydexBrowserPanel?.refreshLayout(true);
  }
  for(const [index,item] of tabs.entries()){
    item.button.addEventListener('click',()=>showSection(item.name));
    item.button.addEventListener('keydown',event=>{let next=index;if(['ArrowDown','ArrowRight'].includes(event.key))next=(index+1)%tabs.length;else if(['ArrowUp','ArrowLeft'].includes(event.key))next=(index+tabs.length-1)%tabs.length;else if(event.key==='Home')next=0;else if(event.key==='End')next=tabs.length-1;else return;event.preventDefault();showSection(tabs[next].name,{focus:true});});
  }
  showSection(active);

  const ui={button:$('brand-image-button'),image:$('brand-image'),monogram:$('brand-monogram'),preview:$('brand-preview-image'),previewMonogram:$('brand-preview-monogram'),choose:$('brand-choose'),reset:$('brand-reset'),status:$('brand-status')};
  let pending=false,hasImage=false,loadFailed=false,revision=0;
  const status=(message,tone='neutral')=>{if(ui.status){ui.status.textContent=message;ui.status.dataset.tone=tone;}if(tone==='error'&&!$('settings-panel')?.open)window.MydexLocal?.notify?.(message,'error');};
  function controls(){if(ui.button)ui.button.disabled=pending;if(ui.choose)ui.choose.disabled=pending;if(ui.reset)ui.reset.disabled=pending||(!hasImage&&!loadFailed);}
  function applyBrand(value){
    if(!value||typeof value.hasImage!=='boolean')return;
    const dataUrl=value.hasImage?value.dataUrl:null;
    if(value.hasImage&&(typeof dataUrl!=='string'||dataUrl.length>8*1024*1024||!/^data:image\/png;base64,[A-Za-z0-9+/]+={0,2}$/.test(dataUrl)))throw Error('이미지 형식을 확인할 수 없습니다. 다시 선택해 주세요.');
    for(const image of [ui.image,ui.preview])if(image){if(value.hasImage)image.src=dataUrl;else if(image.removeAttribute)image.removeAttribute('src');else image.src='';image.hidden=!value.hasImage;}
    for(const monogram of [ui.monogram,ui.previewMonogram])if(monogram)monogram.hidden=value.hasImage;
    hasImage=value.hasImage;loadFailed=false;controls();
  }
  async function refreshBrand(){
    if(!api?.invoke)return;const request=++revision;
    try{const value=await api.invoke('brand:get');if(request!==revision)return;applyBrand(value);}
    catch(error){if(request===revision){loadFailed=true;controls();status(error?.message||'이미지를 불러오지 못했습니다.','error');}}
  }
  async function updateBrand(method){
    if(pending||!api?.invoke)return;pending=true;const request=++revision;controls();
    try{
      const value=await api.invoke(method);
      if(request===revision)applyBrand(value);
      if(value?.canceled||value?.cancelled)status(hasImage?'선택한 이미지를 사용하고 있습니다.':'기본 M을 사용하고 있습니다.');
      else status(method==='brand:reset'?'기본 M으로 복원했습니다.':'Mydex 이미지를 변경했습니다.','success');
    }catch(error){status(error?.message||'이미지를 변경하지 못했습니다.','error');}
    finally{pending=false;controls();window.MydexBrowserPanel?.refreshLayout(true);}
  }
  ui.button?.addEventListener('click',()=>updateBrand('brand:choose'));
  ui.choose?.addEventListener('click',()=>updateBrand('brand:choose'));
  ui.reset?.addEventListener('click',()=>updateBrand('brand:reset'));
  for(const image of [ui.image,ui.preview])image?.addEventListener('error',()=>{image.hidden=true;if(image===ui.image&&ui.monogram)ui.monogram.hidden=false;if(image===ui.preview&&ui.previewMonogram)ui.previewMonogram.hidden=false;status('이미지를 표시하지 못했습니다. 다른 이미지를 선택해 주세요.','error');});
  api?.onEvent?.(event=>{if(event?.type!=='brand-changed')return;++revision;try{applyBrand(event.brand??event.value??event);}catch(error){status(error.message,'error');}});
  window.MydexAppearance={showSection,refreshBrand};controls();refreshBrand();
})();
