/* Backup data boundary. The user data and whitelisted preferences are committed
 * together in the existing journal record; device-only secrets stay outside it. */
window.BackupData=(()=>{
  'use strict';
  const LOCAL='shijiBackupLocal', DAY=86400000, TTL=30*DAY;
  const technical=new Set([LOCAL,'shijiAIReceipts']);
  const own=(o,k)=>Object.prototype.hasOwnProperty.call(o,k);
  const object=o=>o!==null&&typeof o==='object'&&!Array.isArray(o);
  const clone=o=>JournalStore.clone(o);
  const need=(ok,msg)=>{if(!ok)throw Error(msg);};
  const canonical=o=>window.BackupHistory.canonical(o);
  const same=(a,b)=>canonical(a)===canonical(b);
  const defaultPrefs=()=>({trendRanges:{},customSelected:null});
  const defaultLocal=()=>({preferences:defaultPrefs(),recentlyDeleted:[]});
  const validTrendKey=k=>['energy','weight','waist'].includes(k)||(/^custom:.+/.test(k)&&k!=='custom:undefined'&&k!=='custom:null');
  const presets=['all','7','days','dates'];
  function range(raw,day){
    const old=object(raw)?raw:{};
    let preset=old.preset,count=typeof old.count==='string'?old.count:'7';
    if(preset==='14'||preset==='month'){
      const d=new Date(day+'T00:00:00Z'),prior=new Date(d),date=d.getUTCDate();
      prior.setUTCDate(1);prior.setUTCMonth(prior.getUTCMonth()-1);
      const last=new Date(prior);last.setUTCMonth(last.getUTCMonth()+1,0);
      prior.setUTCDate(Math.min(date,last.getUTCDate())+1);
      count=String(preset==='14'?14:Math.round((d-prior)/DAY)+1);preset='days';
    }
    return {preset:presets.includes(preset)?preset:'all',count,start:typeof old.start==='string'?old.start:null,end:typeof old.end==='string'?old.end:null};
  }
  function legacyPreferences(s){
    // Read only the two old v1.4 preference keys, never credentials or AI preferences.
    const raw=localStorage.getItem('shiji.trend-ranges.v13');
    const selected=localStorage.getItem('shiji.custom-selected.v14');
    const stored=raw===null?{}:JSON.parse(raw);
    need(object(stored),'原有趋势偏好无法读取，备份暂时停用以保护数据。');
    const trendRanges={},day=DietClock.today(s);
    for(const [k,v] of Object.entries(stored))if(validTrendKey(k)&&object(v))trendRanges[k]=range(v,day);
    return {preferences:{trendRanges,customSelected:selected||null},recentlyDeleted:[]};
  }
  function local(s){return s[LOCAL]||defaultLocal();}
  function domain(s){
    const journal=clone(s);
    for(const k of technical)delete journal[k];
    // Document-level updated_at is an implementation write stamp, not a fact
    // time. Retain record/revision times, raw fields and persisted summaries.
    if(journal.foodsDoc.state)delete journal.foodsDoc.state.updated_at;
    if(journal.logDoc.state)delete journal.logDoc.state.updated_at;
    delete journal.logDoc.effective_day_summaries;
    for(const r of journal.logDoc.records)delete r.effective_diet_date;
    return journal;
  }
  function captureState(s){
    const l=local(s);
    return {journal:domain(s),preferences:clone(l.preferences),recentlyDeleted:clone(l.recentlyDeleted)};
  }
  function capture(){need(JournalStore.state,'日记尚未读取完成。');return captureState(JournalStore.state);}
  function token(s){return canonical(captureState(s));}
  function stats(payload){
    const s=payload.journal,active=Model.activeRecords(s),foods=Model.activeFoods(s).length;
    const meals=active.filter(r=>r.type==='meal').length;
    const measurements=active.filter(r=>['weight','waist','custom_measurement'].includes(r.type)).length;
    const exercises=active.filter(r=>r.type==='exercise').length,plans=active.filter(r=>r.type==='diet_plan').length;
    const cached=['latest_reported_weight_kg','latest_reported_waist_cm','active_bmr_kcal','active_tdee_kcal'].some(k=>s.logDoc.state?.[k]!=null);
    const visibleEmpty=!(foods||meals||measurements||exercises||plans||active.some(r=>['custom_parameter','energy_setting'].includes(r.type))||Model.daySummaries(s).length);
    const fs=s.foodsDoc.state||{},ls=s.logDoc.state||{};
    // Empty visible state is deliberately more conservative than empty
    // business state: trash, void revisions and tombstones remain valuable.
    const meaningfulState=Object.entries(fs).some(([k,v])=>!['entry_count','next_food_id','manual_order','sort_mode','grouping_merge'].includes(k)&&v!=null&&(!Array.isArray(v)||v.length))||
      Object.entries(ls).some(([k,v])=>!generatedMergeFields.has(k)&&!['next_meal_id','next_weight_id','next_waist_id'].includes(k)&&v!=null&&(!Array.isArray(v)||v.length));
    const prefs=payload.preferences||defaultPrefs();
    const meaningfulPrefs=Object.keys(prefs.trendRanges||{}).length||prefs.customSelected!==null;
    const empty=!(s.foodsDoc.foods.length||s.logDoc.records.length||s.foodsDoc.grouping?.groups?.length||
      payload.recentlyDeleted.length||cached||meaningfulState||meaningfulPrefs||fs.sort_mode&&fs.sort_mode!=='manual'||
      fs.grouping_merge?.deleted_group_ids?.length||fs.grouping_merge?.known_food_ids?.length||
      DietClock.cutoff(s)!==DietClock.cutoff(Model.empty()));
    return {meals,foods,measurements,exercises,plans,empty,visibleEmpty};
  }
  function writable(){return !!JournalStore.state&&!JournalStore.readonly&&JournalStore.mode!=='memory'&&own(JournalStore.state,LOCAL)&&!JournalStore.backupUnavailable;}
  function isFullBackup(doc){return object(doc)&&(typeof doc.format==='string'&&doc.format.startsWith('shiji-backup')||object(doc.foodsDoc)&&object(doc.logDoc));}
  function safeKeys(x,depth=0){
    need(depth<128,'备份对象层级过深。');
    if(x&&typeof x==='object')for(const k of Object.keys(x)){
      need(!['__proto__','constructor','prototype'].includes(k),'备份含不安全的字段名称。');
      safeKeys(x[k],depth+1);
    }
  }
  function validatePreferences(p){
    need(object(p)&&object(p.trendRanges)&&own(p,'customSelected')&&Object.keys(p).every(k=>['trendRanges','customSelected'].includes(k)),'备份偏好格式不支持。');
    need(p.customSelected===null||typeof p.customSelected==='string','自定义趋势选择无效。');
    for(const [k,v] of Object.entries(p.trendRanges)){
      need(validTrendKey(k)&&object(v)&&Object.keys(v).length===4&&presets.includes(v.preset)&&typeof v.count==='string'&&
        (v.start===null||typeof v.start==='string')&&(v.end===null||typeof v.end==='string'),'备份趋势偏好格式不支持。');
    }
  }
  function validateDeletion(d){
    need(object(d)&&typeof d.id==='string'&&d.id&&typeof d.label==='string'&&Number.isFinite(Date.parse(d.deleted_at))&&
      Number.isFinite(Date.parse(d.expires_at))&&Date.parse(d.expires_at)-Date.parse(d.deleted_at)===TTL&&object(d.descriptor),'最近删除项目无效。');
    Model.validateUndoDescriptor(d.descriptor);
  }
  function validateJournal(s){
    need(object(s)&&object(s.foodsDoc)&&object(s.logDoc),'完整备份缺少日记数据。');
    need([...technical].every(k=>!own(s,k)),'备份含有设备专用元数据，无法安全恢复。');
    Model.validateDoc(s.foodsDoc,'foods');Model.validateDoc(s.logDoc,'records');
  }
  function validatePayload(p){
    safeKeys(p);
    need(object(p)&&Object.keys(p).length===3&&own(p,'journal')&&own(p,'preferences')&&Array.isArray(p.recentlyDeleted),'备份数据容器不兼容，请升级应用。');
    validateJournal(p.journal);validatePreferences(p.preferences);
    need(!Model.hasDuplicateNames(p.journal),'备份包含重复的有效食物名称，无法精确恢复。');
    need(!DietClock.needsMigration(p.journal),'备份未保存完整本地时间信息，无法按此格式精确恢复。');
    const ids=new Set();
    for(const d of p.recentlyDeleted){validateDeletion(d);need(!ids.has(d.id),'最近删除编号重复。');ids.add(d.id);}
    need(same(domain(p.journal),p.journal),'备份含本版本不支持的技术数据，无法无损恢复。');
    return p;
  }
  function mergePlan(base,payload,options={}){
    const j=payload.journal;
    const docs=[{format:'shiji-backup-v1',foodsDoc:j.foodsDoc,logDoc:j.logDoc}];
    const selected=options.foodResolutions??[];
    const result=Model.importFiles(base,docs,{preferFileGroups:!!options.preferFileGroups,preferFileFoods:selected});
    return result;
  }
  async function preview(doc,options={}){
    need(isFullBackup(doc),'无法识别完整备份格式。请使用对应单项导入入口。');
    const current=capture(),original=clone(doc);
    safeKeys(original);
    let payload,legacy=false,losses=[],schemaVersion,appVersion;
    if(original.format==='shiji-backup'){
      payload=validatePayload(await window.BackupHistory.decodeFull(original));
      schemaVersion=original.schema_version;appVersion=original.app_version||'未知';
    }else{
      need(original.format==='shiji-backup-v1'||(!own(original,'format')&&object(original.foodsDoc)&&object(original.logDoc)),'不支持的备份格式，请升级食记。');
      legacy=true;schemaVersion=original.format==='shiji-backup-v1'?'旧格式 shiji-backup-v1':'更早双文档格式';
      appVersion=original.app_version||'生成版本未知';
      const j={foodsDoc:clone(original.foodsDoc),logDoc:clone(original.logDoc)};
      validateJournal(j);
      if(DietClock.needsMigration(j)){Model.migrateTime(j);losses.push('旧时间记录按其原始默认时区转换；文件本身不修改。');}
      if(Model.hasDuplicateNames(j)){Model.archiveDuplicateNames(j);losses.push('旧版重复食物名称已按现行规则归档，历史餐次保留。');}
      losses.push('旧文件不含趋势偏好或最近删除；恢复时保留本机现有的这两项，无法还原旧时点的偏好或已删项目。');
      losses.push('旧版导出产生的日期投影与文档写入时间不恢复；保存原始记录和当时的业务汇总。');
      if(Object.keys(original).some(k=>!['format','foodsDoc','logDoc','exported_at','app_version'].includes(k)))losses.push('旧备份附加的外层字段不属于已验证的恢复范围。');
      payload={journal:domain(j),preferences:current.preferences,recentlyDeleted:current.recentlyDeleted};
      validatePayload(payload);
    }
    const expectedHash=await window.BackupHistory.hash(current);
    let merge,mergeError=null;
    try{merge=mergePlan(current.journal,payload,options);}catch(err){mergeError=String(err.message||'无法安全合并该版本。');}
    // Record the exact reviewed serialization as well as its hash. The
    // transaction compares this against the value it actually read (sync).
    return {doc:original,payload,stats:stats(payload),currentStats:stats(current),expectedHash,expectedToken:canonical(current),
      legacy,losses,appVersion,schemaVersion,merge,mergeError};
  }
  const generatedMergeFields=new Set(['updated_at','entry_count','meal_count','food_library_entries','latest_diet_date','recent_diet_dates','latest_reported_weight_kg','latest_reported_waist_cm','latest_weight_measured_at','latest_waist_measured_at','active_bmr_kcal','active_tdee_kcal','active_energy_setting_id']);
  function mergeCompare(s){
    const d=domain(s);
    for(const doc of [d.foodsDoc,d.logDoc])if(object(doc.state))for(const k of generatedMergeFields)delete doc.state[k];
    return d;
  }
  function assignImported(s,result){
    if(!same(mergeCompare(s),mergeCompare(result.state))){
      s.foodsDoc=result.state.foodsDoc;s.logDoc=result.state.logDoc;
    }
  }
  function replaceDomain(s,j){
    for(const k of Object.keys(s))if(!technical.has(k))delete s[k];
    Object.assign(s,clone(j));
  }
  async function apply(review,mode,options={}){
    need(writable(),'本机持久存储不可用，无法安全恢复。');
    need(review&&['restore','merge'].includes(mode)&&typeof review.expectedHash==='string'&&typeof review.expectedToken==='string','请先预览备份。');
    need(!options.expectedHash||options.expectedHash===review.expectedHash,'预览已变化，请重新预览。');
    // Re-decode the reviewed document so a mutated preview object cannot
    // bypass the validation/integrity checks on a new-format restore.
    const reviewed=await preview(review.doc);
    need(reviewed.expectedHash===review.expectedHash&&reviewed.expectedToken===review.expectedToken&&same(reviewed.payload,review.payload),'本机数据或待恢复内容已变化，请重新预览。');
    const payload=clone(reviewed.payload);
    const replacesData=mode==='restore'&&canonical(payload)!==reviewed.expectedToken;
    let result;
    await JournalStore.change(s=>{
      if(mode==='restore'){
        if(replacesData){
          replaceDomain(s,payload.journal);
          s[LOCAL]={preferences:clone(payload.preferences),recentlyDeleted:clone(payload.recentlyDeleted)};
        }
        result=stats(payload);
      }else{
        need(!reviewed.mergeError,reviewed.mergeError||'无法安全合并。');
        result=mergePlan(domain(s),payload,options);
        // The legacy importer refreshes date/count hints even when every
        // item was a duplicate. Avoid a metadata-only backup in that case.
        assignImported(s,result);
        // Merge imports facts using existing conflict choices. Local
        // preferences/trash and absent rows are not treated as deletions.
      }
    },{reason:mode==='restore'?'精确恢复':'合并备份',expectedToken:review.expectedToken,
      protect:replacesData?'覆盖恢复前':null,validateNames:true,preserveExpiry:mode==='restore'});
    App.render();return result;
  }
  function notify(reason){
    try{Promise.resolve(window.ShijiBackup?.changed(reason)).catch(()=>{});}catch(_){}
  }
  function expires(d,now=Date.now()){return Date.parse(d.expires_at)<=now;}
  function addDeleted(s,inverse,label){
    if(!inverse?.descriptor)return null;
    const t=Date.now(),id=globalThis.crypto?.randomUUID?.()||'deleted-'+t.toString(36)+'-'+Math.random().toString(36).slice(2);
    const descriptor=JSON.parse(JSON.stringify(inverse.descriptor));
    // The descriptor contains only affected rows, order anchors and
    // necessary metadata; it does not duplicate the whole journal.
    const item={id,label:String(label||'已删除'),deleted_at:new Date(t).toISOString(),expires_at:new Date(t+TTL).toISOString(),descriptor};
    s[LOCAL].recentlyDeleted.push(item);return id;
  }
  function deletionLabel(inverse,label){
    const desc=inverse?.descriptor;
    if(!desc)return label;
    if(desc.kind==='meal-items')return '本餐移除的食物 · '+(desc.original?.meal_label||desc.original?.record_id||'');
    const foods=desc.food?.changes?.flatMap(x=>x.old||[])||[];
    if(foods.length)return '常吃食物 · '+foods.at(-1).name;
    const records=(desc.records?.changes||[]).filter(x=>!x.cache).flatMap(x=>x.old||[]);
    const r=records.at(-1);if(!r)return label;
    if(r.type==='meal')return '饮食 · '+(r.meal_label||'用餐')+' · '+(r.diet_date||'');
    if(r.type==='weight')return '体重 · '+(r.diet_date||'日期未记');
    if(r.type==='waist')return '腰围 · '+(r.diet_date||'日期未记');
    if(r.type==='exercise')return '运动 · '+(r.name||'')+' · '+(r.diet_date||'');
    if(r.type==='custom_measurement')return '自定义测量 · '+(r.diet_date||'');
    return label;
  }
  function listDeleted(){
    if(!JournalStore.state)return [];
    return clone(local(JournalStore.state).recentlyDeleted.filter(d=>!expires(d))).sort((a,b)=>Date.parse(b.deleted_at)-Date.parse(a.deleted_at));
  }
  function restoreDescriptor(s,descriptor){
    Model.restoreUndoDescriptor(s,descriptor);
    if(Model.hasDuplicateNames(s)){
      const groups=new Map();
      for(const f of Model.activeFoods(s)){const k=Model.foodIdentityName(f.name);if(!groups.has(k))groups.set(k,[]);groups.get(k).push(f);}
      const conflicts=[...groups.values()].filter(g=>g.length>1);
      const error=Error('无法找回：已有同名常吃食物（'+conflicts.map(g=>g.map(f=>f.name+' / '+f.food_id).join('、')).join('；')+'）。请先核对或改名，原数据未变化。');
      error.code='FOOD_NAME_CONFLICT';error.conflicts=conflicts;throw error;
    }
  }
  async function restoreDeleted(id){
    need(writable(),'本机持久存储不可用，无法找回。');
    await JournalStore.change(s=>{
      const l=local(s),item=l.recentlyDeleted.find(d=>d.id===id);
      need(item&&!expires(item),'该最近删除项目已到期或已找回。');
      restoreDescriptor(s,item.descriptor);
      validateJournal(domain(s));
      // A measurement's definition may have been removed independently
      // since this deletion. Never restore an invisible orphan.
      const parents=new Set(Model.customParameters(s).map(p=>p.record_id));
      for(const c of item.descriptor.records?.changes||[])for(const r of c.old||[])
        if(r.type==='custom_measurement'&&!parents.has(r.parameter_id))throw Error('对应的自定义参数已删除，请先恢复该参数或整份保护版本。');
      l.recentlyDeleted=l.recentlyDeleted.filter(d=>d.id!==id);
    },{reason:'找回最近删除',validateNames:true});
    App.render();return true;
  }
  // Wrap every persisted JournalStore mutation in one synchronous write
  // function, including bulk clears and the existing immediate undo.
  function mutation(s,fn,options,info){
    if(options.expectedToken!==undefined)need(token(s)===options.expectedToken,'本机数据已变化，请重新预览或确认。');
    const oldLocal=own(s,LOCAL)?s[LOCAL]:null;
    const oldReceipts=own(s,'shijiAIReceipts')?s.shijiAIReceipts:undefined;
    const before=options.deletion&&!options.deletion.plan?domain(s):null;
    const result=fn(s);
    if(!own(s,LOCAL)&&oldLocal)s[LOCAL]=oldLocal;
    if(!own(s,'shijiAIReceipts')&&oldReceipts!==undefined)s.shijiAIReceipts=oldReceipts;
    if(options.validateNames&&Model.hasDuplicateNames(s))throw Error('已有同名常吃食物，请重新核对。');
    if(own(s,LOCAL)&&!options.preserveExpiry)s[LOCAL].recentlyDeleted=s[LOCAL].recentlyDeleted.filter(d=>!expires(d));
    if(options.deletion){
      const inverse=options.deletion.plan?options.deletion.plan(result):Model.deletionUndo(before,domain(s));
      info.inverse=inverse;
      if(inverse&&own(s,LOCAL)&&!options.protect){
        info.deletedId=addDeleted(s,inverse,deletionLabel(inverse,options.deletion.label));
      }
    }
    return result;
  }
  function preference(type,day){return range(local(JournalStore.state||{}).preferences.trendRanges[type],day);}
  async function setPreference(type,fn,day){
    if(!validTrendKey(type))return false;
    try{
      await JournalStore.change(s=>{
        s[LOCAL]??=defaultLocal();
        const p=range(s[LOCAL].preferences.trendRanges[type],day),before=clone(p);fn(p);
        if(!same(p,before))s[LOCAL].preferences.trendRanges[type]=p;
      },{reason:'趋势范围'});return true;
    }catch(err){App.toast(err.message||'趋势偏好保存失败。');return false;}
  }
  function customSelected(){return local(JournalStore.state||{}).preferences.customSelected;}
  async function selectCustom(id){
    try{await JournalStore.change(s=>{s[LOCAL]??=defaultLocal();s[LOCAL].preferences.customSelected=id||null;},{reason:'自定义趋势选择'});return true;}
    catch(err){App.toast(err.message||'偏好保存失败。');return false;}
  }
  return {capture,captureState,domain,token,stats,writable,isFullBackup,preview,apply,listDeleted,restoreDeleted,notify,
    mutation,legacyPreferences,LOCAL,preference,setPreference,customSelected,selectCustom,assignImported};
})();
