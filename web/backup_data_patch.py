"""Install the backup boundary after all 1.4 model/UI transformations."""
from pathlib import Path

ROOT = Path(__file__).resolve().parent

def replace(h, old, new):
    if h.count(old) != 1:
        raise ValueError(f'Expected one backup data anchor: {old[:160]!r}')
    return h.replace(old, new, 1)

def enhance(h):
    # The existing targeted inverse transaction retains order anchors and
    # validates concurrent changes. Persist only its serializable descriptor.
    h = replace(h, '''    return {reserve,restore(s){
      if(s.foodsDoc.foods.some(f=>absentFoodIds.has(f.food_id)))throw undoConflict();''', '''    const descriptor={kind:'deletion',food,records,group,metadata,reserve,absentFoodIds:[...absentFoodIds],cacheFields};
    return {reserve,descriptor,restore(s){return restoreUndoDescriptor(s,descriptor);}};
  }
  function restoreUndoDescriptor(s,descriptor){
      if(descriptor.kind==='meal-items')return restoreMealItemsDescriptor(s,descriptor);
      const {food,records,group,metadata,reserve,absentFoodIds,cacheFields}=descriptor;
      if(s.foodsDoc.foods.some(f=>absentFoodIds.includes(f.food_id)))throw undoConflict();''')
    h = replace(h, '''      return true;
    }};
  }
  function mealDeletionUndo(before,after,items){''', '''      return true;
  }
  function mealDeletionUndo(before,after,items){''')
    h = replace(h, '''    return {restore(s){
      const live=activeRecords(s).find(r=>r.type==='meal'&&r.record_id===saved.record_id);''', '''    const descriptor={kind:'meal-items',original,saved,added};
    return {descriptor,restore(s){return restoreUndoDescriptor(s,descriptor);}};
  }
  function restoreMealItemsDescriptor(s,{original,saved,added}){
      const live=activeRecords(s).find(r=>r.type==='meal'&&r.record_id===saved.record_id);''')
    h = replace(h, '''      return true;
    }};
  }

  const customParameters=''','''      return true;
  }

  const customParameters=''')
    # Validate imported undo descriptors before allowing them into the live
    # store. No arbitrary property paths into device metadata are restored.
    h = replace(h, '''  return {customToken:canon,customParameters,''','''  function validateUndoDescriptor(d){
    const bad='最近删除数据格式无效。';
    need(object(d),bad);
    if(d.kind==='meal-items'){
      validateRecord(d.original,'records','最近删除原餐');
      validateRecord(d.saved,'records','最近删除当前餐');
      need(d.original.type==='meal'&&d.saved.type==='meal'&&d.original.record_id===d.saved.record_id&&
        Array.isArray(d.added)&&d.added.every(i=>object(i)&&text(i.name)),bad);
      return;
    }
    need(d.kind==='deletion'&&object(d.reserve)&&object(d.cacheFields)&&Array.isArray(d.metadata)&&
      Array.isArray(d.absentFoodIds)&&d.absentFoodIds.every(text),bad);
    for(const name of ['next_food_id','next_meal_id','next_weight_id','next_waist_id'])need(Number.isSafeInteger(d.reserve[name])&&d.reserve[name]>=1,bad);
    for(const [name,kind] of [['food','foods'],['records','records']]){
      const delta=d[name];
      need(object(delta)&&delta.kind===kind&&Array.isArray(delta.order)&&delta.order.every(text)&&Array.isArray(delta.changes),bad);
      const ids=new Set();
      for(const c of delta.changes){
        need(object(c)&&text(c.id)&&!ids.has(c.id)&&Array.isArray(c.old)&&Array.isArray(c.now)&&Array.isArray(c.tokens)&&c.tokens.length===c.old.length&&c.tokens.every(text)&&typeof c.cache==='boolean',bad);
        ids.add(c.id);
        for(const r of [...c.old,...c.now]){validateRecord(r,kind,'最近删除记录');need(key(r,kind)===c.id,bad);}
      }
    }
    if(d.group!==null){
      const g=d.group;
      need(object(g)&&groupingVersion(g.old)&&groupingVersion(g.now)&&[g.oldKnown,g.nowKnown,g.oldDeleted,g.nowDeleted].every(a=>Array.isArray(a)&&a.every(text))&&typeof g.oldGrouped==='boolean'&&typeof g.oldManual==='boolean',bad);
    }
    for(const p of d.metadata){
      need(object(p)&&Array.isArray(p.path)&&p.path.length&&p.path.every(text)&&!['shijiBackupLocal','shijiAIReceipts'].includes(p.path[0]),bad);
      need(!(p.path.length===1&&['foodsDoc','logDoc'].includes(p.path[0])),bad);
      need(!(p.path[0]==='foodsDoc'&&['foods','grouping'].includes(p.path[1]))&&!(p.path[0]==='logDoc'&&p.path[1]==='records'),bad);
    }
    need(Object.keys(d.cacheFields).every(k=>undoGenerated.has(k)&&(k.startsWith('latest_')||k.startsWith('active_')||k==='recent_diet_dates')),bad);
  }
  return {validateDoc,validateUndoDescriptor,restoreUndoDescriptor,customToken:canon,customParameters,''')

    h = replace(h, '''  let channel, callbacks = [];''','''  let channel, callbacks = [], serial=Promise.resolve();
  let backupPreferenceFailure=false,backupReadFailure=false;
  function enqueue(fn){const job=serial.then(fn);serial=job.catch(()=>{});return job;}''')
    h = replace(h, '''    if(!noWrite&&DietClock.needsMigration(current)){''','''    if(!noWrite&&mode!=='memory'){
      try{
        if(!Object.prototype.hasOwnProperty.call(current,BackupData.LOCAL)){
          const legacy=BackupData.legacyPreferences(current);
          await change(s=>{if(!Object.prototype.hasOwnProperty.call(s,BackupData.LOCAL))s[BackupData.LOCAL]=legacy;},{reason:'偏好迁移'});
        }else if(current[BackupData.LOCAL].recentlyDeleted.some(d=>Date.parse(d.expires_at)<=Date.now())){
          await change(()=>{}, {reason:'最近删除到期'});
        }
      }catch(err){backupPreferenceFailure=true;console.warn('Backup preference migration unavailable');}
    }
    if(!noWrite&&DietClock.needsMigration(current)){''')
    h = replace(h, '''    async function refresh() {
      if (noWrite || mode==='memory') return;
      try { current = mode==='idb' ? (await idb()).value : readLocal(); callbacks.forEach(f=>f()); } catch (_) {}
    }''','''    function refresh() {
      return enqueue(async()=>{
        if(noWrite||mode==='memory')return;
        try{
          const old=BackupData.token(current);
          current=mode==='idb'?(await idb()).value:readLocal();backupReadFailure=false;
          if(BackupData.token(current)!==old){BackupData.notify('同步本机数据');callbacks.forEach(f=>f());}
        }catch(_){backupReadFailure=true;}
      });
    }''')
    start=h.index('  async function change(fn) {',h.index('const JournalStore ='))
    end=h.index('\n})();',start)
    h=h[:start]+'''  function change(fn,options={}) {
    return enqueue(async()=>{
      if(noWrite)throw Error(warning);
      const info={};
      let expectedToken=options.expectedToken;
      if(options.protect){
        if(!BackupData.writable()||typeof window.ShijiBackup?.protect!=='function')throw Error('无法创建本机删前保护版本，原数据未改变。');
        // Freeze the actual committed snapshot before the asynchronous
        // backup. The write transaction rechecks it, so even an independent
        // process changing the journal while protection runs cannot slip in.
        const prior=current;
        try{current=mode==='idb'?(await idb()).value:readLocal();backupReadFailure=false;}
        catch(err){backupReadFailure=true;throw err;}
        const payload=BackupData.captureState(current), before=BackupData.token(current);
        if(BackupData.token(prior)!==before)BackupData.notify('同步本机数据');
        if(expectedToken!==undefined&&before!==expectedToken)throw Error('本机数据已变化，请重新预览。');
        const protectedVersion=await window.ShijiBackup.protect(options.protect,payload);
        if(protectedVersion===false)throw Error('无法创建本机保护版本，原数据未改变。');
        expectedToken=before;
      }
      const action=value=>BackupData.mutation(value,fn,{...options,expectedToken},info);
      let out;
      try{
        if(mode==='idb')out=await idb(action);
        else{
          const write=()=>{
            const value=mode==='local'?readLocal():clone(current);
            const result=action(value);
            if(mode==='local')localStorage.setItem(fallbackKey,JSON.stringify(value));
            return {value,result};
          };
          out=mode==='local'&&navigator.locks?await navigator.locks.request(lockName,async()=>write()):write();
        }
      }catch(err){
        // Another process may have committed while an asynchronous protection
        // was pending. Refresh the readable committed state before returning
        // a stale-preview error so the next preview is genuinely current.
        if(mode!=='memory')try{
          const old=current;current=mode==='idb'?(await idb()).value:readLocal();backupReadFailure=false;
          if(BackupData.token(old)!==BackupData.token(current))BackupData.notify('同步本机数据');
        }catch(_){backupReadFailure=true;}
        throw err;
      }
      current=out.value;backupReadFailure=false;
      if(channel)try{channel.postMessage('saved');}catch(_){}
      if(mode!=='memory')BackupData.notify(options.reason||'业务数据写入');
      options.onInverse?.(info.inverse,info.deletedId);
      return out.result;
    });
  }
  return {init,change,clone,get state(){return current;},get warning(){return warning;},get mode(){return mode;},get readonly(){return noWrite;},get backupUnavailable(){return backupPreferenceFailure||backupReadFailure;}};
'''+h[end:]
    # UI deletion paths distinguish bulk operations (durable protect) from
    # single items (compact persistent inverse plus original 3s Undo).
    h = replace(h, '''      let inverse=null;
      const result=await JournalStore.change(deletion?s=>{
        const before=deletion.plan?null:JournalStore.clone(s);
        const result=fn(s);
        inverse=deletion.plan?deletion.plan(result):Model.deletionUndo(before,s);
        if(Model.hasDuplicateNames(s))throw Error('无法恢复：已有同名常吃食物。');
        return result;
      }:s=>{const result=fn(s);if(Model.hasDuplicateNames(s))throw Error('已有同名常吃食物，请重新核对。');return result;});
      render();
      if(inverse)window.ShijiUndo.offer({label:deletion.label||'已删除',reserve:inverse.reserve,
        restore:()=>undoCommitted(inverse)});''','''      let inverse=null,deletedId=null;
      const result=await JournalStore.change(fn,{reason:deletion?.label||'业务数据写入',deletion,
        protect:deletion?.protect,validateNames:true,onInverse:(i,id)=>{inverse=i;deletedId=id;}});
      render();
      if(inverse)window.ShijiUndo.offer({label:deletion.label||'已删除',reserve:inverse.reserve,
        restore:()=>deletedId?BackupData.restoreDeleted(deletedId):undoCommitted(inverse)});''')
    h = replace(h, '''},'已删除所选内容，历史记录已保留',{label:'已删除所选内容'});''','''},'已删除所选内容，历史记录已保留',{label:'已删除所选内容',protect:'批量删除食物及分组前'});''')
    h = replace(h, '''{label:'已解散分组'}''','''{label:'已解散分组',protect:'解散食物分组前'}''')
    h = replace(h, '''},'已删除',{label:r?'已删除记录':'已删除参数'});''','''},'已删除',{label:r?'已删除记录':'已删除参数',protect:r?null:'删除自定义参数及测量前'});''')
    h = replace(h, '''},'清理完成',{label:'清理完成'});''','''},'清理完成',{label:'清理完成',protect:scope.kind==='food'?null:'清空'+(clearOptions[scope.kind]?.name||'数据')+'前'});''')
    # Reads never materialize defaults into the stored preferences. Migrate
    # once at initial load and use the same serialized commit for user edits.
    start=h.index('const ShijiTrendPrefs=(()=>{')
    end=h.index('\n})();',start)+len('\n})();')
    h=h[:start]+'''const ShijiTrendPrefs=(()=>{
  function get(type,day=new Date().toISOString().slice(0,10)){return BackupData.preference(type,day);}
  function choose(type,preset,day,shift){
    if(!['all','7','days','dates'].includes(preset))return Promise.resolve(false);
    return BackupData.setPreference(type,p=>{
      p.preset=preset;if(preset==='dates'){p.start??=shift(day,-6);p.end??=day;}
    },day);
  }
  function set(type,field,value){
    if(!['count','start','end'].includes(field))return Promise.resolve(false);
    return BackupData.setPreference(type,p=>{p[field]=value;},new Date().toISOString().slice(0,10));
  }
  return {get,choose,set};
})();'''+h[end:]
    h = replace(h, '''    selector.onclick=e=>{
      const btn=e.target.closest('button[data-period]');''','''    selector.onclick=async e=>{
      const btn=e.target.closest('button[data-period]');''')
    h = replace(h, '''      ShijiTrendPrefs.choose(trendPeriodKey(),btn.dataset.period,end,shift);
      fields.closest''','''      if(!await ShijiTrendPrefs.choose(trendPeriodKey(),btn.dataset.period,end,shift)||!fields.isConnected)return;
      fields.closest''')
    h = replace(h, '''    function update(e) {
      const key={'energy-days':'count','energy-start':'start','energy-end':'end'}[e.target.id];
      if(!key)return;
      ShijiTrendPrefs.set(trendPeriodKey(),key,e.target.value);refresh();''','''    async function update(e) {
      const key={'energy-days':'count','energy-start':'start','energy-end':'end'}[e.target.id];
      if(!key)return;
      if(await ShijiTrendPrefs.set(trendPeriodKey(),key,e.target.value)&&fields.isConnected)refresh();''')
    h = replace(h, '''  let customSelected=null;
  try{customSelected=localStorage.getItem('shiji.custom-selected.v14');}catch(_){}
  function selectedCustom(){
    const rows=Model.customParameters(state());
    return rows.find(p=>p.record_id===customSelected)||rows[0]||null;
  }
  function selectCustom(id){customSelected=id;try{localStorage.setItem('shiji.custom-selected.v14',id||'');}catch(_){}}''','''  function selectedCustom(){
    const rows=Model.customParameters(state());
    return rows.find(p=>p.record_id===BackupData.customSelected())||rows[0]||null;
  }
  function selectCustom(id){return BackupData.selectCustom(id);}''')
    h = replace(h, '''if(selectedOnSave){selectCustom(captured.record_id);render();}''','''if(selectedOnSave){await selectCustom(captured.record_id);render();}''')
    h = replace(h, '''chooser.onchange=()=>{selectCustom(chooser.value);render();};''','''chooser.onchange=async()=>{await selectCustom(chooser.value);render();};''')
    # Prevent old permissive import classification from accepting an unknown
    # full backup or a new backup mixed with individual documents, even if an
    # alternate caller bypasses the data-page dispatch.
    h = replace(h, '''    if(format==='shiji-backup-v1'||(object(doc.foodsDoc)&&object(doc.logDoc))){''','''    if(format==='shiji-backup-v1'||(!own(doc,'format')&&object(doc.foodsDoc)&&object(doc.logDoc))){''')
    # Existing single-kind import also applies the reviewed full-state
    # concurrency token, rather than checking only selected conflict fields.
    h = replace(h, '''      const reviewedGrouping=preview.groupChanges.retained?Model.groupToken(state()):null;''','''      const reviewedGrouping=preview.groupChanges.retained?Model.groupToken(state()):null;
      const reviewedToken=BackupData.token(state());''')
    h = replace(h, '''        const ok=await mutate(local=>{
          if(preferFileGroups''','''        const ok=await mutate(local=>{
          if(BackupData.token(local)!==reviewedToken){reviewChanged=true;throw Error('本机数据刚刚变化，请重新核对导入预览。');}
          if(preferFileGroups''')
    h = replace(h, '''          local.foodsDoc=stats.state.foodsDoc;local.logDoc=stats.state.logDoc;''',
        '''          BackupData.assignImported(local,stats);''')
    h = replace(h, '''清理后 3 秒内可撤销，或使用之前导出的备份恢复。''',
        '''清理后 3 秒内可撤销；单个食物可从最近删除找回，批量清空前自动生成本机保护版本。''')
    # Insert after the model/app/legacy prefs declarations, before first init.
    h = replace(h, 'App.start().then(()=>ShijiUpdates.start()).catch(error=>{',
        (ROOT/'backup_data.js').read_text(encoding='utf-8')+'\n\nApp.start().then(()=>ShijiUpdates.start()).catch(error=>{')
    return h
