  function budgetBar(label, amount, target, unit) {
    const fraction=target>0?amount/target:amount>0?1:0;
    const percent=amount==null?0:Math.min(100,Math.max(0,fraction*100));
    const aria=amount==null?'尚未记录':fmt(amount,1)+' / '+fmt(target,1)+' '+unit;
    return '<div class="db-track" role="progressbar" aria-label="'+esc(label)+'" aria-valuemin="0" aria-valuemax="100" '+
      (amount==null?'':'aria-valuenow="'+Math.round(percent)+'" ')+'aria-valuetext="'+esc(aria)+'">'+
      '<i style="width:'+percent+'%"></i></div>';
  }
  function hero(s,count) {
    const plan=PlanBudget.evaluate(state(),day);
    const exercise=Model.exercisesOn(state(),day).reduce((sum,r)=>sum+r.energy_kcal,0);
    const budget=plan.baseEnergy+exercise, targets=PlanBudget.grams(budget,plan.ratios);
    // An empty day has zero intake. With existing meals, keep truly unknown
    // totals distinct from a measured zero; partial values are known subtotals.
    const recorded=key=>num(s.totals[key])?s.totals[key]:(count===0&&!s.standalone?0:null);
    const intake=recorded('energy_kcal'), left=intake===null?null:budget-intake;
    const over=left!==null&&left<0, remaining=left===null?null:Math.abs(left);
    const planButton='<button type="button" class="db-plan" data-action="diet-plan" aria-label="设置饮食计划：'+esc(plan.label)+'">'+
      icon('leaf',15)+'<span>'+esc(plan.label)+'</span>'+icon('chevron',13)+'</button>';
    const macros=[['carbohydrate_g','碳水','carb'],['protein_g','蛋白质','protein'],['fat_g','脂肪','fat']];
    return '<section class="diary-budget" aria-label="当日饮食预算"><div class="db-energy'+(over?' db-over':'')+'">'+
      '<div class="db-top">'+planButton+'<button type="button" class="db-average" data-action="type-energy">'+icon('trend',15)+'日均摄入</button></div>'+
      '<div class="db-numbers"><div><span>'+(over?'超出预算':'剩余可摄入')+'</span><strong data-budget-remaining>'+fmt(remaining,1)+' <small>kcal</small></strong></div>'+
      '<div class="db-limit"><span>当日预算</span><b data-budget-total>'+fmt(budget,1)+' <small>kcal</small></b></div></div>'+
      budgetBar('饮食摄入进度',intake,budget,'kcal')+
      '<div class="db-ledger"><div><span>饮食摄入 <small>'+(count===null?'汇总':count+' 笔')+'</small></span>'+
      '<b data-intake>'+fmt(intake,1)+' <small>kcal</small></b></div>'+
      '<button type="button" data-action="exercise-log" aria-label="运动消耗 '+esc(fmt(exercise,1))+' kcal，查看或记录运动">'+
      '<span>运动消耗 '+icon('chevron',13)+'</span><b data-exercise-total>+'+fmt(exercise,1)+' <small>kcal</small></b></button></div></div>'+
      '<div class="db-macros" aria-label="营养素摄入与当日目标">'+macros.map(([key,label,cls],i)=>{
        const actual=recorded(key),target=targets[i];
        return '<div class="db-macro db-'+cls+'"><span>'+label+'</span>'+budgetBar(label+'摄入进度',actual,target,'g')+
          '<div><b>'+fmt(actual,1)+'</b><small> / '+fmt(target,1)+' g</small></div></div>';
      }).join('')+'</div></section>';
  }
