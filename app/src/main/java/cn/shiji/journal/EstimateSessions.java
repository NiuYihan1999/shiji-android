package cn.shiji.journal;

import android.content.Context;
import android.content.Intent;
import android.net.Uri;
import android.util.AtomicFile;
import org.json.JSONArray;
import org.json.JSONObject;
import java.io.File;
import java.io.FileNotFoundException;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InterruptedIOException;
import java.nio.charset.StandardCharsets;
import java.util.HashSet;
import java.util.Arrays;
import java.util.Iterator;
import java.util.Set;
import java.util.UUID;

/**
 * Single, process-independent AI session, not tied to a WebView or Activity.
 * The committed JSON is the authority for both uploads and subsequent reviews.
 * Lock order: this store, then photo storage (never a provider read under this lock).
 */
final class EstimateSessions {
    static final String ACTION_CHANGED = "cn.shiji.journal.ESTIMATE_CHANGED";
    private static final int MAX_REQUEST_CHARS = 3 * 1024 * 1024;
    private static final int MAX_STORE_BYTES = 16 * 1024 * 1024;
    private static EstimateSessions instance;

    static synchronized EstimateSessions get(Context context) {
        if (instance == null) instance = new EstimateSessions(context.getApplicationContext());
        return instance;
    }

    final ChatAuth auth;
    final OriginalPhotos photos;
    final MealEstimator engine;
    private final Context context;
    private final AtomicFile file;
    private JSONObject state;
    private MealEstimator.Operation liveEstimate;
    private boolean storageBlocked;
    private String importingId;
    private long importingEpoch;
    private boolean importProcessing;

    private EstimateSessions(Context context) {
        this.context = context;
        file = new AtomicFile(new File(context.getNoBackupFilesDir(), "estimate-session-v1.json"));
        auth = new ChatAuth(context);
        photos = new OriginalPhotos(context);
        engine = new MealEstimator(auth, photos);
        try {
            try {
                byte[] data = file.readFully();
                if (data.length > MAX_STORE_BYTES) throw new IOException("估算会话文件过大");
                JSONObject saved = new JSONObject(new String(data, StandardCharsets.UTF_8));
                if (!saved.optBoolean("cleared")) {
                    if (!OriginalPhotos.safeId(saved.optString("id")) || saved.optJSONObject("request") == null
                        || !knownState(saved.optString("state"))) throw new IOException("估算会话格式不正确");
                    state = saved;
                }
            } catch (FileNotFoundException missing) {
                // AtomicFile may recover its backup; absence of all forms means no session.
                File base = file.getBaseFile();
                if (base.exists() || new File(base.getPath() + ".bak").exists()) throw missing;
                // An interrupted first write with no committed base file cannot
                // have dispatched inference. Remove that uncommitted temporary.
                new File(base.getPath()+".new").delete();
            }
            photos.activate(state == null ? null : state.getString("id"));
            if (state != null) {
                JSONObject next = copy(state);
                // 1.7.6 could save an Android wrapper exception in place of the
                // actual transport failure. It is impossible to infer its cause.
                if (("interrupted".equals(next.optString("state")) || "failed".equals(next.optString("state")))
                        && next.optString("message","").contains("UrlResponseInfo.getHttpStatusCode()")) {
                    next.put("message","上次估算连接中断，旧版本未能记录具体原因。已保留原内容，没有自动重发。");
                }
                if (next.has("photoNotes") && !validNotes(next.optJSONArray("photoNotes"),next.getJSONObject("request")))
                    next.remove("photoNotes");
                // The Android process and its HTTP socket are gone. The plan route
                // forbids server storage/background mode. Never replay a POST.
                if ("running".equals(next.optString("state"))) {
                    if (next.optJSONObject("receipt") != null) recoverReceipt(next);
                    else interrupt(next, "系统已结束上一次估算连接。");
                }
                // An undo offer belongs to a live page only; do not retain expired
                // snapshots indefinitely after a cold start.
                next.remove("clearUndo");
                if (!"running".equals(next.optString("state"))) {
                    for (JSONObject staged : photos.pending(next.optLong("mediaEpoch"))) {
                        String pid = staged.getString("id");
                        if (!photoIds(next.getJSONObject("request")).contains(pid)
                                && imageArray(next.getJSONObject("request")).length() < 1500)
                            addToRequest(next,staged);
                    }
                }
                if (!same(next, state)) commit(next, false);
                for (String id : photoIds(state.getJSONObject("request"))) photos.markAttached(id);
            }
            photos.startupCleanup(state == null ? new HashSet<>() : photoIds(state.getJSONObject("request")));
        } catch (Exception failure) {
            // Fail closed: retaining a potentially submitted request is safer than
            // deleting it or treating it as permission to send another request.
            storageBlocked = true;
        }
    }

