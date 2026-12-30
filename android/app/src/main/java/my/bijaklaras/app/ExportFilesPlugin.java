package my.bijaklaras.app;

import android.app.Activity;
import android.content.ContentResolver;
import android.content.ContentValues;
import android.content.Intent;
import android.net.Uri;
import android.os.Build;
import android.os.Environment;
import android.provider.MediaStore;
import androidx.activity.result.ActivityResult;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.IOException;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;

@CapacitorPlugin(name = "ExportFiles")
public class ExportFilesPlugin extends Plugin {
    @PluginMethod
    public void save(PluginCall call) {
        String name = call.getString("filename");
        if (name == null || name.contains("..") || !name.matches("[a-zA-Z0-9_-][a-zA-Z0-9_.-]*[.](txt|json)")
                || call.getString("content") == null) {
            call.reject("Invalid export");
            return;
        }
        String mime = name.endsWith(".json") ? "application/json" : "text/plain";
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) {
            Intent intent = new Intent(Intent.ACTION_CREATE_DOCUMENT)
                .addCategory(Intent.CATEGORY_OPENABLE).setType(mime)
                .putExtra(Intent.EXTRA_TITLE, name);
            try {
                startActivityForResult(call, intent, "documentChosen");
            } catch (RuntimeException ex) {
                call.reject("File picker unavailable");
            }
            return;
        }
        ContentResolver resolver = getContext().getContentResolver();
        ContentValues values = new ContentValues();
        values.put(MediaStore.MediaColumns.DISPLAY_NAME, name);
        values.put(MediaStore.MediaColumns.MIME_TYPE, mime);
        values.put(MediaStore.MediaColumns.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS + "/BijakLaras/");
        values.put(MediaStore.MediaColumns.IS_PENDING, 1);
        Uri uri = null;
        try {
            uri = resolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values);
            if (uri == null) throw new IOException();
            write(call, uri);
            values.clear();
            values.put(MediaStore.MediaColumns.IS_PENDING, 0);
            if (resolver.update(uri, values, null, null) != 1) throw new IOException();
        } catch (IOException | RuntimeException ex) {
            if (uri != null) {
                try { resolver.delete(uri, null, null); } catch (RuntimeException ignored) {}
            }
            call.reject("Download failed");
            return;
        }
        finish(call, "downloads");
    }

    @ActivityCallback
    private void documentChosen(PluginCall call, ActivityResult result) {
        if (call == null) return;
        if (result.getResultCode() != Activity.RESULT_OK) {
            finish(call, "cancelled");
            return;
        }
        Uri uri = result.getData() == null ? null : result.getData().getData();
        if (uri == null || !"content".equals(uri.getScheme())) {
            call.reject("Invalid destination");
            return;
        }
        getBridge().execute(() -> {
            try {
                write(call, uri);
                finish(call, "saved");
            } catch (IOException | RuntimeException ex) {
                call.reject("Download failed");
            }
        });
    }

    private void write(PluginCall call, Uri uri) throws IOException {
        try (OutputStream out = getContext().getContentResolver().openOutputStream(uri, "wt")) {
            if (out == null) throw new IOException();
            out.write(call.getString("content").getBytes(StandardCharsets.UTF_8));
        }
    }

    private void finish(PluginCall call, String status) {
        JSObject result = new JSObject();
        result.put("status", status);
        call.resolve(result);
    }
}
