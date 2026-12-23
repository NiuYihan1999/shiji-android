package cn.shiji.journal;

import android.app.Activity;
import android.app.AlertDialog;
import android.content.Context;
import android.content.res.ColorStateList;
import android.content.res.TypedArray;
import android.text.InputFilter;
import android.text.InputType;
import android.view.View;
import android.view.ViewGroup;
import android.view.Window;
import android.view.WindowManager;
import android.widget.Button;
import android.widget.EditText;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;
import org.json.JSONArray;
import org.json.JSONObject;
import java.io.*;
import java.nio.ByteBuffer;
import java.nio.CharBuffer;
import java.nio.charset.*;
import java.util.*;
import java.util.concurrent.*;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.zip.GZIPInputStream;
import java.util.zip.GZIPOutputStream;

/** Native boundary for backups. Only a fixed-origin packaged page may call
 * this class through MainActivity. The page never receives credentials or a
 * network URL and cannot request arbitrary HTTP methods. */
final class BackupNative {
    interface Reply { void done(boolean ok,Object value); }
    private static final ExecutorService LOCAL=Executors.newSingleThreadExecutor();
    private static final ExecutorService NET=Executors.newFixedThreadPool(4);
    private static final ExecutorService CONFIG=Executors.newSingleThreadExecutor();
    private static final ConcurrentHashMap<String,Object> TARGET_LOCKS=new ConcurrentHashMap<>();
    private final Activity activity;
    private final BackupLocal local;
    private final BackupCredentials creds;
    private volatile boolean closed;
    private boolean setupPending;
    private long setupGeneration;
    private AlertDialog setupDialog;

    BackupNative(Activity activity) {
        this.activity=activity;
        Context app=activity.getApplicationContext();
        local=new BackupLocal(new File(app.getNoBackupFilesDir(),"shiji-backup-history-v1"));
        creds=BackupCredentials.get(app);
    }
    void close() {
        closed=true;
        activity.runOnUiThread(()->{ if(setupDialog!=null)setupDialog.dismiss(); });
    }
    void rendererGone() {
        activity.runOnUiThread(()->{
            setupGeneration++;
            if(setupDialog!=null)setupDialog.dismiss();
            setupDialog=null;setupPending=false;
        });
    }
    // A system theme change can arrive with the credential editor or its
    // connection test still open. Recolor the existing controls in place.
    void refreshSetupAppearance() {
        AlertDialog dialog = setupDialog;
        if (dialog == null || !dialog.isShowing()) return;
        Window window = dialog.getWindow();
        if (window == null) return;
        Context themed = new AlertDialog.Builder(activity).getContext();
        TypedArray palette = themed.obtainStyledAttributes(new int[]{
                android.R.attr.windowBackground, android.R.attr.textColorPrimary});
        try {
            window.setBackgroundDrawable(palette.getDrawable(0));
            ColorStateList text = palette.getColorStateList(1);
            Button buttonStyle = new Button(themed, null, android.R.attr.buttonBarButtonStyle);
            recolorSetup(window.getDecorView(), text, buttonStyle.getTextColors(), new EditText(themed));
        } finally {
            palette.recycle();
        }
    }

    private static void recolorSetup(View view, ColorStateList text, ColorStateList button, EditText fieldStyle) {
        if (view instanceof EditText) {
            EditText field = (EditText) view;
            field.setTextColor(fieldStyle.getTextColors());
            field.setHintTextColor(fieldStyle.getHintTextColors());
            field.setHighlightColor(fieldStyle.getHighlightColor());
            field.setBackgroundTintList(fieldStyle.getBackgroundTintList());
        } else if (view instanceof Button) {
            ((Button) view).setTextColor(button);
        } else if (view instanceof TextView && text != null) {
            ((TextView) view).setTextColor(text);
        } else if (view instanceof ViewGroup) {
            ViewGroup children = (ViewGroup) view;
            for (int i = 0; i < children.getChildCount(); i++)
                recolorSetup(children.getChildAt(i), text, button, fieldStyle);
        }
    }
    private static Object lock(String id) {
        Object fresh=new Object(), old=TARGET_LOCKS.putIfAbsent(id,fresh);
        return old==null?fresh:old;
    }

