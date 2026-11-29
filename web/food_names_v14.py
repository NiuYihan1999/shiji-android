"""Enforce unique active food names without mutating historical meals."""
from pathlib import Path
ROOT = Path(__file__).resolve().parent

def enhance(h):
    def rep(old,new):
        nonlocal h
        assert h.count(old)==1, (old[:160],h.count(old))
        h=h.replace(old,new,1)
    rep(".replace(/\\s+/g,' ').toLocaleLowerCase();", ".replace(/\\s+/g,' ').toLowerCase();")
    rep('  function importFiles(state,docs,{preferFileGroups=false}={}){',
        (ROOT/'food_names_v14.js').read_text()+'\n'+(ROOT/'food_id_import_v14.js').read_text()+'\n  function importFiles(state,docs,{preferFileGroups=false,preferFileFoods=false}={}){')
    rep("const flat=[];for(const entry of docs){", "const flat=[];for(const [source,entry] of docs.entries()){")
    rep("kind:'foods',name},{doc:d.logDoc,kind:'records',name}", "kind:'foods',name,source},{doc:d.logDoc,kind:'records',name,source}")
    rep("flat.push({doc:d,kind,name});", "flat.push({doc:d,kind,name,source});")
    rep('state=clone(state);\n    const timeMigration=', 'state=clone(state);\n    const initialNameConflicts=archiveDuplicateNames(state);\n    const remappedFoodIds=remapFoodImports(state,flat);\n    const initialFoodIds=activeFoods(state).map(f=>f.food_id),updatedNameIds=new Set();\n    const timeMigration=')
    rep('groupChanges:groupStats()};','groupChanges:groupStats(),nameConflicts:initialNameConflicts,remappedFoodIds};')
    rep("      const revisionKey=x=>JSON.stringify([key(x,kind),rev(x,x.type)]);","""      const originalFoodIds=kind==='foods'?activeFoods(result.state).map(f=>f.food_id):[];
      const fileLatest=kind==='foods'?new Map(project(doc.foods,'foods').map(f=>[f.food_id,f])):null;
      const revisionKey=x=>JSON.stringify([key(x,kind),rev(x,x.type)]);""")
    rep("        if(exact){if(same(exact,x))", """        const owner=kind==='foods'&&isActive(x)?foodByName(result.state,x.name,x.food_id):null;
        // Crossed ID/name identities cannot overwrite either existing active
        // food with a mismatched one. Preserve both and explain the conflict.
        if(owner&&prev&&isActive(prev)&&foodIdentityName(prev.name)!==foodIdentityName(x.name)&&rev(x)>=rev(prev)){
          result.conflicts++;result.nameConflicts.push({name:x.name,id:x.food_id,kept:owner.food_id,different:true,idConflict:true,previousName:prev.name});rejected.add(x.food_id);continue;
        }
        if(kind==='foods'&&prev&&isActive(prev)&&isActive(x)&&initialFoodIds.includes(x.food_id)&&rev(x)>=rev(prev)&&!sameNameImportContent(prev,x)){
          if(fileLatest.get(x.food_id)!==x){result.skipped++;continue;}
          const collision={name:x.name,id:x.food_id,kept:x.food_id,different:true,previousName:prev.name,previous:prev,incoming:x};
          result.nameConflicts.push(collision);result.conflicts++;
          if(nameUpdateSelected(preferFileFoods,x.food_id)&&!updatedNameIds.has(x.food_id)){
            updatedNameIds.add(x.food_id);
            const next={...clone(x),revision:Math.max(rev(x),rev(prev)+1),created_at:prev.created_at??x.created_at};
            need(Number.isSafeInteger(next.revision),'食物版本编号超出支持范围');
            out.push(next);latest.set(k,next);identities.set(revisionKey(next),next);
            result.updated++;merged=true;
          }else rejected.add(x.food_id);
          continue;
        }
        if(exact){if(same(exact,x))""")
    # Archive new duplicates before grouping, but after all revisions in a file
    # have been projected. Local active IDs always take precedence.
    rep("      if(kind==='foods'&&!pristine&&result.state.foodsDoc.state){","""      if(kind==='foods'){
        const duplicates=archiveDuplicateNames(result.state,originalFoodIds,preferFileFoods,initialFoodIds,updatedNameIds);
        for(const conflict of duplicates){rejected.add(conflict.id);result.nameConflicts.push(conflict);result.conflicts++;}
        if(duplicates.length)merged=true;
      }
      if(kind==='foods'&&!pristine&&result.state.foodsDoc.state){""")
    rep("        mergeFoodGrouping(result.state,doc,localGrouping,result.groupChanges,rejected,preferFileGroups,inferred);", """        const canonical=canonicalImportedGrouping(doc,result.state);
        for(const id of canonical.mapped.keys())rejected.delete(id);
        mergeFoodGrouping(result.state,canonical.doc,localGrouping,result.groupChanges,rejected,preferFileGroups,inferred);""")
    rep("    const first=nextFoodNumber(s), now=stamp();","""    const names=new Set(activeFoods(s).map(f=>foodIdentityName(f.name)));
    for(const entry of entries){
      const k=foodIdentityName(entry.name);
      need(!names.has(k),'「'+entry.name+'」已存在于常吃食物库，请保留已有或编辑已有食物。');
      names.add(k);
    }
    const first=nextFoodNumber(s), now=stamp();""")
    rep('    next.name=name===previous.name?previous.name:name.trim();','''    need(!foodByName(s,name,foodId),'「'+name+'」已存在于常吃食物库；请保留原名称或编辑已有条目。');
    next.name=name===previous.name?previous.name:name.trim();''')
    rep('mealDeletionUndo,empty,importFiles,retrofitLegacyFoodGrouping,','mealDeletionUndo,empty,importFiles,retrofitLegacyFoodGrouping,foodByName,hasDuplicateNames,archiveDuplicateNames,foodIdentityName,nameContent,nameUpdateSelected,')
    rep('    day=today();render();ShijiAI.sessionChanged();','''    if(!JournalStore.readonly&&Model.hasDuplicateNames(state())){
      try{const removed=await JournalStore.change(s=>Model.archiveDuplicateNames(s));
        if(removed.length)toast('已归档 '+removed.length+' 个旧同名食物，历史记录及营养快照保留。');
      }catch(err){toast(err?.message||'同名食物暂未整理。');}
    }
    day=today();render();ShijiAI.sessionChanged();''')
    rep("    if(plan.removeFoods.size)s.foodsDoc.foods=s.foodsDoc.foods.filter(x=>!plan.removeFoods.has(x));", """    if(plan.removeFoods.size){
      const fs=s.foodsDoc.state??={},deleted=Array.isArray(fs.name_import_deleted)?fs.name_import_deleted:[];
      for(const row of project([...plan.removeFoods],'foods')){
        const mark={food_id:row.food_id,name:row.name,revision:rev(row),name_import_origins:foodImportOrigins(row)};
        if(!deleted.some(old=>old.food_id===mark.food_id&&foodIdentityName(old.name)===foodIdentityName(mark.name)))deleted.push(mark);
      }
      fs.name_import_deleted=deleted;
      s.foodsDoc.foods=s.foodsDoc.foods.filter(x=>!plan.removeFoods.has(x));
    }""")
    # Guard undo and alternate mutation routes against reintroducing duplicate active names.
    rep("        return result;\n      }:fn);","""        if(Model.hasDuplicateNames(s))throw Error('无法恢复：已有同名常吃食物。');
        return result;
      }:s=>{const result=fn(s);if(Model.hasDuplicateNames(s))throw Error('已有同名常吃食物，请重新核对。');return result;});""")
    # Estimate planner uses exact content only for linking historical records;
    # new/updated catalog choices are resolved by normalized name instead.
    rep("  const normalize = value => String(value).normalize('NFKC').trim().toLowerCase();","  const normalize = Model.foodIdentityName;")
    start=h.index('  function catalog(state) {',h.index('const EstimateBatch ='))
    end=h.index('  // Called within one JournalStore.change',start)
    old=h[start:end]
    rep(old,'''  function catalog(state) {
    return new Map(Model.activeFoods(state).map(f=>[normalize(f.name),f]));
  }
  function exact(food,item){
    return !!food&&JSON.stringify(food.portion_units??[])===JSON.stringify(item.portion_units??[])&&foodKey(food.name,food.basis.amount,food.basis.unit,food.nutrients_per_basis,food.known_nutrient_subtotals)===itemKey(item);
  }
  function planFoods(index,foods) {
    const selected=new Map(),additions=[],conflicts=[],seen=new Map();
    for(const item of foods){
      const key=normalize(item.name),existing=index.get(key),prior=seen.get(key);
      if(prior){
        if(itemKey(prior)!==itemKey(item)||JSON.stringify(prior.portion_units??[])!==JSON.stringify(item.portion_units??[]))conflicts.push({name:item.name,batch:true,prior,item});
        continue;
      }
      seen.set(key,item);selected.set(key,existing);
      if(!existing)additions.push(item);
      else if(!exact(existing,item)&&!item.libraryMatch)conflicts.push({name:item.name,id:existing.food_id,item,food:existing});
    }
    return {selected,additions,conflicts,existing:selected.size-additions.length};
  }
  function applyChoices(state,plan,update){
    if(!update)return;
    for(const conflict of plan.conflicts){
      if(!conflict.id||!Model.nameUpdateSelected(update,conflict.id))continue;
      const item=conflict.item,food=Model.foodByName(state,item.name);
      if(!food||food.food_id!==conflict.id)throw Error('常吃食物已变化，请重新核对。');
      const changed=Model.editFood(state,{foodId:food.food_id,expected:Model.foodEditToken(state,food.food_id),
        name:food.name,amount:item.basisAmount,unit:item.unit,nutrients:item.nutrients,notes:item.note,...(item.portion_units?{portion_units:item.portion_units}:{})});
      plan.selected.set(normalize(item.name),changed);
    }
  }
''')
    rep('const plan = planFoods(catalog(state), draft.foods);','const plan = planFoods(catalog(state), draft.foods);\n    applyChoices(state,plan,draft.preferNewFoods);')
    rep('plan.selected.set(itemKey(plan.additions[i]), food)','plan.selected.set(normalize(plan.additions[i].name), food)')
    rep('const linked = plan.selected.get(itemKey(meal.items[i].estimate));\n        if (linked)', 'const linked = plan.selected.get(normalize(meal.items[i].estimate.name));\n        if (exact(linked,meal.items[i].estimate))')
    rep('return { catalog, planFoods, save };','return { catalog, planFoods, save, exact, applyChoices };')
    rep('const plan = EstimateBatch.planFoods(catalog, draft.foods.filter(item => !item.libraryMatch));','const plan = EstimateBatch.planFoods(catalog, draft.foods.filter(item => !item.libraryMatch));\n    EstimateBatch.applyChoices(state,plan,draft.preferNewFoods);')
    rep('if (linked) {\n            row.food_library_id', 'if (EstimateBatch.exact(linked,item)) {\n            row.food_library_id')
    # Per-food explicit choices; reset any choice if its candidate changes.
    rep("footer.append(count, save);","""const conflictBox=el('section','ei-group same-name-choices'), updateFoods=new Map();
    conflictBox.hidden=true;
    footer.append(count,save);""")
    rep("    body.append(host);\n    let source = null,", "    host.insertBefore(conflictBox,footer);body.append(host);\n    let source = null,")
    rep("      const parts = [];\n      if (meals)", """      const choices=new Map([...updateFoods].map(([id,value])=>[id,{signature:value.signature,checked:value.control.value==='update'}]));
      updateFoods.clear();conflictBox.replaceChildren();conflictBox.hidden=!plan.conflicts.length;
      const info=item=>item.basisAmount+' '+Model.unitLabel(item.unit)+' / '+(item.nutrients.energy_kcal??'未知')+' kcal';
      if(plan.conflicts.length)conflictBox.append(el('h3','ei-group-title','同名食物处理'),el('p','ei-hint','本次记餐仍保留各自的营养快照。批内同名只采用首次勾选的内容。'));
      for(const c of plan.conflicts){
        if(c.batch){conflictBox.append(el('p','ei-hint',c.name+'：首次 '+info(c.prior)+'；另一个 '+info(c.item)+'（不重复保存）'));continue;}
        const old=c.food.basis.amount+' '+Model.unitLabel(c.food.basis.unit)+' / '+(c.food.nutrients_per_basis.energy_kcal??'未知')+' kcal';
        const row=el('label','ei-field'),select=el('select');
        select.setAttribute('aria-label',c.name+' · 同名食物处理');select.dataset.foodConflict=c.id;
        select.append(new Option('保留已有（默认）','keep'),new Option('使用本次内容更新','update'));
        const signature=JSON.stringify([c.id,c.food,c.item.basisAmount,c.item.unit,c.item.nutrients,c.item.portion_units??[]]);
        if(choices.get(c.id)?.signature===signature&&choices.get(c.id)?.checked)select.value='update';
        row.append(el('span','ei-label',c.name+'：已有 '+old+'；本次 '+info(c.item)),select);
        conflictBox.append(row);updateFoods.set(c.id,{signature,control:select});
      }
      const parts = [];
      if (meals)""")
    rep('      preview.replaceChildren(); preview.hidden = footer.hidden = true;', '      updateFoods.clear();conflictBox.replaceChildren();conflictBox.hidden=true;\n      preview.replaceChildren(); preview.hidden = footer.hidden = true;')
    rep('foods: rows.filter(row => row.remember).map(row => row.item)\n        };','foods: rows.filter(row => row.remember).map(row => row.item),preferNewFoods:[...updateFoods].filter(([,v])=>v.control.value===\'update\').map(([id])=>id),reviewFoodTokens:new Map([...catalog.values()].map(f=>[f.food_id,JSON.stringify(f)]))\n        };')
    rep('          const result=LibraryMatch.save(s,draft);', """          if(draft.preferNewFoods.length){
            const reviewed=LibraryMatch.planFoods(catalog,draft.foods),current=LibraryMatch.planFoods(EstimateBatch.catalog(s),draft.foods);
            const chosen=c=>draft.preferNewFoods.includes(c.id);
            const before=JSON.stringify(reviewed.conflicts.filter(chosen).map(c=>[c.name,c.id,c.batch]));
            const after=JSON.stringify(current.conflicts.filter(chosen).map(c=>[c.name,c.id,c.batch]));
            if(before!==after||current.conflicts.filter(chosen).some(c=>draft.reviewFoodTokens.get(c.id)!==JSON.stringify(Model.foodByName(s,c.name))))throw Error('同名食物已变化，请关闭后重新核对。');
          }
          const result=LibraryMatch.save(s,draft);""")
    # Explicit conversion of duplicate manual create to existing edit.
    old="await persist(body,form.querySelector('[type=submit]'),s=>editing?Model.editFood(s,{...entry,foodId:original.food_id,expected}):Model.addFood(s,entry),editing?'常吃食物修改已保存':'常吃食物已保存');"
    rep(old,"""const collision=Model.foodByName(App.state,entry.name,editing?original.food_id:null);
        if(collision){
          if(editing)throw Error('「'+collision.name+'」已经存在，请保留原名或返回编辑该同名食物。');
          const token=Model.foodEditToken(App.state,collision.food_id);
          if(!await App.confirmDeletion({title:'已有同名食物「'+collision.name+'」',description:'默认保留已有内容；如确认更新，将用本次填写替换原条目信息，原 ID 和历史餐次不变。',label:'用本次内容更新'}))return;
          await persist(body,form.querySelector('[type=submit]'),s=>Model.editFood(s,{...entry,foodId:collision.food_id,expected:token}),'已更新已有常吃食物');
          return;
        }
        """+old)
    # Import confirmation displays conflict names and explicit opt-in.
    rep("        '<div id=\"import-groups-result\"", """        (preview.remappedFoodIds.length?'<p class="coverage-note">食物编号重分配：'+esc(preview.remappedFoodIds.map(x=>x.name+'（'+x.from+' → '+x.to+'）').join('、'))+'。同编号不同名称分别保存；文件中的食物分组与餐次引用随之调整。</p>':'')+
        (preview.nameConflicts.length?'<p class="coverage-note">同名食物：'+esc([...new Set(preview.nameConflicts.map(x=>x.name))].join('、'))+'。默认保留已有内容；批内新同名采用首个条目，同名异编号原资料归档，历史餐次不变。</p>':'')+
        (preview.nameConflicts.some(x=>x.idConflict)?'<p class="coverage-note">编号与名称交叉冲突：'+esc(preview.nameConflicts.filter(x=>x.idConflict).map(x=>x.id+'（'+x.previousName+' → '+x.name+'，已有 '+x.kept+'）').join('、'))+'。不会覆盖任一已有条目，请先在文件中核对编号。</p>':'')+
        preview.nameConflicts.filter((x,i,a)=>x.different&&!x.idConflict&&!x.batch&&a.findIndex(y=>y.kept===x.kept&&y.different&&!y.idConflict&&!y.batch)===i).map(x=>'<label class="import-group-choice"><span><strong>'+esc(x.name)+' · '+esc(x.kept)+'</strong><small>已有 '+esc(importFoodDescription(x.previous))+'；文件 '+esc(importFoodDescription(x.incoming))+'。原 ID 和历史餐次保留。</small><select data-import-food-conflict="'+esc(x.kept)+'" aria-label="'+esc(x.name)+' · 同名食物处理"><option value="keep">保留已有（默认）</option><option value="update">使用文件内容更新</option></select></span></label>').join('')+
        '<div id="import-groups-result\"""")
    rep("      const prefer=body.querySelector('#prefer-file-groups');","      const prefer=body.querySelector('#prefer-file-groups');\n      const preferFoods=[...body.querySelectorAll('[data-import-food-conflict]')];")
    rep("""      if(prefer)prefer.onchange=()=>{
        const result=prefer.checked?Model.importFiles(state(),docs,{preferFileGroups:true}):preview;
        body.querySelector('#import-groups-result').innerHTML=importGroupResult(result);
      };""","""      const chosenFoodIds=()=>preferFoods.filter(x=>x.value==='update').map(x=>x.dataset.importFoodConflict);
      const refreshPreview=()=>{
        const result=Model.importFiles(state(),docs,{preferFileGroups:!!prefer?.checked,preferFileFoods:chosenFoodIds()});
        body.querySelector('#import-groups-result').innerHTML=importGroupResult(result);
        const values=[result.added,result.updated,result.skipped,result.conflicts];
        body.querySelectorAll('.import-numbers b').forEach((node,i)=>node.textContent=fmt(values[i],0));
      };
      if(prefer)prefer.onchange=refreshPreview;
      preferFoods.forEach(x=>x.onchange=refreshPreview);""")
    rep("      const reviewedGrouping=preview.groupChanges.retained?Model.groupToken(state()):null;", "      const reviewedGrouping=preview.groupChanges.retained?Model.groupToken(state()):null;\n      const reviewedFoods=JSON.stringify(state().foodsDoc);")
    rep("        if(prefer)prefer.disabled=true;", "        if(prefer)prefer.disabled=true;preferFoods.forEach(x=>x.disabled=true);")
    rep("else{confirm.disabled=false;if(prefer)prefer.disabled=false;}", "else{confirm.disabled=false;if(prefer)prefer.disabled=false;preferFoods.forEach(x=>x.disabled=false);}")
    rep("  async function prepareImport(files){", '''  function importFoodDescription(f){return f?f.basis.amount+' '+Model.unitLabel(f.basis.unit)+' / '+(f.nutrients_per_basis.energy_kcal??'未知')+' kcal':'—';}
  async function prepareImport(files){''')
    rep('stats=Model.importFiles(local,docs,{preferFileGroups});', '''if(preferFoods.some(x=>x.value==='update')&&JSON.stringify(local.foodsDoc)!==reviewedFoods){reviewChanged=true;throw Error('本机食物刚刚变化，请重新核对导入预览。');}
          stats=Model.importFiles(local,docs,{preferFileGroups,preferFileFoods:preferFoods.filter(x=>x.value==='update').map(x=>x.dataset.importFoodConflict)});''')
    rep("</style>","""/* Name conflicts must scroll with the review, not overlay its content. */
.same-name-choices:not([hidden]){display:grid;gap:12px}
.same-name-choices select,[data-import-food-conflict]{display:block;width:100%;min-height:44px;border:1px solid var(--line);border-radius:10px;background:#fff;padding:8px 10px;color:inherit;font:inherit}
[data-import-food-conflict]{margin-top:8px}
</style>""")
    return h
