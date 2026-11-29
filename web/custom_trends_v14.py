"""Four independent range choices and custom measurement schemas/UI."""
from pathlib import Path
ROOT=Path(__file__).resolve().parent

def enhance(h):
    def rep(old,new):
        nonlocal h
        if h.count(old)!=1:raise ValueError('custom trend anchor: '+repr(old[:150])+' count '+str(h.count(old)))
        h=h.replace(old,new,1)
    rep("const timedTypes=new Set(['meal','weight','waist']);","const timedTypes=new Set(['meal','weight','waist','custom_measurement']);")
    rep("const measurements=[a,b].every(r=>r.type==='weight'||r.type==='waist');","const measurements=[a,b].every(r=>['weight','waist','custom_measurement'].includes(r.type));")
    rep("for(const r of active)if(r.type!=='day_summary'){","for(const r of active)if(!['day_summary','custom_parameter','custom_measurement'].includes(r.type)){")
    rep("if(['meal','weight','waist'].includes(r.type))r.effective_diet_date", "if(['meal','weight','waist','custom_measurement'].includes(r.type))r.effective_diet_date")
    rep("      }else if(own(x,'diet_date'))need(x.diet_date===null||validDay(x.diet_date),", """      }else if(x.type==='custom_parameter'){
        need(text(x.name)&&text(x.unit),path+' 参数名称或单位无效');
      }else if(x.type==='custom_measurement'){
        need(text(x.parameter_id)&&validDay(x.diet_date)&&typeof x.value==='number'&&Number.isFinite(x.value),path+' 自定义测量日期或数值无效');
      }else if(own(x,'diet_date'))need(x.diet_date===null||validDay(x.diet_date),""")
    rep("['meal','weight','waist'].includes(x.type)&&(!type||x.type===type)", "['meal','weight','waist','custom_parameter','custom_measurement'].includes(x.type)&&(!type||x.type===type)")
    rep("  return {deletionUndo,mealDeletionUndo,", (ROOT/'custom_trends_model_v14.js').read_text()+"\n  return {customToken:canon,customParameters,customMeasurements,saveCustomParameter,saveCustomMeasurement,deleteCustomParameter,deletionUndo,mealDeletionUndo,")
    rep("['all','全部日期'],['7','近7日'],['14','近14日'],['month','近1个月'],", "['all','全部日期'],['7','近7日'],")
    rep("  const activePeriod=()=>ShijiTrendPrefs.get(trendType);","  const trendPeriodKey=()=>trendType==='custom'?'custom:'+selectedCustom()?.record_id:trendType;\n  const activePeriod=()=>ShijiTrendPrefs.get(trendPeriodKey(),today());")
    rep("ShijiTrendPrefs.choose(trendType,btn.dataset.period,end,shift);","ShijiTrendPrefs.choose(trendPeriodKey(),btn.dataset.period,end,shift);")
    rep("ShijiTrendPrefs.set(trendType,key,e.target.value);","ShijiTrendPrefs.set(trendPeriodKey(),key,e.target.value);")
    rep("togg('type-waist','腰围',trendType==='waist')+'</div>';","togg('type-waist','腰围',trendType==='waist')+togg('type-custom','自定义',trendType==='custom')+'</div>';")
    rep("    if(trendType==='energy')return energyTrend(tabs);","    if(trendType==='energy')return energyTrend(tabs);\n    if(trendType==='custom')return customTrend(tabs);")
    rep("  function measurementOutput(){\n    const isW=trendType==='weight',k=isW?'weight_kg':'waist_cm',u=isW?'kg':'cm',name=isW?'体重':'腰围';\n    const records=Model.measurements(state(),trendType).filter(r=>num(r[k]));","  function measurementOutput(){\n    const series=trendSeries();if(!series)return '';\n    const {k,u:unitName,name:seriesName,custom}=series,u=esc(unitName),name=esc(seriesName);\n    const records=series.records.filter(r=>num(r[k]));")
    rep("const lo=Math.min(...vals),hi=Math.max(...vals);\n    const pad=Math.max((hi-lo)*0.15,0.25),bottom=lo-pad,top=hi+pad;",
        """const lo=vals.reduce((a,v)=>Math.min(a,v),Infinity),hi=vals.reduce((a,v)=>Math.max(a,v),-Infinity);
    const magnitude=Math.max(Math.abs(lo),Math.abs(hi)),custom=trendType==='custom';
    const scale=magnitude>1e300||(magnitude>0&&magnitude<1e-250)?magnitude:1;
    const low=lo/scale,high=hi/scale,span=high-low,pad=custom?(span?span*0.15||span:Math.abs(low)*0.05||0.25):Math.max(span*0.15,0.25/scale),bottom=low-pad,top=high+pad;""")
    rep("const y=v=>by-(v-bottom)/(top-bottom)*(by-ty);","const y=v=>by-(v/scale-bottom)/(top-bottom)*(by-ty);")
    rep("text-anchor=\"end\">'+fmt(v,2)","text-anchor=\"end\">'+(custom?customNumber(v*scale,4):fmt(v*scale,2))")
    rep("(trendType==='weight'?'体重':'腰围')+'趋势，每个饮食日显示最后一笔，单位 '+u", "esc(trendSeries()?.name||'测量')+'趋势，每个饮食日显示最后一笔，单位 '+u")
    a=h.index('  function graph(values,k,u)');b=h.index('  function periodFields',a)
    section=h[a:b].replace("fmt(r[k],2)","(custom?customNumber(r[k]):fmt(r[k],2))")
    h=h[:a]+section+h[b:]
    a=h.index('  function measurementOutput(){');b=h.index('  let offlineStatus',a)
    section=h[a:b].replace("fmt(latest?.[k],2)","(custom?customNumber(latest?.[k]):fmt(latest?.[k],2))").replace("fmt(delta,2)","(custom?customNumber(delta,12):fmt(delta,2))").replace("fmt(r[k],2)","(custom?customNumber(r[k]):fmt(r[k],2))")
    h=h[:a]+section+h[b:]
    rep("data-record-type=\"'+trendType+'\"", "data-record-type=\"'+(custom?'custom_measurement':trendType)+'\"")
    rep("+' <small>'+u+'</small></b><button type=\"button\" class=\"icon-btn small\" data-remove=", "+' <small>'+u+'</small></b>'+(custom?'<button type=\"button\" class=\"icon-btn small\" data-custom-edit=\"'+esc(r.record_id)+'\" aria-label=\"编辑测量\">'+icon('pencil',16)+'</button>':'')+'<button type=\"button\" class=\"icon-btn small\" data-remove=")
    rep("  function trendMarkup() {",(ROOT/'custom_trends_ui_v14.js').read_text()+"\n  function trendMarkup() {")
    rep("case 'body-trends':if(trendType==='energy')","case 'body-trends':if(trendType==='energy'||trendType==='custom')")
    rep("      case 'type-waist':trendType='waist';break;", """      case 'type-waist':trendType='waist';break;
      case 'type-custom':trendType='custom';break;
      case 'custom-add':customParameterForm(null);return;
      case 'custom-rename':if(selectedCustom())customParameterForm(selectedCustom());return;
      case 'custom-record':if(selectedCustom())customRecordForm(selectedCustom());return;
""")
    rep("  async function undo(id,type){","""  async function undo(id,type){
    if(type==='custom_measurement'){
      const p=selectedCustom(),r=p&&Model.customMeasurements(state(),p.record_id).find(r=>r.record_id===id);
      if(r)await deleteCustom(p,r);return;
    }""")
    rep("if(page==='trend')bindPeriod();","""if(page==='trend'){
      bindPeriod();
      const chooser=$('#custom-selector');if(chooser)chooser.onchange=()=>{selectCustom(chooser.value);render();};
      $('#period-result')?.addEventListener('click',e=>{
        const btn=e.target.closest('[data-custom-edit]'),p=selectedCustom();
        if(btn&&trendType==='custom'&&p){const row=Model.customMeasurements(state(),p.record_id).find(r=>r.record_id===btn.dataset.customEdit);if(row)customRecordForm(p,row);}
      });
    }""")
    a=h.index('const ShijiTrendPrefs=(()=>{')
    b=h.index('/* One minute-resolution',a)
    h=h[:a]+(ROOT/'custom_trends_prefs_v14.js').read_text()+'\n\n'+h[b:]
    # Avoid the summary over generic parameters; still list their rows in log and backup.
    rep("</style>", "\n.custom-chooser{margin-bottom:12px}.custom-selection{display:flex;align-items:flex-end;gap:8px;flex-wrap:wrap}.custom-selection .field{flex:1 1 140px;min-width:0}.custom-selection>.btn{white-space:nowrap;flex-shrink:0}.custom-chooser select{display:block;width:100%;max-width:100%;min-height:44px;padding:8px 10px;background:white;border:1px solid var(--line);border-radius:12px;color:var(--ink);font:inherit}.custom-selection .field>span{color:var(--muted);font-size:.86rem;display:block;margin-bottom:4px}.trend-history .hist-row:has([data-custom-edit]){gap:6px}.custom-chooser h2,.trend-history .hist-row b{overflow-wrap:anywhere}.trend-filters .segment button{white-space:nowrap;padding-inline:9px}@media(max-width:600px){.period-options{grid-template-columns:repeat(2,minmax(0,1fr))}}\n</style>")
    return h
