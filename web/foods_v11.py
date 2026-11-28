"""Compact food library controls, long-press gestures and batch selection."""
from pathlib import Path
ROOT = Path(__file__).resolve().parent

def enhance(h):
    def rep(old,new):
        nonlocal h
        assert h.count(old)==1, old[:140]
        h=h.replace(old,new,1)
    def block(start,end,new):
        old=h[h.index(start):h.index(end,h.index(start))]
        rep(old,new)
    rep(' list="ef-unit-options"', '')
    rep('<datalist id="ef-unit-options"><option value="g"><option value="mL"><option value="份"><option value="个"><option value="杯"><option value="片"><option value="勺"></datalist>','')
    rep("    const initial=data(form);\n    const updateBasis=", """    if(editing&&!JournalStore.readonly){
      const remove=document.createElement('button');
      remove.type='button';remove.className='btn secondary danger';remove.textContent='删除常吃食物';
      remove.onclick=async()=>{if(await App.clearData({kind:'food',id:original.food_id}))App.closeModal();};
      form.append(remove);
    }
    const initial=data(form);
    const updateBasis=""")
    # Existing custom confirmation is reused; indicate whether it succeeded.
    rep("        return;\n      }\n      if(!changedState)return;\n      reviewedState=changedState;", "        return true;\n      }\n      if(!changedState)return false;\n      reviewedState=changedState;")
    rep("return {start,render,mutate,modal,closeModal,confirmDeletion,toast,icon,fmt,unit,esc,", "return {start,render,mutate,modal,closeModal,confirmDeletion,clearData,toast,icon,fmt,unit,esc,")
    rep("  const expandedFoodGroups=new Set(), collapsedSearchGroups=new Set();","""  const expandedFoodGroups=new Set(), collapsedSearchGroups=new Set();
  let foodSelecting=false;
  const selectedFoods=new Set(),selectedEmptyGroups=new Set();
  function resetFoodSelection(){foodSelecting=false;selectedFoods.clear();selectedEmptyGroups.clear();}
  function groupSelection(group){
    if(!group.foods.length)return selectedEmptyGroups.has(group.id)?'true':'false';
    const count=group.foods.filter(f=>selectedFoods.has(f.food_id)).length;
    return count===group.foods.length?'true':count?'mixed':'false';
  }
  function selectedGroups(){return Model.foodTree(state()).filter(n=>n.type==='group'&&groupSelection(n)==='true');}
  function selectionCheck(kind,id,name,value){
    if(!foodSelecting)return '';
    return '<button type="button" role="checkbox" class="food-select-check" data-select-kind="'+kind+'" data-select-id="'+esc(id)+'" aria-label="选择 '+esc(name)+'" aria-checked="'+value+'"><span aria-hidden="true">'+(value==='true'?'✓':value==='mixed'?'−':'')+'</span></button>';
  }
  function selectionBar(){
    return foodSelecting?'<div class="food-selection-bar"><span role="status">已选 '+selectedFoods.size+' 种食物 · '+selectedGroups().length+' 个分组</span><button type="button" class="btn secondary" id="food-selection-cancel">取消</button><button type="button" class="btn danger" id="food-selection-delete"'+(!selectedFoods.size&&!selectedGroups().length?' disabled':'')+'>删除选中卡片</button></div>':'';
  }
  async function deleteFoodSelection(ids,groups,close=false){
    if(syncing||JournalStore.readonly)return;
    const groupToken=Model.groupToken(state());
    const unique=[...new Set(ids)];
    const plans=unique.map(id=>({id,token:Model.deletionPlan(state(),{kind:'food',id}).token}));
    const groupIds=[...new Set(groups)];
    if(!plans.length&&!groupIds.length)return;
    if(!await confirmDeletion({title:close?'删除分组及组内食物？':'删除所选食物与分组？',description:'将从常吃食物库中删除所选内容，历史饮食记录及营养快照不受影响。',counts:[['食物',plans.length],['分组',groupIds.length]],note:'请确认范围。删除后无法撤销。',label:'确认删除'}))return;
    const ok=await mutate(s=>{
      if(groupToken!==Model.groupToken(s))throw Error('食物分组或排序已变化，请重新选择。');
      for(const p of plans)if(Model.deletionPlan(s,{kind:'food',id:p.id}).token!==p.token)throw Error('食物已变化，请重新选择。');
      for(const p of plans)Model.applyDeletion(s,{kind:'food',id:p.id},Model.deletionPlan(s,{kind:'food',id:p.id}).token);
      for(const id of groupIds)Model.removeGroup(s,id,Model.groupToken(s));
    },'已删除所选内容，历史记录已保留');
    if(ok){for(const id of groupIds){expandedFoodGroups.delete(id);collapsedSearchGroups.delete(id);}resetFoodSelection();if(close)closeModal();render();}
  }
  function manageGroup(id){
    if(syncing||JournalStore.readonly||foodSelecting)return;
    const group=Model.foodTree(state()).find(n=>n.type==='group'&&n.id===id);if(!group)return;
    const body=modal('管理分组 · '+group.name,'共 '+group.foods.length+' 种食物');
    body.innerHTML='<div class="food-group-management"><button type="button" class="btn secondary" data-gmanage="rename">重命名分组</button><button type="button" class="btn secondary" data-gmanage="dissolve">解散分组（保留食物）</button><button type="button" class="btn danger" data-gmanage="delete">删除分组及组内食物</button></div>';
    body.querySelector('[data-gmanage="rename"]').onclick=()=>editGroupName(id);
    body.querySelector('[data-gmanage="dissolve"]').onclick=async()=>{if(await dissolveGroup(id))closeModal();};
    body.querySelector('[data-gmanage="delete"]').onclick=()=>{const current=Model.foodTree(state()).find(n=>n.type==='group'&&n.id===id);if(current)deleteFoodSelection(current.foods.map(f=>f.food_id),[id],true);};
  }""")
    block('  function nodeMoveTools(', '  function nodeAttrs(', """  function nodeMoveTools(node,index,listing,grouped=false){
    if(foodSelecting||(!manualFoodOrder()&&(node.type!=='food'||!grouped)))return '';
    const name=esc(node.type==='group'?node.name:node.food.name),disabled=JournalStore.readonly?' disabled':'';
    return '<button type="button" class="food-drag-handle" data-food-drag aria-label="长按拖动 '+name+'" title="长按拖动"'+disabled+'><span aria-hidden="true">⠿</span></button>';
  }
""")
    block('  function foodTile(', '  function dropSlot(', """  function foodTile(node,index,listing,groupId=null,grouped=false) {
    const f=node.food,basis=f.basis||{},n=f.nutrients_per_basis||{},name=esc(f.name);
    const disabled=JournalStore.readonly?' disabled':'';
    return '<div class="food-card" data-food-card="'+esc(f.food_id)+'"'+nodeAttrs(node,groupId)+'>'+selectionCheck('food',f.food_id,f.name,String(selectedFoods.has(f.food_id)))+'<button type="button" class="food-tile" data-edit-food="'+esc(f.food_id)+'"'+disabled+'><span class="food-stamp">'+icon('food',22)+'</span><span class="food-lines"><strong>'+name+'</strong><small>每 '+esc(amountText(basis.amount,basis.unit))+(num(n.energy_kcal)?' · '+fmt(n.energy_kcal,1)+' kcal':'')+(f.is_estimate?' · 估算':'')+'</small></span></button>'+nodeMoveTools(node,index,listing,grouped)+'</div>';
  }
""")
    rep("if(JournalStore.readonly||(!manualFoodOrder()", "if(foodSelecting||JournalStore.readonly||(!manualFoodOrder()")
    block('  function groupTile(', '  function foodRows(', """  function groupTile(group,index,listing) {
    const id=group.id,open=groupIsOpen(id),name=esc(group.name),members=group.visibleFoods.map(foodNode);
    const count=searchActive()?members.length+' / '+group.foods.length+' 种':group.foods.length+' 种';
    return '<section class="food-group"'+nodeAttrs(group,null)+'><div class="food-group-head" data-drop-label="移入此组 · '+name+'">'+selectionCheck('group',id,group.name,groupSelection(group))+'<button type="button" class="food-group-toggle" data-toggle-food-group="'+esc(id)+'" aria-expanded="'+open+'" title="长按或按 Shift+F10 管理分组"><span class="food-group-icon">'+icon(open?'down':'chevron',17)+icon('book',20)+'</span><span><strong>'+name+'</strong><small>'+count+'</small></span></button>'+nodeMoveTools(group,index,listing)+'</div>'+
      (open?'<div class="food-group-members">'+members.map((node,i)=>'<div>'+dropSlot(id,nodeRef(node),'排在「'+node.food.name+'」前')+foodTile(node,i,members,id,true)+'</div>').join('')+(members.length?'':'<p class="food-group-empty">'+(searchActive()?'没有匹配的组内食物。':'组内暂无食物，可拖入或编辑食物的分组。')+'</p>')+dropSlot(id,null,'放在组内末尾','tail')+'</div>':'')+'</section>';
  }
""")
    block('  function foodSortHint(', '  function foodsMarkup(', """  function foodSortHint(){return foodSelecting?'勾选食物或整个分组。':manualFoodOrder()?'长按右侧手柄拖动；长按分组名称管理。':hasFoodGroups()?'长按手柄移动分组；切回自定义可调整顺序。':'切回自定义即可恢复自己的顺序。';}
""")
    rep("+'</select><button type=\"button\" id=\"new-food-group\"","+'</select><button type=\"button\" id=\"food-selection-toggle\" class=\"btn secondary\"'+(JournalStore.readonly||foodSelecting?' disabled':'')+'>多选</button><button type=\"button\" id=\"new-food-group\"")
    rep("+'</small></div><div id=\"food-rows\">'+foodRows()+'</div>';","+'</small></div><div id=\"food-rows\">'+foodRows()+'</div><div id=\"food-selection-area\">'+selectionBar()+'</div>';")
    rep("if(await mutate(s=>Model.removeGroup(s,id,expected),'已解散分组，食物已保留')){expandedFoodGroups.delete(id);collapsedSearchGroups.delete(id);}","if(await mutate(s=>Model.removeGroup(s,id,expected),'已解散分组，食物已保留')){expandedFoodGroups.delete(id);collapsedSearchGroups.delete(id);return true;}")
    rep("    if(page!==next){pendingImport=null;window.scrollTo(0,0);}","    if(page!==next){pendingImport=null;resetFoodSelection();window.scrollTo(0,0);}")
    block('    function step(card,delta,focus){', '    sort.onchange=async()=>{', '')
    block('    rows.onclick=e=>{','    function mark(){', (ROOT/'foods_v11_bind.js').read_text().split('// MARK\n')[0])
    rep("      // Card-to-card movement stays available, but group headers are never\n      // ambiguous targets: only their physically separate drop slots accept a drop.","""      // Header and gap are different hit regions. Only a hovered eligible header gets the inside overlay.
      const header=element?.closest('.food-group-head');
      if(!target&&header&&rows.contains(header)&&drag.ref.type==='food'){
        const groupId=header.closest('[data-order-node]').dataset.orderNode;
        if(groupId!==parentOf(drag.card)){
          target=header;destination={groupId,before:null};
        }
      }""")
    block('    function cleanup(){\n      if(frame!==null)', '  function recordOrder(', (ROOT/'foods_v11_bind.js').read_text().split('// MARK\n')[1])
    rep('</style>','\n'+(ROOT/'foods_v11.css').read_text()+'\n</style>')
    return h
