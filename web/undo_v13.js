/* One-shot, in-memory only. A superseded or expired deletion is finalized. */
window.ShijiUndo = (() => {
  'use strict';
  const WINDOW_MS = 3000;
  let pending=null, timer=null, element=null, observing=false;

  function finalize(command) {
    if(!command?.finalize)return;
    try{Promise.resolve(command.finalize()).catch(()=>{});}catch(_){}
  }
  function place(){
    if(!element)return;
    const open=[...document.querySelectorAll('dialog[open]')];
    // A modal makes body descendants inert; the action must be inside the
    // currently open dialog to stay operable even for an AI or meal draft.
    const parent=open.at(-1)||document.body;
    if(element.parentNode!==parent)parent.append(element);
    const nav=document.getElementById('mobile-nav');
    if(nav)document.body.style.setProperty('--shiji-undo-nav-height',Math.ceil(nav.getBoundingClientRect().height)+'px');
  }
  function ensure(){
    if(element){place();return;}
    element=document.createElement('div');
    element.id='shiji-undo-action';
    element.className='shiji-undo-action';
    element.hidden=true;
    element.innerHTML='<span class="shiji-undo-label" role="status"></span><button type="button" aria-label="撤销最近删除"><svg aria-hidden="true" width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M9 14 4 9l5-5M4 9h10a6 6 0 0 1 0 12h-3"/></svg>撤销</button>';
    element.querySelector('button').onclick=()=>{restore();};
    place();
    if(!observing){
      observing=true;
      new MutationObserver(()=>{
        place();
        if(pending?.validWhile && !pending.validWhile())dismiss(pending);
      }).observe(document.body,{subtree:true,childList:true,attributes:true,attributeFilter:['open']});
      window.addEventListener('resize',place);
      document.addEventListener('visibilitychange',()=>{
        if(pending&&Date.now()>=pending.deadline)dismiss(pending);
      });
    }
  }
  function take(command){
    if(pending!==command)return false;
    clearTimeout(timer);timer=null;pending=null;
    if(element)element.hidden=true;
    document.body.classList.remove('shiji-undo-visible');
    return true;
  }
  function dismiss(command=pending){
    if(command&&take(command))finalize(command);
  }
  function offer(action) {
    if(!action||typeof action.restore!=='function')return false;
    dismiss();ensure();
    const command={...action,deadline:Date.now()+WINDOW_MS};
    pending=command;
    element.querySelector('.shiji-undo-label').textContent=String(action.label||'已删除');
    element.hidden=false;
    document.body.classList.add('shiji-undo-visible');
    document.querySelector('#toast')?.classList.remove('show');
    timer=setTimeout(()=>dismiss(command),WINDOW_MS);
    return true;
  }
  async function restore(){
    const command=pending;
    if(!command)return false;
    if(Date.now()>=command.deadline){dismiss(command);return false;}
    if(!take(command))return false;
    try {
      if(command.validate && !await command.validate())throw Error('该项内容已变化，无法撤销。');
      if(await command.restore()===false){finalize(command);return false;}
      return true;
    }catch(err){
      finalize(command);
      App.toast(err?.message||'未能撤销，请重试。');
      return false;
    }
  }
  function cancel(owner){
    if(pending&&pending.owner===owner)dismiss(pending);
  }
  function reserve(field) {
    return pending&&Date.now()<pending.deadline?pending.reserve?.[field]||0:0;
  }
  return {offer,restore,cancel,reserve};
})();
