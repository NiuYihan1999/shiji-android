"""Use the native estimator's common rules text for clipboard and review."""
import json
from pathlib import Path
import re

JAVA = Path(__file__).resolve().parents[1] / "app/src/main/java/cn/shiji/journal/MealEstimator.java"


def common_rules():
    source = JAVA.read_text(encoding="utf-8")
    segment = source.split("private static final String ESTIMATE_RULES =\n", 1)[1]
    segment = segment.split(";\n\n    private static final String INSTRUCTIONS", 1)[0]
    # Java source uses JSON-compatible quoted string literals; reject anything
    # other than a concatenation to keep the clipboard rules exact.
    literals = re.findall(r'"(?:[^"\\]|\\.)*"', segment)
    if not literals or re.sub(r'"(?:[^"\\]|\\.)*"', '', segment).replace('+', '').strip():
        raise ValueError("ESTIMATE_RULES must be a concatenation of quoted strings")
    return "".join(json.loads(literal) for literal in literals)


def enhance(h):
    def replace(old, new):
        nonlocal h
        if h.count(old) != 1:
            raise ValueError(f"Estimate portion anchor changed: {old[:100]}")
        h = h.replace(old, new, 1)

    start = h.index("  const prompt=")
    end = h.index("\n\n  const object=", start)
    clipboard = (
        "我会提供食物描述、照片、配方或营养标签。请为「食记」估算营养，每次将全部结果放在一个可复制的 JSON 代码块里，"
        "format 使用 shiji-estimate-v2。收到这段说明后，请等我发食物。\n"
        "日期、时间和餐别未说明可省略。若凌晨跨日而饮食日不明确，请先问我。\n\n"
    )
    h = h[:start] + "  const prompt=" + json.dumps(clipboard + common_rules(), ensure_ascii=False) + ";" + h[end:]
    replace("const allowed=['name','basis_amount','unit','eaten_amount','nutrients','note'];",
            "const allowed=['name','basis_amount','unit','eaten_amount','nutrients','note','portion_units'];")
    replace("const out={name,basisAmount,unit,eatenAmount,nutrients,note:(item.note||'').trim()};",
            """const out={name,basisAmount,unit,eatenAmount,nutrients,note:(item.note||'').trim()};
    if(own(item,'portion_units')){
      need(Array.isArray(item.portion_units),path+'.portion_units 必须是数组');
      for (const [index,portion] of item.portion_units.entries()){
        const portionPath=path+'.portion_units['+(index+1)+']';
        checkKeys(portion,['unit','base_amount','unit_amount','default_amount'],portionPath);
        requiredText(portion.unit,portionPath+'.unit');
        for(const key of ['base_amount','unit_amount','default_amount'])readQuantity(portion[key],portionPath+'.'+key);
      }
      out.portion_units=PortionUnits.normalize({basis:{amount:basisAmount,unit},portion_units:item.portion_units},{strict:true});
    }""")
    replace("nutrients: item.nutrients, notes: item.note, estimated: true",
            "nutrients: item.nutrients, notes: item.note, estimated: true, portion_units:item.portion_units")
    replace("nutrients:item.nutrients, notes:item.note, estimated:true",
            "nutrients:item.nutrients, notes:item.note, estimated:true, portion_units:item.portion_units")
    # Even while keeping the original primary basis and input, show the
    # additional units in review so users can inspect the supplied mappings.
    replace("if (item.note) nutrition.append(note);",
            """if (item.note) nutrition.append(note);
    if(item.portion_units?.length) {
      const conversions=item.portion_units.map(p=>fmt(p.base_amount)+' '+unit+' = '+fmt(p.unit_amount)+' '+Model.unitLabel(p.unit));
      nutrition.append(el('p','ei-note','备选单位：'+conversions.join('；')));
    }""")
    return h
