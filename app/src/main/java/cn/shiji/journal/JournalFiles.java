package cn.shiji.journal;

import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.ClipData;
import android.content.Intent;
import android.content.Context;
import android.net.Uri;
import android.provider.MediaStore;
import android.util.Base64;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.widget.Toast;

import java.io.File;
import java.io.IOException;
import java.io.OutputStream;
import java.util.LinkedHashSet;
import java.util.Locale;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.function.Consumer;
import org.json.JSONArray;
import org.json.JSONObject;

/** Activity-scoped WebView file chooser and Storage Access Framework operations. */
public final class JournalFiles {
    private static final int SAVE = 7343;
    private static final int GRANTS = Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_GRANT_WRITE_URI_PERMISSION;
    private final Activity activity;
    private final Context context;
    private final OriginalPhotos originals;
    private final ExecutorService decoder = Executors.newSingleThreadExecutor();
    private int nextRequest = 16000;
    private int pendingPicker;
    private boolean pickerCamera;
    private volatile int generation;
    private ValueCallback<Uri[]> chooser;
    private Uri cameraUri;
    private Consumer<JSONObject> photoCallback;
    private String pendingSave;
    private volatile boolean disposed;

    public JournalFiles(Activity activity, OriginalPhotos originals) {
        this.originals = originals;
        this.activity = activity;
        this.context = activity.getApplicationContext();
        // Reap photos left behind if the OS killed the app during a prior activity.
        File[] photos = PhotoProvider.directory(activity).listFiles();
        if (photos != null) for (File photo : photos) {
            if (System.currentTimeMillis() - photo.lastModified() > 24L * 60 * 60 * 1000) photo.delete();
        }
    }

    public boolean choose(WebChromeClient.FileChooserParams params, ValueCallback<Uri[]> callback) {
        if (disposed) { callback.onReceiveValue(null); return true; }
        cancelPending();
        chooser = callback;
        boolean images = false;
        for (String accept : params.getAcceptTypes()) {
            if (accept != null && accept.toLowerCase(Locale.ROOT).contains("image/")) images = true;
        }
        // Images are selected by the dedicated native bridge, never by WebView file inputs.
        if (images) {
            finish(null);
            toast("请使用食记的相册或拍照按钮");
            return true;
        }
        Intent open = new Intent(Intent.ACTION_OPEN_DOCUMENT);
        open.addCategory(Intent.CATEGORY_OPENABLE);
        // JSON providers may report JSON files as plain text, binary, or unknown.
        // The existing import code validates contents before merge, so allow all documents here.
        open.setType("*/*");
        open.putExtra(Intent.EXTRA_ALLOW_MULTIPLE,
                params.getMode() == WebChromeClient.FileChooserParams.MODE_OPEN_MULTIPLE);
        open.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
        try {
            pendingPicker = newPickerRequest();
            pickerCamera = false;
            activity.startActivityForResult(open, pendingPicker);
        } catch (ActivityNotFoundException | SecurityException unavailable) {
            cancelPending();
            toast("无法打开文件选择器");
        }
        return true;
    }

