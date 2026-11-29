"""Android 1.4 food editor: editable draft portion conversions."""
from pathlib import Path

ROOT = Path(__file__).resolve().parent


def enhance(h):
    start = h.index('  function food(original=null) {')
    end = h.index("  function measure(", start)
    form = h[start:end]

    def replace(old, new):
        nonlocal form
        if form.count(old) != 1:
            raise ValueError("Expected one portion editor anchor: "+old[:140])
        form = form.replace(old, new, 1)

    replace('      \'<div class="ef-section-title"><h3>每基准量的营养',
            '''      '<section class="ef-basis portion-editor" aria-label="自定义分量单位"><div class="ef-section-title"><h3>自定义分量单位</h3><small>选填</small></div><div class="ef-hint">设置和基准单位的等量关系。记餐时选择此单位，将自动带入默认数量。转换为基准后请核对营养数据。</div><div class="portion-editor-rows"></div><button type="button" class="btn secondary portion-editor-add">'+App.icon('plus',18)+' 添加分量单位</button></section>'+
      '<div class="ef-section-title"><h3>每基准量的营养''')
    replace('    const initial=data(form);', '    const initial=data(form);\n'+(ROOT/'portion_form_v14.js').read_text())
    replace("unitLabel(form.elements.unit.value)].join(' ');",
            "unitLabel(form.elements.unit.value)].join(' ');\n      updatePortionLabels();")
    replace("const entry={name,amount:q,unit,nutrients:n,notes:d.notes.trim(),aliases,brand:d.brand.trim(),groupId:d.groupId||null};",
            """const entry={name,amount:q,unit,nutrients:n,notes:d.notes.trim(),aliases,brand:d.brand.trim(),groupId:d.groupId||null,portion_units:readPortionRows(q,unit)};
        if(editing&&convertedBasis&&sameDraftBasis({amount:q,unit},trackedBasis)&&Number.isFinite(rebaseRatio)&&rebaseRatio>0)entry.rebaseRatio=rebaseRatio;""")
    h=h[:start]+form+h[end:]
    if h.count('</style>')!=1:
        raise ValueError('Expected one stylesheet anchor')
    return h.replace('</style>',(ROOT/'portion_form_v14.css').read_text()+'\n</style>',1)
