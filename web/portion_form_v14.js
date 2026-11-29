    // All rows belong to this one editor. Neither editing the conversion
    // equations nor confirming a rebase writes to JournalStore.
    const portionRows=form.querySelector('.portion-editor-rows');
    const portionAdd=form.querySelector('.portion-editor-add');
    let trackedBasis=editing?{amount:original.basis.amount,unit:original.basis.unit}:null;
    let rebaseRatio=editing?1:null,convertedBasis=false;
    const sameDraftBasis=(a,b)=>!!a&&!!b&&a.amount===b.amount&&PortionUnits.key(a.unit)===PortionUnits.key(b.unit);
    const rowControl=(row,key)=>row.querySelector('[data-portion-field="'+key+'"]');
    function updatePortionLabels(){
      const label=unitLabel(form.elements.unit.value.trim());
      for(const el of portionRows.querySelectorAll('[data-portion-base-label]'))el.textContent=label;
      for(const row of portionRows.children){
        row.querySelector('[data-portion-default-label]').textContent=rowControl(row,'unit').value.trim()||'自定义单位';
      }
    }
    function portionField(label,key,value,numericField){
      return '<label class="field ef-field"><span>'+esc(label)+'</span><input data-portion-field="'+key+'" '+(numericField?'inputmode="decimal"':'maxlength="16"')+' autocomplete="off" value="'+esc(value)+'"></label>';
    }
    function appendPortionRow(item=null){
      const row=document.createElement('div');
      row.className='portion-editor-row';
      const initialBase=form.elements.amount.value.trim()||'100';
      row.innerHTML='<div class="portion-row-head"><strong>分量单位</strong><div class="portion-row-actions">'+
        '<button type="button" class="portion-rebase" title="转换为基准单位" aria-label="转换为基准单位"><svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M7 20V4m-4 4 4-4 4 4m6-4v16m-4-4 4 4 4-4"/></svg><span>转为基准</span></button>'+
        '<button type="button" class="portion-remove" title="移除此分量单位" aria-label="移除此分量单位">'+App.icon('trash',18)+'</button></div></div>'+
        '<div class="portion-equation"><div class="portion-equation-side">'+portionField('基准单位数量','base_amount',item?displayNumber(item.base_amount):initialBase,true)+'<small data-portion-base-label></small></div><span class="portion-equals" aria-hidden="true">=</span>'+
        '<div class="portion-equation-side">'+portionField('自定义数量','unit_amount',item?displayNumber(item.unit_amount):'1',true)+portionField('自定义单位','unit',item?.unit||'',false)+'</div></div>'+
        '<div class="portion-default">'+portionField('默认选用数量','default_amount',item?displayNumber(item.default_amount):'1',true)+'<small data-portion-default-label></small></div>';
      row.querySelector('.portion-remove').onclick=()=>{row.remove();clearError(body);};
      row.querySelector('.portion-rebase').onclick=()=>convertPortionRow(row);
      portionRows.append(row);
      updatePortionLabels();
      return row;
    }
    function readPortionRows(q,unit){
      const values=[...portionRows.children].map((row,index)=>{
        const prefix='分量单位 '+(index+1)+'：';
        return {
          unit:rowControl(row,'unit').value.trim(),
          base_amount:amount(rowControl(row,'base_amount').value,prefix+'基准单位数量'),
          unit_amount:amount(rowControl(row,'unit_amount').value,prefix+'自定义数量'),
          default_amount:amount(rowControl(row,'default_amount').value,prefix+'默认选用数量')
        };
      });
      return PortionUnits.normalize({basis:{amount:q,unit},portion_units:values},{strict:true});
    }
    async function convertPortionRow(row){
      clearError(body);
      if(form.querySelector('[type=submit]').disabled)return;
      try{
        const d=data(form),q=amount(d.amount,'基准数量：'),unit=d.unit.trim();
        if(!unit)throw Error('请填写基准单位');
        const portions=readPortionRows(q,unit),index=[...portionRows.children].indexOf(row);
        const selected=portions.find(p=>PortionUnits.key(p.unit)===PortionUnits.key(rowControl(row,'unit').value.trim()));
        if(index<0||!selected)throw Error('请检查自定义分量单位。');
        const before={basis:{amount:q,unit},nutrients_per_basis:readNutrients(d,'n',true),portion_units:portions};
        const next=PortionUnits.rebase(before,selected.unit);
        const factor=PortionUnits.ratio(before,selected.default_amount,selected.unit);
        const displayedNutrients=nutrients.map(([key])=>{
          const v=next.nutrients_per_basis[key];
          const display=key==='energy_kcal'&&d.nenergyUnit==='kJ'&&Number.isFinite(v)?v*4.184:v;
          if(Number.isFinite(v)&&!Number.isFinite(display))throw Error('营养换算超出支持范围');
          return [key,displayNumber(display)];
        });
        const accepted=await App.confirmAction({
          title:'转换为基准单位？',
          description:'将自动换算营养值和其他分量关系，原基准单位会保留为自定义分量单位。',
          counts:[['原基准',displayNumber(q)+' '+unitLabel(unit)],['新基准',displayNumber(next.basis.amount)+' '+unitLabel(next.basis.unit)]],
          note:'转换只修改当前窗口的草稿，保存后才生效。',
          confirmLabel:'确认转换'
        });
        if(!accepted||!form.isConnected||!body.closest('dialog')?.hasAttribute('open'))return;
        rebaseRatio=sameDraftBasis(before.basis,trackedBasis)&&Number.isFinite(rebaseRatio)?rebaseRatio*factor:null;
        trackedBasis={...next.basis};
        convertedBasis=true;
        set('amount',displayNumber(next.basis.amount));set('unit',next.basis.unit);
        for(const [key,value] of displayedNutrients)set('n'+key,value);
        portionRows.replaceChildren();
        for(const item of next.portion_units)appendPortionRow(item);
        updateBasis();
        clearError(body);
        portionAdd.focus({preventScroll:true});
      }catch(err){
        showError(body,err);
        body.querySelector('.ef-error')?.scrollIntoView({block:'nearest'});
      }
    }
    portionAdd.onclick=()=>{
      const row=appendPortionRow();
      rowControl(row,'unit').focus();
      clearError(body);
    };
    if(editing){
      for(const item of PortionUnits.normalize(original))appendPortionRow(item);
    }
