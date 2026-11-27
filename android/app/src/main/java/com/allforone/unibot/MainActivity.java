package com.allforone.unibot;

import android.content.Intent;
import android.net.Uri;
import android.os.Bundle;
import android.webkit.JavascriptInterface;
import android.webkit.WebView;
import android.widget.Toast;
import androidx.core.content.FileProvider;
import androidx.core.view.ViewCompat;
import androidx.core.view.WindowCompat;
import androidx.core.view.WindowInsetsCompat;
import com.getcapacitor.BridgeActivity;
import java.io.File;

public class MainActivity extends BridgeActivity {
    private int mStatusBarDp = 0;
    private int mNavBarDp = 0;

    @Override
    public void onCreate(Bundle savedInstanceState) {
        registerPlugin(UniBotStoragePlugin.class);
        super.onCreate(savedInstanceState);

        if (getBridge() != null && getBridge().getWebView() != null) {
            getBridge().getWebView().addJavascriptInterface(new WebAppInterface(), "AndroidHost");
        }

        // Ensure modern edge-to-edge layout without double-insets
        WindowCompat.setDecorFitsSystemWindows(getWindow(), false);

        ViewCompat.setOnApplyWindowInsetsListener(getWindow().getDecorView(), (v, insets) -> {
            int statusBarPx = insets.getInsets(WindowInsetsCompat.Type.statusBars()).top;
            int navBarPx = insets.getInsets(WindowInsetsCompat.Type.navigationBars()).bottom;
            float density = getResources().getDisplayMetrics().density;

            if (density > 0) {
                mStatusBarDp = Math.round(statusBarPx / density);
                mNavBarDp = Math.round(navBarPx / density);
            }

            dispatchInsetsToWebView();
            return insets;
        });
    }

    private void dispatchInsetsToWebView() {
        if (getBridge() != null && getBridge().getWebView() != null) {
            WebView webView = getBridge().getWebView();
            webView.post(() -> {
                String js = String.format(
                    "document.documentElement.style.setProperty('--safe-area-top', '%dpx');" +
                    "document.documentElement.style.setProperty('--safe-area-bottom', '%dpx');",
                    mStatusBarDp, mNavBarDp
                );
                webView.evaluateJavascript(js, null);
            });
        }
    }

    @Override
    public void onResume() {
        super.onResume();
        dispatchInsetsToWebView();
        if (getBridge() != null && getBridge().getWebView() != null) {
            WebView webView = getBridge().getWebView();
            webView.post(() -> {
                webView.getSettings().setDomStorageEnabled(true);
                webView.getSettings().setDatabaseEnabled(true);
                webView.getSettings().setAllowFileAccess(true);
                webView.getSettings().setAllowContentAccess(true);
                webView.getSettings().setMediaPlaybackRequiresUserGesture(false);
                webView.addJavascriptInterface(new WebAppInterface(), "AndroidHost");
            });
        }
    }

    public class WebAppInterface {
        @JavascriptInterface
        public void openFileInSystemApp(String rawPath, String mimeType) {
            runOnUiThread(() -> {
                try {
                    String cleanPath = rawPath.replace("file://", "");
                    File file = new File(cleanPath);
                    if (!file.exists()) {
                        Toast.makeText(MainActivity.this, "الملف غير موجود في ذاكرة الجهاز", Toast.LENGTH_SHORT).show();
                        return;
                    }
                    Uri contentUri = FileProvider.getUriForFile(
                        MainActivity.this,
                        getPackageName() + ".fileprovider",
                        file
                    );
                    Intent intent = new Intent(Intent.ACTION_VIEW);
                    intent.setDataAndType(contentUri, (mimeType != null && !mimeType.isEmpty()) ? mimeType : "*/*");
                    intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
                    intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                    startActivity(Intent.createChooser(intent, "فتح الملف بواسطة..."));
                } catch (Exception e) {
                    Toast.makeText(MainActivity.this, "تعذر فتح الملف: " + e.getMessage(), Toast.LENGTH_SHORT).show();
                }
            });
        }

        @JavascriptInterface
        public void openExternalUrl(String url) {
            runOnUiThread(() -> {
                try {
                    if (url == null || url.trim().isEmpty()) return;
                    String cleanUrl = url.trim();
                    if (!cleanUrl.startsWith("http://") && !cleanUrl.startsWith("https://")) {
                        cleanUrl = "https://" + cleanUrl;
                    }
                    Uri uri = Uri.parse(cleanUrl);
                    Intent intent = new Intent(Intent.ACTION_VIEW, uri);
                    intent.addCategory(Intent.CATEGORY_BROWSABLE);
                    intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                    try {
                        startActivity(intent);
                    } catch (Exception noDirect) {
                        startActivity(Intent.createChooser(intent, "فتح الرابط بواسطة..."));
                    }
                } catch (Exception e) {
                    Toast.makeText(MainActivity.this, "تعذر فتح الرابط: " + e.getMessage(), Toast.LENGTH_SHORT).show();
                }
            });
        }
    }
}
