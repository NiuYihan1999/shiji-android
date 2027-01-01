package cn.shiji.journal;

import android.content.Context;
import android.content.ContentResolver;
import android.content.res.AssetFileDescriptor;
import android.database.Cursor;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.graphics.Canvas;
import android.graphics.Color;
import android.graphics.ColorSpace;
import android.graphics.ImageDecoder;
import android.graphics.Paint;
import android.graphics.Rect;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.provider.MediaStore;
import android.provider.OpenableColumns;
import android.util.AtomicFile;
import android.webkit.MimeTypeMap;
import android.webkit.WebResourceResponse;
import org.json.JSONArray;
import org.json.JSONObject;

import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.DataInputStream;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.util.Collections;
import java.util.HashMap;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.ArrayList;
import java.util.List;
import java.util.HashSet;
import java.util.UUID;
import java.util.concurrent.Semaphore;

/** Exact provider bytes in the active estimate's private, non-backup storage.
 *  Media handles survive Activity/WebView and application-process recreation. */
public final class OriginalPhotos {
    private static final String ORIGIN = "https://appassets.androidplatform.net";
    private static final String SESSION_ROOT = "estimate-originals-v1";
    private static final int FAST_SIDE = 1600;
    private static final Semaphore PREVIEW_SLOTS = new Semaphore(1);
    private final Context context;
    private final File root;
    private final File fastCache;
    private File dir;
    private String session;
    private final Map<String, Entry> photos = new HashMap<>();

    private static class Entry {
        final File file;
        final String name, mime, id;
        final long size, epoch;
        boolean pending;
        Entry(File file, String name, String mime, String id, long epoch, boolean pending) {
            this.file = file; this.name = name; this.mime = mime; this.id = id;
            this.size = file.length(); this.epoch = epoch; this.pending = pending;
        }
    }

    public OriginalPhotos(Context context) {
        this.context = context.getApplicationContext();
        root = new File(this.context.getNoBackupFilesDir(), SESSION_ROOT);
        fastCache = new File(this.context.getCacheDir(), "estimate-fast-uploads-v1");
    }

    static boolean safeId(String id) {
        return id != null && id.matches("[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}");
    }

    /** Only EstimateSessions changes the active directory. No Activity owns these files. */
    synchronized void activate(String sessionId) {
        session = sessionId;
        dir = safeId(sessionId) ? new File(root, sessionId) : null;
        photos.clear();
        if (dir == null) return;
        File[] contents = dir.listFiles();
        if (contents == null) return;
        Set<String> descriptors = new HashSet<>();
        for (File candidate : contents) {
            String basename = candidate.getName();
            int marker = basename.indexOf(".json");
            if (marker < 0) continue;
            String id = basename.substring(0,marker);
            if (safeId(id)) descriptors.add(id);
        }
        for (String id : descriptors) {
            try {
                File sidecar = new File(dir,id + ".json");
                JSONObject data = new JSONObject(new String(new AtomicFile(sidecar).readFully(),
                    java.nio.charset.StandardCharsets.UTF_8));
                File bytes = new File(dir, id + ".original");
                if (!id.equals(data.getString("id")) || !bytes.isFile() || bytes.length() <= 0
                    || bytes.length() != data.getLong("size")) continue;
                photos.put(id, new Entry(bytes, data.getString("name"), data.getString("mime"), id,
                    data.optLong("epoch"), data.optBoolean("pending")));
            } catch (Exception ignored) { /* Preserve requested descriptors; missing originals are reported. */ }
        }
    }

    private static void removeTree(File f) {
        File[] files = f.listFiles();
        if (files != null) for (File child : files) removeTree(child);
        f.delete();
    }

    private static File metaFile(Entry e) { return new File(e.file.getParentFile(), e.id + ".json"); }

