#!/usr/bin/env bash
# Offline. Use the project toolchain + cached test-meal-estimator.sh android-all,
# or SHIJI_ANDROID_TOOLCHAIN=/path/to/sdk scripts/test-chat-auth.sh /path/to/android-all.jar
set -euo pipefail
root="$(dirname "$0")/.."
sdk="${SHIJI_ANDROID_TOOLCHAIN:-${XDG_CACHE_HOME:-$HOME/.cache}/shiji-android-sdk}"
platform="${SHIJI_ANDROID_JAR:-$sdk/android-35/android.jar}"
export PATH="${SHIJI_JAVA_HOME:-$sdk/jdk-21.0.2}/bin:$PATH"
jar="${1:-${XDG_CACHE_HOME:-$HOME/.cache}/shiji/android-all-4.4_r1-robolectric-r2.jar}"
[[ -r $jar && -r $platform ]] || { echo "Need local android-all.jar and Android SDK android.jar" >&2; exit 1; }
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT

cat > "$tmp/Context.java" <<'JAVA'
package android.content;
public final class Context {
    public Context getApplicationContext() { return this; }
    public java.io.File getNoBackupFilesDir() { return new java.io.File(System.getProperty("test.dir")); }
}
JAVA
cat > "$tmp/SystemClock.java" <<'JAVA'
package android.os;
public final class SystemClock {
    public static volatile long offset;
    public static long elapsedRealtime() { return System.nanoTime() / 1_000_000L + offset; }
}
JAVA
javac -encoding UTF-8 -cp "$jar:$platform" -d "$tmp" "$tmp/Context.java" "$tmp/SystemClock.java" \
    "$root/app/src/main/java/cn/shiji/journal/ChatAuth.java" "$root/scripts/ChatAuthTest.java"
java -Dtest.dir="$tmp" -cp "$tmp:$jar:$platform" cn.shiji.journal.ChatAuthTest
