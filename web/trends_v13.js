/* Independent trend range preferences, stored immediately in app WebView storage. */
const ShijiTrendPrefs=(()=>{
  const key='shiji.trend-ranges.v13',types=['energy','weight','waist'],presets=['all','7','14','month','days','dates'];
  let stored={};
  try{stored=JSON.parse(localStorage.getItem(key)||'{}')||{};}catch(_){}
  const prefs=Object.fromEntries(types.map(type=>{
    const state=stored[type]||{};
    return [type,{preset:presets.includes(state.preset)?state.preset:'all',
      count:typeof state.count==='string'?state.count:'7',
      start:typeof state.start==='string'?state.start:null,
      end:typeof state.end==='string'?state.end:null}];
  }));
  const get=type=>prefs[type];
  function save(){try{localStorage.setItem(key,JSON.stringify(prefs));}catch(_){}}
  function choose(type,preset,day,shift){
    if(!presets.includes(preset))return;
    const p=get(type);p.preset=preset;
    if(preset==='dates'){p.start??=shift(day,-6);p.end??=day;}
    save();
  }
  function set(type,field,value){if(['count','start','end'].includes(field)){get(type)[field]=value;save();}}
  return {get,choose,set};
})();

/* One minute-resolution clock wheel for every time input and the cutoff editor.
 * The browser scroll container provides touch momentum and CSS snap; mouse
 * users can click, drag, or scroll, and keyboard users can use arrows/digits. */
const ShijiTimeWheel=(()=>{
  const pad=n=>String(n).padStart(2,'0');
  function mount(host,time,onChange,labels=['小时','分钟']){
    const values=(DietClock.validTime(time)?time:DietClock.nowWall(App.state).time).split(':').map(Number);
    const row=document.createElement('div');row.className='v13-clock-wheels';
    const wheels=[];
    let syncing=true;
    function changed(){if(!syncing&&row.isConnected)onChange(get());}
    function create(limit,initial,label){
      const root=document.createElement('div');root.className='v13-wheel-root';
      const title=document.createElement('span');title.className='v13-wheel-label';title.textContent=label;
      const wheel=document.createElement('div');wheel.className='v13-wheel';wheel.tabIndex=0;
      wheel.setAttribute('role','spinbutton');wheel.setAttribute('aria-label',label);wheel.setAttribute('aria-valuemin','0');wheel.setAttribute('aria-valuemax',String(limit-1));
      const items=[];
      for(let i=0;i<limit;i++){
        const item=document.createElement('div');item.className='v13-wheel-item';item.dataset.value=pad(i);item.textContent=pad(i);
        item.setAttribute('aria-hidden','true');wheel.append(item);items.push(item);
      }
      const band=document.createElement('div');band.className='v13-wheel-band';band.setAttribute('aria-hidden','true');
      root.append(wheel,band,title);row.append(root);
      let current=initial,drag=null,ignoreClick=false,digits='',lastDigit=0;
      const step=()=>items[0].offsetHeight||44;
      function update(n,emit=true){
        n=Math.min(limit-1,Math.max(0,n));const old=current;current=n;
        wheel.setAttribute('aria-valuenow',String(n));wheel.setAttribute('aria-valuetext',pad(n));
        items.forEach((item,i)=>item.classList.toggle('selected',i===n));
        if(emit&&old!==n)changed();
      }
      function sync(){if(wheel.offsetHeight)update(Math.round(wheel.scrollTop/step()));}
      function set(n){
        n=Math.min(limit-1,Math.max(0,n));wheel.scrollTop=n*step();update(n);
      }
      wheel.addEventListener('scroll',sync,{passive:true});
      wheel.addEventListener('click',e=>{
        if(ignoreClick)return;const item=e.target.closest('.v13-wheel-item');if(item)set(Number(item.dataset.value));
      });
      wheel.addEventListener('pointerdown',e=>{
        if(e.pointerType!=='mouse'||e.button!==0)return;
        drag={id:e.pointerId,y:e.clientY,top:wheel.scrollTop,moved:false};ignoreClick=false;
      });
      wheel.addEventListener('pointermove',e=>{
        if(!drag||e.pointerId!==drag.id)return;
        if(Math.abs(e.clientY-drag.y)>4){
          if(!drag.moved){drag.moved=true;wheel.setPointerCapture(e.pointerId);wheel.classList.add('dragging');}
          wheel.scrollTop=drag.top+drag.y-e.clientY;
        }
      });
      function endDrag(){
        if(!drag)return;
        if(drag.moved){ignoreClick=true;wheel.classList.remove('dragging');set(Math.round(wheel.scrollTop/step()));setTimeout(()=>ignoreClick=false,0);}
        drag=null;
      }
      wheel.addEventListener('pointerup',endDrag);wheel.addEventListener('pointercancel',endDrag);
      wheel.addEventListener('pointerleave',()=>{if(drag&&!drag.moved)drag=null;});
      wheel.addEventListener('keydown',e=>{
        let n;
        if(['ArrowUp','ArrowLeft'].includes(e.key))n=current-1;
        else if(['ArrowDown','ArrowRight'].includes(e.key))n=current+1;
        else if(e.key==='PageUp')n=current-5;else if(e.key==='PageDown')n=current+5;
        else if(e.key==='Home')n=0;else if(e.key==='End')n=limit-1;
        else if(/^\d$/.test(e.key)){
          const now=performance.now();digits=now-lastDigit<800?(digits+e.key).slice(-2):e.key;lastDigit=now;n=Number(digits);
          if(n>=limit){digits=e.key;n=Number(digits);}
        }else return;
        e.preventDefault();set(n);
      });
      update(initial,false);
      return {set,read:()=>current,sync,root};
    }
    function get(){return wheels.map(w=>pad(w.read())).join(':');}
    wheels.push(create(24,values[0],labels[0]));
    const colon=document.createElement('span');colon.className='v13-wheel-colon';colon.textContent=':';row.append(colon);
    wheels.push(create(60,values[1],labels[1]));
    host.replaceChildren(row);
    function set(value){
      const nums=value.split(':').map(Number);syncing=true;wheels.forEach((w,i)=>w.set(nums[i]));syncing=false;changed();
    }
    if(row.offsetHeight)set(time||DietClock.nowWall(App.state).time);
    syncing=false;
    function flush(){wheels.forEach(w=>w.sync());return get();}
    return {get,set,flush};
  }
  return {mount};
})();
