window.ShijiBackup = (() => {
  'use strict';
  const VERSION = SHIJI_APP_VERSION;
  const HOUR = 3600000, DAY = 24 * HOUR;
  const controlPath = '_app/scheduler.json';
  const histories = new Map(), jobs = new Map(), failedAttempts = new Map();
  let config, controls, loading, controlTail = Promise.resolve(), tickPromise;
  let wakeTimer, tickAgain = false, started = false, lastHash = null, epoch = 0, notified = false;
  const localIO = BackupTransport.io('local');
  const clone = x => JSON.parse(JSON.stringify(x));
  const signal = () => {
    if (notified) return;
    notified = true;
    queueMicrotask(() => { notified = false; window.dispatchEvent(new Event('shiji-backup-status')); });
  };
  const message = err => err?.message || '备份未完成，请重试。';
  const devicePattern = /^device-[a-zA-Z0-9_-]{8,100}$/;
  const fresh = () => ({version: 1, seq: 0, targets: {}, outbox: {}});
  const targetState = (c, id) => c.targets[id] || (c.targets[id] = {
    enabled: false, initialized: id === 'local', lastSuccess: null, hash: null,
    ackSeq: 0, error: '', blocked: null, allowEmpty: false, everNonempty: false
  });
  function localDay(time = Date.now()) {
    const d = new Date(time);
    return String(d.getFullYear()).padStart(4, '0') + '-' +
      String(d.getMonth()+1).padStart(2,'0') + '-' + String(d.getDate()).padStart(2,'0');
  }
  function history(target, device = config.device) {
    const key = target + '/' + device;
    if (!histories.has(key)) {
      const io=BackupTransport.io(target);io.ownerDevice=config.device;
      histories.set(key,BackupHistory.open(io,device));
    }
    return histories.get(key);
  }
  function known(id) {
    if (!config?.targets?.some(t => t.id === id)) throw Error('该备份连接已断开。');
  }
  function checkDevice(device) {
    if (!devicePattern.test(device)) throw Error('备份来源的设备编号无效。');
  }
  async function loadControls() {
    try {
      const row = await localIO.read(controlPath);
      const val = JSON.parse(row.text);
      if (val?.version !== 1 || !val.targets || !val.outbox || !Number.isSafeInteger(val.seq)) {
        throw Error('本机备份设置的格式无法识别，请先保留已有历史。');
      }
      return {val, etag: row.etag};
    } catch (err) {
      if (err.status === 404) return {val: fresh(), etag: null};
      throw err;
    }
  }
  function init() {
    if (loading) return loading;
    loading = (async () => {
      config = await BackupTransport.call('config');
      checkDevice(config.device);
      if (!config.targets.some(t=>t.id==='local')) throw Error('无法读取本机备份目录。');
      controls = (await loadControls()).val;
      return config;
    })().catch(err => { loading = null; throw err; });
    return loading;
  }
  // Several destinations can finish independently. A committed metadata update
  // rereads the small control document under a lock instead of overwriting peers.
  function update(mutator) {
    const work = async () => {
      await init();
      for (let attempt = 0; attempt < 3; attempt++) {
        const {val, etag} = await loadControls();
        const previous = JSON.stringify(val);
        const result = mutator(val);
        if (JSON.stringify(val) !== previous) {
          await localIO.mkdir('_app');
          try {
            await localIO.write(controlPath, JSON.stringify(val), etag ? {ifMatch:etag} : {ifNoneMatch:'*'});
          } catch (err) { if (err.status === 412 && attempt < 2) continue; throw err; }
        }
        controls = val;
        return result;
      }
    };
    const task = () => navigator.locks?.request ? navigator.locks.request('shiji.backup.controls', work) : work();
    const result = controlTail.then(task, task);
    controlTail = result.catch(()=>{});
    return result;
  }
  function serial(id, fn) {
    const prior = jobs.get(id) || Promise.resolve();
    const invoke = () => navigator.locks?.request ? navigator.locks.request('shiji.backup.target.' + id, fn) : fn();
    const task = prior.catch(()=>{}).then(invoke);
    jobs.set(id, task);
    return task.finally(()=>{ if (jobs.get(id) === task) jobs.delete(id); });
  }
  function snapshot() {
    if (!window.BackupData?.writable()) throw Error('本机记录暂时无法可靠读取，备份与清理已暂停。');
    return BackupData.capture();
  }
  function captureTime(now=Date.now()) {
    return {createdAt:new Date(now).toISOString(),localDay:localDay(now),
      timezone:Intl.DateTimeFormat().resolvedOptions().timeZone || '',timezoneOffset:-new Date(now).getTimezoneOffset()};
  }
  function changed(reason) {
    epoch++; lastHash = null;
    update(c=>{ c.seq++; }).catch(err=>console.warn('食记备份变更序号尚未保存'));
    signal();
    if (started) {
      if (tickPromise) tickAgain=true;
      else requestTick(250);
    }
  }
  function requestTick(delay = 0) {
    clearTimeout(wakeTimer);
    if (document.visibilityState === 'hidden') return;
    wakeTimer = setTimeout(()=>{ tick().catch(()=>{}); }, Math.max(0, delay));
  }
  async function devices(id) {
    await init(); known(id);
    let rows;
    try { rows = await BackupTransport.io(id).list(''); }
    catch (err) { if (err.status !== 404) throw err; rows = []; }
    const names = rows.filter(r => r.isDir && devicePattern.test(r.name)).map(r=>r.name);
    const foreign=[...new Set(names.filter(n=>n!==config.device))];
    const all=names.includes(config.device)?[config.device,...foreign]:[...foreign,config.device];
    return all.map(name=>({id:name,label:name===config.device?'本机（当前设备）':'设备 '+name.slice(-8),exists:names.includes(name)}));
  }
  async function block(id, code, source = config.device) {
    await update(c=>{ const t=targetState(c,id); t.blocked=code; t.referenceDevice=source; t.everNonempty=true; t.error=''; });
    signal();
  }
  async function verifyDestination(id, empty) {
    let t = targetState(controls,id);
    if (t.blocked) return false;
    if (!t.initialized && id !== 'local') {
      const sources = await devices(id);
      for (const source of sources.filter(x => x.exists)) {
        const h = history(id,source.id);
        const versions = await h.list();
        if (versions.length || (await h.monthlyYears()).length) {
          await block(id, empty?'empty':'existing',source.id);
          return false;
        }
      }
      await update(c=>{ targetState(c,id).initialized=true; });
      t = targetState(controls,id);
    }
    if (id !== 'local' && empty && t.everNonempty && !t.allowEmpty) {
      await block(id,'empty'); return false;
    }
    return true;
  }
  function inQueue(c, target) {
    return Object.entries(c.outbox).filter(([,item])=>item.targets.includes(target))
      .sort((a,b)=>a[1].createdAt.localeCompare(b[1].createdAt));
  }
  function stagedPath(target) {
    if(!/^[a-zA-Z0-9_-]{1,160}$/.test(target))throw Error('备份连接编号无效。');
    return '_app/staged/'+target+'.json.gz';
  }
  async function readStage(target) {
    try {
      const item=JSON.parse((await localIO.read(stagedPath(target))).text);
      if(item.version!==1 || item.target!==target || !item.meta?.id ||
          !['ordinary','protection','send-protection'].includes(item.kind))throw Error('待传文件的格式无法识别。');
      if(await BackupHistory.hash(item.payload)!==item.hash)throw Error('待传备份未通过校验，请保留已有历史。');
      return item;
    } catch(err) { if(err.status===404)return null;throw err; }
  }
  async function finishStage(target,item) {
    const result=await history(target).save(item.payload,item.meta);
    await update(c=>{
      const t=targetState(c,target);
      if(t.appliedStage===item.meta.id)return;
      if(item.kind==='ordinary') {
        const same=t.hash===item.hash;
        t.hash=item.hash;t.ackSeq=item.meta.changeSeq;t.everNonempty ||= item.visible;
        if(!result.unchanged||!same||!t.lastSuccess)t.lastSuccess=new Date().toISOString();
        if(item.visible)t.allowEmpty=false;
      } else if(item.kind==='protection') {
        t.hasProtection=true;
        const destinations=item.destinations.filter(id=>config.targets.some(t=>t.id===id));
        if(destinations.length)c.outbox[result.id]={localId:result.id,reason:item.meta.reason,createdAt:item.meta.createdAt,
          localDay:item.meta.localDay,timezone:item.meta.timezone,timezoneOffset:item.meta.timezoneOffset,
          protectedUntil:item.meta.protectedUntil,changeSeq:item.meta.changeSeq,targets:destinations};
      } else {
        const queued=c.outbox[item.queueId];
        if(queued) {
          queued.targets=queued.targets.filter(id=>id!==target);
          if(!queued.targets.length)delete c.outbox[item.queueId];
        }
      }
      t.error='';t.appliedStage=item.meta.id;
    });
    await localIO.remove(stagedPath(target));
    return result;
  }
  async function saveStage(target,kind,payload,meta,extra={}) {
    const previous=await readStage(target);
    if(previous)await finishStage(target,previous);
    const item={version:1,target,kind,payload,meta:{...meta,id:meta.id||BackupTransport.uuid()},
      hash:await BackupHistory.hash(payload),...extra};
    await localIO.mkdir('_app/staged');
    await localIO.write(stagedPath(target),JSON.stringify(item),{ifNoneMatch:'*'});
    return finishStage(target,item);
  }
  async function sendProtected(target) {
    // Even while the empty-state guard is active, an already authorized,
    // nonempty pre-delete snapshot can safely be appended to this stream.
    const state=targetState(controls,target);
    if(!state.initialized || (state.blocked && state.blocked!=='empty'))return;
    for(const [key,item] of inQueue(controls,target)) {
      const doc=await history('local').restore(item.localId);
      const payload=await BackupHistory.decodeFull(doc),stats=BackupData.stats(payload);
      if(state.blocked && stats.empty)continue;
      const expiry=Math.max(Date.parse(item.protectedUntil),Date.now()+30*DAY);
      await saveStage(target,'send-protection',payload,{id:item.localId,
        createdAt:item.createdAt,localDay:item.localDay,timezone:item.timezone,timezoneOffset:item.timezoneOffset,
        changeSeq:item.changeSeq,appVersion:VERSION,reason:item.reason,force:true,nonempty:!stats.visibleEmpty,
        protectedUntil:new Date(expiry).toISOString()},{queueId:key});
    }
  }
  async function protect(reason,original) {
    await init();
    const payload=original||snapshot(),stamp=captureTime();
    return serial('local',async()=>{
      const meta={...stamp,appVersion:VERSION,reason:String(reason||'操作前保护'),
        protectedUntil:new Date(Date.parse(stamp.createdAt)+30*DAY).toISOString(),
        force:true,changeSeq:controls.seq,nonempty:!BackupData.stats(payload).visibleEmpty};
      const destinations=config.targets.filter(t=>t.id!=='local'&&targetState(controls,t.id).enabled).map(t=>t.id);
      const entry=await saveStage('local','protection',payload,meta,{destinations});
      signal();return entry;
    });
  }
  async function perform(target, manual, captured) {
    known(target);
    let state=targetState(controls,target);
    if(!manual && !state.enabled && target!=='local') return;
    const empty = captured.empty, now=Date.now();
    if (target!=='local' && navigator.onLine===false) {
      throw Error('当前离线，联网后将继续备份。');
    }
    if (!manual && (failedAttempts.get(target)?.retryAt||0)>now) return;
    const staged=await readStage(target);
    // An interrupted publication has already been authorized. Complete it with
    // the original immutable bytes before calculating a backup of later edits.
    if(staged && (!state.blocked || staged.kind==='send-protection'))await finishStage(target,staged);
    state=targetState(controls,target);
    if (!state.initialized || state.blocked || (target!=='local' && captured.visibleEmpty && state.everNonempty && !state.allowEmpty)) {
      await verifyDestination(target,captured.visibleEmpty);
    }
    state=targetState(controls,target);
    const elapsed = state.lastSuccess ? now - Date.parse(state.lastSuccess) : Infinity;
    if (elapsed < -5*60000) throw Error('本机时间早于上次成功备份，请核对系统时间。');
    if (target!=='local' && (manual || elapsed>=HOUR || state.blocked==='empty')) await sendProtected(target);
    if (state.blocked) { if(manual) throw Error('请先查看已有历史并确认如何继续。'); return; }

    let result;
    if ((manual || state.enabled) && (!empty || state.allowEmpty || (target==='local' && state.everNonempty)) &&
        (manual || (!state.lastSuccess || elapsed>=HOUR)) && (manual || state.hash!==captured.hash)) {
      result=await saveStage(target,'ordinary',captured.payload,{
        ...captured.stamp,appVersion:VERSION,changeSeq:captured.seq,nonempty:!captured.visibleEmpty,reason:manual?'手动备份':'自动备份'
      },{visible:!captured.visibleEmpty});
    } else if (manual && empty && !state.everNonempty && !state.allowEmpty) {
      return {unchanged:true,empty:true,message:'当前没有可备份的记录。'};
    }
    const daily=localDay();
    // Don't remove anything from an unreadable/empty-guarded or conflicting stream.
    if ((state.enabled || manual || state.lastSuccess || state.hasProtection) && (state.maintained!==daily || manual)) {
      const queued=Object.values(controls.outbox);
      const maintenance=await history(target).maintain({keepIds:target==='local'?queued.map(r=>r.localId):[],
        pendingMonths:target==='local'?[]:queued.filter(r=>r.targets.includes(target)).map(r=>r.localDay.slice(0,7))});
      await update(c=>{const t=targetState(c,target);t.maintained=daily;t.cleanupHeld=!!maintenance.held;});
    }
    if(state.error) await update(c=>{targetState(c,target).error='';});
    failedAttempts.delete(target);
    return result && !result.unchanged ? {...result,message:'备份已保存。'} : {unchanged:true,message:'当前内容与上次备份相同。'};
  }
  async function runTarget(id,manual,captured) {
    try { return await perform(id,manual,captured); }
    catch(err) {
      const failures=(failedAttempts.get(id)?.count||0)+1;
      failedAttempts.set(id,{count:failures,retryAt:Date.now()+Math.min(60,2**Math.min(6,failures-1))*60000});
      await update(c=>{targetState(c,id).error=message(err);}).catch(()=>{});
      throw err;
    } finally { signal(); }
  }
  async function captureCurrent() {
    await init(); await controlTail;
    const seq=controls.seq, token=epoch, payload=snapshot(), stamp=captureTime();
    const hash=await BackupHistory.hash(payload);
    const {empty,visibleEmpty}=BackupData.stats(payload);
    // Permission to keep a particular empty journal ends when it is populated.
    if(!visibleEmpty && Object.values(controls.targets).some(t=>t.allowEmpty)){
      await update(c=>{for(const t of Object.values(c.targets))t.allowEmpty=false;});
    }
    if(token===epoch)lastHash={hash,empty,visibleEmpty};
    return {payload,hash,empty,visibleEmpty,seq,stamp};
  }
  function nextWake() {
    const now=Date.now(),nextDay=new Date(now); nextDay.setHours(24,0,1,0);
    let wake=+nextDay;
    for(const t of config.targets) {
      const state=targetState(controls,t.id);
      if(!state.enabled)continue;
      const retry=failedAttempts.get(t.id)?.retryAt;
      if(retry&&retry>now){wake=Math.min(wake,retry);continue;}
      if(state.blocked || !lastHash || (state.hash===lastHash.hash&&!inQueue(controls,t.id).length))continue;
      const due=Date.parse(state.lastSuccess||'')+HOUR;
      if(due>now)wake=Math.min(wake,due);
    }
    requestTick(Math.max(200,wake-now));
  }
  function tick() {
    if(tickPromise){tickAgain=true;return tickPromise;}
    tickPromise=(async()=>{
      await init();
      do {
        tickAgain=false;
        if(document.visibilityState==='hidden'||!BackupData.writable())return;
        const captured=await captureCurrent();
        await Promise.allSettled(config.targets.filter(t=>t.id==='local'||targetState(controls,t.id).enabled)
          .map(t=>serial(t.id,()=>runTarget(t.id,false,captured))));
      } while(tickAgain);
    })().finally(()=>{
      tickPromise=null;
      if(config&&controls)nextWake();
    });
    return tickPromise;
  }
  async function status() {
    await init(); await controlTail;
    if(!lastHash && window.BackupData?.writable())await captureCurrent();
    return {device:config.device,targets:config.targets.map(t=>{
      const state=targetState(controls,t.id);
      const pending=!!inQueue(controls,t.id).length || !!(lastHash && lastHash.hash!==state.hash &&
        (!lastHash.empty || state.everNonempty || state.allowEmpty));
      const blockMessage=state.blocked==='empty'?'本机当前为空，网盘已有历史。可恢复已有版本，也可确认保留当前空库。':
        state.blocked?'这个目录已有备份。请查看已有版本，或确认以本机数据开启独立历史。':'';
      return {...t,...clone(state),pending,working:jobs.has(t.id),blockMessage};
    })};
  }
  async function backupNow(id) {
    await init(); known(id);
    return serial(id,async()=>runTarget(id,true,await captureCurrent()));
  }
  async function enable(id, value) {
    await init(); known(id);
    await update(c=>{targetState(c,id).enabled=!!value;});
    signal();
    if(value)await tick();
    return status();
  }
  async function setup(provider,id) {
    await init();
    const result=await BackupTransport.call('setup',{provider,...(id?{id}:{})});
    if(result?.cancelled || result?.canceled)return {...await status(),cancelled:true};
    const next=await BackupTransport.call('config'),oldIds=config.targets.map(t=>t.id);
    config=next;
    await update(c=>{
      for(const t of next.targets) if(!oldIds.includes(t.id)) targetState(c,t.id).enabled=true;
      if(id&&!next.targets.some(t=>t.id===id)) discard(c,id);
    });
    failedAttempts.clear(); signal(); await tick();
    return status();
  }
  function discard(c,id) {
    delete c.targets[id];
    for(const [key,item] of Object.entries(c.outbox)){
      item.targets=item.targets.filter(v=>v!==id);
      if(!item.targets.length)delete c.outbox[key];
    }
  }
  async function forget(id) {
    await init(); known(id);
    if(id==='local')throw Error('本机历史始终可用。');
    return serial(id,async()=>{
      await BackupTransport.call('forget',{target:id});
      config=await BackupTransport.call('config');
      await update(c=>discard(c,id)); signal(); return status();
    });
  }
  async function accept(id) {
    await init(); known(id);
    const empty=BackupData.stats(snapshot()).visibleEmpty;
    await update(c=>{
      const t=targetState(c,id); t.initialized=true;t.blocked=null;t.allowEmpty=empty;t.error='';
    });
    signal();failedAttempts.delete(id);requestTick(0);
  }
  async function browse(id,device) { await init();known(id);checkDevice(device);return history(id,device); }
  async function versions(id,device,year) {
    const h=await browse(id,device);return year?h.listMonthly(String(year)):h.list();
  }
  async function years(id,device){return (await browse(id,device)).monthlyYears();}
  async function openVersion(id,device,snapshotId){return (await browse(id,device)).restore(snapshotId);}
  async function lock(id,device,snapshotId,value){
    await init();known(id);if(device!==config.device)throw Error('只能修改本机创建版本的锁定状态。');
    return serial(id,async()=>{const result=await history(id).lock(snapshotId,!!value);signal();return result;});
  }
  async function repair(id,device){
    await init();known(id);
    if(device!==config.device)throw Error('只能修复本机负责写入的设备目录。');
    if(!BackupData.writable())throw Error('请先确认本机存储可正常读取。');
    return serial(id,async()=>{
      const result=await history(id).repair();
      failedAttempts.delete(id);
      await update(c=>{const t=targetState(c,id);t.error='';t.cleanupHeld=!!result.held;delete t.maintained;});
      signal();return result;
    });
  }
  async function makeFull(){
    // Manual export is also the rescue path for a usable in-memory journal.
    if(!JournalStore.state || JournalStore.readonly || (JournalStore.mode!=='memory' && !BackupData.writable()))
      throw Error('本机记录未能完整读取，无法生成可靠的完整备份。');
    const payload=BackupData.capture();
    return BackupHistory.makeFull(payload,{...captureTime(),appVersion:VERSION,reason:'手工导出'});
  }
  function start(){
    if(started)return;
    started=true;
    const resume=()=>{if(document.visibilityState!=='hidden'){failedAttempts.clear();requestTick(0);}};
    window.addEventListener('online',resume);
    window.addEventListener('shiji-backup-resume',resume);
    document.addEventListener('visibilitychange',resume);
    window.addEventListener('storage',()=>{lastHash=null;requestTick(250);});
    init().then(()=>{signal();requestTick(0);}).catch(()=>signal());
  }
  return {start,status,tick,changed,protect,enable,setup,forget,backupNow,devices,versions,years,
    openVersion,lock,repair,makeFull,continueCurrent:accept,acceptRestored:accept,
    test:async id=>{await init();known(id);return BackupTransport.call('test',{target:id});}};
})();
