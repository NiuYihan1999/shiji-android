const BackupUI=(()=>{
  const esc=x=>App.esc(x??''), api=()=>window.ShijiBackup, db=()=>window.BackupData||BackupData;
  const version=SHIJI_APP_VERSION, schema='1.0', byId=id=>document.getElementById(id);
  const providers={local:'本机历史',nutstore:'坚果云','123pan':'123 云盘',webdav:'自定义 WebDAV'};
  const time=x=>{if(!x)return '尚无';const d=new Date(x);return Number.isNaN(+d)?String(x):d.toLocaleString('zh-CN',{hour12:false});};
  const progressLabels={setup:'连接设置中…',edit:'连接设置中…',test:'测试连接中…',backup:'正在备份…',enable:'正在处理…',continue:'正在处理…',forget:'正在断开…',history:'正在读取…',deleted:'正在读取…',restore:'正在恢复…',merge:'正在合并…',lock:'正在设置…',export:'正在导出…',repair:'正在检查并重建…'};
  const btn=(label,action,id='',primary=false)=>{
    const busy=busyActions.has(action+'|'+id);
    return '<button type="button" class="btn '+(primary?'primary':'secondary')+'" data-bk-action="'+esc(action)+'" data-bk-id="'+esc(id)+'"'+(busy?' disabled aria-busy="true"':'')+'>'+esc(busy?progressLabels[action]||'正在处理…':label)+'</button>';
  };
  function working(b,label){b.disabled=true;b.setAttribute('aria-busy','true');const old=b.textContent;b.textContent=label||progressLabels[b.dataset.bkAction]||'正在处理…';return()=>{b.textContent=old;b.disabled=false;b.removeAttribute('aria-busy');};}
  const targetLabel=t=>t?.label||providers[t?.provider]||'网络备份';
  const error=e=>App.toast(e?.message||String(e)||'操作失败，请重试。');
  const full=d=>db().isFullBackup?db().isFullBackup(d):d&&typeof d==='object'&&(String(d.format||'').startsWith('shiji-backup')||(d.foodsDoc&&d.logDoc));
  let latest=null, statusSeq=0, historySeq=0;
  const busyActions=new Set();
  function recentGroup(){
    return '<section class="bk-group bk-setting-row"><div><h3>最近删除</h3>'+
      '<p class="bk-meta" id="backup-recent-deleted">可找回 30 天内删除的单项记录。</p></div>'+
      btn('查看最近删除','deleted')+'</section>';
  }

  function settingsGroups(){
    return '<section class="bk-group"><h3 id="bk-network-heading" tabindex="-1">网盘连接</h3>'+
      '<div id="backup-targets" aria-busy="true"></div><div class="bk-add">'+
      btn('＋ 坚果云','setup','nutstore')+btn('＋ 123 云盘','setup','123pan')+
      btn('＋ 自定义 WebDAV','setup','webdav')+'</div>'+
      '<p class="bk-meta">使用网盘的应用密码连接。可以读取备份目录的人也能读取其中的记录。</p></section>';
  }

  function targetNotice(t){
    const messages=[t.error?.message||t.error,t.blockMessage,
      t.cleanupHeld?'有备份文件待核对，自动清理已暂停。可在历史版本中检查索引。':''];
    return messages.filter(Boolean).map(text=>'<p class="bk-attention">'+esc(text)+'</p>').join('');
  }

  function targetStatus(t){
    if(t.working)return '处理中';
    if(t.blocked)return '待确认';
    if(t.error)return '备份异常';
    return t.enabled&&t.pending?'待备份':'';
  }

  function targetRow(t,detail,actions,notes=''){
    const name=t.id==='local'?'本机':targetLabel(t);
    return '<article class="bk-target-row" aria-label="'+esc(name)+'"><div class="bk-setting-row">'+
      '<div class="bk-target-title"><strong>'+esc(name)+'</strong>'+
      (detail?'<small>'+esc(detail)+'</small>':'')+'</div>'+
      '<div class="bk-actions">'+actions+'</div></div>'+notes+'</article>';
  }

  function saveTarget(t){
    const detail=[targetStatus(t),t.lastSuccess?'上次成功 '+time(t.lastSuccess):''].filter(Boolean).join(' · ');
    const automatic='<button type="button" class="bk-auto" role="switch" aria-checked="'+Boolean(t.enabled)+
      '" aria-label="'+esc(targetLabel(t)+'自动备份')+'" data-bk-action="enable" data-bk-id="'+esc(t.id)+'"'+
      (busyActions.has('enable|'+t.id)?' disabled aria-busy="true"':'')+'>自动备份</button>';
    const action=t.blocked?btn('查看已有备份','review',t.id):btn('立即备份','backup',t.id);
    const decision=t.blocked?'<div class="bk-actions">'+btn('保留当前数据继续','continue',t.id)+'</div>':'';
    return targetRow(t,detail,automatic+action,targetNotice(t)+decision);
  }

  function recoveryTarget(t){
    return targetRow(t,t.blocked?'已有历史版本待核对':'',
      btn(t.blocked?'查看已有备份':'历史版本','history',t.id));
  }

  async function testConnection(t){
    const body=App.modal('测试连接',targetLabel(t));
    body.innerHTML='<p class="bk-meta" role="status">正在测试连接…</p><div class="bk-actions">'+
      btn('修改连接','edit',t.id)+btn('断开连接','forget',t.id)+'</div>';
    const report=body.firstElementChild;
    const active=()=>byId('sheet').open&&report.isConnected;
    for(const b of body.querySelectorAll('[data-bk-action]')){
      b.onclick=async()=>{
        const finish=working(b);
        try{
          if(await run(b.dataset.bkAction,t.id)&&active())App.closeModal();
        }catch(e){error(e);}finally{finish();}
      };
    }
    try{
      await api().test(t.id);
      if(active())report.textContent='连接测试通过。';
    }catch(e){
      if(active()){report.className='bk-attention';report.textContent=e?.message||'连接测试失败，请检查地址和凭据。';}
    }
  }

  const lastMarkup=new WeakMap();
  function fillRegion(id,markup){
    const region=byId(id);
    if(!region||lastMarkup.get(region)===markup)return;
    const old=region.contains(document.activeElement)?document.activeElement.closest('[data-bk-action]'):null;
    region.innerHTML=markup;
    region.removeAttribute('aria-busy');
    lastMarkup.set(region,markup);
    if(old){
      const replacement=[...region.querySelectorAll('[data-bk-action]')].find(b=>
        b.dataset.bkAction===old.dataset.bkAction && b.dataset.bkId===old.dataset.bkId && !b.disabled);
      replacement?.focus({preventScroll:true});
    }
  }

  function menuAttention(label){
    const badge=byId('backup-menu-attention');
    if(!badge)return;
    if(badge.textContent!==label)badge.textContent=label;
    badge.hidden=!label;
  }

  async function refresh(){
    const el=byId('bk-save-targets');
    if(!el)return;
    const seq=++statusSeq;
    const available=typeof window.ShijiNative?.backupRequest==='function';
    document.querySelectorAll('[data-bk-action="setup"]').forEach(b=>{
      const busy=busyActions.has('setup|'+b.dataset.bkId);
      b.disabled=!available||busy;
      b.textContent=busy?progressLabels.setup:'＋ '+providers[b.dataset.bkId];
      if(!available)b.title='请在安卓版食记中设置网盘连接';
    });
    // Deleted items and file imports remain usable if a target cannot be read.
    try{
      const deleted=await db().listDeleted();
      if(seq!==statusSeq||!el.isConnected)return;
      byId('backup-recent-deleted').textContent=deleted.length
        ?'可找回 '+deleted.length+' 项 · 保留 30 天':'暂无可找回项目 · 保留 30 天';
    }catch(_){}
    try{
      const s=await api().status();
      if(seq!==statusSeq||!el.isConnected)return;
      latest=s;
      const targets=s.targets||[],local=targets.find(t=>t.id==='local'),clouds=targets.filter(t=>t.id!=='local');
      const all=local?[local,...clouds]:clouds;
      const connect=available&&!clouds.length
        ?'<button type="button" class="text-btn bk-connect-link" data-bk-action="settings">连接网盘</button>':'';
      const localNotice=local?'':'<p class="bk-meta">本机历史暂不可用。</p>';
      fillRegion('bk-save-targets',localNotice+all.map(saveTarget).join('')+connect);
      fillRegion('bk-restore-targets',localNotice+all.map(recoveryTarget).join('')+connect);
      fillRegion('backup-targets',clouds.map(t=>targetRow(t,'',btn('测试连接','test',t.id))).join('')||
        '<p class="bk-meta">尚未连接网盘</p>');
      const alerts=targets.filter(t=>t.blocked||t.error||t.cleanupHeld).length;
      menuAttention(alerts?alerts+' 项待处理':'');
    }catch(e){
      if(seq!==statusSeq||!el.isConnected)return;
      const warning='<p class="bk-attention">'+esc(e.message||'暂时无法读取备份目标。')+'</p>';
      for(const id of ['bk-save-targets','bk-restore-targets','backup-targets'])fillRegion(id,warning);
      menuAttention('状态待核对');
    }
  }
  async function confirm(opts){return App.confirmAction(opts);}
  async function run(action,id){
    const service=api(),t=latest?.targets?.find(x=>x.id===id);
    switch(action){
      case 'settings':App.openDataSection('settings','#bk-network-heading');return;
      case 'review':
        App.openDataSection('import');
        await history(id);return;
      case 'setup':
      case 'edit':{
        const provider=action==='edit'?t.provider:id;
        const before=new Set((latest?.targets||[]).map(target=>target.id));
        const after=await service.setup(provider,action==='edit'?id:undefined);
        if(after?.cancelled||after?.canceled)return false;
        latest=after;
        const connected=after.targets.find(target=>!before.has(target.id)&&target.provider===provider) ||
          after.targets.find(target=>target.blocked&&(action==='edit'?target.id===id:target.provider===provider));
        if(connected?.blocked){App.openDataSection('import');await history(connected.id);return;}
        App.toast('连接设置已完成');break;
      }
      case 'test':await testConnection(t);return;
      case 'enable':if(t.enabled||await confirm({title:'启用自动备份',description:'允许食记在有数据变化且距上次成功满 1 小时时自动备份。',note:id==='local'?'本机版本保存在应用私有空间。':'备份内容将写入所选网盘。',confirmLabel:'启用'}))await service.enable(id,!t.enabled);break;
      case 'backup':{const result=await service.backupNow(id);App.toast(result?.message||'备份操作已完成');break;}
      case 'continue':
        if(await confirm({title:'保留当前数据继续',description:'目标已有历史，确认按本机当前状态开启独立备份？',note:'不会覆盖其他设备的备份。若本机为空，请先确认无需恢复历史。',confirmLabel:'确认继续'}))await service.continueCurrent(id);
        break;
      case 'forget':
        if(!await confirm({title:'断开网络备份',description:'停止此连接的自动备份并移除本机保存的连接凭据。',note:'网盘上的已有备份不会被删除。',confirmLabel:'断开连接',danger:true}))return false;
        await service.forget(id);
        break;
      case 'history':await history(id);return;
      case 'deleted':await deletedList();return;
    }
    await refresh();
    return true;
  }
  async function history(id,deviceId='',year=''){
    const ticket=++historySeq,ownDevice=latest?.device?.id||latest?.device;
    function repairButton(){
      return ownDevice&&(!deviceId||deviceId===ownDevice)?btn('修复本设备索引','repair'):'';
    }
    function bindRepair(body){
      const repair=body.querySelector('[data-bk-action="repair"]');
      if(!repair)return;
      repair.onclick=async()=>{
        if(!await confirm({title:'修复本设备的备份索引',description:'检查已有备份文件和有效索引，尝试重建本设备的历史。',note:'会校验相关数据并保留无法确认锁定或保护状态的项目；不会删除其他设备的备份。检查可能需要下载备份正文并耗费时间。',confirmLabel:'开始修复'}))return;
        const clear=working(repair);
        try{const result=await api().repair(id,ownDevice);
          App.toast(result.held?'已保留可恢复版本。'+result.skipped+' 个文件待核对，自动清理已暂停。':
            result.unchanged?'索引和可恢复文件已通过校验。':'已恢复 '+result.recovered+' 个版本。');
          await refresh();if(ticket===historySeq&&byId('sheet').open)await history(id,ownDevice,year);}
        catch(e){error(e);}finally{clear();}
      };
    }
    const body=App.modal('历史版本',targetLabel(latest?.targets?.find(t=>t.id===id)));body.innerHTML='<p class="bk-list-empty">正在读取历史…</p>';
    try {
    const devices=await api().devices(id);
    if(ticket!==historySeq||!body.isConnected||!byId('sheet').open)return;
    if(!devices.length){body.innerHTML='<p class="bk-list-empty">尚无备份版本。</p>'+repairButton();bindRepair(body);return;}
    const target=latest?.targets?.find(t=>t.id===id);
    const preferred=deviceId||(target?.blocked?target.referenceDevice:null);
    const device=devices.find(x=>x.id===preferred)||devices[0];deviceId=device.id;
    const years=await api().years(id,deviceId);
    if(year&& !years.map(String).includes(String(year)))year='';
    const versions=await api().versions(id,deviceId,year||undefined);
    if(ticket!==historySeq||!byId('sheet').open)return;
    const recovering=versions.some(v=>v.recoveryOnly)||(deviceId===ownDevice&&target?.cleanupHeld);
    body.innerHTML='<div class="bk-filter"><label>来源设备<select id="bk-device">'+devices.map(x=>'<option value="'+esc(x.id)+'" '+(deviceId===x.id?'selected':'')+'>'+esc(x.label||x.id)+'</option>').join('')+'</select></label><label>时间范围<select id="bk-year"><option value="">滚动历史</option>'+years.map(x=>'<option value="'+esc(x)+'" '+(String(x)===String(year)?'selected':'')+'>'+esc(x)+' 年月档</option>').join('')+'</select></label></div>'+
      '<div class="bk-version-list">'+(versions.map(v=>{
        const badges=[v.kind==='monthly'||year?'月档':v.kind==='full'?'完整':'累计差异',v.locked?'已锁定':null,v.protectedUntil?'保护版本':null,v.recoveryOnly||v.recoveredUncertain?'待核对':null].filter(Boolean);
        return '<button type="button" class="bk-version" data-bk-version="'+esc(v.id)+'"><div class="bk-version-head"><strong>'+esc(time(v.createdAt||v.created_at))+'</strong></div><div class="bk-badges">'+badges.map(b=>'<span class="bk-badge">'+esc(b)+'</span>').join('')+'</div><small>'+esc(v.reason||'')+(v.protectedUntil?' · 保护至 '+esc(time(v.protectedUntil)):'')+'</small></button>';
      }).join('')||'<p class="bk-list-empty">此范围暂无版本。</p>')+'</div>';
    if(recovering||(!year&&!versions.length)){
      body.insertAdjacentHTML('beforeend',(recovering?'<p class="bk-attention">已找回的版本可以查看、导出和恢复。请核对带有「待核对」标记的版本。</p>':'')+repairButton());
      bindRepair(body);
    }
    body.querySelector('#bk-device').onchange=e=>history(id,e.target.value,'').catch(error);
    body.querySelector('#bk-year').onchange=e=>history(id,deviceId,e.target.value).catch(error);
    body.querySelectorAll('[data-bk-version]').forEach(b=>b.onclick=async()=>{
      b.disabled=true;const previous=b.innerHTML;b.innerHTML='<strong>正在校验备份…</strong>';try{
        const v=versions.find(x=>x.id===b.dataset.bkVersion);
        const doc=await api().openVersion(id,deviceId,v.id);
        if(ticket!==historySeq||!byId('sheet').open)return;
        await showPreview(doc,{source:(device.label||device.id)+' · '+time(v.createdAt||v.created_at),back:()=>history(id,deviceId,year),targetId:id,guard:()=>ticket===historySeq&&byId('sheet').open,lock:year||v.recoveryOnly||deviceId!==ownDevice?null:async()=>{await api().lock(id,deviceId,v.id,!v.locked);await history(id,deviceId,year);},locked:v.locked,exportable:true});
      }catch(e){error(e);}finally{b.disabled=false;b.innerHTML=previous;}
    });
    }catch(e){
      if(ticket===historySeq&&byId('sheet').open){
        body.innerHTML='<p class="bk-attention">'+esc(e.message||'无法读取历史，请稍后重试。')+'</p><div class="bk-actions">'+btn('重试','retry-history')+repairButton()+(deviceId&&deviceId!==ownDevice?btn('返回本设备','return-own'):'')+'</div>';
        bindRepair(body);
        const own=body.querySelector('[data-bk-action="return-own"]');if(own)own.onclick=()=>history(id,ownDevice,'');
        body.querySelector('[data-bk-action="retry-history"]').onclick=()=>history(id,deviceId,year);
      }
    }
  }
  function metadata(doc){return {app:doc.app_version||doc.appVersion||'',schema:String(doc.schema_version||doc.schemaVersion||'旧式备份')};}
  async function inspect(doc,guard){
    const m=metadata(doc);
    let p;
    try{p=await db().preview(doc);}
    catch(e){if(guard&&!guard())return null;await confirm({title:'无法恢复此版本',description:'生成 App：'+(m.app||'未知')+'；当前 App：'+version+'。格式：'+m.schema+'；当前格式：'+schema+'。',note:e.message||'格式不受支持或数据校验失败。原数据未被修改。',available:false});return null;}
    if(guard&&!guard())return null;
    const a=p.appVersion||m.app,s=String(p.schemaVersion||m.schema);
    if(a!==version||s!==schema||p.legacy){
      if(!await confirm({title:'备份版本与当前版本不同',description:'生成 App：'+(a||'版本未知')+'；当前 App：'+version+'。备份格式：'+s+'；当前格式：'+schema+'。',note:(p.legacy?'已识别旧格式，将使用兼容转换；旧文件未包含的偏好及最近删除保留本机现状。':'格式兼容，已校验，可继续预览。')+(p.losses?.length?' '+p.losses.join('；'):'')+' 原文件不会被修改。',confirmLabel:'继续预览'}))return null;
    }
    return p;
  }
  function exportDoc(doc,filename='食记完整备份'){
    App.saveFile(new Blob([JSON.stringify(doc,null,2)],{type:'application/json;charset=utf-8'}),filename+'_'+new Date().toISOString().replace(/[:.]/g,'-')+'.json');
  }
  async function exportCurrent(){App.toast('正在生成完整备份…');exportDoc(await api().makeFull());}
  function statsTable(p){
    const keys=[['食物','foods'],['饮食','meals'],['测量','measurements'],['运动','exercises'],['饮食计划','plans']];
    return '<table class="bk-counts"><thead><tr><th>记录类别</th><th>当前本机</th><th>所选版本</th><th>精确恢复变化</th></tr></thead><tbody>'+keys.map(([name,key])=>{const a=p.currentStats[key]||0,b=p.stats[key]||0,d=b-a;return '<tr><th>'+name+'</th><td>'+a+'</td><td>'+b+'</td><td>'+(d>0?'+':'')+d+'</td></tr>';}).join('')+'</tbody></table>';
  }
  function mergeSummary(p){
    if(p.mergeError)return String(p.mergeError.message||p.mergeError);
    const m=p.merge||{},after=m.state?db().stats({...p.payload,journal:m.state}):null;
    return '新增 '+(m.added??0)+' · 更新 '+(m.updated??0)+' · 跳过 '+(m.skipped??0)+' · 冲突 '+(m.conflicts??0)+'。'+(after?' 合并后：食物 '+after.foods+' · 饮食 '+after.meals+' · 测量 '+after.measurements+' · 运动 '+after.exercises+' · 计划 '+after.plans+'。':'');
  }
  async function showPreview(doc,options={},verified){
    const p=verified||await inspect(doc,options.guard);if(!p||options.guard&&!options.guard())return false;
    const body=App.modal('备份预览',options.source||'核对数据后选择恢复方式');
    const m=p.merge||{};
    const conflicts=(m.nameConflicts||[]).filter((x,i,a)=>x.different&&!x.idConflict&&!x.batch&&a.findIndex(y=>y.kept===x.kept&&y.different&&!y.idConflict&&!y.batch)===i);
    const foodDescription=f=>f?((f.basis?.amount??'')+' '+(f.basis?.unit??'')+' / '+(f.nutrients_per_basis?.energy_kcal??'未知')+' kcal'):'—';
    body.innerHTML='<p class="bk-meta">生成 App：'+esc(p.appVersion||'未知')+' · 格式：'+esc(p.schemaVersion||'旧式备份')+'</p>'+statsTable(p)+
    (p.losses?.length?'<p class="bk-attention">'+esc(p.losses.join('；'))+'</p>':'')+
    '<div class="bk-choice"><strong>恢复到这个时刻</strong><p>完整替换本机业务数据与备份中的偏好；当前新增内容不会保留。操作前自动留下本机保护版本。</p>'+btn('精确恢复','restore','',true)+'</div>'+
    '<div class="bk-choice"><strong>合并到当前数据</strong><p>保留本机已有内容、趋势偏好及最近删除列表；备份中的偏好及最近删除仅随精确恢复采用。</p><p id="bk-merge-counts" aria-live="polite">'+esc(mergeSummary(p))+'</p>'+
    (m.remappedFoodIds?.length?'<p>食物编号重分配：'+esc(m.remappedFoodIds.map(x=>x.name+'（'+x.from+' → '+x.to+'）').join('、'))+'</p>':'')+
    (m.nameConflicts?.length?'<p>同名食物：'+esc([...new Set(m.nameConflicts.map(x=>x.name))].join('、'))+'。默认保留已有内容。</p>':'')+
    conflicts.map(x=>'<label class="import-group-choice"><span><strong>'+esc(x.name)+' · '+esc(x.kept)+'</strong><small>已有 '+esc(foodDescription(x.previous))+'；备份 '+esc(foodDescription(x.incoming))+'。原编号和历史餐次保留。</small><select data-bk-food="'+esc(x.kept)+'"><option value="keep">保留已有（默认）</option><option value="update">使用备份内容更新</option></select></span></label>').join('')+
    (m.groupChanges?.retained?'<label class="import-group-choice"><input type="checkbox" id="bk-prefer-groups"><span><strong>采用备份中的分组归属</strong><small>默认保留本机调整。</small></span></label>':'')+
    (p.mergeError?'<p class="bk-attention">此版本无法使用合并导入。可选择已经通过校验的精确恢复。</p>':btn('确认合并','merge','',true))+'</div><div class="bk-actions">'+(options.back?btn('返回版本列表','back'):'')+(options.exportable?btn('导出完整 JSON','export'):'')+(options.lock?btn(options.locked?'解除锁定':'锁定版本','lock'):'')+'</div>';
    const marker=body.firstElementChild;
    options={...options,guard:()=>byId('sheet').open&&marker.isConnected};
    const mergeChoices=()=>({preferFileGroups:!!body.querySelector('#bk-prefer-groups')?.checked,foodResolutions:[...body.querySelectorAll('[data-bk-food]')].filter(x=>x.value==='update').map(x=>x.dataset.bkFood)});
    let mergeSequence=0;
    const refreshMerge=async()=>{
      const seq=++mergeSequence,el=body.querySelector('#bk-merge-counts');
      if(!el)return;
      const commit=body.querySelector('[data-bk-action="merge"]');
      commit.disabled=true;el.textContent='正在重新计算合并结果…';
      try{
        const updated=await db().preview(doc,mergeChoices());
        if(seq===mergeSequence&&el.isConnected){el.textContent=mergeSummary(updated);commit.disabled=!!updated.mergeError;}
      }catch(e){if(seq===mergeSequence&&el.isConnected)el.textContent=e.message||'无法计算，请重新预览。';}
    };
    body.querySelectorAll('[data-bk-food],#bk-prefer-groups').forEach(el=>el.onchange=refreshMerge);
    body.querySelectorAll('[data-bk-action]').forEach(b=>b.onclick=async()=>{
      const action=b.dataset.bkAction;
      const clearWorking=working(b);
      try{
        if(action==='back'){await options.back();return;}
        if(action==='lock'){if(await confirm({title:options.locked?'解除锁定':'锁定版本',description:options.locked?'解除后该版本恢复普通保留规则。':'锁定后，直到手动解除前都不会被自动清理。',confirmLabel:options.locked?'解除锁定':'锁定'}))await options.lock();return;}
        if(action==='export'){exportDoc(p.doc||doc,'食记历史完整备份');return;}
        if(action==='restore'||action==='merge'){
          if(!await confirm({title:action==='restore'?'确认精确恢复':'确认合并导入',description:action==='restore'?'将本机业务数据替换为所选时刻的完整状态。':'将备份与当前数据合并，保留本机内容及所选冲突处理方式。',note:action==='restore'?'覆盖前必须成功写入本机保护版本；若失败则不替换。':'远端没有的记录不会被当作删除命令。本机偏好与最近删除保持不变。',danger:action==='restore',confirmLabel:action==='restore'?'确认恢复':'确认合并'}))return;
          try{await db().apply(p,action,{expectedHash:p.expectedHash,...mergeChoices()});}
          catch(e){error(e);if(/变[化更]|重新.*预览|changed/i.test(e.message||'')){if(byId('sheet').open)await showPreview(doc,options);}return;}
          let reconnectError='';
          if(options.targetId&&options.targetId!=='local'&&api().acceptRestored){try{await api().acceptRestored(options.targetId);}catch(e){reconnectError='；网络备份仍需确认：'+(e.message||'请重试');}}
          App.closeModal();App.render();App.toast((action==='restore'?'精确恢复已完成':'合并导入已完成')+reconnectError);
        }
      }catch(e){error(e);}finally{clearWorking();}
    });
    return true;
  }
  async function routeImport(docs){
    const selected=docs.filter(x=>full(x.data));if(!selected.length)return false;
    if(docs.length===1){
      const body=App.modal('检查完整备份',selected[0].name);
      body.innerHTML='<p class="bk-list-empty" aria-live="polite">正在验证格式与数据，请稍候…</p>';
      const marker=body.firstElementChild,guard=()=>byId('sheet').open&&marker.isConnected;
      // The marker is replaced after successful preview; the close check is
      // enough for subsequent re-preview when the reviewed journal changes.
      const shown=await showPreview(selected[0].data,{source:selected[0].name,guard});
      if(!shown&&guard())App.closeModal();
      return true;
    }
    // A full document includes information outside foods/log and has its own
    // exact-restore vs merge decision. Don't reinterpret it as two partial files.
    await confirm({title:'请单独导入完整备份',description:'本次选择了 '+docs.length+' 个文件，其中含 '+selected.length+' 份完整备份。',note:'完整备份包含独立恢复时点，并可能包含偏好和最近删除。为避免丢失数据，请每次选择一份完整备份并决定精确恢复或合并；食物库、饮食与体重日志等单项文件仍可同时选择。本次没有导入或修改任何数据。',available:false});
    const el=byId('import-error');if(el){el.hidden=false;el.textContent='请重新选择：完整备份一次只导入一份；可同时选择多个单项文件。';}
    return true;
  }
  async function deletedList(){
    const body=App.modal('最近删除','普通删除项目保留 30 天。');
    body.innerHTML='<p class="bk-list-empty">正在读取最近删除…</p>';
    const marker=body.firstElementChild,items=await db().listDeleted();
    if(!marker.isConnected||!byId('sheet').open)return;
    body.innerHTML='<div class="bk-version-list">'+(items.map(x=>'<article class="bk-target"><strong>'+esc(x.label||'已删除项目')+'</strong><div class="bk-meta">删除时间：'+esc(time(x.deleted_at))+'<br>保留至：'+esc(time(x.expires_at))+'</div><button type="button" class="btn secondary" data-bk-restore-deleted="'+esc(x.id)+'">找回</button></article>').join('')||'<p class="bk-list-empty">暂无可找回项目。</p>')+'</div>';
    body.querySelectorAll('[data-bk-restore-deleted]').forEach(b=>b.onclick=async()=>{
      const stop=working(b,'正在找回…');try{if(!await confirm({title:'找回此项目',description:'将所选项目恢复到当前本机数据，不会覆盖新同名食物。',confirmLabel:'找回'}))return;await db().restoreDeleted(b.dataset.bkRestoreDeleted);App.render();App.toast('已找回');await deletedList();}catch(e){error(e);}finally{stop();}
    });
  }
  function start(){
    document.addEventListener('click',e=>{
      if(e.target.closest('dialog'))return;
      const b=e.target.closest('[data-bk-action]');if(!b||b.disabled)return;
      const key=b.dataset.bkAction+'|'+b.dataset.bkId;if(busyActions.has(key))return;
      busyActions.add(key);const clearWorking=working(b);run(b.dataset.bkAction,b.dataset.bkId).catch(error).finally(()=>{busyActions.delete(key);clearWorking();refresh();});
    });
    window.addEventListener('shiji-backup-status',refresh);
    byId('sheet').addEventListener('close',()=>{historySeq++;});
    refresh();
  }
  return {recentGroup,settingsGroups,start,refresh,routeImport,exportCurrent,showPreview};
})();
window.BackupUI=BackupUI;
