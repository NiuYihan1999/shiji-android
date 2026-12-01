// Offline planner: one editing session keeps the draft across all in-sheet views.
window.PlanViews=(()=>{
  const names=['碳水化合物','蛋白质','脂肪'];
  const colors=['#c19b4a','#ba795a','#619b82'];
  const esc=x=>App.esc(String(x??''));
  const clone=x=>JSON.parse(JSON.stringify(x));
  let session=null;
  const evaluate=config=>PlanBudget.evaluate(App.state,session.day,config||session.draft);
  const equal=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
  const validEnergy=PlanBudget.validEnergy;
  const format=(x,d=0)=>Number.isFinite(x)?String(Number(x.toFixed(d))):'—';
  const bg=id=>'style="--pv-photo:url(\'plans/'+esc(id)+'.webp\')"';
  const errorMarkup='<p class="pv-error" role="alert" hidden></p>';
  function heading(title,view){
    session.view=view;
    const body=App.modal(title,session.day+' · 此饮食日起生效');
    const wrap=document.createElement('div');wrap.className='pv';body.append(wrap);
    wrap.innerHTML=(view==='editor'?'':'<button type="button" class="pv-back text-btn">‹ 返回'+(view==='catalog'?'目标设置':'方案列表')+'</button>');
    if(view!=='editor')wrap.querySelector('.pv-back').onclick=()=>back();
    return wrap;
  }
  function fail(wrap,message){
    const el=wrap.querySelector('.pv-error');if(el){el.hidden=false;el.textContent=message;}else App.toast(message);
  }
  function clearError(wrap){
    const el=wrap.querySelector('.pv-error');if(el){el.hidden=true;el.textContent='';}
  }
  async function commit(wrap,config,message,onSuccess){
    if(!session||session.busy)return;
    clearError(wrap);
    let normalized;
    try{normalized=PlanBudget.validateConfig(config);}catch(e){fail(wrap,e.message);return;}
    const active=session,buttons=Array.from(wrap.querySelectorAll('button')),disabled=buttons.map(b=>b.disabled);
    active.busy=true;buttons.forEach(b=>b.disabled=true);
    try{
      const ok=await App.mutate(s=>Model.putPlan(s,{day:active.day,config:normalized,expected:active.expected}),message);
      if(!ok||session!==active)return;
      const row=Model.planAt(App.state,active.day);
      active.expected=row?Model.customToken(row):null;
      active.draft=clone(normalized);active.original=clone(normalized);
      active.raw=null;active.profileRaw=null;
      onSuccess();
    }finally{
      active.busy=false;buttons.forEach((b,i)=>{if(b.isConnected)b.disabled=disabled[i];});
    }
  }
  function currentConfig(){
    const raw=session.raw;
    if(!raw)return PlanBudget.validateConfig(session.draft);
    const value=Number(raw.energy),ratios=raw.ratios.map(Number);
    if(raw.energy.trim()===''||!validEnergy(value))throw Error('请填写有效的每日基础热量（大于 0，最多 30000 kcal）。');
    if(raw.ratios.some(x=>x.trim()==='')||ratios.some(x=>!Number.isFinite(x)||x<0||x>100))throw Error('请输入 0–100 的三个营养比例。');
    if(Math.abs(ratios.reduce((a,b)=>a+b,0)-100)>1e-6)throw Error('三项比例的合计必须为 100%。');
    return PlanBudget.validateConfig({...session.draft,
      energyOverride:raw.autoEnergy?null:value,
      ratiosOverride:raw.presetRatios?null:ratios,
    });
  }
  function editor(){
    const e=evaluate(),wrap=heading('每日目标','editor');
    if(!session.raw)session.raw={energy:String(e.baseEnergy),autoEnergy:session.draft.energyOverride==null,ratios:e.ratios.map(String),presetRatios:session.draft.ratiosOverride==null};
    const raw=session.raw;
    wrap.innerHTML=`<button type="button" class="pv-current pv-photo" ${bg(e.plan.id)} data-catalog>
      <span><small>当前饮食方案</small><strong data-current-name>${esc(e.custom?'自定义':e.plan.name)}</strong><small data-current-intro>${e.custom?'基于 '+esc(e.plan.name):esc(e.plan.intro)}</small></span><span class="pv-arrow" aria-hidden="true">›</span></button>
      <section class="pv-block"><div class="pv-section-head"><h3>每日基础热量</h3><button type="button" class="text-btn pv-reset" data-recommended>使用推荐热量</button></div>
      <label class="pv-energy"><input name="energy" aria-label="每日基础热量" type="number" inputmode="decimal" step="any" min="0" max="30000" value="${esc(raw.energy)}"><span>kcal</span></label>
      <p class="pv-note">推荐 ${format(e.recommendedEnergy)} kcal · <span data-energy-mode></span>。当天记录的运动另加。</p><p data-energy-error class="pv-note pv-bad" role="status" hidden>每日基础热量须大于 0，最多 30000 kcal。</p>
      <p class="pv-note">${esc(e.method||'')}</p></section>
      <section class="pv-block"><div class="pv-section-head"><h3>营养素分配</h3><button type="button" class="text-btn pv-reset" data-ratio-reset>恢复方案比例</button></div>
      <div class="pv-macro-head"><span>营养素</span><span>热量比例</span><span>目标克数</span></div>
      ${names.map((name,i)=>`<label class="pv-macro"><span><i style="background:${colors[i]}"></i>${name}</span><span class="pv-ratio"><input type="number" inputmode="decimal" min="0" max="100" step="any" aria-label="${name}比例" data-ratio="${i}" value="${esc(raw.ratios[i])}"><small>%</small></span><strong data-gram="${i}">—</strong></label>`).join('')}
      <p class="pv-total" data-total aria-live="polite"></p></section>
      ${errorMarkup}
      <button type="button" class="btn primary full" data-save>保存每日目标</button>
      <p class="pv-note pv-footer-note">目标从所选饮食日起生效。热量估算适用于一般成年人。</p>`;
    const energy=wrap.querySelector('[name=energy]'),ratios=Array.from(wrap.querySelectorAll('[data-ratio]'));
    function preview(){
      const r=raw.ratios.map(Number),v=Number(raw.energy);
      const valid=raw.ratios.every(x=>x.trim()!=='')&&r.every(x=>Number.isFinite(x)&&x>=0&&x<=100);
      const total=r.reduce((a,b)=>a+b,0),remaining=100-total,complete=valid&&Math.abs(remaining)<=1e-6;
      const sum=wrap.querySelector('[data-total]');
      sum.classList.toggle('pv-bad',!complete);
      sum.textContent=!valid?'请填写三个有效百分比':complete?'比例合计 100% · 已分配完成':'比例合计 '+format(total,2)+'% · '+(remaining>0?'剩余 '+format(remaining,2)+'%':'超出 '+format(-remaining,2)+'%');
      const g=valid&&validEnergy(v)?PlanBudget.grams(v,r):null;
      wrap.querySelectorAll('[data-gram]').forEach((el,i)=>el.textContent=g?format(g[i],1)+' g':'—');
      wrap.querySelector('[data-energy-mode]').textContent=raw.autoEnergy?'沿用建议热量':'手动设定';
      const custom=!raw.presetRatios;
      wrap.querySelector('[data-current-name]').textContent=custom?'自定义':e.plan.name;
      wrap.querySelector('[data-current-intro]').textContent=custom?'基于 '+e.plan.name:e.plan.intro;
      wrap.querySelector('[data-energy-error]').hidden=validEnergy(v);
      wrap.querySelector('[data-save]').disabled=!complete||!validEnergy(v);
    }
    energy.oninput=()=>{raw.energy=energy.value;raw.autoEnergy=false;clearError(wrap);preview();};
    ratios.forEach((el,i)=>el.oninput=()=>{
      raw.ratios[i]=el.value;
      raw.presetRatios=raw.ratios.every(x=>x.trim()!=='')&&equal(raw.ratios.map(Number),e.recommendedRatios);
      clearError(wrap);preview();
    });
    wrap.querySelector('[data-recommended]').onclick=()=>{raw.energy=String(e.recommendedEnergy);raw.autoEnergy=true;energy.value=raw.energy;preview();clearError(wrap);};
    wrap.querySelector('[data-ratio-reset]').onclick=()=>{raw.ratios=e.recommendedRatios.map(String);raw.presetRatios=true;ratios.forEach((el,i)=>el.value=raw.ratios[i]);preview();clearError(wrap);};
    wrap.querySelector('[data-catalog]').onclick=()=>{
      try{session.draft=currentConfig();session.raw=null;catalog();}catch(err){fail(wrap,err.message);}
    };
    wrap.querySelector('[data-save]').onclick=()=>{
      try{commit(wrap,currentConfig(),'已保存每日目标',()=>finish());}catch(err){fail(wrap,err.message);}
    };
    preview();
  }
  function catalog(){
    const e=evaluate(),wrap=heading('饮食方案','catalog');
    if(!session.profileRaw)session.profileRaw={height:String(session.draft.heightCm??''),weight:String(session.draft.weightKg??''),mode:session.draft.weightMode};
    const raw=session.profileRaw;
    wrap.insertAdjacentHTML('beforeend',`<section class="pv-block pv-profile">
      <div class="pv-section-head"><h3>基础资料 <small>选填</small></h3><button type="button" class="text-btn pv-reset" data-save-profile>保存资料</button></div>
      <div class="pv-profile-fields"><label>身高<span><input type="number" inputmode="decimal" step="any" aria-label="身高" name="height" value="${esc(raw.height)}" placeholder="选填"><small>cm</small></span></label>
      <label>固定体重<span><input type="number" inputmode="decimal" step="any" aria-label="固定体重" name="weight" value="${esc(raw.weight)}" placeholder="选填"><small>kg</small></span></label></div>
      <div class="pv-choice" role="group" aria-label="体重来源"><button type="button" data-mode="latest">沿用最新体重</button><button type="button" data-mode="fixed">使用固定体重</button></div>
      <p class="pv-note">最新记录：${Number.isFinite(e.latestWeight)?format(e.latestWeight,1)+' kg':'暂无'}</p></section>
      ${errorMarkup}
      <div class="pv-section-head pv-catalog-head"><h3>可选饮食方案</h3></div>
      <div class="pv-catalog">${PlanBudget.plans.map(p=>`<button type="button" data-plan="${esc(p.id)}" class="pv-photo pv-tile" ${bg(p.id)}><span><strong>${esc(p.name)}</strong><small>${esc(p.intro)}</small></span>${p.id===session.draft.planId?'<span class="pv-selected">当前基础方案</span>':'<span class="pv-arrow" aria-hidden="true">›</span>'}</button>`).join('')}</div>`);
    const height=wrap.querySelector('[name=height]'),weight=wrap.querySelector('[name=weight]');
    height.oninput=()=>{raw.height=height.value;clearError(wrap);};
    weight.oninput=()=>{raw.weight=weight.value;clearError(wrap);};
    function modes(){
      wrap.querySelectorAll('[data-mode]').forEach(b=>b.setAttribute('aria-pressed',String(b.dataset.mode===raw.mode)));
      weight.disabled=raw.mode==='latest';
    }
    wrap.querySelectorAll('[data-mode]').forEach(b=>b.onclick=()=>{raw.mode=b.dataset.mode;modes();});
    modes();
    wrap.querySelector('[data-save-profile]').onclick=()=>{
      try{commit(wrap,profileConfig(),'已保存基础资料及当前目标',()=>catalog());}catch(err){fail(wrap,err.message);}
    };
    wrap.querySelectorAll('[data-plan]').forEach(b=>b.onclick=()=>{
      try{session.draft=profileConfig();session.profileRaw=null;detail(b.dataset.plan);}catch(err){fail(wrap,err.message);}
    });
  }
  function profileConfig(){
    const raw=session.profileRaw;
    return raw?PlanBudget.validateConfig({...session.draft,heightCm:raw.height.trim()===''?null:Number(raw.height),weightKg:raw.weight.trim()===''?null:Number(raw.weight),weightMode:raw.mode}):PlanBudget.validateConfig(session.draft);
  }
  function detail(id){
    session.detailId=id;
    const selected=evaluate(),plan=PlanBudget.plans.find(p=>p.id===id);
    if(!plan){catalog();return;}
    const preset={...session.draft,planId:id,ratiosOverride:null};
    const target=evaluate(preset),active=id===session.draft.planId&&!selected.custom;
    const wrap=heading('方案详情','detail'),energy=selected.baseEnergy;
    const grams=PlanBudget.grams(energy,target.recommendedRatios);
    const photo=PLAN_PHOTO_CREDITS[id];
    wrap.insertAdjacentHTML('beforeend',`<section class="pv-photo pv-detail-hero" ${bg(plan.id)}><div><small>饮食方案</small><strong>${esc(plan.name)}</strong></div><button type="button" class="btn pv-select" data-select ${active?'disabled':''}>${active?'已选择该方案':'选择该方案'}</button></section>
      <section class="pv-block"><div class="pv-section-head"><h3>推荐营养比例</h3></div><p class="pv-note">${'按当前每日基础热量 '+format(energy,1)+' kcal 计算'}</p>
      ${target.recommendedRatios.map((r,i)=>`<div class="pv-bar"><div><span>${names[i]} <b>${format(r,1)}%</b></span><strong>${format(grams[i],1)} g</strong></div><div class="pv-track"><i style="width:${Math.max(0,Math.min(100,r))}%;background:${colors[i]}"></i></div></div>`).join('')}</section>
      <section class="pv-block pv-description"><h3>方案介绍</h3>${(Array.isArray(plan.details)?plan.details:[plan.details]).filter(Boolean).map(p=>'<p>'+esc(p)+'</p>').join('')}${plan.source?'<div class="pv-source"><strong>参考来源</strong><p>'+esc(plan.source)+'</p></div>':''}<details class="pv-credit"><summary>图片署名</summary><p>${esc(photo.title)} · ${esc(photo.license)}。食记已裁切、调色并转为 WebP。</p><p>${esc(photo.source)}</p><p>${esc(photo.licenseUrl)}</p></details></section>${errorMarkup}`);
    wrap.querySelector('[data-select]').onclick=()=>commit(wrap,preset,'已选择'+plan.name,()=>editor());
  }
  function finish(){session=null;App.closeModal();}
  function dirty(s){
    const original=s.original;
    if(!equal(s.draft,original))return true;
    if(s.raw){
      const previous=evaluate(original),raw=s.raw;
      if(raw.autoEnergy!==(original.energyOverride===null)||raw.presetRatios!==(original.ratiosOverride===null))return true;
      if(raw.energy!==String(previous.baseEnergy)||!equal(raw.ratios,previous.ratios.map(String)))return true;
    }
    if(!s.profileRaw)return false;
    return !equal(s.profileRaw,{height:String(original.heightCm??''),weight:String(original.weightKg??''),mode:original.weightMode});
  }
  async function closeRoot(){
    if(!session||session.busy||session.confirming)return;
    const active=session;
    if(dirty(active)){
      active.confirming=true;
      try{
        const ok=await App.confirmAction({title:'放弃未保存的目标更改？',description:'未保存的资料及目标不会应用到饮食日。',confirmLabel:'放弃更改',cancelLabel:'继续编辑'});
        if(!ok||session!==active)return;
      }finally{active.confirming=false;}
    }
    finish();
  }
  function back(){
    if(!session||!document.querySelector('#sheet[open] .pv')){session=null;return false;}
    if(session.busy)return true;
    if(session.view==='detail')catalog();
    else if(session.view==='catalog'){
      const wrap=document.querySelector('#sheet .pv');
      try{session.draft=profileConfig();session.profileRaw=null;session.raw=null;editor();}catch(err){fail(wrap,err.message);}
    }else closeRoot();
    return true;
  }
  function open(day){
    const row=Model.planAt(App.state,day);
    const config=PlanBudget.validateConfig(row?.plan??PlanBudget.defaults());
    session={day,original:clone(config),draft:clone(config),expected:row?Model.customToken(row):null,busy:false,raw:null,profileRaw:null};
    editor();
  }
  function close(){
    if(!session||!document.querySelector('#sheet[open] .pv'))return false;
    closeRoot();return true;
  }
  return {open,back,close};
})();
