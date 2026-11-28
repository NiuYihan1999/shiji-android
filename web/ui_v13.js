// Fixed overlays and the last scrollable row share the actual tab-bar height,
// including any change in text size or orientation. Android handles the system bars.
if (typeof ResizeObserver === 'function') {
  const tabs = document.getElementById('mobile-nav');
  new ResizeObserver(() => {
    document.documentElement.style.setProperty('--shiji-nav-height', tabs.offsetHeight + 'px');
  }).observe(tabs);
}

const ShijiMealHold=(()=>{
  function bind(host,open){
    let pending=null,suppress=null;
    function cancel(){if(pending){clearTimeout(pending.timer);pending=null;}}
    document.addEventListener('pointerdown',()=>{suppress=null;},true);
    host.addEventListener('pointerdown',e=>{
      cancel();suppress=null;
      if(!e.isPrimary||e.button!==0||e.target.closest('button,a,input,select,textarea,label,[role=button]'))return;
      const hit=e.target.closest('.meal-row>summary,.meal-row .detail-food');
      const meal=hit?.closest('[data-meal-id]');
      if(!meal)return;
      const item=hit.hasAttribute('data-item-index')?Number(hit.dataset.itemIndex):null;
      pending={pointer:e.pointerId,x:e.clientX,y:e.clientY,meal,item};
      pending.timer=setTimeout(()=>{
        const hold=pending;pending=null;
        if(!hold||!meal.isConnected)return;
        if(open(meal.dataset.mealId,item)){
          suppress={pointer:hold.pointer,x:hold.x,y:hold.y,expires:Date.now()+1500};
          navigator.vibrate?.(20);
        }
      },500);
    });
    window.addEventListener('pointermove',e=>{
      if(pending&&e.pointerId===pending.pointer&&Math.hypot(e.clientX-pending.x,e.clientY-pending.y)>10)cancel();
    },{passive:true});
    window.addEventListener('pointerup',cancel,{passive:true});
    window.addEventListener('pointercancel',cancel,{passive:true});
    window.addEventListener('scroll',cancel,{passive:true,capture:true});
    window.addEventListener('blur',cancel);
    // The synthetic click after long press must not expand/collapse the meal or
    // hit an unrelated control in the newly opened dialog.
    document.addEventListener('click',e=>{
      if(suppress&&Date.now()<suppress.expires&&Math.hypot(e.clientX-suppress.x,e.clientY-suppress.y)<20){
        e.preventDefault();e.stopImmediatePropagation();suppress=null;
      }
    },true);
    host.addEventListener('contextmenu',e=>{
      if(e.target.closest('.meal-row>summary,.meal-row .detail-food'))e.preventDefault();
    });
  }
  return {bind};
})();
