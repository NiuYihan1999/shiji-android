package cn.shiji.journal;

import java.io.*;
import java.net.*;
import java.nio.ByteBuffer;
import java.nio.charset.*;
import java.security.MessageDigest;
import java.util.*;
import javax.xml.parsers.DocumentBuilder;
import javax.xml.parsers.DocumentBuilderFactory;
import org.w3c.dom.*;
import org.xml.sax.InputSource;
import org.xml.sax.SAXException;

/** Confined WebDAV operations. Server responses are never accepted as new
 * credentials, request URLs, JavaScript or filesystem paths. */
final class BackupDav {
    static final int MAX_FILE=64*1024*1024, MAX_XML=8*1024*1024;
    static final String MANAGED="ShijiBackup";
    static final String NUTSTORE="https://dav.jianguoyun.com/dav/";
    static final String PAN123="https://webdav.123pan.cn/webdav/";
    private static final byte[] PROPS=("<?xml version=\"1.0\" encoding=\"UTF-8\"?>"+
            "<d:propfind xmlns:d=\"DAV:\"><d:prop><d:resourcetype/><d:getetag/><d:getcontentlength/></d:prop></d:propfind>")
            .getBytes(StandardCharsets.UTF_8);

    static final class Failure extends IOException {
        final int status;
        Failure(String message,int status) { super(message); this.status=status; }
    }
    static final class Entry {
        final String name,etag;
        final boolean directory;
        final long size;
        Entry(String name,boolean directory,String etag,long size) {
            this.name=name; this.directory=directory; this.etag=etag; this.size=size;
        }
    }
    static final class Listing {
        final Entry self;
        final List<Entry> children;
        Listing(Entry self,List<Entry> children) { this.self=self; this.children=children; }
    }
    private final URI base,root;
    private final String parent,provider,user,password;

    BackupDav(String provider,String endpoint,String parent,String user,String password) throws Exception {
        if ("nutstore".equals(provider)) endpoint=NUTSTORE;
        else if ("123pan".equals(provider)) endpoint=PAN123;
        else if (!"webdav".equals(provider)) throw new Failure("不支持此网盘。",400);
        this.provider=provider;
        this.user=user;
        this.password=password;
        if (user.length()>512 || password.length()>4096 || user.contains(":") || !noControls(user) ||
                !noControls(password)) throw new Failure("账号或应用密码格式无效。",400);
        this.base=endpoint(endpoint);
        this.parent=parent(parent);
        this.root=append(base,(this.parent.isEmpty()?"":this.parent+"/")+MANAGED,true);
    }

    String endpoint() { return base.toASCIIString(); }
    String parent() { return parent; }

