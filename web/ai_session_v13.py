"""Persist the review and commit an AI session exactly once with the journal."""
def enhance(h):
    def replace(old,new):
        nonlocal h
        if h.count(old)!=1: raise ValueError(f"AI session anchor changed: {old[:110]}")
        h=h.replace(old,new,1)
    replace("    function clearPreview() {", """    // Review controls are scoped to stable meal/item indexes and saved by name.
    // Option text protects against a local library reorder/change while closed.
    let restoringReview=false;
    function reviewControls(){
      return [...preview.querySelectorAll('input, select')];
    }
    function reviewSnapshot(){
      return reviewControls().map(n=>({tag:n.tagName,type:n.type,key:n.getAttribute('aria-label')||'',value:n.value,
        checked:n.type==='checkbox'?n.checked:undefined,
        option:n.tagName==='SELECT'?n.selectedOptions[0]?.textContent:undefined}));
    }
    function restoreReview(){
      if(!direct||!Array.isArray(options.review))return;
      restoringReview=true;
      try{
        const controls=reviewControls(),saved=options.review;
        if(controls.length!==saved.length)return;
        controls.forEach((n,i)=>{
          const v=saved[i];
          if(!v||n.tagName!==v.tag||n.type!==v.type||(n.getAttribute('aria-label')||'')!==v.key)return;
          if(n.type==='checkbox')n.checked=!!v.checked;
          else if(n.tagName==='SELECT'){
            const index=[...n.options].findIndex(o=>o.value===v.value&&o.textContent===v.option);
            const alternate=[...n.options].findIndex(o=>o.textContent===v.option);
            if(index<0&&alternate<0)return;
            n.selectedIndex=index>=0?index:alternate;
          }else n.value=v.value;
          n.dispatchEvent(new Event('input',{bubbles:true}));n.dispatchEvent(new Event('change',{bubbles:true}));
        });
      }finally{restoringReview=false;}
      refreshCount();
    }
    function persistReview(){
      if(!direct||restoringReview||!options.onReviewChanged)return;
      try{options.onReviewChanged(reviewSnapshot());}
      catch(e){feedback('未能保存核对修改：'+(e.message||'请重试。'),true);}
    }
    preview.addEventListener('input',persistReview);
    preview.addEventListener('change',persistReview);
    function clearPreview() {""")
    # restore after DOM construction and before counts
    replace("        preview.hidden = footer.hidden = false;\n        refreshCount();", "        preview.hidden = footer.hidden = false;\n        restoreReview();\n        refreshCount();")
    replace("        const ok = await App.mutate(s => LibraryMatch.save(s, draft), savedMessage);",
        """        if(options?.sessionId&&JournalStore.mode==='memory')throw Error('本机存储不可用；请重试，不会清理本次估算。');
        const ok = await App.mutate(s => {
          if(options?.sessionId&&ShijiAI.hasReceipt(options.sessionId,s))return {alreadySaved:true};
          const result=LibraryMatch.save(s,draft);
          if(options?.sessionId){
            if(!Array.isArray(s.shijiAIReceipts))s.shijiAIReceipts=[];
            s.shijiAIReceipts.push(options.sessionId);
          }
          return result;
        }, result=>result.alreadySaved?'本次估算已保存，不会重复记录。':savedMessage(result));""")
    replace("        if (ok && host.isConnected) { options?.onSaved?.(); App.closeModal(); }",
        """        if(ok){
          options?.onSaved?.();
          if(host.isConnected)App.closeModal();
        }""")
    replace("        busy = true; save.disabled = true;", "        if(options?.sessionId&&!ShijiAI.beginSave(options.sessionId))return;\n        busy = true; save.disabled = true;")
    replace("finally { busy = false; if (source !== null) refreshCount(); }",
            "finally { if(options?.sessionId)ShijiAI.endSave(options.sessionId);busy = false; if (source !== null) refreshCount(); }")
    # trigger recover/ack when App starts even before opening AI.
    replace("    day=today();render();", "    day=today();render();ShijiAI.sessionChanged();")
    return h
