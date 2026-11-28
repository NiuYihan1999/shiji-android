package cn.shiji.journal;

import android.content.ContentProvider;
import android.content.ContentValues;
import android.content.Context;
import android.database.Cursor;
import android.database.MatrixCursor;
import android.net.Uri;
import android.os.ParcelFileDescriptor;
import android.provider.OpenableColumns;

import java.io.File;
import java.io.FileNotFoundException;
import java.io.IOException;
import java.util.List;
import java.util.UUID;

/** Supplies individual temporary camera files through URI grants, never a filesystem path. */
public final class PhotoProvider extends ContentProvider {
    private static final String DIRECTORY = "journal-camera";

    static File directory(Context context) {
        return new File(context.getCacheDir(), DIRECTORY);
    }

    static Uri create(Context context) throws IOException {
        File dir = directory(context);
        if (!dir.isDirectory() && !dir.mkdirs()) throw new IOException("Cannot create camera cache");
        File photo = new File(dir, UUID.randomUUID().toString() + ".jpg");
        if (!photo.createNewFile()) throw new IOException("Cannot create camera file");
        return new Uri.Builder().scheme("content")
                .authority(context.getPackageName() + ".photos")
                .appendPath("camera").appendPath(photo.getName()).build();
    }

    static File file(Context context, Uri uri) throws FileNotFoundException {
        if (uri == null || !"content".equals(uri.getScheme())
                || !(context.getPackageName() + ".photos").equals(uri.getAuthority())) {
            throw new FileNotFoundException("Invalid camera URI");
        }
        List<String> parts = uri.getPathSegments();
        if (parts.size() != 2 || !"camera".equals(parts.get(0))
                || !parts.get(1).matches("[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\\.jpg")) {
            throw new FileNotFoundException("Invalid camera path");
        }
        try {
            File dir = directory(context).getCanonicalFile();
            File photo = new File(dir, parts.get(1)).getCanonicalFile();
            if (!dir.equals(photo.getParentFile()) || !photo.isFile()) {
                throw new FileNotFoundException("No matching camera photo");
            }
            return photo;
        } catch (IOException failure) {
            throw new FileNotFoundException("Camera file unavailable");
        }
    }

    @Override public boolean onCreate() { return true; }

    @Override public ParcelFileDescriptor openFile(Uri uri, String mode) throws FileNotFoundException {
        if (!"r".equals(mode) && !"w".equals(mode) && !"wt".equals(mode)
                && !"rw".equals(mode) && !"rwt".equals(mode) && !"wa".equals(mode)) {
            throw new FileNotFoundException("Invalid file mode");
        }
        return ParcelFileDescriptor.open(file(getContext(), uri), ParcelFileDescriptor.parseMode(mode));
    }

    @Override public String getType(Uri uri) {
        try { file(getContext(), uri); return "image/jpeg"; }
        catch (FileNotFoundException error) { return null; }
    }

    @Override public Cursor query(Uri uri, String[] projection, String selection,
                                  String[] selectionArgs, String sortOrder) {
        File photo;
        try { photo = file(getContext(), uri); }
        catch (FileNotFoundException error) { return null; }
        String[] columns = projection == null
                ? new String[]{OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE} : projection;
        MatrixCursor cursor = new MatrixCursor(columns);
        Object[] row = new Object[columns.length];
        for (int i = 0; i < columns.length; i++) {
            if (OpenableColumns.DISPLAY_NAME.equals(columns[i])) row[i] = photo.getName();
            else if (OpenableColumns.SIZE.equals(columns[i])) row[i] = photo.length();
        }
        cursor.addRow(row);
        return cursor;
    }

    @Override public Uri insert(Uri uri, ContentValues values) {
        throw new UnsupportedOperationException();
    }
    @Override public int update(Uri uri, ContentValues values, String selection, String[] args) {
        throw new UnsupportedOperationException();
    }
    @Override public int delete(Uri uri, String selection, String[] args) {
        throw new UnsupportedOperationException();
    }
}