    void request(String op,String raw,Reply reply) {
        if(closed)return;
        if(raw==null || raw.length()>BackupDav.MAX_FILE*2L || op==null) {
            fail(reply,new BackupDav.Failure("备份请求无效或超出大小限制。",400));return;
        }
        JSONObject args;
        try { args=new JSONObject(raw); }
        catch(Exception bad) { fail(reply,new BackupDav.Failure("备份请求格式无效。",400));return; }
        if("setup".equals(op)) { setup(args,reply);return; }
        if("config".equals(op)) {
            CONFIG.execute(()->{
                if(closed)return;
                try { reply.done(true,creds.config()); }
                catch(Exception e) { fail(reply,e); }
            });
            return;
        }
        String target=args.optString("target","");
        if(!"local".equals(target) && !BackupCredentials.validId(target)) {
            fail(reply,new BackupDav.Failure("备份目标不存在。",404));return;
        }
        ExecutorService executor="local".equals(target)?LOCAL:NET;
        executor.execute(()->{
            if(closed)return;
            synchronized(lock(target)) {
                if(closed)return;
                try { reply.done(true,operation(target,op,args)); }
                catch(OutOfMemoryError failure) { fail(reply,new BackupDav.Failure("当前设备可用内存不足，无法安全处理此备份。",413)); }
                catch(Exception e) { fail(reply,e); }
            }
        });
    }

