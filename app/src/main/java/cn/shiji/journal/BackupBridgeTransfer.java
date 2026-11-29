package cn.shiji.journal;

import android.os.Handler;
import android.os.Looper;
import android.os.SystemClock;
import android.webkit.WebView;
import org.json.JSONObject;

import java.util.*;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.function.BooleanSupplier;

/** One packaged-page bridge. Bound the number, declared memory, and time of
 * messages; accept only ordered input; send one evaluateJavascript at a time
 * and wait for its JS acknowledgement before scheduling the next piece. */
final class BackupBridgeTransfer {
    interface Dispatch { void request(String op,String raw,BackupNative.Reply reply); }
    private static final ExecutorService DISPATCH=Executors.newSingleThreadExecutor(r->{
        Thread t=new Thread(r,"shiji-backup-bridge");t.setDaemon(true);return t;
    });
    private static final long OP_TIMEOUT=15*60*1000L;
    private final WebView owner;
    private final BooleanSupplier trusted;
    private final Dispatch dispatch;
    private final Handler main=new Handler(Looper.getMainLooper());
    private final Map<String,Job> jobs=new LinkedHashMap<>();
    // Only main thread touches queue/active. Job data is protected by this.
    private final ArrayDeque<Job> outbound=new ArrayDeque<>();
    private Job active;
    private int reserved;
    private Job oversized;
    private long generation;
    private boolean closed;

    private final class Job {
        final String id,op;
        int reservation;
        BackupChunkBuffer input;
        String response;
        boolean ok;
        int sent;
        long expires;
        Runnable expiry;
        Job(String id,String op,int reservation) {
            this.id=id;this.op=op;this.reservation=reservation;
        }
    }
    BackupBridgeTransfer(WebView owner,BooleanSupplier trusted,Dispatch dispatch) {
        this.owner=owner;this.trusted=trusted;this.dispatch=dispatch;
    }
    private static boolean validId(String id) { return id!=null&&id.matches("[A-Za-z0-9_-]{1,100}"); }
    private static boolean validOp(String op) {
        return op!=null&&Arrays.asList("config","setup","test","forget","read","write","remove","mkdir","list","exportFile").contains(op);
    }
    private boolean usable() { return !closed&&trusted.getAsBoolean(); }
    private boolean alive(Job job) { return usable()&&jobs.get(job.id)==job; }