    private static boolean knownState(String value) {
        return "draft".equals(value) || "running".equals(value) || "clarify".equals(value)
            || "completed".equals(value) || "failed".equals(value) || "interrupted".equals(value)
            || "cancelled".equals(value);
    }

    private static JSONObject copy(JSONObject json) throws Exception { return new JSONObject(json.toString()); }
    private static boolean same(Object a, Object b) {
        if (a == b) return true;
        if (a == null || b == null || a == JSONObject.NULL || b == JSONObject.NULL) return a == b;
        if (a instanceof JSONObject && b instanceof JSONObject) {
            JSONObject x = (JSONObject)a, y = (JSONObject)b;
            if (x.length() != y.length()) return false;
            Iterator<String> keys = x.keys();
            while (keys.hasNext()) { String k = keys.next(); if (!y.has(k) || !same(x.opt(k),y.opt(k))) return false; }
            return true;
        }
        if (a instanceof JSONArray && b instanceof JSONArray) {
            JSONArray x = (JSONArray)a, y = (JSONArray)b;
            if (x.length()!=y.length()) return false;
            for (int i=0;i<x.length();i++) if (!same(x.opt(i),y.opt(i))) return false;
            return true;
        }
        return a.equals(b);
    }

    private static JSONArray imageArray(JSONObject request) {
        JSONArray images = request.optJSONArray("images");
        return images == null ? new JSONArray() : images;
    }

    private static boolean validNotes(JSONArray notes, JSONObject request) {
        if (notes == null || notes.length() == 0 || notes.length() != imageArray(request).length()) return false;
        int remaining = 16000;
        for (int i=0;i<notes.length();i++) {
            Object item = notes.opt(i);
            if (!(item instanceof String)) return false;
            String text = (String)item;
            remaining -= text.length();
            if (remaining < 0 || text.codePoints().allMatch(c -> c <= ' ' || Character.isWhitespace(c) || Character.isSpaceChar(c)))
                return false;
        }
        return true;
    }

    // IDs are immutable original handles. Their order binds each public note
    // to its image, independently of preview URLs and upload preferences.
    private static boolean samePhotoInput(JSONObject previous, JSONObject request) throws Exception {
        for (String key : new String[]{"description","day","time"})
            if (!same(previous.opt(key),request.opt(key))) return false;
        JSONArray before = imageArray(previous), after = imageArray(request);
        if (before.length() != after.length()) return false;
        for (int i=0;i<before.length();i++)
            if (!before.getJSONObject(i).getString("id").equals(after.getJSONObject(i).getString("id"))) return false;
        return true;
    }

    private static void forgetNotes(JSONObject next) throws Exception {
        next.remove("photoNotes");
        next.getJSONObject("request").remove("usePhotoNotes");
    }

    private static Set<String> photoIds(JSONObject request) {
        Set<String> result = new HashSet<>();
        JSONArray images = imageArray(request);
        for (int i=0;i<images.length();i++) {
            JSONObject image = images.optJSONObject(i);
            if (image != null && OriginalPhotos.safeId(image.optString("id"))) result.add(image.optString("id"));
        }
        return result;
    }
    private void writable() throws IOException {
        if (storageBlocked) throw new IOException("本次估算的本地存储暂不可用。请检查存储空间后重新打开食记，原请求不会自动重发。");
    }

    /** Persist a full replacement before publishing any visible acknowledgement or accepting a POST. */
    private void commit(JSONObject next, boolean signal) throws Exception {
        // Store only a compact time/size breakdown alongside a final receipt
        // or stopped request. Never write streaming previews to the journal.
        if (liveEstimate != null && (!"running".equals(next.optString("state")) || next.has("receipt"))) {
            next.put("timing",liveEstimate.timing());
            if (next.has("receipt") || "completed".equals(next.optString("state")) || "clarify".equals(next.optString("state")))
                next.put("recap",liveEstimate.recap());
        }
        next.put("revision", state == null ? 1L : state.optLong("revision") + 1L);
        next.put("updatedAt", System.currentTimeMillis());
        byte[] bytes = next.toString().getBytes(StandardCharsets.UTF_8);
        if (bytes.length > MAX_STORE_BYTES) throw new IOException("本次估算内容过多，无法保存。");
        FileOutputStream out = null;
        boolean replacementAttempted = false;
        try {
            out = file.startWrite();
            out.write(bytes);
            out.getFD().sync();
            replacementAttempted = true;
            file.finishWrite(out);
            out = null;
            // AtomicFile reports some platform I/O errors by logging; do not
            // acknowledge or send a POST if its committed replacement differs.
            if (!Arrays.equals(bytes,file.readFully())) throw new IOException("本地会话写入校验失败");
        } catch (Exception failure) {
            if (out != null) file.failWrite(out);
            // If the atomic replacement may already have succeeded but cannot
            // be verified, don't overwrite its possibly completed receipt.
            if (replacementAttempted) { storageBlocked = true; changed(); }
            throw new IOException("无法保存本次估算，请检查手机存储空间。", failure);
        }
        state = next;
        if (!running()) liveEstimate = null;
        if (signal) changed();
    }

