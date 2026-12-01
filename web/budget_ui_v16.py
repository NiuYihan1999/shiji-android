"""Wire the offline food plan, exercise sheet and daily budget into the journal."""
import json
from pathlib import Path
import re

ROOT = Path(__file__).resolve().parent


def enhance(html):
    def replace(old, new):
        nonlocal html
        if html.count(old) != 1:
            raise ValueError('Budget UI anchor changed: ' + old[:100])
        html = html.replace(old, new, 1)

    start = html.index('  function hero(s,count) {')
    end = html.index('  function nutrientTiles(s)', start)
    html = html[:start] + (ROOT/'diary_budget_v16.js').read_text() + html[end:]
    replace("const val=(summary,k,n=1)=>(num(summary.totals?.[k])&&summary.partial?.[k]?'≥':'')+fmt(summary.totals?.[k],n);",
            "const val=(summary,k,n=1)=>fmt(summary.totals?.[k],n);")
    replace("'≥'+round(partial[k])", "round(partial[k])")
    replace("num(kv)?'≥'+fmt(kv,0)", "num(kv)?fmt(kv,0)")
    replace('— 表示未记录。带 ≥ 的数值是已知部分的小计。','按已记录的数值合计，— 表示未记录。')
    replace("const quantity=f.consumed_quantity||{},n=f.nutrients||{};",
            "const quantity=f.consumed_quantity||{},n={...f.known_nutrient_subtotals,...Object.fromEntries(Object.entries(f.nutrients||{}).filter(([,v])=>num(v)))};")
    replace("const metric=(label,average,denominator,lowerBound)=> {\n      const lower=average<Number.MAX_SAFE_INTEGER/10?Math.floor(average*10)/10:average;\n      const text=num(average)&&lowerBound?'≥ '+fmt(lower,1):fmt(average,1);",
            "const metric=(label,average,denominator)=> {\n      const text=fmt(average,1);")
    replace("recordedAverage,energyDays,partialDays>0)", "recordedAverage,energyDays)")
    replace("calendarAverage,days,partialDays>0||energyDays<days)", "calendarAverage,days)")
    replace("。带 ≥ 的数值仅计入已知热量。", "。")

    replace("      case 'entry':", "      case 'diet-plan':PlanViews.open(day);return;\n      case 'exercise-log':ExerciseViews.open(day);return;\n      case 'entry':")
    replace("    if(page==='foods')bindFoodOrder();", "    window.ExerciseViews?.refresh();\n    if(page==='foods')bindFoodOrder();")
    replace("    $('#sheet-close').onclick=closeModal;", """    const closeSheet=()=>{if(!window.PlanViews?.close())closeModal();};
    $('#sheet-close').onclick=closeSheet;""")
    replace("$('#sheet').addEventListener('cancel',()=>{ShijiAI", """$('#sheet').addEventListener('cancel',e=>{
      if(window.PlanViews?.back()||window.ExerciseViews?.back()){e.preventDefault();return;}
      ShijiAI""")
    replace("e.clientY>b.bottom)closeModal();", "e.clientY>b.bottom)closeSheet();")
    css = '\n'.join((ROOT/name).read_text() for name in ('diary_budget_v16.css','plan_views_v16.css','exercise_views_v16.css'))
    replace('</style>', css + '\n</style>')
    replace('const DietClock=(()=>{', (ROOT/'plan_budget_v16.js').read_text() + '\nconst DietClock=(()=>{')
    at = 'App.start().then(()=>{ShijiBackup.start();BackupUI.start();ShijiUpdates.start();})'
    credits = {}
    for line in (ROOT.parent/'app/src/main/assets/plans/credits.md').read_text().splitlines():
        if not line.startswith('| ') or '.webp |' not in line:
            continue
        _, file, title, links, _ = (cell.strip() for cell in line.split('|'))
        (source, source_url), (license_name, license_url) = re.findall(r'\[([^\]]+)\]\(([^)]+)\)', links)
        credits[Path(file).stem] = {'title':title, 'source':source_url, 'license':license_name, 'licenseUrl':license_url}
    photos = {f.stem for f in (ROOT.parent/'app/src/main/assets/plans').glob('*.webp')}
    if set(credits) != photos or not photos:
        raise ValueError('Missing licence details for plan photographs')
    scripts = '\n'.join((ROOT/name).read_text() for name in ('plan_views_v16.js','exercise_views_v16.js'))
    replace(at, 'const PLAN_PHOTO_CREDITS='+json.dumps(credits,ensure_ascii=False)+';\n'+scripts+'\n'+at)
    return html
