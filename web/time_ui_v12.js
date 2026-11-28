const ShijiTimeUI=(()=>{
  function defaultMealTime(state,day){return DietClock.defaultMealTime(state,day);}
  function clockLabel(state,record){
    const wall=DietClock.wall(state,record), day=DietClock.effectiveDay(state,record);
    if(!wall?.time)return '';
    return (wall.day>day?'次日 ':'')+wall.time;
  }
  function mealHint(state,time){return time && time<DietClock.cutoff(state)?'实际为次日 '+time+'，计入所选饮食日。':'可修改 · 计入所选饮食日。';}
  function openCutoff(){
    const host=App.modal('换日时间');
    host.innerHTML='<form class="ef-form v12-cutoff-form"><div class="v12-cutoff-clock" role="group" aria-label="次日换日时间"><span>次日</span><select name="hour" aria-label="换日小时"></select><span aria-hidden="true">:</span><select name="minute" aria-label="换日分钟"></select><span>换日</span></div><p class="ef-hint v12-cutoff-expl" aria-live="polite"></p><div class="sp-actions v12-cutoff-actions"><button type="button" class="btn secondary" data-cancel>取消</button><button type="button" class="sp-jump" data-now>现在</button><button type="submit" class="btn primary">确认</button></div></form>';
    const form=host.querySelector('form'), {hour,minute}=form.elements;
    for(const [select,limit] of [[hour,24],[minute,60]]){
      for(let i=0;i<limit;i++){const value=String(i).padStart(2,'0');select.add(new Option(value,value));}
    }
    function selected(){return hour.value+':'+minute.value;}
    function refresh(){
      const cutoff=selected();
      const rule=cutoff==='00:00'?'从午夜起，当天的记录都归当天。':'早于 '+cutoff+' 的餐食和测量归入前一天。';
      form.querySelector('.v12-cutoff-expl').textContent=rule+' 已有记录会按新规则显示，原来的日期和钟点会保留。';
    }
    function choose(time){[hour.value,minute.value]=time.split(':');refresh();}
    choose(DietClock.cutoff(App.state));
    form.addEventListener('change',refresh);
    form.querySelector('[data-cancel]').onclick=()=>App.closeModal();
    form.querySelector('[data-now]').onclick=()=>choose(DietClock.nowWall(App.state).time);
    form.onsubmit=async e=>{
      e.preventDefault();
      const b=form.querySelector('[type=submit]');
      if(b.disabled)return;
      const cutoff=selected();
      b.disabled=true;
      const ok=await App.mutate(s=>DietClock.setCutoff(s,cutoff),'换日时间已保存');
      if(ok)App.closeModal();else b.disabled=false;
    };
  }
  return {defaultMealTime,clockLabel,mealHint,openCutoff};
})();
window.ShijiTimeUI=ShijiTimeUI;
