'use strict';
const zlib=require('node:zlib');
function crc32(bytes){let n=0xffffffff;for(const b of bytes){n^=b;for(let j=0;j<8;j++)n=(n>>>1)^((n&1)?0xedb88320:0);}return (n^0xffffffff)>>>0;}
function chunk(type,data){const tag=Buffer.from(type),size=Buffer.alloc(4),crc=Buffer.alloc(4);size.writeUInt32BE(data.length);crc.writeUInt32BE(crc32(Buffer.concat([tag,data])));return Buffer.concat([size,tag,data,crc]);}
function png({width=1,height=1,padding=0,red=255}={}){const ihdr=Buffer.alloc(13);ihdr.writeUInt32BE(width);ihdr.writeUInt32BE(height,4);ihdr[8]=8;ihdr[9]=2;return Buffer.concat([Buffer.from('89504e470d0a1a0a','hex'),chunk('IHDR',ihdr),...(padding?[chunk('tEXt',Buffer.alloc(padding,65))]:[]),chunk('IDAT',zlib.deflateSync(Buffer.from([0,red,0,0]))),chunk('IEND',Buffer.alloc(0))]);}
const data=(bytes,mime='image/png')=>'data:'+mime+';base64,'+bytes.toString('base64');
module.exports={png,data};
