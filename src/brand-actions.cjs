'use strict';
class BrandActions{
  constructor({store,dialog,window,browserPanel,onChange=()=>{}}){this.store=store;this.dialog=dialog;this.window=window;this.browserPanel=browserPanel;this.onChange=onChange;this.pickerActive=false;}
  handles(method){return ['brand:get','brand:choose','brand:reset'].includes(method);}
  async invoke(method,params={}){
    if(!this.handles(method)||!params||typeof params!=='object'||Array.isArray(params)||Object.keys(params).length)throw Error('지원하지 않는 이미지 설정 요청입니다.');
    if(method==='brand:get')return this.store.get();
    if(this.pickerActive)throw Error('열린 이미지 선택 창을 먼저 완료하세요.');
    if(method==='brand:reset'){const value=this.store.reset();this.onChange(value);return value;}
    this.pickerActive=true;
    try{
      await this.browserPanel?.command('hide',{});
      const selected=await this.dialog.showOpenDialog(this.window,{title:'Mydex 이미지 선택',properties:['openFile'],filters:[{name:'이미지 · PNG, JPEG, WebP',extensions:['png','jpg','jpeg','webp']}]});
      if(selected.canceled||!selected.filePaths?.length)return {...this.store.get(),canceled:true};
      if(selected.filePaths.length!==1||typeof selected.filePaths[0]!=='string')throw Error('이미지 파일 한 개를 선택하세요.');
      const value=this.store.setFromFile(selected.filePaths[0]);this.onChange(value);return value;
    }finally{this.pickerActive=false;}
  }
}
module.exports={BrandActions};
