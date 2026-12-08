'use strict';
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {atomicWrite}=require('./settings.cjs');
const clone=value=>JSON.parse(JSON.stringify(value));
const statuses=new Set(['idle','running','completed','failed','interrupted','skipped_busy','skipped_project','missed']);
function calendar(value){
  if(!value)return null;
  if(!['daily','weekly'].includes(value.type)||typeof value.time!=='string'||!/^([01]\d|2[0-3]):[0-5]\d$/.test(value.time))throw Error('예약 요일과 시각을 확인하세요.');
  if(value.type==='daily')return {type:'daily',time:value.time};
  if(!Array.isArray(value.weekdays)||!value.weekdays.length||value.weekdays.some(n=>!Number.isInteger(n)||n<0||n>6))throw Error('예약할 요일을 선택하세요.');
  return {type:'weekly',time:value.time,weekdays:[...new Set(value.weekdays)].sort()};
}
function nextRun(w,now){
  if(!w.schedule)return now+w.intervalMinutes*60000;
  const [hours,minutes]=w.schedule.time.split(':').map(Number);
  for(let offset=0;offset<=7;offset++){
    const next=new Date(now);next.setDate(next.getDate()+offset);next.setHours(hours,minutes,0,0);
    if(next.getTime()>now && (w.schedule.type==='daily'||w.schedule.weekdays.includes(next.getDay())))return next.getTime();
  }
  throw Error('다음 예약 시각을 계산할 수 없습니다.');
}
class WorkflowStore{
  constructor(dataRoot,{write=atomicWrite,clock=Date.now}={}){this.file=path.join(dataRoot,'workflows.json');this.write=write;this.clock=clock;this.data=null;}
  validate(data){
    if(!data||data.version!==1||!Array.isArray(data.workflows)||data.workflows.length>500)throw Error('지원하지 않는 로컬 작업 저장 형식입니다.');
    const ids=new Set();
    for(const w of data.workflows){
      if(!w||typeof w.id!=='string'||!/^[a-zA-Z0-9-]{1,100}$/.test(w.id)||ids.has(w.id)||typeof w.name!=='string'||!w.name.trim()||w.name.length>120||/[\u0000-\u001f]/.test(w.name)||typeof w.prompt!=='string'||!w.prompt.trim()||w.prompt.length>100000||!path.isAbsolute(w.workspace||'')||typeof w.enabled!=='boolean'||!Number.isInteger(w.intervalMinutes)||(w.intervalMinutes!==0&&(w.intervalMinutes<5||w.intervalMinutes>10080))||!statuses.has(w.lastStatus)||!Number.isFinite(w.nextRunAt)||w.nextRunAt<0)throw Error('로컬 작업 정보가 손상되었습니다.');
      if(w.schedule)calendar(w.schedule);
      if(w.targetThreadId!==undefined && (typeof w.targetThreadId!=='string'||!w.targetThreadId||w.targetThreadId.length>200))throw Error('예약 대화 ID가 올바르지 않습니다.');
      if(w.enabled&&!w.schedule&&w.intervalMinutes===0)throw Error('수동 템플릿에는 주기 실행을 활성화할 수 없습니다.');
      ids.add(w.id);
    }
  }
  load(){
    if(this.data)return this.data;
    if(!fs.existsSync(this.file))return this.data={version:1,workflows:[]};
    let data;try{if(fs.statSync(this.file).size>8*1024*1024)throw Error('8MB 제한 초과');data=JSON.parse(fs.readFileSync(this.file,'utf8'));this.validate(data);}catch(error){throw Error('로컬 작업 파일을 읽지 못했습니다. 기존 파일을 유지합니다: '+error.message);}
    let changed=false;const now=this.clock();
    for(const w of data.workflows){
      if(w.lastStatus==='running'){w.lastStatus='interrupted';changed=true;}
      // An application restart never replays missed side effects.
      if(w.enabled&&w.nextRunAt<=now){w.nextRunAt=nextRun(w,now);w.lastStatus='missed';changed=true;}
    }
    if(changed)this.commit(data);else this.data=data;return this.data;
  }
  commit(data){this.validate(data);const text=JSON.stringify(data,null,2);if(Buffer.byteLength(text)>8*1024*1024)throw Error('로컬 작업 저장 크기 제한(8MB)을 초과했습니다.');this.write(this.file,text);this.data=data;}
  mutate(fn){const data=clone(this.load()),result=fn(data);this.commit(data);return clone(result??null);}
  list(){return {workflows:clone(this.load().workflows)};}
  get(id){const w=this.load().workflows.find(w=>w.id===id);if(!w)throw Error('저장된 작업을 찾을 수 없습니다.');return clone(w);}
  save(input,workspace){
    if(!input||typeof input!=='object')throw Error('작업 정보가 필요합니다.');
    if(input.enabled!==undefined&&typeof input.enabled!=='boolean')throw Error('주기 실행 여부는 명시적인 true 또는 false여야 합니다.');
    const actual=fs.realpathSync.native(workspace);if(!fs.statSync(actual).isDirectory())throw Error('작업 프로젝트가 없습니다.');
    const old=input.id?this.get(input.id):null,intervalMinutes=Number(input.intervalMinutes??0),enabled=input.enabled===true;
    const schedule=calendar(input.schedule),target=input.targetThreadId||null;
    const value={...(schedule?{schedule}:{}),...(target?{targetThreadId:target}:{}),id:old?.id??crypto.randomUUID(),name:String(input.name??'').trim(),prompt:String(input.prompt??'').trim(),workspace:actual,intervalMinutes,enabled,nextRunAt:enabled?nextRun({schedule,intervalMinutes},this.clock()):0,lastStatus:old?.lastStatus??'idle',...(old?.lastRunAt?{lastRunAt:old.lastRunAt}:{}),...(old?.threadId?{threadId:old.threadId}:{})};
    return this.mutate(d=>{const index=d.workflows.findIndex(w=>w.id===value.id);if(index<0)d.workflows.push(value);else d.workflows[index]=value;return value;});
  }
  remove(id){this.get(id);return this.mutate(d=>{d.workflows=d.workflows.filter(w=>w.id!==id);return {ok:true};});}
  mark(id,status,{threadId}={}){return this.mutate(d=>{const w=d.workflows.find(w=>w.id===id);if(!w)throw Error('작업이 없습니다.');w.lastStatus=status;if(status==='running'){w.lastRunAt=new Date(this.clock()).toISOString();w.threadId=threadId;}if(w.enabled)w.nextRunAt=nextRun(w,this.clock());return w;});}
  due(){return this.list().workflows.filter(w=>w.enabled&&w.nextRunAt<=this.clock());}
}
class WorkflowScheduler{
  constructor({store,isBusy,isProjectActive,run,onError=()=>{}}){Object.assign(this,{store,isBusy,isProjectActive,run,onError});this.ticking=false;this.closed=false;}
  start(){this.closed=false;this.store.load();if(!this.timer){this.timer=setInterval(()=>this.tick(),30000);this.timer.unref?.();}}
  async tick(){
    if(this.closed||this.ticking)return;this.ticking=true;
    try{for(const w of this.store.due()){
      if(this.closed)break;
      if(this.isBusy(w)){if(w.targetThreadId)continue;this.store.mark(w.id,'skipped_busy');continue;}
      if(!this.isProjectActive(w.workspace)&&!w.targetThreadId){this.store.mark(w.id,'skipped_project');continue;}
      try{await this.run(w.id);}catch(error){this.store.mark(w.id,this.closed?'interrupted':'failed');if(!this.closed)this.onError(error);}
    }}catch(error){this.onError(error);}finally{this.ticking=false;}
  }
  stop(){this.closed=true;clearInterval(this.timer);this.timer=null;}
}
module.exports={WorkflowStore,WorkflowScheduler};
