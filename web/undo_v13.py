"""Install the Android 1.3 one-shot deletion undo layer."""
from pathlib import Path

ROOT = Path(__file__).resolve().parent

def enhance(h):
    def replace(old,new):
        nonlocal h
        if h.count(old)!=1:
            raise ValueError('Expected exactly one undo anchor: '+repr(old[:180]))
        h=h.replace(old,new,1)
    replace('</style>','\n'+(ROOT/'undo_v13.css').read_text()+'\n</style>')
    replace('  return {empty,importFiles,retrofitLegacyFoodGrouping,','\n'+(ROOT/'undo_model_v13.js').read_text()+'\n  return {deletionUndo,mealDeletionUndo,empty,importFiles,retrofitLegacyFoodGrouping,')
    replace("    need(Number.isSafeInteger(n)&&Number.isSafeInteger(n+1),'记录编号超出支持范围');return n;",
            "    n=Math.max(n,globalThis.ShijiUndo?.reserve(field)||0);\n    need(Number.isSafeInteger(n)&&Number.isSafeInteger(n+1),'记录编号超出支持范围');return n;")
    replace('  async function mutate(fn,message) {','''  async function undoCommitted(inverse){
    // A tap during another committed write is not discarded. Wait for
    // the serialized transaction, then validate the inverse as usual.
    while(syncing)await new Promise(resolve=>setTimeout(resolve,20));
    return mutate(s=>inverse.restore(s),'已撤销删除');
  }
  async function mutate(fn,message,deletion=null) {''')
    replace('      const result=await JournalStore.change(fn);\n      render();',
            """      let inverse=null;
      const result=await JournalStore.change(deletion?s=>{
        const before=deletion.plan?null:JournalStore.clone(s);
        const result=fn(s);
        inverse=deletion.plan?deletion.plan(result):Model.deletionUndo(before,s);
        return result;
      }:fn);
      render();
      if(inverse)window.ShijiUndo.offer({label:deletion.label||'已删除',reserve:inverse.reserve,
        restore:()=>undoCommitted(inverse)});""")
    # Don't cover the action with the regular completion toast.
    replace("      if(message)toast((typeof message==='function'?message(result):message)",
            "      if(message&&!inverse)toast((typeof message==='function'?message(result):message)")
    replace("},'已删除所选内容，历史记录已保留');",
            "},'已删除所选内容，历史记录已保留',{label:'已删除所选内容'});")
    replace("note:'请确认范围。删除后无法撤销。'",
            "note:'请确认范围。删除后 3 秒内可撤销。'")
    replace("Model.removeGroup(s,id,expected),'已解散分组，食物已保留')",
            "Model.removeGroup(s,id,expected),'已解散分组，食物已保留',{label:'已解散分组'})")
    replace("},'清理完成');","},'清理完成',{label:'清理完成'});")
    replace('清理后可使用之前导出的备份恢复。','清理后 3 秒内可撤销，或使用之前导出的备份恢复。')
    replace("},'已撤销记录');","},'已撤销记录',{label:'已删除记录'});")
    replace('  async function persist(body, btn, cb, message) {','  async function persist(body, btn, cb, message, deletion=null) {')
    replace('const ok = await App.mutate(s=>{try{return cb(s);}catch(e){saveError=e;throw e;}},message);',
            'const ok = await App.mutate(s=>{try{return cb(s);}catch(e){saveError=e;throw e;}},message,deletion);')
    replace("          if(index!==-1)cart.splice(index,1);\n          renderCart();",
            """          if(index===-1||!form.isConnected)return;
          const previous=cart.slice();
          cart.splice(index,1);renderCart();
          window.ShijiUndo.offer({label:'已移除食物',owner:form,
            validWhile:()=>form.isConnected&&body.closest('dialog')?.open,
            validate:()=>form.isConnected&&body.closest('dialog')?.open&&!form.querySelector('[type=submit]').disabled,
            restore:()=>{
              if(cart.includes(row))return false;
              const right=previous.slice(index+1).find(r=>cart.includes(r));
              const left=previous.slice(0,index).reverse().find(r=>cart.includes(r));
              cart.splice(right?cart.indexOf(right):left?cart.indexOf(left)+1:Math.min(index,cart.length),0,row);
              renderCart();return true;
            }});""")
    replace("s=>Model.editMeal(s,{recordId:original.record_id,expected,items}),'本餐修改已保存');",
            "s=>Model.editMeal(s,{recordId:original.record_id,expected,items}),'本餐修改已保存',{label:'已移除本餐食物',plan:saved=>Model.mealDeletionUndo(original,saved,items)});")
    replace('App.start().catch(error=>{',(ROOT/'undo_v13.js').read_text()+'\n\nApp.start().catch(error=>{')
    return h
