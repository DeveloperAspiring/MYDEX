'use strict';

// Validate in-memory raster inputs only. Never fetch image URLs, open files or
// log image bytes while adapting a local model request.
const LIMITS=Object.freeze({perImageBytes:2*1024*1024,totalImageBytes:8*1024*1024,images:32,dimension:8192,pixels:16*1024*1024});
const fail=()=>Object.assign(Error('Local image inputs require bounded PNG, JPEG or WebP data URLs. Remote URLs, files and unsupported image content are not accepted.'),{code:'MYDEX_IMAGE_INPUT_INVALID'});
const crcTable=Array.from({length:256},(_,n)=>{for(let k=0;k<8;k++)n=(n&1)?0xedb88320^(n>>>1):n>>>1;return n>>>0;});
function crc32(bytes){let crc=0xffffffff;for(const byte of bytes)crc=crcTable[(crc^byte)&255]^(crc>>>8);return (crc^0xffffffff)>>>0;}
function dimensions(bytes,mime){
  if(mime==='image/png'){
    if(bytes.length<45||bytes.subarray(0,8).toString('hex')!=='89504e470d0a1a0a'||bytes.readUInt32BE(8)!==13||bytes.toString('ascii',12,16)!=='IHDR')throw fail();
    const depths={0:[1,2,4,8,16],2:[8,16],3:[1,2,4,8],4:[8,16],6:[8,16]};
    if(!depths[bytes[25]]?.includes(bytes[24])||bytes[26]!==0||bytes[27]!==0||bytes[28]>1)throw fail();
    let offset=8,ended=false,imageData=false;while(offset+12<=bytes.length){const size=bytes.readUInt32BE(offset),type=bytes.toString('ascii',offset+4,offset+8);if(size>bytes.length-offset-12||crc32(bytes.subarray(offset+4,offset+8+size))!==bytes.readUInt32BE(offset+8+size))throw fail();if((type==='IHDR'&&offset!==8)||type==='acTL')throw fail();if(type==='IDAT'&&size)imageData=true;offset+=size+12;if(type==='IEND'){if(size!==0||offset!==bytes.length)throw fail();ended=true;break;}}
    if(!ended||!imageData)throw fail();return {width:bytes.readUInt32BE(16),height:bytes.readUInt32BE(20)};
  }
  if(mime==='image/jpeg'){
    if(bytes.length<12||bytes[0]!==255||bytes[1]!==216||bytes[bytes.length-2]!==255||bytes.at(-1)!==217)throw fail();
    let pos=2;while(pos+4<=bytes.length){if(bytes[pos++]!==255)throw fail();while(bytes[pos]===255)pos++;const marker=bytes[pos++];if(marker===217||marker===218)break;if(marker===1||marker>=208&&marker<=215)continue;if(pos+2>bytes.length)throw fail();const size=bytes.readUInt16BE(pos);if(size<2||pos+size>bytes.length)throw fail();if([192,193,194,195,197,198,199,201,202,203,205,206,207].includes(marker)){if(size<8)throw fail();return {height:bytes.readUInt16BE(pos+3),width:bytes.readUInt16BE(pos+5)};}pos+=size;}
    throw fail();
  }
  if(mime==='image/webp'){
    if(bytes.length<30||bytes.toString('ascii',0,4)!=='RIFF'||bytes.toString('ascii',8,12)!=='WEBP'||bytes.readUInt32LE(4)+8!==bytes.length)throw fail();const kind=bytes.toString('ascii',12,16),size=bytes.readUInt32LE(16);if(size>bytes.length-20)throw fail();
    if(kind==='VP8X'&&size>=10){if(bytes[20]&2)throw fail();return {width:1+bytes.readUIntLE(24,3),height:1+bytes.readUIntLE(27,3)};}
    if(kind==='VP8L'&&size>=5&&bytes[20]===47){const bits=bytes.readUInt32LE(21);return {width:1+(bits&0x3fff),height:1+((bits>>>14)&0x3fff)};}
    if(kind==='VP8 '&&size>=10&&bytes.subarray(23,26).toString('hex')==='9d012a')return {width:bytes.readUInt16LE(26)&0x3fff,height:bytes.readUInt16LE(28)&0x3fff};throw fail();
  }
  throw fail();
}
function inspectDataImage(value){
  if(typeof value!=='string'||value.length>Math.ceil(LIMITS.perImageBytes/3)*4+64)throw fail();
  const match=/^data:(image\/(?:png|jpeg|webp));base64,([A-Za-z0-9+/]+={0,2})$/.exec(value);if(!match||match[2].length%4!==0)throw fail();const bytes=Buffer.from(match[2],'base64');if(!bytes.length||bytes.length>LIMITS.perImageBytes||bytes.toString('base64')!==match[2])throw fail();const size=dimensions(bytes,match[1]);if(!Number.isInteger(size.width)||!Number.isInteger(size.height)||size.width<1||size.height<1||size.width>LIMITS.dimension||size.height>LIMITS.dimension||size.width*size.height>LIMITS.pixels)throw fail();return {mimeType:match[1],bytes:bytes.length,...size};
}
function inspectImageInputs(request){
  let count=0,bytes=0;
  const inspect=blocks=>{if(!Array.isArray(blocks))return;for(const block of blocks){if(!block||typeof block!=='object'||Array.isArray(block))continue;if(!['input_image','image_url','image'].includes(block.type))continue;if(block.file_id!==undefined||block.type==='image')throw fail();const url=block.type==='image_url'?block.image_url?.url:block.image_url,info=inspectDataImage(url);if(++count>LIMITS.images||(bytes+=info.bytes)>LIMITS.totalImageBytes)throw fail();}};
  if(Array.isArray(request?.input))for(const item of request.input){if(!item||typeof item!=='object')continue;inspect(item.content);if(['function_call_output','custom_tool_call_output'].includes(item.type))inspect(item.output);}
  return {count,bytes};
}
function imageApiError(status,raw){
  // Inspect only a bounded error field; never relay upstream bodies which may
  // echo private prompts, image data, API keys or model reasoning.
  let message='';try{const value=JSON.parse(raw);message=typeof value?.error?.message==='string'?value.error.message:typeof value?.message==='string'?value.message:'';}catch{}
  const unsupported=[400,415,422].includes(status)&&/(?:image|vision|multimodal|mmproj)/i.test(message)&&/(?:unsupported|not supported|does not support|doesn't support|not support|not enabled|not available|missing|requires?)/i.test(message);
  return {error:{code:unsupported?'MYDEX_IMAGE_INPUT_UNSUPPORTED':'MYDEX_IMAGE_REQUEST_FAILED',message:unsupported?'현재 로컬 모델 서버가 이미지 입력을 지원하지 않거나 시각 모델 설정이 필요합니다. 로컬 시각 모델과 mmproj 설정을 확인해 주세요. 이미지 없이 성공한 것으로 처리하지 않았습니다.':`로컬 서버의 이미지 요청이 실패했습니다 (HTTP ${status}). 로컬 서버의 이미지 지원과 설정을 확인해 주세요.`}};
}
module.exports={LIMITS,inspectDataImage,inspectImageInputs,imageApiError};