    private static void persistEntry(Entry e) throws Exception {
        AtomicFile file = new AtomicFile(metaFile(e));
        byte[] data = new JSONObject().put("id",e.id).put("name",e.name).put("mime",e.mime)
            .put("size",e.size).put("epoch",e.epoch).put("pending",e.pending).toString()
            .getBytes(java.nio.charset.StandardCharsets.UTF_8);
        FileOutputStream out = null;
        try {
            out = file.startWrite();
            out.write(data);
            out.getFD().sync();
            file.finishWrite(out);
        } catch (Exception failure) {
            if (out != null) file.failWrite(out);
            throw failure;
        }
    }

    /** Provider grants may be short-lived: copy unchanged bytes immediately, sync, and
     * publish the handle only after the complete file and its sidecar are durable. */
    JSONObject add(Uri source, String sessionId, long epoch) throws Exception {
        final File target;
        synchronized (this) {
            if (dir == null || !sessionId.equals(session)) throw new IOException("照片会话已结束");
            if (!dir.isDirectory() && !dir.mkdirs()) throw new IOException("无法创建原图存储");
            target = dir;
        }
        ContentResolver resolver = context.getContentResolver();
        String name = null;
        String mime = resolver.getType(source);
        try (Cursor cursor = resolver.query(source, new String[]{OpenableColumns.DISPLAY_NAME}, null, null, null)) {
            if (cursor != null && cursor.moveToFirst()) name = cursor.getString(0);
        } catch (RuntimeException ignored) { }
        if (mime == null || !mime.toLowerCase(Locale.ROOT).startsWith("image/")) {
            if (name != null && name.lastIndexOf('.') >= 0) {
                String suffix = name.substring(name.lastIndexOf('.') + 1).toLowerCase(Locale.ROOT);
                String inferred = MimeTypeMap.getSingleton().getMimeTypeFromExtension(suffix);
                if (inferred != null && inferred.startsWith("image/")) mime = inferred;
            }
        }
        if (mime == null || mime.isEmpty()) mime = "application/octet-stream";
        final String id = UUID.randomUUID().toString();
        if (name == null || name.isEmpty()) {
            String ext = MimeTypeMap.getSingleton().getExtensionFromMimeType(mime);
            name = "photo-" + id + (ext == null ? "" : "." + ext);
        }
        if (name.length() > 512) name = name.substring(0, 512);
        File partial = new File(target, id + ".part");
        File output = new File(target, id + ".original");
        Entry entry = null;
        boolean retained = false;
        try {
            try (InputStream in = originalStream(resolver, source);
                 FileOutputStream out = new FileOutputStream(partial)) {
                byte[] buffer = new byte[64 * 1024];
                int n;
                while ((n = in.read(buffer)) != -1) {
                    synchronized (this) {
                        if (!sessionId.equals(session)) throw new IOException("照片会话已结束");
                    }
                    if (Thread.currentThread().isInterrupted()) throw new IOException("读取照片已取消");
                    out.write(buffer, 0, n);
                }
                out.getFD().sync();
            }
            if (partial.length() == 0) throw new IOException("照片为空");
            if (!partial.renameTo(output)) throw new IOException("无法保存照片原始文件");
            entry = new Entry(output, name, identifyImage(output, mime), id, epoch, true);
            synchronized (this) {
                if (!sessionId.equals(session)) throw new IOException("照片会话已结束");
                persistEntry(entry);
                photos.put(id, entry);
                retained = true;
                return descriptor(entry);
            }
        } finally {
            partial.delete();
            if (!retained) {
                output.delete();
                if (entry != null) new AtomicFile(metaFile(entry)).delete();
            }
        }
    }

    /** A complete staged copy can be recovered if the process stops between import
     * and the session transaction. Only the current session/content epoch qualifies. */
    synchronized List<JSONObject> pending(long epoch) {
        List<JSONObject> result = new ArrayList<>();
        for (Entry e : photos.values()) if (e.pending && e.epoch == epoch) result.add(descriptor(e));
        return result;
    }

    synchronized void markAttached(String id) {
        Entry e = photos.get(id);
        if (e != null && e.pending) {
            e.pending = false;
            try { persistEntry(e); }
            catch (Exception ignored) { e.pending = true; }
        }
    }

