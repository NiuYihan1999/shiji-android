package cn.shiji.journal;

import android.content.Context;
import android.content.SharedPreferences;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import android.util.AtomicFile;
import org.json.JSONArray;
import org.json.JSONObject;
import java.io.*;
import java.nio.charset.StandardCharsets;
import java.security.KeyStore;
import java.security.MessageDigest;
import java.util.*;
import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;

/** Device identity and one encrypted credential file per network target.
 * Credential files are physically separate from the local history root, and
 * can't be addressed by the WebView's file I/O operations. */
final class BackupCredentials {
    private static final String PREFIX="cn.shiji.journal.backup.credentials.v1.";
    private static final int LIMIT=65536;
    private static BackupCredentials singleton;
    private final SharedPreferences prefs;
    private final File directory;

    static final class Target {
        final String id,provider,label,endpoint,parent,user,password;
        Target(String id,String provider,String label,String endpoint,String parent,String user,String password) {
            this.id=id;this.provider=provider;this.label=label;this.endpoint=endpoint;
            this.parent=parent;this.user=user;this.password=password;
        }
        BackupDav dav()throws Exception { return new BackupDav(provider,endpoint,parent,user,password); }
        JSONObject record()throws Exception {
            return new JSONObject().put("provider",provider).put("label",label).put("endpoint",endpoint)
                    .put("parent",parent).put("user",user).put("password",password);
        }
        JSONObject publicRecord()throws Exception {
            return new JSONObject().put("id",id).put("provider",provider).put("label",label);
        }
        boolean sameLocation(Target other) {
            return other!=null && provider.equals(other.provider) && endpoint.equals(other.endpoint) &&
                    parent.equals(other.parent) && user.equals(other.user);
        }
    }
    static synchronized BackupCredentials get(Context context) {
        if(singleton==null) singleton=new BackupCredentials(context);
        return singleton;
    }
    private BackupCredentials(Context context) {
        Context app=context.getApplicationContext();
        prefs=app.getSharedPreferences("shiji-backup-device-v1",Context.MODE_PRIVATE);
        directory=new File(app.getNoBackupFilesDir(),"shiji-backup-credentials-v1");
    }
    static boolean provider(String value) { return Arrays.asList("nutstore","123pan","webdav").contains(value); }
    static String label(String provider) {
        if("nutstore".equals(provider)) return "坚果云";
        if("123pan".equals(provider)) return "123 云盘";
        return "自定义 WebDAV";
    }
    static String targetId(String provider) { return provider+"-"+UUID.randomUUID(); }
    static boolean validId(String id) {
        return id!=null && id.matches("(?:nutstore|123pan|webdav)-[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}");
    }
    static String providerOf(String id)throws Exception {
        if(!validId(id)) throw new BackupDav.Failure("网盘目标不存在。",404);
        return id.substring(0,id.indexOf('-'));
    }
    synchronized String device()throws Exception {
        String id=prefs.getString("device","");
        if(id.matches("device-[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}")) return id;
        id="device-"+UUID.randomUUID();
        if(!prefs.edit().putString("device",id).commit()) throw new BackupDav.Failure("无法保存当前设备的备份身份。",507);
        return id;
    }
    private AtomicFile file(String id)throws Exception {
        if (!validId(id)) throw new BackupDav.Failure("网盘目标不存在。",404);
        return new AtomicFile(new File(directory,id+".bin"));
    }
    private List<String> ids()throws Exception {
        if(!directory.exists()) return Collections.emptyList();
        File[] files=directory.listFiles();
        if(files==null) throw new BackupDav.Failure("无法读取网盘连接设置。",409);
        Set<String> ids=new TreeSet<>();
        for(File file:files) {
            String name=file.getName();
            if(name.endsWith(".bin.bak")) name=name.substring(0,name.length()-4);
            if(name.endsWith(".bin")) {
                String id=name.substring(0,name.length()-4);
                if(validId(id)) ids.add(id);
            }
        }
        return new ArrayList<>(ids);
    }
    synchronized JSONObject config()throws Exception {
        JSONArray targets=new JSONArray().put(new JSONObject().put("id","local").put("provider","local").put("label","本机历史"));
        for(String id:ids()) {
            try { targets.put(load(id).publicRecord()); }
            catch(Exception failure) {
                // A broken key doesn't erase the record or hide the setup entry.
                String provider=providerOf(id);
                targets.put(new JSONObject().put("id",id).put("provider",provider).put("label",label(provider))
                        .put("needsSetup",true));
            }
        }
        return new JSONObject().put("device",device()).put("targets",targets);
    }
    synchronized Target sameTarget(Target value)throws Exception {
        for(String id:ids()) {
            Target existing;
            try { existing=load(id); } catch(Exception ignored) { continue; }
            if(value.sameLocation(existing)) return existing;
        }
        return null;
    }
    synchronized Target load(String id)throws Exception {
        AtomicFile atomic=file(id);
        try {
            byte[] raw;
            try(InputStream in=atomic.openRead()) { raw=BackupLocal.read(in,LIMIT); }
            if(raw.length<29 || raw[0]!=1) throw new IOException();
            Cipher cipher=Cipher.getInstance("AES/GCM/NoPadding");
            cipher.init(Cipher.DECRYPT_MODE,key(id,false),new GCMParameterSpec(128,Arrays.copyOfRange(raw,1,13)));
            cipher.updateAAD((PREFIX+id).getBytes(StandardCharsets.UTF_8));
            JSONObject info=new JSONObject(new String(cipher.doFinal(raw,13,raw.length-13),StandardCharsets.UTF_8));
            String provider=info.getString("provider");
            if(!providerOf(id).equals(provider)) throw new IOException();
            return new Target(id,provider,info.getString("label"),info.getString("endpoint"),
                    info.getString("parent"),info.getString("user"),info.getString("password"));
        } catch(FileNotFoundException e) {
            if(!atomic.getBaseFile().exists()) throw new BackupDav.Failure("网盘连接已移除。",404);
            throw new BackupDav.Failure("无法读取网盘连接，请重新设置。",409);
        } catch(Exception e) { throw new BackupDav.Failure("无法解密保存的网盘连接，请重新设置。",409); }
    }
    synchronized void save(Target target)throws Exception {
        AtomicFile atomic=file(target.id);
        FileOutputStream out=null;
        try {
            if(!directory.isDirectory() && !directory.mkdirs() && !directory.isDirectory()) throw new IOException();
            Cipher cipher=Cipher.getInstance("AES/GCM/NoPadding");
            cipher.init(Cipher.ENCRYPT_MODE,key(target.id,true));
            cipher.updateAAD((PREFIX+target.id).getBytes(StandardCharsets.UTF_8));
            byte[] iv=cipher.getIV(), encrypted=cipher.doFinal(target.record().toString().getBytes(StandardCharsets.UTF_8));
            if(iv.length!=12 || encrypted.length+13>LIMIT)throw new IOException();
            out=atomic.startWrite();
            out.write(1);out.write(iv);out.write(encrypted);out.getFD().sync();
            atomic.finishWrite(out);out=null;
            // AtomicFile can report rename errors only via Android logs.
            byte[] verify;
            try(InputStream in=atomic.openRead()){ verify=BackupLocal.read(in,LIMIT); }
            if(verify.length!=encrypted.length+13 || verify[0]!=1 ||
                    !MessageDigest.isEqual(iv,Arrays.copyOfRange(verify,1,13)) ||
                    !MessageDigest.isEqual(encrypted,Arrays.copyOfRange(verify,13,verify.length))) throw new IOException();
        } catch(Exception e) {
            if(out!=null)atomic.failWrite(out);
            throw new BackupDav.Failure("无法安全保存网盘连接，请检查本机存储。",507);
        }
    }
    synchronized void forget(String id)throws Exception {
        AtomicFile atomic=file(id);
        atomic.delete();
        File base=atomic.getBaseFile();
        if(base.exists() || new File(base.getPath()+".new").exists() || new File(base.getPath()+".bak").exists())
            throw new BackupDav.Failure("无法确认本机网盘连接已移除。",409);
        // The cloud is not touched by disconnect.
        try {
            KeyStore keystore=KeyStore.getInstance("AndroidKeyStore");keystore.load(null);
            keystore.deleteEntry(PREFIX+id);
        } catch(Exception ignored) { /* no ciphertext remains */ }
    }
    private SecretKey key(String id,boolean generate)throws Exception {
        KeyStore store=KeyStore.getInstance("AndroidKeyStore");store.load(null);
        java.security.Key existing=store.getKey(PREFIX+id,null);
        if(existing instanceof SecretKey)return (SecretKey)existing;
        if(!generate)throw new IOException();
        KeyGenerator generator=KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES,"AndroidKeyStore");
        generator.init(new KeyGenParameterSpec.Builder(PREFIX+id,KeyProperties.PURPOSE_ENCRYPT|KeyProperties.PURPOSE_DECRYPT)
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM).setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                .setKeySize(256).build());
        return generator.generateKey();
    }
}
