from pathlib import Path
ROOT=Path(__file__).resolve().parent

def enhance(h):
    def replace(old,new):
        nonlocal h
        if old not in h: raise ValueError('diary v11 patch missing: '+old[:100])
        h=h.replace(old,new,1)
    replace("['all','从开始到当前'],['7','7日内'],['14','14日内'],['month','1个月内']", "['all','全部日期'],['7','近7日'],['14','近14日'],['month','近1个月']")
    replace("const day=App.day, followsToday=App.followingToday, waist=type==='waist';", "const diary=App.page==='diary', current=ShijiDatePicker.localParts(App.state), day=diary?App.day:current.day, waist=type==='waist';")
    replace("day+' · 记录实际测量值'", "'记录实际测量值（选填）'")
    replace("timeField('测量时间',followsToday)+noteField()+error", """'<label class="field ef-field"><span>日期</span><input type="date" name="day" aria-label="测量日期" required value="'+day+'"></label>'+
      '<label class="field ef-field"><span>测量时间</span><input type="time" name="time" aria-label="测量时间" required value="'+current.time+'">'+(diary?'<small>沿用所选饮食日和换日规则。</small>':'<small>当前实际日期与时刻，可修改。</small>')+'</label>'+noteField()+error""")
    replace("e.preventDefault();clearError(body);\n      try{const d=data(form), value=amount(d.value,waist?", "e.preventDefault();if(form.querySelector('[type=submit]').disabled)return;clearError(body);\n      try{const d=data(form), value=amount(d.value,waist?")
    replace("...recordTime(s,day,followsToday,d.time),type:waist?", "...ShijiDatePicker.measurementTime(s,d.day,d.time,diary),type:waist?")
    replace("get followingToday(){return followToday;}","get followingToday(){return followToday;},get page(){return page;}")
    replace("date.onclick=()=>{try{if(date.showPicker)date.showPicker();}catch(_){}};", "")
    old=h[h.index("    function box(t,value,u,ico,label,count) {"):h.index("    return '<section class=\"panel body-panel",h.index("    function box(t,value,u,ico,label,count) {"))]
    replace(old, """    function box(type,value,unit,ico,label,count) {
      const hasValue=num(value);
      let previous='';
      if(!hasValue){
        const field=type==='weight'?'weight_kg':'waist_cm';
        const last=Model.measurements(state(),type).filter(r=>r.diet_date<day && num(r[field])).at(-1);
        if(last)previous='<small class="measure-note">上次 '+esc(last.diet_date.slice(5).replace('-','/'))+' · '+fmt(last[field],2)+' '+unit+'</small>';
      }
      const reading=hasValue?'<b>'+fmt(value,2)+' <small>'+unit+'</small></b>':'';
      const action=hasValue?'再记一次':'记一次'+label;
      return '<button class="measure-box" type="button" data-action="'+type+'"><span>'+icon(ico,17)+label+'</span>'+reading+previous+
        '<span class="measure-add">'+icon('plus',15)+action+'</span>'+(count>1?'<small>共 '+count+' 次</small>':'')+'</button>';
    }
""")
    replace("panelHead('身体记录','',", "panelHead('身体记录','选填，有测量时再记',")
    replace("const points=pts.map(r=>fmtPoint(x(r.diet_date),y(r[k]))).join(' ');", "const points=ShijiDatePicker.smoothPath(pts.map(r=>[x(r.diet_date),y(r[k])]));")
    replace('<polyline points="\'+points+\'"', '<path d="\'+points+\'"')
    replace("const end=today();const start=range==='all'?'':shift(end,1-Number(range));", """const end=ShijiDatePicker.localParts(state()).day;const start=range==='all'?'':range==='month'?(()=>{const d=new Date(end+'T12:00:00Z'), target=d.getUTCDate();d.setUTCDate(1);d.setUTCMonth(d.getUTCMonth()-1);const limit=new Date(d);limit.setUTCMonth(limit.getUTCMonth()+1);limit.setUTCDate(0);if(target>limit.getUTCDate())return shift(limit.toISOString().slice(0,10),1);d.setUTCDate(target);return shift(d.toISOString().slice(0,10),1);})():shift(end,1-Number(range));""")
    replace("togg('range-7','7 天',range===7)+togg('range-30','30 天',range===30)+togg('range-all','全部',range==='all')", "togg('range-all','全部日期',range==='all')+togg('range-7','近7日',range===7)+togg('range-14','近14日',range===14)+togg('range-30','近1个月',range===30)")
    replace("case 'range-30':range=30;break;", "case 'range-14':range=14;break;\n      case 'range-30':range='month';break;")
    replace("range=30,syncing=", "range='month',syncing=")
    replace("range-30','近1个月',range===30", "range-30','近1个月',range==='month'")
    replace("切换到「全部」查看历史", "切换到「全部日期」查看历史")
    # Explicit calendar ranges may include today's civil date before the dietary
    # cutoff. The relative intake presets keep their original dietary-day semantics.
    replace("  function energyTrend(tabs) {\n    const end=today();", """  function energyReferenceDay(){
    return energyPreset==='dates'?ShijiDatePicker.localParts(state()).day:today();
  }
  function energyTrend(tabs) {
    const end=energyReferenceDay();""")
    replace("energyPreset=btn.dataset.period;\n      const end=today();",
            "energyPreset=btn.dataset.period;\n      const end=energyReferenceDay();\n      fields.closest('.period-panel').dataset.asOf=end;")
    replace("$('#period-result').innerHTML=periodOutput(today());", "$('#period-result').innerHTML=periodOutput(energyReferenceDay());")
    replace("period&&period.dataset.asOf!==current", "period&&period.dataset.asOf!==energyReferenceDay()")
    replace("</style>", (ROOT/'diary_v11.css').read_text()+"\n</style>")
    replace("App.start().catch(error=>", (ROOT/'diary_v11.js').read_text()+"\nApp.start().catch(error=>")
    return h
