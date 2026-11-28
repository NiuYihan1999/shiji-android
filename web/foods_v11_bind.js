    const redraw=()=>{
      rows.innerHTML=foodRows();
      $('#food-selection-area').innerHTML=selectionBar();
      $('#food-selection-toggle').disabled=foodSelecting||JournalStore.readonly;
      $('#food-sort-hint').textContent=foodSortHint();
      const cancel=$('#food-selection-cancel'),del=$('#food-selection-delete');
      if(cancel)cancel.onclick=()=>{resetFoodSelection();redraw();$('#food-selection-toggle').focus();};
      if(del)del.onclick=()=>deleteFoodSelection([...selectedFoods],selectedGroups().map(n=>n.id));
    };
    $('#food-selection-toggle').onclick=()=>{foodSelecting=true;redraw();rows.querySelector('[role="checkbox"]')?.focus({preventScroll:true});};
    redraw();
    let suppressClickUntil=0;
    rows.onclick=e=>{
      if(Date.now()<suppressClickUntil){e.preventDefault();e.stopPropagation();return;}
      if(e.target.closest('[data-food-drag]'))return;
      const check=e.target.closest('[data-select-kind]');
      const card=e.target.closest('[data-food-card]');
      if(foodSelecting&&(check||card)){
        if(check?.dataset.selectKind==='group'){
          const group=Model.foodTree(state()).find(n=>n.type==='group'&&n.id===check.dataset.selectId);if(!group)return;
          const clear=groupSelection(group)==='true';
          if(!group.foods.length){if(clear)selectedEmptyGroups.delete(group.id);else selectedEmptyGroups.add(group.id);}
          for(const food of group.foods){if(clear)selectedFoods.delete(food.food_id);else selectedFoods.add(food.food_id);}
        }else{
          const id=check?.dataset.selectId||card.dataset.foodCard;
          if(selectedFoods.has(id))selectedFoods.delete(id);else selectedFoods.add(id);
        }
        const id=check?.dataset.selectId||card.dataset.foodCard;
        redraw();[...rows.querySelectorAll('[data-select-id]')].find(el=>el.dataset.selectId===id)?.focus({preventScroll:true});return;
      }
      const head=e.target.closest('.food-group-head')||(!card&&!e.target.closest('[data-drop-slot]')?e.target.closest('.food-group')?.querySelector('.food-group-head'):null);
      const toggle=head?.querySelector('[data-toggle-food-group]');
      if(toggle){
        const id=toggle.dataset.toggleFoodGroup,set=searchActive()?collapsedSearchGroups:expandedFoodGroups;
        if(set.has(id))set.delete(id);else set.add(id);
        redraw();
        [...rows.querySelectorAll('[data-toggle-food-group]')].find(el=>el.dataset.toggleFoodGroup===id)?.focus({preventScroll:true});return;
      }
      if(card&&!JournalStore.readonly)Forms.editFood(card.dataset.foodCard);
    };
    rows.onkeydown=e=>{
      const toggle=e.target.closest('[data-toggle-food-group]');
      if(toggle&&!foodSelecting&&(e.key==='ContextMenu'||e.shiftKey&&e.key==='F10')){
        e.preventDefault();manageGroup(toggle.dataset.toggleFoodGroup);
      }
    };
    rows.oncontextmenu=e=>{
      if(e.target.closest('[data-food-drag],.food-group-head'))e.preventDefault();
    };
    let drag=null,frame=null,holdTimer=null;
