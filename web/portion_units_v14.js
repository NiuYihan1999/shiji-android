// Unit conversion contract: base_amount units of food.basis.unit equals unit_amount units of unit.
const PortionUnits=(()=>{
  const clone=x=>JSON.parse(JSON.stringify(x));
  const positive=x=>typeof x==='number'&&x>0&&Number.isFinite(x);
  const known=x=>typeof x==='number'&&x>=0&&Number.isFinite(x);
  const text=x=>typeof x==='string'&&x.trim().length>0;
  const key=u=>Model.unitLabel(String(u??'').normalize('NFKC').trim()).trim().toLowerCase();
  const require=(v,m)=>{if(!v)throw Error(m);return v;};
  function convert(q,from,to){
    require(positive(q)&&positive(from)&&positive(to),'份量换算需要有效的正数');
    // Prefer a ratio first; recover from intermediate overflow/underflow where possible.
    let n=q/from*to;
    if(!positive(n))n=q*(to/from);
    if(!positive(n))n=q*to/from;
    require(positive(n),'换算数量超出支持范围');
    // Remove binary rounding noise from simple finite decimal conversions.
    const neat=Number(n.toPrecision(15));
    return positive(neat)&&Math.abs(neat-n)<=Math.abs(n)*Number.EPSILON*2?neat:n;
  }
  function normalize(food,{strict=false}={}){
    const basis=food?.basis, out=[],seen=new Set([key(basis?.unit)]);
    if(!basis||!positive(basis.amount)||!text(basis.unit)){
      if(strict)throw Error('请先填写有效的基准量及单位');
      return out;
    }
    function append(row){
      try{
        require(row&&text(row.unit)&&positive(row.base_amount)&&positive(row.unit_amount)&&positive(row.default_amount),'自定义单位及换算、默认数量必须有效且大于 0');
        const unit=row.unit.trim(),k=key(unit);
        require(k&&!seen.has(k),'自定义单位「'+unit+'」重复或与基准单位相同');
        convert(row.default_amount,row.unit_amount,row.base_amount);
        seen.add(k);
        out.push({unit,base_amount:row.base_amount,unit_amount:row.unit_amount,default_amount:row.default_amount});
      }catch(e){if(strict)throw e;}
    }
    if(food.portion_units!==undefined){
      if(!Array.isArray(food.portion_units)){if(strict)throw Error('自定义单位须为数组');return out;}
      for(const row of food.portion_units)append(row);
      return out;
    }
    // Legacy quantity hints may be migrated only when the old data explicitly establishes a conversion.
    for(const row of Array.isArray(food.usual_servings)?food.usual_servings:[]){
      if(!row||!text(row.unit)||!positive(row.amount)||seen.has(key(row.unit)))continue;
      let baseAmount;
      if(key(basis.unit)==='g'&&positive(row.weight_g))baseAmount=row.weight_g;
      else if(key(row.unit)==='个'&&positive(basis.pieces_per_portion||basis.pieces_per_serving)){
        try{baseAmount=convert(row.amount,basis.pieces_per_portion||basis.pieces_per_serving,basis.amount);}catch(_){continue;}
      }
      if(positive(baseAmount))append({unit:row.unit,base_amount:baseAmount,unit_amount:row.amount,default_amount:row.amount});
    }
    return out;
  }
  function choices(food){
    return [{unit:food.basis.unit,base_amount:food.basis.amount,unit_amount:food.basis.amount,default_amount:food.basis.amount},...normalize(food)];
  }
  function baseAmount(food,q,unit=food.basis.unit){
    const row=choices(food).find(r=>key(r.unit)===key(unit));
    require(row,'食用单位不存在，请重新选择');
    return convert(q,row.unit_amount,row.base_amount);
  }
  function ratio(food,q,unit){return convert(baseAmount(food,q,unit),food.basis.amount,1);}
  function scaled(n,r){if(!known(n))return n;const value=n*r;if(!known(value)||(n>0&&value===0))throw Error('营养换算超出支持范围');return value;}
  function scaleMap(n,r){return Object.fromEntries(Object.entries(n||{}).map(([k,v])=>[k,scaled(v,r)]));}
  function rebase(food,unit){
    const old=food.basis, rows=normalize(food,{strict:true});
    const selected=rows.find(row=>key(row.unit)===key(unit));
    require(selected,'请先选择要设为基准的自定义单位');
    const r=ratio(food,selected.default_amount,selected.unit), next=clone(food);
    next.basis={...old,unit:selected.unit,amount:selected.default_amount};
    next.nutrients_per_basis=scaleMap(food.nutrients_per_basis,r);
    if(food.known_nutrient_subtotals)next.known_nutrient_subtotals=scaleMap(food.known_nutrient_subtotals,r);
    for(const k of Object.keys(next.basis)){
      if(k==='edible_weight_g'||/^((meat_)?pieces_per_)/.test(k))next.basis[k]=scaled(next.basis[k],r);
    }
    for(const k of ['energy_estimate_range_per_basis_kcal','energy_estimate_range_kcal']){
      const value=next[k];if(Array.isArray(value))next[k]=value.map(n=>scaled(n,r));
      else if(value&&typeof value==='object')next[k]={...value,low:scaled(value.low,r),high:scaled(value.high,r)};
    }
    // Express each relationship as one complete new basis on the left.
    // Compute once in the old unit, then convert into each retained unit.
    const oldQuantity=baseAmount(food,selected.default_amount,selected.unit);
    next.portion_units=[
      {unit:old.unit,base_amount:selected.default_amount,unit_amount:oldQuantity,default_amount:old.amount},
      ...rows.filter(row=>row!==selected).map(row=>({...row,base_amount:selected.default_amount,unit_amount:convert(oldQuantity,row.base_amount,row.unit_amount)}))
    ];
    next.portion_units=normalize(next,{strict:true});
    return next;
  }
  function decimal(n){
    const str=String(n),m=str.match(/^(\d+)(?:\.(\d+))?e([+-]?\d+)$/i);
    if(!m)return str;
    const digits=m[1]+(m[2]||''),point=m[1].length+Number(m[3]);
    return point<=0?'0.'+'0'.repeat(-point)+digits:point>=digits.length?digits+'0'.repeat(point-digits.length):digits.slice(0,point)+'.'+digits.slice(point);
  }
  return {normalize,choices,baseAmount,ratio,rebase,scaleMap,decimal,key};
})();