    private void changed() {
        try { context.sendBroadcast(new Intent(ACTION_CHANGED).setPackage(context.getPackageName())); }
        catch (RuntimeException ignored) { }
    }

    private JSONObject visible() throws Exception {
        if (state == null) return null;
        JSONObject snapshot = copy(state);
        JSONObject undo = snapshot.optJSONObject("clearUndo");
        snapshot.remove("clearUndo");
        if (undo != null && undo.optLong("revision") == state.optLong("revision"))
            snapshot.put("undoToken", undo.optString("token"));
        snapshot.remove("receipt");
        snapshot.remove("mediaEpoch");
        snapshot.remove("attemptId");
        if (storageBlocked) snapshot.remove("photoNotes");
        // Polling reads progress without rewriting or syncing the draft per chunk.
        if (running()) addProgress(snapshot);
        snapshot.put("importing", importingId != null && importingId.equals(snapshot.optString("id")));
        if (storageBlocked && "running".equals(snapshot.optString("state"))) {
            snapshot.put("state", "interrupted").put("message",
                "无法安全保存当前估算状态，请检查存储空间后重新打开食记。不会自动重发。");
        }
        return snapshot;
    }

    private void addProgress(JSONObject target) throws Exception {
        if (liveEstimate == null) return;
        JSONObject p = liveEstimate.progress();
        for (Iterator<String> it = p.keys(); it.hasNext();) {
            String key = it.next();
            target.put(key,p.get(key));
        }
    }

    // The visible progress panel does not need another copy of every photo
    // descriptor, the prompt, review or undo history on each tick.
    synchronized JSONObject progress(String id) throws Exception {
        if (!running() || !state.optString("id").equals(id)) return null;
        JSONObject p = new JSONObject();
        for (String key : new String[]{"id","state","stage","startedAt","selectedModel","selectedEffort"})
            if (state.has(key)) p.put(key,state.get(key));
        addProgress(p);
        return p;
    }

    synchronized String snapshot() throws Exception {
        if (storageBlocked && state == null) writable();
        JSONObject result = visible();
        return result == null ? "null" : result.toString();
    }

    synchronized boolean running() { return !storageBlocked && state != null && "running".equals(state.optString("state")); }

    private void requireId(String id) throws IOException {
        writable();
        if (state == null || !state.optString("id").equals(id)) throw new IOException("本次估算已改变，请重新打开估算面板。");
    }

    private static JSONObject parseRequest(String raw) throws Exception {
        if (raw == null || raw.length() > MAX_REQUEST_CHARS) throw new IOException("本次文字或照片条目过多，请分次提交。");
        try { return new JSONObject(raw); }
        catch (Exception invalid) { throw new IOException("估算内容格式不正确。"); }
    }

    /** A photo URL/name supplied by HTML is never an authority; resolve opaque IDs. */
    private JSONObject normalized(JSONObject request) throws Exception {
        request.remove("resetResult");
        // Only the native, committed result can supply reusable photo details.
        request.remove("photoNotes"); request.remove("photo_notes"); request.remove("overview");
        if (request.has("usePhotoNotes") && !(request.opt("usePhotoNotes") instanceof Boolean))
            throw new IOException("请明确选择复用照片识别信息或重新发送照片。");
        JSONArray incoming = request.optJSONArray("images");
        if (incoming == null) incoming = new JSONArray();
        if (incoming.length() > 1500) throw new IOException("单次请求最多支持 1500 张图片。");
        JSONArray actual = new JSONArray();
        Set<String> unique = new HashSet<>();
        for (int i=0;i<incoming.length();i++) {
            JSONObject image = incoming.optJSONObject(i);
            String id = image == null ? "" : image.optString("id");
            if (!OriginalPhotos.safeId(id) || !unique.add(id)) throw new IOException("照片清单无效，请重新选择。");
            JSONObject description = photos.describe(id);
            if (description == null) {
                // Preserve descriptors for a missing original on disk. Don't accept a
                // fabricated handle; allow the user to remove the missing copy.
                JSONArray prior = state == null ? new JSONArray() : imageArray(state.getJSONObject("request"));
                for (int j=0;j<prior.length();j++) {
                    JSONObject p = prior.optJSONObject(j);
                    if (p != null && id.equals(p.optString("id"))) { description = p; break; }
                }
                if (description == null) throw new IOException("照片已失效，请重新选择。");
            }
            actual.put(description);
        }
        request.put("images", actual);
        return request;
    }

