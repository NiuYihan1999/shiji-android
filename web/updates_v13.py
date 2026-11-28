from pathlib import Path

ROOT = Path(__file__).resolve().parent


def enhance(h):
    def replace(old, new):
        nonlocal h
        if h.count(old) != 1:
            raise ValueError('Update check UI anchor changed: ' + old)
        h = h.replace(old, new, 1)

    replace("      case 'choose-import':", "      case 'check-update':ShijiUpdates.check(true);return;\n      case 'choose-import':")
    replace("    if(page==='trend')bindPeriod();", "    if(page==='data')ShijiUpdates.refresh();\n    if(page==='trend')bindPeriod();")
    replace("App.start().catch(error=>{", (ROOT / 'updates_v13.js').read_text(encoding='utf-8') +
            "\nApp.start().then(()=>ShijiUpdates.start()).catch(error=>{")
    return h
