#!/usr/bin/env bash
# Run on GitHub Actions after a release commit arrives. Re-runs leave identical assets intact.
set -euo pipefail
shopt -s nullglob
tools="$(find -L "${ANDROID_HOME:?}/build-tools" -mindepth 1 -maxdepth 1 -type d | sort -V | tail -1)"
work="$(mktemp -d)"
trap 'rm -rf -- "$work"' EXIT
current="$(python3 -c 'import xml.etree.ElementTree as E; print(E.parse("app/src/main/AndroidManifest.xml").getroot().get("{http://schemas.android.com/apk/res/android}versionName"))')"
assets=(dist/Shiji-*.apk)
(( ${#assets[@]} > 0 ))
test -f "dist/Shiji-$current.apk"
for apk in "${assets[@]}"; do
  name="${apk##*/}"
  version="${name#Shiji-}"
  version="${version%.apk}"
  tag="v$version"
  commit="$(git log --diff-filter=A -1 --format=%H -- "$apk")"
  test -n "$commit"
  git show "$commit:app/src/main/AndroidManifest.xml" > "$work/manifest.xml"
  python3 scripts/verify-apk.py "$apk" "$work/manifest.xml" "$tools"
  if git rev-parse --verify --quiet "refs/tags/$tag^{commit}" > "$work/tag"; then
    test "$(cat "$work/tag")" = "$commit" || { echo "Tag target differs from the release commit"; exit 1; }
  fi
  if gh release view "$tag" >/dev/null 2>&1; then
    if gh release view "$tag" --json assets --jq '.assets[].name' | grep -Fqx -- "$name"; then
      gh release download "$tag" --pattern "$name" --dir "$work"
      cmp "$apk" "$work/$name" || { echo "Existing public APK differs from committed APK"; exit 1; }
    else
      gh release upload "$tag" "$apk"
    fi
  else
    latest=false
    [[ "$version" == "$current" ]] && latest=true
    git show -s --format=format:%b "$commit" > "$work/notes"
    if [[ -s "$work/notes" ]]; then printf '\n\n' >> "$work/notes"; fi
    printf '下载 %s 后，在安卓设备上打开并按提示覆盖更新。\n' "$name" >> "$work/notes"
    gh release create "$tag" "$apk" --target "$commit" --title "食记 $version" --latest="$latest" \
      --notes-file "$work/notes"
  fi
done
