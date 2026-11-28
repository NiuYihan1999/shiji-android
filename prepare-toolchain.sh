#!/usr/bin/env bash
# Install build-only dependencies into an ordinary writable directory.
# Google Android SDK archives are subject to the Android SDK license agreement.
set -euo pipefail
DIR="$(realpath -m "${1:?Usage: prepare-toolchain.sh /path/to/toolchain}")"
mkdir -p "$DIR"
cd "$DIR"
download() {
  local url=$1 filename=$2 checksum=$3 sha_cmd=$4
  if ! (test -f "$filename" && echo "$checksum  $filename" | "$sha_cmd" -c --status); then
    curl -fL --retry 2 -o "$filename.tmp" "$url"
    echo "$checksum  $filename.tmp" | "$sha_cmd" -c
    mv "$filename.tmp" "$filename"
  fi
  echo "$checksum  $filename" | "$sha_cmd" -c
}
download https://dl.google.com/android/repository/build-tools_r35_linux.zip build-tools.zip bd3a4966912eb8b30ed0d00b0cda6b6543b949d5ffe00bea54c04c81e1561d88 sha256sum
download https://dl.google.com/android/repository/platform-35_r02.zip platform.zip 0988cacad01b38a18a47bac14a0695f246bc76c1b06c0eeb8eb0dc825ab0c8e0 sha256sum
download https://dl.google.com/android/repository/platform-tools_r37.0.3-linux.zip platform-tools.zip 214548146cadb2ca3508143d8a1d4be4c59de5bb837253e3ede89ed74cf450d1 sha256sum
download https://download.java.net/java/GA/jdk21.0.2/f2283984656d49d69e91c558476027ac/13/GPL/openjdk-21.0.2_linux-x64_bin.tar.gz jdk.tar.gz a2def047a73941e01a73739f92755f86b895811afb1f91243db214cff5bdac3f sha256sum
unzip -qo build-tools.zip
unzip -qo platform.zip
unzip -qo platform-tools.zip
tar xf jdk.tar.gz
export JAVA_HOME="$DIR/jdk-21.0.2"
export PATH="$JAVA_HOME/bin:$PATH"
"$JAVA_HOME/bin/javac" -version
"$DIR/android-15/aapt2" version
"$DIR/android-15/d8" --version
"$DIR/platform-tools/adb" version