    private Object operation(String target,String op,JSONObject args)throws Exception {
        boolean onDevice="local".equals(target);
        if("forget".equals(op)) {
            if(onDevice)throw new BackupDav.Failure("本机历史不能断开连接。",400);
            creds.forget(target);return creds.config();
        }
        BackupDav dav=onDevice?null:creds.load(target).dav();
        if("test".equals(op)) {
            if(onDevice) {
                String path="_app/test-"+UUID.randomUUID()+".json";
                byte[] content="{\"test\":true}".getBytes(StandardCharsets.UTF_8);
                local.put(path,content,"","*");
                local.remove(path,BackupLocal.etag(content));
            } else dav.test(false);
            return new JSONObject().put("ok",true);
        }
        String path=required(args,"path");
        BackupDav.managedPath(path);
        String ifMatch=optional(args,"ifMatch"),ifNone=optional(args,"ifNoneMatch");
        if("write".equals(op)||"remove".equals(op)||"mkdir".equals(op)) ensureOwned(path,onDevice,op);
        if("mkdir".equals(op)) {
            if(onDevice)local.mkdir(path);else dav.mkdir(path);
            return new JSONObject().put("ok",true);
        }
        if("list".equals(op)) {
            List<BackupDav.Entry> entries=onDevice?local.list(path):dav.list(path);
            entries.sort(Comparator.comparing(entry->entry.name));
            JSONArray output=new JSONArray();
            for(BackupDav.Entry entry:entries) output.put(new JSONObject().put("name",entry.name)
                    .put("isDir",entry.directory).put("etag",entry.etag).put("size",entry.size));
            return output;
        }
        if("remove".equals(op)) {
            if(onDevice)local.remove(path,ifMatch);else dav.remove(path,ifMatch);
            return new JSONObject().put("removed",true);
        }
        if("read".equals(op)) {
            byte[] raw;String tag;
            if(onDevice) {
                raw=local.get(path);tag=BackupLocal.etag(raw);
                if(!ifNone.isEmpty() && BackupLocal.matches(BackupDav.checkedTag(ifNone,true),tag))
                    throw new BackupDav.Failure("备份内容未变更。",304);
            } else {
                BackupHttp.Response result=dav.get(path,ifNone);
                raw=result.body;tag=BackupDav.etag(result.header("etag"));
            }
            return metadata(raw,tag).put("text",decode(path,raw));
        }
        if("write".equals(op)) {
            String text=required(args,"text");
            byte[] encoded=encode(path,text);
            byte[] physical; String tag;
            if(onDevice) {
                physical=local.put(path,encoded,ifMatch,ifNone);tag=BackupLocal.etag(physical);
            } else {
                BackupHttp.Response written=dav.put(path,encoded,ifMatch,ifNone);
                physical=written.body;tag=BackupDav.etag(written.header("etag"));
            }
            return metadata(physical,tag);
        }
        throw new BackupDav.Failure("未知备份操作。",400);
    }
    private void ensureOwned(String path,boolean onDevice,String op)throws Exception {
        // Any configured device can be browsed, but only this installation
        // may publish or delete files in its own device directory. Local
        // scheduler/cache paths are never mapped onto a network target.
        if(path.isEmpty() && "mkdir".equals(op))return;
        String device=creds.device();
        if(!path.equals(device) && !path.startsWith(device+"/") &&
                (!onDevice || !path.equals("_app") && !path.startsWith("_app/")))
            throw new BackupDav.Failure("其他设备或未经授权的备份文件只能读取，不能写入或删除。",403);
        if(!"mkdir".equals(op) && !path.endsWith(".json") && !path.endsWith(".json.gz"))
            throw new BackupDav.Failure("只能写入或移除食记托管的备份文件。",400);
        if("remove".equals(op) && path.startsWith(device+"/")) {
            String relative=path.substring(device.length()+1);
            if(!relative.matches("rolling/(?:full-[A-Za-z0-9_-]+|diff-[A-Za-z0-9_-]+--[A-Za-z0-9_-]+)\\.json\\.gz") &&
                !relative.matches("indexes/index-[0-9]+-[A-Za-z0-9_-]+\\.json"))
                throw new BackupDav.Failure("不允许清理月档、索引入口或未识别的备份文件。",403);
        }
    }
    private static String required(JSONObject args,String key)throws Exception {
        Object value=args.opt(key);
        if(!(value instanceof String))throw new BackupDav.Failure("备份请求缺少必要字段。",400);
        return (String)value;
    }
    private static String optional(JSONObject args,String key)throws Exception {
        return args.isNull(key)||!args.has(key)?"":required(args,key);
    }
    private static JSONObject metadata(byte[] body,String etag)throws Exception {
        return new JSONObject().put("etag",etag).put("size",body.length).put("sha256",BackupLocal.sha256(body));
    }
    private static byte[] encode(String path,String text)throws Exception {
        if(text.length()>BackupDav.MAX_FILE)throw new BackupDav.Failure("备份正文超出大小限制。",413);
        ByteBuffer buffer;
        try { buffer=StandardCharsets.UTF_8.newEncoder().onMalformedInput(CodingErrorAction.REPORT)
                .onUnmappableCharacter(CodingErrorAction.REPORT).encode(CharBuffer.wrap(text)); }
        catch(CharacterCodingException e) { throw new BackupDav.Failure("备份正文编码无效。",400); }
        if(buffer.remaining()>BackupDav.MAX_FILE)throw new BackupDav.Failure("备份正文超出大小限制。",413);
        byte[] plain=new byte[buffer.remaining()];buffer.get(plain);
        if(!path.endsWith(".gz"))return plain;
        ByteArrayOutputStream output=new ByteArrayOutputStream();
        try(GZIPOutputStream gzip=new GZIPOutputStream(output)) { gzip.write(plain); }
        byte[] compressed=output.toByteArray();
        if(compressed.length>BackupDav.MAX_FILE)throw new BackupDav.Failure("备份文件超出大小限制。",413);
        return compressed;
    }
    private static String decode(String path,byte[] bytes)throws Exception {
        byte[] plain=bytes;
        if(path.endsWith(".gz")) {
            try(GZIPInputStream in=new GZIPInputStream(new ByteArrayInputStream(bytes))) {
                plain=BackupLocal.read(in,BackupDav.MAX_FILE);
            } catch(BackupDav.Failure e) { throw e; }
            catch(IOException e) { throw new BackupDav.Failure("压缩备份文件损坏或不完整。",409); }
        }
        try { return StandardCharsets.UTF_8.newDecoder().onMalformedInput(CodingErrorAction.REPORT)
                .onUnmappableCharacter(CodingErrorAction.REPORT).decode(ByteBuffer.wrap(plain)).toString(); }
        catch(CharacterCodingException e) { throw new BackupDav.Failure("备份文件不是有效 UTF-8。",409); }
    }
    private static JSONObject error(Exception failure) {
        String message="无法处理备份请求，请重试。"; int status=500;
        if(failure instanceof BackupDav.Failure) {
            BackupDav.Failure f=(BackupDav.Failure)failure;message=f.getMessage();status=f.status;
        } else if(failure instanceof javax.net.ssl.SSLException) {
            message="无法验证 HTTPS 服务器身份或安全连接。请检查服务地址和证书。";status=503;
        } else if(failure instanceof java.net.SocketTimeoutException) {
            message="网盘响应超时，结果可能已写入，请联网后重试核对。";status=503;
        } else if(failure instanceof java.net.UnknownHostException || failure instanceof java.net.ConnectException ||
                failure instanceof java.net.SocketException) {
            message="无法连接网盘，请检查网络及服务器地址。";status=503;
        } else if(failure instanceof IOException) {
            message="备份读写未完成，请检查网络、权限及存储空间。";status=503;
        }
        // Never serialize Java exception details, request headers, user input
        // or server error bodies into the WebView or logs.
        try { return new JSONObject().put("message",message).put("status",status); }
        catch(Exception impossible) { return new JSONObject(); }
    }
    private void fail(Reply reply,Exception e) { if(!closed)reply.done(false,error(e)); }

