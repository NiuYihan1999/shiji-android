  // Section choices belong to this running app. Read the live disclosures
  // before rendering again, including when leaving the data tab.
  const openDataSections = new Set();
  function rememberDataSections() {
    const previous = document.querySelector('#main .data-layout');
    if (!previous) return;
    openDataSections.clear();
    for (const menu of previous.querySelectorAll('details[data-data-section][open]')) {
      openDataSections.add(menu.dataset.dataSection);
    }
  }
  function dataSection(key, title, cls = '', description = '') {
    const attention = key === 'settings'
      ? '<small class="data-menu-attention" id="backup-menu-attention" aria-live="polite" hidden></small>' : '';
    return '<details class="panel v13-data-section '+cls+'" data-data-section="'+key+'"'+
      (openDataSections.has(key)?' open':'')+'><summary><h2>'+title+'</h2>'+attention+icon('down',18)+
      '</summary><div class="v13-section-content">'+
      (description?'<p class="muted v13-section-description">'+description+'</p>':'');
  }
  function openDataSection(key, focusSelector = 'summary') {
    if (page !== 'data') navigate('data');
    const menu = document.querySelector('.data-layout [data-data-section="'+key+'"]');
    if (!menu) return;
    menu.open = true;
    const entry = menu.querySelector(focusSelector) || menu.querySelector('summary');
    entry.focus({preventScroll:true});
    entry.scrollIntoView({block:'nearest'});
  }
  function exportFileRow(action, title, format, symbol) {
    return '<button type="button" class="bk-file-row" data-action="'+action+'">'+icon(symbol,18)+
      '<span>'+title+'</span><small>'+format+'</small></button>';
  }
  function dataMarkup() {
    const s = state(), foods = Model.activeFoods(s).length;
    const measurements = Model.measurements(s,'weight').length + Model.measurements(s,'waist').length;
    const meals = Model.activeRecords(s).filter(r=>r.type==='meal').length;
    const end = '</div></details>';
    const overview = '<section class="panel local-box">'+
      panelHead('本机数据','','<button type="button" class="text-btn" data-nav="foods">查看食物库</button>')+
      '<div class="local-count"><div><b>'+foods+'</b><span>种常吃食物</span></div><div><b>'+meals+
      '</b><span>笔饮食</span></div><div><b>'+measurements+'</b><span>笔身体记录</span></div></div>'+
      '<div class="tech-line"><span>保存位置</span><strong>'+storageModeText()+'</strong></div>'+
      '<div class="tech-line"><span>离线打开</span><strong id="offline-status">'+esc(offlineStatus)+'</strong></div></section>';

    const save = dataSection('export','备份与导出')+
      '<section class="bk-group"><h3>保存为历史版本</h3><div id="bk-save-targets" aria-busy="true"></div></section>'+
      '<section class="bk-group"><h3>导出到文件</h3><div class="bk-files">'+
      exportFileRow('backup','导出完整备份','JSON','download')+
      exportFileRow('export-foods','单独导出食物库','JSON','book')+
      exportFileRow('export-log','单独导出饮食与体重日志','JSON','file')+
      exportFileRow('excel','导出 Excel 表格','XLSX','grid')+'</div></section>'+end;

    const recover = dataSection('import','恢复与导入')+
      '<section class="bk-group"><h3>从历史版本恢复</h3><div id="bk-restore-targets" aria-busy="true"></div></section>'+
      '<section class="bk-group"><h3>从 JSON 文件导入</h3>'+
      '<p class="bk-meta">完整备份可恢复或合并。食物库、日志等单项文件可一起选择。</p>'+
      button('choose-import','选择备份文件','upload','btn secondary')+
      '<div id="import-error" class="inline-error" hidden role="alert"></div></section>'+
      BackupUI.recentGroup()+end;

    const settings = dataSection('settings','备份设置')+BackupUI.settingsGroups()+end;
    const updates = dataSection('updates','应用更新')+
      '<div class="bk-setting-row"><div><h3>食记 Android</h3><p class="bk-meta">当前版本 '+SHIJI_APP_VERSION+
      '</p></div>'+button('check-update','检查更新',null,'btn secondary')+'</div>'+
      '<div id="release-update-status" class="bk-meta" aria-live="polite"></div>'+end;

    return head('数据管理','')+'<div class="data-layout">'+overview+save+recover+settings+updates+cleanupMarkup()+'</div>';
  }
