'use strict';
const http = require('node:http');
const https = require('node:https');

function endpoint(value) {
  let url;
  try { url = new URL(String(value)); } catch { throw new Error('올바른 로컬 API 주소를 입력하세요.'); }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash)
    throw new Error('HTTP/HTTPS 주소만 사용할 수 있으며 주소에 키·쿼리·fragment를 넣을 수 없습니다.');
  if (url.hostname === 'localhost') url.hostname = '127.0.0.1';
  if (!['127.0.0.1', '[::1]'].includes(url.hostname))
    throw new Error('현재 버전은 같은 컴퓨터의 127.0.0.1, localhost, ::1 서버만 지원합니다.');
  // Encoded separators and dot segments must not escape an administrator-selected API prefix.
  if (/%(?:2f|5c|2e|00)/i.test(url.pathname) || /[\\\u0000-\u001f]/.test(value))
    throw new Error('API 주소 경로에 지원하지 않는 문자가 있습니다.');
  url.pathname = url.pathname.replace(/\/+$/, '');
  return url.href.replace(/\/$/, '');
}

function localRequest(baseUrl, suffix, { method='GET', headers={}, body, timeoutMs=60000, maxBytes=2097152, signal }={}) {
  const base = endpoint(baseUrl);
  if (!/^\/(models|responses)$/.test(suffix)) throw new Error('허용되지 않은 로컬 API 경로입니다.');
  const url = new URL(base + suffix);
  return new Promise((resolve, reject) => {
    const transport = url.protocol === 'https:' ? https : http;
    const req = transport.request(url, { method, headers, agent:false, signal }, res => {
      if (res.statusCode >= 300 && res.statusCode < 400) {
        res.resume(); reject(new Error('로컬 서버의 리다이렉트는 허용하지 않습니다.')); return;
      }
      let size=0; const chunks=[];
      res.on('data', chunk => { size+=chunk.length; if(size>maxBytes) res.destroy(new Error('서버 응답이 너무 큽니다.')); else chunks.push(chunk); });
      res.on('error', reject);
      res.on('end',()=>resolve({status:res.statusCode,headers:res.headers,body:Buffer.concat(chunks)}));
    });
    req.setTimeout(timeoutMs,()=>req.destroy(new Error('로컬 서버 응답 시간이 초과되었습니다.')));
    req.on('error', reject);
    req.end(body);
  });
}

function modelIds(payload) {
  if (!payload || !Array.isArray(payload.data)) throw new Error('서버가 올바른 /models 목록을 반환하지 않았습니다. 모델 ID를 직접 입력할 수 있습니다.');
  return [...new Set(payload.data.filter(x=>typeof x?.id==='string'&&x.id.length>0&&x.id.length<=256).map(x=>x.id))].map(id=>({id}));
}
module.exports={endpoint,localRequest,modelIds};