    private void deleteEntry(Entry e) {
        // Delete the recovery sidecar first, so a partially cleaned copy cannot reappear.
        new AtomicFile(metaFile(e)).delete();
        e.file.delete();
        photos.remove(e.id);
    }

    synchronized void release(String id) {
        Entry e = photos.get(id);
        if (e != null) deleteEntry(e);
    }

    synchronized void prune(Set<String> retain) {
        for (Entry e : new ArrayList<>(photos.values()))
            if (!retain.contains(e.id)) deleteEntry(e);
    }

    /** Only on cold load: there are no live importers or undo callbacks. Reap orphan
     * partial files/directories created by this feature, never unrelated app data. */
    synchronized void startupCleanup(Set<String> retain) {
        // Request-scoped files can survive process death, never a live request on cold load.
        File[] abandoned = fastCache.listFiles();
        if (abandoned != null) for (File copy : abandoned) copy.delete();
        prune(retain);
        File[] folders = root.listFiles();
        if (folders != null) for (File folder : folders)
            if (safeId(folder.getName()) && !folder.getName().equals(session)) removeTree(folder);
        File[] contents = dir == null ? null : dir.listFiles();
        if (contents != null) for (File file : contents) {
            String n = file.getName();
            if (n.endsWith(".part")) file.delete();
            else if (n.endsWith(".original")) {
                String id = n.substring(0, n.length() - ".original".length());
                if (!retain.contains(id) && !photos.containsKey(id)) file.delete();
            }
        }
    }

    synchronized void discardSession(String sessionId) {
        if (sessionId.equals(session)) activate(null);
        if (safeId(sessionId)) removeTree(new File(root, sessionId));
    }

    // Some galleries report a generic MIME type; a camera may supply HEIC bytes
    // at its assigned JPEG output URI. Inspect only the header, never change the original.
    private static String identifyImage(File file, String declared) throws IOException {
        byte[] header = new byte[(int)Math.min(12L, file.length())];
        try (DataInputStream in = new DataInputStream(new FileInputStream(file))) { in.readFully(header); }
        if (header.length >= 3 && (header[0] & 255) == 255 && (header[1] & 255) == 216 && (header[2] & 255) == 255)
            return "image/jpeg";
        if (header.length >= 8 && (header[0] & 255) == 137 && header[1] == 80 && header[2] == 78 && header[3] == 71
                && header[4] == 13 && header[5] == 10 && header[6] == 26 && header[7] == 10) return "image/png";
        String text = new String(header, java.nio.charset.StandardCharsets.ISO_8859_1);
        if (text.startsWith("GIF87a") || text.startsWith("GIF89a")) return "image/gif";
        if (text.startsWith("RIFF") && text.startsWith("WEBP", 8)) return "image/webp";
        if (text.startsWith("ftyp", 4) && text.length() == 12) {
            String brand = text.substring(8);
            if (brand.equals("avif") || brand.equals("avis")) return "image/avif";
            if (brand.equals("mif1") || brand.equals("msf1") || brand.startsWith("hei") || brand.startsWith("hev"))
                return "image/heif";
        }
        return "image/jpg".equalsIgnoreCase(declared) ? "image/jpeg" : declared;
    }

    private static InputStream originalStream(ContentResolver resolver, Uri source) throws IOException {
        // API 31+ allows explicitly opting out of compatible-media transcoding.
        // This intentionally does not request access to location that Android has redacted.
        if (Build.VERSION.SDK_INT >= 31) {
            try {
                Bundle opts = new Bundle();
                opts.putBoolean(MediaStore.EXTRA_ACCEPT_ORIGINAL_MEDIA_FORMAT, true);
                AssetFileDescriptor afd = resolver.openTypedAssetFileDescriptor(source, "*/*", opts);
                if (afd != null) {
                    try { return afd.createInputStream(); }
                    catch (IOException e) { afd.close(); throw e; }
                }
            } catch (IOException | RuntimeException ignored) {
                // Some gallery/camera providers do not implement typed opens.
            }
        }
        InputStream in = resolver.openInputStream(source);
        if (in == null) throw new IOException("无法读取照片原始文件");
        return in;
    }

