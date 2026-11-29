package cn.shiji.journal;

import java.io.*;
import java.net.*;
import java.nio.charset.StandardCharsets;
import java.util.*;
import java.util.concurrent.*;
import javax.net.ssl.*;

/** Small HTTP/1.1 transport for WebDAV methods not supported by HttpURLConnection
 * on every Android release. Each request owns its TLS connection, and redirects,
 * ambiguous framing and response encodings are deliberately not followed. */
final class BackupHttp {
    private static final int TIMEOUT = 20000;
    private static final int HEADER_LIMIT = 65536;
    private static final ScheduledExecutorService DEADLINES=Executors.newSingleThreadScheduledExecutor(task->{
        Thread t=new Thread(task,"shiji-backup-network-deadline"); t.setDaemon(true); return t;
    });

    static final class Response {
        final int status;
        final Map<String,String> headers;
        final byte[] body;
        Response(int status, Map<String,String> headers, byte[] body) {
            this.status=status; this.headers=headers; this.body=body;
        }
        String header(String name) { return headers.get(name.toLowerCase(Locale.ROOT)); }
    }

    static Response request(URI uri, String method, String user, String password,
                            Map<String,String> headers, byte[] body, int maxBytes) throws IOException {
        if (!"https".equalsIgnoreCase(uri.getScheme()) || uri.getHost() == null ||
                uri.getPort() == 0 || uri.getPort() > 65535 || uri.getRawUserInfo() != null ||
                uri.getRawFragment() != null || uri.getRawQuery() != null ||
                !Arrays.asList("GET", "PUT", "DELETE", "MKCOL", "PROPFIND").contains(method))
            throw new IOException("WebDAV 请求地址无效。");
        final String host=uri.getHost();
        final int port=uri.getPort()<0?443:uri.getPort();
        final String requestPath=uri.getRawPath().isEmpty()?"/":uri.getRawPath();
        if (!requestPath.startsWith("/") || !ascii(requestPath)) throw new IOException("WebDAV 请求路径无效。");
        StringBuilder request=new StringBuilder(method+" "+requestPath+" HTTP/1.1\r\n");
        request.append("Host: ").append(host).append(port==443?"":":"+port).append("\r\n");
        request.append("User-Agent: Shiji-Android-Backup/1.0\r\nConnection: close\r\nAccept-Encoding: identity\r\n");
        if (!user.isEmpty() || !password.isEmpty())
            request.append("Authorization: Basic ").append(Base64.getEncoder().encodeToString(
                    (user+":"+password).getBytes(StandardCharsets.UTF_8))).append("\r\n");
        for (Map.Entry<String,String> h: headers.entrySet()) {
            String k=h.getKey(), v=h.getValue();
            if (!k.matches("[A-Za-z0-9-]+") || v==null || !ascii(v) ||
                    !Arrays.asList("Depth","Content-Type","If-Match","If-None-Match").contains(k))
                throw new IOException("WebDAV 请求头无效。");
            request.append(k).append(": ").append(v).append("\r\n");
        }
        if (body!=null || "MKCOL".equals(method)) request.append("Content-Length: ").append(body==null?0:body.length).append("\r\n");
        request.append("\r\n");

        try (Socket raw=new Socket()) {
            // SO_TIMEOUT limits a stalled read but not a stalled write or a
            // peer trickling bytes. Bound each entire request as well.
            ScheduledFuture<?> deadline=DEADLINES.schedule(()->{
                try { raw.close(); }catch(IOException ignored){}
            },90,TimeUnit.SECONDS);
            try {
            raw.connect(new InetSocketAddress(host,port), TIMEOUT);
            raw.setSoTimeout(TIMEOUT);
            try (SSLSocket ssl=(SSLSocket)((SSLSocketFactory)SSLSocketFactory.getDefault()).createSocket(raw,host,port,true)) {
                ssl.setSoTimeout(TIMEOUT);
                SSLParameters params=ssl.getSSLParameters();
                params.setEndpointIdentificationAlgorithm("HTTPS");
                ArrayList<String> secure=new ArrayList<>();
                for(String protocol:ssl.getSupportedProtocols())
                    if("TLSv1.2".equals(protocol)||"TLSv1.3".equals(protocol))secure.add(protocol);
                if(secure.isEmpty())throw new SSLException("No modern TLS protocol");
                params.setProtocols(secure.toArray(new String[0]));
                ssl.setSSLParameters(params);
                ssl.startHandshake(); // default trust manager and HTTPS endpoint verification
                try (OutputStream out=ssl.getOutputStream(); InputStream in=new BufferedInputStream(ssl.getInputStream())) {
                    out.write(request.toString().getBytes(StandardCharsets.US_ASCII));
                    if (body!=null) out.write(body);
                    out.flush();
                    return response(in,maxBytes);
                }
            }
            } finally { deadline.cancel(false); }
        }
    }

    private static boolean ascii(String v) {
        for (int i=0;i<v.length();i++) if (v.charAt(i)<32 || v.charAt(i)>126) return false;
        return true;
    }

