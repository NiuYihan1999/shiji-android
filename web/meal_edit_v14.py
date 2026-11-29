"""Android 1.4 meal edit metadata; preserve unedited civil clocks."""
from pathlib import Path

ROOT = Path(__file__).resolve().parent

def enhance(h):
    def rep(old,new):
        nonlocal h
        if h.count(old)!=1:
            raise ValueError(f'meal edit v14 expected one anchor: {old[:150]!r}')
        h=h.replace(old,new,1)

    # Explicit edits use the recorded timezone where known, not a new device
    # timezone after travel. No metadata changes means no clock conversion.
    rep("  return {cutoff,setCutoff,today,wall,effectiveDay,nowWall,fromDietSelection,fromWall,",
        """  function editedMealWall(s,previous,day,time){
    need(validDay(day),'请选择有效的所属饮食日');
    need(time===''||time===null||validTime(time),'请选择有效的实际时间');
    if(!time)return {day,at:null,wall:{day,time:null,timezone:null}};
    const old=wall(s,previous), civilDay=time<cutoff(s)?shift(day,1):day;
    // Date-only records have no source clock; a newly supplied clock is
    // entered in the current zone. Unknown legacy zones remain unknown.
    const timezone=old.time?old.timezone:deviceZone();
    let at=null;
    if(validZone(timezone)){
      at=instantForWall(civilDay,time,timezone);
      need(at!==null,'记录时区没有这个时间，请改选时间');
    }else if(typeof timezone==='string'&&/^(Z|[+-]\\d{2}:?\\d{2})$/i.test(timezone)){
      const ms=Date.parse(civilDay+'T'+time+':00'+timezone);
      if(Number.isFinite(ms))at=new Date(ms).toISOString();
    }
    return {day,at,wall:{day:civilDay,time,timezone}};
  }
  return {editedMealWall,cutoff,setCutoff,today,wall,effectiveDay,nowWall,fromDietSelection,fromWall,""")

    rep("  function editMeal(s,{recordId,expected,items}){",
        "  function editMeal(s,{recordId,expected,items,label,day,time,expectedCutoff}){")
    # A source-free legacy cache was suppressed by its original meal fact.
    # Keep that original date recognizable even when this meal is moved.
    rep("ids.add(r.record_id);if(validDay(r.diet_date))days.add(r.diet_date);",
        "ids.add(r.record_id);if(validDay(r.diet_date))days.add(r.diet_date);for(const day of Array.isArray(r.prior_diet_dates)?r.prior_diet_dates:[])if(validDay(day))days.add(day);")
    rep("    if(same(foods,previous.foods))return previous;\n    const nextRevision=rev(previous,'meal')+1;",
        """    const metadata={},oldDay=DietClock.effectiveDay(s,previous),oldWall=DietClock.wall(s,previous);
    if(label!==undefined){
      need(typeof label==='string','用餐分类无效');
      const nextLabel=displayMealLabel(label);
      if(nextLabel!==displayMealLabel(previous.meal_label))metadata.meal_label=nextLabel;
    }
    const nextDay=day===undefined?oldDay:day,nextTime=time===undefined?oldWall.time:time||null;
    if(nextDay!==oldDay||nextTime!==oldWall.time){
      need(expectedCutoff===undefined||expectedCutoff===DietClock.cutoff(s),'换日时间已变化，请关闭编辑窗口后重新打开。');
      const timing=DietClock.editedMealWall(s,previous,nextDay,nextTime);
      const recorded=recordTime(s,timing.day,timing.at,timing.wall,'user');
      Object.assign(metadata,{diet_date:recorded.day,occurred_at:recorded.time},recorded.details);
      if(previous.diet_date!==recorded.day&&validDay(previous.diet_date))
        metadata.prior_diet_dates=[...new Set([...(Array.isArray(previous.prior_diet_dates)?previous.prior_diet_dates:[]).filter(validDay),previous.diet_date])];
    }
    const foodChanged=!same(foods,previous.foods);
    if(!foodChanged&&!Object.keys(metadata).length)return previous;
    const nextRevision=rev(previous,'meal')+1;""")
    rep("""    const next={...clone(previous),revision:nextRevision,foods,...editedMealTotals(previous,foods,retained,added),updated_at:stamp(),
      energy_estimate_range_kcal:rangeAfterEdit(previous,foods,retained)};
    if(own(next,'energy_kj'))next.energy_kj=num(next.totals.energy_kcal)?next.totals.energy_kcal*4.184:null;
    replaceLatest(s.logDoc.records,previous,next);
    updateDay(s,DietClock.effectiveDay(s,next));syncState(s);return next;""",
        """    const next={...clone(previous),...metadata,revision:nextRevision,updated_at:stamp()};
    if(foodChanged){
      Object.assign(next,{foods,...editedMealTotals(previous,foods,retained,added),
        energy_estimate_range_kcal:rangeAfterEdit(previous,foods,retained)});
      if(own(next,'energy_kj'))next.energy_kj=num(next.totals.energy_kcal)?next.totals.energy_kcal*4.184:null;
    }
    replaceLatest(s.logDoc.records,previous,next);
    const effective=DietClock.effectiveDay(s,next);
    if(oldDay!==effective)updateDay(s,oldDay);
    if(foodChanged||oldDay!==effective)updateDay(s,effective);
    syncState(s);return next;""")
    rep("    const body = App.modal(original?'编辑本餐':'记录饮食', day + ' · '+(original?(displayMealLabel(original.meal_label)):'记录实际摄入'));",
        """    const originalWall=original?DietClock.wall(App.state,original):null;
    const originalLabel=original?displayMealLabel(original.meal_label):null;
    const editCutoff=original?DietClock.cutoff(App.state):null;
    const body = App.modal(original?'编辑本餐':'记录饮食', original?'修改餐次信息及菜品':day+' · 记录实际摄入');""")
    rep("    body.innerHTML = '<form class=\"ef-form\" novalidate>'+(original?'<div class=\"ef-hint\">可从食物库补菜，或手动填写菜品的营养。</div>':'<div class=\"ef-meal-meta ef-grid2\">'+",
        """    body.innerHTML = '<form class="ef-form" novalidate>'+(original?
      '<section class="ef-meal-edit-meta"><div class="ef-grid2">'+
      '<label class="field ef-field"><span>用餐分类</span><select name="label" aria-label="用餐分类">'+
      [...new Set(['用餐','早餐','午餐','晚餐','加餐','夜宵',originalLabel])].map(label=>'<option value="'+esc(label)+'">'+esc(label)+'</option>').join('')+
      '</select></label><label class="field ef-field"><span>所属饮食日</span><input type="date" name="editDay" aria-label="所属饮食日" required value="'+esc(day||'')+'"></label>'+
      '<div class="ef-edit-time-row"><label class="field ef-field"><span>实际时间 <small>选填</small></span><input type="time" name="editTime" aria-label="实际时间" value="'+esc(originalWall.time||'')+'" aria-describedby="edit-meal-time-hint"></label><button type="button" class="text-btn" id="clear-edit-time">移除已填时间</button></div>'+
      '</div><p class="ef-hint" id="edit-meal-time-hint" aria-live="polite"></p></section>':'<div class="ef-meal-meta ef-grid2">'+""")
    rep("    if(original)form.prepend(form.querySelector('.ef-cart'));",
        """    if(original){
      const meta=form.querySelector('.ef-meal-edit-meta');
      meta.after(form.querySelector('.ef-cart'));
      form.elements.label.value=originalLabel;
      function editTimeHint(){
        const d=form.elements.editDay.value,t=form.elements.editTime.value,cut=DietClock.cutoff(App.state);
        const hint=!t?'时间未指定；仅保留所属饮食日，不推定钟点。':
          (t<cut?'实际为所选饮食日的次日 '+t+'（早于 '+cut+'）。':'实际为所选饮食日当天 '+t+'（换日 '+cut+'）。');
        meta.querySelector('#edit-meal-time-hint').textContent=(d?d+' · ':'')+hint;
        meta.querySelector('#clear-edit-time').hidden=!t;
      }
      meta.addEventListener('input',editTimeHint);
      meta.querySelector('#clear-edit-time').onclick=()=>{
        form.elements.editTime.value='';
        form.elements.editTime.dispatchEvent(new Event('input',{bubbles:true}));
      };
      editTimeHint();
    }""")
    rep("if(original)await persist(body,form.querySelector('[type=submit]'),s=>Model.editMeal(s,{recordId:original.record_id,expected,items}),",
        """if(original){
          if(!Model.validDay(d.editDay))throw Error('请选择有效的所属饮食日');
          const metadata={expectedCutoff:editCutoff};
          if(d.label!==originalLabel)metadata.label=d.label;
          if(d.editDay!==day)metadata.day=d.editDay;
          if((d.editTime||null)!==originalWall.time)metadata.time=d.editTime;
          await persist(body,form.querySelector('[type=submit]'),s=>Model.editMeal(s,{recordId:original.record_id,expected,items,...metadata}),""")
    rep("plan:saved=>Model.mealDeletionUndo(original,saved,items)});\n        else {",
        "plan:saved=>Model.mealDeletionUndo(original,saved,items)});\n        }else {")
    # Reuse the existing wheel/calendar; its Today shortcut is dietary,
    # unlike measurement dates which are actual civil dates.
    rep("target?.closest('.ei-meal-meta,.ai-meta')",
        "target?.closest('.ei-meal-meta,.ai-meta,.ef-meal-edit-meta')")
    rep('</style>',(ROOT/'meal_edit_v14.css').read_text(encoding='utf-8')+'\n</style>')
    return h
