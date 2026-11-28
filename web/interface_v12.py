"""Food-library interaction and accessibility polish, applied after time enhancements."""
from pathlib import Path
ROOT=Path(__file__).resolve().parent

def enhance(h):
    def rep(old,new):
        nonlocal h
        if h.count(old)!=1:
            raise ValueError('interface v12 expected one occurrence: '+old[:130])
        h=h.replace(old,new,1)

    # Canonicalize newly entered labels; preserve legacy imported record contents
    # (especially revisions and conflict comparisons). Presentation maps legacy values.
    h=h.replace('未分类','用餐')
    rep("meal.label === '用餐' ? '' : meal.label", "(/^(未分类|用餐)$/.test(meal.label) ? '' : meal.label)")
    rep("label:optionalText(meal.label,mealPath+'.label','用餐')", "label:displayMealLabel(optionalText(meal.label,mealPath+'.label','用餐'))")
    rep("meal_label:label,foods", "meal_label:displayMealLabel(label),foods")
    h=h.replace("original.meal_label||'饮食记录'", "displayMealLabel(original.meal_label)")
    h=h.replace("r.meal_label||'饮食记录'", "displayMealLabel(r.meal_label)")
    h=h.replace("meal.meal_label,meal.occurred_at", "displayMealLabel(meal.meal_label),meal.occurred_at")
    rep('App.start().catch(error=>{', """function displayMealLabel(value){
  const label=typeof value==='string'?value.trim():'';
  return !label||label==='未分类'?'用餐':label;
}
App.start().catch(error=>{""")
    # Keep the meal time visibly independent of arbitrarily long names.
    rep("+(when?'<small>'+esc(when)+'</small>':'')+'</strong><span>'+esc(sub)+'</span></span><span class=\"meal-energy\">",
        "+'</strong><span>'+esc(sub)+'</span></span><span class=\"meal-when\">'+esc(when||'')+'</span><span class=\"meal-energy\">")

    # Split search/sort/actions into independent rows, in the requested order.
    start=h.index("    return head('常吃食物库'")
    end=h.index('\n  }', start)
    old=h[start:end]
    new="""    return head('常吃食物库','共 '+Model.activeFoods(state()).length+' 种食物 · '+groupCount+' 个分组',button('food','新增常吃食物','plus','btn primary'))+
      '<div class="food-search-tools"><div class="search-field">'+icon('search',19)+'<input id="food-search" type="search" value="'+esc(query)+'" placeholder="搜索中文 / 拼音 / 首字母" aria-label="搜索食物名、品牌、别名或分组（中文、拼音、首字母）" autocomplete="off"></div></div>'+
      '<div class="food-sort-tools"><label for="food-sort">排序方式</label><select id="food-sort"'+(JournalStore.readonly?' disabled':'')+'>'+sorts.map(([id,label])=>'<option value="'+id+'"'+(mode===id?' selected':'')+'>'+label+'</option>').join('')+'</select></div>'+
      '<div class="food-library-actions"><button type="button" id="new-food-group" class="btn secondary"'+(JournalStore.readonly||foodSelecting?' disabled':'')+'>'+icon('plus',16)+'新增分组</button>'+button('paste','粘贴录入','clipboard','btn secondary')+'<button type="button" id="food-selection-toggle" class="btn secondary"'+(JournalStore.readonly||foodSelecting?' disabled':'')+'>多选</button></div>'+
      '<small id="food-sort-hint">'+foodSortHint()+'</small><div id="food-rows">'+foodRows()+'</div><div id="food-selection-area">'+selectionBar()+'</div>';"""
    rep(old,new)
    rep("+(value==='true'?'✓':value==='mixed'?'−':'')+", "+''+")
    # Replace glyphs with fixed-size drawn marks; their position is independent
    # of fonts, device text metrics and checkbox semantics.
    rep("const disabled=JournalStore.readonly?' disabled':'';\n    return '<div class=\"food-card\"", "const disabled=JournalStore.readonly||foodSelecting?' disabled':'';\n    return '<div class=\"food-card\"")
    rep("    if(syncing||JournalStore.readonly)return;\n    const group=id&&", "    if(syncing||JournalStore.readonly||foodSelecting)return;\n    const group=id&&")
    rep("    $('#new-food-group').onclick=()=>editGroupName();", "    $('#new-food-group').onclick=()=>{if(!foodSelecting)editGroupName();};")
    rep("    const redraw=()=>{", """    function applySelectionLocks(){
      const locked=foodSelecting||JournalStore.readonly;
      const main=$('#main');
      main.classList.toggle('food-selecting',foodSelecting);
      for(const el of main.querySelectorAll('[data-action],#new-food-group,#food-selection-toggle')){
        el.disabled=locked;
      }
      for(const el of rows.querySelectorAll('[data-edit-food]'))el.disabled=locked;
    }
    const redraw=()=>{""")
    rep("      $('#food-selection-toggle').disabled=foodSelecting||JournalStore.readonly;", "      applySelectionLocks();")
    # Search replaces rows independently of redraw; maintain empty-state locks.
    rep("rows.innerHTML=foodRows();$('#food-sort-hint').textContent=foodSortHint();", "rows.innerHTML=foodRows();applySelectionLocks();$('#food-sort-hint').textContent=foodSortHint();")
    rep("  function act(code){", "  function act(code){\n    if(page==='foods'&&foodSelecting)return;")
    rep("      if(b.dataset.clear){", """      if(page==='foods'&&foodSelecting&&!b.dataset.nav){e.preventDefault();return;}
      if(b.dataset.clear){""")
    # A stale mode class must not affect other pages.
    rep("    if(page==='foods')bindFoodOrder();", "    if(page==='foods')bindFoodOrder();else $('#main').classList.remove('food-selecting');")
    # Green visible focus, no outward offset; explicit failure states remain red.
    h=h.replace('outline:3px solid #d27c55;outline-offset:3px','outline:2px solid var(--green);outline-offset:-2px')
    rep('</style>',(ROOT/'interface_v12.css').read_text()+'\n</style>')
    return h
