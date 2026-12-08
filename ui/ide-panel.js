'use strict';
(()=>{
  const product=window.MydexProduct, panel=document.getElementById('files-view');
  if(!product || !panel)return;
  const details=document.createElement('details'),summary=document.createElement('summary');
  summary.textContent='VS Code 연결';details.append(summary);panel.append(details);
  const hint=document.createElement('p');hint.className='field-help';hint.textContent='VS Code에 배포 폴더의 Mydex-IDE.vsix를 설치하고 같은 폴더에서 Mydex: 로컬 대화 연결을 실행하세요.';details.append(hint);
  const code=document.createElement('input');code.readOnly=true;code.hidden=true;code.setAttribute('aria-label','IDE 연결 코드');
  const status=document.createElement('p');status.setAttribute('role','status');status.className='field-help';
  const label=document.createElement('label'),include=document.createElement('input');include.type='checkbox';label.append(include,' 열린 파일과 선택 영역을 요청에 포함');
  async function refresh(){const s=await product.invoke('ide:status');status.textContent=s.paired?'연결됨 · '+(s.files.join(', ')||'공유된 파일 없음'):'연결된 편집기 없음';include.checked=s.include;include.disabled=!s.paired;if(s.paired){code.value='';code.hidden=true;}}
  function button(text,id,run){const b=document.createElement('button');b.type='button';b.id=id;b.textContent=text;b.className='secondary-button';b.addEventListener('click',()=>run().catch(e=>{status.textContent=e.message;}));details.append(b);}
  button('연결 코드 만들기','ide-pair',async()=>{const value=await product.invoke('ide:pair');code.value=value.code;code.hidden=false;code.select();status.textContent='2분 안에 VS Code에 코드를 입력하세요.';});
  button('연결 해제','ide-disconnect',async()=>{await product.invoke('ide:disconnect');code.value='';code.hidden=true;await refresh();});
  details.append(code,label,status);
  include.addEventListener('change',()=>product.invoke('ide:include',{enabled:include.checked}).then(refresh).catch(e=>{status.textContent=e.message;}));
  details.addEventListener('toggle',()=>{if(details.open)refresh().catch(e=>{status.textContent=e.message;});});
  window.mydex.onEvent(e=>{if(e.type==='ide-context' && details.open)refresh().catch(()=>{});});
  window.addEventListener('mydex-context',()=>{if(details.open)refresh().catch(()=>{});});
})();
