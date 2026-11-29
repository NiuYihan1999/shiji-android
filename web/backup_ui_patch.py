"""Backups interface on the data page, retaining existing independent imports."""
from pathlib import Path

def enhance(html):
    root=Path(__file__).parent
    def replace(a,b):
        nonlocal html
        if html.count(a)!=1: raise ValueError("Backup UI anchor not unique: "+a[:110])
        html=html.replace(a,b,1)
    replace('</style>',(root/'backup_ui.css').read_text(encoding='utf-8')+'\n</style>')
    replace("    dataSection('import','导入备份数据'", "    BackupUI.markup()+\n    dataSection('import','导入备份数据'")
    replace("确认导入前会显示合并结果。相同记录自动跳过，同一编号和版本的内容冲突会保留本机版本。","完整备份一次选择一份，可精确恢复或合并导入；食物库和日志等单项文件仍可同时选择并合并。")
    replace("完整备份可恢复食物、分组、自定义顺序和日志。","完整 JSON 可恢复食物、分组、日志、已纳入备份的偏好与最近删除。")
    replace("    const s=state();\n    if(kind==='excel')", "    if(kind==='backup'){BackupUI.exportCurrent().catch(e=>toast(e.message||'导出失败'));return;}\n    const s=state();\n    if(kind==='excel')")
    replace("      if($('#delete-dialog').open)return;\n      const preview=Model.importFiles", "      if($('#delete-dialog').open)return;\n      if(await BackupUI.routeImport(docs))return;\n      if(pendingImport!==files)return;\n      const preview=Model.importFiles")
    replace("    if(page==='data')ShijiUpdates.refresh();", "    if(page==='data'){ShijiUpdates.refresh();BackupUI.refresh();}")
    replace("return {start,render,mutate,modal,closeModal,", "return {start,render,mutate,modal,closeModal,saveFile,")
    replace("    if (typeof window.ShijiNative?.saveFile !== 'function') { toast('当前无法打开手机的保存窗口。'); return; }", """    if (typeof window.ShijiNative?.saveFile !== 'function') {
      const url=URL.createObjectURL(blob),link=document.createElement('a');link.href=url;link.download=filename;document.body.append(link);link.click();link.remove();setTimeout(()=>URL.revokeObjectURL(url),15000);return;
    }""")
    replace("App.start().then(()=>ShijiUpdates.start())", (root/'backup_ui.js').read_text(encoding='utf-8')+"\nApp.start().then(()=>{ShijiUpdates.start();BackupUI.start();})")
    return html
