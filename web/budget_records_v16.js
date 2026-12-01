  // A plan is an effective-dated fact, independent of the moving cutoff.
  const budgetTypes=new Set(['diet_plan','exercise']);
  const budgetRecordId=day=>'diet-plan-'+day.replaceAll('-','');
  const budgetToken=row=>row==null?null:canon(row);
  const validExerciseEnergy=value=>num(value)&&value<=Number.MAX_SAFE_INTEGER;
  function validatePlanConfig(config){
    const value=PlanBudget.validateConfig(config);
    return clone(value);
  }
  function validateBudgetRecord(row,path){
    if(row.type==='diet_plan'){
      need(validDay(row.effective_from_diet_date)&&row.record_id===budgetRecordId(row.effective_from_diet_date),path+' 计划生效日期或编号无效');
      need(object(row.plan),path+' 饮食计划无效');
      need(same(validatePlanConfig(row.plan),row.plan),path+' 饮食计划配置无效');
    }else if(row.type==='exercise'){
      need(validDay(row.diet_date)&&text(row.name)&&validExerciseEnergy(row.energy_kcal)&&
        DietClock.validWall(row.wall_time)&&validDay(row.wall_time.day),path+' 运动日期、名称或数值无效');
      need(row.occurred_at===null||typeof row.occurred_at==='string'&&Number.isFinite(Date.parse(row.occurred_at)),path+' 运动时间无效');
    }
  }
  function planAt(s,day){
    need(validDay(day),'饮食日无效');
    return activeRecords(s).filter(r=>r.type==='diet_plan'&&r.effective_from_diet_date<=day)
      .sort((a,b)=>a.effective_from_diet_date.localeCompare(b.effective_from_diet_date)).at(-1)||null;
  }
  function putPlan(s,{day,config,expected}){
    need(validDay(day),'饮食日无效');
    const applicable=planAt(s,day);
    if(expected!==undefined)need(budgetToken(applicable)===expected,'计划已变化，请重新打开编辑。');
    const plan=validatePlanConfig(config);
    const record_id=budgetRecordId(day);
    const prev=project(s.logDoc.records,'records').find(r=>r.type==='diet_plan'&&r.record_id===record_id);
    if(prev&&isActive(prev)&&same(prev.plan,plan))return prev;
    const revision=prev?rev(prev,prev.type)+1:1,now=stamp();
    need(Number.isSafeInteger(revision),'记录版本号超出支持范围');
    const next={type:'diet_plan',record_id,revision,status:'active',effective_from_diet_date:day,plan,created_at:prev?.created_at||now,updated_at:now};
    replaceLatest(s.logDoc.records,prev,next);syncState(s);return next;
  }
  function exercisesOn(s,day){
    return activeRecords(s).filter(r=>r.type==='exercise'&&DietClock.effectiveDay(s,r)===day).sort((a,b)=>DietClock.compare(s,a,b));
  }
  function saveExercise(s,{id,expected,day,name,kcal,at,wall,timeSource}){
    need(text(name)&&validExerciseEnergy(kcal),'请输入运动名称及有效的运动热量记录。');
    const prev=id?activeRecords(s).find(r=>r.type==='exercise'&&r.record_id===id):null;
    if(id)need(prev,'运动记录已删除，请重新查看。');
    if(expected!==undefined)need(budgetToken(prev)===expected,'运动记录已变化，请重新打开编辑。');
    const timing=recordTime(s,day,at,wall,timeSource),now=timing.now;
    const revision=prev?rev(prev,prev.type)+1:1;
    need(Number.isSafeInteger(revision),'记录版本号超出支持范围');
    const row={...prev,type:'exercise',record_id:id||customId(s,'exercise'),revision,status:'active',
      name:name.trim(),energy_kcal:kcal,diet_date:timing.day,occurred_at:timing.time,
      reported_at:prev?.reported_at||now,...timing.details,created_at:prev?.created_at||now,updated_at:now};
    replaceLatest(s.logDoc.records,prev,row);syncState(s);return row;
  }
  function deleteExercise(s,id,expected){
    const row=activeRecords(s).find(r=>r.type==='exercise'&&r.record_id===id);
    need(row&&(expected===undefined||budgetToken(row)===expected),'运动记录已变化，请重新确认删除。');
    return removeRecord(s,id,'exercise');
  }
  function markBudgetSchema(s){
    const doc=s.logDoc;
    if(!doc.records.some(r=>budgetTypes.has(r.type)))return;
    if(object(doc.format))doc.format.schema='diet-log/1.1';
    else doc.format='diet-log/1.1';
  }
