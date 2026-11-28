from pathlib import Path
ROOT=Path(__file__).resolve().parent

def enhance(h):
    def rep(old,new):
        nonlocal h
        if h.count(old)!=1:raise ValueError('trends v13 expected one anchor: '+old[:150])
        h=h.replace(old,new,1)
    def section(start,end,new):
        nonlocal h
        a=h.index(start);b=h.index(end,a);h=h[:a]+new+h[b:]

    rep("trendType='energy',range='month',syncing=", "trendType='energy',syncing=")
    rep("  let energyPreset='7';\n  const customPeriod={count:'7',start:null,end:null};", "  const activePeriod=()=>ShijiTrendPrefs.get(trendType);")
    rep("  function periodFields(end) {", "  function periodFields(end) {\n    const {preset:energyPreset}=activePeriod(),customPeriod=activePeriod();")
    rep("  function energyRequest(end) {", "  function energyRequest(end) {\n    const {preset:energyPreset}=activePeriod(),customPeriod=activePeriod();")
    rep("(key===energyPreset)", "(key===activePeriod().preset)")
    section("  function bindPeriod() {","  function trendMarkup()",'''  function bindPeriod() {
    const fields=$('#period-fields');
    if(!fields)return;
    const selector=$('.period-options');
    const refresh=()=>{$('#period-result').innerHTML=trendType==='energy'?periodOutput(today()):measurementOutput();};
    selector.onclick=e=>{
      const btn=e.target.closest('button[data-period]');
      if(!btn||btn.dataset.period===activePeriod().preset)return;
      const end=today();
      ShijiTrendPrefs.choose(trendType,btn.dataset.period,end,shift);
      fields.closest('.period-panel').dataset.asOf=end;
      for(const option of selector.querySelectorAll('button'))option.setAttribute('aria-pressed',String(option===btn));
      fields.innerHTML=periodFields(end);refresh();
    };
    function update(e) {
      const key={'energy-days':'count','energy-start':'start','energy-end':'end'}[e.target.id];
      if(!key)return;
      ShijiTrendPrefs.set(trendType,key,e.target.value);refresh();
    }
    fields.oninput=update;
    fields.onchange=update;
  }
''')
    rep("    const records=Model.measurements(state(),trendType).filter(r=>num(r[k]));",'''    const end=today();
    const options=energyPeriods.map(([key,label])=>'<button type="button" data-period="'+key+'" aria-pressed="'+(key===activePeriod().preset)+'">'+label+'</button>').join('');
    return head('身体趋势','',button(isW?'weight':'waist','记'+name,'plus','btn primary'))+
      '<div class="trend-filters">'+tabs+'</div><section class="panel period-panel v13-body-period" data-as-of="'+esc(end)+'" aria-label="测量统计时段">'+panelHead('统计时段')+'<div class="period-options" role="group" aria-label="统计时段">'+options+'</div><div id="period-fields">'+periodFields(end)+'</div></section><div id="period-result" class="v13-measure-result" aria-live="polite">'+measurementOutput()+'</div>';
  }
  function measurementOutput(){
    const isW=trendType==='weight',k=isW?'weight_kg':'waist_cm',u=isW?'kg':'cm',name=isW?'体重':'腰围';
    const records=Model.measurements(state(),trendType).filter(r=>num(r[k]));''')
    rep("    const undated=range==='all'?records", "    const range=activePeriod().preset;\n    const undated=range==='all'?records")
    a=h.index("    const end=today();const start=range===")
    b=h.index("    const list=",a)
    h=h[:a]+'''    let bounds;
    try{bounds=range==='all'?null:Model.periodEnergy(state(),energyRequest(today()),today());}
    catch(err){return '<p class="panel period-error">'+esc(err.message||'请检查所选时段。')+'</p>';}
    const vals=all.filter(r=>!bounds||(DietClock.effectiveDay(state(),r)>=bounds.start&&DietClock.effectiveDay(state(),r)<=bounds.end));
'''+h[b:]
    a=h.index("    return head('身体趋势','',button",h.index('  function measurementOutput(){'))
    b=h.index("      '<div class=\"trend-layout\">",a)
    h=h[:a]+"    return\n"+h[b:]
    h=h.replace("    return\n      '<div class=\"trend-layout\">","    return '<div class=\"trend-layout\">",1)
    rep("      case 'range-7':range=7;break;\n      case 'range-14':range=14;break;\n      case 'range-30':range='month';break;\n      case 'range-all':range='all';break;","")
    rep("if(page==='trend'&&trendType==='energy')bindPeriod();","if(page==='trend')bindPeriod();")
    section("  function renderTime(host){","  function updateConfirm()",'''  let timeWheel;
  function renderTime(host){
    timeWheel=ShijiTimeWheel.mount(host,draft||localParts(App.state).time,value=>{draft=value;updateConfirm();});
  }
''')
    rep("      const node=target,chosen=draft;", "      if(target.type==='time')draft=timeWheel.flush();\n      const node=target,chosen=draft;")
    rep("document.activeElement?.blur();dialog.showModal();cancel.focus({preventScroll:true});", "document.activeElement?.blur();dialog.showModal();if(!isDate)timeWheel.set(draft||current);cancel.focus({preventScroll:true});")
    section("  function openCutoff(){","  return {defaultMealTime,clockLabel,mealHint,openCutoff};",'''  function openCutoff(){
    const host=App.modal('换日时间');
    host.innerHTML='<form class="ef-form v12-cutoff-form"><div class="v13-cutoff-wheel" role="group" aria-label="次日换日时间"></div><p class="ef-hint v12-cutoff-expl" aria-live="polite"></p><div class="sp-actions v12-cutoff-actions"><button type="button" class="btn secondary" data-cancel>取消</button><button type="button" class="sp-jump" data-now>现在</button><button type="submit" class="btn primary">确认</button></div></form>';
    const form=host.querySelector('form');
    function refresh(cutoff){
      const rule=cutoff==='00:00'?'从午夜起，当天的记录都归当天。':'早于 '+cutoff+' 的餐食和测量归入前一天。';
      form.querySelector('.v12-cutoff-expl').textContent=rule+' 已有记录会按新规则显示，原来的日期和钟点会保留。';
    }
    const wheel=ShijiTimeWheel.mount(form.querySelector('.v13-cutoff-wheel'),DietClock.cutoff(App.state),refresh,['换日小时','换日分钟']);
    refresh(wheel.get());
    form.querySelector('[data-cancel]').onclick=()=>App.closeModal();
    form.querySelector('[data-now]').onclick=()=>wheel.set(DietClock.nowWall(App.state).time);
    form.onsubmit=async e=>{
      e.preventDefault();const b=form.querySelector('[type=submit]');if(b.disabled)return;
      const cutoff=wheel.flush();b.disabled=true;
      const ok=await App.mutate(s=>DietClock.setCutoff(s,cutoff),'换日时间已保存');
      if(ok)App.closeModal();else b.disabled=false;
    };
  }
''')
    rep("</style>",(ROOT/'trends_v13.css').read_text()+"\n</style>")
    rep("App.start().catch(error=>",(ROOT/'trends_v13.js').read_text()+"\nApp.start().catch(error=>")
    return h
