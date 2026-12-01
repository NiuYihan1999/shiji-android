  function additionalSheets(state,records,byDate){
    const sheets=[];
    const portions=[['食物 ID','食物名称','基准单位数量 X','基准单位','等量数量 Y','分量单位','默认食用数量']];
    for(const food of Model.activeFoods(state)){
      for(const p of PortionUnits.normalize(food)){
        portions.push([food.food_id,food.name,p.base_amount,Model.unitLabel(food.basis.unit),p.unit_amount,Model.unitLabel(p.unit),p.default_amount]);
      }
    }
    if(portions.length>1)sheets.push({name:'食物分量换算',rows:portions,widths:[20,30,18,14,14,14,18]});
    const parameters=Model.customParameters(state);
    if(parameters.length){
      const definitions=[['参数 ID','参数名称','单位'],...parameters.map(p=>[p.record_id,p.name,p.unit])];
      sheets.push({name:'自定义参数',rows:definitions,widths:[46,28,18]});
      const byId=new Map(parameters.map(p=>[p.record_id,p]));
      const values=[['参数名称','单位','测量值','所属饮食日','实际当地日期','当地时间','记录时区','测量备注','记录 ID','参数 ID']];
      for(const row of records.filter(r=>r.type==='custom_measurement'&&byId.has(r.parameter_id)).sort(byDate)){
        const p=byId.get(row.parameter_id),wall=DietClock.wall(state,row);
        values.push([p.name,p.unit,row.value,DietClock.effectiveDay(state,row),wall.day,wall.time,wall.timezone,row.conditions,row.record_id,p.record_id]);
      }
      sheets.push({name:'自定义测量',rows:values,widths:[28,18,16,18,18,14,25,32,46,46]});
    }
    const exerciseRows=[['所属饮食日','运动名称','记录运动热量 (kcal)','实际当地日期','当地时间','记录时区','原录入饮食日','发生时间','记录 ID','版本','状态']];
    for(const r of records.filter(r=>r.type==='exercise').sort(byDate)){
      const w=DietClock.wall(state,r);
      exerciseRows.push([DietClock.effectiveDay(state,r),r.name,r.energy_kcal,w.day,w.time,w.timezone,r.diet_date,r.occurred_at,r.record_id,r.revision,r.status]);
    }
    if(exerciseRows.length>1)sheets.push({name:'运动记录',rows:exerciseRows,widths:[18,32,25,18,16,24,18,28,46,12,12]});
    const planRows=[['生效饮食日','饮食计划','基础方案','身高 (cm)','参考体重 (kg)','体重来源','当日基础热量 (kcal)','热量来源','碳水供能 (%)','蛋白质供能 (%)','脂肪供能 (%)','修改时间','记录 ID','版本','状态']];
    for(const r of records.filter(r=>r.type==='diet_plan').sort((a,b)=>a.effective_from_diet_date.localeCompare(b.effective_from_diet_date))){
      const p=r.plan,estimate=PlanBudget.evaluate(state,r.effective_from_diet_date,p);
      planRows.push([r.effective_from_diet_date,estimate.label,estimate.plan.name,p.heightCm,estimate.weight,
        p.weightMode==='latest'?'沿用最新体重':'固定体重',estimate.baseEnergy,p.energyOverride===null?'方案推荐':'手动设定',
        ...estimate.ratios,r.updated_at,r.record_id,r.revision,r.status]);
    }
    if(planRows.length>1)sheets.push({name:'饮食计划历史',rows:planRows,widths:[18,26,18,16,18,18,24,16,16,16,16,28,30,12,12]});
    return sheets;
  }