    private static JSONObject descriptor(Entry e) {
        JSONObject json = new JSONObject();
        try {
            json.put("id", e.id).put("name", e.name).put("mime", e.mime).put("size", e.size)
                .put("url", ORIGIN + "/photos/" + e.id).put("previewUrl", ORIGIN + "/thumbs/" + e.id);
        } catch (Exception impossible) { throw new IllegalStateException(impossible); }
        return json;
    }

    public synchronized JSONObject describe(String id) {
        Entry e = photos.get(id);
        return e == null ? null : descriptor(e);
    }

    public synchronized InputStream open(String id) throws IOException {
        Entry e = photos.get(id);
        if (e == null) throw new IOException("照片已移除，请重新选择");
        return new FileInputStream(e.file);
    }

    /** The caller owns the temporary JPEG until this request (including retries) ends.
     * Null means the original is already small or the JPEG would not save bytes. */
    File fastCopy(String id) throws IOException {
        Entry entry;
        synchronized (this) { entry = photos.get(id); }
        if (entry == null || entry.file.length() != entry.size)
            throw new IOException("原图已失效，请重新选择。");
        try {
            PREVIEW_SLOTS.acquire();
        } catch (InterruptedException interrupted) {
            Thread.currentThread().interrupt();
            throw new java.io.InterruptedIOException("已取消快速上传。");
        }
        Bitmap decoded = null, rendered = null;
        File copy = null;
        boolean keep = false;
        try {
            BitmapFactory.Options bounds = new BitmapFactory.Options();
            bounds.inJustDecodeBounds = true;
            BitmapFactory.decodeFile(entry.file.getPath(), bounds);
            int longest = Math.max(bounds.outWidth, bounds.outHeight);
            if (bounds.outWidth < 1 || bounds.outHeight < 1) throw new IOException("无法读取图片尺寸");
            if (longest <= FAST_SIDE && entry.size <= 256 * 1024L) return null;
            if (Build.VERSION.SDK_INT >= 28) {
                // ImageDecoder applies EXIF orientation before returning the bitmap.
                decoded = ModernPreview.decode(entry.file, FAST_SIDE);
            } else {
                // Power-of-two subsampling before the exact resize, including panoramas.
                bounds.inJustDecodeBounds = false;
                bounds.inPreferredConfig = Bitmap.Config.ARGB_8888;
                bounds.inSampleSize = 1;
                while (longest / bounds.inSampleSize >= 2 * FAST_SIDE ||
                        (long) bounds.outWidth * bounds.outHeight / bounds.inSampleSize / bounds.inSampleSize > 5_000_000L)
                    bounds.inSampleSize *= 2;
                decoded = BitmapFactory.decodeFile(entry.file.getPath(), bounds);
                if (decoded != null) decoded = orientLegacy(decoded, entry.file);
            }
            if (decoded == null) throw new IOException("无法解码图片");
            int w = decoded.getWidth(), h = decoded.getHeight();
            double scale = Math.min(1d, (double) FAST_SIDE / Math.max(w, h));
            if (scale < 1d || decoded.hasAlpha()) {
                int width = Math.max(1, (int) Math.round(w * scale));
                int height = Math.max(1, (int) Math.round(h * scale));
                rendered = Bitmap.createBitmap(width, height, Bitmap.Config.ARGB_8888);
                Canvas canvas = new Canvas(rendered);
                canvas.drawColor(Color.WHITE);
                canvas.drawBitmap(decoded, null, new Rect(0, 0, width, height), new Paint(Paint.FILTER_BITMAP_FLAG));
            }
            if (!fastCache.isDirectory() && !fastCache.mkdirs()) throw new IOException("无法创建上传缓存");
            copy = File.createTempFile("upload-", ".jpg", fastCache);
            try (FileOutputStream out = new FileOutputStream(copy)) {
                Bitmap output = rendered == null ? decoded : rendered;
                if (!output.compress(Bitmap.CompressFormat.JPEG, 85, out)) throw new IOException("无法编码图片");
            }
            long bytes = copy.length();
            if (bytes == 0) throw new IOException("上传副本为空");
            if (bytes >= entry.size) return null;
            keep = true;
            return copy;
        } catch (IOException | RuntimeException | OutOfMemoryError failure) {
            throw new IOException("无法为“" + entry.name + "”生成快速上传副本，请关闭快速上传后重试或更换照片。", failure);
        } finally {
            if (!keep && copy != null) copy.delete();
            if (rendered != null) rendered.recycle();
            if (decoded != null) decoded.recycle();
            PREVIEW_SLOTS.release();
        }
    }

