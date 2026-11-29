  // Imported food numbers are local counters, not cross-device identities.
  // Keep a stable origin on remapped rows so re-importing the same library
  // does not create another food or change existing references.
  function foodOriginKey(id,name){return JSON.stringify([id,foodIdentityName(name)]);}
  function foodImportOrigins(row){return Array.isArray(row?.name_import_origins)?row.name_import_origins.filter(o=>object(o)&&text(o.id)&&text(o.name)):[];}
  function addFoodOrigin(row,id,name){
    const origins=foodImportOrigins(row);
    if(!origins.some(o=>foodOriginKey(o.id,o.name)===foodOriginKey(id,name)))origins.push({id,name});
    row.name_import_origins=origins;
  }
  function remapFoodImports(state,flat){
    const local=state.foodsDoc.foods,occupied=new Set(local.map(f=>f.food_id)),origins=new Map(),known=new Map(),remapped=[];
    const tombstones=(Array.isArray(state.foodsDoc.state?.name_import_deleted)?state.foodsDoc.state.name_import_deleted:[]).filter(x=>object(x)&&text(x.food_id)&&text(x.name));
    const keyOf=(id,name)=>foodOriginKey(id,name);
    let counter=nextFoodNumber(state);
    function index(row){
      const old=known.get(row.food_id);
      if(!old||rev(row)>rev(old))known.set(row.food_id,row);
      occupied.add(row.food_id);
      for(const o of foodImportOrigins(row))if(!origins.has(keyOf(o.id,o.name)))origins.set(keyOf(o.id,o.name),row.food_id);
    }
    for(const row of local)index(row);
    const deleted=new Map();
    for(const row of tombstones){
      deleted.set(keyOf(row.food_id,row.name),row);
      occupied.add(row.food_id);
      for(const o of foodImportOrigins(row)){origins.set(keyOf(o.id,o.name),row.food_id);deleted.set(keyOf(o.id,o.name),row);}
    }
    const referenced=new Map(),detachedOrigins=new Map();
    for(const meal of state.logDoc.records){
      if(meal.type!=='meal')continue;
      for(const item of meal.foods||[]){
        for(const prior of Array.isArray(item.name_import_food_origins)?item.name_import_food_origins:[]){
          if(object(prior)&&text(prior.id)&&text(prior.name)&&text(prior.target))detachedOrigins.set(keyOf(prior.id,prior.name),prior.target);
        }
        for(const id of [item.food_library_id,item.source?.food_library_id]){
          if(!text(id))continue;
          occupied.add(id);
          if(text(item.name)){
            if(!referenced.has(id))referenced.set(id,new Set());
            referenced.get(id).add(foodIdentityName(item.name));
          }
        }
      }
    }
    // Reserve source IDs first, so a generated ID cannot collide with a later
    // row in the same multi-file import.
    for(const entry of flat)if(entry.kind==='foods')for(const f of entry.doc.foods)occupied.add(f.food_id);
    for(const entry of flat)if(entry.kind==='records')for(const meal of entry.doc.records)if(meal.type==='meal')for(const item of meal.foods||[])
      for(const id of [item.food_library_id,item.source?.food_library_id])if(text(id))occupied.add(id);
    const allocate=()=>{
      let id;
      do{
        need(Number.isSafeInteger(counter)&&Number.isSafeInteger(counter+1),'食物编号超出支持范围');
        id='F'+String(counter++).padStart(3,'0');
      }while(occupied.has(id));
      occupied.add(id);return id;
    };
    function evidence(old,rows){
      // A shared revision with equal content is positive evidence of rename
      // lineage. Independent F001/creation dates alone are not sufficient.
      if(!old)return false;
      const chain=[...local.filter(f=>f.food_id===old.food_id),...local.filter(f=>f.food_id===old.food_id).flatMap(f=>Array.isArray(f.food_edit_history)?f.food_edit_history:[])];
      const incoming=[...rows,...rows.flatMap(f=>Array.isArray(f.food_edit_history)?f.food_edit_history:[])];
      return chain.filter(object).some(a=>incoming.filter(object).some(b=>rev(a)===rev(b)&&foodIdentityName(a.name)===foodIdentityName(b.name)&&same(nameContent(a),nameContent(b))&&a.created_at&&a.created_at===b.created_at));
    }
    const foodMaps=new Map();
    for(const entry of flat){
      if(entry.kind!=='foods')continue;
      const doc=entry.doc=clone(entry.doc),mapping=new Map(),drop=new Set();
      const byId=new Map();
      for(const row of doc.foods){if(!byId.has(row.food_id))byId.set(row.food_id,[]);byId.get(row.food_id).push(row);}
      for(const [source,rows] of byId){
        const incoming=project(rows,'foods')[0],name=incoming.name,key=keyOf(source,name),old=known.get(source);
        const priorMapped=origins.get(key)||detachedOrigins.get(key);
        let target=source,reason=null;
        // If a v1.4 remapped backup is itself imported elsewhere, honor its
        // stored source identity before allocating another ID.
        const inherited=foodImportOrigins(incoming).map(o=>origins.get(keyOf(o.id,o.name))).find(Boolean);
        if(priorMapped||inherited){target=priorMapped||inherited;reason='已识别来源';}
        else if(deleted.has(key)){target=deleted.get(key).food_id;}
        else if(old&&foodIdentityName(old.name)!==foodIdentityName(name)&&!evidence(old,rows)){target=allocate();reason='编号已被其他食物使用';}
        else if(!old&&(tombstones.some(x=>x.food_id===source)||referenced.has(source))){
          if(referenced.get(source)?.has(foodIdentityName(name))&&!tombstones.some(x=>x.food_id===source&&foodIdentityName(x.name)!==foodIdentityName(name))){
            // A matching historical reference without an explicit deletion
            // marker can be a separately imported log awaiting its library.
            // Reuse its number so importing log first then food works.
            target=source;
          }else{target=allocate();reason='编号已被历史食物使用';}
        }
        const tomb=deleted.get(keyOf(target,name))||deleted.get(key);
        if(tomb&&!known.has(target)){drop.add(source);reason='食物已删除，保留历史引用';}
        mapping.set(source,target);
        if(reason&&target!==source)remapped.push({name,from:source,to:target,reason});
        if(drop.has(source))continue;
        for(const row of rows){
          if(target!==source){row.food_id=target;addFoodOrigin(row,source,name);}
          // Older inline evidence must not carry a colliding local number.
          if(target!==source&&Array.isArray(row.food_edit_history))for(const historical of row.food_edit_history)if(object(historical)&&historical.food_id===source)historical.food_id=target;
          index(row);
        }
        if(target!==source)origins.set(key,target);
      }
      doc.foods=doc.foods.filter(f=>![...drop].some(id=>mapping.get(id)===f.food_id||f.food_id===id));
      const mapIds=ids=>Array.isArray(ids)?ids.filter(id=>!drop.has(id)).map(id=>mapping.get(id)||id):ids;
      if(groupingVersion(doc.grouping)){
        for(const group of doc.grouping.groups)if(object(group)&&Array.isArray(group.food_ids))group.food_ids=mapIds(group.food_ids);
        doc.grouping.root_order=doc.grouping.root_order.filter(token=>typeof token!=='string'||!token.startsWith('f:')||!drop.has(token.slice(2))).map(token=>typeof token==='string'&&token.startsWith('f:')?'f:'+(mapping.get(token.slice(2))||token.slice(2)):token);
      }
      if(doc.state){
        if(Array.isArray(doc.state.manual_order))doc.state.manual_order=mapIds(doc.state.manual_order);
        if(Array.isArray(doc.state.grouping_merge?.known_food_ids))doc.state.grouping_merge.known_food_ids=mapIds(doc.state.grouping_merge.known_food_ids);
        // A remote tombstone is not proof that an independently numbered
        // local food was deleted. Only inherit it with a pristine library.
        if(local.length||tombstones.length)delete doc.state.name_import_deleted;
      }
      foodMaps.set(entry.source,{mapping,drop});
    }
    // Snapshot meals can use the same counter on two independent devices,
    // just like the library. If a food-ID collision establishes independent
    // provenance, do not let a same-number meal be dropped on merge.
    const mealRows=state.logDoc.records.filter(r=>r.type==='meal');
    const allMealIds=new Set([...mealRows,...flat.filter(e=>e.kind==='records').flatMap(e=>e.doc.records.filter(r=>r.type==='meal'))].map(r=>r.record_id));
    const mealById=new Map(project(mealRows,'records').map(r=>[r.record_id,r]));
    const originMealKey=r=>JSON.stringify([r.record_id,r.created_at||r.reported_at||null,r.diet_date,(r.foods||[]).map(f=>foodIdentityName(f.name))]);
    const storedMealOrigins=new Map(mealRows.filter(r=>text(r.name_import_meal_origin)).map(r=>[r.name_import_meal_origin,r.record_id]));
    let mealCounter=nextNumber(state.logDoc,'records','next_meal_id','meal-');
    const allocateMeal=day=>{
      let id;
      do{need(Number.isSafeInteger(mealCounter)&&Number.isSafeInteger(mealCounter+1),'餐次编号超出支持范围');id='meal-'+day.replaceAll('-','')+'-'+String(mealCounter++).padStart(3,'0');}while(allMealIds.has(id));
      allMealIds.add(id);return id;
    };
    for(const entry of flat){
      if(entry.kind!=='records')continue;
      const chosen=foodMaps.get(entry.source)||(foodMaps.size===1?[...foodMaps.values()][0]:null);
      // Without an associated library file, do not attach a historical
      // snapshot to an existing unrelated same-number item. Retain a stable
      // detached ID and its origin as historical metadata.
      const resolveReference=(item,id)=>{
        if(!text(id))return id;
        if(chosen?.mapping.has(id))return chosen.mapping.get(id);
        const name=foodIdentityName(item.name),k=keyOf(id,item.name),old=known.get(id);
        const historicalNames=referenced.get(id),oldTombs=tombstones.filter(t=>t.food_id===id);
        const mismatch=old&&foodIdentityName(old.name)!==name||!old&&(historicalNames&&!historicalNames.has(name)||oldTombs.length&&!oldTombs.some(t=>foodIdentityName(t.name)===name));
        if(!mismatch)return id;
        const target=origins.get(k)||detachedOrigins.get(k)||allocate();
        detachedOrigins.set(k,target);
        const markers=Array.isArray(item.name_import_food_origins)?item.name_import_food_origins:[];
        if(!markers.some(m=>object(m)&&m.id===id&&foodIdentityName(m.name)===name))markers.push({id,name:item.name,target});
        item.name_import_food_origins=markers;
        return target;
      };
      const doc=entry.doc=clone(entry.doc), mealMapping=new Map(), byId=new Map();
      for(const meal of doc.records)if(meal.type==='meal'){
        if(!byId.has(meal.record_id))byId.set(meal.record_id,[]);
        byId.get(meal.record_id).push(meal);
      }
      for(const [id,rows] of byId){
        const latest=project(rows,'records')[0],origin=originMealKey(latest);
        let changed=false;
        for(const meal of rows)for(const item of meal.foods||[]){
          if(text(item.food_library_id)){
            const next=resolveReference(item,item.food_library_id);changed=changed||next!==item.food_library_id;item.food_library_id=next;
          }
          if(text(item.source?.food_library_id)){
            const next=resolveReference(item,item.source.food_library_id);changed=changed||next!==item.source.food_library_id;item.source.food_library_id=next;
          }
        }
        let target=storedMealOrigins.get(origin)||id;
        const old=mealById.get(id);
        if(target===id&&changed&&old){
          // A stable remapped origin or identical library references show
          // this snapshot was already imported without a meal-number clash.
          const sameReferences=same((old.foods||[]).map(f=>[f.name,f.food_library_id]),(latest.foods||[]).map(f=>[f.name,f.food_library_id]));
          const sameCreation=old.created_at&&old.created_at===latest.created_at;
          if(!sameReferences||!sameCreation)target=allocateMeal(latest.diet_date);
        }
        if(target!==id){
          mealMapping.set(id,target);storedMealOrigins.set(origin,target);
          for(const row of rows){row.record_id=target;row.name_import_meal_origin=origin;}
        }
        mealById.set(target,latest);
      }
      for(const record of doc.records)if(record.type==='day_summary'&&Array.isArray(record.source_record_ids))
        record.source_record_ids=record.source_record_ids.map(id=>mealMapping.get(id)||id);
    }
    return remapped;
  }

  function canonicalImportedGrouping(doc,s){
    const projected=new Map(project(s.foodsDoc.foods,'foods').map(f=>[f.food_id,f]));
    const mapped=new Map();
    for(const incoming of activeFoods({foodsDoc:doc})){
      const archived=projected.get(incoming.food_id);
      const winner=archived&&projected.get(archived.duplicate_of_food_id);
      if(archived?.duplicate_name_archive&&winner&&isActive(winner)&&foodIdentityName(winner.name)===foodIdentityName(incoming.name))mapped.set(incoming.food_id,winner.food_id);
    }
    if(!mapped.size)return {doc,mapped};
    const result=clone(doc),mapIds=ids=>Array.isArray(ids)?ids.map(id=>mapped.get(id)||id):ids;
    for(const row of result.foods)if(mapped.has(row.food_id))row.food_id=mapped.get(row.food_id);
    if(groupingVersion(result.grouping)){
      for(const group of result.grouping.groups)if(object(group)&&Array.isArray(group.food_ids))group.food_ids=mapIds(group.food_ids);
      result.grouping.root_order=result.grouping.root_order.map(token=>typeof token==='string'&&token.startsWith('f:')?'f:'+(mapped.get(token.slice(2))||token.slice(2)):token);
    }
    if(result.state){
      if(Array.isArray(result.state.manual_order))result.state.manual_order=mapIds(result.state.manual_order);
      if(Array.isArray(result.state.grouping_merge?.known_food_ids))result.state.grouping_merge.known_food_ids=mapIds(result.state.grouping_merge.known_food_ids);
    }
    return {doc:result,mapped};
  }
