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
    return sheets;
  }
