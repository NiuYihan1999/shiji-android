// Dependency-free format/history tests with synthetic records. Run: node scripts/test-backup-history.js
'use strict';
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
require('../web/backup_history.js');
const H=globalThis.BackupHistory;
function memory(){
  const entries=new Map(),calls=[],cache=new Map();let seq=0,clock=0,failPath='',lostPath='';
  const err=status=>Object.assign(Error('simulated '+status),{status});
  const io={now:()=>clock,
    read:async(p,o={})=>{calls.push(['read',p,o]);if(!entries.has(p))throw err(404);const row=entries.get(p);if(o?.ifNoneMatch&&row.etag===o.ifNoneMatch)throw err(304);return {...row};},
    cacheRead:async(name)=>cache.get(name)??null,cacheWrite:async(name,text)=>{cache.set(name,text);},
    write:async(p,text,o={})=>{
      calls.push(['write',p]);
      if(failPath===p){failPath='';throw err(503);}
      const old=entries.get(p);
      if((o.ifMatch&&old?.etag!==o.ifMatch)||(o.ifNoneMatch&&old))throw err(412);
      const f={text,size:Buffer.byteLength(text),sha256:crypto.createHash('sha256').update(text).digest('hex'),etag:'"'+(++seq)+'"'};
      entries.set(p,f);if(lostPath===p){lostPath='';throw err(503);}return f;
    },
    mkdir:async p=>{let path='';for(const n of p.split('/')){path+=(path?'/':'')+n;if(!entries.has(path))entries.set(path,{isDir:true});}},
    list:async p=>{calls.push(['list',p]);const prefix=p?p+'/':'';return [...entries].filter(([k])=>k.startsWith(prefix)&&!k.slice(prefix.length).includes('/')).map(([k,v])=>({name:k.slice(prefix.length),isDir:!!v.isDir,size:v.size,etag:v.etag}));},
    remove:async p=>{calls.push(['remove',p]);if(!entries.delete(p))throw err(404);}
  };
  return {io,entries,calls,cache,fail:p=>failPath=p,lose:p=>lostPath=p,date:(d,more={})=>{
    clock=Date.parse(d);return {createdAt:new Date(clock).toISOString(),localDay:new Date(clock).toISOString().slice(0,10),timezone:'UTC',appVersion:'1.5.0',nonempty:true,...more};
  }};
}
(async()=>{
  const object={z:[null,0,false,{é:'中'}],a:{b:1,a:2}};
  assert.equal(await H.hash(object),crypto.createHash('sha256').update('{"a":{"a":2,"b":1},"z":[null,0,false,{"é":"中"}]}').digest('hex'));
  const full=await H.makeFull(object,{appVersion:'1.5.0',timezone:'UTC'});
  assert.deepEqual(await H.decodeFull(full),object);
  await assert.rejects(H.decodeFull({...full,schema_version:'2.0'}),/升级/);
  assert.deepEqual(await H.decodeFull({...full,schema_version:'1.1'}),object);
  await assert.rejects(H.decodeFull({...full,schema_version:'1.1',required_features:['new-required']}),/升级/);
  await assert.rejects(H.decodeFull({...full,schema_version:'1.1',unknown_header:0}),/升级/);
  await assert.rejects(H.decodeFull({...full,payload:{z:[]}}),/校验/);

  const m=memory(),h=H.open(m.io,'device-test-source');
  const data={journal:{foodsDoc:{foods:Array.from({length:50},(_,i)=>({food_id:'F'+i,rev:1,opaque:crypto.createHash('sha512').update(String(i)).digest('hex').repeat(8)}))},logDoc:{records:[{type:'meal',record_id:'M1',value:0},{type:'meal',record_id:'M1',revision:2,value:null}]}},prefs:{day:'2025-01-31'}};
  const feature='diet-plan-exercise-v1', nf=structuredClone(data);
  nf.journal.logDoc.records.push({type:'exercise',record_id:'E1'},{type:'diet_plan',record_id:'D1'});
  const withRecords=await H.makeFull(nf,{timezone:'UTC'});
  assert.deepEqual(withRecords.required_features,[feature]);
  assert.deepEqual(await H.decodeFull(withRecords),nf);
  const onlyTrash={journal:{logDoc:{records:[]}},recentlyDeleted:[{descriptor:{records:{changes:[{old:[{type:'exercise'}],now:[]}]}}}]};
  assert.deepEqual((await H.makeFull(onlyTrash,{timezone:'UTC'})).required_features,[feature]);
  const featureMemory=memory(),featureHistory=H.open(featureMemory.io,'feature-source');
  await featureHistory.save(data,featureMemory.date('2025-01-31T08:00:00Z',{id:'base'}));
  const change=await featureHistory.save(nf,featureMemory.date('2025-01-31T10:00:00Z',{id:'feature'}));
  assert.equal(change.kind,'diff');
  const diffDoc=JSON.parse(featureMemory.entries.get('feature-source/'+change.path).text);
  assert.deepEqual(diffDoc.required_features,['cumulative-diff-v1',feature]);
  const restoredFeature=await featureHistory.restore('feature');
  assert.deepEqual(restoredFeature.required_features,[feature]);
  assert.deepEqual(restoredFeature.payload,nf);
  featureMemory.date('2025-02-01T01:00:00Z');await featureHistory.maintain();
  const sealedFeature=await featureHistory.restore((await featureHistory.listMonthly(2025))[0].id);
  assert.deepEqual(sealedFeature.required_features,[feature]);
  assert.deepEqual(sealedFeature.payload,nf);

  const p1=structuredClone(data);p1.journal.foodsDoc.foods[0].name='a';
  const p2=structuredClone(p1);p2.journal.foodsDoc.foods[0].name='b';
  const p3=structuredClone(p2);p3.journal.logDoc.records.splice(1,1);p3.journal.foodsDoc.foods.reverse();
  const a=await h.save(data,m.date('2025-01-31T08:00:00Z',{id:'base'}));
  const b=await h.save(p1,m.date('2025-01-31T10:00:00Z',{id:'hour-old'}));
  const c=await h.save(p2,m.date('2025-01-31T12:00:00Z',{id:'locked',locked:true}));
  const d=await h.save(p3,m.date('2025-01-31T23:30:00Z',{id:'day-last',changeSeq:3}));
  assert.equal(a.kind,'full');assert.equal(b.kind,'diff');assert.equal(d.kind,'diff');
  assert.equal((await h.head()).id,'day-last');assert.equal(await h.hasNonEmpty(),true);
  m.calls.length=0;assert.deepEqual((await h.restore(d.id)).payload,p3);
  assert.equal(m.calls.filter(([op,path])=>op==='read'&&path.includes('/rolling/')).length,2);
  m.date('2025-02-01T01:00:00Z');const g1=await h.maintain();
  assert.equal(g1.sealed,1);assert.equal(g1.deleted,0);
  assert.equal((await h.list()).some(x=>x.id==='hour-old'),false);
  assert(m.entries.has('device-test-source/'+b.path));
  assert.deepEqual((await h.restore((await h.listMonthly(2025))[0].id)).payload,p3);
  m.date('2025-02-02T02:00:00Z');m.calls.length=0;const g2=await h.maintain();
  assert(g2.deleted>=1);
  assert.equal(m.calls.filter(([op,path])=>op==='read'&&path.includes('/rolling/')).length,0);
  assert(!m.entries.has('device-test-source/'+b.path));
  assert(m.entries.has('device-test-source/'+a.path));
  assert.deepEqual((await h.restore(c.id)).payload,p2);
  await h.lock(c.id,false);
  m.date('2025-03-10T01:00:00Z');await h.maintain({keepIds:[c.id]});
  assert((await h.list()).some(x=>x.id===c.id),'outbox root must survive aging/unlock');
  await h.maintain();assert(!(await h.list()).some(x=>x.id===c.id));
  assert.deepEqual((await h.restore((await h.listMonthly(2025))[0].id)).payload,p3);

  const src='device-test-retry',r=H.open(m.io,src);
  m.fail(src+'/index.json');
  await assert.rejects(r.save(data,m.date('2025-03-11T08:00:00Z',{id:'retry'})));
  const restored=await r.save(data,m.date('2025-03-11T09:00:00Z',{id:'retry'}));
  assert.equal(restored.id,'retry');assert.deepEqual((await r.restore('retry')).payload,data);
  m.fail(src+'/index.json');
  await assert.rejects(r.save(p1,m.date('2025-03-11T10:00:00Z',{id:'retry-later'})));
  await r.save(p1,m.date('2025-03-11T10:01:00Z',{id:'retry-later'}));
  assert.deepEqual((await r.restore('retry-later')).payload,p1);
  m.lose(src+'/index.json');
  await r.save(p2,m.date('2025-03-11T11:00:00Z',{id:'lost'}));
  assert.deepEqual((await r.restore('lost')).payload,p2);
  const head=src+'/index.json',prev=m.entries.get(head);
  m.entries.set(head,{...prev,text:'broken',etag:'"damaged"'});
  assert((await r.list()).every(x=>x.recoveryOnly));
  m.calls.length=0;await assert.rejects(r.maintain());assert.equal(m.calls.filter(([op])=>op==='remove').length,0);
  m.calls.length=0;const result=await r.repair();
  assert(result.recovered>=3);assert.equal(result.held,false);
  assert.equal(m.calls.filter(([op])=>op==='remove').length,0);
  assert([...m.entries.keys()].some(p=>p.startsWith(src+'/repair/index-head-')));
  const repaired=await r.list();assert(repaired.every(x=>x.locked&&x.recoveredUncertain));
  assert.deepEqual((await r.restore('lost')).payload,p2);

  // A different adapter instance simulates reopening the app. Its only cache
  // is the durable cache map exposed through cacheRead/cacheWrite.
  const cachedSrc='device-cache-test',cached=H.open({...m.io,verifiedWrites:true},cachedSrc);
  await cached.save(data,{...m.date('2025-03-12T08:00:00Z'),id:'cache-base'});
  const reopened=H.open({...m.io,verifiedWrites:true},cachedSrc);
  m.calls.length=0;await reopened.list();
  const indexReads=m.calls.filter(([op,path])=>op==='read'&&path===cachedSrc+'/index.json');
  assert.equal(indexReads.length,1);assert(indexReads[0][2].ifNoneMatch,'verified persistent cache reused by ETag');
  m.calls.length=0;await reopened.save(p1,{...m.date('2025-03-12T10:00:00Z'),id:'cache-diff'});
  assert.equal(m.calls.filter(([op,path])=>op==='read'&&path.startsWith(cachedSrc+'/rolling/')).length,0,'persisted base used, native verification not duplicated');
  assert.deepEqual((await reopened.restore('cache-diff')).payload,p1);
  const key=cachedSrc+'-head.json',good=m.cache.get(key);m.cache.set(key,good.replace('cache_sha256','bad_checksum'));
  const rejectedCache=H.open({...m.io,verifiedWrites:true},cachedSrc);
  m.calls.length=0;await rejectedCache.list();
  assert(!m.calls.find(([op,path])=>op==='read'&&path===cachedSrc+'/index.json')[2]?.ifNoneMatch,'corrupt cache ignored');

  // Missing dependency is not elevated into a valid restore point, and
  // unresolved damaged files remain held from physical GC.
  const badSrc='device-missing-base',bad=H.open({...m.io},badSrc);
  const badBase=await bad.save(data,{...m.date('2025-03-13T08:00:00Z'),id:'missing-base'});
  const badDiff=await bad.save(p1,{...m.date('2025-03-13T09:00:00Z'),id:'dependent'});
  const rescue={journal:{note:'independent valid state'}};
  const goodFull=await bad.save(rescue,{...m.date('2025-03-13T10:00:00Z'),id:'rescue'});
  assert.equal(badDiff.kind,'diff');assert.equal(goodFull.kind,'full');
  m.entries.delete(badSrc+'/'+badBase.path);
  const brokenHead=m.entries.get(badSrc+'/index.json');
  m.entries.set(badSrc+'/index.json',{...brokenHead,text:'broken',etag:'"damaged2"'});
  m.calls.length=0;const repairedPartial=await bad.repair();assert(repairedPartial.held&&repairedPartial.skipped>=2);
  assert.equal(m.calls.filter(([op])=>op==='remove').length,0);
  assert.deepEqual((await bad.list()).map(x=>x.id),['rescue']);
  assert.deepEqual((await bad.restore('rescue')).payload,rescue);
  m.date('2025-05-13T08:00:00Z');m.calls.length=0;assert((await bad.maintain()).held);assert(m.entries.has(badSrc+'/'+badDiff.path));
  assert.equal(m.calls.filter(([op])=>op==='remove').length,0);
  await assert.rejects(H.open({...m.io,ownerDevice:'different-device'},badSrc).repair(),/本机/);
  const incompatible=m.entries.get(badSrc+'/index.json');
  m.entries.set(badSrc+'/index.json',{...incompatible,text:JSON.stringify({...JSON.parse(incompatible.text),schema_version:'2.0'}),etag:'"new-schema"'});
  m.calls.length=0;await assert.rejects(bad.repair(),/升级/);assert.equal(m.calls.filter(([op])=>op==='write'||op==='remove').length,0);
  console.log('PASS: logical/physical checks, compatibility, cumulative restore, 24h GC, archive, pinning, stable retries, cache ETags, native write verification, repair quarantine');
})().catch(e=>{console.error(e);process.exitCode=1;});
