package com.sanmao.toolbox;

import android.Manifest;
import android.app.Activity;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.graphics.Color;
import android.location.Address;
import android.location.Geocoder;
import android.location.Location;
import android.location.LocationListener;
import android.location.LocationManager;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.view.View;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;

import org.json.JSONObject;

import java.io.IOException;
import java.io.InputStream;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Locale;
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
    private static final int REQ_LOCATION = 1002;
    private static final long LOCATION_TIMEOUT_MS = 12000;

    private WebView webView;
    private final Handler locationHandler = new Handler(Looper.getMainLooper());
    private String pendingLocationId = "";
    private LocationListener currentLocationListener;
    private Runnable locationTimeoutRoutine;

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
        } else if (requestCode == REQ_LOCATION) {
            boolean granted = (grantResults.length > 0 && grantResults[0] == PackageManager.PERMISSION_GRANTED)
                    || checkSelfPermission(Manifest.permission.ACCESS_FINE_LOCATION) == PackageManager.PERMISSION_GRANTED
                    || checkSelfPermission(Manifest.permission.ACCESS_COARSE_LOCATION) == PackageManager.PERMISSION_GRANTED;
            if (granted) {
                doFetchCurrentLocation();
            } else {
                notifyLocationError("PERMISSION_DENIED", "未授予定位权限");
            }
        }
    }

    /* ------------------------------------------------------------------ */
    /* #15 前台单次定位：仅在用户点“使用当前位置”时取一次，不后台、不存轨迹 */
    /* ------------------------------------------------------------------ */

    void requestCurrentLocation(String id) {
        pendingLocationId = id == null ? "" : id;
        runOnUiThread(new Runnable() {
            @Override
            public void run() {
                try {
                    if (Build.VERSION.SDK_INT >= 23
                            && checkSelfPermission(Manifest.permission.ACCESS_FINE_LOCATION) != PackageManager.PERMISSION_GRANTED
                            && checkSelfPermission(Manifest.permission.ACCESS_COARSE_LOCATION) != PackageManager.PERMISSION_GRANTED) {
                        try {
                            requestPermissions(new String[]{
                                    Manifest.permission.ACCESS_FINE_LOCATION,
                                    Manifest.permission.ACCESS_COARSE_LOCATION
                            }, REQ_LOCATION);
                        } catch (Throwable t) {
                            notifyLocationError("LOCATION_UNAVAILABLE", String.valueOf(t));
                        }
                        return;
                    }
                    doFetchCurrentLocation();
                } catch (Throwable t) {
                    notifyLocationError("LOCATION_UNAVAILABLE", String.valueOf(t));
                }
            }
        });
    }

    private void cleanupLocation() {
        try {
            if (locationTimeoutRoutine != null) {
                locationHandler.removeCallbacks(locationTimeoutRoutine);
            }
        } catch (Throwable ignored) {
        }
        locationTimeoutRoutine = null;
        try {
            if (currentLocationListener != null) {
                LocationManager lm = (LocationManager) getSystemService(LOCATION_SERVICE);
                if (lm != null) lm.removeUpdates(currentLocationListener);
            }
        } catch (Throwable ignored) {
        }
        currentLocationListener = null;
    }

    private void doFetchCurrentLocation() {
        try {
            final LocationManager lm = (LocationManager) getSystemService(LOCATION_SERVICE);
            if (lm == null) {
                notifyLocationError("LOCATION_UNAVAILABLE", "定位服务不可用");
                return;
            }
            boolean fine = checkSelfPermission(Manifest.permission.ACCESS_FINE_LOCATION) == PackageManager.PERMISSION_GRANTED;
            boolean coarse = checkSelfPermission(Manifest.permission.ACCESS_COARSE_LOCATION) == PackageManager.PERMISSION_GRANTED;
            if (!fine && !coarse) {
                notifyLocationError("PERMISSION_DENIED", "未授予定位权限");
                return;
            }
            List<String> wanted = new ArrayList<>();
            if (fine) {
                wanted.add(LocationManager.GPS_PROVIDER);
                wanted.add(LocationManager.NETWORK_PROVIDER);
            } else {
                // Android 12+ 可能只授予大致位置（COARSE），用网络定位照常工作
                wanted.add(LocationManager.NETWORK_PROVIDER);
            }
            final List<String> providers = new ArrayList<>();
            for (String p : wanted) {
                try {
                    if (lm.isProviderEnabled(p)) providers.add(p);
                } catch (Throwable ignored) {
                }
            }
            if (providers.isEmpty()) {
                notifyLocationError("LOCATION_DISABLED", "系统定位已关闭");
                return;
            }
            cleanupLocation();
            final boolean grantedFine = fine;
            final boolean[] finished = new boolean[]{false};
            final LocationListener listener = new LocationListener() {
                @Override
                public void onLocationChanged(Location location) {
                    if (location == null || finished[0]) return;
                    finished[0] = true;
                    cleanupLocation();
                    finishLocation(location, grantedFine);
                }

                @Override
                public void onProviderEnabled(String provider) {
                }

                @Override
                public void onProviderDisabled(String provider) {
                }

                @Override
                public void onStatusChanged(String provider, int status, Bundle extras) {
                }
            };
            currentLocationListener = listener;
            locationTimeoutRoutine = new Runnable() {
                @Override
                public void run() {
                    if (finished[0]) return;
                    finished[0] = true;
                    cleanupLocation();
                    notifyLocationError("LOCATION_TIMEOUT", "定位超时");
                }
            };
            locationHandler.postDelayed(locationTimeoutRoutine, LOCATION_TIMEOUT_MS);
            boolean requested = false;
            for (String p : providers) {
                try {
                    lm.requestLocationUpdates(p, 0L, 0f, listener, Looper.getMainLooper());
                    requested = true;
                } catch (Throwable ignored) {
                }
            }
            if (!requested) {
                cleanupLocation();
                notifyLocationError("LOCATION_UNAVAILABLE", "无法发起定位请求");
            }
        } catch (Throwable t) {
            cleanupLocation();
            notifyLocationError("LOCATION_UNAVAILABLE", String.valueOf(t));
        }
    }

    private static void appendAddressPart(StringBuilder sb, String part) {
        if (part == null) return;
        String s = part.trim();
        if (s.isEmpty() || sb.indexOf(s) >= 0) return;
        sb.append(s);
    }

    private void finishLocation(final Location location, final boolean grantedFine) {
        final double lat = location.getLatitude();
        final double lng = location.getLongitude();
        final float accuracy = location.getAccuracy();
        final String provider = location.getProvider() == null ? "" : location.getProvider();
        final long at = location.getTime() > 0 ? location.getTime() : System.currentTimeMillis();
        final String precision = grantedFine && accuracy > 0f && accuracy <= 100f ? "fine" : "coarse";
        new Thread(new Runnable() {
            @Override
            public void run() {
                String address = "";
                try {
                    Geocoder geocoder = new Geocoder(MainActivity.this, Locale.getDefault());
                    List<Address> list = geocoder.getFromLocation(lat, lng, 1);
                    if (list != null && !list.isEmpty()) {
                        Address a = list.get(0);
                        StringBuilder sb = new StringBuilder();
                        String feature = a.getFeatureName();
                        if (feature != null && !feature.isEmpty() && !feature.matches("\\d+")) {
                            sb.append(feature);
                        }
                        if (sb.length() == 0) {
                            appendAddressPart(sb, a.getSubLocality());
                            appendAddressPart(sb, a.getThoroughfare());
                            appendAddressPart(sb, a.getSubThoroughfare());
                            if (sb.length() == 0) appendAddressPart(sb, a.getLocality());
                        }
                        if (sb.length() == 0 && a.getAddressLine(0) != null) sb.append(a.getAddressLine(0));
                        address = sb.toString();
                    }
                } catch (Throwable ignored) {
                    // 地理编码失败/无网络时保底返回坐标，由 JS 生成“当前位置（lat, lng）”
                }
                try {
                    JSONObject o = new JSONObject();
                    o.put("ok", true);
                    o.put("lat", lat);
                    o.put("lng", lng);
                    o.put("accuracy", accuracy);
                    o.put("precision", precision);
                    o.put("provider", provider);
                    o.put("address", address == null ? "" : address);
                    o.put("at", at);
                    notifyLocationRaw(o.toString());
                } catch (Throwable t) {
                    notifyLocationError("LOCATION_UNAVAILABLE", String.valueOf(t));
                }
            }
        }, "mmbox-geocode").start();
    }

    private void notifyLocationError(String code, String message) {
        try {
            JSONObject o = new JSONObject();
            o.put("ok", false);
            o.put("error", code == null ? "LOCATION_UNAVAILABLE" : code);
            o.put("message", message == null ? "" : message);
            notifyLocationRaw(o.toString());
        } catch (Throwable ignored) {
        }
    }

    private void notifyLocationRaw(final String json) {
        final String id = pendingLocationId == null ? "" : pendingLocationId;
        pendingLocationId = "";
        if (webView == null) return;
        webView.post(new Runnable() {
            @Override
            public void run() {
                try {
                    webView.evaluateJavascript(
                            "window.__mmBoxLocation&&window.__mmBoxLocation("
                                    + JSONObject.quote(id) + ","
                                    + JSONObject.quote(json) + ")", null);
                } catch (Throwable ignored) {
                }
            }
        });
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
        cleanupLocation();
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
