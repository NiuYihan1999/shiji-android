/* Day-scoped exercise records, using the same civil clock and transactional
 * deletion/undo service as the other journal editors. */
window.ExerciseViews=(()=>{
  'use strict';
  const esc=v=>App.esc(String(v??''));
  const money=v=>App.fmt(v,2);
  const icon=(name,size)=>App.icon(name,size);
  let listDay=null, activeEditor=null;
  const getList=()=>document.querySelector('#sheet[open] .exercise-list-v16');
  const getEditor=()=>document.querySelector('#sheet[open] .exercise-editor-v16');

  function renderList(host,day){
    const rows=Model.exercisesOn(App.state,day);
    const signature=rows.map(row=>Model.customToken(row)).join('\n');
    if(host._signature===signature)return;
    host._signature=signature;
    const total=rows.reduce((sum,row)=>sum+row.energy_kcal,0);
    host.innerHTML='<div class="exercise-total-v16"><div><span>当日运动消耗</span>'+
      '<strong>'+esc(money(total))+' <small>kcal</small></strong></div><span class="exercise-count-v16">'+rows.length+' 笔记录</span></div>'+
      (rows.length?'<div class="exercise-rows-v16" aria-label="运动记录">'+rows.map(row=>{
        const clock=ShijiTimeUI.clockLabel(App.state,row)||'时间未指定';
        return '<button class="exercise-row-v16" type="button" data-exercise-id="'+esc(row.record_id)+'">'+
          '<span class="exercise-row-title"><strong>'+esc(row.name)+'</strong><small>'+icon('clock',13)+esc(clock)+'</small></span>'+
          '<span class="exercise-row-energy">'+esc(money(row.energy_kcal))+' <small>kcal</small></span>'+icon('chevron',16)+'</button>';
      }).join('')+'</div>':'<div class="exercise-empty-v16"><strong>暂无运动记录</strong><p>新增本日已完成的运动记录。</p></div>')+
      '<button type="button" class="btn primary full exercise-add-v16">'+icon('plus',19)+'新增运动</button>';
    host.onclick=e=>{
      if(e.target.closest('.exercise-add-v16'))return edit(day,null);
      const hit=e.target.closest('[data-exercise-id]');
      if(!hit)return;
      const row=Model.exercisesOn(App.state,day).find(r=>r.record_id===hit.dataset.exerciseId);
      if(!row){renderList(host,day);App.toast('该运动记录已变化，请重新查看。');return;}
      edit(day,row);
    };
  }
  function open(day=App.day){
    if(!Model.validDay(day)){App.toast('饮食日无效。');return false;}
    listDay=day;activeEditor=null;
    const body=App.modal('运动记录',day+' · 饮食日');
    const host=document.createElement('section');
    host.className='exercise-list-v16';
    body.append(host);renderList(host,day);
    return true;
  }
  function refresh(){
    const host=getList();
    if(host&&listDay)renderList(host,listDay);
  }
  function back(){
    if(!getEditor()||!activeEditor)return false;
    if(!activeEditor.busy)open(activeEditor.listDay);
    return true;
  }

  function edit(day,original){
    const state=App.state,cutoff=DietClock.cutoff(state),openedAt=new Date();
    const oldDay=original?DietClock.effectiveDay(state,original):day;
    const initial=original?{day:oldDay,at:original.occurred_at,wall:DietClock.wall(state,original),timeSource:original.time_source||'user'}:
      DietClock.fromDietSelection(state,day,null,openedAt);
    const expected=original?Model.customToken(original):undefined;
    const initialTime=initial.wall.time||'';
    const body=App.modal(original?'编辑运动':'新增运动','记录已完成的运动及其消耗热量。');
    body.innerHTML='<form class="ef-form exercise-editor-v16" novalidate>'+
      '<label class="field ef-field"><span>运动名称</span><input type="text" name="name" autocomplete="off" required placeholder="例如：散步" value="'+esc(original?.name)+'"></label>'+
      '<label class="field ef-field"><span>消耗热量（kcal）</span><input type="text" inputmode="decimal" name="kcal" required autocomplete="off" placeholder="填写运动记录值" value="'+esc(original?.energy_kcal)+'"></label>'+
      '<section class="ef-meal-edit-meta exercise-date-v16">'+
        '<div class="exercise-date-grid-v16"><label class="field ef-field"><span>所属饮食日</span><input type="date" name="day" required value="'+esc(oldDay)+'"></label>'+
        '<label class="field ef-field"><span>时间</span><input type="time" name="time" '+(original&&!initialTime?'':'required')+' value="'+esc(initialTime)+'" aria-describedby="exercise-time-hint"></label></div>'+
        '<p class="ef-hint" id="exercise-time-hint" aria-live="polite"></p></section>'+
      '<p class="ef-error" role="alert" hidden></p>'+
      '<div class="exercise-editor-actions-v16"><button type="button" class="btn secondary" data-back>返回</button><button type="submit" class="btn primary">保存运动</button></div>'+
      (original?'<button type="button" class="text-btn danger exercise-delete-v16" data-delete>'+icon('trash',17)+'删除运动记录</button>':'')+
      '</form>';
    const form=body.querySelector('form'),fields=form.elements,error=form.querySelector('.ef-error');
    const ctx={listDay:day,busy:false};
    activeEditor=ctx;
    let explicitTime=Boolean(original), defaultTiming=initial;
    function isMounted(){return form.isConnected&&getEditor()===form&&activeEditor===ctx;}
    function feedback(message=''){
      error.textContent=message;error.hidden=!message;
    }
    function busy(flag){
      ctx.busy=flag;
      for(const control of form.querySelectorAll('button,input'))control.disabled=flag;
    }
    function updateHint(){
      const value=fields.time.value;
      form.querySelector('#exercise-time-hint').textContent=value?ShijiTimeUI.mealHint(App.state,value):'未指定时间；仅保留所属饮食日。';
    }
    function applyDefault(){
      if(explicitTime||!Model.validDay(fields.day.value))return;
      defaultTiming=DietClock.fromDietSelection(App.state,fields.day.value,null,new Date());
      fields.time.value=defaultTiming.wall.time;
    }
    fields.day.addEventListener('input',()=>{try{applyDefault();}catch(err){feedback(err.message);}updateHint();});
    fields.time.addEventListener('input',()=>{explicitTime=true;updateHint();});
    updateHint();
    form.querySelector('[data-back]').onclick=back;

    function timingFor(s,selectedDay,selectedTime){
      if(DietClock.cutoff(s)!==cutoff)throw Error('换日时间已变化，请返回后重新打开。');
      // Name/energy edits must never reinterpret an imported or travel-time
      // record in a new device timezone, nor invent a previously absent time.
      if(original){
        if(selectedDay===oldDay&&selectedTime===initialTime)return initial;
        return {...DietClock.editedMealWall(s,original,selectedDay,selectedTime||null),timeSource:'user'};
      }
      // Capture the default at editor/date selection, not when Save happens.
      if(!explicitTime&&selectedDay===defaultTiming.day&&selectedTime===defaultTiming.wall.time)return defaultTiming;
      return {...DietClock.fromDietSelection(s,selectedDay,selectedTime),timeSource:'user'};
    }
    form.onsubmit=async e=>{
      e.preventDefault();if(ctx.busy||!isMounted())return;
      feedback();
      try{
        const name=fields.name.value.trim(),raw=fields.kcal.value.trim(),kcal=Number(raw);
        const selectedDay=fields.day.value, selectedTime=fields.time.value;
        if(!name){fields.name.focus();throw Error('请填写运动名称。');}
        if(!/^(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(raw)||!Number.isFinite(kcal)||kcal<0||kcal>Number.MAX_SAFE_INTEGER){fields.kcal.focus();throw Error('请填写有效的非负运动热量。');}
        if(!Model.validDay(selectedDay)){fields.day.focus();throw Error('请选择有效的饮食日。');}
        if(!selectedTime&&(!original||initialTime)){fields.time.focus();throw Error('请选择运动时间。');}
        const timing=timingFor(App.state,selectedDay,selectedTime);
        busy(true);
        let failure;
        const ok=await App.mutate(s=>{
          try{
            if(DietClock.cutoff(s)!==cutoff)throw Error('换日时间已变化，请返回后重新打开。');
            return Model.saveExercise(s,{id:original?.record_id,expected,name,kcal,...timing});
          }catch(err){failure=err;throw err;}
        },original?'运动修改已保存':'运动已保存');
        if(!isMounted())return;
        if(ok)open(day);
        else {busy(false);feedback(failure?.message||'保存失败，请重试。');}
      }catch(err){if(isMounted()){busy(false);feedback(err.message||'保存失败，请重试。');}}
    };
    const del=form.querySelector('[data-delete]');
    if(del)del.onclick=async()=>{
      if(ctx.busy||!isMounted())return;
      feedback();busy(true);
      try{
        const accepted=await App.confirmDeletion({
          title:'删除「'+original.name+'」？',
          description:[oldDay,ShijiTimeUI.clockLabel(App.state,original),money(original.energy_kcal)+' kcal'].filter(Boolean).join(' · '),
          note:'删除后可短暂撤销，也可在最近删除中找回。'
        });
        if(!isMounted())return;
        if(!accepted){busy(false);return;}
        let failure;
        const ok=await App.mutate(s=>{
          try{return Model.deleteExercise(s,original.record_id,expected);}
          catch(err){failure=err;throw err;}
        },'运动记录已删除',{label:'已删除运动记录'});
        if(!isMounted())return;
        if(ok)open(day);
        else {busy(false);feedback(failure?.message||'删除失败，请重试。');}
      }catch(err){if(isMounted()){busy(false);feedback(err.message||'删除失败，请重试。');}}
    };
  }
  return {open,back,refresh};
})();
