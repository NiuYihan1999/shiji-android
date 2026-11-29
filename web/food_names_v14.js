  // Same-name duplicates stay in the raw library as inactive archival revisions.
  // The original IDs and meal references are deliberately not rewritten.
  function foodByName(s,name,except=null){
    return activeFoods(s).find(f=>f.food_id!==except&&foodIdentityName(f.name)===foodIdentityName(name))||null;
  }
  function hasDuplicateNames(s){
    const names=new Set();
    return activeFoods(s).some(f=>{const name=foodIdentityName(f.name);if(names.has(name))return true;names.add(name);return false;});
  }
  function nameContent(f){
    return [f.basis?.amount,unitLabel(f.basis?.unit),nutrientKeys.map(k=>f.nutrients_per_basis?.[k]??null),nutrientKeys.map(k=>f.known_nutrient_subtotals?.[k]??null),f.portion_units??[]];
  }
  function sameNameImportContent(a,b){
    const compare=f=>{
      const v=clone(f);
      for(const key of ['revision','status','created_at','updated_at','food_edit_history','food_edit_note','duplicate_of_food_id','duplicate_name_archive','name_import_origins'])delete v[key];
      v.name=foodIdentityName(v.name);v.portion_units??=[];
      return v;
    };
    return same(compare(a),compare(b));
  }
  function nameUpdateSelected(choice,id){return choice===true||(Array.isArray(choice)&&choice.includes(id))||choice instanceof Set&&choice.has(id);}
  function archiveDuplicateNames(s,preferred=[],update=false,updateIds=preferred,updatedIds=new Set()){
    const rank=new Map(preferred.map((id,i)=>[id,i]));
    const live=orderedFoods(s).slice().sort((a,b)=>(rank.get(a.food_id)??Infinity)-(rank.get(b.food_id)??Infinity));
    const winners=new Map(), conflicts=[];
    for(const f of live){
      const name=foodIdentityName(f.name), winner=winners.get(name);
      if(!winner){winners.set(name,f);continue;}
      const different=!same(nameContent(winner),nameContent(f));
      const archived={...clone(f),revision:rev(f)+1,status:'archived',duplicate_of_food_id:winner.food_id,duplicate_name_archive:true};
      need(Number.isSafeInteger(archived.revision),'食物版本编号超出支持范围');
      s.foodsDoc.foods.push(archived);
      if(nameUpdateSelected(update,winner.food_id)&&different&&updateIds.includes(winner.food_id)&&!updatedIds.has(winner.food_id)){
        updatedIds.add(winner.food_id);
        const prior=clone(winner), history=prior.food_edit_history||[];
        delete prior.food_edit_history;
        const replacement={...clone(f),food_id:winner.food_id,name:winner.name,revision:rev(winner)+1,status:'active',created_at:winner.created_at??f.created_at,updated_at:stamp(),food_edit_history:[...history,prior]};
        need(Number.isSafeInteger(replacement.revision),'食物版本编号超出支持范围');
        delete replacement.duplicate_of_food_id;delete replacement.duplicate_name_archive;
        s.foodsDoc.foods.push(replacement);winners.set(name,replacement);
      }
      conflicts.push({name:f.name,id:f.food_id,kept:winner.food_id,different,batch:!updateIds.includes(winner.food_id),previous:winner,incoming:f});
    }
    if(conflicts.length){
      if(groupingVersion(s.foodsDoc.grouping))writeGrouping(s,groupingData(s),groupHistory(s));
      else if(Array.isArray(s.foodsDoc.state?.manual_order))s.foodsDoc.state.manual_order=manualFoodIds(s);
      syncState(s);
    }
    return conflicts;
  }
