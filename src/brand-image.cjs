'use strict';
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {protectedRoots}=require('./workspace-services.cjs');
const MAX_INPUT=5*1024*1024,MAX_OUTPUT=512*1024,MAX_EDGE=8192,MAX_PIXELS=16*1024*1024;
const sha=bytes=>crypto.createHash('sha256').update(bytes).digest('hex');
const key=value=>path.resolve(value).toLowerCase();
const within=(root,value)=>{const r=path.relative(key(root),key(value));return r===''||(!r.startsWith('..'+path.sep)&&r!=='..'&&!path.isAbsolute(r));};
const fail=message=>Object.assign(Error(message),{brandImage:true});
function dimensions(bytes,ext){
 let width,height;
 if(ext==='.png'&&bytes.length>=33&&bytes.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10]))&&bytes.readUInt32BE(8)===13&&bytes.subarray(12,16).toString('ascii')==='IHDR'){
   width=bytes.readUInt32BE(16);height=bytes.readUInt32BE(20);
 }else if(['.jpg','.jpeg'].includes(ext)&&bytes.length>=4&&bytes[0]===255&&bytes[1]===216){
   let i=2;
   while(i<bytes.length){
     if(bytes[i++]!==255)throw fail('JPEG 헤더가 올바르지 않습니다.');
     while(i<bytes.length&&bytes[i]===255)i++;
     const marker=bytes[i++];if(marker===undefined||marker===0||marker===0xd9||marker===0xda)break;
     if(marker===0x01||marker>=0xd0&&marker<=0xd7)continue;
     if(i+2>bytes.length)throw fail('JPEG 헤더가 잘렸습니다.');
     const size=bytes.readUInt16BE(i);if(size<2||i+size>bytes.length)throw fail('JPEG 헤더 길이가 올바르지 않습니다.');
     if([0xc0,0xc1,0xc2,0xc3,0xc5,0xc6,0xc7,0xc9,0xca,0xcb,0xcd,0xce,0xcf].includes(marker)){
       if(size<8)throw fail('JPEG 크기 정보가 올바르지 않습니다.');const h=bytes.readUInt16BE(i+3),w=bytes.readUInt16BE(i+5);if(width&&(width!==w||height!==h))throw fail('JPEG 크기 정보가 서로 다릅니다.');height=h;width=w;
     }i+=size;
   }
 }else if(ext==='.webp'&&bytes.length>=25&&bytes.subarray(0,4).toString('ascii')==='RIFF'&&bytes.subarray(8,12).toString('ascii')==='WEBP'&&bytes.readUInt32LE(4)+8===bytes.length){
   let i=12,seen=0,frameSeen=false;
   while(i+8<=bytes.length){const type=bytes.subarray(i,i+4).toString('ascii'),size=bytes.readUInt32LE(i+4),at=i+8;if(++seen>128||at+size>bytes.length)throw fail('WebP 헤더가 올바르지 않습니다.');if(['ANIM','ANMF'].includes(type))throw fail('움직이는 WebP 대신 정지 이미지를 선택하세요.');
     if(type==='VP8X'){if(i!==12||size!==10)throw fail('WebP 캔버스 정보가 올바르지 않습니다.');if(bytes[at]&2)throw fail('움직이는 WebP 대신 정지 이미지를 선택하세요.');width=bytes.readUIntLE(at+4,3)+1;height=bytes.readUIntLE(at+7,3)+1;}
     else if(type==='VP8L'||type==='VP8 '){let w,h;if(frameSeen)throw fail('WebP 프레임이 여러 개입니다.');if(type==='VP8L'){if(size<5||bytes[at]!==0x2f)throw fail('WebP 프레임이 올바르지 않습니다.');const v=bytes.readUInt32LE(at+1);if(v>>>29)throw fail('WebP 버전을 지원하지 않습니다.');w=(v&0x3fff)+1;h=((v>>>14)&0x3fff)+1;}else{if(size<10||!bytes.subarray(at+3,at+6).equals(Buffer.from([0x9d,1,0x2a])))throw fail('WebP 프레임이 올바르지 않습니다.');w=bytes.readUInt16LE(at+6)&0x3fff;h=bytes.readUInt16LE(at+8)&0x3fff;}if(width&&(width!==w||height!==h))throw fail('WebP 캔버스와 이미지 크기가 다릅니다.');width=w;height=h;frameSeen=true;}
     i=at+size+(size&1);
   }
   if(i!==bytes.length||!frameSeen)throw fail('WebP 청크가 잘렸거나 이미지가 없습니다.');
 }else throw fail('PNG·JPEG·WebP 파일의 확장자와 실제 형식이 일치해야 합니다. SVG·GIF·HTML은 사용할 수 없습니다.');
 if(!Number.isInteger(width)||!Number.isInteger(height)||width<1||height<1||width>MAX_EDGE||height>MAX_EDGE||width*height>MAX_PIXELS)throw fail('이미지 크기는 한 변 8,192px, 총 16메가픽셀 이하여야 합니다.');
 return {width,height};
}
function localAbsolute(file){
 if(typeof file!=='string'||file.length>4096||!path.isAbsolute(file)||/^[\\/]{2}|[\u0000-\u001f]/.test(file)||file.slice(path.parse(file).root.length).includes(':')||file.split(/[\\/]/).some(p=>/[. ]$/.test(p)))throw fail('이 PC의 일반 이미지 파일을 선택하세요.');
 return path.resolve(file);
}
function noLinks(file){let current=path.parse(file).root;for(const part of file.slice(current.length).split(path.sep).filter(Boolean)){current=path.join(current,part);const st=fs.lstatSync(current);if(st.isSymbolicLink())throw fail('링크 또는 junction 이미지는 사용할 수 없습니다.');}}
function regular(file,{maxBytes,protectedPaths=true}={}){
 const absolute=localAbsolute(file);if(protectedPaths&&protectedRoots().some(root=>within(root,absolute)))throw fail('원본 설치물·시스템·사용자 인증 경로의 파일은 사용할 수 없습니다.');
 noLinks(absolute);const real=fs.realpathSync.native(absolute);if(protectedPaths&&protectedRoots().some(root=>within(root,real)))throw fail('보호된 경로의 파일은 사용할 수 없습니다.');
 const stat=fs.lstatSync(absolute);if(!stat.isFile()||stat.nlink!==1||stat.size<1||stat.size>maxBytes)throw fail('크기 제한을 만족하는 일반 파일만 선택하세요.');return {absolute,real,stat};
}
function secureRead(file,maxBytes,protectedPaths=true){
 const before=regular(file,{maxBytes,protectedPaths}),fd=fs.openSync(before.absolute,fs.constants.O_RDONLY|(fs.constants.O_NOFOLLOW||0));
 try{const st=fs.fstatSync(fd),again=regular(file,{maxBytes,protectedPaths});if(!st.isFile()||st.nlink!==1||st.dev!==before.stat.dev||st.ino!==before.stat.ino||st.size!==before.stat.size||again.stat.dev!==st.dev||again.stat.ino!==st.ino||key(again.real)!==key(before.real))throw fail('이미지 경로가 변경되었습니다. 다시 선택하세요.');const bytes=Buffer.alloc(st.size+1);let n=0,r;while(n<bytes.length&&(r=fs.readSync(fd,bytes,n,bytes.length-n,n))>0)n+=r;const after=fs.fstatSync(fd),last=regular(file,{maxBytes,protectedPaths});if(n!==st.size||after.size!==st.size||after.mtimeMs!==st.mtimeMs||last.stat.dev!==st.dev||last.stat.ino!==st.ino)throw fail('이미지를 읽는 동안 파일이 변경되었습니다. 다시 선택하세요.');return bytes.subarray(0,n);}finally{fs.closeSync(fd);}
}
class BrandImageStore{
 constructor({dataRoot,nativeImage}){this.root=localAbsolute(dataRoot);if(protectedRoots().some(root=>within(root,this.root)))throw fail('보호된 경로에 이미지 설정을 저장할 수 없습니다.');this.dir=path.join(this.root,'appearance');this.file=path.join(this.dir,'brand.json');this.nativeImage=nativeImage;if(!nativeImage||typeof nativeImage.createFromBuffer!=='function')throw fail('이미지 처리 기능이 준비되지 않았습니다.');fs.mkdirSync(this.root,{recursive:true});noLinks(this.root);this.realRoot=fs.realpathSync.native(this.root);}
 ensureDirectory(create=false){noLinks(this.root);if(key(fs.realpathSync.native(this.root))!==key(this.realRoot))throw fail('이미지 설정 경로가 변경되었습니다.');const st=fs.lstatSync(this.dir,{throwIfNoEntry:false});if(!st){if(!create)return false;fs.mkdirSync(this.dir,{mode:0o700});}noLinks(this.dir);if(!fs.lstatSync(this.dir).isDirectory()||!within(this.realRoot,fs.realpathSync.native(this.dir)))throw fail('이미지 설정 폴더를 확인하세요.');return true;}
 write(file,bytes){this.ensureDirectory(true);if(path.dirname(file)!==this.dir)throw fail('이미지 저장 경로를 확인하세요.');const existing=fs.lstatSync(file,{throwIfNoEntry:false});if(existing&&(!existing.isFile()||existing.isSymbolicLink()||existing.nlink!==1))throw fail('일반 이미지 설정 파일만 변경할 수 있습니다.');const temp=file+'.'+crypto.randomBytes(10).toString('hex')+'.tmp';let fd;try{fd=fs.openSync(temp,'wx',0o600);fs.writeFileSync(fd,bytes);fs.fsyncSync(fd);fs.closeSync(fd);fd=undefined;this.ensureDirectory();const now=fs.lstatSync(file,{throwIfNoEntry:false});if(now&&(!now.isFile()||now.isSymbolicLink()||now.nlink!==1))throw fail('저장 중 이미지 설정 경로가 변경되었습니다.');fs.renameSync(temp,file);}finally{if(fd!==undefined)fs.closeSync(fd);try{fs.unlinkSync(temp);}catch(e){if(e.code!=='ENOENT')throw e;}}}
 pointer(){if(!this.ensureDirectory())return null;if(!fs.lstatSync(this.file,{throwIfNoEntry:false}))return null;let value;try{value=JSON.parse(secureRead(this.file,4096,false).toString('utf8'));}catch{throw fail('브랜드 이미지 설정이 손상되었습니다. 설정 파일을 확인하세요.');}if(!value||Array.isArray(value)||Object.keys(value).sort().join(',')!=='image,version'||value.version!==1||(value.image!==null&&(typeof value.image!=='string'||!/^brand-[a-f0-9]{64}\.png$/.test(value.image))))throw fail('브랜드 이미지 설정 형식이 올바르지 않습니다.');return value.image;}
 get(){const name=this.pointer();if(!name)return {hasImage:false,dataUrl:null};try{const bytes=secureRead(path.join(this.dir,name),MAX_OUTPUT,false),size=dimensions(bytes,'.png');if(size.width>256||size.height>256||name!=='brand-'+sha(bytes)+'.png')throw fail('Stored image mismatch');return {hasImage:true,dataUrl:'data:image/png;base64,'+bytes.toString('base64')};}catch{throw fail('저장된 브랜드 이미지를 확인할 수 없습니다. 기본 M으로 복원하거나 이미지를 다시 선택하세요.');}}
 setFromFile(file){
   this.pointer();
   try{
     const ext=path.extname(String(file)).toLowerCase(),bytes=secureRead(file,MAX_INPUT),header=dimensions(bytes,ext);
     let image=this.nativeImage.createFromBuffer(bytes);
     if(!image||image.isEmpty())throw Error('empty');
     const size=image.getSize();
     if(!size||!Number.isInteger(size.width)||!Number.isInteger(size.height)||size.width!==header.width||size.height!==header.height)throw Error('size mismatch');
     if(size.width>256||size.height>256){const scale=Math.min(256/size.width,256/size.height);image=image.resize({width:Math.max(1,Math.round(size.width*scale)),height:Math.max(1,Math.round(size.height*scale)),quality:'best'});}
     const png=image.toPNG({scaleFactor:1});
     if(!Buffer.isBuffer(png)||!png.length||png.length>MAX_OUTPUT)throw Error('output');
     const result=dimensions(png,'.png');if(result.width>256||result.height>256)throw Error('size');
     const name='brand-'+sha(png)+'.png',dest=path.join(this.dir,name);this.ensureDirectory(true);
     if(fs.lstatSync(dest,{throwIfNoEntry:false})){if(!secureRead(dest,MAX_OUTPUT,false).equals(png))throw Error('existing image mismatch');}else this.write(dest,png);
     this.write(this.file,Buffer.from(JSON.stringify({version:1,image:name},null,2)));
   }catch(error){if(error.brandImage)throw error;throw fail('이미지를 처리하거나 저장하지 못했습니다. 다른 PNG·JPEG·WebP 이미지를 선택하세요.');}
   return this.get();
 }
 reset(){this.ensureDirectory(true);this.write(this.file,Buffer.from(JSON.stringify({version:1,image:null},null,2)));return this.get();}
}
module.exports={BrandImageStore,dimensions,MAX_INPUT,MAX_OUTPUT};