    private static boolean noControls(String text) {
        for (int i=0;i<text.length();i++) if (Character.isISOControl(text.charAt(i))) return false;
        return true;
    }
    private static String cleanSegment(String part) throws Failure {
        if (part.isEmpty() || ".".equals(part) || "..".equals(part) || part.contains("/") || part.contains("\\") ||
                part.contains("%") || part.contains("?") || part.contains("#") || part.contains("\uFFFD") ||
                !noControls(part) || part.length()>255)
            throw new Failure("目录地址包含不支持的路径。",400);
        return part;
    }
    private static String parent(String p) throws Failure {
        // Input is a human-readable relative directory, not a URL.
        if (p.length()>2048 || p.startsWith("/")) throw new Failure("备份父目录必须是相对目录。",400);
        if (p.endsWith("/")) p=p.substring(0,p.length()-1);
        if (!p.isEmpty()) for (String part:p.split("/",-1)) cleanSegment(part);
        return p;
    }
    static URI endpoint(String input) throws Exception {
        URI uri;
        try { uri=new URI(input.trim()); }
        catch (URISyntaxException e) { throw new Failure("请输入有效的 HTTPS WebDAV 服务地址。",400); }
        if (!"https".equalsIgnoreCase(uri.getScheme()) || uri.getHost()==null || uri.getRawUserInfo()!=null ||
                uri.getRawQuery()!=null || uri.getRawFragment()!=null || uri.getPort()==0 || uri.getPort()>65535 ||
                input.length()>2048) throw new Failure("仅可使用不含账号、查询参数或片段的 HTTPS WebDAV 地址。",400);
        String path=decodedPath(uri);
        if (!path.endsWith("/")) path+="/";
        return new URI("https",null,uri.getHost().toLowerCase(Locale.ROOT),uri.getPort()==443?-1:uri.getPort(),path,null,null);
    }
    private static String decodedPath(URI uri) throws Failure {
        String raw=uri.getRawPath();
        if (raw==null || raw.isEmpty()) raw="/";
        if (!raw.startsWith("/") || raw.matches("(?is).*%(2f|5c|25).*"))
            throw new Failure("目录路径包含歧义编码。",400);
        String path=uri.getPath();
        if (path==null || path.isEmpty()) path="/";
        if ("/".equals(path)) return path;
        String rest=path.substring(1);
        if (rest.endsWith("/")) rest=rest.substring(0,rest.length()-1);
        for (String part:rest.split("/",-1)) cleanSegment(part);
        return path;
    }
    static String managedPath(String path) throws Failure {
        if (path==null || path.length()>2048) throw new Failure("备份文件路径无效。",400);
        if (!path.isEmpty()) for (String part:path.split("/",-1))
            if (!part.matches("[A-Za-z0-9_-][A-Za-z0-9_.-]{0,239}")) throw new Failure("备份文件路径无效。",400);
        return path;
    }
    private static URI append(URI dir,String path,boolean collection) throws Exception {
        String p=dir.getPath();
        if (!p.endsWith("/")) p+="/";
        p+=path;
        if (collection && !p.endsWith("/")) p+="/";
        return new URI("https",null,dir.getHost(),dir.getPort(),p,null,null);
    }
    private URI path(String path,boolean directory) throws Exception {
        managedPath(path);
        return append(root,path,directory);
    }
    private BackupHttp.Response call(URI uri,String method,Map<String,String> headers,byte[] body,int limit)throws Exception {
        // URI is constructed exclusively from provider settings and managed path,
        // never from an href or Location header.
        return BackupHttp.request(URI.create(uri.toASCIIString()),method,user,password,headers,body,limit);
    }
    private static void expect(BackupHttp.Response response,int... accepted)throws Failure {
        for (int code:accepted) if (response.status==code) return;
        int code=response.status;
        String text;
        if (code==304) text="备份内容未变更。";
        else if (code==401 || code==403) text="WebDAV 授权无效或没有文件权限，请检查连接设置。";
        else if (code==404) text="备份文件或目录不存在。";
        else if (code==409) text="备份目录不存在或发生冲突。";
        else if (code==412) text="当前远端版本已改变，请重新读取后再试。";
        else if (code==429 || code==503) text="网盘暂时限流或不可用，请稍后重试。";
        else if (code==507) text="网盘存储空间不足。";
        else if (code>=300 && code<400) text="WebDAV 返回重定向；为保护凭据，食记未跟随。请填写最终 HTTPS 服务地址。";
        else text="WebDAV 操作失败（HTTP "+code+"）。";
        throw new Failure(text,code);
    }
    private static final Map<String,String> NONE=Collections.emptyMap();
    private static Map<String,String> propHeaders(int depth) {
        Map<String,String> h=new LinkedHashMap<>();
        h.put("Depth",String.valueOf(depth)); h.put("Content-Type","application/xml; charset=utf-8"); return h;
    }
    private Listing properties(URI uri,int depth) throws Exception {
        BackupHttp.Response response=call(uri,"PROPFIND",propHeaders(depth),PROPS,MAX_XML);
        expect(response,207);
        if (partial(response.headers)) throw new Failure("网盘目录响应不完整，已暂停备份清理。",409);
        Listing list=parseListing(uri,response.body,depth);
        // Nutstore officially limits a response to 750 entries (including the
        // collection on some implementations). No unverified proprietary page
        // parameters are sent. At the threshold, completeness cannot be proved.
        if (depth==1 && "nutstore".equals(provider) && list.children.size()>=749)
            throw new Failure("坚果云目录达到单次列表上限，不能保证读取完整，已暂停清理。",409);
        return list;
    }
    static boolean partial(Map<String,String> headers) {
        for (Map.Entry<String,String> h:headers.entrySet()) {
            String k=h.getKey().toLowerCase(Locale.ROOT), v=h.getValue().toLowerCase(Locale.ROOT);
            if ("content-range".equals(k) || "x-total-count".equals(k) ||
                ("link".equals(k) && v.matches("(?s).*rel\\s*=\\s*\"?next.*")) ||
                (k.contains("next-page") || k.contains("continuation") || k.contains("truncated") ||
                 k.contains("has-more") || k.contains("pagination")) &&
                    !Arrays.asList("0","false","none","null","").contains(v))
                return true;
        }
        return false;
    }
    List<Entry> list(String p)throws Exception {
        Listing result=properties(path(p,true),1);
        if (!result.self.directory) throw new Failure("要求列出的路径不是目录。",409);
        return result.children;
    }