    private JSONObject newSession(JSONObject request) throws Exception {
        String id = UUID.randomUUID().toString();
        if (imageArray(request).length() > 0) throw new IOException("请先建立估算会话再选择照片。");
        JSONObject next = new JSONObject().put("id", id).put("state","draft")
            .put("createdAt", System.currentTimeMillis()).put("mediaEpoch", 1L)
            .put("acceptedUnknown",false).put("request",normalized(request));
        commit(next, false);
        photos.activate(id);
        return visible();
    }

    synchronized JSONObject draft(String id, String raw) throws Exception {
        writable();
        JSONObject request = parseRequest(raw);
        boolean reset = request.optBoolean("resetResult");
        if (state == null) {
            if (id != null && !id.isEmpty()) throw new IOException("本次估算已清除。");
            return newSession(request);
        }
        requireId(id);
        if (running() || importingId != null) return visible();  // Cannot rewrite an in-flight upload/import.
        JSONObject next = copy(state);
        if ("completed".equals(next.optString("state")) && !reset) {
            // Back from review, or review edit: keep all immutable original request
            // context and completed response. Only the review's editable form changes.
            JSONObject previous = next.getJSONObject("request");
            if (request.has("review")) previous.put("review", request.opt("review"));
            else previous.remove("review");
        } else {
            // The user explicitly edited the original input, not merely the review.
            if (reset) {
                if (next.optBoolean("acceptedUnknown"))
                    throw new IOException("上次估算可能已提交；请确认重试或明确清空后再开始。");
                resetToDraft(next);
                request.remove("review");
            }
            next.put("request",normalized(request));
            JSONObject previous = state.getJSONObject("request");
            if (!next.has("photoNotes") || !samePhotoInput(previous,request)
                    || !same(previous.opt("history"),request.opt("history"))) forgetNotes(next);
        }
        if (!same(next, state)) commit(next, false);
        return visible();
    }

    private static void resetToDraft(JSONObject next) throws Exception {
        forgetNotes(next);
        next.put("state","draft").put("acceptedUnknown",false);
        for (String key : new String[]{"result","receipt","message","stage","attemptId","responseId",
                "requestId","httpStatus","startedAt","selectedModel","selectedEffort","timing","recap"}) next.remove(key);
    }

    /** An explicit clear may be undone while the replacement draft remains untouched. */
    synchronized JSONObject clear(String id, String raw) throws Exception {
        requireId(id);
        if (running()) throw new IOException("请先取消正在估算的请求。");
        if (importingId != null) throw new IOException("原图导入中，请稍候。");
        JSONObject clean = normalized(parseRequest(raw));
        if (!photoIds(state.getJSONObject("request")).containsAll(photoIds(clean)))
            throw new IOException("清空时不能添加新照片。");
        boolean fullClear = clean.optString("description","").trim().isEmpty() &&
            imageArray(clean).length() == 0 &&
            (clean.optJSONArray("history") == null || clean.getJSONArray("history").length() == 0) &&
            clean.optString("question","").isEmpty() && clean.optString("answer","").isEmpty();
        JSONObject expired = state.optJSONObject("clearUndo");
        JSONObject previous = copy(state);
        previous.remove("clearUndo");
        JSONObject next = copy(state);
        if (!previous.optBoolean("acceptedUnknown") || fullClear) resetToDraft(next);
        next.put("mediaEpoch",state.optLong("mediaEpoch")+1L);
        clean.remove("review");
        next.put("request",clean);
        forgetNotes(next);
        next.put("clearUndo",new JSONObject().put("token",UUID.randomUUID().toString())
            .put("revision",state.optLong("revision")+1L).put("snapshot",previous));
        commit(next, true);
        if (expired != null) {
            Set<String> old = photoIds(expired.getJSONObject("snapshot").getJSONObject("request"));
            old.removeAll(photoIds(previous.getJSONObject("request")));
            old.removeAll(photoIds(next.getJSONObject("request")));
            for (String photo : old) photos.release(photo);
        }
        return visible();
    }

