'use strict';
// Only the native dialog supplies paths. The controller validates and imports
// their bytes; the renderer never receives or chooses filesystem paths.
class ChatImagePicker{
 constructor({dialog,window,browserPanel,isBrandBusy=()=>false}){this.dialog=dialog;this.window=window;this.browserPanel=browserPanel;this.isBrandBusy=isBrandBusy;this.active=false;}
 async pick(){
  if(this.active||this.isBrandBusy())throw Error('열린 이미지 선택 창을 먼저 완료하세요.');
  this.active=true;const panel=this.browserPanel,before=panel?.state(),project=panel?.project;
  try{
   await panel?.command('hide',{});
   const result=await this.dialog.showOpenDialog(this.window,{title:'대화에 이미지 첨부',properties:['openFile','multiSelections'],filters:[{name:'이미지 · PNG, JPEG, WebP',extensions:['png','jpg','jpeg','webp']}]});
   if(result.canceled)return null;
   if(!Array.isArray(result.filePaths)||result.filePaths.length<1||result.filePaths.length>4||result.filePaths.some(p=>typeof p!=='string'))throw Error('이미지는 한 번에 최대 4개까지 선택하세요.');
   return result.filePaths;
  }finally{
   this.active=false;
   // A closed or replaced browser project must not be resurrected by a late
   // dialog result. Restoring a native overlay is best effort, not image input.
   if(before?.visible&&panel.project===project&&!panel.closed&&!this.window.isDestroyed())try{await panel.command('layout',{visible:true});}catch{}
  }
 }
}
module.exports={ChatImagePicker};
