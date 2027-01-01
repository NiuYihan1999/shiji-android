package cn.shiji.journal;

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
    private volatile UrlResponseInfo response;
    private IOException error;
    private long supplied;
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

    @Override public boolean usingProxy() { return false; } // Routing is owned by Android.
    @Override public int knownStatus() {
        UrlResponseInfo info = response;
        return info == null ? -1 : info.getHttpStatusCode();
    }
    @Override public String protocol() {
        UrlResponseInfo info = response;
        if (info == null) return "";
        String p = info.getNegotiatedProtocol();
        return "h2".equals(p) || "http/1.1".equals(p) ? p : "";
    }
    @Override public String getHeaderField(String name) {
        UrlResponseInfo info = response;
        if (info != null && name != null && info.getHeaders()!=null)
            for (Map.Entry<String,String> entry : info.getHeaders().getAsList())
                if (name.equalsIgnoreCase(entry.getKey())) return entry.getValue();
        return null;
    }

    // Start on first write, after the original durable dispatch checkpoint.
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
                throw new IOException("系统上传连接启动失败，请切换到兼容方式。",problem);
            }
        }
    }

    private final UploadDataProvider provider = new UploadDataProvider() {
        @Override public long getLength() { return size; }
        @Override public void rewind(UploadDataSink sink) {
            // Never authorize an implicit replay of a potentially accepted POST.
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
                    sink = pending;
                    pending = null;
                    target = null;
                }
                // For a fixed-length request finalChunk is always false. Android
                // derives end-of-upload from the declared length.
                try { sink.onReadSucceeded(false); }
                catch (RuntimeException stopped) { throw new IOException("Upload stopped",stopped); }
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
            if (closed) return;
            response = info;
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
    @Override public void onSucceeded(UrlRequest ignored, UrlResponseInfo info) { finish(info,null); }
    @Override public void onCanceled(UrlRequest ignored, UrlResponseInfo info) {
        finish(info,new InterruptedIOException("Request cancelled"));
    }
    @Override public void onFailed(UrlRequest ignored, UrlResponseInfo info, HttpException failure) {
        IOException reason = failure;
        if (failure instanceof NetworkException) {
            switch (((NetworkException)failure).getErrorCode()) {
                case NetworkException.ERROR_CONNECTION_TIMED_OUT:
                case NetworkException.ERROR_TIMED_OUT: reason = new SocketTimeoutException(); break;
                case NetworkException.ERROR_HOSTNAME_NOT_RESOLVED: reason = new UnknownHostException(); break;
                case NetworkException.ERROR_CONNECTION_RESET: reason = new SocketException("Connection reset"); break;
                case NetworkException.ERROR_CONNECTION_CLOSED: reason = new EOFException(); break;
                case NetworkException.ERROR_INTERNET_DISCONNECTED:
                case NetworkException.ERROR_NETWORK_CHANGED: reason = new SocketException(); break;
                default: break;
            }
        }
        finish(info,reason);
    }
    private void finish(UrlResponseInfo info,IOException failure) {
        synchronized (gate) {
            if (closed || done) return;
            if (response==null) response=info;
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