    synchronized JSONObject restoreClear(String id, String token) throws Exception {
        requireId(id);
        JSONObject undo = state.optJSONObject("clearUndo");
        if (undo == null || !undo.optString("token").equals(token) || undo.optLong("revision") != state.optLong("revision"))
            throw new IOException("本次清空已不能撤销，当前内容未改变。");
        JSONObject next = copy(undo.getJSONObject("snapshot"));
        next.put("mediaEpoch",state.optLong("mediaEpoch")+1L);
        next.remove("clearUndo");
        commit(next, true);
        return visible();
    }

    synchronized JSONObject finalizeClear(String id, String token) throws Exception {
        if (state == null || !state.optString("id").equals(id)) return visible();
        writable();
        JSONObject undo = state.optJSONObject("clearUndo");
        if (undo == null || !undo.optString("token").equals(token)) return visible();
        JSONObject next = copy(state); next.remove("clearUndo");
        Set<String> old = photoIds(undo.getJSONObject("snapshot").getJSONObject("request"));
        old.removeAll(photoIds(next.getJSONObject("request")));
        commit(next, false);
        for (String photo : old) photos.release(photo);
        return visible();
    }

    /** Save receipt or explicit discard. The atomic tombstone precedes physical cleanup. */
    synchronized JSONObject acknowledge(String id) throws Exception {
        if (state == null) return null; // Idempotent acknowledgement.
        requireId(id);
        if (running()) throw new IOException("估算尚未结束，请先取消。");
        if (importingId != null) throw new IOException("原图导入中，请稍候。");
        JSONObject tombstone = new JSONObject().put("cleared",true);
        commit(tombstone,false);
        state = null;
        photos.discardSession(id);
        EstimateService.dismissResult(context);
        changed();
        return null;
    }

    synchronized long beginPhotoImport(String id) throws Exception {
        requireId(id);
        if (running() || importingId != null) throw new IOException("请等待当前估算或原图导入结束。");
        JSONObject next = copy(state);
        long epoch = next.optLong("mediaEpoch") + 1L;
        next.put("mediaEpoch",epoch);
        commit(next,false);
        importingId = id; importingEpoch = epoch; importProcessing = false;
        changed();
        return epoch;
    }

    synchronized boolean restorePhotoPicker(String id, long epoch) {
        if (state == null || !id.equals(state.optString("id")) || running() || storageBlocked
                || state.optLong("mediaEpoch") != epoch) return false;
        if (importingId != null && (!id.equals(importingId) || epoch != importingEpoch)) return false;
        importingId = id; importingEpoch = epoch; importProcessing = false; return true;
    }

    synchronized void copyingPhotos(String id,long epoch) {
        if (id != null && id.equals(importingId) && epoch == importingEpoch) importProcessing = true;
    }
    synchronized void abandonUndeliveredPicker() {
        if (importingId != null && !importProcessing) {
            importingId = null; changed();
        }
    }
    synchronized void endPhotoImport(String id, long epoch) {
        if (id != null && id.equals(importingId) && epoch == importingEpoch) {
            importingId = null; importProcessing = false; changed();
        }
    }

    private static void addToRequest(JSONObject next, JSONObject photo) throws Exception {
        // A genuinely attached original changes the input; merely opening or
        // cancelling a picker never invalidates an existing completed/clarify result.
        String status = next.optString("state");
        if ("completed".equals(status) || "clarify".equals(status)) resetToDraft(next);
        else forgetNotes(next);
        JSONObject request = next.getJSONObject("request");
        request.put("history",new JSONArray()).put("question","").put("answer","");
        request.remove("metadata"); request.remove("review");
        JSONArray images = imageArray(request);
        images.put(photo); request.put("images",images);
    }

    /** Called from the picker worker. Neither renderer loss nor Activity disposal
     * can remove a committed photo. A stale picker cannot append to a cleared draft. */
    JSONObject importPhoto(Uri source, String id, long epoch) throws Exception {
        JSONObject photo = photos.add(source,id,epoch);
        String pid = photo.getString("id");
        boolean attached = false;
        try {
            synchronized (this) {
                requireId(id);
                if (running() || !id.equals(importingId) || importingEpoch != epoch || state.optLong("mediaEpoch") != epoch)
                    throw new IOException("本次估算已改变，不能添加这张照片。");
                JSONObject next = copy(state);
                if (imageArray(next.getJSONObject("request")).length() >= 1500) throw new IOException("照片数量已达上限。");
                addToRequest(next,photo);
                commit(next,true);
                attached = true;
                photos.markAttached(pid);
            }
            return photo;
        } finally {
            if (!attached) photos.release(pid);
        }
    }

