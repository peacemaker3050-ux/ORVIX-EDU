package com.allforone.unibot;

import android.content.ContentResolver;
import android.content.ContentUris;
import android.content.ContentValues;
import android.content.Intent;
import android.database.Cursor;
import android.net.Uri;
import android.os.Build;
import android.os.Environment;
import android.provider.MediaStore;
import android.util.Base64;
import android.webkit.MimeTypeMap;
import androidx.core.content.FileProvider;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.util.ArrayList;
import java.util.Collections;
import java.util.Comparator;
import java.util.List;

@CapacitorPlugin(name = "UniBotStorage")
public class UniBotStoragePlugin extends Plugin {
    private static final String SUBFOLDER = "UniBot";
    private static final long MAX_CACHE_BYTES = 500L * 1024L * 1024L; // 500 MB cap

    private String guessMime(String fileName) {
        String ext = "";
        if (fileName != null && fileName.contains(".")) {
            ext = fileName.substring(fileName.lastIndexOf('.') + 1).toLowerCase();
        }
        String mime = MimeTypeMap.getSingleton().getMimeTypeFromExtension(ext);
        return (mime != null && !mime.isEmpty()) ? mime : "application/octet-stream";
    }

    private static class DlEntry {
        String name;
        String uri;
        long size;
        long dateModified;
    }