    /** Recognized local URLs never fall through to network or external files. */
    public WebResourceResponse serve(Uri url) {
        if (url == null || !"https".equals(url.getScheme()) || !"appassets.androidplatform.net".equals(url.getAuthority()))
            return null;
        java.util.List<String> path = url.getPathSegments();
        if (path.isEmpty() || !("photos".equals(path.get(0)) || "thumbs".equals(path.get(0)))) return null;
        if (path.size() != 2 || url.getQuery() != null) return missing();
        final boolean thumb = "thumbs".equals(path.get(0));
        Entry e;
        synchronized (this) { e = photos.get(path.get(1)); }
        if (e == null) return missing();
        String mime = e.mime.toLowerCase(Locale.ROOT);
        try {
            if (!thumb && ("image/jpeg".equals(mime) || "image/png".equals(mime)
                    || "image/webp".equals(mime) || "image/gif".equals(mime))) {
                BitmapFactory.Options bounds = new BitmapFactory.Options();
                bounds.inJustDecodeBounds = true;
                BitmapFactory.decodeFile(e.file.getPath(), bounds);
                // Keep full resolution for ordinary supported originals. A very large decode
                // is bounded for display safety, independently of upload settings.
                if (mime.equals(bounds.outMimeType) && bounds.outWidth > 0 && bounds.outHeight > 0
                        && (long) bounds.outWidth * bounds.outHeight <= 24_000_000L
                        && Math.max(bounds.outWidth, bounds.outHeight) <= 8192)
                    return response(mime, open(e.id));
            }
            PREVIEW_SLOTS.acquire();
            try {
                byte[] preview = preview(e.file, thumb ? 480 : 3000);
                return response("image/jpeg", new ByteArrayInputStream(preview));
            } finally { PREVIEW_SLOTS.release(); }
        } catch (Exception | OutOfMemoryError unavailable) {
            if (unavailable instanceof InterruptedException) Thread.currentThread().interrupt();
            return missing();
        }
    }

    private static WebResourceResponse missing() {
        return new WebResourceResponse("text/plain", "UTF-8", 404, "Not Found",
                Collections.singletonMap("Cache-Control", "no-store"), new ByteArrayInputStream(new byte[0]));
    }
    private static WebResourceResponse response(String mime, InputStream data) {
        Map<String, String> headers = new HashMap<>();
        headers.put("Cache-Control", "no-store");
        headers.put("X-Content-Type-Options", "nosniff");
        return new WebResourceResponse(mime, null, 200, "OK", headers, data);
    }

    /** A bounded, EXIF-correct native display bitmap (never replaces the upload file). */
    Bitmap viewerBitmap(String id) throws Exception {
        Entry entry;
        synchronized (this) { entry = photos.get(id); }
        if (entry == null) throw new IOException("照片已移除，请重新选择");
        PREVIEW_SLOTS.acquire();
        try {
            final int maxSide = 4096;
            final long maxPixels = Math.max(2_000_000L,
                    Math.min(10_000_000L, Runtime.getRuntime().maxMemory() / 36));
            Bitmap result;
            if (Build.VERSION.SDK_INT >= 28) {
                result = ModernPreview.decode(entry.file, maxSide, maxPixels);
            } else {
                BitmapFactory.Options opt = new BitmapFactory.Options();
                opt.inJustDecodeBounds = true;
                BitmapFactory.decodeFile(entry.file.getPath(), opt);
                if (opt.outWidth < 1 || opt.outHeight < 1) throw new IOException("系统无法预览此图片");
                opt.inSampleSize = 1;
                while (Math.max(opt.outWidth, opt.outHeight) / opt.inSampleSize > maxSide ||
                        ((long) opt.outWidth / opt.inSampleSize) * (opt.outHeight / opt.inSampleSize) > maxPixels)
                    opt.inSampleSize *= 2;
                opt.inJustDecodeBounds = false;
                opt.inPreferredConfig = Bitmap.Config.ARGB_8888;
                result = BitmapFactory.decodeFile(entry.file.getPath(), opt);
                if (result != null) result = orientLegacy(result, entry.file);
            }
            if (result == null) throw new IOException("系统无法预览此图片");
            return result;
        } finally {
            PREVIEW_SLOTS.release();
        }
    }

