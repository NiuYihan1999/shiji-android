/* Shared calendar/clock dialogs and measurement time semantics. */
const ShijiDatePicker = (() => {
  const pad=n=>String(n).padStart(2,'0');
  function localParts(state,now=new Date()){
    let fmt;try{fmt=new Intl.DateTimeFormat('en-CA',{timeZone:state?.logDoc?.time_rules?.timezone||'Asia/Shanghai',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23'});}
    catch(_){fmt=new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Shanghai',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23'});}
    const p=Object.fromEntries(fmt.formatToParts(now).map(x=>[x.type,x.value]));
    return {day:p.year+'-'+p.month+'-'+p.day,time:p.hour+':'+p.minute};
  }
  const calendarState=state=>({...state,logDoc:{...state.logDoc,time_rules:{...state.logDoc.time_rules,day_cutoff:'00:00'}}});
  function measurementTime(state,day,time,diary){
    return {day,at:Model.timeForDay(diary?state:calendarState(state),day,time||localParts(state).time)};
  }
  function recordedDays(state){
    return new Set(Model.activeRecords(state)
      .filter(r=>Model.validDay(r.diet_date) && (r.type!=='day_summary' || r.meal_count!==0))
      .map(r=>r.diet_date));
  }
  function smoothPath(points){
    if(!points.length)return '';
    let path='M '+points[0].join(',');
    // Weighted harmonic interior tangent (Fritsch-Carlson). Clamp tangent
    // magnitude pair for monotone interpolation over uneven date spacing.
    const d=[],h=[],m=[];
    for(let i=1;i<points.length;i++){h.push(points[i][0]-points[i-1][0]);d.push((points[i][1]-points[i-1][1])/h.at(-1));}
    if(!d.length)return path;
    m[0]=d[0];m[d.length]=d.at(-1);
    for(let i=1;i<d.length;i++){
      const l=d[i-1],r=d[i],a=2*h[i]+h[i-1],b=h[i]+2*h[i-1];
      m[i]=!l||!r||Math.sign(l)!==Math.sign(r)?0:(a+b)/(a/l+b/r);
    }
    for(let i=0;i<d.length;i++){
      if(!d[i]){m[i]=m[i+1]=0;continue;}
      const a=m[i]/d[i],b=m[i+1]/d[i],norm=Math.hypot(a,b);
      if(norm>3){m[i]*=3/norm;m[i+1]*=3/norm;}
    }
    for(let i=0;i<d.length;i++){
      const [x1,y1]=points[i],[x2,y2]=points[i+1],w=h[i]/3;
      // Clamped Bezier controls guarantee each interval is bounded by its measured endpoints.
      const bound=y=>Math.max(Math.min(y1,y2),Math.min(Math.max(y1,y2),y));
      path+=' C '+[x1+w,bound(y1+w*m[i])].join(',')+' '+[x2-w,bound(y2-w*m[i+1])].join(',')+' '+[x2,y2].join(',');
    }
    return path;
  }
  let dialog,target,draft,month;
  const inputSelector='input[type="date"],input[type="time"]';
  function back(){if(!dialog?.open)return false;dialog.close('cancel');return true;}
  const el=(tag,cls,txt)=>{const e=document.createElement(tag);if(cls)e.className=cls;if(txt!==undefined)e.textContent=txt;return e;};
  function button(txt,cls,action){const b=el('button',cls,txt);b.type='button';b.onclick=action;return b;}
  const validDate=d=>Model.validDay(d);
  function today(){return localParts(App.state).day;}
  function inRange(d){return validDate(d)&&(!target.min||d>=target.min)&&(!target.max||d<=target.max);}
  function renderCalendar(host){
    const [y,m]=month.split('-').map(Number);
    const dt=new Date(month+'-01T12:00:00Z');
    const offset=(dt.getUTCDay()+6)%7;
    const last=new Date(dt);last.setUTCMonth(m);last.setUTCDate(0);
    const n=last.getUTCDate(),highlight=target.id==='choose-date'?recordedDays(App.state):new Set();
    host.replaceChildren();
    const nav=el('div','sp-month-nav');
    function move(delta){const t=new Date(month+'-01T12:00:00Z');t.setUTCMonth(t.getUTCMonth()+delta);const candidate=t.toISOString().slice(0,7);if(/^\d{4}-\d{2}$/.test(candidate)){month=candidate;renderCalendar(host);}}
    const prev=button('‹','sp-arrow',()=>move(-1)),next=button('›','sp-arrow',()=>move(1));
    prev.setAttribute('aria-label','上个月');next.setAttribute('aria-label','下个月');
    const yselect=el('select','sp-select');yselect.setAttribute('aria-label','年份');
    for(let v=Math.max(1,y-100);v<=Math.min(9999,y+100);v++){let o=new Option(v+'年',String(v));yselect.add(o);}
    yselect.value=String(y);
    yselect.onchange=()=>{month=yselect.value.padStart(4,'0')+'-'+pad(m);renderCalendar(host);};
    const mselect=el('select','sp-select');mselect.setAttribute('aria-label','月份');
    for(let v=1;v<=12;v++)mselect.add(new Option(v+'月',String(v)));mselect.value=String(m);
    mselect.onchange=()=>{month=String(y).padStart(4,'0')+'-'+pad(mselect.value);renderCalendar(host);};
    nav.append(prev,yselect,mselect,next);host.append(nav);
    const grid=el('div','sp-calendar');
    for(const w of ['一','二','三','四','五','六','日'])grid.append(el('span','sp-week',w));
    for(let i=0;i<offset;i++)grid.append(el('span','sp-blank'));
    for(let i=1;i<=n;i++){
      const d=month+'-'+pad(i),b=button(String(i),'sp-day',()=>{
        draft=d;
        for(const cell of grid.querySelectorAll('button')){const selected=cell.dataset.date===draft;cell.classList.toggle('selected',selected);cell.setAttribute('aria-pressed',String(selected));}
        updateConfirm();
      });
      b.dataset.date=d;b.disabled=!inRange(d);b.classList.toggle('recorded',highlight.has(d));b.classList.toggle('selected',draft===d);b.setAttribute('aria-pressed',String(draft===d));b.setAttribute('aria-label',d+(highlight.has(d)?' 有记录':''));
      grid.append(b);
    }
    host.append(grid);
    if(target.id==='choose-date')host.append(el('p','sp-legend','浅绿色表示已有记录'));
  }
  function renderTime(host){
    const clock=localParts(App.state).time;
    const [hh,mm]=(draft||clock).split(':');
    host.replaceChildren();
    const row=el('div','sp-time');
    function select(label,max,value){const s=el('select','sp-select');s.setAttribute('aria-label',label);for(let i=0;i<max;i++)s.add(new Option(pad(i),pad(i)));s.value=value;return s;}
    const h=select('小时',24,hh),m=select('分钟',60,mm);
    if(!target.required){
      h.add(new Option('未指定',''),0);
      if(!draft)h.value='';
    }
    m.disabled=h.value==='';
    const change=()=>{m.disabled=h.value==='';draft=m.disabled?'':h.value+':'+m.value;updateConfirm();};
    h.onchange=change;m.onchange=change;
    row.append(h,el('span','','时'),m,el('span','','分'));
    host.append(row);
  }
  function updateConfirm(){
    const b=dialog.querySelector('.sp-confirm'),s=dialog.querySelector('.sp-value');
    s.textContent=draft||'未指定';b.disabled=target.type==='date'?!inRange(draft):!!draft&&!/^([01]\d|2[0-3]):[0-5]\d$/.test(draft);
  }
  function open(input){
    if(input.disabled||input.readOnly||dialog?.open)return;
    target=input;
    const isDate=input.type==='date';
    const current=isDate?today():localParts(App.state).time;
    draft=input.value||(isDate||input.required?current:'');if(isDate){if(input.min&&draft<input.min)draft=input.min;if(input.max&&draft>input.max)draft=input.max;month=draft.slice(0,7);}
    if(!dialog){
      dialog=el('dialog','sp-dialog');dialog.id='sp-dialog';dialog.setAttribute('aria-labelledby','sp-title');document.body.append(dialog);
      dialog.addEventListener('cancel',e=>{e.preventDefault();back();});
      dialog.addEventListener('close',()=>{if(dialog.open)return;const previous=target;target=null;if(previous?.isConnected)previous.focus({preventScroll:true});});
    }
    const title=el('h2','','');title.id='sp-title';title.textContent=isDate?'选择日期':'选择时间';
    const value=el('div','sp-value',draft);value.setAttribute('aria-live','polite');
    const host=el('div','sp-body');
    const jump=button(isDate?'今天':'现在','sp-jump',()=>{
      draft=isDate?today():localParts(App.state).time;
      if(isDate){month=draft.slice(0,7);renderCalendar(host);}else renderTime(host);
      updateConfirm();
    });
    if(isDate&&!inRange(today())){jump.disabled=true;jump.title='今天不在可选日期范围内';}
    const cancel=button('取消','btn secondary',back);
    const confirm=button('确认','btn primary sp-confirm',()=>{
      const node=target,chosen=draft;
      dialog.close('confirm');
      if(!node?.isConnected||node.value===chosen)return;
      node.value=chosen;
      // input can trigger a dynamic render, but each consumer is notified once in the normal order.
      node.dispatchEvent(new Event('input',{bubbles:true}));
      node.dispatchEvent(new Event('change',{bubbles:true}));
    });
    const actions=el('div','sp-actions');actions.append(cancel,jump,confirm);
    dialog.replaceChildren(title,value,host,actions);
    isDate?renderCalendar(host):renderTime(host);updateConfirm();
    document.activeElement?.blur();dialog.showModal();cancel.focus({preventScroll:true});
  }
  function intercept(e){
    const input=e.target.closest?.(inputSelector);
    if(!input||input.disabled||input.readOnly)return;
    if(e.type==='keydown'&&!['Enter',' ','ArrowUp','ArrowDown','ArrowLeft','ArrowRight','Backspace','Delete'].includes(e.key)&&e.key.length!==1)return;
    if(e.type==='keydown'&&(e.ctrlKey||e.metaKey||e.altKey))return;
    e.preventDefault();e.stopImmediatePropagation();open(input);
  }
  document.addEventListener('click',intercept,true);
  document.addEventListener('keydown',intercept,true);
  // Disable native calendar popup even for inputs added after initial render.
  return {back,localParts,measurementTime,recordedDays,smoothPath,open};
})();
window.ShijiDatePicker=ShijiDatePicker;