    static Response response(InputStream stream, int maxBytes) throws IOException {
        InputStream in=stream;
        for (int interim=0;interim<5;interim++) {
            int[] budget={HEADER_LIMIT};
            String statusLine=line(in,budget);
            if (!statusLine.matches("HTTP/1\\.[01] [1-5][0-9]{2}(?: .*)?"))
                throw new IOException("WebDAV 返回无效 HTTP 状态。");
            int status=Integer.parseInt(statusLine.substring(9,12));
            Map<String,String> headers=readHeaders(in,budget);
            if (status>=100 && status<200) {
                if (status==101) throw new IOException("不支持 WebDAV 协议切换。");
                continue;
            }
            // Error responses and redirects are not consumed; no server HTML or URL
            // can reach the JavaScript bridge.
            if ((status>=300 && status!=304) || status==204 || status==304) return new Response(status,headers,new byte[0]);
            String enc=headers.get("content-encoding");
            if (enc!=null && !enc.equalsIgnoreCase("identity"))
                throw new IOException("服务器改变了响应编码，无法验证备份文件。");
            String te=headers.get("transfer-encoding"), cl=headers.get("content-length");
            if (te!=null && cl!=null) throw new IOException("WebDAV 响应长度冲突。");
            byte[] body;
            if (te!=null) {
                if (!te.equalsIgnoreCase("chunked")) throw new IOException("WebDAV 分块编码不受支持。");
                body=chunks(in,maxBytes);
            } else if (cl!=null) {
                long length;
                try {
                    if (!cl.matches("[0-9]+")) throw new NumberFormatException();
                    length=Long.parseLong(cl);
                } catch (NumberFormatException e) { throw new IOException("WebDAV 文件长度无效。"); }
                if (length<0 || length>maxBytes) throw new IOException("WebDAV 响应超出大小限制。");
                ByteArrayOutputStream buffer=new ByteArrayOutputStream((int)Math.min(length,8192));
                exact(in,buffer,(int)length);
                body=buffer.toByteArray();
            } else {
                ByteArrayOutputStream buffer=new ByteArrayOutputStream();
                byte[] bytes=new byte[8192];
                for (int n;(n=in.read(bytes))!=-1;) {
                    if (n>maxBytes-buffer.size()) throw new IOException("WebDAV 响应超出大小限制。");
                    buffer.write(bytes,0,n);
                }
                body=buffer.toByteArray();
            }
            return new Response(status,headers,body);
        }
        throw new IOException("WebDAV 返回过多中间响应。");
    }

    private static Map<String,String> readHeaders(InputStream in,int[] budget) throws IOException {
        Map<String,String> headers=new LinkedHashMap<>();
        for (;;) {
            String header=line(in,budget);
            if (header.isEmpty()) return headers;
            int colon=header.indexOf(':');
            if (colon<=0) throw new IOException("WebDAV 响应头无效。");
            String name=header.substring(0,colon).toLowerCase(Locale.ROOT);
            if (!name.matches("[a-z0-9!#$%&'*+.^_`|~-]+")) throw new IOException("WebDAV 响应头无效。");
            String value=header.substring(colon+1).trim();
            if (headers.containsKey(name)) {
                if ("content-length".equals(name) || "transfer-encoding".equals(name) || "etag".equals(name))
                    throw new IOException("WebDAV 响应头重复。");
                value=headers.get(name)+", "+value;
            }
            headers.put(name,value);
        }
    }

    private static byte[] chunks(InputStream in,int maxBytes) throws IOException {
        ByteArrayOutputStream out=new ByteArrayOutputStream();
        for (int count=0;count<=100000;count++) {
            String s=line(in,new int[]{4096});
            String len=s.split(";",2)[0].trim();
            long n;
            try {
                if (!len.matches("[0-9A-Fa-f]+")) throw new NumberFormatException();
                n=Long.parseLong(len,16);
            } catch (NumberFormatException e) { throw new IOException("WebDAV 分块长度无效。"); }
            if (n<0 || n>maxBytes-out.size()) throw new IOException("WebDAV 响应超出大小限制。");
            if (n==0) { readHeaders(in,new int[]{HEADER_LIMIT}); return out.toByteArray(); }
            exact(in,out,(int)n);
            if (in.read()!=13 || in.read()!=10) throw new IOException("WebDAV 分块不完整。");
        }
        throw new IOException("WebDAV 返回过多数据分块。");
    }

    private static void exact(InputStream in,ByteArrayOutputStream out,int length) throws IOException {
        byte[] buffer=new byte[Math.min(Math.max(length,1),8192)];
        int remain=length;
        while (remain>0) {
            int got=in.read(buffer,0,Math.min(remain,buffer.length));
            if (got<0) throw new EOFException("WebDAV 响应未完成。");
            out.write(buffer,0,got); remain-=got;
        }
    }

    private static String line(InputStream in,int[] budget) throws IOException {
        ByteArrayOutputStream out=new ByteArrayOutputStream();
        while (budget[0]-->0) {
            int b=in.read();
            if (b<0) throw new EOFException("WebDAV 响应未完成。");
            if (b==13) {
                budget[0]--;
                if (in.read()!=10) throw new IOException("WebDAV 响应格式无效。");
                return out.toString(StandardCharsets.ISO_8859_1.name());
            }
            if (b<32 && b!=9 || b==127) throw new IOException("WebDAV 响应格式无效。");
            out.write(b);
        }
        throw new IOException("WebDAV 响应头过大。");
    }
}
