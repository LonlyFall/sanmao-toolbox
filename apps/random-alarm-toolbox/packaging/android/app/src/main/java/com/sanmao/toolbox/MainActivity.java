package com.sanmao.toolbox;

import android.Manifest;
import android.app.Activity;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.graphics.Color;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.view.View;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;

import java.io.IOException;
import java.io.InputStream;
import java.util.HashMap;
import java.util.Map;

/**
 * 单 Activity + WebView 容器。
 * 页面资源不走 file://（ES module 会被 CORS 拦），而是用 shouldInterceptRequest
 * 把 https://appassets.local/ 映射到 assets/www/，这样模块、localStorage 都正常。
 */
public class MainActivity extends Activity {

    static final String HOST = "appassets.local";
    static final String BASE_URL = "https://" + HOST + "/";
    private static final int REQ_NOTIFICATION = 1001;

    private WebView webView;

    /** 小组件/通知点进来时要跳的页面，等 JS 就绪后取走 */
    static volatile String pendingRoute = null;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);

        try {
            getWindow().setStatusBarColor(Color.parseColor("#F5F4F1"));
            getWindow().setNavigationBarColor(Color.parseColor("#F5F4F1"));
            if (Build.VERSION.SDK_INT >= 23) {
                getWindow().getDecorView().setSystemUiVisibility(View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR);
            }
        } catch (Throwable ignored) {
        }

        webView = new WebView(this);
        webView.setBackgroundColor(Color.parseColor("#F5F4F1"));

        WebSettings s = webView.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setDatabaseEnabled(true);
        s.setAllowFileAccess(false);
        s.setAllowContentAccess(false);
        s.setCacheMode(WebSettings.LOAD_NO_CACHE);
        s.setMediaPlaybackRequiresUserGesture(false);
        s.setSupportZoom(false);
        s.setBuiltInZoomControls(false);
        s.setDisplayZoomControls(false);
        s.setTextZoom(100);

        webView.setWebViewClient(new WebViewClient() {
            @Override
            public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
                Uri uri = request.getUrl();
                if (uri != null && HOST.equals(uri.getHost())) {
                    return serveAsset(uri.getPath());
                }
                return null;
            }
        });

        webView.addJavascriptInterface(new NativeBridge(this, webView), "MMBoxNative");
        setContentView(webView);

        captureRoute(getIntent());

        // 到点时直接落到响铃页，不依赖秒级轮询是否赶在页面加载前算出来
        boolean ring = isRingIntent(getIntent());
        long at = getIntent().getLongExtra("at", 0);
        handleRingIntent(getIntent());
        if (ring) {
            AlarmScheduler.startRing(this, this, "该起来了", timeText(at), 180);
            webView.loadUrl(BASE_URL + "index.html#/pages/alarm/ring");
            // singleTask 会保留启动 Intent，不清掉的话下次从后台回来还会跳响铃页
            getIntent().removeExtra("ring");
        } else {
            webView.loadUrl(BASE_URL + "index.html");
        }
        AlarmScheduler.ensureChannel(this);
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        captureRoute(intent);
        boolean ring = isRingIntent(intent);
        long at = intent != null ? intent.getLongExtra("at", 0) : 0;
        handleRingIntent(intent);
        if (ring && webView != null) {
            AlarmScheduler.startRing(this, this, "该起来了", timeText(at), 180);
            webView.loadUrl(BASE_URL + "index.html#/pages/alarm/ring");
            if (intent != null) intent.removeExtra("ring");
        }
    }

    private static final int REQ_TONE = 4021;

    /** 打开系统文件选择器挑一首本地音频当铃声；SAF 会授予可持久化的读权限 */
    void pickRingtone() {
        runOnUiThread(new Runnable() {
            @Override
            public void run() {
                try {
                    Intent i = new Intent(Intent.ACTION_OPEN_DOCUMENT);
                    i.addCategory(Intent.CATEGORY_OPENABLE);
                    i.setType("audio/*");
                    i.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION
                            | Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION);
                    startActivityForResult(i, REQ_TONE);
                } catch (Throwable t) {
                    try {
                        startActivity(new Intent(android.provider.Settings.ACTION_SOUND_SETTINGS));
                    } catch (Throwable ignored) {
                    }
                }
            }
        });
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        super.onActivityResult(requestCode, resultCode, data);
        if (requestCode != REQ_TONE || resultCode != RESULT_OK || data == null) return;
        Uri uri = data.getData();
        if (uri == null) return;
        try {
            getContentResolver().takePersistableUriPermission(uri, Intent.FLAG_GRANT_READ_URI_PERMISSION);
        } catch (Throwable ignored) {
        }
        String s = uri.toString();
        AlarmScheduler.setToneUri(this, s);
        String name = AlarmScheduler.toneName(this, s);
        if (webView != null) {
            try {
                webView.evaluateJavascript(
                        "window.__mmBoxTonePicked && window.__mmBoxTonePicked("
                                + org.json.JSONObject.quote(name) + ")", null);
            } catch (Throwable ignored) {
            }
        }
    }

    private void captureRoute(Intent intent) {
        if (intent == null) return;
        String r = intent.getStringExtra("route");
        if (r != null && !r.isEmpty()) {
            pendingRoute = r;
            intent.removeExtra("route");
        }
    }

    private boolean isRingIntent(Intent intent) {
        return intent != null && intent.getBooleanExtra("ring", false);
    }

    private String timeText(long at) {
        if (at <= 0) return "随机闹钟时间到";
        try {
            return "随机闹钟 " + new java.text.SimpleDateFormat("HH:mm", java.util.Locale.getDefault())
                    .format(new java.util.Date(at));
        } catch (Throwable t) {
            return "随机闹钟时间到";
        }
    }

    /** 到点后系统会带 ring=true 拉起本页，此时才允许锁屏显示/点亮屏幕 */
    private void handleRingIntent(Intent intent) {
        if (!isRingIntent(intent)) return;
        try {
            if (Build.VERSION.SDK_INT >= 27) {
                setShowWhenLocked(true);
                setTurnScreenOn(true);
            }
            getWindow().addFlags(android.view.WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        } catch (Throwable ignored) {
        }
    }

    void requestNotificationPermission() {
        // 桥调用来自 JavaBridge 线程，而 requestPermissions 必须在 UI 线程
        runOnUiThread(new Runnable() {
            @Override
            public void run() {
                doRequestNotificationPermission();
            }
        });
    }

    private void doRequestNotificationPermission() {
        if (Build.VERSION.SDK_INT < 33) {
            notifyPermissionResult(true);
            return;
        }
        if (checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED) {
            notifyPermissionResult(true);
            return;
        }
        try {
            requestPermissions(new String[]{Manifest.permission.POST_NOTIFICATIONS}, REQ_NOTIFICATION);
        } catch (Throwable t) {
            notifyPermissionResult(false);
        }
    }

    @Override
    public void onRequestPermissionsResult(int requestCode, String[] permissions, int[] grantResults) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults);
        if (requestCode == REQ_NOTIFICATION) {
            boolean granted = grantResults.length > 0 && grantResults[0] == PackageManager.PERMISSION_GRANTED;
            notifyPermissionResult(granted);
        }
    }

    private void notifyPermissionResult(final boolean granted) {
        if (webView == null) return;
        webView.post(new Runnable() {
            @Override
            public void run() {
                webView.evaluateJavascript(
                        "window.__mmboxPermResult&&window.__mmboxPermResult(" + granted + ")", null);
            }
        });
    }

    private WebResourceResponse serveAsset(String path) {
        String clean = path == null ? "index.html" : path;
        if (clean.startsWith("/")) clean = clean.substring(1);
        if (clean.isEmpty()) clean = "index.html";

        Map<String, String> headers = new HashMap<>();
        headers.put("Access-Control-Allow-Origin", "*");
        headers.put("Cache-Control", "no-store");

        try {
            InputStream is = getAssets().open("www/" + clean);
            return new WebResourceResponse(mimeOf(clean), "utf-8", 200, "OK", headers, is);
        } catch (IOException e) {
            try {
                InputStream fallback = getAssets().open("www/index.html");
                return new WebResourceResponse("text/html", "utf-8", 200, "OK", headers, fallback);
            } catch (IOException e2) {
                return new WebResourceResponse("text/plain", "utf-8", 404, "Not Found", null, null);
            }
        }
    }

    private String mimeOf(String p) {
        String lower = p.toLowerCase();
        if (lower.endsWith(".js") || lower.endsWith(".mjs")) return "application/javascript";
        if (lower.endsWith(".css")) return "text/css";
        if (lower.endsWith(".html") || lower.endsWith(".htm")) return "text/html";
        if (lower.endsWith(".json")) return "application/json";
        if (lower.endsWith(".png")) return "image/png";
        if (lower.endsWith(".jpg") || lower.endsWith(".jpeg")) return "image/jpeg";
        if (lower.endsWith(".svg")) return "image/svg+xml";
        if (lower.endsWith(".woff2")) return "font/woff2";
        if (lower.endsWith(".woff")) return "font/woff";
        if (lower.endsWith(".ttf")) return "font/ttf";
        return "application/octet-stream";
    }

    @Override
    public void onBackPressed() {
        if (webView != null && webView.canGoBack()) {
            webView.goBack();
            return;
        }
        super.onBackPressed();
    }

    @Override
    protected void onDestroy() {
        if (webView != null) {
            try {
                webView.destroy();
            } catch (Throwable ignored) {
            }
            webView = null;
        }
        super.onDestroy();
    }
}
