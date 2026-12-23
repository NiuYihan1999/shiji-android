"""Build the Android WebView asset from the canonical standalone HTML.

The Android-only layer is patched by exact anchors so a changed base cannot
silently remove a feature, and the upstream website remains independent.
"""
from pathlib import Path
import argparse
import json
import xml.etree.ElementTree as ET
from diary_v11 import enhance as enhance_dates
from foods_v11 import enhance as enhance_foods
from journal_ui import enhance as enhance_journal
from ai_v12 import enhance as enhance_ai_review
from time_model_v12 import enhance as enhance_time_model
from time_ui_v12 import enhance as enhance_time_ui
from interface_v12 import enhance as enhance_interface
from trends_v13 import enhance as enhance_trends
from ui_v13 import enhance as enhance_interface_v13
from ai_session_v13 import enhance as enhance_ai_session
from undo_v13 import enhance as enhance_undo
from updates_v13 import enhance as enhance_updates
from meal_edit_v14 import enhance as enhance_meal_edit
from portion_model_v14 import enhance as enhance_portions
from portion_form_v14 import enhance as enhance_portion_form
from custom_trends_v14 import enhance as enhance_custom_trends
from food_names_v14 import enhance as enhance_food_names
from estimate_portions_v14 import enhance as enhance_estimate_portions
from export_v14 import enhance as enhance_workbook
from backup_data_patch import enhance as enhance_backup_data
from backup_ui_patch import enhance as enhance_backup_ui
from budget_records_v16 import enhance as enhance_budget_records
from budget_ui_v16 import enhance as enhance_budget_ui

ROOT = Path(__file__).resolve().parent


def replace(source, old, new):
    if source.count(old) != 1:
        raise ValueError(f'Expected exactly one base anchor: {old[:150]!r}')
    return source.replace(old, new, 1)


