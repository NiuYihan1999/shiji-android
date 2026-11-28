"""Build the Android WebView asset from the retained offline edition."""
import base64
import hashlib
from pathlib import Path
import re
import subprocess
import sys

root = Path(__file__).resolve().parent
page = root / "app/src/main/assets/index.html"
page.parent.mkdir(parents=True, exist_ok=True)
subprocess.run([sys.executable, str(root / "web/build.py"), "--base",
                str(root / "web/base.html"), "--output", str(page)], check=True)
html = page.read_text(encoding="utf-8")
scripts = re.findall(r"<script>(.*?)</script>", html, flags=re.DOTALL)
if not scripts:
    raise ValueError("Android UI contains no application script")
hashes = []
for source in scripts:
    digest = hashlib.sha256(source.encode("utf-8")).digest()
    hashes.append("'sha256-" + base64.b64encode(digest).decode("ascii") + "'")
policy = ("default-src 'none'; script-src " + " ".join(hashes)
          + "; style-src 'unsafe-inline'; img-src 'self' data: blob:; frame-src 'none'; "
            "object-src 'none'; base-uri 'none'; form-action 'none'")
tag = '<meta http-equiv="Content-Security-Policy" content="' + policy + '">'
page.write_text(html.replace('<meta charset="utf-8">', '<meta charset="utf-8">\n' + tag, 1),
                encoding="utf-8")
