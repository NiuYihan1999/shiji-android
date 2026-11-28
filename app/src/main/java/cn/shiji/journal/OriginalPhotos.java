package cn.shiji.journal;

import android.content.Context;
import android.content.ContentResolver;
import android.content.res.AssetFileDescriptor;
import android.database.Cursor;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.graphics.ColorSpace;
import android.graphics.ImageDecoder;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.provider.MediaStore;
import android.provider.OpenableColumns;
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
import java.util.UUID;
import java.util.concurrent.Semaphore;

/** Exact bytes from the granted provider, kept only in this process's private cache.
 *  Opaque handles are the only media references passed to the trusted document. */
public final class OriginalPhotos {
    private static final String ORIGIN = "https://appassets.androidplatform.net";
    private static final String SESSION_ROOT = "journal-originals";
    private static final Semaphore PREVIEW_SLOTS = new Semaphore(1);
    private final Context context;
    private final File dir;
    private final Map<String, Entry> photos = new HashMap<>();
    private boolean closed;
    private int generation;

    private static class Entry {
        final File file;
        final String name, mime, id;
        final long size;
        Entry(File file, String name, String mime, String id) {
            this.file = file; this.name = name; this.mime = mime; this.id = id; this.size = file.length();
        }
    }

    public OriginalPhotos(Context context) {
        this.context = context.getApplicationContext();
        File root = new File(this.context.getCacheDir(), SESSION_ROOT);
        // A killed process cannot have live consumers; avoid retaining abandoned media indefinitely.
        File[] abandoned = root.listFiles();
        if (abandoned != null) for (File f : abandoned) {
            if (System.currentTimeMillis() - f.lastModified() > 24L * 60 * 60 * 1000)
                removeTree(f);
        }
        dir = new File(root, UUID.randomUUID().toString());
    }

    private static void removeTree(File f) {
        File[] files = f.listFiles();
        if (files != null) for (File child : files) removeTree(child);
        f.delete();
    }

    /** Provider grants may be short-lived, so copy immediately on a worker.
     * No pixel transformation, metadata stripping, byte limit, or re-encoding occurs here. */
    JSONObject add(Uri source) throws Exception {
        final int epoch;
        synchronized (this) {
            if (closed) throw new IOException("照片会话已关闭");
            if (!dir.isDirectory() && !dir.mkdirs()) throw new IOException("无法创建照片缓存");
            epoch = generation;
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
        File output = new File(dir, id);
        boolean retained = false;
        try {
            try (InputStream in = originalStream(resolver, source);
                 FileOutputStream out = new FileOutputStream(output)) {
                byte[] buffer = new byte[64 * 1024];
                int n;
                while ((n = in.read(buffer)) != -1) {
                    synchronized (this) {
                        if (closed || epoch != generation) throw new IOException("照片会话已关闭");
                    }
                    if (Thread.currentThread().isInterrupted()) throw new IOException("读取照片已取消");
                    out.write(buffer, 0, n);
                }
            }
            if (output.length() == 0) throw new IOException("照片为空");
            Entry entry = new Entry(output, name, identifyImage(output, mime), id);
            synchronized (this) {
                if (closed || epoch != generation) throw new IOException("照片会话已关闭");
                photos.put(id, entry);
                retained = true;
                return describe(id);
            }
        } finally {
            if (!retained) output.delete();
            synchronized (this) { if (closed) dir.delete(); }
        }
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

    public synchronized JSONObject describe(String id) {
        Entry e = photos.get(id);
        if (e == null || closed) return null;
        JSONObject json = new JSONObject();
        try {
            json.put("id", id).put("name", e.name).put("mime", e.mime).put("size", e.size)
                    .put("url", ORIGIN + "/photos/" + id).put("previewUrl", ORIGIN + "/thumbs/" + id);
        } catch (Exception impossible) { throw new IllegalStateException(impossible); }
        return json;
    }

    /** A private file descriptor remains readable on Linux after release unlinks its name. */
    public synchronized InputStream open(String id) throws IOException {
        Entry e = photos.get(id);
        if (e == null || closed) throw new IOException("照片已移除，请重新选择");
        return new FileInputStream(e.file);
    }

    public synchronized void release(String jsonArray) {
        if (jsonArray == null) return;
        try {
            JSONArray ids = new JSONArray(jsonArray);
            for (int i=0; i<ids.length(); i++) {
                Object id = ids.opt(i);
                if (id instanceof String) {
                    Entry e = photos.remove(id);
                    if (e != null) e.file.delete();
                }
            }
        } catch (Exception ignored) { }
    }

    /** Clear media references on renderer loss while allowing a new journal page to load. */
    public synchronized void clear() {
        generation++;
        for (Entry e : photos.values()) e.file.delete();
        photos.clear();
    }

    public synchronized void close() {
        closed = true;
        clear();
        removeTree(dir);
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
                // is bounded for display safety; inference still receives the exact original.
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
        synchronized (this) { entry = closed ? null : photos.get(id); }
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