    synchronized void releasePhotos(String raw) {
        if (raw == null || state == null || storageBlocked) return;
        try {
            Set<String> protectedIds = photoIds(state.getJSONObject("request"));
            JSONObject undo = state.optJSONObject("clearUndo");
            if (undo != null) protectedIds.addAll(photoIds(undo.getJSONObject("snapshot").getJSONObject("request")));
            JSONArray ids = new JSONArray(raw);
            for (int i=0;i<ids.length();i++) {
                String id = ids.optString(i);
                if (OriginalPhotos.safeId(id) && !protectedIds.contains(id)) photos.release(id);
            }
        } catch (Exception ignored) { }
    }

    synchronized JSONObject start(String id, String raw, boolean retry) throws Exception {
        writable();
        JSONObject request = parseRequest(raw);
        if (state == null && (id == null || id.isEmpty())) {
            newSession(request); id = state.getString("id");
            request = parseRequest(raw);
        }
        requireId(id);
        if (running()) return visible(); // Double tap / delayed bridge callback cannot upload twice.
        if (importingId != null) throw new IOException("原图导入中，请稍候。");
        String status = state.optString("state");
        if ("completed".equals(status)) throw new IOException("还有未保存的估算结果，请先核对或明确清空。");
        boolean retryable = "failed".equals(status) || "interrupted".equals(status) || "cancelled".equals(status);
        if ((retryable || state.optBoolean("acceptedUnknown")) && !retry)
            throw new IOException("上次估算已结束；请明确选择重新估算。");
        if ("clarify".equals(status)) {
            // An old/double-tap request is not a new clarification. Require the
            // exact pending question and a newly provided answer, without any
            // rewrite of the history already sent in this durable session.
            JSONArray prior = state.getJSONObject("request").optJSONArray("history");
            JSONArray supplied = request.optJSONArray("history");
            int count = prior == null ? 0 : prior.length();
            if (supplied == null || supplied.length() != count+1) throw new IOException("请先回答本次补充问题。");
            for (int i=0;i<count;i++) if (!same(prior.opt(i),supplied.opt(i)))
                throw new IOException("补充记录已变化，请重新打开本次估算。");
            JSONObject answer = supplied.optJSONObject(count);
            String question = state.getJSONObject("result").getString("question");
            if (answer == null || !(answer.opt("question") instanceof String) || !(answer.opt("answer") instanceof String)
                    || !question.trim().equals(answer.optString("question","").trim())
                    || answer.optString("answer","").trim().isEmpty())
                throw new IOException("请先回答当前补充问题。");
        }
        if (!auth.connected()) throw new IOException("请先登录并授权 ChatGPT 计划用量。");
        request = normalized(request);
        request.remove("review");
        JSONObject previous = state.getJSONObject("request");
        JSONArray notes = state.optJSONArray("photoNotes");
        // A clarification extends the exact history checked above. A manual
        // retry may only reuse the already submitted follow-up, unchanged.
        JSONArray history = previous.optJSONArray("history");
        boolean followUp = "clarify".equals(status) || (retryable && retry && history != null
                && history.length() > 0 && same(history,request.opt("history")));
        boolean reusable = followUp && validNotes(notes,previous) && samePhotoInput(previous,request);
        if (request.optBoolean("usePhotoNotes") && !reusable)
            throw new IOException("照片识别信息已失效。请重新打开本次估算，或明确选择重新发送照片。");
        if (notes != null && !request.has("usePhotoNotes"))
            throw new IOException("请明确选择复用照片识别信息或重新发送照片。");
        // Do not shift relative-date interpretation on an otherwise identical
        // retry/clarification merely because the current clock has changed.
        if ((retry || "clarify".equals(status))
                && same(previous.opt("day"),request.opt("day"))
                && same(previous.opt("time"),request.opt("time"))
                && same(previous.opt("description"),request.opt("description"))) {
            for (String field : new String[]{"localDate","localTime","mealCalendarDate","cutoff"})
                if (previous.has(field)) request.put(field,previous.opt(field));
        }
        // Prevent a stale picker or stale page from changing this in-flight input.
        JSONObject next = copy(state);
        resetToDraft(next);
        if (reusable) next.put("photoNotes",notes);
        String attempt = UUID.randomUUID().toString();
        next.put("state","running").put("stage","queued").put("request",request)
            .put("attemptId",attempt).put("attempt",state.optLong("attempt")+1L)
            .put("startedAt",System.currentTimeMillis()).put("mediaEpoch",state.optLong("mediaEpoch")+1L);
        commit(next,true); // No network call can precede this durable queue entry.
        try { EstimateService.launch(context,id,attempt); }
        catch (RuntimeException failure) {
            JSONObject interrupted = copy(state);
            interrupt(interrupted,"系统未能启动后台估算。请返回食记后重试。");
            commit(interrupted,true);
        }
        return visible();
    }

