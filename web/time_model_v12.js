/* A dietary day is a view of an immutable civil date and clock time.
 * The device timezone is only consulted when making a new record. */
const DietClock=(()=>{
  'use strict';
  const timedTypes=new Set(['meal','weight','waist']);
  const own=(x,k)=>Object.prototype.hasOwnProperty.call(x,k);
  const validDay=d=>typeof d==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(d)&&Number.isFinite(Date.parse(d))&&new Date(d+'T00:00:00Z').toISOString().slice(0,10)===d;
  const validTime=t=>typeof t==='string'&&/^([01]\d|2[0-3]):[0-5]\d$/.test(t);
  const dateTimePattern=/^(\d{4}-\d{2}-\d{2})[T ](([01]\d|2[0-3]):[0-5]\d)(?::[0-5]\d(?:\.\d+)?)?(Z|[+-]\d{2}:?\d{2})?$/i;
  const validWall=w=>w!==null&&typeof w==='object'&&!Array.isArray(w)&&
    (w.day===null||validDay(w.day))&&(w.time===null||(validDay(w.day)&&validTime(w.time)))&&
    (w.timezone===null||typeof w.timezone==='string');
  const need=(ok,msg)=>{if(!ok)throw Error(msg);};
  const formats=new Map();
  function formatter(zone){
    if(!formats.has(zone))formats.set(zone,new Intl.DateTimeFormat('en-CA',{timeZone:zone,
      year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',second:'2-digit',hourCycle:'h23'}));
    return formats.get(zone);
  }
  function validZone(zone){
    if(typeof zone!=='string'||!zone)return false;
    try{formatter(zone);return true;}catch(_){return false;}
  }
  function deviceZone(){
    // The bridge reads TimeZone.getDefault() afresh. Some long-running
    // WebViews otherwise keep their initial Intl default zone after travel.
    try{
      if(typeof ShijiNative!=='undefined'&&typeof ShijiNative.deviceTimeZone==='function'){
        const zone=String(ShijiNative.deviceTimeZone());
        if(validZone(zone))return zone;
      }
    }catch(_){}
    try{
      const zone=new Intl.DateTimeFormat().resolvedOptions().timeZone;
      if(validZone(zone))return zone;
    }catch(_){}
    return 'UTC';
  }
  function parts(when,zone){
    const date=new Date(when);
    need(Number.isFinite(date.valueOf()),'日期时间无效');
    const p=Object.fromEntries(formatter(zone).formatToParts(date).map(p=>[p.type,p.value]));
    return {day:String(p.year).padStart(4,'0')+'-'+p.month+'-'+p.day,time:p.hour+':'+p.minute,second:p.second};
  }
  function cutoff(s){
    const raw=s?.logDoc?.time_rules?.day_cutoff;
    if(validTime(raw))return raw;
    if(typeof raw==='string'&&/^\d:[0-5]\d$/.test(raw))return '0'+raw;
    return '04:00';
  }
  function shift(day,n){
    const d=new Date(day+'T00:00:00Z');
    d.setUTCDate(d.getUTCDate()+n);
    const next=d.toISOString().slice(0,10);
    need(validDay(next),'日期超出支持范围');
    return next;
  }
  function dayForWall(s,day,time){
    if(!validDay(day))return null;
    if(!validTime(time))return day;
    return time<cutoff(s)?shift(day,-1):day;
  }
  function nowWall(s,when=new Date()){
    const timezone=deviceZone(), {day,time}=parts(when,timezone);
    return {day,time,timezone};
  }
  const today=(s,when=new Date())=>{
    const w=nowWall(s,when);
    return dayForWall(s,w.day,w.time);
  };
  function legacyWall(doc,r){
    const originalDay=validDay(r.diet_date)?r.diet_date:null;
    if(!timedTypes.has(r.type))return {day:originalDay,time:null,timezone:null};
    const original=r[r.type==='meal'?'occurred_at':'measured_at'];
    const precision=String(r.time_precision??'').toLowerCase();
    const dateOnly=typeof original==='string'&&validDay(original)?original:null;
    if(['day','date','day_only','date_only','unknown','unknown_time','none'].includes(precision)||
      typeof original!=='string'||!original||dateOnly){
      // Never use reported_at or created_at to invent an occurrence time.
      return {day:originalDay||dateOnly,time:null,timezone:null};
    }
    const match=dateTimePattern.exec(original.trim());
    if(!match||!validDay(match[1]))return {day:originalDay,time:null,timezone:null};
    const [,day,time,,offset]=match;
    const sourceZone=[r.source_timezone,r.timezone,doc?.time_rules?.timezone].find(validZone);
    if(!offset)return {day,time,timezone:sourceZone||null};
    // v1.1 displayed instants in the document timezone (Shanghai by
    // default). Freeze that very same wall time before merging documents.
    const zone=sourceZone||(!doc?.time_rules?.timezone?'Asia/Shanghai':null);
    const instant=Date.parse(original);
    if(zone&&Number.isFinite(instant)){
      try{const p=parts(instant,zone);return {day:p.day,time:p.time,timezone:zone};}catch(_){}
    }
    // A foreign or unsupported legacy timezone must not turn a known
    // offset timestamp into a device-local time; its literal wall is safe.
    return {day,time,timezone:offset};
  }
  function wall(s,r){
    if(!r)return {day:null,time:null,timezone:null};
    if(timedTypes.has(r.type)&&validWall(r.wall_time)){
      const {day,time,timezone}=r.wall_time;return {day,time,timezone};
    }
    return legacyWall(s?.logDoc,r);
  }
  function effectiveDay(s,r){
    if(!r)return null;
    if(!timedTypes.has(r.type))return validDay(r.diet_date)?r.diet_date:null;
    const w=wall(s,r);
    // Legacy date-only records already have a date assignment; retain it.
    if(!validTime(w.time))return validDay(r.diet_date)?r.diet_date:w.day;
    return dayForWall(s,w.day,w.time);
  }
  function absoluteTime(value){
    if(typeof value!=='string')return NaN;
    const stamp=dateTimePattern.exec(value.trim());
    // An unzoned timestamp must not be parsed in the (mutable) device
    // timezone just to settle an historical ordering tie.
    return stamp?.[4]?Date.parse(value):NaN;
  }
  function compare(s,a,b){
    const ad=effectiveDay(s,a)||'',bd=effectiveDay(s,b)||'';
    const aw=wall(s,a),bw=wall(s,b);
    const dayOrder=ad.localeCompare(bd);
    if(dayOrder)return dayOrder;
    const measurements=[a,b].every(r=>r.type==='weight'||r.type==='waist');
    const ax=aw.time?absoluteTime(a.measured_at):NaN,bx=bw.time?absoluteTime(b.measured_at):NaN;
    // The last measurement of a dietary day is the one that actually
    // occurred last. A trip west or the autumn DST fold can make its
    // recorded wall clock appear *earlier* than the preceding measurement.
    if(measurements&&Number.isFinite(ax)&&Number.isFinite(bx)&&ax!==bx)return ax-bx;
    // Within a dietary day, after-midnight local times come after evening.
    // Unknown clocks sort before a known clock, not at a fabricated time.
    const wallOrder=String(aw.day||'').localeCompare(String(bw.day||''))||
      String(aw.time||'').localeCompare(String(bw.time||''));
    if(wallOrder)return wallOrder;
    return (!measurements&&(absoluteTime(a.occurred_at)-absoluteTime(b.occurred_at)||
      absoluteTime(a.reported_at)-absoluteTime(b.reported_at))||0)||
      String(a.record_id||'').localeCompare(String(b.record_id||''),undefined,{numeric:true});
  }
  function instantForWall(day,time,zone){
    if(!validTime(time)||!validZone(zone))return null;
    const ms=Date.parse(day+'T'+time+':00Z');
    // Sample offsets on both sides of transitions. Validate the candidates
    // rather than silently rolling a DST gap to a different local clock.
    const candidates=new Set();
    for(const delta of [-36,-12,0,12,36]){
      const probe=ms+delta*3600000,p=parts(probe,zone);
      const offset=Date.parse(p.day+'T'+p.time+':'+p.second+'Z')-probe;
      const candidate=ms-offset;
      if(Number.isFinite(candidate)){
        const got=parts(candidate,zone);
        if(got.day===day&&got.time===time&&got.second==='00')candidates.add(candidate);
      }
    }
    // Ambiguous clock folds have two instants; choose the earlier one
    // deterministically. The civil clock remains the source of truth.
    return candidates.size?new Date(Math.min(...candidates)).toISOString():null;
  }
  function fromWall(s,civilDay,hhmm,when=new Date()){
    need(validDay(civilDay),'记录日期无效');
    need(hhmm==null||hhmm===''||validTime(hhmm),'时间无效');
    const timezone=deviceZone(),time=hhmm||null;
    const w={day:civilDay,time,timezone};
    const current=parts(when,timezone);
    // A defaulted current minute during a repeated DST hour belongs to the
    // current occurrence, not automatically to the first occurrence.
    const at=time&&civilDay===current.day&&time===current.time
      ? new Date(Math.floor(new Date(when).valueOf()/60000)*60000).toISOString()
      : instantForWall(w.day,w.time,w.timezone);
    need(!time||at!==null,'当前时区没有这个时间，请改选时间');
    return {day:dayForWall(s,w.day,w.time),at,wall:w};
  }
  const defaultMealTime=(s,selectedDay,when=new Date())=>{
    const w=nowWall(s,when);
    return selectedDay===dayForWall(s,w.day,w.time)?w.time:'12:00';
  };
  function fromDietSelection(s,day,hhmm,when=new Date()){
    need(validDay(day),'记录日期无效');
    if(hhmm==null||hhmm===''){
      const w=nowWall(s,when);
      if(day===dayForWall(s,w.day,w.time))
        return {day,at:new Date(when).toISOString(),wall:w,timeSource:'recorded_now'};
      return {...fromDietSelection(s,day,defaultMealTime(s,day,when),when),timeSource:'inferred_clock'};
    }
    need(validTime(hhmm),'时间无效');
    return fromWall(s,hhmm<cutoff(s)?shift(day,1):day,hhmm,when);
  }
  function fromInstant(s,at){
    const datetime=new Date(at);
    need(Number.isFinite(datetime.valueOf()),'记录时间无效');
    const w=nowWall(s,datetime);
    return {day:dayForWall(s,w.day,w.time),at:datetime.toISOString(),wall:w};
  }
  function needsMigration(s){
    const d=s?.logDoc;
    return !!d&&(d.time_rules?.wall_clock_version!==1||d.time_rules?.day_cutoff!==cutoff(s)||own(d,'effective_day_summaries')||
      (d.records||[]).some(r=>timedTypes.has(r.type)&&(!validWall(r.wall_time)||own(r,'effective_diet_date'))));
  }
  function freezeDoc(doc){
    let changed=false;
    if(!doc.time_rules||typeof doc.time_rules!=='object'||Array.isArray(doc.time_rules)){
      doc.time_rules={timezone:'Asia/Shanghai'};changed=true;
    }
    const rules=doc.time_rules, cut=cutoff({logDoc:doc});
    if(rules.day_cutoff!==cut||rules.wall_clock_version!==1){
      Object.assign(rules,{day_cutoff:cut,wall_clock_version:1});changed=true;
    }
    if(own(doc,'effective_day_summaries')){delete doc.effective_day_summaries;changed=true;}
    for(const r of doc.records||[]){
      if(!timedTypes.has(r.type))continue;
      if(!validWall(r.wall_time)){r.wall_time=legacyWall(doc,r);changed=true;}
      // Export's current-day annotation is a view, never an imported fact.
      if(own(r,'effective_diet_date')){delete r.effective_diet_date;changed=true;}
    }
    return changed;
  }
  function setCutoff(s,hhmm){
    need(validTime(hhmm),'请选择有效的换日时间（HH:mm）');
    // Model owns cache maintenance; freeze facts before changing the rule.
    return Model.setDayCutoff(s,hhmm);
  }
  return {cutoff,setCutoff,today,wall,effectiveDay,nowWall,fromDietSelection,fromWall,
    defaultMealTime,deviceZone,dayForWall,compare,validTime,validWall,fromInstant,freezeDoc,needsMigration};
})();
