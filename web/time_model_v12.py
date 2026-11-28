"""Android 1.2 time model: immutable civil clocks with dynamic dietary days."""
from pathlib import Path

ROOT = Path(__file__).resolve().parent


def enhance(h):
    def rep(old, new, count=1):
        nonlocal h
        if h.count(old) != count:
            raise ValueError(f'time model v12: expected {count} anchor(s) for {old[:140]!r}; got {h.count(old)}')
        h = h.replace(old, new)

    def section(start, end, new):
        nonlocal h
        first = h.index(start)
        last = h.index(end, first + len(start))
        h = h[:first] + new + h[last:]

    rep('const Model=(()=>{', (ROOT / 'time_model_v12.js').read_text(encoding='utf-8') + '\n\nconst Model=(()=>{')
    rep("time_rules:{timezone:'Asia/Shanghai',day_cutoff:'04:00'},",
        "time_rules:{timezone:'Asia/Shanghai',day_cutoff:'04:00',wall_clock_version:1},")
    rep("const mealsOn=(s,day)=>activeRecords(s).filter(r=>r.type==='meal'&&r.diet_date===day).sort((a,b)=>chronological(a,b,'occurred_at'));",
        "const mealsOn=(s,day)=>activeRecords(s).filter(r=>r.type==='meal'&&DietClock.effectiveDay(s,r)===day).sort((a,b)=>DietClock.compare(s,a,b));")
    rep("const measurements=(s,type)=>activeRecords(s).filter(r=>r.type===type).sort((a,b)=>chronological(a,b,'measured_at'));",
        "const measurements=(s,type)=>activeRecords(s).filter(r=>r.type===type).sort((a,b)=>DietClock.compare(s,a,b));")

    # A mixed-document import must freeze every row in its own *source*
    # document's timezone, before the local header is selected for merging.
    rep("    // Explicit grouping wins on the same active food identity, not on an",
        """    state=clone(state);
    const timeMigration=DietClock.freezeDoc(state.logDoc);
    for(const entry of flat)if(entry.kind==='records'){
      entry.doc=clone(entry.doc);
      DietClock.freezeDoc(entry.doc);
    }
    // Explicit grouping wins on the same active food identity, not on an""")
    section("    const affectedDays=new Set();", "    for(const {doc,kind,name,inferred} of flat){", '')
    rep("touch(next,kind,pristine);", '', 2)
    rep("touch(prev,kind,pristine);", '')
    section("    if(merged) {", "    return result;\n  }\n  function itemNutrient",
            """    // Original summaries are archival source rows. Reclassification
    // is a read projection; only generated state-date hints are refreshed.
    if(timeMigration||flat.some(entry=>entry.kind==='records')){
      syncLogDates(result.state);
    }
    if(merged)syncState(result.state);
""")

    section("  function dietDay(s,when=new Date()){", "  function periodEnergy",
            "  const dietDay=(s,when=new Date())=>DietClock.today(s,when);\n")
    rep("const meals=activeRecords(s).filter(r=>r.type==='meal'&&validDay(r.diet_date)&&r.diet_date<=asOf);",
        "const projection=dayProjection(s);")
    rep("for(const m of meals)if(start===null||m.diet_date<start)start=m.diet_date;",
        "for(const day of projection.keys())if(day<=asOf&&(start===null||day<start))start=day;")
    rep("""    if(start!==null)for(const meal of meals){
      if(meal.diet_date<start||meal.diet_date>end)continue;
      if(!grouped.has(meal.diet_date))grouped.set(meal.diet_date,[]);
      grouped.get(meal.diet_date).push(mealNutrient(meal,'energy_kcal'));
    }
    const daily=[...grouped.values()].map(aggregate).filter(x=>num(x.value));""", """    if(start!==null)for(const [day,entry] of projection){
      if(day<start||day>end)continue;
      const a=entry.meals.length?aggregate(entry.meals.map(meal=>mealNutrient(meal,'energy_kcal'))):
        standaloneNutrient(entry.standalone,'energy_kcal');
      grouped.set(day,a);
    }
    const daily=[...grouped.values()].filter(x=>num(x.value));""")
    section("  function timeForDay(s,day,hhmm){", "  function nextNumber",
            """  function timeForDay(s,day,hhmm){
    return hhmm?DietClock.fromDietSelection(s,day,hhmm).at:null;
  }
""")

    # Cutoff changes refresh only the generated date-based state hints.
    # Original meal, measurement, and day_summary rows all remain unchanged.
    rep("""    const days=[...new Set(activeRecords(s).filter(x=>x.type==='meal').map(x=>x.diet_date))].sort().reverse();l.latest_diet_date=days[0]||null;l.recent_diet_dates=days.slice(0,14);""",
        """    syncLogDates(s);
  }
  function syncLogDates(s){
    const l=s.logDoc.state??={},rows=activeRecords(s);
    l.meal_count=rows.filter(r=>r.type==='meal').length;
    const days=[...dayProjection(s,rows).keys()].sort().reverse();
    l.latest_diet_date=days[0]||null;l.recent_diet_dates=days.slice(0,14);""")
    # Actual meal edits may update a linked cache. Never overwrite an
    # imported standalone aggregate, even when another meal is added that day.
    rep("""    const records=s.logDoc.records, meals=mealsOn(s,day), id='day-'+day.replaceAll('-',''), prev=project(records,'records').find(r=>r.type==='day_summary'&&r.record_id===id), total=summary(s,day), coverage={};""",
        """    const records=s.logDoc.records, meals=mealsOn(s,day), index=mealFactIndex(s);
    const canonical='day-'+day.replaceAll('-',''), all=project(records,'records').filter(r=>r.type==='day_summary');
    const refreshable=all.filter(r=>r.diet_date===day&&(
      summarySourceIds(r).some(id=>index.ids.has(id))||!hasSummaryContent(r)));
    const prev=refreshable.find(r=>r.record_id===canonical)||refreshable[0];
    let id=prev?.record_id||canonical;
    if(!prev&&all.some(r=>r.record_id===id)){
      const prefix='day-cache-'+day.replaceAll('-','');
      id=prefix;let n=2;while(all.some(r=>r.record_id===id))id=prefix+'-'+n++;
    }
    const total=summaryForMeals(meals), coverage={};""")
    rep("""  function summary(s,day){const meals=mealsOn(s,day),totals={},partial={};for(const k of nutrientKeys){const a=aggregate(meals.map(x=>mealNutrient(x,k)));totals[k]=a.value;partial[k]=a.partial;}return {totals,partial};}""",
        """  function summaryForMeals(meals){const totals={},partial={};for(const k of nutrientKeys){const a=aggregate(meals.map(x=>mealNutrient(x,k)));totals[k]=a.value;partial[k]=a.partial;}return {totals,partial};}
  function mealFactIndex(s){
    const ids=new Set(),days=new Set();
    // Include void and historical versions: a stale summary must not
    // reappear after a source meal moves or is voided.
    for(const r of s.logDoc.records)if(r.type==='meal'){
      ids.add(r.record_id);if(validDay(r.diet_date))days.add(r.diet_date);
    }
    return {ids,days};
  }
  const summarySourceIds=r=>Array.isArray(r.source_record_ids)?r.source_record_ids:[];
  const hasSummaryContent=r=>Number(r.meal_count)>0||nutrientKeys.some(k=>num(r.totals?.[k])||num(r.known_nutrient_subtotals?.[k]));
  function isStandaloneSummary(r,index){
    if(r.type!=='day_summary'||!validDay(r.diet_date)||!hasSummaryContent(r))return false;
    const sources=summarySourceIds(r);
    // If none of a legacy aggregate's known sources are in this file,
    // it is the only available date-level fact. If any source exists,
    // prefer the actual meals instead of counting the old cache twice.
    return sources.length?!sources.some(id=>index.ids.has(id)):
      r.cache_kind!=='meal_projection'&&!index.days.has(r.diet_date);
  }
  function standaloneNutrient(r,k){
    if(num(r?.totals?.[k]))return {value:r.totals[k],partial:false};
    if(num(r?.known_nutrient_subtotals?.[k]))return {value:r.known_nutrient_subtotals[k],partial:true};
    return {value:null,partial:true};
  }
  function summaryFromStandalone(r){
    const totals={},partial={};
    for(const k of nutrientKeys){const a=standaloneNutrient(r,k);totals[k]=a.value;partial[k]=a.partial;}
    return {totals,partial,standalone:true,mealCount:Number.isSafeInteger(r.meal_count)&&r.meal_count>=0?r.meal_count:null};
  }
  function dayProjection(s,active=activeRecords(s)){
    const index=mealFactIndex(s),days=new Map();
    for(const r of active){
      if(r.type==='meal'){
        const day=DietClock.effectiveDay(s,r);
        if(!validDay(day))continue;
        if(!days.has(day))days.set(day,{meals:[],standalone:null});
        days.get(day).meals.push(r);
      }else if(isStandaloneSummary(r,index)){
        const day=r.diet_date;
        if(!days.has(day))days.set(day,{meals:[],standalone:null});
        const entry=days.get(day),old=entry.standalone;
        // At most one standalone aggregate per original date. Distinct
        // same-day aggregate IDs are not additive.
        if(!old||rev(r,'day_summary')>rev(old,'day_summary')||
          (rev(r,'day_summary')===rev(old,'day_summary')&&String(r.updated_at||'')>String(old.updated_at||'')))entry.standalone=r;
      }
    }
    return days;
  }
  function summary(s,day){
    const meals=mealsOn(s,day);
    if(meals.length)return summaryForMeals(meals);
    const r=dayProjection(s).get(day)?.standalone;
    return r?summaryFromStandalone(r):summaryForMeals([]);
  }
  function recordedDays(s){
    const active=activeRecords(s),days=new Set(dayProjection(s,active).keys());
    for(const r of active)if(r.type!=='day_summary'){
      const day=DietClock.effectiveDay(s,r);if(validDay(day))days.add(day);
    }
    return days;
  }
  function daySummaries(s){
    return [...dayProjection(s)].sort(([a],[b])=>a.localeCompare(b)).map(([day,entry])=>{
      const meals=entry.meals.sort((a,b)=>DietClock.compare(s,a,b));
      const r=meals.length?null:entry.standalone;
      const sum=r?summaryFromStandalone(r):summaryForMeals(meals),totals={},known={};
      for(const k of nutrientKeys){
        totals[k]=sum.partial[k]?null:sum.totals[k];
        if(sum.partial[k]&&num(sum.totals[k]))known[k]=sum.totals[k];
      }
      return {diet_date:day,meal_count:r?(r.meal_count??null):meals.length,
        source_record_ids:meals.map(m=>m.record_id),
        source_summary_id:r?.record_id??null,totals,known_nutrient_subtotals:known};
    });
  }""")
    rep("record_id:id,day_revision:prev?rev(prev,'day_summary')+1:1,source_record_ids:meals.map(x=>x.record_id),",
        "record_id:id,cache_kind:'meal_projection',day_revision:prev?rev(prev,'day_summary')+1:1,source_record_ids:meals.map(x=>x.record_id),")
    rep("deficit_basis:deficit===null?'not_calculable':'recorded_intake_only'};replaceLatest(records,prev,summaryRecord);",
        """deficit_basis:deficit===null?'not_calculable':'recorded_intake_only'};
    if(prev&&!isActive(prev))summaryRecord.status='active';
    replaceLatest(records,prev,summaryRecord);
    return summaryRecord;""")
    rep("  function estimateMetadata(note){",
        """  function migrateTime(s){
    const changed=DietClock.freezeDoc(s.logDoc);
    if(changed)syncLogDates(s);
    return changed;
  }
  function setDayCutoff(s,cut){
    need(DietClock.validTime(cut),'请选择有效的换日时间（HH:mm）');
    // Resolve legacy timestamps in their original source zone first.
    const changed=DietClock.freezeDoc(s.logDoc), before=DietClock.cutoff(s);
    if(before===cut&&!changed)return false;
    s.logDoc.time_rules.day_cutoff=cut;
    syncLogDates(s);
    (s.logDoc.state??={}).updated_at=stamp();
    return true;
  }
  function exportLog(s){
    const copy=clone(s);
    DietClock.freezeDoc(copy.logDoc);
    syncLogDates(copy);
    // Keep the original assignment for audit and older readers; annotate
    // the effective date under the exported cutoff for modern consumers.
    for(const r of copy.logDoc.records)
      if(['meal','weight','waist'].includes(r.type))r.effective_diet_date=DietClock.effectiveDay(copy,r);
    copy.logDoc.effective_day_summaries={
      day_cutoff:DietClock.cutoff(copy),
      timezone_policy:'recorded_local_time',
      description:'按当前换日规则投影：每笔 wall_time 的当地时刻早于 day_cutoff 则归前一日；等于或晚于换日时刻则归当天。纯日期沿用原饮食日。records 内保留原历史记录及当时的汇总。time_rules.timezone 仅用作旧数据迁移时的来源默认时区。',
      records:daySummaries(copy)
    };
    return copy.logDoc;
  }
  function estimateMetadata(note){""")

    section("  function recordTime(s,day,at){", "  function singleMealItem",
            """  function recordTime(s,day,at,wall,timeSource){
    const now=stamp();
    need(!day||validDay(day),'记录日期无效');
    let timing,source,precision;
    if(wall!==undefined){
      need(DietClock.validWall(wall)&&validDay(wall.day),'实际日期或时间无效');
      timing={day:DietClock.dayForWall(s,wall.day,wall.time),at:toStamp(at),wall:clone(wall)};
      source=timeSource||'user';
      precision=wall.time===null?'date':source==='recorded_now'?'exact':'minute';
    }else if(at!==undefined&&at!==null&&at!==''){
      timing=DietClock.fromInstant(s,at);source='user';precision='exact';
    }else{
      timing=DietClock.fromDietSelection(s,day||dietDay(s,now),null,new Date(now));
      source=timing.timeSource||'user';precision=source==='recorded_now'?'exact':'minute';
    }
    need(validDay(timing.day),'记录日期无效');
    const description=source==='recorded_now'?'未指定时间，使用实际记录时间':
      source==='inferred_clock'?'未指定历史时间，使用所选饮食日的中午时刻':null;
    return {day:timing.day,now,time:timing.at,details:{
      time_description:description,time_precision:precision,time_source:source,wall_time:timing.wall
    }};
  }
""")
    rep("function addMeal(s,{day,label,at,items,notes}){", "function addMeal(s,{day,label,at,wall,timeSource,items,notes}){")
    rep("function addMeasurement(s,{day,type,value,at,notes}){", "function addMeasurement(s,{day,type,value,at,wall,timeSource,notes}){")
    rep("recordTime(s,day,at), {time,now,details}=timing;", "recordTime(s,day,at,wall,timeSource), {time,now,details}=timing;", 2)
    rep("updateDay(s,next.diet_date);syncState(s);return next;", "updateDay(s,DietClock.effectiveDay(s,next));syncState(s);return next;")
    rep("if(record.type==='meal')updateDay(s,record.diet_date);",
        "if(record.type==='meal')updateDay(s,DietClock.effectiveDay(s,record));")

    # Scope physical deletion by the current dietary view. The stored
    # identity and raw civil clock are never edited in order to do so.
    section("  function mealDayTargets(records,day,removeRecords,refreshDays){", "  function deletionDetails",
            """  function mealDayTargets(s,records,day,removeRecords,refreshDays){
    const latest=project(records,'records'),latestSet=new Set(latest),index=mealFactIndex(s);
    const ids=new Set(latest.filter(r=>r.type==='meal'&&DietClock.effectiveDay(s,r)===day).map(r=>r.record_id));
    for(const r of records)if(r.type==='meal'&&(DietClock.effectiveDay(s,r)===day||ids.has(r.record_id)))removeRecords.add(r);
    const remainingOriginalDays=new Set(records.filter(r=>r.type==='meal'&&!removeRecords.has(r)).map(r=>r.diet_date));
    const removesSummary=r=>r.type==='day_summary'&&(
      // A date-only aggregate actually belonging to this selected day.
      (r.diet_date===day&&(isStandaloneSummary(r,index)||!hasSummaryContent(r)))||
      // Explicit cache links to a removed meal identity, even if the
      // original cache belonged to a different dietary day.
      summarySourceIds(r).some(id=>ids.has(id))||
      // A legacy no-link cache must not turn into a standalone aggregate
      // when deleting every original meal row for its original date.
      (!summarySourceIds(r).length&&index.days.has(r.diet_date)&&!remainingOriginalDays.has(r.diet_date))
    );
    const summaryIds=new Set(latest.filter(removesSummary).map(r=>r.record_id));
    for(const r of records)if(r.type==='day_summary'&&(summaryIds.has(r.record_id)||removesSummary(r))){
      removeRecords.add(r);
      if(latestSet.has(r)&&r.diet_date!==day)refreshDays.add(r.diet_date);
    }
    refreshDays.delete(day);
  }

""")
    rep("mealDayTargets(records,day,removeRecords,refreshDays);",
        "mealDayTargets(s,records,day,removeRecords,refreshDays);")
    rep("const days=[...new Set(meals.map(r=>r.diet_date))].sort().reverse();",
        "const days=[...dayProjection(s).keys()].sort().reverse();")
    rep("const token=canon([{kind,day:kind==='mealDay'?day:null,id:kind==='food'?id:null},available,target]);",
        "const token=canon([{kind,day:kind==='mealDay'?day:null,cutoff:kind==='mealDay'?DietClock.cutoff(s):null,id:kind==='food'?id:null},available,target]);")
    rep("  return {empty,importFiles,retrofitLegacyFoodGrouping,",
        "  return {empty,importFiles,retrofitLegacyFoodGrouping,setDayCutoff,migrateTime,exportLog,recordedDays,daySummaries,")

    # Persist the one-time metadata migration via the same existing
    # transaction (not a separate database or a change of storage key).
    rep("    async function refresh() {\n      if (noWrite || mode==='memory') return;",
        """    if(!noWrite&&DietClock.needsMigration(current)){
      try{await change(Model.migrateTime);}
      catch(err){
        noWrite=true;warning='时间记录升级暂未保存，已暂停写入以保护原数据。';
      }
    }
    async function refresh() {
      if (noWrite || mode==='memory') return;""")

    # Excel is for reading the currently selected date rule. Original ISO
    # instants and original day assignments remain separately recoverable.
    rep("const byDate=(a,b)=>String(a.diet_date??'9999').localeCompare(String(b.diet_date??'9999'))||String(a.occurred_at??a.measured_at??'').localeCompare(String(b.occurred_at??b.measured_at??''))||String(a.record_id).localeCompare(String(b.record_id));",
        """const dateColumns=['实际当地日期','当地时间','记录时区','原录入饮食日'];
  const wallColumns=(s,r)=>{const w=DietClock.wall(s,r);return [w.day,w.time,w.timezone,r.diet_date];};""")
    rep("const records=Model.activeRecords(state);\n    const days=[...new Set(records.filter(r=>['meal','day_summary','weight','waist'].includes(r.type)&&r.diet_date).map(r=>r.diet_date))].sort();",
        """const records=Model.activeRecords(state);
    const byDate=(a,b)=>DietClock.compare(state,a,b);
    const dailyProjection=new Map(Model.daySummaries(state).map(r=>[r.diet_date,r]));
    const days=[...new Set([...dailyProjection.keys(),...records.filter(r=>['weight','waist'].includes(r.type))
      .map(r=>DietClock.effectiveDay(state,r)).filter(Model.validDay)])].sort();""")
    rep("""      const meals=Model.mealsOn(state,day), sum=Model.summary(state,day);
      daily.push([day,meals.length,'仅按有效餐次汇总，空白表示未知',...nutrientLabels.flatMap(([key])=>[sum.totals[key],!num(sum.totals[key])?'未知':sum.partial[key]?'部分已知':'完整'])]);""",
        """      const entry=dailyProjection.get(day);
      daily.push([day,entry?.meal_count??0,entry?.source_summary_id?'原日期的独立日合计（无对应餐次明细）':'仅按有效餐次汇总，空白表示未知',
        ...nutrientLabels.flatMap(([key])=>nutrientPair(entry?.totals,entry?.known_nutrient_subtotals,key))]);""")
    rep("...headers('摄入·','完整性')]];", "...headers('摄入·','完整性'),...dateColumns]];")
    rep("mealRows.push([meal.diet_date,", "mealRows.push([DietClock.effectiveDay(state,meal),", 2)
    rep("meal.uncertainty_note]);",
        "meal.uncertainty_note,...Array(nutrientLabels.length*2).fill(null),...wallColumns(state,meal)]);")
    rep("...nutrientLabels.flatMap(([k])=>nutrientPair(item.nutrients,item.known_nutrient_subtotals,k))]);",
        "...nutrientLabels.flatMap(([k])=>nutrientPair(item.nutrients,item.known_nutrient_subtotals,k)),...wallColumns(state,meal)]);")
    rep("'测量条件 / 备注','状态','版本']];", "'测量条件 / 备注','状态','版本',...dateColumns]];")
    rep("body.push([r.diet_date,r.record_id,", "body.push([DietClock.effectiveDay(state,r),r.record_id,")
    rep("status(r.status),r.revision??1]);", "status(r.status),r.revision??1,...wallColumns(state,r)]);")
    rep("    const pair=kind==='export-foods'?[s.foodsDoc,'常吃食物营养库']:kind==='export-log'?[s.logDoc,'饮食与体重日志']:[{format:'shiji-backup-v1',exported_at:new Date().toISOString(),foodsDoc:s.foodsDoc,logDoc:s.logDoc},'食记完整备份'];",
        "    const pair=kind==='export-foods'?[s.foodsDoc,'常吃食物营养库']:kind==='export-log'?[Model.exportLog(s),'饮食与体重日志']:[{format:'shiji-backup-v1',exported_at:new Date().toISOString(),foodsDoc:s.foodsDoc,logDoc:Model.exportLog(s)},'食记完整备份'];")
    return h
