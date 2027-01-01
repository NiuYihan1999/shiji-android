const ShijiAI = (() => {
  'use strict';
  const MAX_TURNS = 6, MODEL_KEY = "shiji.ai.model", EFFORT_KEY = "shiji.ai.efforts";
  const AUTO = "auto";
  const validEffort=e=>typeof e==='string'&&/^[a-z][a-z0-9_]{0,31}$/.test(e)&&e!=='auto'&&e!=='null';
  const effortNames={none:'None',minimal:'Minimal',low:'Low',medium:'Medium',high:'High',xhigh:'XHigh',max:'Max',ultra:'Ultra'};
  function effortName(value){
    if(!value)return 'Default';
    if(!validEffort(value))return 'Unknown';
    return Object.hasOwn(effortNames,value)?effortNames[value]:value;
  }
  function savedEfforts(){try{const raw=JSON.parse(localStorage.getItem(EFFORT_KEY)||'{}');return raw&&typeof raw==='object'?raw:{};}catch(_){return {};}}
  function rememberEffort(slug,value){if(!slug)return;const prefs=savedEfforts();prefs[slug]=value;try{localStorage.setItem(EFFORT_KEY,JSON.stringify(prefs));}catch(_){}}
  function responseLabel(m){
    if(!m?.selectedModel)return '服务未提供本次使用的模型信息。';
    const sent=m.selectedModel+' · '+effortName(m.selectedEffort);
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
  let draft = null, current = null, serial = 0, session=null, reviewId=null, savingId=null;
  const durable=()=>typeof native()?.estimateState==='function';
  function sessionCall(method,...args){
    const raw=native()[method](...args);const value=raw?JSON.parse(raw):null;
    if(value?.error)throw Error(value.error);return value;
  }
  function readSession(){return durable()?sessionCall('estimateState'):null;}
  const stages={
    queued:'等待后台任务启动',preparing:'正在准备估算',resizing:'正在准备快速上传',catalog:'正在获取模型列表',
    connecting:'正在连接估算服务',uploading:'正在上传估算内容',waiting:'等待服务响应',
    streaming:'已收到响应，等待模型计算',accepted:'服务已收到请求',serverQueued:'服务正在排队',
    processing:'服务正在处理',reasoning:'模型正在推理',generating:'正在接收估算结果',
    finishing:'等待服务确认完成',received:'正在核对返回格式',rejected:'正在读取服务提示'
  };
  function hasReceipt(id,state=App.state){return id&&Array.isArray(state?.shijiAIReceipts)&&state.shijiAIReceipts.includes(id);}
  function cleanSaved(s){
    if(s&&hasReceipt(s.id)){sessionCall('estimateAck',s.id);return null;}return s;
  }
  function sessionDraft(s){
    const r=s.request||{},res=s.result||{};
    return {...r,day:r.day,time:r.time,model:r.model||AUTO,images:r.images||[],description:r.description||'',history:r.history||[],
      question:s.state==='clarify'?(res.question||r.question||''):(['failed','interrupted','cancelled','running','completed'].includes(s.state)?'':r.question||''),answer:r.answer||'',metadata:res.metadata||r.metadata||null};
  }
  function persist(c,extra={}){
    if(!durable())return true;
    try{
      const request={...c.d,...extra,legacyUpload:c.useLegacy()};
      session=sessionCall('estimateDraft',session?.id||'',JSON.stringify(request));
      if(session?.id)delete c.d.resetResult;
      if(!session?.id)throw Error('未能在本机保存本次内容。');
      c.d.legacyUpload=request.legacyUpload;
      return true;
    }catch(e){c.status?.(e.message||'未能保存本次内容，请重试。',true);return false;}
  }
  function sessionChanged(previewOnly=false){
    if(previewOnly&&(!mounted(current)||current.pending?.type!=='estimate'||document.hidden))return;
    if(current?.pending?.type==='login'&&mounted(current)){current.loginProgress();return;}
    if(!App.state||!durable())return;
    if(current?.pending?.type==='estimate'&&mounted(current)){
      if(document.hidden)return;
      const id=current.pending.id;
      if(typeof native()?.estimateProgress==='function'){
        try{
          const live=sessionCall('estimateProgress',id);
          if(live?.state==='running'&&live.id===id){current.progress(live);return;}
        }catch(_){/* On completion or a bridge error, fetch the full saved session. */}
      }
    }
    let s;try{s=cleanSaved(readSession());}catch(e){current?.status?.(e.message||'无法读取本次估算状态。',true);return;}
    if(!s)return;
    const previous=session;
    const c=current;
    // Upload counters and the current network stage need not cause a disk write.
    if(s.state==='running'&&mounted(c)&&c.pending?.type==='estimate'&&c.pending.id===s.id){
      session=s;c.progress(s);return;
    }
    if(previous?.id===s.id&&previous.state===s.state&&previous.revision===s.revision&&!!previous.importing===!!s.importing)return;
    session=s;
    if(!mounted(c))return;
    if(previous?.importing||s.importing){
      if(s.importing){
        Object.assign(c.d,sessionDraft(s));
        c.loading=true;c.status('正在添加原始照片…');c.render();return;
      }
      // Authoritative native request contains every committed original and
      // reflects any result/clarification invalidation even if callback was lost.
      c.loading=false;for(const [id,owner] of photoRequests)if(owner.sessionId===s.id)photoRequests.delete(id);open();return;
    }
    if(s.state==='running'){
      c.pending={id:s.id,type:'estimate'};c.status();c.render();return;
    }
    if(previous?.state==='running'||c.pending?.type==='estimate'||s.state==='completed'||s.state==='clarify'){
      c.pending=null;open();return;
    }
  }
  function openReview(s){
    if(reviewId===s.id&&document.querySelector('#sheet').open)return;
    const d=sessionDraft(s),payload=JSON.parse(JSON.stringify(s.result.payload));
    EstimateText.parseBatch(JSON.stringify(payload));
    if(payload.meals?.length===1&&!payload.meals[0].time&&d.time&&(!payload.meals[0].diet_date||payload.meals[0].diet_date===d.day))payload.meals[0].time=d.time;
    reviewId=s.id;
    EstimateInput.open({payload,day:d.day,time:d.time,modelSummary:responseLabel(d.metadata),timingCard:reviewReport(s),
      sessionId:s.id,review:s.request?.review,
      onReviewChanged:review=>{const live=readSession();if(live?.id===s.id&&live.state==='completed')session=sessionCall('estimateDraft',s.id,JSON.stringify({...live.request,review}));},
      onBack:()=>{reviewId=null;open(true);},onSaved:()=>{try{const live=readSession();if(live?.id===s.id)sessionCall('estimateAck',s.id);if(session?.id===s.id){session=null;draft=null;}if(reviewId===s.id)reviewId=null;}catch(e){App.toast('已保存；本次估算将在下次打开时清理。');}}});
  }
  const native = () => window.ShijiNative;
  const hasPhotoTransport = () => { try { return native()?.hasPhotoTransport?.()===true; } catch(_) { return false; } };
  const connected = () => { try { return !!native()?.isConnected(); } catch(_) { return false; } };
  const registered = () => { try { return !!native()?.hasRegistration?.(); } catch(_) { return false; } };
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
  function size(bytes){
    if(bytes<1000)return Math.round(bytes)+' B';
    return (bytes/(bytes>=1e6?1e6:1e3)).toFixed(1)+(bytes>=1e6?' MB':' KB');
  }
  function clock(ms){
    const sec=Math.max(0,Math.floor(ms/1000));
    return Math.floor(sec/60)+':'+String(sec%60).padStart(2,'0');
  }
  function duration(ms){
    if(ms==null)return '—';
    return ms<1000?'<1 秒':ms<60000?Math.floor(ms/1000)+' 秒':clock(ms);
  }
  function photoStats(t){
    if(!(t?.originalBytes>0))return '';
    const saved=t.originalBytes-t.photoBytes;
    if(!t.fastUpload||saved<=0)return '原图 '+size(t.originalBytes);
    const percent=Math.round(100*saved/t.originalBytes);
    return '照片 '+size(t.originalBytes)+' → '+size(t.photoBytes)+'（减少 '+(percent===0?'<1':percent===100?'>99':percent)+'%）';
  }
  function originalUpload(t){
    return !t.usedNotes&&!t.fastUpload&&(t.photoCount>0||t.originalBytes>0);
  }
  function transferInfo(t){
    const mode=originalUpload(t)?(t.transport==='engine'?'系统网络引擎':t.transport==='legacy'?'原连接':''):'';
    const protocol=t.protocol==='h2'?'HTTP/2':t.protocol==='http/1.1'?'HTTP/1.1':'';
    const status=Number.isInteger(t.httpStatus)&&t.httpStatus>=100&&t.httpStatus!==200?'HTTP '+t.httpStatus:'';
    return [mode,mode&&protocol,status].filter(Boolean).join(' · ');
  }
  function overviewCard(s){
    if(!['clarify','completed'].includes(s?.state))return null;
    const overview=typeof s.result?.overview==='string'?s.result.overview.trim():'';
    const summary=typeof s.recap?.summary==='string'?s.recap.summary.trim():'';
    if(!overview&&!summary){
      if(s.state!=='clarify'||!s.recap||s.photoNotes?.length)return null;
      return element('p','ai-small ai-no-preview','本轮只返回了补充问题，没有识别概览或推理摘要。');
    }
    const box=element('section','ai-overview');
    if(overview)box.append(element('strong','','识别概览'),element('p','',overview));
    if(summary){
      const log=element('details','ai-saved-summary');
      log.append(element('summary','','推理摘要'),element('p','',summary));
      log.open=!overview&&s.state==='clarify';
      box.append(log);
    }
    return box;
  }
  function reviewReport(s){
    const cards=[overviewCard(s),timingCard(s.timing,s.recap)].filter(Boolean);
    if(!cards.length)return null;
    const report=element('div','ai-report');
    report.append(...cards);return report;
  }
  function timingCard(t,recap){
    if(!t||!Number.isFinite(t.elapsedMs))return null;
    const card=element('details','ai-timing'),head=element('summary'),times=element('div','ai-phases');
    const phases=[['准备连接',t.prepareMs],['上传',t.sentBytes||t.uploadMs?t.uploadMs:null],
      ['等响应',t.uploadDone||t.waitMs?t.waitMs:null],['接收',t.headersReceived?t.receiveMs:null]];
    head.append(element('strong','','估算用时 '+duration(t.elapsedMs)),element('span','','查看明细'));
    const longest=Math.max(...phases.map(p=>p[1]||0));
    for(const [label,ms] of phases){
      const cell=element('span',ms===longest&&longest>0?'longest':'');
      cell.append(element('small','',label),element('b','',duration(ms)));
      times.append(cell);
    }
    head.append(times);
    const showCount=t.sentBytes>0||t.sentBytes===0&&originalUpload(t)&&t.totalBytes>0;
    const extra=[t.usedNotes?'复用识别内容，未重发照片':photoStats(t),transferInfo(t),showCount?'手机已写入 '+size(t.sentBytes)+(t.totalBytes>t.sentBytes?' / '+size(t.totalBytes):''):''].filter(Boolean);
    card.append(head);
    if(Array.isArray(recap?.events)&&recap.events.length){
      const list=element('ol','ai-milestones');
      const labels={headers:'收到首次响应',summary:'收到推理摘要',output:'开始接收正文',completed:'收齐本轮结果'};
      for(const e of recap.events){
        if(!e||!Object.hasOwn(labels,e.type)||!Number.isFinite(e.ms))continue;
        const item=element('li'),time=clock(e.ms)+'.'+Math.floor(e.ms%1000/100);
        item.append(element('time','',time),element('span','',labels[e.type]));list.append(item);
      }
      if(list.childElementCount)card.append(element('p','','从本轮开始计时'),list);
      if(recap.deltaCount===0)card.append(element('p','','本轮正文一次返回，没有收到分段文字。'));
      else if(t.receiveMs<1000)card.append(element('p','','收到首次响应后，不到 1 秒就收齐了本轮内容。'));
    }
    if(extra.length)card.append(element('p','',extra.join(' · ')));
    if(t.stalledDuringWrite||t.uploadStalled)
      card.append(element('p','',(t.stalledDuringWrite?'手机写入连接时超时。':'上传长时间没有进展。')+(originalUpload(t)?'可改用「快速上传」减少数据量，或换网络后重试。':'可换网络后重试。')));
    else if(t.uploadDone&&!t.headersReceived&&!t.httpStatus&&originalUpload(t))
      card.append(element('p','','手机写入原图后没有收到首次响应。下次可开启「快速上传」，用同一张照片比较等待时间。'));
    card.append(element('p','','上传按手机写入连接的时间计算。写入完成不代表服务已收齐。等响应可能包含网络传输和服务处理。接收包含等待模型生成的时间。'));
    return card;
  }
  function field(title, input) {
    const n = element('label','ai-field');
    n.append(element('span', '',title),input);return n;
  }
  function newDraft() {
    return {day:App.day, time:DietClock.defaultMealTime(App.state,App.day), description:'', images:[], fastUpload:false, legacyUpload:false, history:[], question:'', answer:'',model:preferredModel()};
  }
  function mounted(c) { return !!c && current===c && c.host.isConnected && document.querySelector('#sheet').open; }
  function stop(c) {
    if (!c?.pending) return;
    const {id}=c.pending;
    c.pending=null;
    try { native()?.cancel(id); } catch (_) {}
  }
  function cancelCatalog(c){
    if(!c?.modelRequest)return;
    const id=c.modelRequest;c.modelRequest=null;
    try{native()?.cancel(id);}catch(_){}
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
    closeViewer();if(current?.pending?.type!=='estimate')stop(current);
    reviewId=null;
    cancelCatalog(current);
    if(!durable())for(const [id,owner] of photoRequests)if(owner===current)photoRequests.delete(id);
    current=null;
  }
  function discard() {
    deactivate();const photos=draft?.images.slice()||[];
    if(durable()&&session?.id){sessionCall('estimateAck',session.id);session=null;}
    draft=null;release(photos);
  }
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
  function open(editCompleted=false) {
    if (!App.state) return;
    if(savingId){App.toast('正在保存本次估算，请稍候。');return;}
    deactivate();
    let stateError='',reviewError='';
    if(durable()){
      try{session=cleanSaved(readSession());draft=session?sessionDraft(session):null;}
      catch(e){stateError=e.message||'无法读取本次估算状态。';}
      if(!stateError&&session?.state==='completed'&&!session.importing&&!editCompleted){
        try{openReview(session);return;}catch(e){
          // A readable session may contain a result rejected by the journal's stricter item validator.
          reviewError='无法核对本次结果。'+(e.message||'返回格式不正确。')+' 原内容已保留，可修改后重新估算或清空。';
        }
      }
    }
    if (!draft || (!session && !draft.description.trim()&&!draft.images.length&&!draft.question&&!draft.history.length)) draft=newDraft();
    const d=draft;
    if(!session&&d.day!==App.day){
      d.day=App.day;d.time=DietClock.defaultMealTime(App.state,App.day);
      d.history=[];d.question='';d.answer='';d.metadata=null;
    }
    const body=App.modal('AI 营养估算','描述吃过的食物，或拍下餐食和营养标签。');
    const host=element('div','ai-panel');
    const c={host,pending:session?.state==='running'?{id:session.id,type:'estimate'}:null,loading:durable()&&(!!session?.importing||[...photoRequests.values()].some(owner=>owner.sessionId===session?.id)),d,sessionId:session?.id,modelRequest:null,models:[],catalogState:"idle",editCompleted};current=c;
    const auth=element('section','ai-auth'), authInfo=element('div','ai-auth-info');
    const state=element('strong'), authHint=element('small'), account=button('使用 ChatGPT 登录');
    authInfo.append(state,authHint);auth.append(authInfo,account);
    const help=element('details','ai-login-help'),helpText=element('p','ai-small');
    const chooseBrowser=button('选择浏览器登录'),relink=button('重新关联食记','btn ghost');
    help.append(element('summary','','登录遇到问题？'),helpText,chooseBrowser,relink);
    const usage=button('查看 ChatGPT 套餐额度','btn ghost');
    usage.onclick=async()=>{if(!await App.confirmAction({title:'查看 ChatGPT 套餐额度',description:'将在浏览器中打开 ChatGPT 的额度页面；可能需要登录。是否继续？',confirmLabel:'打开浏览器',cancelLabel:'取消'}))return;if(!mounted(c))return;try{native()?.manageUsage();}catch(_){status('未能打开用量页面，请重试。',true);}};
    usage.hidden=typeof native()?.manageUsage!=='function';
    const modelBox=element('section','ai-model'),model=element('select'),refresh=button('刷新','btn secondary'),modelHint=element('p','ai-small');
    const modelRow=element('div','ai-model-row');modelRow.append(field('估算模型',model),refresh);
    const effort=element('select'), effortHint=element('p','ai-small'), resolved=element('p','ai-resolved'), lastUsed=element('p','ai-small ai-last-used');
    resolved.setAttribute('role','status');lastUsed.setAttribute('role','status');
    modelHint.setAttribute('role','status');modelBox.append(modelRow,modelHint,field('推理强度',effort),effortHint,resolved,lastUsed);
    const day=element('time','ai-diary-day',d.day);day.dateTime=d.day;
    const dayField=element('div','ai-field');dayField.append(element('span','','本次饮食日'),day);
    const time=element('input');time.type='time';time.required=true;time.value=d.time;
    const meta=element('div','ai-meta');meta.append(dayField,field('用餐时间',time));const dateHint=element('p','ai-small');
    const desc=element('textarea');desc.rows=4;desc.maxLength=5000;desc.value=d.description;
    desc.placeholder='如：午餐，一碗牛肉面，喝了一半汤；包装标签见照片。';
    const take=button('拍照'), pick=button('从相册选择'), clear=button('清空照片','btn ghost');
    const photoTools=element('div','ai-photo-tools');photoTools.append(take,pick,clear);
    const photos=element('div','ai-photos'), photoHint=element('p','ai-small');
    const quick=button('','ai-fast'),quickInfo=element('span'),quickHint=element('small','ai-small');
    quick.setAttribute('role','switch');quick.setAttribute('aria-label','快速上传');
    quickInfo.append(element('strong','','快速上传'),quickHint);
    quick.append(quickInfo,element('i','ai-switch'));
    const transport=element('select'),transportRow=field('原图传输',transport),canChooseTransport=hasPhotoTransport();
    transportRow.classList.add('ai-transport');
    transport.append(new Option('系统引擎（HTTP/1.1）','auto'),new Option('兼容方式（原连接）','legacy'));
    const follow=element('section','ai-followup');
    const question=element('p','ai-question'), answer=element('textarea');answer.rows=3;answer.maxLength=1200;
    answer.placeholder='补充份量、餐别或其他信息…';answer.value=d.answer;
    follow.append(element('h3','ai-title','需要补充的信息'),question,field('你的回答',answer));
    const followPhotos=element('section','ai-follow-photos'),noteList=element('details','ai-photo-notes');
    const resend=button('','ai-fast ai-resend'),resendInfo=element('span'),resendHint=element('small','ai-small');
    const noNotes=element('p','ai-small ai-no-notes');
    resend.setAttribute('role','switch');resend.setAttribute('aria-label','重新发送照片');
    resendInfo.append(element('strong','','重新发送照片'),resendHint);
    resend.append(resendInfo,element('i','ai-switch'));
    followPhotos.append(resend,noteList,noNotes);
    const reusable=()=>d.images.length>0&&session?.photoNotes?.length===d.images.length&&
      ['clarify','interrupted','cancelled','failed','running'].includes(session.state);
    const usingNotes=()=>reusable()&&d.usePhotoNotes!==false;
    const choosingTransport=()=>canChooseTransport&&d.images.length>0&&!usingNotes()&&!d.fastUpload;
    c.useLegacy=()=>choosingTransport()&&d.legacyUpload===true;
    if(reusable()){
      noteList.append(element('summary','','查看照片识别内容（'+d.images.length+' 张）'));
      session.photoNotes.forEach((text,i)=>noteList.append(element('p','',(d.images.length>1?'照片 '+(i+1)+' · ':'')+text)));
    }
    const past=element('details','ai-history'), history=element('div');past.append(element('summary','','查看已补充信息'),history);
    const notice=element('p','ai-status');notice.setAttribute('aria-live','polite');notice.hidden=true;
    const retryQuick=button('改用快速上传'),retryHint=element('p','ai-small ai-retry-hint','已开启快速上传。请点「重新估算」提交。');
    retryHint.setAttribute('role','status');
    const progressBox=element('section','ai-status ai-progress'),stage=element('strong'),detail=element('span');
    const heading=element('div','ai-progress-heading'),clockLabel=element('span'),health=element('span','ai-health');
    const track=element('progress','ai-send-bar'),preview=element('span','ai-preview');
    const liveFood=element('span','ai-live-food'),liveQuestion=element('span','ai-live-question');
    track.setAttribute('aria-label','手机发送进度');
    const summary=element('details','ai-reasoning'),excerpt=element('summary'),full=element('p');
    summary.append(excerpt,full);
    stage.setAttribute('role','status');heading.append(stage,clockLabel);
    progressBox.append(heading,track,detail,health,liveFood,liveQuestion,preview,summary);
    const send=button('开始估算','btn primary'), cancel=button('取消请求','btn secondary');
    const pasteReturn=button('粘贴返回地址','btn primary');pasteReturn.hidden=true;
    const clearDraft=button('清空本次内容','btn ghost'), reviewAgain=button('继续核对已完成结果','btn secondary');
    const ops=element('div','ai-operations');ops.append(send,pasteReturn,cancel);
    const footer=element('div','ai-footer');footer.append(progressBox,notice,retryQuick,retryHint,ops,reviewAgain,clearDraft);
    const privacy=element('p','ai-privacy');
    const times=timingCard(session?.state==='running'?null:session?.timing,session?.recap);
    const overview=overviewCard(session);
    if(overview)host.append(overview);
    if(d.question)host.append(follow);
    host.append(followPhotos);
    host.append(auth,help);
    if(times)host.append(times);
    host.append(usage,modelBox,meta,dateHint,field('食物描述（选填，可只拍照）',desc),element('h3','ai-title','照片'),photoTools,photos,photoHint,quick,transportRow,past);
    if(!d.question)host.append(follow);
    host.append(privacy,footer);
    body.append(host);
    function status(message='',error=false) {
      notice.textContent=message;notice.hidden=!message;notice.classList.toggle('is-error',error);notice.setAttribute('role',error?'alert':'status');
    }
    c.loginProgress=()=>{
      let phase;
      try{phase=native()?.loginStage?.();}catch(_){}
      const recovery=phase==='waiting'&&typeof native()?.pasteLoginReturn==='function';
      pasteReturn.hidden=!recovery;
      if(!recovery)c.pasteError='';
      const message=phase==='exchanging'?'已收到授权，正在换取登录凭证。':phase==='verifying'?'正在验证身份。':
        recovery?(c.pasteError||'等待浏览器返回授权。若 127.0.0.1 打不开，请复制浏览器地址栏的完整地址，回到这里粘贴。请勿发给他人。'):
        '等待浏览器返回授权。';
      if(notice.textContent!==message)status(message,!!c.pasteError);
    };
    c.progress=(s={})=>{
      s=s||{};
      const t=s.timing||{},sending=s.stage==='uploading'&&s.totalBytes>0;
      const waiting=s.stage==='waiting',stream=t.headersReceived&&s.stage!=='received';
      let title=stages[s.stage]||'正在估算';
      if(s.stage==='generating'&&s.questionPreview)title='正在接收补充问题';
      if(s.photoIndex>0&&t.photoCount>0&&(sending||s.stage==='resizing'))
        title=(sending?'正在上传照片':'正在缩小照片')+' '+s.photoIndex+'/'+t.photoCount;
      if(stage.textContent!==title)stage.textContent=title;
      const elapsed=t.elapsedMs??(s.startedAt?Date.now()-s.startedAt:0);
      clockLabel.textContent='已用 '+clock(elapsed);
      const info=[];
      if(t.usedNotes)info.push('未重发照片');
      track.hidden=!sending;
      if(sending){
        track.max=s.totalBytes;track.value=s.sentBytes||0;
        info.push('手机写入 '+Math.floor(track.value*100/track.max)+'%  '+size(track.value)+' / '+size(track.max));
        if(t.uploadMs>=1500&&track.value>=64*1024&&s.progressIdleMs<5000)
          info.push('平均写入 '+size(track.value*1000/t.uploadMs)+'/s');
      }else if(waiting){
        if(t.totalBytes)info.push('已写入 '+size(t.totalBytes));
        if(t.uploadMs!=null)info.push('上传 '+duration(t.uploadMs));
        if(t.waitMs!=null)info.push('等待 '+clock(t.waitMs));
      }else if(stream){
        if(t.uploadMs!=null)info.push('上传 '+duration(t.uploadMs));
        if(t.waitMs!=null)info.push('等响应 '+duration(t.waitMs));
        if(s.outputChars>0)info.push('已返回 '+s.outputChars+' 字符');
      }else if(s.selectedModel||d.expectedModel)info.push(s.selectedModel||d.expectedModel);
      const transfer=transferInfo(t);
      if(transfer)info.push(transfer);
      detail.textContent=info.join(' · ');detail.hidden=!detail.textContent;
      const silent=Math.floor((s.idleMs||0)/1000),quiet=Math.floor((s.progressIdleMs||0)/1000);
      let hint='',warn=false;
      if(s.network==='offline'&&s.stage!=='received'&&s.stage!=='resizing'&&(!stream||silent>=2)){
        hint='手机暂无可用网络，仍在等待本次请求。';warn=true;
      }else if(sending&&quiet>=5){
        const limit=Math.floor((s.uploadLimitMs||45000)/1000);
        hint=(s.writePending?'写入连接已停顿 ':'上传已停顿 ')+quiet+' 秒。连续 '+limit+' 秒无进展将停止。';warn=true;
        if(originalUpload(t))hint+='超时后可改用快速上传。';
      }else if(waiting){
        hint='未收到首次响应'+(s.waitLimitMs?' · 上限 '+clock(s.waitLimitMs):'')+'。尚无法确认服务是否收齐请求。';
        warn=silent>=30;
      }else if(stream&&silent>=10){
        hint='已 '+silent+' 秒未收到数据，暂时无法确认进度。';warn=silent>=30;
      }else if(stream&&quiet>=10){
        hint='连接仍有数据 · '+quiet+' 秒未见新进展';
      }else if(stream){
        hint=silent>0?'上次收到数据在 '+silent+' 秒前':'刚收到服务数据';
      }else if(s.stage==='connecting'&&t.transport==='engine'){
        hint='等待系统开始读取上传数据';
      }else if(sending||s.stage==='connecting'){
        hint=photoStats(t);
      }else if(quiet>=10&&s.stage!=='received'){
        hint='当前步骤已等待 '+quiet+' 秒';warn=quiet>=30;
      }
      if(s.network==='unverified'&&silent>=10&&warn)hint+=' · 手机网络尚未通过系统验证';
      health.hidden=!hint;health.textContent=hint;progressBox.classList.toggle('is-quiet',warn);
      liveFood.hidden=!s.overview;
      liveFood.textContent=s.overview?'识别概览 · '+s.overview:'';
      liveQuestion.hidden=!s.questionPreview;
      liveQuestion.textContent=s.questionPreview?'待确认 · '+s.questionPreview:'';
      preview.hidden=!s.foodName||!!s.questionPreview;
      preview.textContent=s.foodName?'已返回菜名 · '+s.foodName:'';
      const text=typeof s.summary==='string'?s.summary.trim():'';
      summary.hidden=!text;
      if(!text)summary.open=false;
      if(full.textContent!==text){
        full.textContent=text;
        const tail=Array.from(text.replace(/\s+/g,' ').replace(/\*\*/g,''));
        excerpt.textContent='推理摘要 · '+(tail.length>40?'…':'')+tail.slice(-40).join('');
        if(summary.open)full.scrollTop=full.scrollHeight;
      }
    };
    function syncDraft() {
      d.time=time.value;d.description=desc.value;d.answer=answer.value;
    }
    function forgetFollowup() {
      delete d.usePhotoNotes;
      if(session?.state==='completed'||session?.state==='clarify'){d.review=null;d.resetResult=true;}
      if (d.question || d.history.length) {
        d.history=[];d.question='';d.answer='';answer.value='';
        status('已修改原始内容，将重新估算。');
      }
    }
    let lastPhotoSignature;
    function photoRender() {
      const previous=lastPhotoSignature;
      const unchanged=previous&&previous.images.length===d.images.length&&previous.images.every((photo,i)=>photo===d.images[i]);
      const locked=!!c.pending||c.loading||!!stateError;
      const count=d.images.length,fast=count>0&&d.fastUpload===true,reuse=usingNotes();
      transportRow.hidden=!choosingTransport();
      transport.disabled=locked||transportRow.hidden;
      transport.value=c.useLegacy()?'legacy':'auto';
      if(unchanged&&previous.locked===locked&&previous.loading===c.loading&&previous.fast===fast&&previous.reuse===reuse)return;
      const sized=count>0&&d.images.every(p=>p.size>0);
      const original=sized?d.images.reduce((n,p)=>n+p.size,0):0;
      const encoded=sized?d.images.reduce((n,p)=>n+4*Math.ceil(p.size/3),0):0;
      photoHint.textContent=c.loading?'正在添加原始照片…':count+' 张'+(sized?' · 原图 '+size(original)+(!fast?' · 图片编码后约 '+size(encoded):''):' · 点击照片查看原图，可继续添加。');
      if(reuse)photoHint.textContent=count+' 张照片保留在本机，本轮不重发。';
      quick.hidden=!count||reuse;quick.disabled=locked;
      quick.setAttribute('aria-checked',String(fast));
      quickHint.textContent=fast?'本次优先发较小副本。小字标签建议关闭。':'当前发送原图。开启可减少本次图片流量。';
      privacy.textContent=reuse?'本轮只向 OpenAI 发送文字、照片识别内容和补充问答。核对并确认后才会记入日记。':
        '开始估算后，本次文字'+(count?(fast?'与处理后的照片':'与所选照片的原图'):'')+'将发送到 OpenAI。核对并确认后才会记入日记。';
      lastPhotoSignature={images:d.images.slice(),locked,loading:c.loading,fast,reuse};
      if(unchanged){
        for(const remove of photos.querySelectorAll('.ai-remove'))remove.disabled=locked;
        return;
      }
      photos.replaceChildren();
      d.images.forEach((photo,index)=>{
        const tile=element('div','ai-thumb'), image=element('img');image.src=photo.previewUrl||photo.url;image.alt='照片 '+(index+1)+(photo.name?'：'+photo.name:'');image.loading='lazy';
        const view=button('','ai-thumb-view');view.setAttribute('aria-label','查看'+image.alt);view.append(image);view.onclick=()=>showPhoto(d,index,view);
        image.onerror=()=>{image.onerror=null;image.src=photo.url;};
        const remove=button('×','ai-remove');remove.setAttribute('aria-label','移除照片 '+(index+1));
        remove.onclick=()=>{if(c.pending||c.loading||stateError)return;removePhotos([photo.id]);};
        remove.disabled=locked;
        tile.append(view,remove);photos.append(tile);
      });
    }
    function removePhotos(ids) {
      const before=JSON.parse(JSON.stringify(d));
      const removed=d.images.filter(p=>ids.includes(p.id));
      if(!removed.length)return;
      d.images=d.images.filter(p=>!ids.includes(p.id));forgetFollowup();
      // A completed result or a clarification carries additional server state.
      // Snapshot it before editing so an immediate undo also restores the
      // review/questions, not just the original photographs.
      let token=null;
      if(durable()&&session?.id&&['completed','clarify'].includes(session.state)){
        try{
          session=sessionCall('estimateClear',session.id,JSON.stringify(d));
          token=session?.undoToken;
          if(!token)throw Error('无法保留撤销信息。');
          delete d.resetResult;
        }catch(e){Object.assign(d,before);status(e.message,true);render();return;}
      }else if(!persist(c)){Object.assign(d,before);render();return;}
      const owner=session?.id, rev=session?.revision;
      const finalize=()=>{
        if(durable()){
          if(token)try{sessionCall('estimateFinalizeClear',owner,token);}catch(_){}
          try{native().releasePhotos(JSON.stringify(removed.map(p=>p.id)));}catch(_){}
        }else release(removed);
      };
      const restore=()=>{
        if(durable()){
          const live=readSession();
          if(savingId||!live||live.id!==owner||['running','completed'].includes(live.state))return false;
          if(token&&live.revision===rev){
            session=sessionCall('estimateRestore',owner,token);
            if(!session?.id)return false;
            draft=sessionDraft(session);
            if(mounted(current))open();
            return true;
          }
          const request={...live.request,images:[...(live.request.images||[])]};
          // Preserve newer additions; return removed originals at original positions.
          for(const p of removed){if(!request.images.some(x=>x.id===p.id))request.images.splice(Math.min(before.images.findIndex(x=>x.id===p.id),request.images.length),0,p);}
          if(live.revision===rev){
            request.history=before.history;request.question=before.question;request.answer=before.answer;
          }else{
            request.history=[];request.question='';request.answer='';
          }
          session=sessionCall('estimateDraft',owner,JSON.stringify(request));
          if(!session?.id)return false;
          if(token)try{sessionCall('estimateFinalizeClear',owner,token);}catch(_){}
          draft=sessionDraft(session);
        }else {
          if(!draft||draft!==d)return false;
          removed.forEach(p=>{if(!d.images.some(x=>x.id===p.id))d.images.splice(Math.min(before.images.findIndex(x=>x.id===p.id),d.images.length),0,p);});
        }
        if(mounted(current))open();
        return true;
      };
      if(window.ShijiUndo?.offer)window.ShijiUndo.offer({label:'已移除 '+removed.length+' 张照片',restore,finalize});
      else finalize();
      photoRender();render();
    }
    function render() {
      if (!mounted(c)) return;
      const busy=!!c.pending||c.loading||!!stateError;
      const running=c.pending?.type==='estimate';
      if(times)times.hidden=running||!session?.timing;
      if(overview)overview.hidden=running||!['clarify','completed'].includes(session?.state);
      progressBox.hidden=!running;modelBox.hidden=running;
      if(running)c.progress(session?.state==='running'?session:null);
      const logged=connected(), available=ready(), loggingIn=c.pending?.type==='login';
      state.textContent=loggingIn?'正在连接 ChatGPT':available?(logged?'已连接 ChatGPT':'尚未连接 ChatGPT'):'ChatGPT 连接不可用';
      authHint.textContent=loggingIn?'请在浏览器中授权，完成后返回食记。':logged?'使用套餐额度进行营养估算':'将在 OpenAI 官方页面登录并授权连接；估算使用套餐额度。';
      account.textContent=logged?'退出登录':'使用 ChatGPT 登录';account.disabled=busy||!available;account.hidden=loggingIn;
      chooseBrowser.hidden=typeof native()?.loginWithBrowser!=='function';
      relink.hidden=logged||typeof native()?.relink!=='function'||!registered();
      help.hidden=logged||!available||(chooseBrowser.hidden&&relink.hidden);
      if(logged)help.open=false;
      helpText.textContent=loggingIn?'若 127.0.0.1 页面超时，请保留本次登录，在下方粘贴返回地址。若授权页面本身出错，可取消后换浏览器登录。':'若授权页面报错，可换用其他浏览器登录。'+(relink.hidden?'':'仅当旧授权已移除或失效时，才需要重新关联。');
      chooseBrowser.disabled=relink.disabled=busy;
      follow.hidden=running||!d.question;question.textContent=d.question;
      const availableNotes=reusable();
      followPhotos.hidden=running||!d.images.length||(!d.question&&!availableNotes);
      resend.hidden=noteList.hidden=!availableNotes;resend.disabled=busy;
      noNotes.hidden=availableNotes;
      noNotes.textContent='上次没有足够的照片识别信息。提交补充时会再次发送 '+d.images.length+' 张照片。';
      resend.setAttribute('aria-checked',String(!usingNotes()));
      resendHint.textContent=usingNotes()?'本轮复用识别内容，只发文字。需要重新看图时可开启。':
        '本轮将再次发送 '+d.images.length+' 张照片'+(d.fastUpload?'（快速上传）':'（原图）')+'。';
      past.hidden=!d.history.length;
      history.replaceChildren();
      for (const pair of d.history) { history.append(element('p','','问题：'+pair.question),element('p','','回答：'+pair.answer)); }
      time.disabled=desc.disabled=answer.disabled=busy;
      try{const wall=DietClock.fromDietSelection(App.state,d.day,d.time).wall;
        dateHint.textContent=wall?'实际日期 '+wall.day+' · 饮食日分界 '+DietClock.cutoff(App.state)+(d.day!==App.day?' · 保留此估算原饮食日':''):'饮食日分界 '+DietClock.cutoff(App.state);}
      catch(_){dateHint.textContent='饮食日分界 '+DietClock.cutoff(App.state);}
      take.disabled=pick.disabled=busy||typeof native()?.pickPhotos!=='function';
      model.disabled=busy;refresh.disabled=busy||!logged||typeof native()?.models!=='function'||!!c.modelRequest;
      modelRender();
      clear.disabled=busy||!d.images.length;
      const t=session?.timing;
      const canReduce=!busy&&['failed','interrupted'].includes(session?.state)&&d.images.length>0&&!usingNotes()&&
        t&&originalUpload(t)&&(t.stalledDuringWrite||t.uploadStalled||t.httpStatus===413||
          session.state==='interrupted'&&t.totalBytes>0&&!t.httpStatus&&!t.headersReceived);
      retryQuick.hidden=!canReduce||!!d.fastUpload;
      retryHint.hidden=!canReduce||!d.fastUpload;
      clearDraft.hidden=running||loggingIn;clearDraft.disabled=busy;reviewAgain.hidden=loggingIn||!!reviewError||session?.state!=='completed';
      send.hidden=loggingIn;
      if(!loggingIn){pasteReturn.hidden=true;c.pasteError='';}
      send.textContent=running?'估算中…':d.question?(d.images.length&&!usingNotes()?'提交补充并重发照片':'提交补充信息'):['failed','interrupted','cancelled','completed'].includes(session?.state)?'重新估算':'开始估算';
      send.disabled=busy||modelBlocked()||!logged||!available||(!d.description.trim()&&!d.images.length)||(!!d.question&&(!d.answer.trim()||d.history.length>=MAX_TURNS));
      cancel.hidden=!c.pending || c.pending.type==='logout';
      cancel.textContent=loggingIn?'取消登录':'取消请求';
      photoRender();
    }
    c.render=render;c.status=status;
    function begin(type, request, pendingHistory) {
      if (!mounted(c)||c.pending||c.loading) return;
      const id=type==='estimate'&&durable()?session?.id:requestId(type);
      if(type!=='estimate'){
        cancelCatalog(c);
        c.models=[];c.auto=null;c.catalogState='idle';c.catalogError='';drawModels();
      }
      const login=type==='login'||type==='loginWithBrowser'||type==='relink';
      c.pending={id,type:login?'login':type,pendingHistory};
      if(login)c.loginProgress();
      else status(type==='logout'?'正在退出登录…':'');
      render();
      try {
        if(type==='estimate'&&durable()){
          const payload={...d,...JSON.parse(request),images:d.images,review:null,resetResult:false,question:d.question,answer:''};
          const retry=['failed','interrupted','cancelled'].includes(session?.state);
          session=sessionCall(retry?'estimateRetry':'estimate',id,JSON.stringify(payload));
          if(session?.state!=='running'){c.pending=null;open();return;}
          c.progress(session);
        }else if (type==='estimate') native().estimate(id,request);
        else native()[type](id);
      } catch (err) {
        c.pending=null;status(err.message||'操作未能启动，请重试。',true);render();
      }
    }
    c.onResult=(p, ok, result)=>{
      if (!mounted(c)) return;
      if(p.type==='login'||p.type==='logout'){
        const logged=connected(),message=typeof result==='string'?result:result?.message;
        if(!ok)status(message||'连接操作未完成，请重试。',true);
        else if(p.type==='login')status(logged?'连接成功。':'登录未完成。',!logged);
        else status(logged?'退出登录未完成。':'已退出连接。',logged);
        if(logged)requestModels();
        render();return;
      }
      if (!ok) {
        const message=typeof result==='string'?result:result?.message;
        status(typeof message==='string'&&message.trim()?message.slice(0,600):'请求失败；内容仍保留，请重试。',true);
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
      if(!persist(c)){photoRequests.delete(id);c.loading=false;render();return;}
      c.sessionId=session?.id;
      try{if(durable())native().pickPhotos(id,camera,session?.id||'');else native().pickPhotos(id,camera);}catch(err){photoRequests.delete(id);c.loading=false;status('未能打开照片选择器，请重试。',true);render();}
    }
    c.onPhotos=(ok,result)=>{
      c.loading=false;
      if(durable()){
        try{
          session=readSession();
          if(session?.id){
            const restored=sessionDraft(session);
            Object.assign(d,restored);
            if(!session.importing){open();if(result?.warning||result?.message)current?.status?.(String(result.warning||result.message),!ok);return;}
            c.loading=true;render();return;
          }
        }catch(e){status(e.message,true);render();return;}
      }
      const photos=Array.isArray(result?.photos)?result.photos:[];
      if(ok){
        const seen=new Set(d.images.map(p=>p.id));const incoming=[];
        for(const p of photos) {if(p&&typeof p.id==='string'&&typeof p.url==='string'&&!seen.has(p.id)){incoming.push(p);seen.add(p.id);}}
        d.images.push(...incoming);
        if(incoming.length||photos.length){forgetFollowup();persist(c);}
        release(photos.filter(p=>!seen.has(p?.id)));
        if(result?.warning||result?.message)status(String(result.warning||result.message),true);
      }else{release(photos);status(typeof result==='string'?result:result?.message||'未能添加照片，请重试。',true);}
      render();
    };
    function selectedSlug(){return d.model!==AUTO?d.model:c.auto?.[d.images.length?'vision':'text']||null;}
    function selectedEntry(){return c.models.find(m=>m.slug===selectedSlug());}
    function chosenEffort(){const val=d.expectedModel===selectedSlug()&&Object.hasOwn(d,'effort')?d.effort:savedEfforts()[selectedSlug()];return validEffort(val)?val:AUTO;}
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
      else if(c.catalogState==='failed')modelHint.textContent=c.catalogError||'暂时无法获取模型列表；请联网刷新后再估算。';
      else if(!connected())modelHint.textContent='连接后获取当前账号可用模型；保留上次选择。';
      else if(c.catalogState==='ready'&&!m)modelHint.textContent='当前目录中没有此可用模型，请刷新或重新选择。';
      else if(d.images.length&&m?.vision===false)modelHint.textContent='此模型不支持照片，请选择支持照片的模型或自动。';
      else if(d.images.length&&m?.vision==null)modelHint.textContent='目录未注明照片能力，能否成功以服务端为准。';
      else modelHint.textContent='';
      modelHint.hidden=!modelHint.textContent;
      const signature=JSON.stringify([m?.slug,m?.efforts,m?.defaultEffort,selected]);
      if(effort.dataset.signature!==signature){
        effort.dataset.signature=signature;effort.replaceChildren();
        const o=element('option','',m?.defaultEffort?'Auto · '+effortName(m.defaultEffort):'Auto');o.value=AUTO;effort.append(o);
        for(const e of m?.efforts||[]){const option=element('option','',effortName(e));option.value=e;effort.append(option);}
        if(selected!==AUTO&&!m?.efforts?.includes(selected)){const option=element('option','',effortName(selected)+' (unavailable)');option.value=selected;effort.append(option);}
        effort.value=selected;
      }
      effort.disabled=!!c.pending||c.loading||!m||c.catalogState!=='ready'||(!m.efforts.length&&selected===AUTO);
      effortHint.textContent=m&&selected!==AUTO&&!m.efforts.includes(selected)?'此前选择的档位已不可用，请重新选择。':m&&!m.efforts.length?'此模型使用服务默认档位，目录未公布具体强度。':'';
      effortHint.hidden=!effortHint.textContent;
      resolved.hidden=modelBlocked();
      if(!resolved.hidden){
        resolved.textContent='预计使用 '+m.name+' · '+effortName(selected===AUTO?m.defaultEffort:selected);
      }
      lastUsed.hidden=!d.metadata&&!d.expectedModel;lastUsed.textContent=d.metadata?responseLabel(d.metadata):d.expectedModel?'已选择 '+d.expectedModel+' · '+effortName(d.effort):'';
    }
    function requestModels(force=false){
      if(!mounted(c)||!connected()||c.pending||c.loading||stateError||c.modelRequest||typeof native()?.models!=='function')return;
      c.catalogError='';
      const id=requestId('models');c.modelRequest=id;c.catalogState='loading';render();
      try{native().models(id,force);}catch(err){c.modelRequest=null;c.catalogState='failed';render();}
    }
    c.onModels=(ok,result)=>{
      c.modelRequest=null;
      if(ok&&Array.isArray(result?.models)){
        const seen=new Set([AUTO]);c.models=result.models.filter(m=>m&&typeof m.slug==='string'&&m.slug.trim()&&!seen.has(m.slug)&&seen.add(m.slug)).map(m=>({slug:m.slug,name:typeof m.name==='string'&&m.name.trim()?m.name:m.slug,vision:m.vision,efforts:Array.isArray(m.efforts)?[...new Set(m.efforts.filter(validEffort))]:[],defaultEffort:validEffort(m.defaultEffort)?m.defaultEffort:null}));
        c.auto={text:result.autoText,vision:result.autoVision};
        c.catalogState='ready';drawModels();
      }else{
        c.catalogState='failed';
        const message=typeof result==='string'?result:result?.message;
        if(typeof message==='string'&&message.trim())c.catalogError=message.slice(0,600);
      }
      render();
    };
    model.onchange=()=>{d.model=model.value;d.expectedModel=selectedSlug();d.effort=savedEfforts()[selectedSlug()]||'';rememberModel(d.model);persist(c);render();};
    effort.onchange=()=>{rememberEffort(selectedSlug(),effort.value);d.expectedModel=selectedSlug();d.effort=effort.value===AUTO?'':effort.value;persist(c);render();};
    refresh.onclick=()=>requestModels(true);
    drawModels();
    take.onclick=()=>photoImport(true);pick.onclick=()=>photoImport(false);
    resend.onclick=()=>{
      if(c.pending||c.loading||!reusable())return;
      const before=d.usePhotoNotes;
      d.usePhotoNotes=!usingNotes();
      if(!persist(c))d.usePhotoNotes=before;
      render();
    };
    transport.onchange=()=>{
      if(!mounted(c)||c.pending||c.loading||stateError||!choosingTransport())return;
      const previous=d.legacyUpload;
      d.legacyUpload=transport.value==='legacy';
      if(!persist(c))d.legacyUpload=previous;
      render();
    };
    function setQuick(enabled){
      if(!mounted(c)||c.pending||c.loading||stateError||!d.images.length||usingNotes())return;
      const previous=d.fastUpload===true;
      d.fastUpload=enabled;
      if(!persist(c))d.fastUpload=previous;
      render();
    }
    quick.onclick=()=>setQuick(!d.fastUpload);
    retryQuick.onclick=()=>{if(!retryQuick.hidden)setQuick(true);};
    clear.onclick=async()=>{
      if(!d.images.length||c.pending||c.loading)return;
      const ok=await App.confirmAction({title:'移除全部照片？',description:'将从本次估算中移除 '+d.images.length+' 张照片。相册原图和文字说明会保留。',confirmLabel:'移除照片',danger:true});
      if(!ok||!mounted(c)||c.pending||c.loading)return;
      removePhotos(d.images.map(p=>p.id));
    };
    for(const input of [time,desc])input.addEventListener('input',()=>{syncDraft();forgetFollowup();persist(c);render();});
    answer.addEventListener('input',()=>{syncDraft();persist(c);render();});
    async function confirmLogin(type,title,description,confirmLabel){
      if(c.pending||connected()||!mounted(c))return;
      if(await App.confirmAction({title,description,confirmLabel,cancelLabel:'取消'})&&mounted(c)&&!connected())begin(type);
    }
    account.onclick=()=>connected()?begin('logout'):confirmLogin('login','前往浏览器登录 ChatGPT？',
      '将在 OpenAI 官方页面登录并授权连接。登录完成后返回食记，未提交的内容将保留。','继续登录');
    chooseBrowser.onclick=()=>confirmLogin('loginWithBrowser','选择浏览器登录 ChatGPT？',
      '请选择其他浏览器，在 OpenAI 官方页面登录并授权。本次不会向浏览器提供上次的账号提示。未提交的内容将保留。','选择浏览器');
    relink.onclick=()=>confirmLogin('relink','重新关联食记？',
      '仅当旧授权已被移除或失效时使用。将在 OpenAI 官方页面重新授权，验证成功后才替换本机旧关联。饮食记录和未提交的内容都会保留。','重新关联');
    pasteReturn.onclick=async()=>{
      const login=c.pending;
      if(!mounted(c)||login?.type!=='login'||pasteReturn.hidden)return;
      const ok=await App.confirmAction({title:'接收本次登录的返回地址？',
        description:'仅使用你刚刚授权后浏览器里以 http://127.0.0.1 开头的完整地址。食记将读取剪贴板，匹配本次登录后会尝试清除该地址。请勿使用他人提供的链接。',
        confirmLabel:'粘贴并继续',cancelLabel:'取消'});
      if(!ok||!mounted(c)||c.pending!==login||pasteReturn.hidden)return;
      let result;
      try{result=native().pasteLoginReturn(login.id);}catch(_){}
      c.pasteError=result==='invalid'?'地址不完整或不属于本次登录。请在浏览器地址栏复制本次返回的完整地址。':
        result==='accepted'||result==='inactive'?'':'未读到返回地址。请复制完整地址，并允许食记在本次操作中粘贴。';
      c.loginProgress();
    };
    cancel.onclick=()=>{
      if(c.pending?.type==='estimate'&&durable()){
        // A completed receipt wins a late cancellation. Always show the committed result.
        try{sessionCall('estimateCancel',c.pending.id);open();}
        catch(e){status(e.message||'无法取消本次估算，请重试。',true);}
        return;
      }
      const login=c.pending?.type==='login';
      stop(c);
      if(login&&connected()){status('连接成功。');requestModels();}
      else status(login?'已取消登录。本次内容仍保留。':'已取消。本次内容仍保留。');
      render();
    };
    reviewAgain.onclick=()=>open();
    clearDraft.onclick=async()=>{
      if(!await App.confirmAction({title:'清空本次内容？',description:'文字、照片和补充信息都将被移除，操作后可短暂撤销。',confirmLabel:'确认清空',cancelLabel:'取消',danger:true})||!mounted(c)||c.pending||c.loading)return;
      if(durable()&&session?.id){
        try{
          const previous=session.id;
          session=sessionCall('estimateClear',previous,JSON.stringify(newDraft()));
          const token=session?.undoToken, revision=session?.revision;
          if(!token)throw Error('未能清空本次内容。');
          const finalize=()=>{try{sessionCall('estimateFinalizeClear',previous,token);}catch(_){}};
          const restore=()=>{
            const live=readSession();
            if(savingId||live?.id!==previous||live.revision!==revision)return false;
            session=sessionCall('estimateRestore',previous,token);
            if(!session?.id)return false;
            draft=sessionDraft(session);
            if(mounted(current))open();return true;
          };
          if(window.ShijiUndo?.offer)window.ShijiUndo.offer({label:'已清空本次估算',restore,finalize});
          else finalize();
          open();return;
        }catch(e){status(e.message||'清空失败，请重试。',true);return;}
      }
      discard();open();
    };
    send.onclick=async()=>{
      if(c.pending||c.loading||!connected()||modelBlocked())return;
      syncDraft();
      if(!Model.validDay(d.day)){status('请返回日记重新选择饮食日。',true);return;}
      if(!/^([01][0-9]|2[0-3]):[0-5][0-9]$/.test(d.time)){status('请选择有效的时间。',true);return;}
      if(!d.description.trim()&&!d.images.length){status('请先添加描述或照片。',true);return;}
      if(session?.state==='completed'&&!await App.confirmAction({title:'重新估算？',description:'重新估算将替换现有未保存的结果。',confirmLabel:'重新估算',cancelLabel:'取消'}))return;
      if(session?.acceptedUnknown&&!await App.confirmAction({title:'重新估算？',description:'此前请求可能已发送并占用套餐额度，但服务无法恢复结果。重新估算会发送新的请求，可能再次占用额度。',confirmLabel:'重新估算',cancelLabel:'取消'}))return;
      if(!mounted(c)||c.pending||c.loading)return;
      const history=d.history.slice();
      if(d.question){if(!d.answer.trim()){status('请先回答补充问题。',true);return;}history.push({question:d.question,answer:d.answer.trim()});}
      let wall,selection;
      try{
        wall=DietClock.nowWall(App.state);selection=DietClock.fromDietSelection(App.state,d.day,d.time);
        if(selection.at===null){status('所选日期的本地时钟没有此时刻（例如夏令时跳时），请改选时间。',true);time.focus();return;}
      }catch(_){status('无法确定所选饮食日对应的当地时间，请改选时间。',true);time.focus();return;}
      if(history.length>MAX_TURNS){status('补充信息轮次过多，请整理进原始描述后重新估算。',true);return;}
      const keepContext=!!d.localDate&&!!d.localTime&&d.submittedDay===d.day&&d.submittedTime===d.time;
      const payload=JSON.stringify({description:d.description.trim(),images:d.images.map(p=>({id:p.id})),day:d.day,time:d.time,submittedDay:d.day,submittedTime:d.time,localDate:keepContext?d.localDate:wall.day,localTime:keepContext?d.localTime:wall.time,mealCalendarDate:keepContext?d.mealCalendarDate:selection.wall?.day||'',cutoff:keepContext?d.cutoff:DietClock.cutoff(App.state),history,usePhotoNotes:usingNotes(),legacyUpload:c.useLegacy(),model:d.model===AUTO?"":d.model,expectedModel:selectedSlug(),effort:chosenEffort()===AUTO?'':chosenEffort()});
      if(session?.state==='completed'){d.resetResult=true;d.review=null;}
      if(durable()&&!persist(c))return;
      begin('estimate',payload,history);
    };
    document.querySelector('#sheet').addEventListener('close',()=>{
      if(document.querySelector('#sheet').open||current!==c)return;
      deactivate();
    },{once:true});
    if(stateError)status(stateError,true);
    else if(reviewError)status(reviewError,true);
    else if(session?.importing)status('正在添加原始照片…');
    else if(session?.state==='clarify'&&d.history.length>=MAX_TURNS)status('已达到补充信息轮次上限，请修改原始描述重新估算。');
    else if(['failed','interrupted','cancelled'].includes(session?.state))status(session.message||'本次估算未完成，原始内容已保留；可手动重试。',true);
    if(session&&session.request?.day!==App.day)dateHint.classList.add('ai-day-pinned');
    render();requestModels();
  }
  function receive(id,ok,result) {
    id=String(id);
    if(typeof result==='string'){try{result=JSON.parse(result);}catch(_){}}
    const c=current;
    if(photoRequests.has(id)){
      const owner=photoRequests.get(id);photoRequests.delete(id);
      if(!mounted(owner)||owner!==c){if(durable()){if(mounted(c))open();}else release(Array.isArray(result?.photos)?result.photos:[]);return;}
      owner.onPhotos(!!ok,result);return;
    }
    if(id.startsWith('shiji-ai-photos-')){if(!durable())release(Array.isArray(result?.photos)?result.photos:[]);return;}
    if(durable()&&session?.id===id){sessionChanged();return;}
    if(!mounted(c))return;
    if(c.modelRequest===id){c.onModels(!!ok,result);return;}
    if(!c.pending||id!==c.pending.id)return;
    const p=c.pending;c.pending=null;c.onResult(p,!!ok,result);
  }
  // Native sees this single response receiver. Drafts remain only in this page's
  // memory until the user explicitly confirms the standard EstimateInput review.
  document.addEventListener('visibilitychange',()=>{if(document.visibilityState==='visible')sessionChanged();});
  setInterval(()=>{if((current?.pending?.type==='estimate'||current?.pending?.type==='login'||current?.loading)&&document.visibilityState==='visible')sessionChanged();},1000);
  function beginSave(id){if(savingId)return false;savingId=id;return true;}
  function endSave(id){if(savingId===id)savingId=null;}
  return {open,receive,deactivate,back,sessionChanged,hasReceipt,beginSave,endSave};
})();
window.ShijiAI=ShijiAI;