    private void ensureDir(URI uri)throws Exception {
        try {
            if (!properties(uri,0).self.directory) throw new Failure("备份目录与现有文件冲突。",409);
            return;
        } catch (Failure f) { if (f.status!=404) throw f; }
        BackupHttp.Response response=call(uri,"MKCOL",NONE,null,MAX_XML);
        // Some servers reply 405 to a concurrent successful mkdir. A fresh
        // PROPFIND must prove this path is now a collection.
        expect(response,201,200,204,405);
        if (!properties(uri,0).self.directory) throw new Failure("无法确认备份目录已建立。",409);
    }
    void ensureRoot()throws Exception {
        if (!properties(base,0).self.directory) throw new Failure("WebDAV 服务地址不是目录。",409);
        URI current=base;
        if (!parent.isEmpty()) for (String component:parent.split("/")) {
            current=append(current,component,true); ensureDir(current);
        }
        ensureDir(root);
    }
    void mkdir(String p)throws Exception {
        managedPath(p);
        // Never recreate a missing configured root after setup: the owner may
        // have revoked the folder or removed its history.
        if (!properties(root,0).self.directory) throw new Failure("备份根目录不可用，请重新配置连接。",409);
        URI current=root;
        if (!p.isEmpty()) for (String component:p.split("/")) {
            current=append(current,component,true); ensureDir(current);
        }
    }
    BackupHttp.Response get(String p,String condition)throws Exception {
        if (p.isEmpty()) throw new Failure("备份文件路径为空。",400);
        Map<String,String> headers=new LinkedHashMap<>();
        if (!condition.isEmpty()) headers.put("If-None-Match",checkedTag(condition,true));
        BackupHttp.Response r=call(path(p,false),"GET",headers,null,MAX_FILE);
        expect(r,200);
        return r;
    }

