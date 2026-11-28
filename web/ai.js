const ShijiAI = (() => {
  'use strict';
  const MAX_TURNS = 6, MODEL_KEY = "shiji.ai.model", EFFORT_KEY = "shiji.ai.efforts";
  const AUTO = "auto";
  const validEffort=e=>typeof e==='string'&&/^[a-z][a-z0-9_]{0,31}$/.test(e)&&e!=='auto'&&e!=='null';
  const effortNames={none:'无推理',minimal:'极低 · Minimal',low:'低 · Low',medium:'中 · Medium',high:'高 · High',xhigh:'超高 · XHigh',max:'最大 · Max',ultra:'极致 · Ultra'};
  const effortName=e=>validEffort(e)?(Object.prototype.hasOwnProperty.call(effortNames,e)?effortNames[e]:e):'未知';
  function savedEfforts(){try{const raw=JSON.parse(localStorage.getItem(EFFORT_KEY)||'{}');return raw&&typeof raw==='object'?raw:{};}catch(_){return {};}}
  function rememberEffort(slug,value){if(!slug)return;const prefs=savedEfforts();prefs[slug]=value;try{localStorage.setItem(EFFORT_KEY,JSON.stringify(prefs));}catch(_){}}
  function responseLabel(m){
    if(!m?.selectedModel)return '服务未提供本次使用的模型信息。';
    const sent=m.selectedModel+' · '+(m.selectedEffort?effortName(m.selectedEffort):'服务默认档位');
    if(m.selectedModel===m.actualModel && m.selectedEffort && m.selectedEffort===m.actualEffort)
      return '本次使用 '+sent;
    if(!m.actualModel&&!m.actualEffort)return '已按 '+sent+' 提交。服务未另行报告实际档位。';
    const actual=[m.actualModel,m.actualEffort&&effortName(m.actualEffort)].filter(Boolean).join(' · ');
    return '已按 '+sent+' 提交。服务返回 '+actual+(m.actualEffort?'。':'，未注明实际档位。');
  }
  const photoRequests=new Map();
  let viewer=null;
  function preferredModel() { try {return localStorage.getItem(MODEL_KEY)||AUTO;}catch(_){return AUTO;} }
  function rememberModel(slug) {try{localStorage.setItem(MODEL_KEY,slug);}catch(_){} }
  function release(photos) {const ids=[...new Set(photos.map(p=>p?.id).filter(id=>typeof id==="string"&&!draft?.images.some(p=>p.id===id)))];if(ids.length)try{native()?.releasePhotos(JSON.stringify(ids));}catch(_){} }
  function requestId(type) {return "shiji-ai-"+type+"-"+Date.now()+"-"+(++serial);}
  let draft = null, current = null, serial = 0;
  const native = () => window.ShijiNative;
  const connected = () => { try { return !!native()?.isConnected(); } catch(_) { return false; } };
  const ready = () => !!native() && typeof native().estimate === 'function';
  const element = (tag, cls, value) => {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (value !== undefined) n.textContent = value;
    return n;
  };
  const button = (value, cls = 'btn secondary') => {
    const n = element('button', cls, value);
    n.type = 'button'; return n;
  };
  function field(title, input) {
    const n = element('label','ai-field');
    n.append(element('span', '',title),input);return n;
  }
  function newDraft() {
    return {day:App.day, time:DietClock.defaultMealTime(App.state,App.day), description:'', images:[], history:[], question:'', answer:'',model:preferredModel()};
  }
  function mounted(c) { return !!c && current===c && c.host.isConnected && document.querySelector('#sheet').open; }
  function stop(c) {
    if (!c?.pending) return;
    const id=c.pending.id;
    c.pending=null;
    try { native()?.cancel(id); } catch (_) {}
  }
  function closeViewer() {
    if (!viewer) return false;
    const v=viewer;viewer=null;
    if(v.resize)window.removeEventListener("resize",v.resize);
    if(v.dialog.open)v.dialog.close();
    v.dialog.remove();
    if(v.origin?.isConnected)v.origin.focus({preventScroll:true});
    return true;
  }
  function back() { return closeViewer(); }
  function deactivate() {
    closeViewer();stop(current);
    if(current?.modelRequest){try{native()?.cancel(current.modelRequest);}catch(_){}current.modelRequest=null;}
    for(const [id,owner] of photoRequests)if(owner===current)photoRequests.delete(id);
    current=null;
  }
  function discard() {deactivate();const photos=draft?.images.slice()||[];draft=null;release(photos);}
  function showPhoto(d, index, origin) {
    closeViewer();
    if(!d.images[index])return;
    if(typeof native()?.viewPhotos==='function'){
      try{native().viewPhotos(JSON.stringify(d.images.map(p=>p.id)),d.images[index].id);return;}catch(_){}
    }
    const dialog=element('dialog','ai-viewer');dialog.setAttribute('aria-label','照片预览');
    const label=element('strong','ai-viewer-label');
    const close=button('关闭','ai-viewer-button');close.setAttribute('aria-label','关闭照片预览');
    const top=element('header','ai-viewer-top');top.append(label,close);
    const stage=element('div','ai-viewer-stage');
    const img=element('img','ai-viewer-image');img.draggable=false;stage.append(img);
    const prev=button('上一张','ai-viewer-button'),next=button('下一张','ai-viewer-button');
    const minus=button('−','ai-viewer-button'),plus=button('+','ai-viewer-button'),reset=button('适应','ai-viewer-button');
    minus.setAttribute('aria-label','缩小');plus.setAttribute('aria-label','放大');reset.setAttribute('aria-label','恢复适应屏幕');
    const footer=element('footer','ai-viewer-tools');footer.append(prev,minus,reset,plus,next);
    dialog.append(top,stage,footer);document.body.append(dialog);
    let zoom=1,baseW=0,baseH=0;
    const size=()=>{img.style.width=(baseW*zoom)+'px';img.style.height=(baseH*zoom)+'px';minus.disabled=zoom<=1;plus.disabled=zoom>=5;};
    const fit=()=>{if(!img.naturalWidth||!img.naturalHeight)return;const scale=Math.min(stage.clientWidth/img.naturalWidth,stage.clientHeight/img.naturalHeight,1);baseW=img.naturalWidth*scale;baseH=img.naturalHeight*scale;size();};
    function setZoom(z){zoom=Math.max(1,Math.min(5,z));size();}
    function draw() {
      const p=d.images[index];if(!p)return;
      label.textContent='照片 '+(index+1)+' / '+d.images.length;
      img.alt='照片 '+(index+1)+(p.name?'：'+p.name:'');img.src=p.url;
      prev.disabled=index===0;next.disabled=index===d.images.length-1;zoom=1;fit();
      stage.scrollTop=stage.scrollLeft=0;
    }
    img.onload=fit;img.onerror=()=>{img.alt='无法打开原始照片'+(d.images[index]?.name?'：'+d.images[index].name:'');};
    close.onclick=closeViewer;prev.onclick=()=>{if(index>0){index--;draw();}};next.onclick=()=>{if(index<d.images.length-1){index++;draw();}};
    plus.onclick=()=>setZoom(zoom*1.5);minus.onclick=()=>setZoom(zoom/1.5);reset.onclick=()=>setZoom(1);
    img.ondblclick=()=>setZoom(zoom===1?2:1);
    dialog.addEventListener('cancel',e=>{e.preventDefault();closeViewer();});
    dialog.addEventListener('keydown',e=>{if(e.key==='ArrowLeft'){e.preventDefault();prev.click();}if(e.key==='ArrowRight'){e.preventDefault();next.click();}});
    const resize=()=>fit();window.addEventListener('resize',resize);
    dialog.addEventListener('close',()=>{window.removeEventListener('resize',resize);if(viewer?.dialog===dialog)closeViewer();});
    viewer={dialog,origin,resize};dialog.showModal();draw();close.focus();
  }
  function open() {
    if (!App.state) return;
    deactivate();
    if (!draft || (!draft.description.trim()&&!draft.images.length&&!draft.question&&!draft.history.length)) draft=newDraft();
    const d=draft;
    if(d.day!==App.day){
      d.day=App.day;d.time=DietClock.defaultMealTime(App.state,App.day);
      d.history=[];d.question='';d.answer='';d.metadata=null;
    }
    const body=App.modal('AI 营养估算','描述吃过的食物，或拍下餐食和营养标签。');
    const host=element('div','ai-panel');
    const c={host,pending:null,loading:false,d,modelRequest:null,models:[],catalogState:"idle"};current=c;
    const auth=element('section','ai-auth'), authInfo=element('div','ai-auth-info');
    const state=element('strong'), authHint=element('small'), account=button('使用 ChatGPT 登录');
    authInfo.append(state,authHint);auth.append(authInfo,account);
    const usage=button('查看 ChatGPT 套餐额度','btn ghost');
    usage.onclick=async()=>{if(!await App.confirmAction({title:'查看 ChatGPT 套餐额度',description:'将在浏览器中打开 ChatGPT 的额度页面；可能需要登录。是否继续？',confirmLabel:'打开浏览器',cancelLabel:'取消'}))return;if(!mounted(c))return;try{native()?.manageUsage();}catch(_){status('未能打开用量页面，请重试。',true);}};
    usage.hidden=typeof native()?.manageUsage!=='function';
    const modelBox=element('section','ai-model'),model=element('select'),refresh=button('刷新','btn secondary'),modelHint=element('p','ai-small');
    const modelRow=element('div','ai-model-row');modelRow.append(field('估算模型',model),refresh);
    const effort=element('select'), effortHint=element('p','ai-small'), resolved=element('p','ai-resolved'), lastUsed=element('p','ai-small ai-last-used');
    resolved.setAttribute('role','status');lastUsed.setAttribute('role','status');
    modelHint.setAttribute('role','status');modelBox.append(modelRow,modelHint,field('推理强度',effort),effortHint,resolved,lastUsed);
    const day=element('time','ai-diary-day',d.day);day.dateTime=d.day;
    const dayField=element('div','ai-field');dayField.append(element('span','','饮食日（随日记）'),day);
    const time=element('input');time.type='time';time.required=true;time.value=d.time;
    const meta=element('div','ai-meta');meta.append(dayField,field('用餐时间',time));const dateHint=element('p','ai-small');
    const desc=element('textarea');desc.rows=4;desc.maxLength=5000;desc.value=d.description;
    desc.placeholder='如：午餐，一碗牛肉面，喝了一半汤；包装标签见照片。';
    const take=button('拍照'), pick=button('从相册选择'), clear=button('清空照片','btn ghost');
    const photoTools=element('div','ai-photo-tools');photoTools.append(take,pick,clear);
    const photos=element('div','ai-photos'), photoHint=element('p','ai-small');
    const follow=element('section','ai-followup');
    const question=element('p','ai-question'), answer=element('textarea');answer.rows=3;answer.maxLength=1200;
    answer.placeholder='补充份量、餐别或其他信息…';answer.value=d.answer;
    follow.append(element('h3','ai-title','需要补充的信息'),question,field('你的回答',answer));
    const past=element('details','ai-history'), history=element('div');past.append(element('summary','','查看已补充信息'),history);
    const notice=element('p','ai-status');notice.setAttribute('aria-live','polite');notice.hidden=true;
    const send=button('开始估算','btn primary'), cancel=button('取消请求','btn secondary');
    const clearDraft=button('清空本次内容','btn ghost');
    const ops=element('div','ai-operations');ops.append(send,cancel);
    const footer=element('div','ai-footer');footer.append(ops,clearDraft);
    const privacy=element('p','ai-privacy','开始估算后，本次文字和所选照片的原始文件将发送到 OpenAI。结果只在核对并确认保存后记入本机。');
    host.append(auth,usage,modelBox,meta,dateHint,field('食物描述（选填，可只拍照）',desc),element('h3','ai-title','照片'),photoTools,photos,photoHint,past,follow,notice,privacy,footer);
    body.append(host);
    function status(message='',error=false) {
      notice.textContent=message;notice.hidden=!message;notice.classList.toggle('is-error',error);notice.setAttribute('role',error?'alert':'status');
    }
    function syncDraft() {
      d.day=App.day;d.time=time.value;d.description=desc.value;d.answer=answer.value;
    }
    function forgetFollowup() {
      if (d.question || d.history.length) {
        d.history=[];d.question='';d.answer='';answer.value='';
        status('已修改原始内容，将重新估算。');
      }
    }
    let lastPhotoSignature = '';
    function photoRender() {
      const unchanged=lastPhotoSignature && lastPhotoSignature.images.length===d.images.length && lastPhotoSignature.images.every((photo,i)=>photo===d.images[i]) && lastPhotoSignature.pending===!!c.pending && lastPhotoSignature.loading===c.loading;
      if (unchanged) return;
      lastPhotoSignature={images:d.images.slice(),pending:!!c.pending,loading:c.loading};
      photos.replaceChildren();
      d.images.forEach((photo,index)=>{
        const tile=element('div','ai-thumb'), image=element('img');image.src=photo.previewUrl||photo.url;image.alt='照片 '+(index+1)+(photo.name?'：'+photo.name:'');image.loading='lazy';
        const view=button('','ai-thumb-view');view.setAttribute('aria-label','查看'+image.alt);view.append(image);view.onclick=()=>showPhoto(d,index,view);
        image.onerror=()=>{image.onerror=null;image.src=photo.url;};
        const remove=button('×','ai-remove');remove.setAttribute('aria-label','移除照片 '+(index+1));
        remove.onclick=()=>{if(c.pending||c.loading)return;forgetFollowup();const removed=d.images.splice(index,1);release(removed);photoRender();render();};
        remove.disabled=!!c.pending||c.loading;
        tile.append(view,remove);photos.append(tile);
      });
      photoHint.textContent=c.loading?'正在添加原始照片…':d.images.length+' 张 · 点击照片查看原图，可继续添加。';
    }
    function render() {
      if (!mounted(c)) return;
      const busy=!!c.pending||c.loading;
      const logged=connected(), available=ready();
      state.textContent=available?(logged?'已连接 ChatGPT':'尚未连接 ChatGPT'):'ChatGPT 连接不可用';
      authHint.textContent=logged?'使用套餐额度进行营养估算':'将在 OpenAI 官方页面登录并授权连接；估算使用套餐额度。';
      account.textContent=logged?'退出登录':'使用 ChatGPT 登录';account.disabled=busy||!available;
      follow.hidden=!d.question;question.textContent=d.question;
      past.hidden=!d.history.length;
      history.replaceChildren();
      for (const pair of d.history) { history.append(element('p','','问题：'+pair.question),element('p','','回答：'+pair.answer)); }
      time.disabled=desc.disabled=answer.disabled=busy;
      try{const wall=DietClock.fromDietSelection(App.state,d.day,d.time).wall;
        dateHint.textContent=wall?'实际日期 '+wall.day+' · 饮食日分界 '+DietClock.cutoff(App.state):'饮食日分界 '+DietClock.cutoff(App.state);}
      catch(_){dateHint.textContent='饮食日分界 '+DietClock.cutoff(App.state);}
      take.disabled=pick.disabled=busy||typeof native()?.pickPhotos!=='function';
      model.disabled=busy;refresh.disabled=busy||!logged||typeof native()?.models!=='function'||!!c.modelRequest;
      modelRender();
      clear.disabled=busy||!d.images.length;
      clearDraft.disabled=busy;
      send.textContent=c.pending?.type==='estimate'?'估算中…':d.question?'提交补充信息':'开始估算';
      send.disabled=busy||modelBlocked()||!logged||!available||(!d.description.trim()&&!d.images.length)||(!!d.question&&!d.answer.trim());
      cancel.hidden=!c.pending || c.pending.type==='logout';
      photoRender();
    }
    c.render=render;c.status=status;
    function begin(type, request, pendingHistory) {
      if (!mounted(c)||c.pending||c.loading) return;
      const id=requestId(type);
      c.pending={id,type,pendingHistory};status(type==='estimate'?'正在估算，请稍候…':'正在处理连接…');render();
      try {
        if (type==='estimate') native().estimate(id,request);
        else native()[type](id);
      } catch (err) {
        c.pending=null;status('操作未能启动，请重试。',true);render();
      }
    }
    c.onResult=(p, ok, result)=>{
      if (!mounted(c)) return;
      if (!ok) {
        const message=typeof result==='string'?result:result?.message;
        status(typeof message==='string'&&message.trim()?message.slice(0,600):'请求失败；内容仍保留，请重试。',true);
        render();return;
      }
      if (p.type==='login'||p.type==='logout') {
        status(p.type==='login'?(connected()?'连接成功。':'登录未完成。'):'已退出连接。');
        if(p.type==='login'&&connected())requestModels();
        if(p.type==='logout'){c.models=[];c.auto=null;c.catalogState='idle';c.modelRequest=null;drawModels();}
        render();return;
      }
      try {
        if (typeof result==='string') result=JSON.parse(result);
        if (!result || typeof result!=='object') throw Error('AI 返回了无法识别的结果。');
        d.metadata=result.metadata||null;
        if (result.kind==='clarify') {
          if(typeof result.question!=='string'||!result.question.trim())throw Error('AI 未返回有效的补充问题。');
          if(p.pendingHistory.length>=MAX_TURNS)throw Error('补充信息轮次过多。请整理进原始描述后重新估算。');
          d.history=p.pendingHistory;d.question=result.question.trim().slice(0,1000);d.answer='';answer.value='';
          status('请回答下方问题后继续。');render();answer.focus({preventScroll:true});return;
        }
        if(result.kind!=='estimate'||result.payload?.format!=='shiji-estimate-v2')throw Error('AI 返回了无法识别的估算格式。');
        EstimateText.parseBatch(JSON.stringify(result.payload)); // Validate before leaving the editable draft.
        d.history=p.pendingHistory;d.question='';d.answer='';
        const payload=result.payload;
        // Keep the selected time as a single-meal fallback; never apply it to multiple meals.
        if(payload.meals?.length===1 && !payload.meals[0].time && d.time && (!payload.meals[0].diet_date||payload.meals[0].diet_date===d.day)) payload.meals[0].time=d.time;
        closeViewer();EstimateInput.open({payload,day:d.day,time:d.time,modelSummary:responseLabel(d.metadata),onBack:open,onSaved:discard});
        current=null;
      } catch(err) {status((err?.message||'AI 返回的结果无法使用。')+'。原始内容仍保留，请重试。',true);render();}
    };
    function photoImport(camera) {
      if(!mounted(c)||c.pending||c.loading)return;
      c.loading=true;status('');render();
      const id=requestId('photos');photoRequests.set(id,c);
      try{native().pickPhotos(id,camera);}catch(err){photoRequests.delete(id);c.loading=false;status('未能打开照片选择器，请重试。',true);render();}
    }
    c.onPhotos=(ok,result)=>{
      c.loading=false;
      const photos=Array.isArray(result?.photos)?result.photos:[];
      if(ok){
        const seen=new Set(d.images.map(p=>p.id));const incoming=[];
        for(const p of photos) {if(p&&typeof p.id==='string'&&typeof p.url==='string'&&!seen.has(p.id)){incoming.push(p);seen.add(p.id);}}
        d.images.push(...incoming);
        if(incoming.length)forgetFollowup();
        release(photos.filter(p=>!seen.has(p?.id)));
        if(result?.warning||result?.message)status(String(result.warning||result.message),true);
      }else{release(photos);status(typeof result==='string'?result:result?.message||'未能添加照片，请重试。',true);}
      render();
    };
    function selectedSlug(){return d.model!==AUTO?d.model:c.auto?.[d.images.length?'vision':'text']||null;}
    function selectedEntry(){return c.models.find(m=>m.slug===selectedSlug());}
    function chosenEffort(){const val=savedEfforts()[selectedSlug()];return validEffort(val)?val:AUTO;}
    function modelBlocked(){
      if(c.catalogState!=='ready')return true;
      const m=selectedEntry(), e=chosenEffort();
      return !m||(d.images.length>0&&m.vision===false)||(e!==AUTO&&!m.efforts.includes(e));
    }
    function drawModels(){
      model.replaceChildren();
      const auto=element('option','','自动（推荐）');auto.value=AUTO;model.append(auto);
      for(const m of c.models){const option=element('option','',m.name+(m.vision===false?'（不支持照片）':''));option.value=m.slug;model.append(option);}
      if(d.model!==AUTO&&!c.models.some(m=>m.slug===d.model)){const option=element('option','',d.model+'（上次选择）');option.value=d.model;model.append(option);}
      model.value=d.model;
    }
    function modelRender(){
      const m=selectedEntry(), selected=chosenEffort();
      if(c.catalogState==='loading')modelHint.textContent='正在获取当前账号可用模型…';
      else if(!connected())modelHint.textContent='连接后获取当前账号可用模型；保留上次选择。';
      else if(c.catalogState==='failed')modelHint.textContent='暂时无法获取模型列表；请联网刷新后再估算。';
      else if(c.catalogState==='ready'&&!m)modelHint.textContent='当前目录中没有此可用模型，请刷新或重新选择。';
      else if(d.images.length&&m?.vision===false)modelHint.textContent='此模型不支持照片，请选择支持照片的模型或自动。';
      else if(d.images.length&&m?.vision==null)modelHint.textContent='目录未注明照片能力，能否成功以服务端为准。';
      else modelHint.textContent='';
      modelHint.hidden=!modelHint.textContent;
      const signature=JSON.stringify([m?.slug,m?.efforts,m?.defaultEffort,selected]);
      if(effort.dataset.signature!==signature){
        effort.dataset.signature=signature;effort.replaceChildren();
        const o=element('option','',m?.defaultEffort?'自动 · '+effortName(m.defaultEffort):'自动 · 服务默认');o.value=AUTO;effort.append(o);
        for(const e of m?.efforts||[]){const option=element('option','',effortName(e));option.value=e;effort.append(option);}
        if(selected!==AUTO&&!m?.efforts?.includes(selected)){const option=element('option','',effortName(selected)+'（已不可用）');option.value=selected;effort.append(option);}
        effort.value=selected;
      }
      effort.disabled=!!c.pending||c.loading||!m||c.catalogState!=='ready'||(!m.efforts.length&&selected===AUTO);
      effortHint.textContent=m&&selected!==AUTO&&!m.efforts.includes(selected)?'此前选择的档位已不可用，请重新选择。':m&&!m.efforts.length?'此模型使用服务默认档位，目录未公布具体强度。':'';
      effortHint.hidden=!effortHint.textContent;
      resolved.hidden=modelBlocked();
      if(!resolved.hidden){
        const name=m.name===m.slug?m.slug:m.name+'（'+m.slug+'）';
        resolved.textContent='预计使用 '+name+' · '+(selected!==AUTO?effortName(selected):m.defaultEffort?effortName(m.defaultEffort):'服务默认档位');
      }
      lastUsed.hidden=!d.metadata;lastUsed.textContent=d.metadata?responseLabel(d.metadata):'';
    }
    function requestModels(){
      if(!mounted(c)||!connected()||c.modelRequest||typeof native()?.models!=='function')return;
      const id=requestId('models');c.modelRequest=id;c.catalogState='loading';render();
      try{native().models(id);}catch(err){c.modelRequest=null;c.catalogState='failed';render();}
    }
    c.onModels=(ok,result)=>{
      c.modelRequest=null;
      if(ok&&Array.isArray(result?.models)){
        const seen=new Set([AUTO]);c.models=result.models.filter(m=>m&&typeof m.slug==='string'&&m.slug.trim()&&!seen.has(m.slug)&&seen.add(m.slug)).map(m=>({slug:m.slug,name:typeof m.name==='string'&&m.name.trim()?m.name:m.slug,vision:m.vision,efforts:Array.isArray(m.efforts)?[...new Set(m.efforts.filter(validEffort))]:[],defaultEffort:validEffort(m.defaultEffort)?m.defaultEffort:null}));
        c.auto={text:result.autoText,vision:result.autoVision};
        c.catalogState='ready';drawModels();
      }else c.catalogState='failed';
      render();
    };
    model.onchange=()=>{d.model=model.value;rememberModel(d.model);render();};
    effort.onchange=()=>{rememberEffort(selectedSlug(),effort.value);render();};
    refresh.onclick=requestModels;
    drawModels();
    take.onclick=()=>photoImport(true);pick.onclick=()=>photoImport(false);
    clear.onclick=async()=>{
      if(!d.images.length||c.pending||c.loading)return;
      const ok=await App.confirmAction({title:'移除全部照片？',description:'将从本次估算中移除 '+d.images.length+' 张照片。相册原图和文字说明会保留。',confirmLabel:'移除照片',danger:true});
      if(!ok||!mounted(c)||c.pending||c.loading)return;
      const removed=d.images.slice();d.images=[];release(removed);forgetFollowup();render();
    };
    for(const input of [time,desc])input.addEventListener('input',()=>{syncDraft();forgetFollowup();render();});
    answer.addEventListener('input',()=>{syncDraft();render();});
    account.onclick=async()=>{if(connected()){begin('logout');return;}if(await App.confirmAction({title:'前往浏览器登录 ChatGPT？',description:'将在 OpenAI 官方页面登录并授权连接。登录完成后返回食记，未提交的内容将保留。',confirmLabel:'继续登录',cancelLabel:'取消'})&&mounted(c))begin('login');};
    cancel.onclick=()=>{stop(c);status('已取消。本次内容仍保留。');render();};
    clearDraft.onclick=async()=>{
      if(!await App.confirmAction({title:'清空本次内容？',description:'文字、照片和补充信息都将被移除，未保存内容无法恢复。',confirmLabel:'确认清空',cancelLabel:'取消',danger:true})||!mounted(c)||c.pending||c.loading)return;
      discard();open();
    };
    send.onclick=()=>{
      if(c.pending||c.loading||!connected()||modelBlocked())return;
      syncDraft();
      if(!Model.validDay(d.day)){status('请返回日记重新选择饮食日。',true);return;}
      if(!/^([01][0-9]|2[0-3]):[0-5][0-9]$/.test(d.time)){status('请选择有效的时间。',true);return;}
      if(!d.description.trim()&&!d.images.length){status('请先添加描述或照片。',true);return;}
      const history=d.history.slice();
      if(d.question){if(!d.answer.trim()){status('请先回答补充问题。',true);return;}history.push({question:d.question,answer:d.answer.trim()});}
      let wall,selection;
      try{
        wall=DietClock.nowWall(App.state);selection=DietClock.fromDietSelection(App.state,d.day,d.time);
        if(selection.at===null){status('所选日期的本地时钟没有此时刻（例如夏令时跳时），请改选时间。',true);time.focus();return;}
      }catch(_){status('无法确定所选饮食日对应的当地时间，请改选时间。',true);time.focus();return;}
      const payload=JSON.stringify({description:d.description.trim(),images:d.images.map(p=>({id:p.id})),day:d.day,time:d.time,localDate:wall.day,localTime:wall.time,mealCalendarDate:selection.wall?.day||'',cutoff:DietClock.cutoff(App.state),history,model:d.model===AUTO?"":d.model,expectedModel:selectedSlug(),effort:chosenEffort()===AUTO?'':chosenEffort()});
      begin('estimate',payload,history);
    };
    document.querySelector('#sheet').addEventListener('close',()=>{
      if(document.querySelector('#sheet').open||current!==c)return;
      deactivate();
    },{once:true});
    render();requestModels();
  }
  function receive(id,ok,result) {
    id=String(id);
    if(typeof result==='string'){try{result=JSON.parse(result);}catch(_){}}
    const c=current;
    if(photoRequests.has(id)){
      const owner=photoRequests.get(id);photoRequests.delete(id);
      if(!mounted(owner)||owner!==c){release(Array.isArray(result?.photos)?result.photos:[]);return;}
      owner.onPhotos(!!ok,result);return;
    }
    if(id.startsWith('shiji-ai-photos-')){release(Array.isArray(result?.photos)?result.photos:[]);return;}
    if(!mounted(c))return;
    if(c.modelRequest===id){c.onModels(!!ok,result);return;}
    if(!c.pending||id!==c.pending.id)return;
    const p=c.pending;c.pending=null;c.onResult(p,!!ok,result);
  }
  // Native sees this single response receiver. Drafts remain only in this page's
  // memory until the user explicitly confirms the standard EstimateInput review.
  return {open,receive,deactivate,back};
})();
window.ShijiAI=ShijiAI;