    synchronized JSONObject cancel(String id) throws Exception {
        requireId(id);
        if (!running()) return visible();
        JSONObject next = copy(state);
        if (next.optJSONObject("receipt") != null) {
            // Receipt already committed wins a late cancellation.
            recoverReceipt(next);
        } else {
            next.put("state","cancelled").put("message", next.optBoolean("acceptedUnknown")
                ? "已停止本机等待。服务可能已经收到请求或产生用量；再次估算前请确认。"
                : "已取消。本次内容仍保留。");
        }
        MealEstimator.Operation operation = liveEstimate;
        commit(next,true);
        if (operation != null) operation.cancel();
        return visible();
    }

    static final class Run {
        final String id, attemptId, request;
        final MealEstimator.Operation operation = new MealEstimator.Operation();
        Run(String id, String attemptId, String request) { this.id=id; this.attemptId=attemptId; this.request=request; }
    }
    private boolean isRun(Run run) {
        return running() && run.id.equals(state.optString("id")) && run.attemptId.equals(state.optString("attemptId"));
    }
    private void requireRun(Run run) throws Exception {
        writable();
        if (!isRun(run)) throw new InterruptedIOException("本次估算已结束。");
    }

    synchronized Run claim(String id, String attemptId) throws Exception {
        writable();
        if (!running() || !id.equals(state.optString("id")) || !attemptId.equals(state.optString("attemptId"))
            || !"queued".equals(state.optString("stage"))) return null;
        JSONObject next = copy(state); next.put("stage","preparing"); commit(next,true);
        JSONObject saved = state.getJSONObject("request");
        JSONObject input = new JSONObject();
        for (String key : new String[]{"description","day","time","localDate","localTime",
                "mealCalendarDate","cutoff","history","model","expectedModel","effort","fastUpload","legacyUpload"})
            if (saved.has(key)) input.put(key,saved.opt(key));
        JSONArray originalIds = new JSONArray();
        if (saved.optBoolean("usePhotoNotes")) {
            JSONArray notes = state.optJSONArray("photoNotes");
            if (!validNotes(notes,saved)) throw new IOException("照片识别信息已失效，未发送照片。");
            input.put("photo_notes",notes);
        } else {
            for (int i=0;i<imageArray(saved).length();i++)
                originalIds.put(new JSONObject().put("id",imageArray(saved).getJSONObject(i).getString("id")));
        }
        input.put("images",originalIds);
        Run run = new Run(id,attemptId,input.toString());
        liveEstimate = run.operation;
        return run;
    }

    /** Mark the attempt before the first byte of the estimate body can be uploaded. */
    synchronized void dispatch(Run run, String model, String effort) throws Exception {
        requireRun(run);
        JSONObject next = copy(state);
        next.put("stage","uploading").put("acceptedUnknown",true).put("selectedModel",model)
            .put("selectedEffort",effort == null ? JSONObject.NULL : effort);
        next.remove("responseId"); next.remove("requestId"); next.remove("httpStatus");
        commit(next,true);
    }

    synchronized void headers(Run run, int http, String requestId) throws Exception {
        requireRun(run);
        JSONObject next = copy(state);
        // A definitive 4xx admission reject (not a timeout or ambiguous transport
        // failure) is different from a request that may have reached the model.
        boolean rejected = http >= 400 && http < 500 && http != 408 && http != 425;
        next.put("httpStatus",http).put("stage",http == 200 ? "streaming" : rejected ? "rejected" : "uploading")
            .put("acceptedUnknown",!rejected);
        if (safeRemoteId(requestId)) next.put("requestId",requestId);
        commit(next,true);
    }

    private static boolean safeRemoteId(String id) {
        return id != null && id.matches("[a-zA-Z0-9_.:-]{1,200}");
    }