    /** Legacy one-call path for small requests. Larger messages must use
     * backupRequestChunk, not an unbounded bridge call. */
    void single(String id,String op,String raw) {
        Job job;
        synchronized(this) {
            if(!usable()||!validId(id))return;
            if(jobs.containsKey(id))return; // don't replace a live job
            if(!validOp(op)||raw==null||raw.length()>BackupChunkBuffer.CHUNK) {
                errorLater(id,413,"备份请求过大或格式不正确。");return;
            }
            job=create(id,op,raw.length());
            if(job==null){errorLater(id,429,"备份任务过多，请稍后重试。");return;}
        }
        submit(job,raw);
    }
    /** A synchronous boolean is backpressure for WebView JS→Java. Nothing
     * beyond this fragment enters native memory until the previous one returns. */
    boolean chunk(String id,String op,int offset,int total,String piece) {
        Job job;
        String raw=null;
        synchronized(this) {
            if(!usable()||!validId(id)||!validOp(op))return false;
            job=jobs.get(id);
            if(offset==0) {
                if(job!=null||!BackupChunkBuffer.validPiece(offset,total,piece))return false;
                job=create(id,op,total);
                if(job==null)return false;
                try{job.input=new BackupChunkBuffer(total);}
                catch(OutOfMemoryError failure){release(job);return false;}
                arm(job,BackupChunkBuffer.TIMEOUT);
            }
            if(job==null||job.input==null)return false;
            if(!job.op.equals(op)||job.input.total!=total||SystemClock.elapsedRealtime()>=job.expires ||
                    !job.input.append(offset,piece)) {
                release(job);return false;
            }
            if(job.input.complete()) {
                try{raw=job.input.result();}
                catch(OutOfMemoryError failure){release(job);return false;}
                job.input=null;
                disarm(job);
            }
        }
        if(raw!=null)submit(job,raw);
        return true;
    }
    private Job create(String id,String op,int amount) {
        if(amount<0||amount>BackupChunkBuffer.MAX||jobs.size()>=BackupChunkBuffer.JOBS)return null;
        Job job=new Job(id,op,0);
        if(!canReserve(job,amount,6))return null;
        reserve(job,amount);jobs.put(id,job);
        return job;
    }
    private static boolean hasHeap(int amount,int multiplier) {
        if(amount<=1024*1024)return true;
        Runtime runtime=Runtime.getRuntime();
        long free=runtime.maxMemory()-(runtime.totalMemory()-runtime.freeMemory());
        return free>amount*(long)multiplier+12L*1024*1024;
    }
    private boolean canReserve(Job job,int amount,int multiplier) {
        if(amount<0||amount>BackupChunkBuffer.MAX||!hasHeap(amount,multiplier))return false;
        if(amount>BackupChunkBuffer.AGGREGATE)
            return oversized==null && reserved<=BackupChunkBuffer.JOBS*BackupChunkBuffer.CHUNK;
        // Keep small config/status/metadata calls working during a big transfer,
        // but never assemble two independent oversized messages.
        if(oversized!=null)return amount<=BackupChunkBuffer.CHUNK&&
                reserved-oversized.reservation+amount<=BackupChunkBuffer.JOBS*BackupChunkBuffer.CHUNK;
        return amount<=BackupChunkBuffer.AGGREGATE-reserved;
    }
    private void reserve(Job job,int amount) {
        job.reservation=amount;reserved+=amount;
        if(amount>BackupChunkBuffer.AGGREGATE)oversized=job;
    }
    private void unreserve(Job job) {
        reserved-=job.reservation;job.reservation=0;
        if(oversized==job)oversized=null;
    }
    private void submit(Job job,String raw) {
        synchronized(this) {
            if(!alive(job))return;
            // User input time in the native setup form is not transfer time.
            // Its tiny request still counts toward the fixed in-flight limit.
            if(!"setup".equals(job.op))arm(job,OP_TIMEOUT);
        }
        DISPATCH.execute(()->{
            synchronized(this){if(!alive(job))return;}
            try { dispatch.request(job.op,raw,(ok,value)->result(job,ok,value)); }
            catch(OutOfMemoryError failure) { result(job,false,error(413,"当前设备可用内存不足，无法安全处理此备份。")); }
            catch(Exception failure) { result(job,false,error(500,"无法处理备份请求。")); }
        });
    }
    private void result(Job job,boolean ok,Object value) {
        synchronized(this){if(!alive(job)||job.response!=null)return;}
        String text;
        try {
            Object body=value instanceof JSONObject?((JSONObject)value).opt("text"):null;
            if(body instanceof String && !hasHeap(((String)body).length(),4)) {
                text=error(413,"当前设备可用内存不足，无法安全传输这份备份。").toString();ok=false;
            } else text=value.toString();
        }
        catch(OutOfMemoryError failure){text=error(413,"当前设备可用内存不足，无法安全传输这份备份。").toString();ok=false;}
        catch(Exception failure){text=error(500,"无法处理备份结果。").toString();ok=false;}
        synchronized(this) {
            if(!alive(job)||job.response!=null)return;
            disarm(job);
            unreserve(job);
            if(!canReserve(job,text.length(),1)) {
                text=error(413,"备份结果过大、可用内存不足或另一个大文件正在传输。").toString();ok=false;
            }
            // Reserve even a tiny error; if the aggregate is entirely full, it
            // can fit once this job is released rather than retaining data.
            if(!canReserve(job,text.length(),1)) {
                release(job);errorLater(job.id,429,"备份传输任务过多，请稍后重试。");return;
            }
            job.response=text;job.ok=ok;
            reserve(job,text.length());
            arm(job,BackupChunkBuffer.TIMEOUT);
        }
        main.post(()->{
            synchronized(this){if(!alive(job))return;}
            outbound.addLast(job);pump();
        });
    }
    private void pump() {
        if(active!=null)return;
        for(;;) {
            Job next=outbound.pollFirst();
            if(next==null)return;
            synchronized(this){if(!alive(next))continue;}
            active=next;send(next);return;
        }
    }
    private void send(Job job) {
        final String statement;
        final int end;
        final boolean finalPiece;
        synchronized(this) {
            if(!alive(job)||active!=job) { finishOutput(job); return; }
            if(SystemClock.elapsedRealtime()>=job.expires) {
                timeout(job);return;
            }
            final String text=job.response;
            if(text.length()<=BackupChunkBuffer.CHUNK) {
                finalPiece=true;end=text.length();
                statement="(function(){if(!window.ShijiBackupReply)return false;window.ShijiBackupReply("+
                        quote(job.id)+","+job.ok+",JSON.parse("+quote(text)+"));return true;})()";
            } else {
                end=BackupChunkBuffer.end(text,job.sent);finalPiece=end==text.length();
                String piece=text.substring(job.sent,end);
                if(!BackupChunkBuffer.validPiece(job.sent,text.length(),piece)) {
                    release(job);errorLater(job.id,409,"备份结果包含无效字符。");finishOutput(job);return;
                }
                statement="window.ShijiBackupChunk ? window.ShijiBackupChunk("+quote(job.id)+","+job.ok+
                        ","+job.sent+","+text.length()+","+quote(piece)+") : false";
            }
        }
        try {
            owner.evaluateJavascript(statement,ack->{
                synchronized(this) {
                    if(!alive(job)||active!=job) {finishOutput(job);return;}
                    if(!"true".equals(ack)) {
                        release(job);errorLater(job.id,409,"备份传输未确认，请重试。");finishOutput(job);return;
                    }
                    job.sent=end;
                    if(finalPiece) {release(job);finishOutput(job);return;}
                }
                // Callback is an acknowledgement from the renderer, not a
                // fire-and-forget queue of dozens of evaluateJavascript calls.
                send(job);
            });
        } catch(RuntimeException failure) {
            synchronized(this){if(jobs.get(job.id)==job)release(job);}
            finishOutput(job);
        }
    }
    private void finishOutput(Job job) {
        if(active==job)active=null;
        outbound.remove(job);pump();
    }
    void cancel(String id) {
        Job job;
        synchronized(this){job=jobs.get(id);if(job!=null)release(job);}
        if(job!=null)main.post(()->finishOutput(job));
    }
    private void arm(Job job,long duration) {
        disarm(job);job.expires=SystemClock.elapsedRealtime()+duration;
        Runnable expiry=()->timeout(job);job.expiry=expiry;main.postDelayed(expiry,duration);
    }
    private void disarm(Job job) {
        if(job.expiry!=null)main.removeCallbacks(job.expiry);
        job.expiry=null;
    }
    private void timeout(Job job) {
        synchronized(this) {
            if(jobs.get(job.id)!=job)return;
            // A previously dispatched timer may already be in the UI queue.
            if(SystemClock.elapsedRealtime()<job.expires)return;
            release(job);
        }
        errorLater(job.id,503,"备份传输超时，若已发出写入请求请重试核对。");
        finishOutput(job);
    }
    private void release(Job job) {
        if(jobs.get(job.id)!=job)return;
        jobs.remove(job.id);disarm(job);
        unreserve(job);
        job.input=null;job.response=null;
    }
    void reset() {
        synchronized(this) {
            generation++;
            for(Job job:new ArrayList<>(jobs.values()))release(job);
        }
        outbound.clear();active=null;
    }
    void close() {
        synchronized(this){closed=true;}
        reset();
    }
    private void errorLater(String id,int status,String message) {
        final long page;
        synchronized(this){page=generation;}
        main.post(()->{
            synchronized(this){if(!usable()||generation!=page)return;}
            try { owner.evaluateJavascript("window.ShijiBackupReply && window.ShijiBackupReply("+quote(id)+
                    ",false,JSON.parse("+quote(error(status,message).toString())+"))",null); }
            catch(RuntimeException ignored){}
        });
    }
    private static JSONObject error(int status,String message) {
        try {return new JSONObject().put("status",status).put("message",message);}
        catch(Exception impossible){return new JSONObject();}
    }
    private static String quote(String text) {
        return JSONObject.quote(text).replace("\u2028","\\u2028").replace("\u2029","\\u2029");
    }
}
