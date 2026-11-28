"""Shared Android confirmations, diary actions and paste-format guidance."""
from pathlib import Path

ROOT = Path(__file__).resolve().parent


def enhance(html):
    def change(old, new):
        nonlocal html
        if html.count(old) != 1:
            raise ValueError(f"Journal UI anchor changed: {old[:90]}")
        html = html.replace(old, new, 1)

    change("async function confirmDeletion({title,description,counts=[],note='',notice='',label='确认删除',available=true}) {", """function confirmDeletion(options) {
    return confirmAction({...options,confirmLabel:options.label || '确认删除',danger:true});
  }
  function dismissConfirmation(result) {
    const dialog=$('#delete-dialog');
    if (!dialog.hasAttribute('open')) return;
    if (typeof dialog.close==='function') { dialog.close(result); return; }
    dialog.returnValue=result;
    dialog.removeAttribute('open');
    dialog.dispatchEvent(new Event('close'));
  }
  async function confirmAction({title,description,counts=[],note='',notice='',confirmLabel='确认',cancelLabel='取消',danger=false,available=true}) {""")
    start = html.index('    if(dialog.open)return false;')
    end = html.index("    $('#delete-title').textContent", start)
    change(html[start:end], """    if(dialog.hasAttribute('open'))return false;
    const focusBefore=document.activeElement;
""")
    change("cancel.textContent=available?'取消':'关闭';\n    accept.textContent=label;", """cancel.textContent=available?cancelLabel:'关闭';
    accept.textContent=confirmLabel;
    accept.className=danger?'btn danger-solid':'btn primary';""")
    change("""document.body.classList.remove('confirm-open');
        resolve(available&&dialog.returnValue==='confirm');""", """document.body.classList.remove('confirm-open','confirm-fallback');
        if(focusBefore?.isConnected)focusBefore.focus({preventScroll:true});
        resolve(available&&dialog.returnValue==='confirm');""")
    change("      dialog.showModal();\n      document.body.classList.add('confirm-open');", """      if(typeof dialog.showModal==='function') dialog.showModal();
      else { dialog.setAttribute('open',''); document.body.classList.add('confirm-fallback'); }
      document.body.classList.add('confirm-open');""")
    html = html.replace("deletionDialog.close('cancel')", "dismissConfirmation('cancel')")
    html = html.replace("deletionDialog.close('confirm')", "dismissConfirmation('confirm')")
    change("modal,closeModal,confirmDeletion,", "modal,closeModal,confirmDeletion,confirmAction,")

    change("input.placeholder = '在此粘贴估算结果，核对后一起保存';",
           "input.placeholder = '粘贴 JSON 代码，可包含多餐和多种常吃食物';")
    change("} else host.append(field('粘贴估算结果', input), guide, previewButton, status, preview, footer, labels);",
           """} else {
      const example=el('details','ei-json-example');
      example.append(el('summary','','查看 JSON 示例'),el('pre','',
        '{"format":"shiji-estimate-v2","meals":[],"foods":[{"name":"牛奶","basis_amount":100,"unit":"mL","nutrients":{"energy_kcal":60}}]}'));
      host.append(field('估算结果（JSON 格式）',input), example, guide, previewButton, status, preview, footer, labels);
    }""")
    change('</style>', (ROOT/'journal_ui.css').read_text(encoding='utf-8')+'\n</style>')
    return html
