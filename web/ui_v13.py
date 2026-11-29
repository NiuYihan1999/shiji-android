"""Compact journal navigation, settings cards and meal edit gestures."""
from pathlib import Path
import re
ROOT=Path(__file__).resolve().parent

def enhance(h):
    def rep(old,new):
        nonlocal h
        if h.count(old)!=1: raise ValueError('v13 UI: '+old[:120])
        h=h.replace(old,new,1)
    # Do not focus the label and its child at the same time.
    h=h.replace(',label:has(input:focus-visible)','')
    h=re.sub(r"\.file-drop-hint(?: strong)?\{[^}]*\}\n?", "", h)
    h=h.replace('outline-offset:1px','outline-offset:-2px')
    h=h.replace('单次营养','手动记餐')
    h=h.replace('填写一道菜的手动记餐','手动填写菜品的营养')
    h=h.replace("quantity:'手动记餐'","quantity:'手动录入'")
    rep("const ds=day===today()?'今天':labelDate(day,true).split('年')[0]+' 年';", """const reference=today();
    const distance=Math.round((Date.parse(day+'T00:00:00Z')-Date.parse(reference+'T00:00:00Z'))/86400000);
    const relative=distance===0?'今天':distance===-1?'昨天':distance===1?'明天':Math.abs(distance)+'天'+(distance<0?'前':'后');""")
    rep("""'<div class="day-line"><span>'+ds+'</span><button type="button" class="v12-cutoff text-btn" data-action="day-cutoff" aria-label="设置换日时间">次日 '+cut+' 换日 '+icon('chevron',14)+'</button>'+(day!==today()?'<button class="text-btn" type="button" data-action="today">回到今天</button>':'')+'</div>'+""",
        """'<div class="day-line"><span class="v13-year">'+esc(day.slice(0,4))+' 年</span><button type="button" class="v12-cutoff text-btn" data-action="day-cutoff" aria-label="设置换日时间">次日 '+cut+' 换日 '+icon('chevron',14)+'</button><span class="v13-relative">'+relative+'</span>'+(distance!==0?'<button class="text-btn v13-today" type="button" data-action="today">回到今天</button>':'')+'</div>'+""")
    rep("""return '<details class="meal-row"><summary>""","""return '<details class="meal-row" data-meal-id="'+esc(r.record_id)+'"><summary>""")
    rep("""<div class="meal-detail">'+foods.map(f=>{""","""<div class="meal-detail">'+foods.map((f,index)=>{""")
    rep("""return '<div class="detail-food"><div><b>'""","""return '<div class="detail-food" data-item-index="'+index+'"><div><b>'""")
    rep("foods:{name:'清空常吃食物库'","foods:{name:'清空食物库'")
    rep("""return '<section class="panel clear-panel" aria-label="清理数据">'+panelHead('清理数据','选择范围后可以核对将要删除的内容。')+""","""return dataSection('cleanup','清理数据','clear-panel','选择范围后可以核对将要删除的内容。')+""")
    rep("""fullRow('all','同时清空食物库、所有日志和记录设置。')+'</section>';""","""fullRow('all','同时清空食物库、所有日志和记录设置。')+'</div></details>';""")
    start=h.index('  function dataMarkup() {')
    end=h.index('  function doExport(kind)',start)
    h=h[:start]+(ROOT/'data_page.js').read_text(encoding='utf-8')+h[end:]
    rep('  function render(){\n', '  function render(){\n    rememberDataSections();\n')
    rep('data-nav="data">去导入', 'data-action="import-tab">去导入')
    rep("case 'import-tab':navigate('data');return;", "case 'import-tab':openDataSection('import','[data-action=choose-import]');return;")
    start=h.index('    let dragDepth=0;',h.index('  function bindDataImport(){'))
    end=h.index('  function groupImportSummary',start)
    h=h[:start]+"""    // Reject external file drops; the file chooser is the only import entry.
    for(const type of ['dragover','drop'])window.addEventListener(type,event=>{
      const transfer=event.dataTransfer;
      if(page==='data'&&transfer&&(Array.from(transfer.types||[]).includes('Files')||transfer.files?.length)){
        event.preventDefault();
        if(type==='dragover')transfer.dropEffect='none';
      }
    });
  }
"""+h[end:]
    rep("    bindDataImport();","""    bindDataImport();
    ShijiMealHold.bind($('#main'),(id,index)=>{
      if(page!=='diary'||syncing||document.querySelector('dialog[open]')||JournalStore.readonly)return false;
      Forms.editMeal(id);
      if(index!==null){
        const item=$('#sheet').querySelectorAll('.ef-cart-item')[index];
        if(item){item.classList.add('v13-cart-highlight');item.scrollIntoView({block:'nearest'});}
      }
      return true;
    });""")
    rep('</style>',(ROOT/'ui_v13.css').read_text()+'\n</style>')
    rep('App.start().catch(error=>{',(ROOT/'ui_v13.js').read_text()+'\nApp.start().catch(error=>{')
    return h