    static String etag(String raw) {
        if (raw==null || raw.length()>1024) return "";
        if (raw.matches("^(?:W/)?\"[!#-~]*\"$")) return raw;
        return "";
    }
    static String checkedTag(String raw,boolean weak)throws Failure {
        if ("*".equals(raw)) return raw;
        String tag=etag(raw);
        if (tag.isEmpty() || !weak && tag.startsWith("W/")) throw new Failure("备份版本标识格式无效。",400);
        return tag;
    }
    private String currentTag(String path)throws Exception {
        try {
            Entry existing=properties(path(path,false),0).self;
            if(existing.directory)throw new Failure("备份文件路径与目录冲突。",409);
            return existing.etag;
        }
        catch (Failure f) { if (f.status==404) return null; throw f; }
    }
    BackupHttp.Response put(String p,byte[] body,String ifMatch,String ifNoneMatch)throws Exception {
        if (p.isEmpty() || body.length>MAX_FILE) throw new Failure("备份文件路径或大小无效。",400);
        if (!ifMatch.isEmpty() && !ifNoneMatch.isEmpty()) throw new Failure("不能同时提供两种写入条件。",400);
        Map<String,String> headers=new LinkedHashMap<>();
        // No strong conditional-write guarantee can be inferred from a
        // server's response code alone. Preflight catches weak implementations;
        // the caller still serializes one writer per device, and GET verifies
        // the exact bytes afterwards.
        if (!ifMatch.isEmpty()) {
            String checked=checkedTag(ifMatch,false);
            String current=currentTag(p);
            if (current==null || !"*".equals(checked) && !checked.equals(current))
                throw new Failure("远端版本已经改变。",412);
            headers.put("If-Match",checked);
        }
        if (!ifNoneMatch.isEmpty()) {
            String checked=checkedTag(ifNoneMatch,true);
            String current=currentTag(p);
            if (current!=null && ("*".equals(checked) || stripWeak(checked).equals(stripWeak(current))))
                throw new Failure("远端文件已经存在。",412);
            headers.put("If-None-Match",checked);
        }
        if(ifMatch.isEmpty() && ifNoneMatch.isEmpty())currentTag(p); // refuse a collection collision
        headers.put("Content-Type",p.endsWith(".gz")?"application/gzip":"application/json; charset=utf-8");
        BackupHttp.Response written=call(path(p,false),"PUT",headers,body,MAX_XML);
        expect(written,200,201,204);
        BackupHttp.Response read=get(p,"");
        if (!MessageDigest.isEqual(body,read.body)) throw new Failure("上传后的文件校验失败。",409);
        String writeTag=etag(written.header("ETag")), readTag=etag(read.header("ETag"));
        if (!writeTag.isEmpty() && !readTag.isEmpty() && !writeTag.equals(readTag))
            throw new Failure("远端版本在上传后发生改变。",409);
        return read;
    }
    private static String stripWeak(String tag) { return tag.startsWith("W/")?tag.substring(2):tag; }

    void remove(String p,String ifMatch)throws Exception {
        if (p.isEmpty()) throw new Failure("不允许删除备份目录。",400);
        Entry entry;
        try { entry=properties(path(p,false),0).self; }
        catch (Failure e) { if (e.status==404) return; throw e; }
        if (entry.directory) throw new Failure("不允许删除整个备份目录。",400);
        Map<String,String> headers=new LinkedHashMap<>();
        if (!ifMatch.isEmpty()) {
            String checked=checkedTag(ifMatch,false);
            if (!"*".equals(checked) && !checked.equals(entry.etag))
                throw new Failure("远端文件版本已改变。",412);
            headers.put("If-Match",checked);
        } else if (!entry.etag.isEmpty() && !entry.etag.startsWith("W/")) {
            headers.put("If-Match",entry.etag);
        }
        BackupHttp.Response removed=call(path(p,false),"DELETE",headers,null,MAX_XML);
        expect(removed,200,202,204,404);
        try { properties(path(p,false),0); }
        catch(Failure e) { if(e.status==404) return; throw e; }
        throw new Failure("未能确认远端文件已删除。",409);
    }
    // Used only by the explicit user's setup/test action, not background work.
    void test(boolean createRoot)throws Exception {
        if (createRoot) ensureRoot();
        list(""); // metadata completeness
        String name="test-"+UUID.randomUUID().toString()+".json";
        byte[] bytes=("{\"test\":\""+UUID.randomUUID().toString()+"\"}").getBytes(StandardCharsets.UTF_8);
        boolean written=false;
        try {
            put(name,bytes,"","*"); written=true;
            remove(name,"");
        } catch (Exception err) {
            // A response may have been lost after a successful upload. Never
            // delete any file unless its content uniquely matches this test.
            if (!written) try {
                if (MessageDigest.isEqual(bytes,get(name,"").body)) remove(name,"");
            } catch(Exception ignored) { }
            throw err;
        }
    }

