  const customParameters=s=>activeRecords(s).filter(r=>r.type==='custom_parameter');
  const customMeasurements=(s,id)=>measurements(s,'custom_measurement').filter(r=>r.parameter_id===id);
  function customId(s,type){
    let id;
    do {id=type+'-'+(globalThis.crypto?.randomUUID?.()||Date.now().toString(36)+'-'+Math.random().toString(36).slice(2));}
    while(s.logDoc.records.some(r=>r.record_id===id));
    return id;
  }
  function saveCustomParameter(s,{id,expected,name,unit}){
    need(text(name)&&text(unit),'请输入参数名称和单位。');
    name=name.trim();unit=unit.trim();
    const rows=customParameters(s),prev=rows.find(r=>r.record_id===id);
    if(id)need(prev&&canon(prev)===expected,'参数已变化，请重新打开编辑。');
    need(!rows.some(r=>r.record_id!==id&&r.name.normalize('NFKC').trim().toLowerCase()===name.normalize('NFKC').toLowerCase()),'已有同名参数。');
    const now=stamp(),next={...prev,type:'custom_parameter',record_id:id||customId(s,'parameter'),revision:prev?rev(prev,prev.type)+1:1,status:'active',name,unit,created_at:prev?.created_at||now,updated_at:now};
    replaceLatest(s.logDoc.records,prev,next);syncState(s);return next;
  }
  function saveCustomMeasurement(s,{id,parameterId,expected,value,day,at,wall,timeSource,notes}){
    need(customParameters(s).some(r=>r.record_id===parameterId),'参数已删除。');
    need(typeof value==='number'&&Number.isFinite(value),'请输入有效数值。');
    const prev=id?customMeasurements(s,parameterId).find(r=>r.record_id===id):null;
    if(id)need(prev&&canon(prev)===expected,'记录已变化，请重新打开编辑。');
    const timing=recordTime(s,day,at,wall,timeSource),now=timing.now;
    const next={...prev,type:'custom_measurement',record_id:id||customId(s,'measurement'),parameter_id:parameterId,revision:prev?rev(prev,prev.type)+1:1,status:'active',value,diet_date:timing.day,measured_at:timing.time,reported_at:prev?.reported_at||now,...timing.details,conditions:notes||null,created_at:prev?.created_at||now,updated_at:now};
    replaceLatest(s.logDoc.records,prev,next);syncState(s);return next;
  }
  function deleteCustomParameter(s,id,expected,recordsExpected){
    const row=customParameters(s).find(r=>r.record_id===id),records=customMeasurements(s,id);
    need(row&&canon(row)===expected&&canon(records)===recordsExpected,'参数或记录已变化，请重新确认删除。');
    for(const r of [row,...records])removeRecord(s,r.record_id,r.type);
  }