    private static Bitmap orientLegacy(Bitmap source, File file) {
        android.graphics.Matrix matrix = new android.graphics.Matrix();
        try {
            android.media.ExifInterface exif = new android.media.ExifInterface(file.getPath());
            switch (exif.getAttributeInt(android.media.ExifInterface.TAG_ORIENTATION, 1)) {
                case 2: matrix.setScale(-1, 1); break;
                case 3: matrix.setRotate(180); break;
                case 4: matrix.setScale(1, -1); break;
                case 5: matrix.setRotate(90); matrix.postScale(-1, 1); break;
                case 6: matrix.setRotate(90); break;
                case 7: matrix.setRotate(-90); matrix.postScale(-1, 1); break;
                case 8: matrix.setRotate(-90); break;
                default: return source;
            }
            Bitmap oriented = Bitmap.createBitmap(source, 0, 0, source.getWidth(), source.getHeight(), matrix, true);
            if (oriented != source) source.recycle();
            return oriented;
        } catch (IOException | RuntimeException ignored) { return source; }
    }

    /** Only the optional display proxy is decoded and encoded; the upload file is untouched. */
    private static byte[] preview(File file, int maxSide) throws IOException {
        Bitmap bitmap = null;
        try {
            if (Build.VERSION.SDK_INT >= 28) bitmap = ModernPreview.decode(file, maxSide);
            else {
                BitmapFactory.Options opt = new BitmapFactory.Options();
                opt.inJustDecodeBounds = true;
                BitmapFactory.decodeFile(file.getPath(), opt);
                opt.inJustDecodeBounds = false;
                opt.inSampleSize = 1;
                while (Math.max(opt.outWidth, opt.outHeight) / opt.inSampleSize > maxSide)
                    opt.inSampleSize *= 2;
                bitmap = BitmapFactory.decodeFile(file.getPath(), opt);
            }
            if (bitmap == null) throw new IOException("系统无法预览此图片");
            ByteArrayOutputStream bytes = new ByteArrayOutputStream();
            if (!bitmap.compress(Bitmap.CompressFormat.JPEG, 88, bytes)) throw new IOException("预览失败");
            return bytes.toByteArray();
        } finally {
            if (bitmap != null) bitmap.recycle();
        }
    }

    private static class ModernPreview {
        static Bitmap decode(File file, int maxSide) throws IOException {
            return decode(file, maxSide, Long.MAX_VALUE);
        }
        static Bitmap decode(File file, int maxSide, long maxPixels) throws IOException {
            return ImageDecoder.decodeBitmap(ImageDecoder.createSource(file), (decoder, info, source) -> {
                int width = info.getSize().getWidth(), height = info.getSize().getHeight();
                int longest = Math.max(width, height);
                double scale = Math.min(1d, Math.min((double) maxSide / longest,
                        Math.sqrt((double) maxPixels / ((long) width * height))));
                if (scale < 1d) {
                    decoder.setTargetSize(Math.max(1, (int)Math.round(width * scale)),
                            Math.max(1, (int)Math.round(height * scale)));
                }
                decoder.setAllocator(ImageDecoder.ALLOCATOR_SOFTWARE);
                decoder.setTargetColorSpace(ColorSpace.get(ColorSpace.Named.SRGB));
            });
        }
    }
}
