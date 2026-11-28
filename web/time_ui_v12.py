from pathlib import Path
ROOT=Path(__file__).resolve().parent

def enhance(h):
    def rep(old,new,count=1):
        nonlocal h
        if old not in h: raise ValueError('time ui v12: missing '+old[:120])
        h=h.replace(old,new,count)

    # All input and display paths use the same clock.
    rep("const at = Model.timeForDay(state, meal.day, meal.time);",
        "const timing = DietClock.fromDietSelection(state, meal.day, meal.time || DietClock.defaultMealTime(state,meal.day));", -1)
    rep("return { day: meal.day, label: meal.label.trim() || '未分类', at, items };",
        "return { ...timing, label: meal.label.trim() || '未分类', items };")
    rep("return {day:meal.day, label:meal.label.trim() || '未分类', at, items, original:meal.items};",
        "return {...timing, label:meal.label.trim() || '未分类', items, original:meal.items};")
    rep("const time = textInput('time', meal.time);",
        """const time = textInput('time', meal.time || DietClock.defaultMealTime(App.state,date.value));
    time.required=true;
    let explicitTime=Boolean(meal.time);
    time.addEventListener('input',()=>{explicitTime=true;updateHint();});
    date.addEventListener('input',()=>{
      if(!explicitTime && Model.validDay(date.value))time.value=DietClock.defaultMealTime(App.state,date.value);
      updateHint();
    });
    const hint=el('small','v12-time-hint');
    function updateHint(){hint.textContent=ShijiTimeUI.mealHint(App.state,time.value);}
    updateHint();""")
    rep("meta.append(field('饮食日', date), field('餐别', label), field('时间（选填）', time));",
        "const timeField=field('时间',time);timeField.append(hint);meta.append(field('饮食日', date), field('餐别', label), timeField);")
    rep("if (!Model.validDay(date.value)) { date.focus(); throw Error('请为这一餐选择有效的饮食日。'); }",
        """if (!Model.validDay(date.value)) { date.focus(); throw Error('请为这一餐选择有效的饮食日。'); }
        try{DietClock.fromDietSelection(App.state,date.value,time.value||DietClock.defaultMealTime(App.state,date.value));}
        catch(err){time.focus();throw err;}""")
    rep("const day = original?.diet_date || App.day, followsToday=App.followingToday;",
        "const day = original ? DietClock.effectiveDay(App.state,original) : App.day, followsToday=day===DietClock.today(App.state);")
    start=h.index("  function timeField(label, followsToday)")
    end=h.index("  function energyGrid",start)
    h=h[:start]+"""  function timeField(label, followsToday) {
    const time=DietClock.defaultMealTime(App.state,App.day);
    return '<label class="field ef-field"><span>'+label+'</span><input type="time" name="time" required aria-label="'+label+'" value="'+esc(time)+'" aria-describedby="default-time-hint"><small id="default-time-hint">'+ShijiTimeUI.mealHint(App.state,time)+'</small></label>';
  }
  function recordTime(state, day, followsToday, input) {
    return DietClock.fromDietSelection(state,day,input||DietClock.defaultMealTime(state,day));
  }
"""+h[end:]
    rep("    if(original)form.prepend(form.querySelector('.ef-cart'));",
        """    if(original)form.prepend(form.querySelector('.ef-cart'));
    else form.elements.time.addEventListener('input',()=>{form.querySelector('#default-time-hint').textContent=ShijiTimeUI.mealHint(App.state,form.elements.time.value);});""")
    rep("else await persist(body,form.querySelector('[type=submit]'),s=>Model.addMeal(s,{...recordTime(s,day,followsToday,d.time),label:d.label||'未分类',items,notes:d.notes.trim()}),'本餐已保存');",
        """else {
          recordTime(App.state,day,followsToday,d.time);
          await persist(body,form.querySelector('[type=submit]'),s=>Model.addMeal(s,{...recordTime(s,day,followsToday,d.time),label:d.label||'未分类',items,notes:d.notes.trim()}),'本餐已保存');
        }""")
    rep("const diary=App.page==='diary', current=ShijiDatePicker.localParts(App.state), day=diary?App.day:current.day, waist=type==='waist';",
        "const diary=App.page==='diary', current=DietClock.nowWall(App.state), historical=diary&&App.day!==DietClock.today(App.state), day=historical?App.day:current.day, waist=type==='waist';")
    rep("value=\"'+current.time+'\">'+(diary?'<small>沿用所选饮食日和换日规则。</small>':'<small>当前实际日期与时刻，可修改。</small>')",
        "value=\"'+(historical?'12:00':current.time)+'\"><small>填写实际测量的日期与时刻，可修改。</small>'")
    rep("填写实际测量的日期与时刻，可修改。</small>", "填写实际测量的日期与时刻，可修改。<span id=\"measurement-day-hint\" class=\"v12-measure-day-hint\"></span></small>")
    start=h.index("  function measure(type='weight')")
    end=h.index("  return {entry,editMeal,food,editFood,measure};",start)
    section=h[start:end]
    anchor="    const form=body.querySelector('form');"
    if section.count(anchor)!=1:raise ValueError('time ui measurement hint anchor')
    section=section.replace(anchor,anchor+"""
    function updateMeasureDay(){
      const hint=form.querySelector('#measurement-day-hint');
      try{
        if(!form.elements.time.value)throw Error('请选择有效的测量时间。');
        const timing=DietClock.fromWall(App.state,form.elements.day.value,form.elements.time.value);
        hint.textContent='归入 '+timing.day.slice(5).replace('-','月')+'日饮食日。';
      }catch(err){hint.textContent=err.message||'请选择有效的实际日期和时间。';}
    }
    form.elements.day.addEventListener('input',updateMeasureDay);
    form.elements.time.addEventListener('input',updateMeasureDay);
    updateMeasureDay();""")
    h=h[:start]+section+h[end:]
    # Above replaces the ternary including trailing expression, keeping concatenation valid.
    rep("...ShijiDatePicker.measurementTime(s,d.day,d.time,diary)", "...DietClock.fromWall(s,d.day,d.time)")
    rep("try{const d=data(form), value=amount(d.value,waist?'腰围：':'体重：');",
        """try{const d=data(form), value=amount(d.value,waist?'腰围：':'体重：');
        if(!d.time)throw Error('请选择有效的测量时间。');
        DietClock.fromWall(App.state,d.day,d.time);""")
    rep("const tz=esc(zone()==='Asia/Shanghai'?'北京时间':zone()),cut=esc(dateRule().day_cutoff||'04:00');", "const cut=esc(DietClock.cutoff(state()));")
    rep("<span>'+tz+' '+cut+' 换日</span>", "<button type=\"button\" class=\"v12-cutoff text-btn\" data-action=\"day-cutoff\" aria-label=\"设置换日时间\">次日 '+cut+' 换日 '+icon('chevron',14)+'</button>")
    rep("      case 'today':day=today();break;", "      case 'today':day=today();break;\n      case 'day-cutoff':followToday=followToday||day===today();ShijiTimeUI.openCutoff();return;")
    rep("case 'prev':day=shift(day,-1);break;", "case 'prev':day=shift(day,-1);followToday=day===today();break;")
    rep("case 'next':day=shift(day,1);break;", "case 'next':day=shift(day,1);followToday=day===today();break;")
    rep("const today=()=>Model.dietDay(state(),new Date());", "const today=()=>DietClock.today(state());")
    rep("get day(){return day;}", "get day(){return followToday?today():day;}")
    rep("const when=clock(r.occurred_at);", "const when=ShijiTimeUI.clockLabel(state(),r);")
    rep("hero(sums,meals.length)", "hero(sums,sums.standalone?sums.mealCount:meals.length)")
    rep("'+count+' 笔饮食</span>", "'+(count===null?'当日汇总':count+' 笔饮食')+'</span>")
    rep("empty('utensils','这一天还没有饮食记录','从常吃食物里选，或直接填这次吃的营养。')",
        "(sums.standalone?empty('utensils','仅保存了当日汇总','这份记录没有逐餐食物和用餐时间。'):empty('utensils','这一天还没有饮食记录','从常吃食物里选，或直接填这次吃的营养。'))")
    rep("Model.measurements(state(),type).filter(r=>r.diet_date===day)", "Model.measurements(state(),type).filter(r=>DietClock.effectiveDay(state(),r)===day)")
    rep("r=>r.diet_date<day && num(r[field])", "r=>DietClock.effectiveDay(state(),r)<day && num(r[field])")
    rep("last.diet_date.slice(5)", "DietClock.effectiveDay(state(),last).slice(5)")
    # App trend records remain immutable; resolve dates on every read.
    start=h.index("  function recordOrder(a,b)")
    end=h.index("  let offlineStatus=",start)
    section=h[start:end]
    import re
    section=re.sub(r'\b(r|a|b)\.diet_date',r'DietClock.effectiveDay(state(),\1)',section)
    section=re.sub(r'pts\[(0)\]\.diet_date',r'DietClock.effectiveDay(state(),pts[\1])',section)
    section=section.replace("pts.at(-1).diet_date","DietClock.effectiveDay(state(),pts.at(-1))")
    section=section.replace("clock(r.measured_at)","ShijiTimeUI.clockLabel(state(),r)")
    section=section.replace("return String(DietClock.effectiveDay(state(),a)||'').localeCompare(String(DietClock.effectiveDay(state(),b)||''))||String(a.measured_at||a.reported_at||'').localeCompare(String(b.measured_at||b.reported_at||''))||String(a.record_id||'').localeCompare(String(b.record_id||''));","return DietClock.compare(state(),a,b);")
    section=section.replace("const end=ShijiDatePicker.localParts(state()).day;const start=range", "const end=today();const start=range")
    h=h[:start]+section+h[end:]
    rep("const at=[record.diet_date||'日期未记',clock(record.occurred_at||record.measured_at)]", "const at=[DietClock.effectiveDay(state(),record)||'日期未记',ShijiTimeUI.clockLabel(state(),record)]")
    # Day and time labels now come from each record's wall clock.
    start=h.index("  const dateRule=()=>")
    end=h.index("  function shift(",start)
    h=h[:start]+h[end:]
    start=h.index("  function clock(at) {")
    end=h.index("  function toast(msg)",start)
    h=h[:start]+h[end:]
    # Calendar date picker uses actual date for measurement inputs, dietary date for log inputs.
    start=h.index("  function localParts(state,now=new Date())",h.index("const ShijiDatePicker"))
    end=h.index("  function smoothPath(points)",start)
    h=h[:start]+"""  function localParts(state,now=new Date()){return DietClock.nowWall(state,now);}
  function measurementTime(state,day,time){return DietClock.fromWall(state,day,time);}
  function recordedDays(state){return Model.recordedDays(state);}
"""+h[end:]
    rep("function today(){return localParts(App.state).day;}",
        "function today(){return ['choose-date','energy-start','energy-end'].includes(target?.id)||target?.closest('.ei-meal-meta,.ai-meta')?DietClock.today(App.state):localParts(App.state).day;}")
    rep("return energyPreset==='dates'?ShijiDatePicker.localParts(state()).day:today();","return today();")
    # Keep drafts open: refresh only when the visible day changes and no dialog is open.
    rep("""    setInterval(()=>{
      if(document.visibilityState!=='visible'||$('#sheet').open)return;
      const current=today(),period=$('.period-panel');
      if((followToday&&day!==current)||(period&&period.dataset.asOf!==energyReferenceDay()))render();
    },30000);""","""    let lastClockDay=today();
    function refreshClock(){
      if(document.visibilityState!=='visible'||document.querySelector('dialog[open]'))return;
      const current=today(),period=$('.period-panel');
      if(lastClockDay!==current||(followToday&&day!==current)||(period&&period.dataset.asOf!==energyReferenceDay())){
        lastClockDay=current;render();
      }
    }
    setInterval(refreshClock,30000);
    document.addEventListener('visibilitychange',refreshClock);
    window.addEventListener('focus',refreshClock);
    window.addEventListener('shiji-clock-change',refreshClock);""")
    rep("</style>", (ROOT/'time_ui_v12.css').read_text()+"\n</style>")
    rep("App.start().catch(error=>", (ROOT/'time_ui_v12.js').read_text()+"\nApp.start().catch(error=>")
    return h