    private List<DlEntry> queryDownloadsInternal() {
        List<DlEntry> out = new ArrayList<>();
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            ContentResolver cr = getContext().getContentResolver();
            String[] proj = new String[] {
                MediaStore.Downloads._ID,
                MediaStore.Downloads.DISPLAY_NAME,
                MediaStore.Downloads.SIZE,
                MediaStore.Downloads.DATE_MODIFIED,
                MediaStore.Downloads.RELATIVE_PATH
            };
            String sel = MediaStore.Downloads.RELATIVE_PATH + " LIKE ?";
            String[] args = new String[] { "%Download/" + SUBFOLDER + "%" };
            try (Cursor c = cr.query(MediaStore.Downloads.EXTERNAL_CONTENT_URI, proj, sel, args, MediaStore.Downloads.DATE_MODIFIED + " DESC")) {
                if (c != null) {
                    int idCol = c.getColumnIndexOrThrow(MediaStore.Downloads._ID);
                    int nameCol = c.getColumnIndexOrThrow(MediaStore.Downloads.DISPLAY_NAME);
                    int sizeCol = c.getColumnIndexOrThrow(MediaStore.Downloads.SIZE);
                    int dateCol = c.getColumnIndexOrThrow(MediaStore.Downloads.DATE_MODIFIED);
                    while (c.moveToNext()) {
                        long id = c.getLong(idCol);
                        DlEntry e = new DlEntry();
                        e.name = c.getString(nameCol);
                        e.uri = ContentUris.withAppendedId(MediaStore.Downloads.EXTERNAL_CONTENT_URI, id).toString();
                        e.size = c.getLong(sizeCol);
                        e.dateModified = c.getLong(dateCol) * 1000L;
                        out.add(e);
                    }
                }
            } catch (Exception ignored) {}
        } else {
            File dir = new File(Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOWNLOADS), SUBFOLDER);
            if (dir.exists() && dir.isDirectory()) {
                File[] files = dir.listFiles();
                if (files != null) {
                    for (File f : files) {
                        if (f.isFile()) {
                            DlEntry e = new DlEntry();
                            e.name = f.getName();
                            e.uri = Uri.fromFile(f).toString();
                            e.size = f.length();
                            e.dateModified = f.lastModified();
                            out.add(e);
                        }
                    }
                    Collections.sort(out, (a, b) -> Long.compare(b.dateModified, a.dateModified));
                }
            }
        }
        return out;
    }

    private void enforceCapInternal() {
        List<DlEntry> list = queryDownloadsInternal();
        long total = 0;
        for (DlEntry e : list) total += Math.max(0, e.size);
        if (total <= MAX_CACHE_BYTES) return;
        // Sort oldest first
        Collections.sort(list, Comparator.comparingLong(a -> a.dateModified));
        ContentResolver cr = getContext().getContentResolver();
        for (DlEntry e : list) {
            if (total <= MAX_CACHE_BYTES) break;
            try {
                if (e.uri.startsWith("content://")) {
                    cr.delete(Uri.parse(e.uri), null, null);
                } else if (e.uri.startsWith("file://")) {
                    File f = new File(Uri.parse(e.uri).getPath());
                    if (f.exists()) f.delete();
                }
                total -= Math.max(0, e.size);
            } catch (Exception ignored) {}
        }
    }

    @PluginMethod
    public void saveFromAppFile(PluginCall call) {
        String relPath = call.getString("relPath");
        String fileName = call.getString("fileName");
        String mimeType = call.getString("mimeType");
        if (relPath == null || fileName == null) {
            call.reject("relPath and fileName required");
            return;
        }
        File src = new File(getContext().getFilesDir(), relPath);
        if (!src.exists()) {
            call.reject("Source file not found");
            return;
        }
        String mime = (mimeType != null && !mimeType.isEmpty()) ? mimeType : guessMime(fileName);
        try {
            String outUri;
            long outSize = src.length();
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                ContentResolver cr = getContext().getContentResolver();
                // Remove existing file with same display name in Downloads/UniBot so it stays deduplicated
                for (DlEntry existing : queryDownloadsInternal()) {
                    if (fileName.equals(existing.name) && existing.uri.startsWith("content://")) {
                        cr.delete(Uri.parse(existing.uri), null, null);
                    }
                }
                ContentValues cv = new ContentValues();
                cv.put(MediaStore.Downloads.DISPLAY_NAME, fileName);
                cv.put(MediaStore.Downloads.MIME_TYPE, mime);
                cv.put(MediaStore.Downloads.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS + "/" + SUBFOLDER);
                cv.put(MediaStore.Downloads.IS_PENDING, 1);
                Uri uri = cr.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, cv);
                if (uri == null) {
                    call.reject("Failed to create MediaStore entry");
                    return;
                }
                try (InputStream in = new FileInputStream(src); OutputStream out = cr.openOutputStream(uri)) {
                    byte[] buf = new byte[16384];
                    int n;
                    while ((n = in.read(buf)) != -1) out.write(buf, 0, n);
                }
                ContentValues done = new ContentValues();
                done.put(MediaStore.Downloads.IS_PENDING, 0);
                cr.update(uri, done, null, null);
                outUri = uri.toString();
            } else {
                File dir = new File(Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOWNLOADS), SUBFOLDER);
                if (!dir.exists()) dir.mkdirs();
                File dst = new File(dir, fileName);
                try (InputStream in = new FileInputStream(src); OutputStream out = new FileOutputStream(dst)) {
                    byte[] buf = new byte[16384];
                    int n;
                    while ((n = in.read(buf)) != -1) out.write(buf, 0, n);
                }
                outUri = Uri.fromFile(dst).toString();
            }
            src.delete();
            enforceCapInternal();

            JSObject ret = new JSObject();
            ret.put("uri", outUri);
            ret.put("name", fileName);
            ret.put("size", outSize);
            ret.put("dateModified", System.currentTimeMillis());
            call.resolve(ret);
        } catch (Exception e) {
            call.reject("Failed to save to Downloads/UniBot: " + e.getMessage());
        }
    }

    @PluginMethod
    public void listDownloads(PluginCall call) {
        List<DlEntry> list = queryDownloadsInternal();
        JSArray arr = new JSArray();
        for (DlEntry e : list) {
            JSObject obj = new JSObject();
            obj.put("name", e.name);
            obj.put("uri", e.uri);
            obj.put("size", e.size);
            obj.put("dateModified", e.dateModified);
            arr.put(obj);
        }
        JSObject ret = new JSObject();
        ret.put("files", arr);
        call.resolve(ret);
    }

    @PluginMethod
    public void readDownloadBase64(PluginCall call) {
        String uriStr = call.getString("uri");
        String name = call.getString("name");
        if (uriStr == null && name != null) {
            for (DlEntry e : queryDownloadsInternal()) {
                if (name.equals(e.name)) { uriStr = e.uri; break; }
            }
        }
        if (uriStr == null) {
            call.reject("File not found in Downloads/UniBot");
            return;
        }
        try (InputStream in = getContext().getContentResolver().openInputStream(Uri.parse(uriStr))) {
            if (in == null) { call.reject("Cannot open stream"); return; }
            ByteArrayOutputStream bos = new ByteArrayOutputStream();
            byte[] buf = new byte[16384];
            int n;
            while ((n = in.read(buf)) != -1) bos.write(buf, 0, n);
            String b64 = Base64.encodeToString(bos.toByteArray(), Base64.NO_WRAP);
            JSObject ret = new JSObject();
            ret.put("data", b64);
            call.resolve(ret);
        } catch (Exception e) {
            call.reject("Read failed: " + e.getMessage());
        }
    }

    @PluginMethod
    public void deleteDownload(PluginCall call) {
        String uriStr = call.getString("uri");
        String name = call.getString("name");
        ContentResolver cr = getContext().getContentResolver();
        int deleted = 0;
        for (DlEntry e : queryDownloadsInternal()) {
            boolean match = (uriStr != null && uriStr.equals(e.uri)) || (name != null && name.equals(e.name));
            if (!match) continue;
            try {
                if (e.uri.startsWith("content://")) {
                    deleted += cr.delete(Uri.parse(e.uri), null, null);
                } else if (e.uri.startsWith("file://")) {
                    File f = new File(Uri.parse(e.uri).getPath());
                    if (f.exists() && f.delete()) deleted++;
                }
            } catch (Exception ignored) {}
        }
        JSObject ret = new JSObject();
        ret.put("deleted", deleted);
        call.resolve(ret);
    }

    @PluginMethod
    public void clearDownloads(PluginCall call) {
        ContentResolver cr = getContext().getContentResolver();
        int deleted = 0;
        for (DlEntry e : queryDownloadsInternal()) {
            try {
                if (e.uri.startsWith("content://")) {
                    deleted += cr.delete(Uri.parse(e.uri), null, null);
                } else if (e.uri.startsWith("file://")) {
                    File f = new File(Uri.parse(e.uri).getPath());
                    if (f.exists() && f.delete()) deleted++;
                }
            } catch (Exception ignored) {}
        }
        JSObject ret = new JSObject();
        ret.put("deleted", deleted);
        call.resolve(ret);
    }

    @PluginMethod
    public void shareFile(PluginCall call) {
        String uriStr = call.getString("uri");
        String name = call.getString("name");
        String mimeType = call.getString("mimeType");
        if (uriStr == null && name != null) {
            for (DlEntry e : queryDownloadsInternal()) {
                if (name.equals(e.name)) { uriStr = e.uri; break; }
            }
        }
        if (uriStr == null) {
            call.reject("File URI required to share");
            return;
        }
        try {
            Uri shareUri = Uri.parse(uriStr);
            if ("file".equals(shareUri.getScheme())) {
                File f = new File(shareUri.getPath());
                shareUri = FileProvider.getUriForFile(getContext(), getContext().getPackageName() + ".fileprovider", f);
            }
            String mime = (mimeType != null && !mimeType.isEmpty()) ? mimeType : guessMime(name);
            Intent sendIntent = new Intent(Intent.ACTION_SEND);
            sendIntent.setType(mime);
            sendIntent.putExtra(Intent.EXTRA_STREAM, shareUri);
            sendIntent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
            Intent chooser = Intent.createChooser(sendIntent, "Share " + (name != null ? name : "file"));
            chooser.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            getContext().startActivity(chooser);
            call.resolve();
        } catch (Exception e) {
            call.reject("Share failed: " + e.getMessage());
        }
    }
}