    /** Native photo flow. No photo data enters the WebView bridge: only opaque references. */
    public void pickPhotos(boolean camera, Consumer<JSONObject> callback) {
        activity.runOnUiThread(() -> {
            if (disposed) { callback.accept(photoResult(null, "照片选择器已关闭", null)); return; }
            cancelPending();
            photoCallback = callback;
            pendingPicker = newPickerRequest();
            pickerCamera = camera;
            if (camera) {
                try {
                    cameraUri = PhotoProvider.create(activity);
                    Intent launch = new Intent(MediaStore.ACTION_IMAGE_CAPTURE);
                    launch.putExtra(MediaStore.EXTRA_OUTPUT, cameraUri);
                    launch.setClipData(ClipData.newRawUri("photo", cameraUri));
                    launch.addFlags(GRANTS);
                    activity.startActivityForResult(launch, pendingPicker);
                } catch (IOException | ActivityNotFoundException | SecurityException unavailable) {
                    pendingPicker = 0;
                    removeCamera();
                    finishPhotos(photoResult(null, "相机不可用，请从相册选择照片", null));
                }
                return;
            }
            // A platform Photo Picker exists on Android 13+ and many earlier modular devices.
            // The platform owns the per-selection maximum. The page can select additional batches.
            Intent launch = new Intent(MediaStore.ACTION_PICK_IMAGES);
            launch.setType("image/*");
            launch.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
            int max = 150;
            try { max = MediaStore.getPickImagesMaxLimit(); }
            catch (RuntimeException | LinkageError unavailable) { }
            if (max > 1) launch.putExtra(MediaStore.EXTRA_PICK_IMAGES_MAX, max);
            if (startPicker(launch)) return;
            // AndroidX-compatible system backport action (no library dependency).
            Intent fallback = new Intent("androidx.activity.result.contract.action.PICK_IMAGES");
            fallback.setType("image/*").addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
            fallback.putExtra("androidx.activity.result.contract.extra.PICK_IMAGES_MAX", max);
            if (startPicker(fallback)) return;
            // Older devices use the native gallery (not the SAF document browser).
            Intent gallery = new Intent(Intent.ACTION_PICK, MediaStore.Images.Media.EXTERNAL_CONTENT_URI);
            gallery.setDataAndType(MediaStore.Images.Media.EXTERNAL_CONTENT_URI, "image/*");
            gallery.putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true);
            gallery.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
            if (startPicker(gallery)) return;
            gallery.setType("image/*");
            if (startPicker(gallery)) return;
            pendingPicker = 0;
            finishPhotos(photoResult(null, "找不到系统相册", null));
        });
    }

    private boolean startPicker(Intent intent) {
        try { activity.startActivityForResult(intent, pendingPicker); return true; }
        catch (ActivityNotFoundException | SecurityException | IllegalArgumentException unavailable) { return false; }
    }

    private static JSONObject photoResult(JSONArray photos, String error, String warning) {
        JSONObject result = new JSONObject();
        try {
            result.put("photos", photos == null ? new JSONArray() : photos);
            if (error != null) result.put("error", error);
            if (warning != null) result.put("warning", warning);
        } catch (Exception impossible) { throw new IllegalStateException(impossible); }
        return result;
    }

    private void finishPhotos(JSONObject result) {
        Consumer<JSONObject> callback = photoCallback;
        photoCallback = null;
        if (callback != null) callback.accept(result);
    }

    private int newPickerRequest() {
        if (nextRequest >= 32000) nextRequest = 16000;
        return nextRequest++;
    }

    /** Called on any thread by the JavaScript bridge. Only one save picker may be open. */
    public void save(String name, String mime, String base64) {
        activity.runOnUiThread(() -> {
            if (disposed) return;
            if (pendingSave != null) { toast("请先完成当前文件保存"); return; }
            if (name == null || base64 == null) { toast("文件导出失败"); return; }
            String filename = name.replace('/', '_').replace('\\', '_');
            String contentType;
            if (filename.toLowerCase(Locale.ROOT).endsWith(".json")) {
                contentType = "application/json";
            } else if (filename.toLowerCase(Locale.ROOT).endsWith(".xlsx")) {
                contentType = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
            } else {
                toast("不支持此导出文件格式");
                return;
            }
            pendingSave = base64;
            Intent create = new Intent(Intent.ACTION_CREATE_DOCUMENT);
            create.addCategory(Intent.CATEGORY_OPENABLE);
            create.setType(contentType);
            create.putExtra(Intent.EXTRA_TITLE, filename);
            create.addFlags(Intent.FLAG_GRANT_WRITE_URI_PERMISSION);
            try { activity.startActivityForResult(create, SAVE); }
            catch (ActivityNotFoundException | SecurityException unavailable) {
                pendingSave = null;
                toast("无法打开保存文件选择器");
            }
        });
    }

    public void onActivityResult(int request, int result, Intent data) {
        if (pendingPicker != 0 && request == pendingPicker) {
            pendingPicker = 0;
            if (pickerCamera) {
                Uri photo = cameraUri;
                if (photo == null) { finishPhotos(photoResult(null, "拍摄照片已失效，请重试", null)); return; }
                try {
                    activity.revokeUriPermission(photo, GRANTS);
                    if (result == Activity.RESULT_OK && PhotoProvider.file(activity, photo).length() > 0) {
                        cameraUri = null; // transfer ownership to worker
                        handleImages(new Uri[]{photo}, photo);
                        return;
                    }
                    if (result == Activity.RESULT_OK) toast("未获得拍摄照片");
                } catch (Exception error) { toast("无法读取拍摄照片"); }
                removeCamera();
                finishPhotos(photoResult(null, result == Activity.RESULT_OK ? "未能读取拍摄照片，请重试" : null, null));
            } else {
                if (result != Activity.RESULT_OK || data == null) {
                    if (photoCallback != null) finishPhotos(photoResult(null, null, null));
                    else finish(null);
                    return;
                }
                LinkedHashSet<Uri> files = new LinkedHashSet<>();
                ClipData clip = data.getClipData();
                if (clip != null) {
                    for (int i = 0; i < clip.getItemCount(); i++)
                        addDocument(files, clip.getItemAt(i).getUri());
                }
                addDocument(files, data.getData());
                Uri[] chosen = files.isEmpty() ? null : files.toArray(new Uri[0]);
                if (photoCallback != null) {
                    if (chosen != null) handleImages(chosen, null);
                    else finishPhotos(photoResult(null, null, null));
                } else finish(chosen);
            }
        } else if (request == SAVE) {
            String encoded = pendingSave;
            pendingSave = null;
            if (encoded == null || result != Activity.RESULT_OK || data == null) return;
            Uri destination = data.getData();
            if (destination == null || !"content".equals(destination.getScheme())) {
                toast("无法取得保存位置");
                return;
            }
            // Keep encoding and disk I/O off the UI thread, including remote document providers.
            new Thread(() -> {
                try {
                    byte[] bytes = Base64.decode(encoded, Base64.DEFAULT);
                    try (OutputStream output = activity.getContentResolver().openOutputStream(destination, "wt")) {
                        if (output == null) throw new IOException("No output stream");
                        output.write(bytes);
                    }
                    activity.runOnUiThread(() -> { if (!disposed) toast("文件已保存"); });
                } catch (Exception failure) {
                    activity.runOnUiThread(() -> { if (!disposed) toast("保存文件失败，请重试"); });
                }
            }, "journal-file-export").start();
        }
    }

    /** Stage all selected provider streams unchanged. A failed or unsupported display preview
     * does not alter the selected original or keep a valid original out of the request. */
    private void handleImages(Uri[] selected, Uri ownedCamera) {
        final int ticket = generation;
        toast("正在准备原始照片…");
        decoder.execute(() -> {
            JSONArray prepared = new JSONArray();
            JSONArray ids = new JSONArray();
            int failed = 0;
            try {
                for (Uri source : selected) {
                    if (disposed || ticket != generation) break;
                    try {
                        JSONObject photo = originals.add(source);
                        prepared.put(photo);
                        ids.put(photo.getString("id"));
                    } catch (Exception | OutOfMemoryError failure) {
                        failed++;
                    }
                }
            } finally {
                if (ownedCamera != null) deleteCamera(ownedCamera);
            }
            if (disposed || ticket != generation) {
                originals.release(ids.toString());
                return;
            }
            final int failures = failed;
            activity.runOnUiThread(() -> {
                if (disposed || ticket != generation || photoCallback == null) {
                    originals.release(ids.toString());
                    return;
                }
                String error = failures > 0 && prepared.length() == 0
                        ? "无法读取照片原始文件，请检查存储空间或重新选择" : null;
                String warning = failures > 0 && prepared.length() > 0
                        ? failures + " 张照片无法读取，已保留其他原始照片" : null;
                if (warning != null) toast(warning);
                finishPhotos(photoResult(prepared, error, warning));
            });
        });
    }

    private void addDocument(LinkedHashSet<Uri> results, Uri uri) {
        if (uri != null && "content".equals(uri.getScheme())
                && !(activity.getPackageName() + ".photos").equals(uri.getAuthority())) {
            results.add(uri);
        }
    }

    private void finish(Uri[] data) {
        ValueCallback<Uri[]> callback = chooser;
        chooser = null;
        if (callback != null) callback.onReceiveValue(data);
    }

    private void removeCamera() {
        if (cameraUri == null) return;
        deleteCamera(cameraUri);
        cameraUri = null;
    }

    private void deleteCamera(Uri photo) {
        try {
            context.revokeUriPermission(photo, GRANTS);
        } catch (Exception ignored) { }
        try { PhotoProvider.file(context, photo).delete(); }
        catch (Exception ignored) { }
    }

    /** Cancel pending WebView upload; does not interfere with an active save picker. */
    public void cancelPending() {
        generation++;
        pendingPicker = 0;
        finish(null);
        finishPhotos(photoResult(null, null, null));
        removeCamera();
    }

    /** Release a dead renderer's camera/chooser callbacks and keep an active system export. */
    public void releaseRenderer() {
        chooser = null;
        photoCallback = null;
        cancelPending();
        originals.clear();
    }

    public void dispose() {
        disposed = true;
        cancelPending();
        pendingSave = null;
        decoder.shutdown(); // let queued tasks perform cleanup, never deliver stale results
        originals.close();
    }

    private void toast(String message) { Toast.makeText(activity, message, Toast.LENGTH_SHORT).show(); }
}
