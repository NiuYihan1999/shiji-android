#!/usr/bin/env bash
# Offline JDK 21 test. Android callbacks use the executors provided by the adapter.
set -euo pipefail
root="$(dirname "$0")/.."
sdk="${SHIJI_ANDROID_TOOLCHAIN:-${XDG_CACHE_HOME:-$HOME/.cache}/shiji-android-sdk}"
export PATH="${SHIJI_JAVA_HOME:-$sdk/jdk-21.0.2}/bin:$PATH"
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT

cat > "$tmp/MealEstimator.java" <<'JAVA'
package cn.shiji.journal;
class MealEstimator {
    interface EarlyResponse {
        int knownStatus();
        String protocol();
        default void awaitUpload(int timeoutMs) throws java.io.IOException {}
    }
    static final class TransferFailure extends java.io.IOException {
        TransferFailure(String message) { super(message); }
    }
}
JAVA
stub() { { echo 'package android.net.http;'; cat; } > "$tmp/$1.java"; }
stub HttpEngine <<'JAVA'
import java.util.concurrent.Executor;
public class HttpEngine {
    public final UrlRequest request = new UrlRequest();
    public UrlRequest.Builder newUrlRequestBuilder(String url, Executor executor, UrlRequest.Callback callback) {
        if (request.callback != null) throw new AssertionError("request replay");
        request.url = url; request.executor = executor; request.callback = callback;
        return request.new Builder();
    }
}
JAVA
stub UrlRequest <<'JAVA'
import java.util.*;
import java.util.concurrent.*;
import java.nio.ByteBuffer;
public class UrlRequest {
    public String url, method;
    public final Map<String,String> headers = new TreeMap<>(String.CASE_INSENSITIVE_ORDER);
    public Executor executor, uploadExecutor;
    public Callback callback;
    public UploadDataProvider provider;
    public final CountDownLatch started = new CountDownLatch(1), canceled = new CountDownLatch(1);
    public final BlockingQueue<ByteBuffer> reads = new LinkedBlockingQueue<>();
    public class Builder {
        public Builder setHttpMethod(String value) { method = value; return this; }
        public Builder addHeader(String key, String value) { headers.put(key, value); return this; }
        public Builder setCacheDisabled(boolean value) { return this; }
        public Builder setUploadDataProvider(UploadDataProvider value, Executor e) {
            provider = value; uploadExecutor = e; return this;
        }
        public UrlRequest build() { return UrlRequest.this; }
    }
    public interface Callback {
        void onRedirectReceived(UrlRequest r, UrlResponseInfo i, String url) throws Exception;
        void onResponseStarted(UrlRequest r, UrlResponseInfo i) throws Exception;
        void onReadCompleted(UrlRequest r, UrlResponseInfo i, ByteBuffer b) throws Exception;
        void onSucceeded(UrlRequest r, UrlResponseInfo i);
        void onFailed(UrlRequest r, UrlResponseInfo i, HttpException e);
        void onCanceled(UrlRequest r, UrlResponseInfo i);
    }
    public void start() {
        if (started.getCount() == 0) throw new AssertionError("duplicate start");
        started.countDown();
    }
    public void read(ByteBuffer b) { reads.add(b); }
    public void cancel() { canceled.countDown(); executor.execute(() -> callback.onCanceled(this, null)); }
    public void followRedirect() { throw new AssertionError("followed redirect"); }
}
JAVA
stub UploadDataProvider <<'JAVA'
import java.io.*;
public abstract class UploadDataProvider implements Closeable {
    public abstract long getLength() throws IOException;
    public abstract void read(UploadDataSink sink, java.nio.ByteBuffer buffer) throws IOException;
    public abstract void rewind(UploadDataSink sink) throws IOException;
    public void close() throws IOException {}
}
JAVA
stub UploadDataSink <<'JAVA'
public abstract class UploadDataSink {
    public abstract void onReadSucceeded(boolean finalChunk);
    public abstract void onReadError(Exception e);
    public abstract void onRewindSucceeded();
    public abstract void onRewindError(Exception e);
}
JAVA
stub UrlResponseInfo <<'JAVA'
public class UrlResponseInfo {
    private final int status;
    public UrlResponseInfo(int status) { this.status = status; }
    public int getHttpStatusCode() { return status; }
    public String getNegotiatedProtocol() { return "h2"; }
    public HeaderBlock getHeaders() { return new HeaderBlock(); }
}
JAVA
stub HeaderBlock <<'JAVA'
import java.util.*;
public class HeaderBlock {
    public Map<String,List<String>> getAsMap() { return Map.of("X-Request-Id", List.of("test-id")); }
    public List<Map.Entry<String,String>> getAsList() { return List.of(Map.entry("X-Request-Id", "test-id")); }
}
JAVA
stub HttpException <<'JAVA'
public class HttpException extends java.io.IOException {}
JAVA

stub CallbackException <<'JAVA'
public abstract class CallbackException extends HttpException {}
JAVA
stub NetworkException <<'JAVA'
public abstract class NetworkException extends HttpException {
    public static final int ERROR_HOSTNAME_NOT_RESOLVED=1, ERROR_INTERNET_DISCONNECTED=2,
        ERROR_NETWORK_CHANGED=3, ERROR_TIMED_OUT=4, ERROR_CONNECTION_CLOSED=5,
        ERROR_CONNECTION_TIMED_OUT=6, ERROR_CONNECTION_REFUSED=7, ERROR_CONNECTION_RESET=8,
        ERROR_ADDRESS_UNREACHABLE=9, ERROR_QUIC_PROTOCOL_FAILED=10, ERROR_OTHER=11;
    public abstract int getErrorCode();
}
JAVA

# When available, run the adapter bytecode compiled against the real SDK.
platform="${SHIJI_ANDROID_JAR:-$sdk/android-35/android.jar}"
adapter=("$root/app/src/main/java/cn/shiji/journal/EnginePhotoConnection.java")
if [[ -r $platform ]]; then
    javac -encoding UTF-8 -d "$tmp" -cp "$platform" "$tmp/MealEstimator.java" "${adapter[@]}"
    adapter=()
fi
javac -encoding UTF-8 -d "$tmp" -cp "$tmp" "$tmp"/*.java "${adapter[@]}" "$root/scripts/PhotoEngineTest.java"
java -cp "$tmp" cn.shiji.journal.PhotoEngineTest