// MARK
    function cleanup(){
      clearTimeout(holdTimer);holdTimer=null;
      if(frame!==null)cancelAnimationFrame(frame);frame=null;
      drag?.card.classList.remove('food-dragging');drag?.target?.classList.remove('food-drop-target');
      const previous=drag;drag=null;
      if(previous?.source==='mouse'&&previous.active){try{previous.handle?.releasePointerCapture(previous.pointer);}catch(_){}}
      rows.classList.remove('food-drag-active','food-drag-group');
    }
    function begin(target,x,y,pointer,source){
      if(syncing||foodSelecting||JournalStore.readonly)return;
      const handle=target.closest('[data-food-drag]');
      const header=target.closest('.food-group-head')||(!target.closest('[data-food-card],[data-drop-slot]')?target.closest('.food-group')?.querySelector('.food-group-head'):null);
      if(!handle&&!header||handle?.disabled)return;
      cleanup();
      const card=(handle||header).closest('[data-order-node]');
      drag={handle,card,ref:readNode(card),expected:Model.groupToken(state()),pointer,source,startX:x,startY:y,x,y,active:false,target:null};
      holdTimer=setTimeout(()=>{
        if(!drag||!rows.isConnected){cleanup();return;}
        if(!drag.handle){
          const id=drag.ref.id;suppressClickUntil=Date.now()+1000;
          cleanup();manageGroup(id);return;
        }
        drag.active=true;drag.card.classList.add('food-dragging');rows.classList.add('food-drag-active');
        if(drag.ref.type==='group')rows.classList.add('food-drag-group');
        if(source==='mouse'){try{drag.handle.setPointerCapture(drag.pointer);}catch(_){}}
        frame=requestAnimationFrame(scrollLoop);
      },500);
    }
    function motion(pointer,x,y){
      if(!drag||drag.pointer!==pointer)return false;
      drag.x=x;drag.y=y;
      if(!drag.active&&Math.hypot(x-drag.startX,y-drag.startY)>9){cleanup();return false;}
      if(drag.active){mark();return true;}
      return false;
    }
    function finish(pointer,x,y){
      if(!drag||drag.pointer!==pointer)return false;
      drag.x=x;drag.y=y;if(drag.active)mark();
      const {ref,destination,expected,active}=drag;
      cleanup();
      if(active){suppressClickUntil=Date.now()+500;if(destination)move(ref,destination.groupId,destination.before,expected,'[data-food-drag]');}
      return active;
    }
    rows.onpointerdown=e=>{if(e.pointerType==='mouse'&&e.isPrimary&&e.button===0)begin(e.target,e.clientX,e.clientY,e.pointerId,'mouse');};
    rows.onpointermove=e=>{if(e.pointerType==='mouse')motion(e.pointerId,e.clientX,e.clientY);else if(e.pointerType==='touch'&&drag?.source==='touch'&&!drag.active&&Math.hypot(e.clientX-drag.startX,e.clientY-drag.startY)>9)cleanup();};
    rows.onpointerup=e=>{if(e.pointerType==='mouse')finish(e.pointerId,e.clientX,e.clientY);};
    rows.onpointerleave=e=>{if(drag?.source==='mouse'&&!drag.active)cleanup();};
    rows.onpointercancel=e=>{if(drag?.source==='mouse'||drag?.source==='touch'&&!drag.active)cleanup();};
    rows.onlostpointercapture=e=>{if(drag?.source==='mouse')cleanup();};
    rows.addEventListener('touchstart',e=>{
      if(e.touches.length!==1){cleanup();return;}
      const t=e.changedTouches[0];begin(e.target,t.clientX,t.clientY,t.identifier,'touch');
    },{passive:true});
    rows.addEventListener('touchmove',e=>{
      if(e.touches.length!==1){cleanup();return;}
      const t=e.changedTouches[0];if(motion(t.identifier,t.clientX,t.clientY)&&e.cancelable)e.preventDefault();
    },{passive:false});
    rows.addEventListener('touchend',e=>{
      const t=e.changedTouches[0];
      if(finish(t.identifier,t.clientX,t.clientY)||Date.now()<suppressClickUntil){if(e.cancelable)e.preventDefault();}
    },{passive:false});
    rows.addEventListener('touchcancel',cleanup,{passive:true});
  }
