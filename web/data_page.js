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
  function dataSection(key, title, cls = '', description = '', status = '') {
    const attention = key === 'export'
      ? '<small class="data-menu-attention" id="backup-menu-attention" aria-live="polite" hidden></small>' : '';
    return '<details id="'+key+'-menu" class="panel v13-data-section '+cls+'" data-data-section="'+key+'"'+
      (openDataSections.has(key)?' open':'')+'><summary><h2>'+title+'</h2>'+attention+status+icon('down',18)+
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
  function statCard(page, destination, count, label) {
    return '<button type="button" data-nav="'+page+'" aria-label="'+count+label+'，打开'+destination+'">'+
      '<span class="stat-number"><b>'+count+'</b>'+icon('chevron',12)+'</span><span>'+label+'</span></button>';
  }
  function dataMarkup() {
    const s = state(), foods = Model.activeFoods(s).length, records = Model.activeRecords(s);
    const meals = records.filter(r=>r.type==='meal').length;
    const measurements = records.filter(r=>r.type==='weight'||r.type==='waist').length;
    const end = '</div></details>';
    const overview = '<section class="panel local-box">'+
      panelHead('本机数据')+'<div class="local-count">'+
      statCard('diary','日记',meals,'笔饮食')+statCard('foods','食物库',foods,'种常吃食物')+
      statCard('trend','趋势',measurements,'笔身体记录')+'</div>'+
      (JournalStore.mode==='local'&&!JournalStore.warning?'<p class="bk-meta">当前使用本机备用存储，记录可在下次打开时继续使用。</p>':'')+
      '<div class="bk-setting-row local-updates"><div><h3>应用更新</h3>'+
      '<p id="release-update-status" class="bk-meta" aria-live="polite"></p></div>'+
      button('check-update','检查更新',null,'btn secondary')+'</div></section>';

    const save = dataSection('export','备份与导出')+
      '<section class="bk-group"><h3>保存为历史版本</h3><div id="bk-save-targets" aria-busy="true"></div></section>'+
      '<section class="bk-group"><h3>导出到文件</h3><div class="bk-files">'+
      exportFileRow('backup','导出完整备份','JSON','download')+
      exportFileRow('export-foods','单独导出食物库','JSON','book')+
      exportFileRow('export-log','单独导出饮食与体重日志','JSON','file')+
      exportFileRow('excel','导出 Excel 表格','XLSX','grid')+'</div></section>'+
      '<section class="bk-group"><h3>备份频率与保留规则</h3>'+
      '<p class="bk-meta">每个位置单独计时。开启自动备份后，有数据变化且距上次成功备份满 1 小时，食记会在打开期间保存新版本。</p>'+
      '<p class="bk-meta">按本机自然日归档。当天的版本全部保留，过去 30 天每天保留最后一版，更早的每月保留一份完整备份。批量删除或覆盖恢复前的保护版本至少保留 30 天，手动锁定的版本保留至解锁。</p>'+
      '<p class="bk-meta">卸载或清除应用数据会移除本机记录和历史版本。换机前可备份到网盘或导出完整 JSON。</p></section>'+end;

    const recover = dataSection('import','恢复与导入')+
      '<section class="bk-group"><h3>从历史版本恢复</h3><div id="bk-restore-targets" aria-busy="true"></div></section>'+
      '<section class="bk-group"><h3>从 JSON 文件导入</h3>'+
      '<p class="bk-meta">完整备份可恢复或合并。食物库、日志等单项文件可一起选择。</p>'+
      button('choose-import','选择备份文件','upload','btn secondary')+
      '<div id="import-error" class="inline-error" hidden role="alert"></div></section>'+
      BackupUI.recentGroup()+end;

    const settings = dataSection('settings','备份设置')+BackupUI.settingsGroups()+end;
    const appearance = dataSection('appearance','外观设置','','',
      '<small class="appearance-summary" data-appearance-summary>'+ShijiTheme.summary()+'</small>')+
      '<div class="appearance-options" role="radiogroup" aria-label="显示模式">'+
      Object.entries(ShijiTheme.labels).map(([value,label])=>
        '<label><input type="radio" name="appearance-mode" value="'+value+'"'+
        (ShijiTheme.mode===value?' checked':'')+'><span>'+label+'</span></label>'
      ).join('')+'</div>'+end;
    return head('数据管理','')+'<div class="data-layout">'+overview+appearance+save+recover+settings+cleanupMarkup()+'</div>';
  }
