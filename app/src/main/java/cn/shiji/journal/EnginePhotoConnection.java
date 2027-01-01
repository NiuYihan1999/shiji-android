package cn.shiji.journal;

import android.net.http.CallbackException;
import android.net.http.HttpEngine;
import android.net.http.HttpException;
import android.net.http.NetworkException;
import android.net.http.UploadDataProvider;
import android.net.http.UploadDataSink;
import android.net.http.UrlRequest;
import android.net.http.UrlResponseInfo;
import java.io.*;
import java.net.*;
import java.nio.ByteBuffer;
import java.util.Map;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;

/**
 * Android 14+ image POST. The synchronous, single-producer estimator fills only
 * the buffer currently requested by Android. Network callbacks never wait for
 * the producer or reader. A terminal HTTP response can interrupt a blocked
 * writer, even before the requested Content-Length has been consumed.
 */
final class EnginePhotoConnection extends HttpURLConnection
        implements UrlRequest.Callback, MealEstimator.EarlyResponse {
    private static final ExecutorService CALLBACKS = Executors.newSingleThreadExecutor(task -> {
        Thread thread = new Thread(task,"shiji-photo-http");
        thread.setDaemon(true);
        return thread;
    });
    private final HttpEngine engine;
    private final long size;
    private final Object gate = new Object();
    private UrlRequest request;
    private boolean closed, done;
    private volatile Reply response;
    private IOException error;
    private long supplied;
    private volatile boolean rewindRequested;
    private UploadDataSink pending;
    private ByteBuffer target;
    private final ByteBuffer download = ByteBuffer.allocateDirect(32*1024);
    private boolean reading;

    EnginePhotoConnection(URL url, long size, HttpEngine engine) {
        super(url);
        if (!"https://api.openai.com/v1/responses".equals(url.toExternalForm()) || size<=0)
            throw new IllegalArgumentException("Invalid estimate endpoint");
        this.engine = engine;
        this.size = size;
        download.limit(0);
    }

    // Some Android builds wrap a null Cronet response in a *non-null* object
    // on failure/cancellation (Chromium 343183512). Never dereference those
    // callbacks' info. Only snapshot real headers and keep no platform wrapper.
    private static final class Reply {
        final int status;
        final String protocol, requestId, retryAfter;

        Reply(UrlResponseInfo info) throws ProtocolException {
            status = info.getHttpStatusCode();
            if (status < 100 || status > 599) throw new ProtocolException("Invalid response status");
            String negotiated = "", id = null, retry = null;
            try {
                String value = info.getNegotiatedProtocol();
                if ("h2".equals(value) || "http/1.1".equals(value)) negotiated = value;
            } catch (RuntimeException unavailable) { /* optional metadata */ }
            try {
                for (Map.Entry<String,String> entry : info.getHeaders().getAsList()) {
                    if ("x-request-id".equalsIgnoreCase(entry.getKey())) id = entry.getValue();
                    if ("retry-after".equalsIgnoreCase(entry.getKey())) retry = entry.getValue();
                }
            } catch (RuntimeException unavailable) { /* still report the actual HTTP status */ }
            protocol = negotiated;
            requestId = id;
            retryAfter = retry;
        }
    }

    @Override public boolean usingProxy() { return false; } // Routing is owned by Android.
    @Override public int knownStatus() {
        Reply info = response;
        return info == null ? -1 : info.status;
    }
    @Override public String protocol() {
        Reply info = response;
        return info == null ? "" : info.protocol;
    }
    @Override public String getHeaderField(String name) {
        Reply info = response;
        if (info == null) return null;
        if ("x-request-id".equalsIgnoreCase(name)) return info.requestId;
        if ("retry-after".equalsIgnoreCase(name)) return info.retryAfter;
        return null;
    }

    // Start only after the durable dispatch checkpoint.
    @Override public void connect() throws IOException {
        synchronized (gate) {
            checkOpen();
            if (connected) return;
            if (!"POST".equals(getRequestMethod()) || !getDoOutput())
                throw new ProtocolException("Expected a POST");
            try {
                UrlRequest.Builder builder = engine.newUrlRequestBuilder(url.toString(),CALLBACKS,this)
                    .setHttpMethod("POST").setCacheDisabled(true);
                for (String name : new String[]{"Content-Type","Accept","Authorization"}) {
                    String value = getRequestProperty(name);
                    if (value!=null) builder.addHeader(name,value);
                }
                request = builder.setUploadDataProvider(provider,CALLBACKS).build();
                connected = true;
                request.start();
            } catch (RuntimeException | LinkageError problem) {
                throw new MealEstimator.TransferFailure("系统网络引擎启动失败（ENGINE_START），可切换到兼容方式。");
            }
        }
    }

    @Override public void awaitUpload(int timeoutMs) throws IOException {
        connect();
        synchronized (gate) {
            long limit = deadline(timeoutMs);
            while (pending == null && response == null && !done) {
                checkOpen();
                try { await(limit); }
                catch (SocketTimeoutException expired) {
                    throw new MealEstimator.TransferFailure("系统未开始读取上传数据（CONNECT_TIMEOUT）。");
                }
            }
            checkOpen();
            if (response!=null || done) throw new ProtocolException("Early response");
        }
    }

    private final UploadDataProvider provider = new UploadDataProvider() {
        @Override public long getLength() { return size; }
        @Override public void rewind(UploadDataSink sink) {
            // Never authorize an implicit replay of a potentially accepted POST.
            rewindRequested = true;
            sink.onRewindError(new ProtocolException("Upload cannot be replayed"));
        }
        @Override public void read(UploadDataSink sink, ByteBuffer destination) {
            synchronized (gate) {
                if (!closed && !done && response == null && pending == null &&
                        supplied < size && destination.hasRemaining()) {
                    pending = sink;
                    target = destination;
                    gate.notifyAll();
                    return;
                }
            }
            sink.onReadError(new IOException("Upload no longer active"));
        }
    };

    private void checkOpen() throws IOException {
        if (closed) throw new InterruptedIOException("Upload cancelled");
        if (error != null) throw error;
    }

    private static long deadline(int timeoutMs) {
        return System.nanoTime()+TimeUnit.MILLISECONDS.toNanos(timeoutMs>0 ? timeoutMs : 180000);
    }
    private void await(long limit) throws IOException {
        long left = limit-System.nanoTime();
        if (left<=0) throw new SocketTimeoutException("Timed out");
        try { TimeUnit.NANOSECONDS.timedWait(gate,left); }
        catch (InterruptedException stopped) {
            Thread.currentThread().interrupt();
            throw new InterruptedIOException("Interrupted");
        }
    }

    private final OutputStream upload = new OutputStream() {
        @Override public void write(int value) throws IOException { write(new byte[]{(byte)value},0,1); }
        @Override public void write(byte[] b,int off,int len) throws IOException {
            if (off<0 || len<0 || off>b.length-len) throw new IndexOutOfBoundsException();
            connect();
            while (len>0) {
                UploadDataSink sink;
                synchronized (gate) {
                    if (len>size-supplied) throw new ProtocolException("Excess request bytes");
                    // External cancellation and the estimator's upload watchdog
                    // also wake this wait, independently of network callbacks.
                    long limit = deadline(getReadTimeout());
                    while (pending==null && response==null && !done) {
                        checkOpen();
                        await(limit);
                    }
                    checkOpen();
                    if (response!=null || done) throw new ProtocolException("Early response");
                    int count = Math.min(len,target.remaining());
                    target.put(b,off,count);
                    off += count;
                    len -= count;
                    supplied += count;
                    // Keep filling Android's buffer across small JSON fragments
                    // and 8 KiB producer writes. Never wait for a second buffer
                    // while holding a full buffer or the last byte.
                    if (target.hasRemaining() && supplied < size) continue;
                    sink = pending;
                    pending = null;
                    target = null;
                }
                // For a fixed-length request finalChunk is always false. Android
                // derives end-of-upload from the declared length.
                try { sink.onReadSucceeded(false); }
                catch (RuntimeException stopped) {
                    synchronized (gate) { checkOpen(); }
                    throw new MealEstimator.TransferFailure("系统停止接收上传数据（UPLOAD_SINK）。");
                }
            }
        }
        @Override public void close() throws IOException {
            synchronized (gate) {
                if (supplied!=size && response==null) throw new ProtocolException("Short upload");
            }
        }
    };

    @Override public OutputStream getOutputStream() throws IOException {
        synchronized (gate) { checkOpen(); return upload; }
    }
    @Override public int getResponseCode() throws IOException {
        synchronized (gate) {
            long limit = deadline(getReadTimeout());
            while (response==null) {
                checkOpen();
                if (done) throw new EOFException();
                await(limit);
            }
            return knownStatus();
        }
    }

    private final InputStream body = new InputStream() {
        @Override public int read() throws IOException {
            byte[] one = new byte[1];
            return read(one,0,1)<0 ? -1 : one[0]&255;
        }
        @Override public int read(byte[] b,int off,int len) throws IOException {
            if (off<0 || len<0 || off>b.length-len) throw new IndexOutOfBoundsException();
            if (len==0) return 0;
            synchronized (gate) {
                long limit = deadline(knownStatus()>=300 ? 5000 : getReadTimeout());
                for (;;) {
                    checkOpen();
                    if (!reading && download.hasRemaining()) {
                        int n = Math.min(len,download.remaining());
                        download.get(b,off,n);
                        return n;
                    }
                    if (done) return -1;
                    if (!reading) {
                        download.clear();
                        reading = true;
                        try { request.read(download); }
                        catch (RuntimeException stopped) { throw new IOException("Read stopped",stopped); }
                    }
                    if (reading && !done) await(limit);
                }
            }
        }
    };
    @Override public InputStream getInputStream() throws IOException {
        if (getResponseCode()>=300) throw new FileNotFoundException("Error status");
        return body;
    }
    @Override public InputStream getErrorStream() { return knownStatus()>=400 ? body : null; }

    @Override public void onResponseStarted(UrlRequest ignored, UrlResponseInfo info) {
        synchronized (gate) {
            if (closed || done || response != null) return;
            try { response = new Reply(info); }
            catch (RuntimeException | ProtocolException invalid) {
                finish(new MealEstimator.TransferFailure("无法读取服务响应头（BAD_HEADERS）。"));
                return;
            }
            gate.notifyAll();
        }
    }
    @Override public void onRedirectReceived(UrlRequest ignored, UrlResponseInfo info, String location) {
        // Never forward credentials, photos, or the body to a redirected URL.
        onResponseStarted(ignored,info);
        ignored.cancel();
    }
    @Override public void onReadCompleted(UrlRequest ignored, UrlResponseInfo info, ByteBuffer buffer) {
        synchronized (gate) {
            if (closed) return;
            buffer.flip();
            reading = false;
            gate.notifyAll();
        }
    }
    @Override public void onSucceeded(UrlRequest ignored, UrlResponseInfo info) { finish(null); }
    @Override public void onCanceled(UrlRequest ignored, UrlResponseInfo info) {
        finish(new MealEstimator.TransferFailure("系统取消了连接（ENGINE_CANCELLED）。"));
    }
    @Override public void onFailed(UrlRequest ignored, UrlResponseInfo info, HttpException failure) {
        String reason;
        try { reason = networkFailure(failure); }
        catch (RuntimeException unavailable) { reason = "系统连接中断（ENGINE_ERROR）。"; }
        finish(new MealEstimator.TransferFailure(reason));
    }
    private String networkFailure(HttpException failure) {
        if (failure instanceof NetworkException) {
            switch (((NetworkException)failure).getErrorCode()) {
                case NetworkException.ERROR_CONNECTION_TIMED_OUT: return "建立连接超时（CONNECT_TIMEOUT）。";
                case NetworkException.ERROR_TIMED_OUT: return "网络传输超时（TIMEOUT）。";
                case NetworkException.ERROR_HOSTNAME_NOT_RESOLVED: return "无法解析服务地址（DNS）。";
                case NetworkException.ERROR_CONNECTION_RESET: return "连接被重置（RESET）。";
                case NetworkException.ERROR_CONNECTION_CLOSED: return "连接提前关闭（EOF）。";
                case NetworkException.ERROR_CONNECTION_REFUSED: return "连接被拒绝（REFUSED）。";
                case NetworkException.ERROR_ADDRESS_UNREACHABLE: return "无法到达服务地址（UNREACHABLE）。";
                case NetworkException.ERROR_INTERNET_DISCONNECTED: return "网络已断开（OFFLINE）。";
                case NetworkException.ERROR_NETWORK_CHANGED: return "传输中网络发生变化（NETWORK_CHANGED）。";
                default: break;
            }
        }
        if (rewindRequested) return "连接要求重发，食记已阻止自动重发（REWIND）。";
        if (failure instanceof CallbackException) return "系统传输回调失败（ENGINE_CALLBACK）。";
        // Android can group protocol and TLS errors under ERROR_OTHER. Only
        // classify fixed codes. Never expose exception text, URLs or headers.
        String message = failure == null ? "" : String.valueOf(failure.getMessage());
        if (message.contains("ERR_SSL_") || message.contains("ERR_CERT_"))
            return "无法建立可信的加密连接（TLS）。";
        if (message.contains("ERR_HTTP2_")) return "HTTP/2 传输中断（HTTP2）。";
        if (message.contains("ERR_TUNNEL_CONNECTION_FAILED") || message.contains("ERR_PROXY_CONNECTION_FAILED"))
            return "无法连接网络代理（PROXY）。";
        if (message.contains("ERR_EMPTY_RESPONSE")) return "连接关闭时未收到响应（EMPTY_RESPONSE）。";
        return "系统网络引擎未提供具体中断原因（ENGINE_ERROR）。";
    }
    private void finish(IOException failure) {
        synchronized (gate) {
            if (closed || done) return;
            error = failure;
            done = true;
            gate.notifyAll();
        }
    }

    @Override public void disconnect() {
        UrlRequest active;
        UploadDataSink sink;
        synchronized (gate) {
            if (closed) return;
            closed = true;
            active = request;
            sink = pending;
            pending = null;
            target = null;
            gate.notifyAll();
        }
        if (active!=null) {
            try { active.cancel(); } catch (RuntimeException ignored) { }
        }
        if (sink!=null) {
            try { sink.onReadError(new InterruptedIOException("Request closed")); }
            catch (RuntimeException ignored) { }
        }
    }
}
