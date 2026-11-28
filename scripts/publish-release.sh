#!/usr/bin/env bash
# Build and commit the reviewed project locally, then push the public release.
set -euo pipefail
cd "$(git rev-parse --show-toplevel)"
: "${SHIJI_RELEASE_KEYSTORE:?Set SHIJI_RELEASE_KEYSTORE to the original signing file outside the repository}"
: "${KEY_PASSWORD_FILE:?Set KEY_PASSWORD_FILE to the password file outside the repository}"
manifest=app/src/main/AndroidManifest.xml
read -r version code < <(python3 - "$manifest" <<'PY'
import sys, xml.etree.ElementTree as ET
a = ET.parse(sys.argv[1]).getroot().attrib
ns = '{http://schemas.android.com/apk/res/android}'
print(a[ns+'versionName'], a[ns+'versionCode'])
PY
)
[[ "$version" =~ ^(0|[1-9][0-9]{0,8})(\.(0|[1-9][0-9]{0,8})){2}$ && "$code" =~ ^[0-9]+$ ]]
[[ "$(git branch --show-current)" == main ]] || { echo "Run on main." >&2; exit 1; }
case "$(git remote get-url --push origin)" in
  https://github.com/NiuYihan1999/shiji-android|https://github.com/NiuYihan1999/shiji-android.git|git@github.com:NiuYihan1999/shiji-android.git) ;;
  *) echo "The origin push URL must be the official public repository." >&2; exit 1;;
esac
root="$(pwd -P)/"
for private_file in "$SHIJI_RELEASE_KEYSTORE" "$KEY_PASSWORD_FILE"; do
  [[ "$(realpath "$private_file")" != "$root"* ]] || { echo "Keep signing material outside the public repository." >&2; exit 1; }
done
git fetch origin main --tags
if git show-ref --verify --quiet "refs/tags/v$version" || git cat-file -e "origin/main:dist/Shiji-$version.apk" 2>/dev/null; then
  echo "This version already exists. To re-run its release use the GitHub Actions workflow." >&2
  exit 1
fi
git merge-base --is-ancestor origin/main HEAD || { echo "Integrate the latest main before publishing." >&2; exit 1; }
git diff --cached --quiet || { echo "Review and commit already-staged work before publishing." >&2; exit 1; }
# Require both user-visible and Android installation versions to advance.
python3 - "$version" "$code" <<'PY'
import subprocess, sys, xml.etree.ElementTree as ET
ns = '{http://schemas.android.com/apk/res/android}'
# The manifest may already be committed upstream. The shipped APKs decide whether this is a new release.
prior = subprocess.check_output(['git','ls-tree','--name-only','origin/main:dist'], text=True).splitlines()
from re import fullmatch
available = [m.group(1) for path in prior if (m:=fullmatch(r'Shiji-(\d+\.\d+\.\d+)\.apk',path))]
key = lambda v: tuple(map(int, v.split('.')))
if not available or key(sys.argv[1]) <= max(map(key, available)):
    sys.exit('Increase versionName beyond the last release.')
last = max(available,key=key)
commit = subprocess.check_output(['git','log','origin/main','--diff-filter=A','-1','--format=%H','--',f'dist/Shiji-{last}.apk'],text=True).strip()
prior_manifest = ET.fromstring(subprocess.check_output(['git','show',commit+':app/src/main/AndroidManifest.xml']))
if int(sys.argv[2]) <= int(prior_manifest.get(ns+'versionCode')):
    sys.exit('Increase versionCode beyond the last release.')
PY
out="dist/Shiji-$version.apk"
bash build-apk.sh . "$out" "$SHIJI_RELEASE_KEYSTORE" shiji
sdk="${SHIJI_ANDROID_TOOLCHAIN:-${XDG_CACHE_HOME:-$HOME/.cache}/shiji-android-sdk}"
python3 scripts/verify-apk.py "$out" "$manifest" "${SHIJI_BUILD_TOOLS:-$sdk/android-15}"
# Stage ordinary app changes and new source files, keeping private machine files out.
git add -u -- README.md .gitignore app web scripts .github build-apk.sh prepare-toolchain.sh prepare-ui.py
mapfile -d '' new_sources < <(git ls-files -z --others --exclude-standard -- \
  ':(glob)app/src/main/java/**/*.java' ':(glob)app/src/main/res/**/*.xml' \
  ':(glob)web/*.css' ':(glob)web/*.js' ':(glob)web/*.py' ':(glob)web/*.html' \
  ':(glob)scripts/*.sh' ':(glob)scripts/*.py' ':(glob).github/workflows/*.yml')
if (( ${#new_sources[@]} )); then git add -- "${new_sources[@]}"; fi
git add -- "$out"
git commit -m "Release Shiji Android $version"
git push origin HEAD:main