    synchronized void responseId(Run run, String responseId) throws Exception {
        requireRun(run);
        if (!safeRemoteId(responseId) || responseId.equals(state.optString("responseId"))) return;
        JSONObject next = copy(state); next.put("responseId",responseId);
        commit(next,false);
    }

    /** Commit the terminal event's output before parsing its JSON into review fields.
     * A process death after this write can recover the result without any network. */
    synchronized void received(Run run, String raw, JSONObject metadata) throws Exception {
        requireRun(run);
        JSONObject next = copy(state);
        next.put("stage","received").put("acceptedUnknown",false)
            .put("receipt",new JSONObject().put("text",raw).put("metadata",metadata));
        commit(next,true);
    }

    private static void recoverReceipt(JSONObject next) throws Exception {
        JSONObject receipt = next.getJSONObject("receipt");
        try { setResult(next,MealEstimator.resultFromReceipt(receipt.getString("text"),receipt.getJSONObject("metadata"))); }
        catch (Exception invalid) {
            next.put("state","failed").put("stage","terminal").put("acceptedUnknown",false)
                .put("message","服务已返回结果，但格式无法用于食记；原内容仍保留。");
            next.remove("receipt");
        }
    }

    private static void setResult(JSONObject next, JSONObject result) throws Exception {
        String kind = result.getString("kind");
        String status = "clarify".equals(kind) ? "clarify" : "completed";
        JSONArray notes = result.optJSONArray("photo_notes");
        result.remove("photo_notes");
        JSONObject request = next.getJSONObject("request");
        // A text-only follow-up can keep prior notes, never replace them.
        if (!"clarify".equals(kind)) forgetNotes(next);
        else if (!request.optBoolean("usePhotoNotes")) {
            forgetNotes(next);
            // Only dispatch() sets selectedModel, and every new attempt resets it.
            if (next.has("selectedModel") && validNotes(notes,request)) next.put("photoNotes",notes);
        }
        next.put("state",status).put("result",result).put("acceptedUnknown",false).put("stage","terminal");
        request.put("question","clarify".equals(kind) ? result.getString("question") : "");
        request.put("answer","");
        next.remove("receipt"); next.remove("message");
    }

    synchronized void completed(Run run, JSONObject result) throws Exception {
        requireRun(run);
        JSONObject next = copy(state); setResult(next,result); commit(next,true);
    }

    private static void interrupt(JSONObject next, String why) throws Exception {
        next.put("state","interrupted").put("message",why + (next.optBoolean("acceptedUnknown")
            ? " 服务可能已经收到请求或产生用量。该接口无法续取上一次结果；重新估算须经你确认。"
            : " 尚未确认发送；本次内容已保留，请手动重试。"));
        next.remove("receipt");
    }

    synchronized void failed(Run run, Exception failure) {
        if (!isRun(run)) return;
        try {
            JSONObject next = copy(state);
            if (next.optJSONObject("receipt") != null) recoverReceipt(next);
            else {
                // Platform/runtime exception text is not safe UI or session
                // data. Only pass through the estimator's handled failures.
                String message = failure instanceof RuntimeException
                    ? "估算过程意外中断（APP_ERROR），本次内容仍保留。"
                    : failure.getMessage();
                if (message == null || message.trim().isEmpty()) message = "估算未完成，本次内容仍保留。";
                if (message.length() > 600) message = message.substring(0,600);
                // The server may have used the request; never interpret a broken
                // stream as a definitive rejection (or permission to upload again).
                if (next.optBoolean("acceptedUnknown") && !MealEstimator.terminalFailure(failure)) interrupt(next,message);
                else next.put("state","failed").put("acceptedUnknown",false).put("message",message);
            }
            commit(next,true);
        } catch (Exception storage) {
            storageBlocked = true;
            changed();
        }
    }

    synchronized void cancelNotification(String id,String attempt) throws Exception {
        if (running() && id != null && attempt != null && id.equals(state.optString("id"))
                && attempt.equals(state.optString("attemptId"))) cancel(id);
    }

    synchronized void serviceStopped(String id,String attempt,String reason) {
        if (!running() || id == null || attempt == null || !id.equals(state.optString("id"))
            || !attempt.equals(state.optString("attemptId"))) return;
        MealEstimator.Operation operation = liveEstimate;
        try {
            JSONObject next = copy(state);
            if (next.optJSONObject("receipt") != null) recoverReceipt(next);
            else interrupt(next,reason);
            commit(next,true);
        } catch (Exception ignored) {
            storageBlocked = true;
            changed();
        }
        if (operation != null) operation.cancel();
    }
}
