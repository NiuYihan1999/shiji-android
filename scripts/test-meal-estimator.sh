#!/usr/bin/env bash
# JDK 21. Run once with --prepare to cache Android JSON classes, then run offline.
# Alternatively pass a local android-all.jar as the only argument.
set -euo pipefail
root="$(dirname "$0")/.."
version=4.4_r1-robolectric-r2
jar="${XDG_CACHE_HOME:-$HOME/.cache}/shiji/android-all-$version.jar"
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT

if [[ ${1:-} == --prepare ]]; then
    curl -fLsS --retry 2 "https://repo.maven.apache.org/maven2/org/robolectric/android-all/$version/android-all-$version.jar" -o "$tmp/android.jar"
    echo "5c68ab0a11d6f46e303505e75da62215f45b6a46ff7877441a31d527899359f9  $tmp/android.jar" | sha256sum -c -
    mkdir -p "$(dirname "$jar")"
    mv "$tmp/android.jar" "$jar"
elif [[ -n ${1:-} ]]; then
    jar=$1
fi
[[ -r $jar ]] || { echo "Pass a local android-all.jar or run $0 --prepare first." >&2; exit 1; }

cat > "$tmp/SystemClock.java" <<'JAVA'
package android.os;
public final class SystemClock {
    public static long offset;
    public static long elapsedRealtime() { return System.nanoTime() / 1_000_000L + offset; }
}
JAVA
javac -encoding UTF-8 -cp "$jar" -d "$tmp" "$tmp/SystemClock.java" \
    "$root/app/src/main/java/cn/shiji/journal/MealEstimator.java" "$root/scripts/MealEstimatorTest.java"
java -cp "$tmp:$jar" cn.shiji.journal.MealEstimatorTest
