"""Include portion conversions and custom measurement series in the readable workbook."""
from pathlib import Path


def enhance(html):
    anchor = """{name:'身体记录',rows:body,widths:[26,19,15,19,19,31,31,21,35,11,11]}
    ];
  }"""
    if html.count(anchor) != 1:
        raise ValueError("Expected the workbook sheets declaration")
    updated = anchor.replace("\n    ];", ",\n      ...additionalSheets(state,records,byDate)\n    ];")
    helper = Path(__file__).with_name("export_v14.js").read_text(encoding="utf-8")
    return html.replace(anchor, updated + "\n" + helper, 1)
