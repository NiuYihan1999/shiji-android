"""Custom food units and immutable meal quantity snapshots."""
from pathlib import Path
ROOT=Path(__file__).resolve().parent

def enhance(h):
    def rep(old,new):
        nonlocal h
        if h.count(old)!=1:
            raise ValueError(f'portion model: expected 1 anchor for {old[:90]!r}, got {h.count(old)}')
        h=h.replace(old,new,1)
    def block(start,end,new):
        rep(h[h.index(start):h.index(end,h.index(start))],new)
    rep("const Model=(()=>{",(ROOT/'portion_units_v14.js').read_text(encoding='utf-8')+"\nconst Model=(()=>{")
    rep('validateNutrients(x.nutrients_per_basis,`${path}.nutrients_per_basis`);', '''validateNutrients(x.nutrients_per_basis,`${path}.nutrients_per_basis`);
      if(own(x,'portion_units'))PortionUnits.normalize(x,{strict:true});''')
    rep('({name,amount,unit,nutrients,notes,estimated=false},index)', '({name,amount,unit,nutrients,notes,estimated=false,portion_units},index)')
    rep('      if(estimated)Object.assign(food,estimateMetadata(notes));','''      food.portion_units=PortionUnits.normalize({...food,portion_units},{strict:true});
      if(estimated)Object.assign(food,estimateMetadata(notes));''')
    rep('function editFood(s,{foodId,expected,name,amount,unit,nutrients,notes,aliases,brand,groupId})','function editFood(s,{foodId,expected,name,amount,unit,nutrients,notes,aliases,brand,groupId,portion_units,rebaseRatio})')
    rep('    next.basis={...next.basis,amount:Number(amount),unit:normalizedUnit};','''    next.basis={...next.basis,amount:Number(amount),unit:normalizedUnit};
    if(portion_units!==undefined)next.portion_units=PortionUnits.normalize({...next,portion_units},{strict:true});
    else if(changedBasis&&unitLabel(normalizedUnit)!==unitLabel(basis.unit))next.portion_units=[];
    else if(previous.portion_units!==undefined)next.portion_units=PortionUnits.normalize(next,{strict:true});''')
    rep('    if(changedBasis||changedNutrients.length){','    if(changedBasis||changedNutrients.length||!same(next.portion_units,previous.portion_units)){')
    rep('      const ratio=changedBasis&&sameUnit?next.basis.amount/basis.amount:1;\n      const proportional=sameUnit&&nutrientKeys.every(k=>{','''      const ratio=changedBasis?(positive(rebaseRatio)?rebaseRatio:sameUnit?next.basis.amount/basis.amount:null):1;
      const proportional=positive(ratio)&&nutrientKeys.every(k=>{''')
    rep("        next.basis.prepared_or_dry='手动修改基准，原基准描述见编辑历史';","        if(!positive(rebaseRatio)||!proportional)next.basis.prepared_or_dry='手动修改基准，原基准描述见编辑历史';")
    rep('      record.source.basis={amount:basisAmount,unit:quantity.unit};','''      record.source.basis={amount:basisAmount,unit:quantity.unit};
      if(item.estimate.portion_units!==undefined)record.source.portion_units=PortionUnits.normalize({basis:record.source.basis,portion_units:item.estimate.portion_units},{strict:true});''')
    rep('      const lib=activeFoods(s).find(x=>x.food_id===i.foodId);','''      // The cart owns a copy of the selected revision. Do not resolve it against an edited/deleted library item.
      const lib=i.foodSnapshot?clone(i.foodSnapshot):activeFoods(s).find(x=>x.food_id===i.foodId);''')
    rep("      need(lib&&positive(Number(i.amount)),'食物或份量无效');\n      const ratio=Number(i.amount)/lib.basis.amount;",'''      need(lib&&lib.food_id===i.foodId&&positive(Number(i.amount)),'食物或份量无效');
      const consumedUnit=i.unit||lib.basis.unit;
      const baseAmount=PortionUnits.baseAmount(lib,Number(i.amount),consumedUnit);
      const ratio=baseAmount/lib.basis.amount;''')
    rep("      const nutrients=map(k=>scaled(lib.nutrients_per_basis[k],ratio)),known={};", '''      const scaledNutrients=PortionUnits.scaleMap(lib.nutrients_per_basis,ratio),scaledKnown=PortionUnits.scaleMap(lib.known_nutrient_subtotals,ratio);
      const nutrients=map(k=>num(scaledNutrients[k])?scaledNutrients[k]:null),known={};''')
    rep("const value=scaled(lib.known_nutrient_subtotals?.[k],ratio);","const value=scaledKnown[k];")
    rep("consumed_quantity:{amount:Number(i.amount),unit:lib.basis.unit,raw_or_cooked:","consumed_quantity:{amount:Number(i.amount),unit:consumedUnit,raw_or_cooked:")
    rep("source:{kind:'food_library',food_library_id:lib.food_id},assumptions:","source:{kind:'food_library',food_library_id:lib.food_id,basis:clone(lib.basis),portion_units:PortionUnits.normalize(lib),base_quantity:{amount:baseAmount,unit:lib.basis.unit}},assumptions:")
    block('  function usualAmounts(food) {','  function tabs(label,options)', '')
    block('    function choose(o) {','    function renderCart()', '''    let pickedUnit=null;
    function choose(o) {
      if(selected?.food_id===o.food_id)return;
      selected=JSON.parse(JSON.stringify(o));
      const basis=selected.basis;
      const options=[
        {label:'一份基准',unit:basis.unit,default_amount:basis.amount},
        {label:'半份基准',unit:basis.unit,default_amount:basis.amount/2},
        ...PortionUnits.normalize(selected)
      ].filter(row=>row.default_amount>0);
      pickedUnit=basis.unit;
      pick.hidden=false;
      pick.innerHTML='<div class="ef-section-title"><h3>'+esc(o.name)+'</h3><small>基准：'+esc(PortionUnits.decimal(basis.amount))+' '+esc(unitLabel(basis.unit))+'</small></div>'+
        '<div class="field ef-field"><label for="ef-portion">实际食用量</label><div class="ef-number-wrap ef-portion-row">'+
        '<input id="ef-portion" name="portion" inputmode="decimal" autocomplete="off" aria-describedby="ef-portion-unit" value="'+esc(PortionUnits.decimal(basis.amount))+'">'+
        '<button type="button" data-portion-step="1" aria-label="食用量加 1">+</button><button type="button" data-portion-step="-1" aria-label="食用量减 1">−</button>'+
        '<small id="ef-portion-unit" class="ef-unit ef-picked-unit">'+esc(unitLabel(basis.unit))+'</small></div></div>'+
        '<div class="ef-chips" role="group" aria-label="快捷选择食用量">'+options.map((row,i)=>'<button type="button" data-portion-choice="'+i+'" aria-pressed="false">'+(row.label?esc(row.label)+' · ':'')+esc(PortionUnits.decimal(row.default_amount))+' '+esc(unitLabel(row.unit))+'</button>').join('')+'</div>'+
        '<div class="ef-preview" aria-live="polite"></div><button class="btn secondary ef-add" type="button" data-act="addFood">'+App.icon('plus',18)+' 加入本餐</button>';
      const buttons=pick.querySelectorAll('[data-portion-choice]');
      const portion=form.elements.portion, preview=pick.querySelector('.ef-preview');
      const increase=pick.querySelector('[data-portion-step="1"]'), decrease=pick.querySelector('[data-portion-step="-1"]');
      const addButton=pick.querySelector('[data-act="addFood"]');
      function update() {
        const raw=portion.value.trim();
        if(raw.startsWith('-')&&Number(raw)<=0)portion.value='0';
        let quantity;
        try{
          quantity=amount(portion.value,'实际食用量：',true);
          if(quantity===0)preview.innerHTML=nutrientSummary({energy_kcal:0});
          else{
            const r=PortionUnits.ratio(selected,quantity,pickedUnit);
            preview.innerHTML=nutrientSummary(PortionUnits.scaleMap(selected.nutrients_per_basis,r),PortionUnits.scaleMap(selected.known_nutrient_subtotals,r));
          }
          addButton.disabled=quantity===0;
        }catch(e){preview.textContent=e.message;addButton.disabled=true;}
        decrease.disabled=!(quantity>0);
        increase.disabled=quantity===undefined&&raw!=='';
        buttons.forEach((btn,i)=>btn.setAttribute('aria-pressed',String(options[i].unit===pickedUnit&&options[i].default_amount===quantity)));
      }
      portion.addEventListener('input',update);
      for(const button of [increase,decrease])button.addEventListener('click',()=>{
        // Change only the whole part so stepping 1.1 down gives exactly 0.1.
        const [whole,fraction='']=portion.value.trim().split('.');
        const next=BigInt(whole||'0')+BigInt(button.dataset.portionStep);
        const digits=fraction.replace(/0+$/,'');
        portion.value=next<0?'0':String(next)+(digits?'.'+digits:'');
        portion.dispatchEvent(new Event('input',{bubbles:true}));
      });
      buttons.forEach((btn,i)=>btn.addEventListener('click',()=>{
        const row=options[i];
        pickedUnit=row.unit;portion.value=PortionUnits.decimal(row.default_amount);
        pick.querySelector('.ef-picked-unit').textContent=unitLabel(pickedUnit);
        portion.dispatchEvent(new Event('input',{bubbles:true}));
      }));
      update();foodList();
    }
''')
    rep("const q=amount(form.elements.portion.value,'实际食用量：');", """const q=amount(form.elements.portion.value,'实际食用量：',true);
      if(q===0)return;""")
    rep("      cart.push({payload:{foodId:selected.food_id,amount:q},name:selected.name,quantity:round(q)+' '+unitLabel(selected.basis.unit),nutrients:preview(selected,q)});",'''      const r=PortionUnits.ratio(selected,q,pickedUnit);
      cart.push({payload:{foodId:selected.food_id,foodSnapshot:JSON.parse(JSON.stringify(selected)),amount:q,unit:pickedUnit},name:selected.name,quantity:PortionUnits.decimal(q)+' '+unitLabel(pickedUnit),nutrients:PortionUnits.scaleMap(selected.nutrients_per_basis,r),known:PortionUnits.scaleMap(selected.known_nutrient_subtotals,r)});''')
    rep("  const amountText=(a,u)=> (num(a)?fmt(a,2):'')+' '+unit(u);", "  const amountText=(a,u)=> (num(a)?PortionUnits.decimal(a):'')+' '+unit(u);")
    rep("      const quantity=[Number.isFinite(q.amount)?round(q.amount):'',", "      const quantity=[Number.isFinite(q.amount)?PortionUnits.decimal(q.amount):'',")
    rep('</style>', '\n.ef-chips [data-portion-choice][aria-pressed="true"]{border-color:var(--accent,#1b7f66);font-weight:700;box-shadow:inset 0 0 0 1px currentColor}\n</style>') if h.count('</style>')==1 else None
    return h