    static Listing parseListing(URI uri,byte[] bytes,int depth)throws Exception {
        // Strict UTF-8 + no DTD prevents external entity and entity-expansion
        // processing, even on Android parsers that lack optional JAXP features.
        String xml;
        try { xml=StandardCharsets.UTF_8.newDecoder().onMalformedInput(CodingErrorAction.REPORT)
                .onUnmappableCharacter(CodingErrorAction.REPORT).decode(ByteBuffer.wrap(bytes)).toString(); }
        catch(CharacterCodingException e) { throw new Failure("WebDAV 目录编码无效。",409); }
        if (xml.contains("<!DOCTYPE") || xml.contains("<!ENTITY") || xml.indexOf('\0')>=0)
            throw new Failure("WebDAV 目录包含不允许的 XML 内容。",409);
        DocumentBuilderFactory factory=DocumentBuilderFactory.newInstance();
        factory.setNamespaceAware(true);
        DocumentBuilder builder=factory.newDocumentBuilder();
        builder.setEntityResolver((publicId,systemId)->{ throw new SAXException("XML external entity prohibited"); });
        builder.setErrorHandler(new org.xml.sax.helpers.DefaultHandler(){
            @Override public void error(org.xml.sax.SAXParseException e)throws SAXException{ throw e; }
            @Override public void fatalError(org.xml.sax.SAXParseException e)throws SAXException{ throw e; }
        });
        Document doc;
        try { doc=builder.parse(new InputSource(new StringReader(xml.startsWith("\uFEFF")?xml.substring(1):xml))); }
        catch(Exception e) { throw new Failure("WebDAV 目录 XML 无效。",409); }
        Element root=doc.getDocumentElement();
        if (!dav(root,"multistatus")) throw new Failure("WebDAV 目录响应格式无效。",409);
        String expected=withoutSlash(decodedPath(uri));
        Entry self=null;
        List<Entry> children=new ArrayList<>();
        Set<String> names=new HashSet<>();
        for (Node node=root.getFirstChild();node!=null;node=node.getNextSibling()) {
            if (!(node instanceof Element)) continue;
            Element response=(Element)node;
            // Unknown top-level elements might be pagination/cursor markers.
            if (!dav(response,"response")) throw new Failure("网盘返回未知目录部分，无法确认列表完整。",409);
            List<Element> hrefs=children(response,"href");
            if (hrefs.size()!=1) throw new Failure("WebDAV 目录链接无效。",409);
            String href=leaf(hrefs.get(0)).trim();
            URI link;
            try { link=new URI(href); }
            catch(URISyntaxException e) { throw new Failure("WebDAV 目录链接无效。",409); }
            if (link.getRawQuery()!=null || link.getRawFragment()!=null || link.getRawUserInfo()!=null ||
                    (link.isAbsolute() ? !"https".equalsIgnoreCase(link.getScheme()) ||
                        !uri.getHost().equalsIgnoreCase(link.getHost()) || effectivePort(uri)!=effectivePort(link)
                      : link.getRawAuthority()!=null || !href.startsWith("/")))
                throw new Failure("网盘目录包含越界链接。",409);
            String decoded=withoutSlash(decodedPath(link));
            boolean isSelf=decoded.equals(expected);
            String name;
            if (isSelf) name="";
            else {
                String prefix=expected.equals("/")?"/":expected+"/";
                if (depth!=1 || !decoded.startsWith(prefix)) throw new Failure("网盘目录包含越界条目。",409);
                name=decoded.substring(prefix.length());
                cleanSegment(name);
            }
            Entry entry=parseEntry(response,name);
            if (!names.add(name)) throw new Failure("WebDAV 目录有重复条目。",409);
            if (isSelf) self=entry; else children.add(entry);
            if (children.size()>30000) throw new Failure("网盘目录过大，无法确认列表完整。",409);
        }
        if (self==null) throw new Failure("网盘未返回完整目录信息。",409);
        return new Listing(self,children);
    }
    private static Entry parseEntry(Element response,String name)throws Exception {
        for (Element status:children(response,"status")) if (status(leaf(status))!=200)
            throw new Failure("网盘目录中的部分条目不可访问。",409);
        Boolean directory=null; String tag=""; long size=-1;
        for (Element propstat:children(response,"propstat")) {
            List<Element> statuses=children(propstat,"status"), props=children(propstat,"prop");
            if (statuses.size()!=1 || props.size()!=1) throw new Failure("网盘条目属性格式无效。",409);
            int code=status(leaf(statuses.get(0)));
            if (code==404) continue; // optional getetag/getcontentlength unavailable
            if (code!=200) throw new Failure("网盘无法读取完整目录属性。",409);
            Element prop=props.get(0);
            for (Element value:children(prop,"resourcetype")) {
                if (directory!=null) throw new Failure("网盘条目类型重复。",409);
                directory=!children(value,"collection").isEmpty();
                // Other resource types are not safe to delete as plain files.
                for(Node c=value.getFirstChild();c!=null;c=c.getNextSibling()) if (c instanceof Element && !dav((Element)c,"collection"))
                    throw new Failure("网盘包含不受支持的资源类型。",409);
            }
            List<Element> etags=children(prop,"getetag");
            if (etags.size()>1) throw new Failure("网盘文件版本标识重复。",409);
            if (etags.size()==1) tag=etag(leaf(etags.get(0)).trim());
            List<Element> lengths=children(prop,"getcontentlength");
            if (lengths.size()>1) throw new Failure("网盘文件大小属性重复。",409);
            if (lengths.size()==1) {
                String value=leaf(lengths.get(0)).trim();
                try { if (value.matches("[0-9]+")) size=Long.parseLong(value); } catch(NumberFormatException ignored) { size=-1; }
            }
        }
        if (directory==null) throw new Failure("网盘未提供条目类型，无法安全处理目录。",409);
        return new Entry(name,directory,tag,size);
    }
    private static int effectivePort(URI u) { return u.getPort()==-1?443:u.getPort(); }
    private static String withoutSlash(String p) { return p.length()>1 && p.endsWith("/")?p.substring(0,p.length()-1):p; }
    private static int status(String line)throws Failure {
        String v=line.trim();
        if (!v.matches("HTTP/1\\.[01] [1-5][0-9]{2}(?: .*)?")) throw new Failure("WebDAV 目录状态格式无效。",409);
        return Integer.parseInt(v.substring(9,12));
    }
    private static boolean dav(Element el,String local) {
        return el!=null && "DAV:".equals(el.getNamespaceURI()) && local.equals(el.getLocalName());
    }
    private static String leaf(Element el)throws Failure {
        StringBuilder value=new StringBuilder();
        for(Node n=el.getFirstChild();n!=null;n=n.getNextSibling()) {
            if(n.getNodeType()==Node.TEXT_NODE || n.getNodeType()==Node.CDATA_SECTION_NODE)
                value.append(n.getNodeValue());
            else if(n.getNodeType()!=Node.COMMENT_NODE)
                throw new Failure("WebDAV 目录属性含不受支持的嵌套内容。",409);
            if(value.length()>8192)throw new Failure("WebDAV 目录属性过长。",409);
        }
        return value.toString();
    }
    private static List<Element> children(Element root,String local) {
        ArrayList<Element> out=new ArrayList<>();
        for(Node n=root.getFirstChild();n!=null;n=n.getNextSibling()) if(n instanceof Element && dav((Element)n,local)) out.add((Element)n);
        return out;
    }
}