def build(base, output):
    h = base.read_text(encoding='utf-8')
    if 'const DOWNLOADABLE_HTML = true;' not in h:
        raise ValueError('Use a canonical standalone HTML build, not PWA index.html')
    manifest = ET.parse(ROOT.parent / 'app/src/main/AndroidManifest.xml').getroot()
    version = manifest.attrib['{http://schemas.android.com/apk/res/android}versionName']
    entry = 'const DOWNLOADABLE_HTML = true;'
    h = replace(h, entry, 'const SHIJI_APP_VERSION = ' + json.dumps(version) + ';')
    h = replace(h, '</style>', '\n' + (ROOT / 'ai.css').read_text(encoding='utf-8') + '\n</style>')
    h = replace(h, "    const defaultDay = App.day;\n    const body = App.modal('粘贴录入', '可一次粘贴多餐和多种常吃食物。');", "    const direct = options && options.payload;\n    const defaultDay = options?.day || App.day;\n    const body = App.modal(direct ? '核对 AI 估算' : '粘贴录入', direct ? '估算仅供参考；检查日期、食用量和需要保存的项目。' : '可一次粘贴多餐和多种常吃食物。');")
    h = replace(h, '  function open() {\n    const direct =', '  function open(options) {\n    const direct =')
    h = replace(h, "    host.append(field('粘贴估算结果', input), guide, previewButton, status, preview, footer, labels);", "    if (direct) {\n      const back = button('返回补充描述', 'btn ghost');\n      back.onclick = () => options.onBack?.();\n      host.append(back, status, preview, footer, labels);\n      input.value = JSON.stringify(options.payload);\n    } else host.append(field('粘贴估算结果', input), guide, previewButton, status, preview, footer, labels);")
    # AI-only library suggestions may be explicitly promoted into a meal.
    # Existing meal quantities/selection remain untouched; the standard batch
    # transaction still controls both logging and exact library deduplication.
    h = replace(h, 'function itemRow(item, inMeal, onChange) {', 'function itemRow(item, inMeal, onChange, initialLog = true, matchEnabled = false) {')
    h = replace(h, "    update();\n    return {\n      node, item,", "    if (matchEnabled) LibraryMatch.attach(node, item, update, onChange);\n    update();\n    return {\n      node, item,")
    h = replace(h, "function mealSection(meal, defaultDay, onChange) {", "function mealSection(meal, defaultDay, onChange, matchEnabled = false) {")
    h = replace(h, "meal.items.map(item => itemRow(item, true, onChange))", "meal.items.map(item => itemRow(item, true, onChange, true, matchEnabled))")
    h = replace(h, "groups = parsed.meals.map(meal => mealSection(meal, defaultDay, refreshCount));", "groups = parsed.meals.map(meal => mealSection(meal, defaultDay, refreshCount, !!direct));")
    h = replace(h, "EstimateBatch.save(s, draft)", "LibraryMatch.save(s, draft)")
    h = replace(h, "const plan = EstimateBatch.planFoods(catalog, rows.filter(row => row.remember).map(row => row.item));", "const plan = LibraryMatch.planFoods(catalog, rows.filter(row => row.remember).map(row => row.item));")
    h = replace(h, "checkbox('记入本餐', item.name, true)", "checkbox('记入本餐', item.name, initialLog)")
    h = replace(h, '      read() {\n        const included = rows.filter(row => row.log);', '      destinationLabel() { return (label.value.trim() || \'未分类\') + \' · \' + date.value; },\n      read(extra = []) {\n        const included = [...rows.filter(row => row.log), ...extra];')
    h = replace(h, 'return { day: date.value, label: label.value.trim() || \'未分类\', time: time.value, items: included.map(row => row.read()) };', """const items = included.map(row => row.read());
        if (extra.length) {
          const signature = item => JSON.stringify([item.name.normalize('NFKC').trim().toLowerCase(), Model.unitLabel(item.unit), item.basisAmount, item.eatenAmount, Model.nutrientKeys.map(key => item.nutrients[key] ?? null)]);
          const existing = new Set(items.slice(0, items.length-extra.length).map(signature));
          for (const item of items.slice(items.length-extra.length)) {
            const key=signature(item);
            if (existing.has(key)) throw Error('「'+item.name+'」在同一餐中已选中且份量相同，请取消重复勾选。');
            existing.add(key);
          }
        }
        return { day: date.value, label: label.value.trim() || '未分类', time: time.value, items };""")
    h = replace(h, 'let source = null, groups = [], rows = [], busy = false, catalog;', 'let source = null, groups = [], rows = [], busy = false, catalog, promotions = [], inferredMeal = null;')
    h = replace(h, '    function refreshCount() {\n      const meals = groups.filter(group => group.rows.some(row => row.log)).length;', """    function promotedRows(group) {
      return promotions.filter(p => p.destination() === group && p.row.log).map(p => p.row);
    }
    function refreshCount() {
      for (const p of promotions) p.refresh();
      if (inferredMeal) inferredMeal.section.hidden = !promotedRows(inferredMeal).length;
      const meals = groups.filter(group => group.rows.some(row => row.log) || promotedRows(group).length).length;""")
    h = replace(h, 'source = null; rows = []; groups = [];', 'source = null; rows = []; groups = []; promotions = []; inferredMeal = null;')
    h = replace(h, """          const foods = parsed.foods.map(item => itemRow(item, false, refreshCount));
          rows.push(...foods);
          section.append(el('h3', 'ei-group-title', '单独存入常吃食物库'), ...foods.map(row => row.node));""", """          let foods;
          if (direct) {
            if (!groups.length) {
              inferredMeal = mealSection({label:'未分类', day:defaultDay, time:options.time || '', items:[]}, defaultDay, refreshCount);
              inferredMeal.section.hidden = true;
              groups.push(inferredMeal);
              preview.append(inferredMeal.section);
            }
            for (const g of groups) g.section.addEventListener('input', ()=>promotions.forEach(p=>p.refresh()));
            foods = parsed.foods.map(item => {
              const row=itemRow({...item, eatenAmount:null, saveToLibrary:true}, true, refreshCount, false, true);
              const target=el('select');
              const targetField=field('记入哪一餐',target);
              target.setAttribute('aria-label',item.name+' · 记入哪一餐');
              groups.forEach((g,i)=>target.append(new Option(g.destinationLabel(),String(i))));
              // Keep promotion disabled initially and keep the library selection
              // independent. No meal gets written just by a model inference.
              const refresh=()=>{
                targetField.hidden=!row.log;
                groups.forEach((g,i)=>target.options[i].textContent=g.destinationLabel());
              };
              target.onchange=refreshCount;
              row.node.insertBefore(targetField,row.node.querySelector('.ei-field'));
              promotions.push({row,destination:()=>groups[Number(target.value)],refresh});
              refresh();
              return row;
            });
            section.append(el('h3','ei-group-title','常吃食物（可同时记餐）'),el('p','ei-hint','勾选「记入本餐」，选择餐次并填写实际食用量；是否存为常吃可独立选择。'),...foods.map(row=>row.node));
          } else {
            foods = parsed.foods.map(item => itemRow(item, false, refreshCount));
            section.append(el('h3', 'ei-group-title', '单独存入常吃食物库'), ...foods.map(row => row.node));
          }
          rows.push(...foods);""")
    h = replace(h, 'meals: groups.map(group => group.read()).filter(Boolean),', 'meals: groups.map(group => group.read(promotedRows(group))).filter(Boolean),')
    h = replace(h, '        if (ok && host.isConnected) App.closeModal();', '        if (ok && host.isConnected) { options?.onSaved?.(); App.closeModal(); }')
    h = replace(h, '    input.focus({ preventScroll: true });\n  }\n  return { open };', '    if (direct) review();\n    else input.focus({ preventScroll: true });\n  }\n  return { open };')
    h = replace(h, 'class="action-pair entry-actions"', 'class="action-pair entry-actions ai-entry-actions"')
    h = replace(h, "button('paste','粘贴录入','clipboard','btn secondary')+'</div>'", "button('paste','粘贴录入','clipboard','btn secondary')+button('ai','AI 估算','ai','btn secondary ai-primary')+'</div>'")
    h = replace(h, "    fire:'<path", "    ai:'<path d=\"M12 2l2.5 6.5L21 11l-6.5 2.5L12 20l-2.5-6.5L3 11l6.5-2.5L12 2Zm7 14v6m-3-3h6\"/>',\n    fire:'<path")
    h = replace(h, "      case 'paste':EstimateInput.open();return;", "      case 'paste':EstimateInput.open();return;\n      case 'ai':ShijiAI.open();return;")
    h = replace(h, "  function closeModal() {\n    pendingImport=null;", "  function closeModal() {\n    ShijiAI.deactivate();\n    pendingImport=null;")
    h = replace(h, "$('#sheet').addEventListener('cancel',()=>{pendingImport=null;", "$('#sheet').addEventListener('cancel',()=>{ShijiAI.deactivate();pendingImport=null;")
    h = replace(h, """    const href=URL.createObjectURL(blob),a=document.createElement('a');a.href=href;a.download=filename;document.body.append(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(href),60000);
    toast('已发起下载，可在手机的下载目录查看。');""", """    if (typeof window.ShijiNative?.saveFile !== 'function') { toast('当前无法打开手机的保存窗口。'); return; }
    const reader=new FileReader();
    reader.onerror=()=>toast('无法读取导出文件，请重试。');
    reader.onload=()=>{
      try {
        const result=String(reader.result);
        window.ShijiNative.saveFile(filename,blob.type.split(';')[0]||'application/octet-stream',result.slice(result.indexOf(',')+1));
      } catch (_) { toast('未能打开手机的保存窗口，请重试。'); }
    };
    reader.readAsDataURL(blob);""")
    h = replace(h, 'App.start().catch(error=>{', (ROOT / 'library-match.js').read_text(encoding='utf-8') + '\n' + (ROOT / 'ai.js').read_text(encoding='utf-8') + '\n\nApp.start().catch(error=>{')
    h = enhance_journal(enhance_foods(enhance_dates(h)))
    h = enhance_time_model(h)
    h = enhance_time_ui(h)
    h = enhance_ai_review(h)
    h = enhance_interface(h)
    h = enhance_trends(h)
    h = enhance_interface_v13(h)
    h = enhance_ai_session(h)
    h = enhance_undo(h)
    h = enhance_updates(h)
    h = enhance_meal_edit(h)
    h = enhance_portions(h)
    h = enhance_portion_form(h)
    h = enhance_custom_trends(h)
    h = enhance_food_names(h)
    h = enhance_estimate_portions(h)
    h = enhance_workbook(h)
    h = enhance_backup_data(h)
    h = enhance_backup_ui(h)
    h = enhance_budget_records(h)
    # Android bundles the journal locally. Storage failures use the journal's
    # global warning banner, shared by all four tabs.
    start = h.index("  let offlineStatus=")
    h = h[:start] + h[h.index("  const clearOptions=", start):]
    start = h.index("    if (DOWNLOADABLE_HTML) {")
    last = "    }else offlineStatus='浏览器未启用离线缓存';\n"
    h = h[:start] + h[h.index(last, start) + len(last):]
    h = replace(h,
        "window.ShijiNative.saveFile(filename,blob.type.split(';')[0]||'application/octet-stream',result.slice(result.indexOf(',')+1));",
        """const mime=blob.type.split(';')[0]||'application/octet-stream', base64=result.slice(result.indexOf(',')+1);
        if(base64.length>32768 && typeof window.ShijiNative.backupRequestChunk==='function'){
          BackupTransport.call('exportFile',{name:filename,mime,base64}).catch(err=>toast(err.message||'无法保存导出文件。'));
        }else window.ShijiNative.saveFile(filename,mime,base64);""")
    entry = 'App.start().then(()=>{ShijiUpdates.start();BackupUI.start();})'
    components = ['backup_transport.js', 'backup_history.js', 'backup_controller.js']
    scripts = '\n'.join((ROOT / name).read_text(encoding='utf-8') for name in components)
    h = replace(h, entry, scripts + '\nApp.start().then(()=>{ShijiBackup.start();BackupUI.start();ShijiUpdates.start();})')
    output.parent.mkdir(parents=True, exist_ok=True)
    h = enhance_budget_ui(h)
    # Apply the saved appearance before first paint. prepare-ui.py includes
    # this inline script in the packaged document's content security policy.
    theme = (ROOT / 'appearance.js').read_text(encoding='utf-8')
    h = replace(h, '<meta name="theme-color" content="#163f36">',
                '<meta name="color-scheme" content="light dark">\n<meta name="theme-color" content="#f7f8f4">\n'
                + '<script>\n' + theme + '</script>')
    css = '\n'.join((ROOT / name).read_text(encoding='utf-8') for name in ('appearance_setting.css', 'appearance.css'))
    h = replace(h, '</style>', css + '\n</style>')
    output.write_text(h, encoding='utf-8')


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('--base', type=Path, default=ROOT/'base.html')
    parser.add_argument('--output', type=Path, required=True)
    args = parser.parse_args()
    build(args.base, args.output)
