  // Preserve user-entered finite values exactly in custom readouts; use
  // significant digits only for derived deltas and graph labels.
  function customNumber(value,significant){
    if(!num(value))return '—';
    return String(significant?Number(value.toPrecision(significant)):value);
  }
  let customSelected=null;
  try{customSelected=localStorage.getItem('shiji.custom-selected.v14');}catch(_){}
  function selectedCustom(){
    const rows=Model.customParameters(state());
    return rows.find(p=>p.record_id===customSelected)||rows[0]||null;
  }
  function selectCustom(id){customSelected=id;try{localStorage.setItem('shiji.custom-selected.v14',id||'');}catch(_){}}
  function trendSeries(){
    if(trendType==='custom'){
      const p=selectedCustom();
      return p?{name:p.name,k:'value',u:p.unit,records:Model.customMeasurements(state(),p.record_id),custom:true}:null;
    }
    const isW=trendType==='weight';
    return {name:isW?'体重':'腰围',k:isW?'weight_kg':'waist_cm',u:isW?'kg':'cm',records:Model.measurements(state(),trendType),custom:false};
  }
  function customTrend(tabs){
    const p=selectedCustom(),rows=Model.customParameters(state()),end=today();
    const chooser='<section class="panel custom-chooser">'+panelHead('自定义参数','',button('custom-add','添加自定义参数','plus','btn secondary'))+
      (p?'<div class="custom-selection"><label class="field"><span>当前参数</span><select id="custom-selector">'+rows.map(row=>'<option value="'+esc(row.record_id)+'"'+(row.record_id===p.record_id?' selected':'')+'>'+esc(row.name)+'（'+esc(row.unit)+'）</option>').join('')+'</select></label>'+button('custom-rename','修改参数','pencil','btn secondary')+'</div>':'<p class="muted inset">添加名称与单位，即可记录自定义测量趋势。</p>')+'</section>';
    const options=p?energyPeriods.map(([key,label])=>'<button type="button" data-period="'+key+'" aria-pressed="'+(key===activePeriod().preset)+'">'+label+'</button>').join(''):'';
    return head('自定义趋势','',p?button('custom-record','记录'+esc(p.name),'plus','btn primary'):'')+'<div class="trend-filters">'+tabs+'</div>'+chooser+
      (p?'<section class="panel period-panel v13-body-period" data-as-of="'+esc(end)+'" aria-label="测量统计时段">'+panelHead('统计时段')+'<div class="period-options" role="group" aria-label="统计时段">'+options+'</div><div id="period-fields">'+periodFields(end)+'</div></section><div id="period-result" class="v13-measure-result" aria-live="polite">'+measurementOutput()+'</div>':'');
  }
  function customForm(title,fields,save,selectedOnSave=false){
    const body=modal(title);
    body.innerHTML='<form class="ef-form">'+fields+'<p class="inline-error" role="alert" hidden></p><button type="submit" class="btn primary ef-submit">保存</button></form>';
    const form=body.querySelector('form'),error=form.querySelector('.inline-error'),submit=form.querySelector('[type=submit]');
    form.onsubmit=async e=>{
      e.preventDefault();if(submit.disabled)return;submit.disabled=true;error.hidden=true;
      let captured,saveError;
      try{
        const d=Object.fromEntries(new FormData(form));
        const ok=await mutate(s=>{try{captured=save(s,d);return captured;}catch(err){saveError=err;throw err;}},'已保存');
        if(ok){if(selectedOnSave){selectCustom(captured.record_id);render();}closeModal();}
        else if(saveError){error.textContent=saveError.message;error.hidden=false;}
      }catch(err){error.textContent=err.message||'无法保存。';error.hidden=false;}
      finally{submit.disabled=false;}
    };
    return form;
  }
  function customParameterForm(p){
    const form=customForm(p?'修改参数':'添加自定义参数',
      '<label class="field ef-field"><span>参数名称</span><input name="name" required value="'+esc(p?.name||'')+'" placeholder="例如：静息心率"></label>'+
      '<label class="field ef-field"><span>单位</span><input name="unit" required value="'+esc(p?.unit||'')+'" placeholder="例如：次/分钟"></label>'+
      (p?'<p class="ef-hint">修改单位只更改单位名称，历史测量数值不变。</p><button type="button" class="btn clear-outline" data-delete-custom-parameter>删除参数</button>':''),
      (s,d)=>Model.saveCustomParameter(s,{id:p?.record_id,expected:p?Model.customToken(p):null,name:d.name,unit:d.unit}),true);
    if(p)form.querySelector('[data-delete-custom-parameter]').onclick=async()=>{if(await deleteCustom(p))closeModal();};
  }
  function customRecordForm(p,r){
    const w=r?DietClock.wall(state(),r):DietClock.nowWall(state());
    const form=customForm(r?'编辑'+p.name:'记录'+p.name,
      '<label class="field ef-field"><span>'+esc(p.name)+'</span><span class="ef-number-wrap ef-measure"><input name="value" type="number" step="any" required value="'+esc(r?.value??'')+'"><small class="ef-unit">'+esc(p.unit)+'</small></span></label>'+
      '<label class="field ef-field"><span>实际日期</span><input type="date" name="day" required value="'+esc(w.day)+'"></label>'+
      '<label class="field ef-field"><span>实际时间（选填）</span><input type="time" name="time" value="'+esc(w.time||'')+'"><small id="custom-time-hint"></small></label><button type="button" class="text-btn" data-clear-custom-time>仅记录日期（清除时间）</button>'+
      '<label class="field ef-field"><span>备注（选填）</span><input name="notes" value="'+esc(r?.conditions||'')+'"></label>',
      (s,d)=>{
        if(d.value.trim()==='')throw Error('请输入数值。');
        const timing=r&&d.day===w.day&&d.time===(w.time||'')?{day:DietClock.effectiveDay(s,r),wall:w,at:r.measured_at,timeSource:r.time_source}:DietClock.fromWall(s,d.day,d.time);
        return Model.saveCustomMeasurement(s,{...timing,id:r?.record_id,expected:r?Model.customToken(r):null,parameterId:p.record_id,value:Number(d.value),notes:d.notes.trim()});
      });
    function hint(){try{const t=DietClock.fromWall(state(),form.elements.day.value,form.elements.time.value);form.querySelector('#custom-time-hint').textContent='归入 '+t.day+' 饮食日。';}catch(err){form.querySelector('#custom-time-hint').textContent=err.message;}}
    form.oninput=hint;form.querySelector('[data-clear-custom-time]').onclick=()=>{form.elements.time.value='';hint();};hint();
  }
  async function deleteCustom(p,r){
    const records=Model.customMeasurements(state(),p.record_id),expected=Model.customToken(p),recordToken=Model.customToken(records);
    if(!await confirmDeletion({title:r?'删除这笔'+p.name+'记录？':'删除参数「'+p.name+'」？',description:r?customNumber(r.value)+' '+p.unit:'同时删除此参数的全部测量记录。',counts:r?[]:[['测量记录',String(records.length)+' 笔']],note:'删除后 3 秒内可撤销。'}))return;
    return mutate(s=>{
      if(r){const live=Model.customMeasurements(s,p.record_id).find(x=>x.record_id===r.record_id);
        if(!live||Model.customToken(live)!==Model.customToken(r))throw Error('记录已变化，请重新确认。');
        Model.removeRecord(s,r.record_id,'custom_measurement');
      }else Model.deleteCustomParameter(s,p.record_id,expected,recordToken);
    },'已删除',{label:r?'已删除记录':'已删除参数'});
  }
