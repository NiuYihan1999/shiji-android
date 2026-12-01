// Standalone backup format and per-source immutable history, shared by all IO targets.
globalThis.BackupHistory = (() => {
  'use strict';
  const FORMAT='shiji-backup', SCHEMA='1.0', INDEX='shiji-backup-index',
    DAY=86400000, GRACE=DAY, SHA=/^[a-f0-9]{64}$/, ID=/^[A-Za-z0-9_-]{1,160}$/,
    DATE=/^\d{4}-\d{2}-\d{2}$/, MONTH=/^\d{4}-\d{2}$/, YEAR=/^\d{4}$/;
  const owns=(o,k)=>Object.prototype.hasOwnProperty.call(o,k);
  const obj=v=>v!==null&&typeof v==='object'&&!Array.isArray(v);
  const fail=(message,code='invalid')=>Object.assign(new Error(message),{code});
  const need=(ok,msg,code)=>{if(!ok)throw fail(msg,code);};
  const missing=e=>Number(e?.status)===404;
  const clone=v=>JSON.parse(canonical(v));
  const isDate=v=>typeof v==='string'&&Number.isFinite(Date.parse(v));
  const validDay=v=>typeof v==='string'&&DATE.test(v)&&isDate(v)&&new Date(v+'T00:00:00Z').toISOString().slice(0,10)===v;
  const hex=arr=>Array.from(arr,n=>n.toString(16).padStart(2,'0')).join('');
  const bytes=s=>new TextEncoder().encode(s);
  function canonical(value){
    const seen=new Set();
    function walk(v){
      if(v===null||typeof v==='string'||typeof v==='boolean')return JSON.stringify(v);
      if(typeof v==='number'){need(Number.isFinite(v),'备份含无法以 JSON 保存的数字');return JSON.stringify(v);}
      need(typeof v==='object'&&v!==null,'备份含无法以 JSON 保存的字段');
      need(!seen.has(v),'备份含循环引用');seen.add(v);
      let result;
      if(Array.isArray(v)){
        need(Object.keys(v).length===v.length&&Array.from({length:v.length},(_,i)=>owns(v,i)).every(Boolean),'备份含不完整数组');
        result='['+v.map(walk).join(',')+']';
      }else{
        const proto=Object.getPrototypeOf(v);
        need(proto===null||proto===Object.prototype,'备份含非 JSON 对象');
        result='{'+Object.keys(v).sort().map(key=>JSON.stringify(key)+':'+walk(v[key])).join(',')+'}';
      }
      seen.delete(v);return result;
    }
    return walk(value);
  }
  // File-URL WebViews without SubtleCrypto use this standard SHA-256 implementation.
  function shaFallback(data){
    const k=[0x428a2f98,0x71374491,0xb5c0fbcf,0xe9b5dba5,0x3956c25b,0x59f111f1,0x923f82a4,0xab1c5ed5,0xd807aa98,0x12835b01,0x243185be,0x550c7dc3,0x72be5d74,0x80deb1fe,0x9bdc06a7,0xc19bf174,0xe49b69c1,0xefbe4786,0x0fc19dc6,0x240ca1cc,0x2de92c6f,0x4a7484aa,0x5cb0a9dc,0x76f988da,0x983e5152,0xa831c66d,0xb00327c8,0xbf597fc7,0xc6e00bf3,0xd5a79147,0x06ca6351,0x14292967,0x27b70a85,0x2e1b2138,0x4d2c6dfc,0x53380d13,0x650a7354,0x766a0abb,0x81c2c92e,0x92722c85,0xa2bfe8a1,0xa81a664b,0xc24b8b70,0xc76c51a3,0xd192e819,0xd6990624,0xf40e3585,0x106aa070,0x19a4c116,0x1e376c08,0x2748774c,0x34b0bcb5,0x391c0cb3,0x4ed8aa4a,0x5b9cca4f,0x682e6ff3,0x748f82ee,0x78a5636f,0x84c87814,0x8cc70208,0x90befffa,0xa4506ceb,0xbef9a3f7,0xc67178f2];
    const h=[0x6a09e667,0xbb67ae85,0x3c6ef372,0xa54ff53a,0x510e527f,0x9b05688c,0x1f83d9ab,0x5be0cd19];
    const len=Math.ceil((data.length+9)/64)*64, pad=new Uint8Array(len), view=new DataView(pad.buffer);
    pad.set(data);pad[data.length]=0x80;view.setUint32(len-8,Math.floor(data.length/0x20000000));view.setUint32(len-4,data.length*8>>>0);
    const r=(v,s)=>(v>>>s)|(v<<(32-s)), w=new Int32Array(64);
    for(let off=0;off<len;off+=64){
      for(let i=0;i<16;i++)w[i]=view.getInt32(off+i*4);
      for(let i=16;i<64;i++){const x=w[i-15],y=w[i-2];w[i]=(w[i-16]+(r(x,7)^r(x,18)^(x>>>3))+w[i-7]+(r(y,17)^r(y,19)^(y>>>10)))|0;}
      let [a,b,c,d,e,f,g,z]=h;
      for(let i=0;i<64;i++){
        const t1=(z+(r(e,6)^r(e,11)^r(e,25))+((e&f)^(~e&g))+k[i]+w[i])|0;
        const t2=((r(a,2)^r(a,13)^r(a,22))+((a&b)^(a&c)^(b&c)))|0;
        z=g;g=f;f=e;e=(d+t1)|0;d=c;c=b;b=a;a=(t1+t2)|0;
      }
      [a,b,c,d,e,f,g,z].forEach((v,i)=>h[i]=(h[i]+v)|0);
    }
    return h.map(v=>(v>>>0).toString(16).padStart(8,'0')).join('');
  }
  async function hashText(s){
    const data=bytes(s);
    if(globalThis.crypto?.subtle)try{return hex(new Uint8Array(await globalThis.crypto.subtle.digest('SHA-256',data)));}catch(_){}
    return shaFallback(data);
  }
  const hash=v=>hashText(canonical(v));
  function uid(){
    if(globalThis.crypto?.randomUUID)return crypto.randomUUID();
    if(globalThis.crypto?.getRandomValues)return hex(crypto.getRandomValues(new Uint8Array(16)));
    return Date.now().toString(36)+'-'+Math.random().toString(36).slice(2)+'-'+Math.random().toString(36).slice(2);
  }
  function dayAt(d,zone){
    try{
      const parts=new Intl.DateTimeFormat('en-CA',{timeZone:zone||undefined,year:'numeric',month:'2-digit',day:'2-digit'}).formatToParts(d);
      const v=k=>parts.find(p=>p.type===k)?.value;return v('year')+'-'+v('month')+'-'+v('day');
    }catch(_){return d.toISOString().slice(0,10);}
  }
  function tz(){try{return Intl.DateTimeFormat().resolvedOptions().timeZone||'UTC';}catch(_){return 'UTC';}}
  function offsetStamp(d,zone){
    try{
      const parts=new Intl.DateTimeFormat('en-CA',{timeZone:zone,year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',second:'2-digit',hourCycle:'h23'}).formatToParts(d);
      const v=k=>parts.find(p=>p.type===k)?.value, date=v('year')+'-'+v('month')+'-'+v('day'), time=v('hour')+':'+v('minute')+':'+v('second');
      const n=Math.round((Date.parse(date+'T'+time+'Z')-Math.floor(d.getTime()/1000)*1000)/60000),
        off=(n<0?'-':'+')+String(Math.floor(Math.abs(n)/60)).padStart(2,'0')+':'+String(Math.abs(n)%60).padStart(2,'0');
      return date+'T'+time+'.'+String(d.getUTCMilliseconds()).padStart(3,'0')+off;
    }catch(_){return d.toISOString();}
  }
  function header(meta={}){
    const d=new Date(meta.createdAt??meta.created_at??Date.now()), zone=String(meta.timezone||tz());
    need(Number.isFinite(d.getTime()),'备份时间无效');
    const createdAt=typeof(meta.createdAt??meta.created_at)==='string'&&( /(?:Z|[+-]\d{2}:\d{2})$/i.test(meta.createdAt??meta.created_at))
      ?meta.createdAt??meta.created_at:offsetStamp(d,zone);
    const localDay=meta.localDay??meta.local_day??dayAt(d,zone), id=meta.id??meta.snapshotId??meta.snapshot_id??uid();
    need(validDay(localDay)&&typeof id==='string'&&ID.test(id),'备份日期或编号无效');
    const out={format:FORMAT,schema_version:SCHEMA,snapshot_id:id,kind:'full',app_version:String(meta.appVersion??meta.app_version??'未知'),
      created_at:createdAt,timezone:zone,local_day:localDay,required_features:[]};
    if(Number.isSafeInteger(meta.changeSeq??meta.change_seq)&&Number(meta.changeSeq??meta.change_seq)>=0)out.change_seq=meta.changeSeq??meta.change_seq;
    if(meta.reason!=null)out.reason=String(meta.reason);
    if(typeof meta.nonempty==='boolean')out.nonempty=meta.nonempty;
    const offset=meta.timezoneOffset??meta.timezone_offset_minutes;
    if(Number.isInteger(offset)&&Math.abs(offset)<=14*60)out.timezone_offset_minutes=offset;
    else {
      const match=/(?:([+-])(\d{2}):(\d{2}))$/.exec(offsetStamp(d,zone));
      if(match)out.timezone_offset_minutes=(match[1]==='-'?-1:1)*(Number(match[2])*60+Number(match[3]));
      else out.timezone_offset_minutes=0;
    }
    return out;
  }
  function checkVersion(doc,kind){
    need(obj(doc)&&doc.format===FORMAT,'无法识别的备份格式');
    const compatibleMinor=kind==='full'&&typeof doc.schema_version==='string'&&/^1\.\d+$/.test(doc.schema_version);
    need(doc.schema_version===SCHEMA||compatibleMinor,'备份格式版本 '+String(doc.schema_version)+' 暂不支持，请升级食记。','unsupported');
    const keys=new Set(['format','schema_version','snapshot_id','kind','app_version','created_at','timezone','local_day','required_features','state_sha256','change_seq','reason','nonempty','timezone_offset_minutes',...(kind==='full'?['payload']:['patch','base_id','base_state_sha256'])]);
    need(Object.keys(doc).every(k=>keys.has(k)),'备份包含当前版本无法无损识别的版本头，请升级食记。','unsupported');
    need(Array.isArray(doc.required_features),'备份缺少所需格式能力说明');
    const allowed=new Set(['diet-plan-exercise-v1',...(kind==='diff'?['cumulative-diff-v1']:[])]);
    need(doc.required_features.every(s=>allowed.has(s)),'备份需要当前版本尚不支持的能力，请升级食记。','unsupported');
  }
  function checkHeader(doc,kind){
    checkVersion(doc,kind);
    need(doc.kind===kind&&typeof doc.snapshot_id==='string'&&ID.test(doc.snapshot_id)&&typeof doc.app_version==='string'&&isDate(doc.created_at)&&
      validDay(doc.local_day)&&typeof doc.timezone==='string'&&SHA.test(doc.state_sha256),'备份版本头无法验证');
    if(kind==='diff')need(doc.required_features.includes('cumulative-diff-v1')&&ID.test(doc.base_id)&&SHA.test(doc.base_state_sha256),'差异版本缺少基准信息');
  }
  // Explicit feature requirement prevents earlier readers from treating
  // exercise-only or plan-only snapshots as empty and losing their meaning.
  function recordFeatures(p){
    const isNew=r=>r?.type==='exercise'||r?.type==='diet_plan';
    const records=p?.journal?.logDoc?.records||[];
    const trash=p?.recentlyDeleted||[];
    return records.some(isNew)||trash.some(d=>(d?.descriptor?.records?.changes||[]).some(c=>(c.old||[]).some(isNew)||(c.now||[]).some(isNew)))?['diet-plan-exercise-v1']:[];
  }
  async function makeFull(payload,meta={}){
    need(obj(payload),'备份数据容器无效');
    const p=clone(payload);return {...header(meta),required_features:recordFeatures(p),state_sha256:await hash(p),payload:p};
  }
  async function decodeFull(doc){
    if(typeof doc==='string')doc=JSON.parse(doc);
    checkHeader(doc,'full');need(obj(doc.payload),'完整备份缺少业务数据');
    need(await hash(doc.payload)===doc.state_sha256,'备份内容校验失败');
    return clone(doc.payload);
  }
  // Deltas are anchored to the full snapshot, not another delta. Array edits
  // retain every revision of changed identities and an exact occurrence order.
  const same=(a,b)=>canonical(a)===canonical(b);
  const identityKind=path=>path.at(-2)==='foodsDoc'&&path.at(-1)==='foods'?'foods':path.at(-2)==='logDoc'&&path.at(-1)==='records'?'records':null;
  function identity(row,kind){
    need(obj(row),'旧数据数组无法无损地生成差异','full-only');
    if(kind==='foods'){need(typeof row.food_id==='string'&&row.food_id,'旧食物编号不完整','full-only');return row.food_id;}
    need(typeof row.type==='string'&&row.type&&typeof row.record_id==='string'&&row.record_id,'旧记录编号不完整','full-only');
    return JSON.stringify([row.type,row.record_id]);
  }
  function group(rows,kind){
    const groups=new Map(),order=[];
    for(const row of rows){const id=identity(row,kind);if(!groups.has(id))groups.set(id,[]);groups.get(id).push(row);order.push(id);}
    return {groups,order};
  }
  function groupPatch(a,b,kind,path){
    const before=group(a,kind),after=group(b,kind),replacements=[],removed=[];
    for(const id of before.groups.keys())if(!after.groups.has(id))removed.push(id);
    for(const [id,rows] of after.groups)if(!before.groups.has(id)||!same(before.groups.get(id),rows))replacements.push([id,rows]);
    const result={op:'rows',path,replacements,removed};
    if(!same(before.order,after.order))result.order=after.order;
    return result;
  }
  function buildPatch(a,b,path=[],out=[]){
    if(same(a,b))return out;
    const kind=identityKind(path);
    if(kind&&Array.isArray(a)&&Array.isArray(b)){out.push(groupPatch(a,b,kind,path));return out;}
    if(obj(a)&&obj(b)){
      for(const k of new Set([...Object.keys(a),...Object.keys(b)])){
        if(!owns(b,k))out.push({op:'remove',path:[...path,k]});
        else if(!owns(a,k))out.push({op:'set',path:[...path,k],value:b[k]});
        else buildPatch(a[k],b[k],[...path,k],out);
      }
    }else out.push({op:'set',path,value:b});
    return out;
  }
  function define(parent,key,value){Object.defineProperty(parent,key,{value,writable:true,enumerable:true,configurable:true});}
  function applyPatch(base,patch){
    need(Array.isArray(patch),'差异内容无效');
    const out=clone(base), touched=new Set();
    for(const p of patch){
      need(obj(p)&&Array.isArray(p.path)&&p.path.length&&p.path.every(k=>typeof k==='string'),'差异路径无效');
      const token=JSON.stringify(p.path);need(!touched.has(token),'差异路径重复');touched.add(token);
      let parent=out;for(const k of p.path.slice(0,-1)){need(obj(parent)&&owns(parent,k),'差异父字段缺失');parent=parent[k];}
      need(obj(parent),'差异目标不是对象');
      const key=p.path.at(-1);
      if(p.op==='remove'){need(owns(parent,key),'差异删除目标缺失');delete parent[key];}
      else if(p.op==='set'){need(owns(p,'value'),'差异字段缺失');define(parent,key,clone(p.value));}
      else if(p.op==='rows'){
        const kind=identityKind(p.path);need(kind&&Array.isArray(parent[key])&&Array.isArray(p.removed)&&Array.isArray(p.replacements),'差异记录组无效');
        const g=group(parent[key],kind),seen=new Set();
        for(const id of p.removed){need(typeof id==='string'&&!seen.has(id)&&g.groups.has(id),'差异删除记录组无效');seen.add(id);g.groups.delete(id);}
        for(const pair of p.replacements){need(Array.isArray(pair)&&pair.length===2&&typeof pair[0]==='string'&&!seen.has(pair[0])&&Array.isArray(pair[1])&&pair[1].length&&pair[1].every(row=>identity(row,kind)===pair[0]),'差异替换记录组无效');seen.add(pair[0]);g.groups.set(pair[0],pair[1]);}
        const order=p.order??g.order, counts=new Map(),rows=[];
        need(Array.isArray(order),'差异排序无效');
        for(const id of order){const list=g.groups.get(id),n=counts.get(id)||0;need(list&&n<list.length,'差异记录次序不完整');rows.push(list[n]);counts.set(id,n+1);}
        for(const [id,list] of g.groups)need(counts.get(id)===list.length,'差异记录次序缺失');
        define(parent,key,rows);
      }else throw fail('差异操作不支持','unsupported');
    }
    return out;
  }
  async function fullFromDiff(doc,base){
    checkHeader(doc,'diff');const payload=await decodeFull(base);
    need(doc.base_id===base.snapshot_id&&doc.base_state_sha256===base.state_sha256,'差异备份的完整基准不匹配');
    const restored=applyPatch(payload,doc.patch);
    need(await hash(restored)===doc.state_sha256,'累计差异恢复后的业务数据校验失败');
    const {base_id,base_state_sha256,patch,kind,required_features,...head}=doc;
    return {...head,kind:'full',required_features:recordFeatures(restored),payload:restored};
  }
  async function compressedSize(text){
    if(typeof CompressionStream!=='undefined'&&typeof Blob!=='undefined'&&typeof Response!=='undefined')try{
      return (await new Response(new Blob([text]).stream().pipeThrough(new CompressionStream('gzip'))).arrayBuffer()).byteLength;
    }catch(_){}
    return bytes(text).length;
  }
  const rollingFull=id=>'rolling/full-'+id+'.json.gz';
  const rollingDiff=(id,base)=>'rolling/diff-'+id+'--'+base+'.json.gz';
  const rollingName=/^(?:full-[A-Za-z0-9_-]{1,160}|diff-[A-Za-z0-9_-]{1,160}--[A-Za-z0-9_-]{1,160})\.json\.gz$/;
  const generationName=/^index-(\d+)-[A-Za-z0-9_-]+\.json$/;
  const compactTime=v=>new Date(v).toISOString().replace(/[-:.]/g,'');
  const monthlyPath=d=>'monthly/'+d.localDay.slice(0,4)+'/'+d.localDay.slice(0,7)+'--'+d.localDay+'--'+compactTime(d.createdAt)+'--'+(d.changeSeq??0)+'--'+d.id+'.json';
  const monthlyName=/^(\d{4}-\d{2})--(\d{4}-\d{2}-\d{2})--(\d{8}T\d{9}Z)--(\d+)--([A-Za-z0-9_-]{1,160})\.json$/;
  function parseMonthly(name,year){
    const m=monthlyName.exec(name);if(!m||m[1]!==m[2].slice(0,7)||m[1].slice(0,4)!==year||!validDay(m[2]))return null;
    const t=m[3],iso=t.slice(0,4)+'-'+t.slice(4,6)+'-'+t.slice(6,8)+'T'+t.slice(9,11)+':'+t.slice(11,13)+':'+t.slice(13,15)+'.'+t.slice(15,18)+'Z';
    if(!isDate(iso))return null;
    return {id:'monthly:'+m[1]+':'+m[5],snapshotId:m[5],path:'monthly/'+year+'/'+name,createdAt:iso,localDay:m[2],changeSeq:Number(m[4]),appVersion:'未知（打开版本后显示）',timezone:'',kind:'monthly',reason:'monthly',locked:true,protectedUntil:null,permanent:true};
  }
  const newest=(a,b)=>Date.parse(b.createdAt)-Date.parse(a.createdAt)||(b.changeSeq??0)-(a.changeSeq??0)||b.id.localeCompare(a.id);
  function descriptor(doc,path,integrity,meta={}){
    return {id:doc.snapshot_id,path,kind:doc.kind,createdAt:doc.created_at,localDay:doc.local_day,timezone:doc.timezone,
      appVersion:doc.app_version,stateSha256:doc.state_sha256,changeSeq:doc.change_seq??0,reason:String(meta.reason??doc.reason??'manual'),
      locked:!!meta.locked,protectedUntil:meta.protectedUntil||null,nonempty:meta.nonempty??doc.nonempty??true,...integrity,
      ...(doc.kind==='diff'?{baseId:doc.base_id,baseStateSha256:doc.base_state_sha256}:{})};
  }
  function checkDesc(d,base=false){
    need(obj(d)&&ID.test(d.id)&&['full','diff'].includes(d.kind)&&isDate(d.createdAt)&&validDay(d.localDay)&&
      typeof d.appVersion==='string'&&typeof d.timezone==='string'&&typeof d.nonempty==='boolean'&&SHA.test(d.stateSha256)&&SHA.test(d.fileSha256)&&
      Number.isSafeInteger(d.fileSize)&&d.fileSize>=0&&typeof d.locked==='boolean'&&
      (d.protectedUntil===null||isDate(d.protectedUntil)),'备份索引记录不完整');
    const fields=new Set(['id','path','kind','createdAt','localDay','timezone','appVersion','stateSha256','changeSeq','reason','locked','protectedUntil','nonempty','fileSha256','fileSize','physicalSize','physicalSha256','baseId','baseStateSha256','recoveredUncertain']);
    need(Object.keys(d).every(k=>fields.has(k)),'备份索引记录含当前版本无法解释的字段，请升级食记。','unsupported');
    need(d.physicalSize===undefined||(Number.isSafeInteger(d.physicalSize)&&d.physicalSize>=0),'备份索引物理大小无效');
    need(d.physicalSha256===undefined||SHA.test(d.physicalSha256),'备份索引物理校验无效');
    if(d.kind==='diff')need(!base&&ID.test(d.baseId)&&SHA.test(d.baseStateSha256)&&d.path===rollingDiff(d.id,d.baseId),'差异索引路径无效');
    else need(d.path===rollingFull(d.id)||(base&&d.path===monthlyPath(d)),'完整索引路径无效');
  }
  function indexCore(index){
    const {index_sha256,...core}=index;return core;
  }
  async function validateIndex(index,device){
    need(obj(index),'备份索引结构无效');
    need(index.format===INDEX,'无法识别备份索引，请升级食记。','unsupported');
    need(index.schema_version===SCHEMA,'备份索引来自不支持的版本，请升级食记。','unsupported');
    const fields=new Set(['format','schema_version','device','generation','generationPath','publishedAt','previousGeneration','previousHash','snapshots','bases','activeBase','candidates','sealedMonths','hasNonEmpty','index_sha256','gcHold']);
    need(Object.keys(index).every(k=>fields.has(k)),'备份索引含当前版本无法解释的字段，请升级食记。','unsupported');
    need(index.device===device&&Number.isSafeInteger(index.generation)&&index.generation>=1&&isDate(index.publishedAt)&&
      typeof index.generationPath==='string'&&generationName.test(index.generationPath.replace(/^indexes\//,''))&&
      index.generationPath.startsWith('indexes/index-'+index.generation+'-')&&SHA.test(index.index_sha256)&&
      Array.isArray(index.snapshots)&&Array.isArray(index.bases)&&Array.isArray(index.candidates)&&obj(index.sealedMonths)&&typeof index.hasNonEmpty==='boolean'&&(index.gcHold===undefined||typeof index.gcHold==='boolean'),
      '备份索引结构无效');
    need(await hash(indexCore(index))===index.index_sha256,'备份索引校验失败');
    const ids=new Set(),baseMap=new Map();
    for(const d of index.bases){checkDesc(d,true);need(d.kind==='full'&&!baseMap.has(d.id),'完整基准索引重复');baseMap.set(d.id,d);}
    for(const d of index.snapshots){
      checkDesc(d);need(!ids.has(d.id),'备份版本编号重复');ids.add(d.id);
      if(d.kind==='diff'){const b=baseMap.get(d.baseId);need(b&&b.stateSha256===d.baseStateSha256,'备份索引中的基准缺失');}
      if(d.kind==='full'&&baseMap.has(d.id))need(baseMap.get(d.id).stateSha256===d.stateSha256,'完整基准校验与版本不一致');
    }
    need(index.activeBase===null||baseMap.has(index.activeBase),'当前完整基准缺失');
    const candidates=new Set();
    for(const c of index.candidates){
      need(obj(c)&&typeof c.path==='string'&&c.path.startsWith('rolling/')&&rollingName.test(c.path.slice(8))&&isDate(c.since)&&!candidates.has(c.path),'备份清理候选无效');
      need(Object.keys(c).every(k=>['path','since'].includes(k)),'备份清理候选含未知字段，请升级食记。','unsupported');
      candidates.add(c.path);
    }
    for(const [month,v] of Object.entries(index.sealedMonths)){
      need(MONTH.test(month)&&obj(v)&&ID.test(v.id)&&SHA.test(v.stateSha256)&&isDate(v.createdAt)&&validDay(v.localDay)&&v.localDay.slice(0,7)===month&&v.path===monthlyPath(v),'备份月档记录无效');
      need(Object.keys(v).every(k=>['id','stateSha256','createdAt','localDay','path','changeSeq'].includes(k)),'备份月档记录含未知字段，请升级食记。','unsupported');
    }
    if(index.generation>1)need(index.previousGeneration===index.generation-1&&SHA.test(index.previousHash),'上一代索引记录无效');
    return index;
  }
  const fresh=device=>({format:INDEX,schema_version:SCHEMA,device,generation:0,publishedAt:null,generationPath:null,
    previousGeneration:0,previousHash:null,snapshots:[],bases:[],activeBase:null,candidates:[],sealedMonths:{},hasNonEmpty:false});
  const shared=new Map(),ioIds=new WeakMap();
  const scope=(io,device)=>{
    if(io.cacheKey!=null)return 'key:'+io.cacheKey+':'+device;
    if(!ioIds.has(io))ioIds.set(io,uid());return 'io:'+ioIds.get(io)+':'+device;
  };
  function open(io,device){
    need(io&&['read','write','list','remove','mkdir'].every(k=>typeof io[k]==='function'),'备份存储适配器不可用');
    need(typeof device==='string'&&ID.test(device)&&device!=='-'&&device!=='_','来源设备编号无效');
    const key=scope(io,device);
    if(!shared.has(key))shared.set(key,{queue:Promise.resolve(),head:null,goodHead:null,headCacheTried:false,base:null,baseCacheTried:false,monthly:new Map()});
    const cache=shared.get(key), url=p=>device+(p?'/'+p:''),
      ioRead=(p,o)=>io.read(url(p),o),ioWrite=(p,t,o)=>io.write(url(p),t,o),ioRemove=p=>io.remove(url(p)),ioMkdir=p=>io.mkdir(url(p));
    const run=fn=>{const p=cache.queue.then(fn);cache.queue=p.catch(()=>{});return p;};
    function now(value){const d=new Date(value??(typeof io.now==='function'?io.now():Date.now()));need(Number.isFinite(d.getTime()),'系统时间异常');return d;}
    async function getList(p){
      try{
        const list=await io.list(url(p));
        need(Array.isArray(list)&&list.complete!==false&&list.every(e=>obj(e)&&typeof e.name==='string'&&!/[\\/]/.test(e.name))&&new Set(list.map(e=>e.name)).size===list.length,'备份目录列表不完整');
        return list;
      }catch(e){if(missing(e))return [];throw e;}
    }
    const cacheName=k=>device+'-'+k+'.json';
    async function cachedRead(k){
      if(typeof io.cacheRead!=='function')return null;
      try{const raw=await io.cacheRead(cacheName(k));return typeof raw==='string'?JSON.parse(raw):null;}catch(_){return null;}
    }
    async function cachedWrite(k,value){
      if(typeof io.cacheWrite!=='function')return;
      try{await io.cacheWrite(cacheName(k),canonical(value));}catch(_){/* cache never decides success */}
    }
    async function rememberHead(h){
      cache.head=h;cache.goodHead=h;cache.headCacheTried=true;
      const row={version:1,text:h.text,etag:h.etag};await cachedWrite('head',{...row,cache_sha256:await hash(row)});
    }
    async function persistedHead(){
      if(cache.goodHead)return cache.goodHead;
      if(cache.headCacheTried)return null;
      cache.headCacheTried=true;
      const row=await cachedRead('head');
      if(row?.version===1&&typeof row.text==='string')try{
        const {cache_sha256,...body}=row;need(SHA.test(cache_sha256)&&await hash(body)===cache_sha256,'本机索引缓存校验失败');
        const idx=await validateIndex(JSON.parse(row.text),device);
        return cache.goodHead={idx,text:row.text,etag:typeof row.etag==='string'&&!/[\r\n]/.test(row.etag)?row.etag:null,recovery:false};
      }catch(_){}
      return null;
    }
    async function readIndex(p,known=null){
      let r;
      try{r=await ioRead(p,known?.etag?{ifNoneMatch:known.etag}:undefined);}
      catch(e){if(Number(e?.status)===304&&known?.etag)return {...known,recovery:false};throw e;}
      if(Number(r?.status)===304&&known?.etag)return {...known,recovery:false};
      need(typeof r?.text==='string','备份索引读取不完整');
      const idx=await validateIndex(JSON.parse(r.text),device);return {idx,text:r.text,etag:r.etag||null,recovery:false};
    }
    async function load({mutation=false,cached=false,retryFull=null}={}){
      if(cached&&cache.head)return cache.head;
      let primaryError;
      try{
        const known=await persistedHead(),h=await readIndex('index.json',known);
        if(known&&h.text===known.text&&h.etag===known.etag){cache.head=cache.goodHead=h;}else await rememberHead(h);return h;
      }catch(e){if(e?.code==='unsupported')throw e;primaryError=e;}
      // A network or authentication failure never masquerades as an empty history.
      if(primaryError?.status&&!missing(primaryError)&&Number(primaryError.status)!==409)throw primaryError;
      let previousError;
      try{
        const previous=await readIndex('index.prev.json');
        previous.recovery=true;cache.head=previous;
        if(mutation)throw fail('当前索引损坏，已暂停写入和清理；可浏览上一份已验证历史。','recovery-only');
        return previous;
      }catch(e){if(e?.code==='recovery-only'||e?.code==='unsupported')throw e;previousError=e;}
      if(missing(primaryError)&&missing(previousError)){
        // A missing entry with existing data or generations indicates a partial
        // publication or lost index, never a fresh empty target.
        const [rolling,generations]=await Promise.all([getList('rolling'),getList('indexes')]);
        const ownedRolling=rolling.filter(e=>!e.isDir&&rollingName.test(e.name)),ownedGenerations=generations.filter(e=>!e.isDir&&generationName.test(e.name));
        if(ownedRolling.length||ownedGenerations.length){
          // An explicitly retried first snapshot may have reached staging
          // before the very first index was committed. Verify that no other
          // version could be hidden before reusing that immutable snapshot.
          let retryOK=!!retryFull&&ownedRolling.every(e=>'rolling/'+e.name===rollingFull(retryFull.snapshot_id));
          if(retryOK&&ownedRolling.length){
            try{const staged=await ioRead(rollingFull(retryFull.snapshot_id));const doc=JSON.parse(staged.text);await decodeFull(doc);
              retryOK=doc.snapshot_id===retryFull.snapshot_id&&doc.state_sha256===retryFull.state_sha256;
            }catch(_){retryOK=false;}
          }
          if(retryOK)for(const e of ownedGenerations)try{
            const g=await readIndex('indexes/'+e.name);
            if(g.idx.generation!==1||g.idx.snapshots.length!==1||g.idx.snapshots[0].id!==retryFull.snapshot_id||g.idx.snapshots[0].stateSha256!==retryFull.state_sha256)retryOK=false;
          }catch(_){retryOK=false;}
          need(retryOK,'发现未建立索引的备份文件，已暂停写入和清理。','recovery-only');
        }
        const h={idx:fresh(device),text:null,etag:null,recovery:false};cache.head=h;return h;
      }
      if(!mutation&&!missing(primaryError)){
        // The original head exists but is damaged. A previously checked
        // immutable generation can be browsed in explicit recovery mode,
        // never republished or garbage-collected without reconciliation.
        if(cache.goodHead?.idx?.generation){const h={...cache.goodHead,recovery:true};cache.head=h;return h;}
        const gens=(await getList('indexes')).filter(e=>!e.isDir&&generationName.test(e.name)).sort((a,b)=>Number(generationName.exec(b.name)[1])-Number(generationName.exec(a.name)[1]));
        for(const e of gens)try{const g=await readIndex('indexes/'+e.name);g.recovery=true;cache.head=g;return g;}catch(_){}
      }
      cache.head=null;throw fail('备份索引无法验证，已暂停写入和清理。','recovery-only');
    }
    async function verifiedWrite(p,text,options={}){
      let response,err;
      try{response=await ioWrite(p,text,options);}catch(e){err=e;}
      const fileSha256=await hashText(text),fileSize=bytes(text).length;
      if(!err&&io.verifiedWrites===true&&Number.isSafeInteger(response?.size)&&response.size>0&&SHA.test(response?.sha256||'')){
        // Native put already performed the exact byte-for-byte verification.
        // Uncompressed data can additionally be verified against JS's bytes.
        if(!p.endsWith('.gz'))need(response.size===fileSize&&response.sha256===fileSha256,'备份文件物理校验不一致','verify');
        return {etag:response.etag||null,integrity:{fileSha256,fileSize,physicalSize:response.size,physicalSha256:response.sha256}};
      }
      let read;
      try{read=await ioRead(p);}catch(e){throw err||e;}
      // A lost response is safe only when the exact intended bytes are present.
      if(read?.text!==text)throw err||fail('备份文件写入后回读不一致：'+p,'verify');
      if(response?.size!==undefined&&read.size!==undefined)need(response.size===read.size,'备份文件物理长度不一致','verify');
      if(response?.sha256!==undefined&&read.sha256!==undefined)need(response.sha256===read.sha256,'备份文件物理校验不一致','verify');
      const integrity={fileSha256,fileSize};
      if(Number.isSafeInteger(read.size)&&read.size>=0)integrity.physicalSize=read.size;
      if(SHA.test(read.sha256||''))integrity.physicalSha256=read.sha256;
      return {etag:read.etag||response?.etag||null,integrity};
    }
    async function assertHead(h){
      if(!h.idx.generation){
        try{await ioRead('index.json');throw fail('备份索引已由其他任务写入，请重新打开。','conflict');}
        catch(e){if(!missing(e))throw e;}return;
      }
      let live;
      try{live=await readIndex('index.json',h);}
      catch(e){throw fail('备份索引状态已变化，已暂停写入和清理。','conflict');}
      need(live.idx.generation===h.idx.generation&&live.idx.index_sha256===h.idx.index_sha256,'备份索引版本发生冲突，请稍后重试。','conflict');
    }
    async function publish(h,next,d){
      need(!h.recovery,'索引恢复模式不允许写入','recovery-only');
      const gen=h.idx.generation+1, genPath='indexes/index-'+gen+'-'+uid()+'.json';
      const core={...indexCore(next),generation:gen,publishedAt:d.toISOString(),generationPath:genPath,
        previousGeneration:h.idx.generation,previousHash:h.idx.index_sha256||null};
      const idx={...core,index_sha256:await hash(core)};await validateIndex(idx,device);
      const text=canonical(idx);
      await ioMkdir('indexes');await verifiedWrite(genPath,text,{ifNoneMatch:'*'});
      await assertHead(h);
      if(h.idx.generation)await verifiedWrite('index.prev.json',h.text);
      const conditional=h.idx.generation?(h.etag&&!/^W\//i.test(h.etag)?{ifMatch:h.etag}:{}):{ifNoneMatch:'*'};
      const result=await verifiedWrite('index.json',text,conditional);
      const newHead={idx,text,etag:result.etag,recovery:false};await rememberHead(newHead);
      // The former head remains the sole fallback generation. Only remove a
      // known superseded index after the replacement has been verified.
      const retired=h.idx.generation>1? h.idx.previousGeneration:null;
      if(retired!==null&&!idx.gcHold)try{
        const older=(await getList('indexes')).filter(e=>!e.isDir&&Number(generationName.exec(e.name)?.[1])<h.idx.generation);
        for(const e of older){
          await assertHead(newHead);
          await ioRemove('indexes/'+e.name);
        }
      }catch(_){/* no effect on the newly committed backup */}
      return newHead;
    }
    const baseFor=(idx,d)=>idx.bases.find(b=>b.id===d.baseId);
    async function checkedData(d,r,kind=d.kind){
      need(typeof r?.text==='string','备份文件内容缺失');
      need(bytes(r.text).length===d.fileSize&&await hashText(r.text)===d.fileSha256,'备份文件传输校验失败：'+d.path);
      if(d.physicalSize!==undefined&&r.size!==undefined)need(d.physicalSize===r.size,'备份文件物理长度校验失败');
      if(d.physicalSha256!==undefined&&r.sha256!==undefined)need(d.physicalSha256===r.sha256,'备份文件物理校验失败');
      const doc=JSON.parse(r.text);checkHeader(doc,kind);
      need(doc.snapshot_id===d.id&&doc.state_sha256===d.stateSha256,'备份文件与索引的快照编号或校验值不匹配');
      return doc;
    }
    async function readData(d,kind=d.kind){return checkedData(d,await ioRead(d.path),kind);}
    async function rememberBase(d,doc,text){
      cache.base={path:d.path,sha:d.fileSha256,doc};cache.baseCacheTried=true;
      await cachedWrite('base',{version:1,path:d.path,sha:d.fileSha256,text});
    }
    async function readBase(d,allowCache=true){
      if(allowCache&&cache.base?.path===d.path&&cache.base?.sha===d.fileSha256)return cache.base.doc;
      if(allowCache&&!cache.baseCacheTried){
        cache.baseCacheTried=true;const row=await cachedRead('base');
        if(row?.version===1&&row.path===d.path&&row.sha===d.fileSha256&&typeof row.text==='string')try{
          const doc=await checkedData(d,{text:row.text},'full');await decodeFull(doc);
          cache.base={path:d.path,sha:d.fileSha256,doc};return doc;
        }catch(_){}
      }
      const raw=await ioRead(d.path),doc=await checkedData(d,raw,'full');await decodeFull(doc);
      if(allowCache)await rememberBase(d,doc,raw.text);
      return doc;
    }
    async function restoreDesc(idx,d,allowCache=false){
      if(d.kind==='full'){const doc=await readData(d);await decodeFull(doc);return doc;}
      const base=baseFor(idx,d);need(base,'索引找不到此版本的完整基准');
      const [b,delta]=await Promise.all([readBase(base,allowCache),readData(d)]);
      need(delta.base_id===d.baseId&&delta.base_state_sha256===d.baseStateSha256,'差异文件与索引基准不匹配');
      return await fullFromDiff(delta,b);
    }
    async function save(payload,meta={}){
      // Freeze caller's payload before joining the asynchronous I/O queue.
      const frozen=clone(payload);meta={...meta};
      return run(async()=>{
        const time=now(meta.now), full=await makeFull(frozen,{...meta,createdAt:meta.createdAt??meta.created_at??time}),
          h=await load({mutation:true,retryFull:(meta.id||meta.snapshotId||meta.snapshot_id)?full:null}), old=h.idx, existing=old.snapshots.find(d=>d.id===full.snapshot_id);
        if(existing){need(existing.stateSha256===full.state_sha256,'重试的备份编号指向不同业务状态','conflict');return {...clone(existing),unchanged:true};}
        const latest=old.snapshots.filter(d=>!d.protectedUntil).sort(newest)[0],
          protectedUntil=meta.protectedUntil==null?null:new Date(Math.max(Date.parse(full.created_at)+30*DAY,Number(new Date(meta.protectedUntil)))).toISOString();
        if(latest&&latest.stateSha256===full.state_sha256&&!meta.force&&!meta.locked&&!protectedUntil)return {...clone(latest),unchanged:true};
        let base=old.bases.find(d=>d.id===old.activeBase), doc=full, text=canonical(full), path=rollingFull(full.snapshot_id);
        if(!old.generation&&(meta.id||meta.snapshotId||meta.snapshot_id)){
          try{const staged=await ioRead(path),savedDoc=JSON.parse(staged.text);await decodeFull(savedDoc);
            need(savedDoc.snapshot_id===full.snapshot_id&&savedDoc.state_sha256===full.state_sha256,'待提交备份内容冲突','conflict');
            doc=savedDoc;text=staged.text;
          }catch(e){if(!missing(e))throw e;}
        }
        if(base&&base.id!==full.snapshot_id&&Date.parse(base.createdAt)<=Date.parse(full.created_at)){
          try{
            const baseDoc=await readBase(base),patch=buildPatch(baseDoc.payload,frozen);
            const {payload:_,...head}=full;
            const diff={...head,kind:'diff',required_features:['cumulative-diff-v1',...full.required_features],base_id:base.id,base_state_sha256:base.stateSha256,patch};
            const proposed=canonical(diff);
            if((await compressedSize(proposed))<0.8*(await compressedSize(text))){
              // Verify the lossless representation locally before storing it.
              await fullFromDiff(diff,baseDoc);doc=diff;text=proposed;path=rollingDiff(full.snapshot_id,base.id);
            }
          }catch(e){if(e?.code!=='full-only')throw e;}
        }
        await ioMkdir('rolling');
        let saved;
        try{saved=await verifiedWrite(path,text,{ifNoneMatch:'*'});}
        catch(err){
          if(!(meta.id||meta.snapshotId||meta.snapshot_id))throw err;
          // A stable operation may have uploaded the same logical snapshot
          // with an earlier attempt's timestamp/metadata. Reuse rather than
          // overwrite the immutable stage, and re-verify its full state.
          try{
            const raw=await ioRead(path),staged=JSON.parse(raw.text);
            need(staged.snapshot_id===full.snapshot_id&&staged.state_sha256===full.state_sha256,'待提交备份内容冲突','conflict');
            if(staged.kind==='full')await decodeFull(staged);
            else {need(base,'待提交差异基准缺失');await fullFromDiff(staged,await readBase(base));}
            need(staged.kind===doc.kind,'待提交备份类型冲突','conflict');
            const integrity={fileSize:bytes(raw.text).length,fileSha256:await hashText(raw.text)};
            if(Number.isSafeInteger(raw.size)&&raw.size>=0)integrity.physicalSize=raw.size;
            if(SHA.test(raw.sha256||''))integrity.physicalSha256=raw.sha256;
            doc=staged;text=raw.text;saved={integrity};
          }catch(_){throw err;}
        }
        const d=descriptor(doc,path,saved.integrity,{...meta,protectedUntil});
        const next=clone(old);next.snapshots.push(d);next.snapshots.sort(newest);next.hasNonEmpty=old.hasNonEmpty||d.nonempty;
        if(doc.kind==='full'){
          next.bases.push(d);
          if(!base||Date.parse(base.createdAt)<=Date.parse(d.createdAt)){next.activeBase=d.id;}
        }
        // No data are deleted as part of publishing an ordinary save.
        next.candidates=next.candidates.filter(c=>c.path!==path&&c.path!==base?.path);
        await publish(h,next,time);
        if(doc.kind==='full'&&next.activeBase===d.id)await rememberBase(d,doc,text);
        return clone(d);
      });
    }
    async function monthlyYears(){
      return (await getList('monthly')).filter(e=>e.isDir&&YEAR.test(e.name)).map(e=>e.name).sort().reverse();
    }
    async function listMonthly(year){
      need(YEAR.test(String(year)),'月档年份无效');
      const rows=(await getList('monthly/'+year)).filter(x=>!x.isDir).map(x=>parseMonthly(x.name,String(year))).filter(Boolean).sort(newest);
      // A delayed backup may yield a later immutable archive for the same
      // stored month; only the latest is displayed as that month's version.
      const byMonth=new Map();for(const d of rows){cache.monthly.set(d.id,d);if(!byMonth.has(d.localDay.slice(0,7)))byMonth.set(d.localDay.slice(0,7),d);}
      return [...byMonth.values()].map(clone);
    }
    async function list(options={}){
      return run(async()=>{
        const h=await load();
        let views=h.idx.snapshots.map(d=>({...clone(d),...(h.recovery?{recoveryOnly:true}:{})}));
        if(options.year)views=views.concat(await listMonthly(String(options.year)));
        else if(options.includeMonthly)for(const y of await monthlyYears())views=views.concat(await listMonthly(y));
        return views.sort(newest);
      });
    }
    async function head(){
      return run(async()=>{
        const h=await load();
        const d=h.idx.snapshots.filter(d=>!d.protectedUntil).sort(newest)[0];
        return d?{...clone(d),...(h.recovery?{recoveryOnly:true}:{})}:null;
      });
    }
    async function hasNonEmpty(){
      return run(async()=>{
        const h=await load();
        return !!h.recovery||h.idx.hasNonEmpty||h.idx.snapshots.some(d=>d.nonempty);
      });
    }
    async function restore(id){
      return run(async()=>{
        if(typeof id==='string'&&id.startsWith('monthly:')){
          const year=id.slice(8,12);need(YEAR.test(year),'月档编号无效');
          let d=cache.monthly.get(id);
          if(!d){await listMonthly(year);d=cache.monthly.get(id);}
          need(d,'月档不存在');
          const raw=await ioRead(d.path),doc=JSON.parse(raw.text);await decodeFull(doc);
          need(doc.snapshot_id===d.snapshotId&&doc.local_day===d.localDay&&Date.parse(doc.created_at)===Date.parse(d.createdAt)&&(doc.change_seq??0)===d.changeSeq,'月档内容与文件名不一致');
          return doc;
        }
        let h=await load({cached:true}),d=h.idx.snapshots.find(x=>x.id===id);
        if(!d){h=await load();d=h.idx.snapshots.find(x=>x.id===id);}
        need(d,'此备份版本不存在或已到期');
        return restoreDesc(h.idx,d);
      });
    }
    async function lock(id,locked){
      return run(async()=>{
        if(typeof id==='string'&&id.startsWith('monthly:'))throw fail('独立月档长期保留，无需手动锁定。');
        const h=await load({mutation:true}),next=clone(h.idx),d=next.snapshots.find(x=>x.id===id);need(d,'此备份版本不存在或已到期');
        if(d.locked!==!!locked){d.locked=!!locked;await publish(h,next,now());}
        return clone(d);
      });
    }
    function refs(index){
      const files=new Set();
      for(const d of index.snapshots){files.add(d.path);if(d.kind==='diff'){const b=baseFor(index,d);if(b)files.add(b.path);}}
      if(index.activeBase){const b=index.bases.find(x=>x.id===index.activeBase);if(b)files.add(b.path);}
      return files;
    }
    async function previous(h){
      if(h.idx.generation<=1)return fresh(device);
      const p=await readIndex('index.prev.json');
      need(p.idx.generation===h.idx.previousGeneration&&p.idx.index_sha256===h.idx.previousHash,'上一代索引不匹配，已暂停清理。','recovery-only');
      return p.idx;
    }
    async function checkRequiredFiles(index,rolling){
      const names=new Set(rolling.filter(e=>!e.isDir).map(e=>'rolling/'+e.name));
      for(const p of refs(index)){
        if(p.startsWith('rolling/'))need(names.has(p),'备份存在缺失文件，已暂停清理。','recovery-only');
        else{
          const dir=p.slice(0,p.lastIndexOf('/')),name=p.slice(p.lastIndexOf('/')+1);
          need((await getList(dir)).some(e=>!e.isDir&&e.name===name),'备份存在缺失月档基准，已暂停清理。','recovery-only');
        }
      }
    }
    // Explicit, owner-only repair. Unlike normal retention, this can download
    // backup bodies. Unknown or damaged files are left in place, never deleted.
    async function repair(){
      need(io.readOnly!==true&&(!io.ownerDevice||io.ownerDevice===device),'只能修复本机创建的备份历史。','forbidden');
      return run(async()=>{
        const t=now(),raws=new Map(),validIndexes=[],byPath=new Map(),damaged=new Set(),uncertainPaths=new Set(),invalidGenerations=new Map();
        async function readRaw(p,strict=false){
          if(raws.has(p))return raws.get(p);
          let row;
          try{row=await ioRead(p);need(typeof row?.text==='string','备份文件无法完整读取');}
          catch(e){if(missing(e))row=null;else if(!strict&&Number(e?.status)===409){damaged.add(p);row=null;}else throw e;}
          raws.set(p,row);return row;
        }
        async function parseIndex(row,p){
          if(!row)return null;
          try{
            const idx=await validateIndex(JSON.parse(row.text),device),entry={idx,text:row.text,etag:row.etag||null,p};
            if(!validIndexes.some(e=>e.idx.index_sha256===idx.index_sha256))validIndexes.push(entry);
            return entry;
          }catch(e){if(e?.code==='unsupported')throw e;if(p.startsWith('indexes/'))invalidGenerations.set(p,row);return null;}
        }
        async function verifiedIndexed(d){
          const row=await readRaw(d.path);need(row,'备份文件缺失');
          const doc=await checkedData(d,row,d.kind);
          if(d.kind==='full')await decodeFull(doc);
          return doc;
        }
        async function complete(entry){
          if(!entry)return false;
          try{
            const idx=entry.idx,bases=new Map();
            for(const b of idx.bases)bases.set(b.id,await verifiedIndexed(b));
            for(const d of idx.snapshots){
              const doc=await verifiedIndexed(d);
              if(d.kind==='diff'){need(bases.has(d.baseId),'差异依赖缺失');await fullFromDiff(doc,bases.get(d.baseId));}
            }
            for(const a of Object.values(idx.sealedMonths)){
              const row=await readRaw(a.path);need(row,'已封存月档缺失');
              const doc=JSON.parse(row.text);await decodeFull(doc);
              need(doc.snapshot_id===a.id&&doc.state_sha256===a.stateSha256,'已封存月档校验不匹配');
            }
            return true;
          }catch(e){if(e?.code==='unsupported'||Number(e?.status)>=500||[401,403,429].includes(Number(e?.status)))throw e;return false;}
        }
        // Never overwrite bytes that cannot be read and preserved. New-format
        // entries are also deliberately blocked rather than "repaired".
        const primaryRaw=await readRaw('index.json',true),primary=await parseIndex(primaryRaw,'index.json');
        if(primary&&!primary.idx.gcHold&&await complete(primary))return {recovered:0,skipped:0,uncertain:0,unchanged:true,held:false};
        const previousRaw=await readRaw('index.prev.json',true);await parseIndex(previousRaw,'index.prev.json');
        const [rolling,generations]=await Promise.all([getList('rolling'),getList('indexes')]);
        if(!primaryRaw&&!previousRaw&&!rolling.length&&!generations.length)return {recovered:0,skipped:0,uncertain:0,unchanged:true,held:false};
        const sign=list=>canonical(list.map(e=>({name:e.name,isDir:!!e.isDir,etag:e.etag??null,size:e.size??null})).sort((a,b)=>a.name.localeCompare(b.name)));
        for(const f of generations.filter(e=>!e.isDir&&generationName.test(e.name))){
          const p='indexes/'+f.name;await parseIndex(await readRaw(p),p);
        }
        const localGood=await persistedHead();
        if(localGood)await parseIndex({text:localGood.text,etag:null},'local-cache');
        validIndexes.sort((a,b)=>b.idx.generation-a.idx.generation||(a.p==='index.json'?-1:b.p==='index.json'?1:0));
        let chosen=null;
        for(const e of validIndexes)if(await complete(e)){chosen=e;break;}
        // The most recent valid generation supplies the newest recoverable
        // lock/protection metadata. Every immutable descriptor's integrity
        // must still agree with the physical file.
        for(const entry of validIndexes)for(const d of [...entry.idx.snapshots,...entry.idx.bases]){
          if(!byPath.has(d.path))byPath.set(d.path,[]);
          byPath.get(d.path).push(d);
        }
        const knownRolling=rolling.filter(e=>!e.isDir&&rollingName.test(e.name)).map(e=>'rolling/'+e.name);
        const basePaths=new Set(knownRolling.filter(p=>p.startsWith('rolling/full-')));
        for(const path of byPath.keys())if(path.startsWith('monthly/'))basePaths.add(path);
        const foundBases=new Map(),fullFiles=new Map(),diffFiles=new Map();
        async function inspect(path,kind){
          const raw=await readRaw(path);
          if(!raw){damaged.add(path);return null;}
          try{
            const doc=JSON.parse(raw.text);checkHeader(doc,kind);
            const logicalId=doc.snapshot_id,expected=byPath.get(path)||[];
            if(path.startsWith('rolling/'))need(path===(kind==='full'?rollingFull(logicalId):rollingDiff(logicalId,doc.base_id)),'备份文件名与内容不匹配');
            else need(path===monthlyPath({id:logicalId,createdAt:doc.created_at,localDay:doc.local_day,changeSeq:doc.change_seq??0}),'月档文件名与内容不匹配');
            for(const d of expected)await checkedData(d,raw,kind);
            if(kind==='full')await decodeFull(doc);
            const integrity={fileSize:bytes(raw.text).length,fileSha256:await hashText(raw.text)};
            if(Number.isSafeInteger(raw.size)&&raw.size>=0)integrity.physicalSize=raw.size;
            if(SHA.test(raw.sha256||''))integrity.physicalSha256=raw.sha256;
            return {path,doc,integrity,known:expected[0]||null};
          }catch(e){if(e?.code==='unsupported')throw e;damaged.add(path);return null;}
        }
        function addBase(f){
          if(!f)return;
          const list=foundBases.get(f.doc.snapshot_id)||[];
          if(!list.some(x=>x.path===f.path)){list.push(f);foundBases.set(f.doc.snapshot_id,list);}
          if(f.path.startsWith('rolling/'))fullFiles.set(f.path,f);
        }
        for(const p of basePaths)addBase(await inspect(p,'full'));
        for(const p of knownRolling.filter(p=>p.startsWith('rolling/diff-'))){
          const f=await inspect(p,'diff');if(f)diffFiles.set(p,f);
        }
        // A lost index can also have referenced an independent permanent
        // monthly JSON as its base. Discover only archive names for missing IDs.
        let missingBases=new Set([...diffFiles.values()].filter(f=>!(foundBases.get(f.doc.base_id)||[]).some(b=>b.doc.state_sha256===f.doc.base_state_sha256)).map(f=>f.doc.base_id));
        if(missingBases.size)for(const year of await monthlyYears()){
          const yearFiles=await getList('monthly/'+year);
          for(const r of yearFiles.filter(x=>!x.isDir)){
            const d=parseMonthly(r.name,year);if(d&&missingBases.has(d.snapshotId))addBase(await inspect(d.path,'full'));
          }
        }
        const verifiedDiffs=[];
        for(const f of diffFiles.values()){
          const matches=(foundBases.get(f.doc.base_id)||[]).filter(b=>b.doc.state_sha256===f.doc.base_state_sha256);
          if(!matches.length){damaged.add(f.path);continue;}
          // Prefer the index's known dependency, then the immutable monthly
          // copy, then rolling. All equivalent bases validate the same state.
          const knownPath=chosen?.idx.bases.find(b=>b.id===f.doc.base_id)?.path;
          matches.sort((a,b)=>(a.path===knownPath?-1:b.path===knownPath?1:a.path.startsWith('monthly/')?-1:b.path.startsWith('monthly/')?1:a.path.localeCompare(b.path)));
          try{await fullFromDiff(f.doc,matches[0].doc);verifiedDiffs.push({...f,base:matches[0]});}
          catch(e){if(e?.code==='unsupported')throw e;damaged.add(f.path);}
        }
        // Group by snapshot identity; conflicts are not silently resolved.
        const groups=new Map();
        for(const f of [...fullFiles.values(),...verifiedDiffs]){
          const group=groups.get(f.doc.snapshot_id)||[];group.push(f);groups.set(f.doc.snapshot_id,group);
        }
        const snapshotRows=[],baseMap=new Map(),primaryPathSet=new Map((primary?.idx.snapshots||[]).map(d=>[d.id,d.path]));
        const chosenPaths=new Map((chosen?.idx.snapshots||[]).map(d=>[d.id,d.path]));
        function asDescriptor(f,base=false){
          const isCertain=!!primary&&primaryPathSet.get(f.doc.snapshot_id)===f.path&&!primary.idx.gcHold;
          const known=isCertain?primary.idx.snapshots.find(d=>d.id===f.doc.snapshot_id):f.known;
          const d=descriptor(f.doc,f.path,f.integrity,{reason:known?.reason??f.doc.reason??'索引修复找回',
            locked:base?!!known?.locked:isCertain?!!known?.locked:true,protectedUntil:known?.protectedUntil??null,nonempty:known?.nonempty??f.doc.nonempty??true});
          if(!base&&!isCertain){d.recoveredUncertain=true;uncertainPaths.add(f.path);}
          return d;
        }
        for(const [id,rows] of groups){
          if(new Set(rows.map(f=>f.doc.state_sha256)).size>1){for(const f of rows)damaged.add(f.path);continue;}
          const preferred=chosenPaths.get(id)||primaryPathSet.get(id);
          rows.sort((a,b)=>(a.path===preferred?-1:b.path===preferred?1:a.doc.kind===b.doc.kind?a.path.localeCompare(b.path):a.doc.kind==='full'?-1:1));
          const f=rows[0];if(rows.length>1)for(const x of rows.slice(1))damaged.add(x.path);
          const d=asDescriptor(f);snapshotRows.push(d);
          if(f.base){
            const existing=baseMap.get(f.base.doc.snapshot_id);
            if(existing&&existing.stateSha256!==f.base.doc.state_sha256){damaged.add(f.path);snapshotRows.pop();continue;}
            if(!existing)baseMap.set(f.base.doc.snapshot_id,asDescriptor(f.base,true));
          }
        }
        // Valid index entries with missing/corrupt contents are counted but
        // never published as restore points. Leave their files in quarantine.
        const represented=new Set(snapshotRows.map(d=>d.id));
        for(const e of validIndexes)for(const d of e.idx.snapshots)if(!represented.has(d.id))damaged.add(d.path);
        need(snapshotRows.length>0||(!knownRolling.length&&!validIndexes.some(e=>e.idx.snapshots.length)),'没有可完整校验的滚动版本；未改动现有历史。','recovery-only');
        snapshotRows.sort(newest);
        // The latest fully validated snapshot or existing dependency can be
        // selected as the next baseline; no damaged file may become a base.
        for(const d of snapshotRows.filter(x=>x.kind==='full'))if(!baseMap.has(d.id))baseMap.set(d.id,d);
        const bases=[...baseMap.values()],activeBase=bases.slice().sort(newest)[0]?.id??null;
        const sealedMonths={};
        for(const e of validIndexes)for(const [month,a] of Object.entries(e.idx.sealedMonths)){
          if(sealedMonths[month])continue;
          const raw=await readRaw(a.path);
          try{need(raw,'月档缺失');const doc=JSON.parse(raw.text);await decodeFull(doc);
            need(doc.snapshot_id===a.id&&doc.state_sha256===a.stateSha256,'月档无法校验');sealedMonths[month]=clone(a);
          }catch(err){if(err?.code==='unsupported')throw err;damaged.add(a.path);}
        }
        // No cleanup until the user can reconcile every unresolved path. A
        // subsequent explicit repair may clear the hold after correction.
        const held=damaged.size>0,source=chosen?.idx??fresh(device),latest=validIndexes[0]?.idx;
        const next={...fresh(device),snapshots:snapshotRows,bases,activeBase,sealedMonths,gcHold:held,
          hasNonEmpty:validIndexes.some(x=>x.idx.hasNonEmpty)||snapshotRows.some(d=>d.nonempty)};
        async function confirmHead(){
          let cur;
          try{cur=await ioRead('index.json');}catch(e){if(missing(e))cur=null;else throw e;}
          need((cur?.text??null)===(primaryRaw?.text??null)&&(cur?.etag||null)===(primaryRaw?.etag||null),'修复期间远端索引发生改变，请重试。','conflict');
        }
        await confirmHead();
        need(sign(await getList('rolling'))===sign(rolling)&&sign(await getList('indexes'))===sign(generations),'修复期间目录发生改变，请重试。','conflict');
        // Save the exact old UTF-8 index texts separately before replacing any
        // entry. Corrupt data files themselves stay untouched in rolling.
        await ioMkdir('repair');
        for(const [name,row] of [['head',primaryRaw],['previous',previousRaw]])if(row){
          const body=canonical({original:'index'+(name==='previous'?'.prev':'')+'.json',capturedAt:t.toISOString(),text:row.text,sha256:await hashText(row.text),etag:row.etag||null});
          await verifiedWrite('repair/index-'+name+'-'+uid()+'.json',body,{ifNoneMatch:'*'});
        }
        for(const [path,row] of invalidGenerations){
          const body=canonical({original:path,capturedAt:t.toISOString(),text:row.text,sha256:await hashText(row.text),etag:row.etag||null});
          await verifiedWrite('repair/index-generation-'+uid()+'.json',body,{ifNoneMatch:'*'});
        }
        // Establish a validated pair of repaired generations. The fallback
        // no longer references corrupt/missing files even if a prior index did.
        async function makeIndex(g,previousGeneration,previousHash){
          const generationPath='indexes/index-'+g+'-'+uid()+'.json', core={...next,generation:g,generationPath,publishedAt:t.toISOString(),previousGeneration,previousHash};
          const idx={...core,index_sha256:await hash(core)};await validateIndex(idx,device);
          return {idx,text:canonical(idx),etag:null,recovery:false};
        }
        const g=(latest?.generation??0)+1, fallback=await makeIndex(g,g-1,latest?.index_sha256??null),
          head=await makeIndex(g+1,g,fallback.idx.index_sha256);
        await ioMkdir('indexes');
        await verifiedWrite(fallback.idx.generationPath,fallback.text,{ifNoneMatch:'*'});
        await verifiedWrite(head.idx.generationPath,head.text,{ifNoneMatch:'*'});
        await confirmHead();
        await verifiedWrite('index.prev.json',fallback.text);
        await confirmHead();
        const result=await verifiedWrite('index.json',head.text,primaryRaw?(primaryRaw.etag&&!/^W\//i.test(primaryRaw.etag)?{ifMatch:primaryRaw.etag}:{}):{ifNoneMatch:'*'});
        head.etag=result.etag;await rememberHead(head);
        return {recovered:snapshotRows.length,skipped:damaged.size,uncertain:uncertainPaths.size,held,unchanged:false,sourceGeneration:source.generation};
      });
    }
    async function maintain(options={}){
      return run(async()=>{
        const time=now(options.now),h=await load({mutation:true});if(!h.idx.generation)return {pruned:0,deleted:0,sealed:0};
        const old=h.idx;if(old.gcHold)return {pruned:0,deleted:0,sealed:0,held:true};
        const today=options.localDay??dayAt(time,options.timezone||tz());need(validDay(today),'维护日期异常');
        need(time.getTime()+5*60000>=Date.parse(old.publishedAt)&&old.snapshots.every(d=>Date.parse(d.createdAt)<=time.getTime()+DAY),
          '设备时钟出现异常，已暂停历史清理。','clock');
        const prev=await previous(h),rolling=await getList('rolling');
        await checkRequiredFiles(old,rolling);await checkRequiredFiles(prev,rolling);
        const next=clone(old),currentMonth=today.slice(0,7),monthLatest=new Map(),pending=new Set(options.pendingMonths||[]),pinned=new Set(options.keepIds||[]),yearFiles=new Map();
        async function getYear(year){if(!yearFiles.has(year))yearFiles.set(year,await getList('monthly/'+year));return yearFiles.get(year);}
        for(const d of old.snapshots.slice().sort(newest)){
          const m=d.localDay.slice(0,7);if(m<currentMonth&&!monthLatest.has(m))monthLatest.set(m,d);
        }
        let sealed=0;
        for(const [month,d] of monthLatest){
          if(pending.has(month))continue;
          const year=month.slice(0,4),files=await getYear(year),archived=next.sealedMonths[month];
          if(archived&&(archived.id===d.id&&archived.stateSha256===d.stateSha256||newest(d,archived)>=0)){
            const exists=files.some(e=>!e.isDir&&archived.path==='monthly/'+year+'/'+e.name);
            if(exists)continue;
            need(archived.id===d.id&&archived.stateSha256===d.stateSha256,'已封存的月档缺失，无法从较早版本重建，已暂停清理。','recovery-only');
          }
          // Monthly metadata does not grow permanently in the rolling index.
          // A late old snapshot must not create an earlier archive if a newer
          // archive is already present in the permanent month directory.
          const prior=files.filter(e=>!e.isDir).map(e=>parseMonthly(e.name,year)).filter(x=>x&&x.localDay.slice(0,7)===month).sort(newest)[0];
          if(!archived&&prior&&Date.parse(prior.createdAt)>=Date.parse(d.createdAt)){
            const raw=await ioRead(prior.path),archiveDoc=JSON.parse(raw.text);await decodeFull(archiveDoc);
            need(archiveDoc.snapshot_id===prior.snapshotId&&archiveDoc.local_day===prior.localDay&&Date.parse(archiveDoc.created_at)===Date.parse(prior.createdAt),'月档内容和路径不一致','recovery-only');
            const info={id:prior.snapshotId,stateSha256:archiveDoc.state_sha256,createdAt:archiveDoc.created_at,localDay:archiveDoc.local_day,path:prior.path,changeSeq:archiveDoc.change_seq??0};
            if(newest(d,info)>=0){next.sealedMonths[month]=info;continue;}
          }
          const full=await restoreDesc(old,d,true),p=monthlyPath(d),text=canonical(full);
          await ioMkdir(p.slice(0,p.lastIndexOf('/')));
          const write=await verifiedWrite(p,text,{ifNoneMatch:'*'});
          next.sealedMonths[month]={id:d.id,stateSha256:d.stateSha256,createdAt:d.createdAt,localDay:d.localDay,path:p,changeSeq:d.changeSeq};
          files.push({name:p.slice(p.lastIndexOf('/')+1),isDir:false});
          // If the new monthly copy is the current complete base, reference
          // the permanent JSON, leaving the rolling full available short-term.
          if(next.activeBase===d.id&&d.kind==='full'){
            const b=next.bases.find(x=>x.id===d.id);Object.assign(b,{path:p,...write.integrity});
          }
          sealed++;
        }
        const sorted=old.snapshots.slice().sort(newest),latest=sorted[0],daily=new Set();
        const noday=validDay(today)?Date.parse(today+'T00:00:00Z'):NaN;
        next.snapshots=sorted.filter(d=>{
          const age=Math.round((noday-Date.parse(d.localDay+'T00:00:00Z'))/DAY),month=d.localDay.slice(0,7),last=monthLatest.get(month);
          if(age<=0)return true;
          if(d.id===latest?.id||pinned.has(d.id)||d.locked||(d.protectedUntil&&Date.parse(d.protectedUntil)>time.getTime())||
            (last?.id===d.id&&(pending.has(month)||!next.sealedMonths[month]))) {
            if(age<=30&&!daily.has(d.localDay))daily.add(d.localDay);return true;
          }
          if(age<=30&&!daily.has(d.localDay)){daily.add(d.localDay);return true;}
          return false;
        });
        const ids=new Set(next.snapshots.filter(d=>d.kind==='diff').map(d=>d.baseId));if(next.activeBase)ids.add(next.activeBase);
        next.bases=next.bases.filter(b=>ids.has(b.id));
        const liveMonths=new Set(next.snapshots.map(d=>d.localDay.slice(0,7)));
        for(const m of Object.keys(next.sealedMonths))if(!liveMonths.has(m))delete next.sealedMonths[m];
        const live=refs(next),previousFiles=refs(prev),rollingFiles=rolling.filter(e=>!e.isDir&&rollingName.test(e.name)).map(e=>'rolling/'+e.name);
        const oldCandidates=new Map(old.candidates.map(c=>[c.path,c])), candidates=[];
        for(const p of rollingFiles)if(!live.has(p)){
          const c=oldCandidates.get(p)||{path:p,since:time.toISOString()};candidates.push(c);
        }
        next.candidates=candidates.sort((a,b)=>a.path.localeCompare(b.path));
        const pruned=old.snapshots.length-next.snapshots.length;
        // If an old candidate still appears only in the predecessor, publish
        // the current references once more to advance the fallback safely.
        const advance=next.candidates.some(c=>previousFiles.has(c.path)&&time.getTime()-Date.parse(c.since)>=GRACE);
        const changed=!same(indexCore(old),indexCore(next));
        let head=h;if(changed||advance)head=await publish(h,next,time);
        const fallback=await previous(head),allRefs=new Set([...refs(head.idx),...refs(fallback)]);
        const due=head.idx.candidates.filter(c=>time.getTime()-Date.parse(c.since)>=GRACE&&!allRefs.has(c.path));
        if(!due.length)return {pruned,deleted:0,sealed};
        // Fresh directory and head checks are required immediately before any
        // physical deletion. Failure leaves candidates for the next launch.
        await assertHead(head);
        const listing=await getList('rolling');
        await checkRequiredFiles(head.idx,listing);await checkRequiredFiles(fallback,listing);
        const present=new Set(listing.filter(e=>!e.isDir).map(e=>'rolling/'+e.name)),removed=new Set();
        let deleted=0;
        for(const c of due){
          await assertHead(head);
          if(present.has(c.path))try{await ioRemove(c.path);deleted++;}catch(e){if(!missing(e))throw e;}
          removed.add(c.path);
        }
        if(removed.size){const clean=clone(head.idx);clean.candidates=clean.candidates.filter(c=>!removed.has(c.path));await publish(head,clean,time);}
        return {pruned,deleted,sealed};
      });
    }
    return {save,head,hasNonEmpty,list,listMonthly,monthlyYears,restore,lock,maintain,repair};
  }
  return {canonical,hash,makeFull,decodeFull,open};
})();
