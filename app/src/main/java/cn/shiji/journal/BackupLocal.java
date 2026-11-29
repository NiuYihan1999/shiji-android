package cn.shiji.journal;

import android.util.AtomicFile;
import java.io.*;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.*;

/** Private local history, with atomic writes and CAS checked against the
 * physical byte hash. Calls are serialized by the owning BackupNative. */
final class BackupLocal {
    private final File root;
    BackupLocal(File root) {
        // Android may expose an application directory through the /data/user/0
        // alias. Resolve that trusted parent once, then reject symlink escapes
        // within the managed history tree.
        File resolved;
        try { resolved=root.getCanonicalFile(); }
        catch(IOException e){ resolved=root.getAbsoluteFile(); }
        this.root=resolved;
    }

    private File path(String name)throws Exception {
        BackupDav.managedPath(name);
        File base=root.getAbsoluteFile();
        if (!base.equals(base.getCanonicalFile())) throw new BackupDav.Failure("本机备份目录不可用。",409);
        File f=name.isEmpty()?base:new File(base,name);
        if (!f.getAbsoluteFile().equals(f.getCanonicalFile()) ||
                !(f.equals(base) || f.getPath().startsWith(base.getPath()+File.separator)))
            throw new BackupDav.Failure("本机备份路径越界。",400);
        return f;
    }
    private File file(String name) throws Exception {
        if (name.isEmpty() || name.endsWith(".new") || name.endsWith(".bak"))
            throw new BackupDav.Failure("本机备份文件路径无效。",400);
        File f=path(name);
        if (f.isDirectory()) throw new BackupDav.Failure("本机备份文件路径是目录。",409);
        return f;
    }
    void mkdir(String name)throws Exception {
        File f=path(name);
        if (!f.isDirectory() && !f.mkdirs() && !f.isDirectory())
            throw new BackupDav.Failure("无法创建本机备份目录，请检查存储空间。",507);
        path(name);
    }
    byte[] get(String name)throws Exception {
        File f=file(name);
        try(InputStream in=new AtomicFile(f).openRead()) { return read(in,BackupDav.MAX_FILE); }
        catch(FileNotFoundException e) {
            if (!f.exists() && !new File(f.getPath()+".bak").exists())
                throw new BackupDav.Failure("本机备份文件不存在。",404);
            throw new BackupDav.Failure("无法读取本机备份文件。",409);
        }
    }
    byte[] put(String name,byte[] bytes,String ifMatch,String ifNoneMatch)throws Exception {
        if (bytes.length>BackupDav.MAX_FILE) throw new BackupDav.Failure("备份文件超出大小限制。",413);
        File f=file(name);
        if (!ifMatch.isEmpty() && !ifNoneMatch.isEmpty()) throw new BackupDav.Failure("不能同时提供两种写入条件。",400);
        if (!ifMatch.isEmpty() || !ifNoneMatch.isEmpty()) {
            String existing=null;
            try { existing=etag(get(name)); }
            catch(BackupDav.Failure e) { if(e.status!=404) throw e; }
            if (!ifMatch.isEmpty()) {
                BackupDav.checkedTag(ifMatch,false);
                if (existing==null || !"*".equals(ifMatch)&&!ifMatch.equals(existing))
                    throw new BackupDav.Failure("本机备份文件版本已改变。",412);
            }
            if (!ifNoneMatch.isEmpty()) {
                BackupDav.checkedTag(ifNoneMatch,true);
                if (existing!=null && matches(ifNoneMatch,existing))
                    throw new BackupDav.Failure("本机备份文件已经存在。",412);
            }
        }
        int slash=name.lastIndexOf('/');
        mkdir(slash<0?"":name.substring(0,slash));
        AtomicFile atomic=new AtomicFile(f);
        FileOutputStream stream=null;
        try {
            stream=atomic.startWrite();
            stream.write(bytes);
            stream.getFD().sync();
            atomic.finishWrite(stream);
            stream=null;
        } catch(IOException e) {
            if (stream!=null) atomic.failWrite(stream);
            throw new BackupDav.Failure("无法持久保存本机备份，请检查存储空间。",507);
        }
        byte[] saved=get(name);
        if (!MessageDigest.isEqual(bytes,saved)) throw new BackupDav.Failure("本机备份写入校验失败。",409);
        return saved;
    }
    void remove(String name,String ifMatch)throws Exception {
        File f=file(name);
        if (!ifMatch.isEmpty()) {
            String existing;
            try { existing=etag(get(name)); }
            catch(BackupDav.Failure e) { if(e.status==404)return; throw e; }
            BackupDav.checkedTag(ifMatch,false);
            if (!matches(ifMatch,existing)) throw new BackupDav.Failure("本机备份文件版本已改变。",412);
        }
        AtomicFile atomic=new AtomicFile(f);
        atomic.delete();
        if (f.exists() || new File(f.getPath()+".bak").exists() || new File(f.getPath()+".new").exists())
            throw new BackupDav.Failure("无法确认本机备份文件已删除。",409);
    }
    List<BackupDav.Entry> list(String name)throws Exception {
        File dir=path(name);
        if (name.isEmpty()) mkdir("");
        if (!dir.exists()) throw new BackupDav.Failure("本机备份目录不存在。",404);
        if (!dir.isDirectory()) throw new BackupDav.Failure("本机备份路径不是目录。",409);
        File[] entries=dir.listFiles();
        if (entries==null) throw new BackupDav.Failure("无法读取完整的本机备份目录。",409);
        ArrayList<BackupDav.Entry> result=new ArrayList<>();
        HashSet<String> names=new HashSet<>();
        for (File f:entries) {
            String child=f.getName();
            if (child.endsWith(".new")) continue; // interrupted AtomicFile write, not committed
            if (child.endsWith(".bak")) child=child.substring(0,child.length()-4);
            if (!names.add(child)) continue;
            File actual=path(name.isEmpty()?child:name+"/"+child);
            if (!actual.exists() && new File(actual.getPath()+".bak").isFile()) {
                // Recover prior committed AtomicFile on old Android versions.
                try(InputStream ignored=new AtomicFile(actual).openRead()) { }
            }
            if (!actual.isFile() && !actual.isDirectory()) throw new BackupDav.Failure("本机备份目录包含异常条目。",409);
            // A listing is metadata-only: don't read large files just for ETags.
            result.add(new BackupDav.Entry(child,actual.isDirectory(),"",actual.isFile()?actual.length():-1));
        }
        return result;
    }
    static boolean matches(String condition,String tag) {
        return "*".equals(condition) || condition.equals(tag) ||
                condition.startsWith("W/") && condition.substring(2).equals(tag);
    }
    static String etag(byte[] bytes)throws Exception { return "\""+sha256(bytes)+"\""; }
    static String sha256(byte[] bytes)throws Exception {
        byte[] digest=MessageDigest.getInstance("SHA-256").digest(bytes);
        StringBuilder out=new StringBuilder(64);
        for(byte b:digest) { int n=b&255;out.append(Character.forDigit(n>>>4,16)).append(Character.forDigit(n&15,16)); }
        return out.toString();
    }
    static byte[] read(InputStream in,int cap)throws IOException {
        ByteArrayOutputStream out=new ByteArrayOutputStream();
        byte[] buffer=new byte[8192];
        for(int n;(n=in.read(buffer))!=-1;) {
            if(n>cap-out.size()) throw new BackupDav.Failure("备份文件超出大小限制。",413);
            out.write(buffer,0,n);
        }
        return out.toByteArray();
    }
}
