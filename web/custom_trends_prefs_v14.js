/* The v13 key is deliberately retained to migrate old ranges in place. */
const ShijiTrendPrefs=(()=>{
  const key='shiji.trend-ranges.v13',presets=['all','7','days','dates'];
  let stored={};
  try{stored=JSON.parse(localStorage.getItem(key)||'{}')||{};}catch(_){}
  const prefs=Object.assign(Object.create(null),stored);
  function save(){try{localStorage.setItem(key,JSON.stringify(prefs));}catch(_){}}
  function get(type,day=new Date().toISOString().slice(0,10)){
    const old=prefs[type]||{};
    if(old.preset==='14'||old.preset==='month'){
      const d=new Date(day+'T00:00:00Z'),prior=new Date(d),date=d.getUTCDate();
      prior.setUTCDate(1);prior.setUTCMonth(prior.getUTCMonth()-1);
      const last=new Date(prior);last.setUTCMonth(last.getUTCMonth()+1,0);
      prior.setUTCDate(Math.min(date,last.getUTCDate())+1);
      const count=old.preset==='14'?14:Math.round((d-prior)/86400000)+1;
      prefs[type]={...old,preset:'days',count:String(count)};save();
    }
    if(!presets.includes(prefs[type]?.preset))prefs[type]={preset:'all',count:'7',start:null,end:null};
    const p=prefs[type];
    if(typeof p.count!=='string')p.count='7';
    if(typeof p.start!=='string')p.start=null;
    if(typeof p.end!=='string')p.end=null;
    return p;
  }
  function choose(type,preset,day,shift){
    if(!presets.includes(preset))return;
    const p=get(type,day);p.preset=preset;
    if(preset==='dates'){p.start??=shift(day,-6);p.end??=day;}
    save();
  }
  function set(type,field,value){if(['count','start','end'].includes(field)){get(type)[field]=value;save();}}
  return {get,choose,set};
})();
