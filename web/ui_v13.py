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
    h=h[:start]+"""  const openDataSections=new Set();
  function dataSection(key,title,cls,description){
    return '<details class="panel v13-data-section '+cls+'" data-data-section="'+key+'"'+(openDataSections.has(key)?' open':'')+'><summary><h2>'+title+'</h2>'+icon('down',18)+'</summary><div class="v13-section-content"><p class="muted v13-section-description">'+description+'</p>';
  }
  function dataMarkup() {
    const foods=Model.activeFoods(state()).length,ms=Model.measurements(state(),'weight').length+Model.measurements(state(),'waist').length;
    const mealCount=Model.activeRecords(state()).filter(r=>r.type==='meal').length;
    return head('数据管理','')+'<div class="data-layout"><section class="panel local-box">'+panelHead('本机数据','','<button type="button" class="text-btn" data-nav="foods">查看食物库</button>')+'<div class="local-count"><div><b>'+foods+'</b><span>种常吃食物</span></div><div><b>'+mealCount+'</b><span>笔饮食</span></div><div><b>'+ms+'</b><span>笔身体记录</span></div></div>'+
    '<div class="tech-line"><span>保存位置</span><strong>'+storageModeText()+'</strong></div><div class="tech-line"><span>离线打开</span><strong id="offline-status">'+esc(offlineStatus)+'</strong></div>'+
    '<p class="coverage-note">记录保存在本机应用中。卸载、清除应用数据或换手机前，请把完整备份保存到其他设备或网盘。</p>'+
    '<div class="v13-update-row">'+button('check-update','检查更新',null,'btn secondary')+'<small id="release-update-status" aria-live="polite"></small></div></section>'+
    dataSection('import','导入备份数据','import-box','选择原食物库、饮食与体重日志，或食记导出的完整备份。')+
    '<div class="v13-import-row">'+button('choose-import','选择备份文件',null,'btn primary')+'<span>JSON</span></div>'+
    '<p class="coverage-note">确认导入前会显示合并结果。相同记录自动跳过，同一编号和版本的内容冲突会保留本机版本。</p><div id="import-error" class="inline-error" hidden role="alert"></div></div></details>'+
    dataSection('export','导出与备份','export-box','完整备份可恢复食物、分组、自定义顺序和日志。')+
    button('backup','导出完整备份','download','btn primary full')+'<div class="export-list">'+button('export-foods','单独导出食物库','file','row-button')+button('export-log','单独导出饮食与体重日志','file','row-button')+button('excel','导出 Excel 表格','grid','row-button')+'</div></div></details>'+
    cleanupMarkup()+'</div>';
  }
"""+h[end:]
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
    $('#main').addEventListener('toggle',event=>{
      const key=event.target.dataset.dataSection;
      if(!key||!event.target.isConnected)return;
      if(event.target.open)openDataSections.add(key);else openDataSections.delete(key);
    },true);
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
