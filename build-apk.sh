#!/usr/bin/env bash
# Standalone Android Java APK build using the verified JDK and Android SDK.
set -euo pipefail
SDK="${SHIJI_ANDROID_TOOLCHAIN:-${XDG_CACHE_HOME:-$HOME/.cache}/shiji-android-sdk}"
SDK="$(realpath -m "$SDK")"
mkdir -p "$SDK"
PROJECT="$(realpath "${1:?Usage: build-apk.sh <Android project> <output.apk> [keystore] [alias]}")"
OUTPUT="$(realpath -m "${2:?Output APK path needed}")"
python3 "$PROJECT/prepare-ui.py"
SRC="$PROJECT/app/src/main"
PLATFORM="${SHIJI_ANDROID_JAR:-$SDK/android-35/android.jar}"
BT="${SHIJI_BUILD_TOOLS:-$SDK/android-15}"
WORK="$(mktemp -d "$SDK/build-XXXXXXXX")"
trap 'rm -rf "$WORK"' EXIT
export JAVA_HOME="${SHIJI_JAVA_HOME:-$SDK/jdk-21.0.2}"
export PATH="$JAVA_HOME/bin:$PATH"
KEYSTORE="${3:-$SDK/local-signing.p12}"
KEY_ALIAS="${4:-local}"
if [[ ! -f "$KEYSTORE" ]]; then
    if [[ -n "${3:-}" ]]; then
      echo "Requested keystore doesn't exist: $KEYSTORE" >&2; exit 1
    fi
    umask 077
    test -s "$SDK/local-keypass" || (openssl rand -hex 24 > "$SDK/local-keypass")
    keytool -genkeypair -keystore "$KEYSTORE" -storetype PKCS12 -alias "$KEY_ALIAS" -storepass:file "$SDK/local-keypass" -keypass:file "$SDK/local-keypass" -dname 'CN=Shiji Android Local Signing' -keyalg RSA -keysize 3072 -validity 10000
    umask 022
fi
PASSWORD_FILE="${KEY_PASSWORD_FILE:-$SDK/local-keypass}"
test -s "$PASSWORD_FILE"
mkdir -p "$WORK/java" "$WORK/classes" "$WORK/dex"
LINKARGS=(--manifest "$SRC/AndroidManifest.xml" -I "$PLATFORM" --java "$WORK/java" -o "$WORK/unsigned.apk")
if [[ -d "$SRC/res" ]]; then
    "$BT/aapt2" compile --dir "$SRC/res" -o "$WORK/res.zip"
    LINKARGS+=("$WORK/res.zip")
fi
if [[ -d "$SRC/assets" ]]; then LINKARGS+=(-A "$SRC/assets"); fi
"$BT/aapt2" link "${LINKARGS[@]}"
mapfile -d '' JAVA_FILES < <(find "$SRC/java" "$WORK/java" -type f -name '*.java' -print0)
javac -encoding UTF-8 --release 8 -cp "$PLATFORM" -d "$WORK/classes" "${JAVA_FILES[@]}"
(cd "$WORK/classes" && jar --create --file "$WORK/classes.jar" .)
MIN_API="$(python3 - "$SRC/AndroidManifest.xml" <<'PY'
import sys, xml.etree.ElementTree as ET
node=ET.parse(sys.argv[1]).getroot().find('uses-sdk')
print(node.attrib.get('{http://schemas.android.com/apk/res/android}minSdkVersion', '23') if node is not None else '23')
PY
)"
"$BT/d8" --release --min-api "$MIN_API" --lib "$PLATFORM" --output "$WORK/dex" "$WORK/classes.jar"
(cd "$WORK/dex" && zip -q -0 "$WORK/unsigned.apk" classes*.dex)
"$BT/zipalign" -p -f 4 "$WORK/unsigned.apk" "$WORK/aligned.apk"
mkdir -p "$(dirname "$OUTPUT")"
"$BT/apksigner" sign --ks "$KEYSTORE" --ks-key-alias "$KEY_ALIAS" --ks-pass "file:$PASSWORD_FILE" --out "$OUTPUT" "$WORK/aligned.apk"
"$BT/apksigner" verify --verbose --print-certs "$OUTPUT"
"$BT/zipalign" -c -p 4 "$OUTPUT"
"$BT/aapt" dump badging "$OUTPUT" | sed -n '1,25p'
sha256sum "$OUTPUT"