    private void setup(JSONObject args,Reply reply) {
        final String provider=args.optString("provider","");
        final String oldId=args.optString("id","");
        if(!BackupCredentials.provider(provider) || !oldId.isEmpty() &&
                (!BackupCredentials.validId(oldId)||!oldId.startsWith(provider+"-"))) {
            fail(reply,new BackupDav.Failure("网盘连接类型无效。",400));return;
        }
        // All UI work (including setup-in-progress state) belongs to main thread.
        activity.runOnUiThread(()-> {
            if(closed || activity.isFinishing())return;
            if(setupPending) { fail(reply,new BackupDav.Failure("请先完成当前网盘连接设置。",409));return; }
            setupPending=true;
            final long generation=++setupGeneration;
            CONFIG.execute(()->{
                BackupCredentials.Target old=null;
                if(!oldId.isEmpty())try { old=creds.load(oldId); }catch(Exception ignored) { /* reauthorize unreadable record */ }
                final BackupCredentials.Target existing=old;
                activity.runOnUiThread(()->{
                    if(closed || activity.isFinishing() || !setupPending || generation!=setupGeneration)return;
                    displaySetup(provider,oldId,existing,reply);
                });
            });
        });
    }
    private void displaySetup(String provider,String oldId,BackupCredentials.Target old,Reply reply) {
        // Keep every control in the same palette as the dialog, including while
        // an OS theme change leaves a partially entered credential form open.
        AlertDialog.Builder builder=new AlertDialog.Builder(activity);
        Context themed=builder.getContext();
        final LinearLayout fields=new LinearLayout(themed);
        fields.setOrientation(LinearLayout.VERTICAL);
        int padding=Math.round(24*activity.getResources().getDisplayMetrics().density);
        fields.setPadding(padding,padding/2,padding,padding/2);
        TextView explanation=new TextView(themed);
        explanation.setText("请使用网盘单独生成的应用密码。备份会写入下方父目录中的 ShijiBackup 专用文件夹。"+
                "网盘中的备份为 JSON 或压缩 JSON，并非端到端加密，拥有目录读取权限的人可查看。凭据仅保存在本机。");
        fields.addView(explanation);
        EditText label=field(fields,"连接名称",old==null?BackupCredentials.label(provider):old.label,80,InputType.TYPE_CLASS_TEXT);
        String predefined="nutstore".equals(provider)?BackupDav.NUTSTORE:"123pan".equals(provider)?BackupDav.PAN123:"";
        EditText endpoint=field(fields,"HTTPS WebDAV 服务地址",old==null?predefined:old.endpoint,2048,
                InputType.TYPE_CLASS_TEXT|InputType.TYPE_TEXT_VARIATION_URI);
        if(!predefined.isEmpty()) {endpoint.setText(predefined);endpoint.setEnabled(false);}
        EditText parent=field(fields,"备份父目录（可留空）",old==null?"":old.parent,2048,
                InputType.TYPE_CLASS_TEXT|InputType.TYPE_TEXT_FLAG_NO_SUGGESTIONS);
        EditText user=field(fields,"网盘账号",old==null?"":old.user,512,
                InputType.TYPE_CLASS_TEXT|InputType.TYPE_TEXT_FLAG_NO_SUGGESTIONS);
        EditText pass=field(fields,"应用密码","",4096,InputType.TYPE_CLASS_TEXT|InputType.TYPE_TEXT_VARIATION_PASSWORD);
        if(old!=null)pass.setHint("同一连接可留空以保留已有密码");
        TextView result=new TextView(themed);fields.addView(result);
        ScrollView scroll=new ScrollView(themed);scroll.addView(fields);
        scroll.setImportantForAutofill(View.IMPORTANT_FOR_AUTOFILL_NO_EXCLUDE_DESCENDANTS);
        final boolean[] completed={false};
        final AtomicBoolean cancelled=new AtomicBoolean();
        AlertDialog dialog=builder.setTitle(BackupCredentials.label(provider)+"备份设置")
                .setView(scroll).setNegativeButton("取消",null).setPositiveButton("测试并保存",null).create();
        setupDialog=dialog;
        dialog.setOnDismissListener(d->{
            cancelled.set(true);
            if(setupDialog==dialog) { setupDialog=null;setupPending=false; }
            pass.setText("");
            if(!completed[0]) { completed[0]=true;fail(reply,new BackupDav.Failure("已取消连接设置。",499)); }
        });
        dialog.show();
        if(dialog.getWindow()!=null) {
            dialog.getWindow().addFlags(WindowManager.LayoutParams.FLAG_SECURE);
            dialog.getWindow().setSoftInputMode(WindowManager.LayoutParams.SOFT_INPUT_ADJUST_RESIZE);
        }
        dialog.getButton(AlertDialog.BUTTON_POSITIVE).setOnClickListener(v->{
            if(completed[0] || closed)return;
            final String name=label.getText().toString().trim();
            final String host=endpoint.getText().toString().trim();
            final String dir=parent.getText().toString().trim();
            final String account=user.getText().toString().trim();
            final String typed=pass.getText().toString();
            if(name.isEmpty() || (account.isEmpty() && !"webdav".equals(provider))) {
                result.setText("请填写连接名称和网盘账号。");return;
            }
            dialog.getButton(AlertDialog.BUTTON_POSITIVE).setEnabled(false);
            dialog.getButton(AlertDialog.BUTTON_NEGATIVE).setEnabled(false);
            dialog.setCancelable(false);
            for(View field:new View[]{label,endpoint,parent,user,pass})field.setEnabled(false);
            result.setText("正在测试专用目录的列出、写入、回读和清除...");
            NET.execute(()-> {
                JSONObject success=null;Exception failure=null;
                try {
                    // Validate and canonicalize before comparing identities. A
                    // blank password can only reuse the same effective target.
                    BackupDav initial=new BackupDav(provider,host,dir,account,typed);
                    BackupCredentials.Target candidate=new BackupCredentials.Target("",provider,name,initial.endpoint(),initial.parent(),account,typed);
                    BackupCredentials.Target match=creds.sameTarget(candidate);
                    String actual=typed;
                    if(typed.isEmpty() && match!=null)actual=match.password;
                    if(actual.isEmpty() && (!account.isEmpty() || !"webdav".equals(provider)))
                        throw new BackupDav.Failure("请输入应用密码。",400);
                    String id=match!=null?match.id:BackupCredentials.targetId(provider);
                    BackupCredentials.Target saved=new BackupCredentials.Target(id,provider,name,initial.endpoint(),initial.parent(),account,actual);
                    synchronized(lock(id)) {
                        saved.dav().test(true);
                        // Dismissing or destroying the dialog during test cancels
                        // credential storage; no user history is touched by test.
                        if(closed || cancelled.get())throw new BackupDav.Failure("连接设置已取消。",499);
                        creds.save(saved);
                    }
                    if(!oldId.isEmpty() && !oldId.equals(id)) synchronized(lock(oldId)) { creds.forget(oldId); }
                    success=creds.config();
                } catch(Exception e) { failure=e; }
                final JSONObject value=success;
                final Exception error=failure;
                activity.runOnUiThread(()->{
                    if(closed || completed[0] || setupDialog!=dialog)return;
                    if(error==null) {
                        completed[0]=true;dialog.dismiss();reply.done(true,value);return;
                    }
                    result.setText(BackupNative.error(error).optString("message"));
                    dialog.getButton(AlertDialog.BUTTON_POSITIVE).setEnabled(true);
                    dialog.getButton(AlertDialog.BUTTON_NEGATIVE).setEnabled(true);
                    dialog.setCancelable(true);
                    label.setEnabled(true);parent.setEnabled(true);user.setEnabled(true);pass.setEnabled(true);
                    endpoint.setEnabled(predefined.isEmpty());
                });
            });
        });
    }
    private EditText field(LinearLayout view,String title,String value,int limit,int type) {
        TextView caption=new TextView(view.getContext());caption.setText(title);
        view.addView(caption);
        EditText field=new EditText(view.getContext());
        field.setSingleLine(true);field.setInputType(type);
        field.setFilters(new InputFilter[]{new InputFilter.LengthFilter(limit)});
        field.setText(value);field.setSaveEnabled(false);
        field.setImportantForAutofill(View.IMPORTANT_FOR_AUTOFILL_NO_EXCLUDE_DESCENDANTS);
        view.addView(field,new LinearLayout.LayoutParams(-1,-2));
        return field;
    }
}
