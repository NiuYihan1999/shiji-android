  // The inverse transaction is computed from the actual readwrite snapshot,
  // not from a stale UI preview. Keep only this short-lived command in memory.
  function undoIndexed(rows,kind){
    const groups=new Map();
    for(const row of rows){
      const id=key(row,kind);
      if(!groups.has(id))groups.set(id,[]);
      groups.get(id).push(row);
    }
    return groups;
  }
  function undoInsert(target,order,value,identity=x=>x){
    const wanted=identity(value);
    if(target.some(x=>identity(x)===wanted))return;
    const i=order.findIndex(x=>identity(x)===wanted);
    // Anchor a deleted entry to its nearest surviving neighbour. This
    // preserves the current order and position of later unrelated additions.
    for(let j=i+1;i>=0&&j<order.length;j++){
      const right=target.findIndex(x=>identity(x)===identity(order[j]));
      if(right>=0){target.splice(right,0,value);return;}
    }
    for(let j=i-1;j>=0;j--){
      const left=target.findIndex(x=>identity(x)===identity(order[j]));
      if(left>=0){target.splice(left+1,0,value);return;}
    }
    target.unshift(value);
  }
  function undoRowTokens(rows,kind){
    const counts=new Map();
    return rows.map(row=>{
      const base=JSON.stringify([key(row,kind),rev(row,row.type)]);
      const n=(counts.get(base)||0)+1;counts.set(base,n);
      return base+':'+n;
    });
  }
  function undoRows(before,after,kind,source){
    const prev=undoIndexed(before,kind),next=undoIndexed(after,kind),changes=[];
    const facts=kind==='records'?mealFactIndex(source):null;
    const orders=undoRowTokens(before,kind), tokenByRow=new Map(before.map((row,i)=>[row,orders[i]]));
    for(const id of new Set([...prev.keys(),...next.keys()])){
      const old=prev.get(id)||[],now=next.get(id)||[];
      if(same(old,now))continue;
      const latest=project(old,kind)[0], latestNow=project(now,kind)[0];
      const cache=kind==='records'&&(latest||latestNow)?.type==='day_summary'&&
        !old.some(r=>isStandaloneSummary(r,facts));
      changes.push({id,old:clone(old),now:clone(now),tokens:old.map(r=>tokenByRow.get(r)),cache});
    }
    // Entire unchanged documents are not retained by the inverse command.
    // Only compact order anchors are held for positioning restored rows.
    return {kind,changes,order:changes.length?orders:[]};
  }
  const undoConflict=()=>Error('相关记录已发生新的变化，无法安全撤销。');
  function restoreUndoRows(s,delta,days){
    const {kind,changes,order}=delta,doc=kind==='foods'?s.foodsDoc:s.logDoc;
    if(!changes.length)return;
    const rows=doc[kind],actual=undoIndexed(rows,kind),removed=new Set(),inserted=new Map();
    for(const change of changes){
      const {id,old,now,cache,tokens}=change,live=actual.get(id)||[];
      if(!same(live,now)){
        // Meal-derived summaries may legitimately change after an unrelated
        // meal was added on that day. Rebuild them from the resulting meals.
        if(cache){for(const r of [...old,...now])if(validDay(r.diet_date))days.add(r.diet_date);continue;}
        throw undoConflict();
      }
      if(cache)for(const r of [...old,...now])if(validDay(r.diet_date))days.add(r.diet_date);
      const replacements=old.map(clone);
      if(now.length&&old.length){
        // Reinstating a void row is a new revision; importing an earlier
        // backup must not accidentally make the restored record void again.
        const p=project(old,kind)[0],q=project(now,kind)[0];
        if(!same(p,q)&&q){
          const revision=rev(q,q.type)+1;need(Number.isSafeInteger(revision),'记录版本号超出支持范围');
          const i=old.indexOf(p);
          if(p.type==='day_summary')replacements[i]={...clone(p),day_revision:revision,updated_at:stamp()};
          else replacements[i]={...clone(p),revision,updated_at:stamp()};
        }
      }
      for(const row of live)removed.add(row);
      replacements.forEach((row,i)=>inserted.set(tokens[i],row));
      for(const r of [...old,...now])if(r.type==='meal'){
        const day=DietClock.effectiveDay(s,r);if(validDay(day))days.add(day);
      }
    }
    const tokens=undoRowTokens(rows,kind);
    const surviving=new Set(tokens.filter((_,i)=>!removed.has(rows[i])));
    const rightAnchor=new Map(),leftBuckets=new Map(),rightBuckets=new Map(),unanchored=[];
    let right=null,left=null;
    for(let i=order.length-1;i>=0;i--){
      const token=order[i];if(surviving.has(token))right=token;else if(right!==null)rightAnchor.set(token,right);
    }
    const add=(buckets,anchor,row)=>{if(!buckets.has(anchor))buckets.set(anchor,[]);buckets.get(anchor).push(row);};
    for(const token of order){
      if(surviving.has(token))left=token;
      if(!inserted.has(token))continue;
      if(rightAnchor.has(token))add(rightBuckets,rightAnchor.get(token),inserted.get(token));
      else if(left!==null)add(leftBuckets,left,inserted.get(token));
      else unanchored.push(inserted.get(token));
    }
    doc[kind]=unanchored.concat(rows.flatMap((row,i)=>{
      if(removed.has(row))return [];
      const token=tokens[i];
      return [...(rightBuckets.get(token)||[]),row,...(leftBuckets.get(token)||[])];
    }));
  }
  const undoGenerated=new Set(['entry_count','next_food_id','meal_count','next_meal_id','next_weight_id','next_waist_id','updated_at','food_library_entries','latest_diet_date','recent_diet_dates','latest_reported_weight_kg','latest_reported_waist_cm','latest_weight_measured_at','latest_waist_measured_at','active_bmr_kcal','active_tdee_kcal','active_energy_setting_id']);
  function undoMetadata(s){
    const value={};
    for(const [k,v] of Object.entries(s)){
      if(!['foodsDoc','logDoc'].includes(k)){value[k]=clone(v);continue;}
      const doc=value[k]={};
      for(const [dk,dv] of Object.entries(v)){
        if(['foods','records','grouping'].includes(dk))continue;
        if(dk==='state'){
          doc.state={};
          for(const [sk,sv] of Object.entries(dv||{}))
            if(!undoGenerated.has(sk)&&!['grouping_merge','manual_order'].includes(sk))doc.state[sk]=clone(sv);
        }else doc[dk]=clone(dv);
      }
    }
    return value;
  }
  function undoMetadataDiff(before,after,path=[],out=[]){
    if(same(before,after))return out;
    if(object(before)&&object(after)){
      for(const k of new Set([...Object.keys(before),...Object.keys(after)]))
        undoMetadataDiff(before[k],after[k],[...path,k],out);
    }else if(object(before)&&Object.keys(before).length&&after===undefined){
      for(const k of Object.keys(before))undoMetadataDiff(before[k],undefined,[...path,k],out);
    }else out.push({path,before,after});
    return out;
  }
  function restoreUndoMetadata(s,patches){
    for(const patch of patches){
      const leaf=patch.path.at(-1);let parent=s;
      for(const k of patch.path.slice(0,-1)){
        if(['__proto__','prototype','constructor'].includes(k)){parent=null;break;}
        if(parent[k]===undefined&&patch.after===undefined)parent[k]={};
        parent=parent[k];if(!object(parent)){parent=null;break;}
      }
      if(!parent||['__proto__','prototype','constructor'].includes(leaf)||!same(parent[leaf],patch.after))continue;
      // A newer value is intentionally kept instead of restoring an older
      // preference. Deletion of data never overwrites unrelated settings.
      if(patch.before===undefined)delete parent[leaf];else parent[leaf]=clone(patch.before);
    }
  }
  function undoGroupDelta(before,after){
    const old=groupingData(before),now=groupingData(after);
    const oh=groupHistory(before),nh=groupHistory(after);
    if(same(old,now)&&same([...oh.known],[...nh.known])&&same([...oh.deleted],[...nh.deleted])&&
      groupingVersion(before.foodsDoc.grouping)===groupingVersion(after.foodsDoc.grouping)&&
      same(before.foodsDoc.state?.manual_order,after.foodsDoc.state?.manual_order))return null;
    return {old,now,oldKnown:[...oh.known],nowKnown:[...nh.known],oldDeleted:[...oh.deleted],nowDeleted:[...nh.deleted],
      oldGrouped:groupingVersion(before.foodsDoc.grouping),oldManual:Array.isArray(before.foodsDoc.state?.manual_order)};
  }
  function restoreUndoGrouping(s,delta,current,history){
    if(!delta)return;
    const {old,now,oldKnown,nowKnown,oldDeleted,nowDeleted,oldGrouped,oldManual}=delta;
    const live=new Set(activeFoods(s).map(f=>f.food_id)),where=(g,id)=>g.groups.find(x=>x.food_ids.includes(id))?.id??null;
    const oldIds=new Set(flattenGrouping(old)),nowIds=new Set(flattenGrouping(now));
    // Recreate only the removed groups, and then reinsert their members.
    for(const group of old.groups){
      if(now.groups.some(x=>x.id===group.id))continue;
      if(current.groups.some(x=>x.id===group.id||groupNameKey(x.name)===groupNameKey(group.name)))throw undoConflict();
      current.groups.push({...clone(group),food_ids:[]});
      undoInsert(current.root_order,old.root_order,groupKey(group.id));
    }
    for(const id of oldIds){
      if(!live.has(id))continue;
      const oldParent=where(old,id),newParent=where(now,id),currentParent=where(current,id);
      if(nowIds.has(id)&&oldParent===newParent)continue;
      // If a dissolved member has since been moved into another group,
      // do not steal it back from that new group.
      if(nowIds.has(id)&&currentParent!==newParent)continue;
      for(const group of current.groups)group.food_ids=group.food_ids.filter(x=>x!==id);
      current.root_order=current.root_order.filter(t=>t!==foodKey(id));
      if(oldParent!==null){
        const target=current.groups.find(g=>g.id===oldParent);
        if(!target)throw undoConflict();
        undoInsert(target.food_ids,old.groups.find(g=>g.id===oldParent).food_ids,id);
      }else undoInsert(current.root_order,old.root_order,foodKey(id));
    }
    for(const id of oldKnown)if(!nowKnown.includes(id))history.known.add(id);
    for(const id of nowKnown)if(!oldKnown.includes(id)&&where(current,id)===where(old,id))history.known.delete(id);
    for(const id of oldDeleted)if(!nowDeleted.includes(id))history.deleted.add(id);
    for(const id of nowDeleted)if(!oldDeleted.includes(id))history.deleted.delete(id);
    for(const id of live)if(!flattenGrouping(current).includes(id))current.root_order.push(foodKey(id));
    if(oldGrouped||groupingVersion(s.foodsDoc.grouping)||current.groups.length||history.known.size||history.deleted.size)writeGrouping(s,current,history);
    else if(oldManual||Array.isArray(s.foodsDoc.state?.manual_order)||!same(flattenGrouping(current),activeFoods(s).map(f=>f.food_id)))
      (s.foodsDoc.state??={}).manual_order=flattenGrouping(current);
  }
  function deletionUndo(before,after){
    const food=undoRows(before.foodsDoc.foods,after.foodsDoc.foods,'foods',before);
    const records=undoRows(before.logDoc.records,after.logDoc.records,'records',before);
    const group=undoGroupDelta(before,after),metadata=undoMetadataDiff(undoMetadata(before),undoMetadata(after));
    const reserve={next_food_id:nextFoodNumber(before)};
    for(const t of ['meal','weight','waist']){
      const field='next_'+t+'_id';reserve[field]=nextNumber(before.logDoc,'records',field,t+'-');
    }
    // A restored meal snapshot may refer to a library entry missing from
    // both snapshots. Never let a concurrently reused ID relink it.
    const absentFoodIds=new Set(),oldFoodIds=new Set(before.foodsDoc.foods.map(f=>f.food_id));
    for(const diff of records.changes)for(const row of diff.old)if(row.type==='meal')
      for(const item of row.foods||[])for(const id of [item?.food_library_id,item?.source?.food_library_id])
        if(id&&!oldFoodIds.has(id))absentFoodIds.add(id);
    const cacheFields={};
    for(const [field,value] of Object.entries(before.logDoc.state||{}))
      if(undoGenerated.has(field)&&(field.startsWith('latest_')||field.startsWith('active_')||field==='recent_diet_dates')&&!same(value,after.logDoc.state?.[field]))
        cacheFields[field]=clone(value);
    if(same(before,after))return null;
    return {reserve,restore(s){
      if(s.foodsDoc.foods.some(f=>absentFoodIds.has(f.food_id)))throw undoConflict();
      const days=new Set(),current=group?groupingData(s):null,history=group?groupHistory(s):null;
      restoreUndoMetadata(s,metadata);
      restoreUndoRows(s,food,days);
      restoreUndoRows(s,records,days);
      restoreUndoGrouping(s,group,current,history);
      for(const day of days)if(validDay(day)&&mealsOn(s,day).length)updateDay(s,day);
      const fs=s.foodsDoc.state??={},ls=s.logDoc.state??={};
      fs.next_food_id='F'+String(Math.max(reserve.next_food_id,nextFoodNumber(s))).padStart(3,'0');
      for(const t of ['meal','weight','waist']){
        const field='next_'+t+'_id';ls[field]=Math.max(reserve[field],nextNumber(s.logDoc,'records',field,t+'-'));
      }
      syncState(s);
      for(const [k,v] of Object.entries(cacheFields)){
        // Legacy caches are restored only if no fresh row-derived value is
        // present, e.g. an undated imported starting measurement.
        if(generatedBlank(ls[k])&&!generatedBlank(v))ls[k]=clone(v);
      }
      return true;
    }};
  }
  function mealDeletionUndo(before,after,items){
    if(!before||!after||same(before,after))return null;
    const kept=new Set(items.filter(x=>own(x,'originalIndex')).map(x=>x.originalIndex));
    if(kept.size===before.foods.length)return null;
    const original=clone(before),saved=clone(after),added=saved.foods.filter((_,i)=>!own(items[i],'originalIndex'));
    // The saved cart appends new entries to the existing list. Restore just
    // the deleted originals, retaining those newly added nutrition snapshots.
    return {restore(s){
      const live=activeRecords(s).find(r=>r.type==='meal'&&r.record_id===saved.record_id);
      if(!same(live,saved))throw undoConflict();
      const retained=original.foods.map((_,i)=>i),foods=[...clone(original.foods),...clone(added)];
      const revision=rev(live,'meal')+1;need(Number.isSafeInteger(revision),'记录版本号超出支持范围');
      const next={...clone(live),revision,foods,...editedMealTotals(original,foods,retained,added),
        energy_estimate_range_kcal:rangeAfterEdit(original,foods,retained),updated_at:stamp()};
      if(own(next,'energy_kj'))next.energy_kj=num(next.totals.energy_kcal)?next.totals.energy_kcal*4.184:null;
      replaceLatest(s.logDoc.records,live,next);
      updateDay(s,DietClock.effectiveDay(s,next));syncState(s);
      return true;
    }};
  }
