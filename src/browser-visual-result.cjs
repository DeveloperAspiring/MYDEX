'use strict';
const MAX_TEXT_BYTES=60000,MAX_IMAGE_BYTES=2*1024*1024,MAX_VISUAL_BYTES=3*1024*1024,MAX_PIXELS=2560000;
const ACTIONS=Object.freeze(['browser_screenshot','browser_snapshot','browser_click_at','browser_scroll','browser_hover','browser_drag','browser_press_key','browser_type_text']);
const fail=()=>Object.assign(Error('The browser image or result exceeds its supported format or limits.'),{code:'WEB_TOO_LARGE'});
function inspectPng(value){
 if(!value||value.mimeType!=='image/png'||typeof value.data!=='string'||value.data.length>Math.ceil(MAX_IMAGE_BYTES/3)*4||!value.data.length||! /^[A-Za-z0-9+/]+={0,2}$/.test(value.data))throw fail();
 const bytes=Buffer.from(value.data,'base64');if(bytes.length>MAX_IMAGE_BYTES||bytes.toString('base64')!==value.data||bytes.length<45||bytes.subarray(0,8).toString('hex')!=='89504e470d0a1a0a'||bytes.readUInt32BE(8)!==13||bytes.subarray(12,16).toString()!=='IHDR')throw fail();
 const width=bytes.readUInt32BE(16),height=bytes.readUInt32BE(20);if(!width||!height||width>1600||height>1600||width*height>MAX_PIXELS||width!==value.width||height!==value.height)throw fail();
 let offset=8,ended=false,hasData=false;while(offset+12<=bytes.length){const length=bytes.readUInt32BE(offset),type=bytes.subarray(offset+4,offset+8).toString('ascii');if(length>MAX_IMAGE_BYTES||offset+length+12>bytes.length)throw fail();if(type==='acTL')throw fail();if(type==='IDAT')hasData=true;offset+=length+12;if(type==='IEND'){if(length!==0||offset!==bytes.length)throw fail();ended=true;break;}}if(!ended||!hasData)throw fail();
 return {mimeType:'image/png',width,height,bytes:bytes.length};
}
function browserResultMetadata(result){
 if(!result||typeof result!=='object'||Array.isArray(result))throw fail();
 const metadata={...result};if(result.screenshot){const info=inspectPng(result.screenshot);metadata.screenshot={...result.screenshot,...info};delete metadata.screenshot.data;}
 if(Buffer.byteLength(JSON.stringify(metadata))>MAX_TEXT_BYTES)throw fail();return metadata;
}
function validateBrowserResult(name,result){
 const size=Buffer.byteLength(JSON.stringify(result));if(name!=='browser_screenshot'){if(size>MAX_TEXT_BYTES||result?.screenshot?.data!==undefined)throw fail();return result;}
 if(size>MAX_VISUAL_BYTES||!result?.screenshot)throw fail();browserResultMetadata(result);return result;
}
function browserMcpContent(name,result){
 if(!String(name).startsWith('browser_'))return [{type:'text',text:JSON.stringify(result)}];
 validateBrowserResult(name,result);if(name!=='browser_screenshot')return [{type:'text',text:JSON.stringify(result)}];
 return [{type:'text',text:JSON.stringify(browserResultMetadata(result))},{type:'image',data:result.screenshot.data,mimeType:'image/png'}];
}
module.exports={VISUAL_BROWSER_ACTIONS:ACTIONS,MAX_TEXT_BYTES,MAX_IMAGE_BYTES,MAX_VISUAL_BYTES,inspectPng,browserResultMetadata,validateBrowserResult,browserMcpContent};
