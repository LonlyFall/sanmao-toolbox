package com.sanmao.toolbox;

import android.Manifest;
import android.app.NotificationManager;
import android.content.Context;
import android.content.pm.PackageManager;
import android.os.Build;
import android.webkit.JavascriptInterface;
import android.webkit.WebView;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.Inet4Address;
import java.net.InetAddress;
import java.net.NetworkInterface;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.Enumeration;
import java.util.LinkedHashSet;

/**
 * JS <-> 原生 的唯一通道。
 * 约定：call(method, payloadJson) 永远返回一个 JSON 字符串，绝不抛异常到 JS。
 */
public class NativeBridge {

    private final MainActivity activity;
    private final WebView webView;

    NativeBridge(MainActivity activity, WebView webView) {
        this.activity = activity;
        this.webView = webView;
    }

    @JavascriptInterface
    public String call(String method, String payloadJson) {
        try {
            JSONObject p;
            if (payloadJson == null || payloadJson.isEmpty()) {
                p = new JSONObject();
            } else {
                p = new JSONObject(payloadJson);
            }

            switch (method) {
                case "info":
                    return info();
                case "netinfo":
                    return netinfo();
                case "perm":
                    return perm(p.optString("name"));
                case "schedule": {
                    long at = p.optLong("at", 0);
                    boolean secret = p.optBoolean("secret", false);
                    String mode = AlarmScheduler.schedule(activity, at, p.optInt("fallback", 10), secret);
                    JSONObject o = new JSONObject();
                    o.put("ok", true);
                    o.put("mode", mode);
                    return o.toString();
                }
                case "cancel":
                    AlarmScheduler.cancel(activity);
                    return ok();
                case "ringtone": {
                    JSONObject o = new JSONObject();
                    o.put("ok", true);
                    o.put("title", AlarmScheduler.ringtoneTitle(activity));
                    o.put("custom", AlarmScheduler.toneUri(activity).length() > 0);
                    return o.toString();
                }
                case "pickRingtone":
                    activity.pickRingtone();
                    return ok();
                case "resetTone":
                    AlarmScheduler.setToneUri(activity, "");
                    return ok();
                case "ring":
                    AlarmScheduler.startRing(activity, activity,
                            p.optString("title", "该起来了"),
                            p.optString("text", "随机闹钟时间到"),
                            p.optInt("maxSec", 180));
                    return ok();
                case "stopRing":
                    AlarmScheduler.stopRing(activity, activity);
                    return ok();
                case "open":
                    AlarmScheduler.openSettings(activity, p.optString("target"));
                    return ok();
                case "requestNotification":
                    activity.requestNotificationPermission();
                    return ok();
                case "location":
                    activity.requestCurrentLocation(p.optString("id", ""));
                    return ok();
                case "remind": {
                    TodoReminder.schedule(activity, p.optString("id"), p.optLong("at", 0),
                            p.optString("title"), p.optString("mode", "notify"));
                    return ok();
                }
                case "unremind":
                    TodoReminder.cancel(activity, p.optString("id"));
                    return ok();
                case "reschedule":
                    TodoReminder.rescheduleAll(activity);
                    return ok();
                case "route": {
                    String r = MainActivity.pendingRoute;
                    MainActivity.pendingRoute = null;
                    JSONObject o = new JSONObject();
                    o.put("ok", true);
                    o.put("route", r == null ? "" : r);
                    return o.toString();
                }
                case "widget":
                    activity.getSharedPreferences("mmbox_widget", Context.MODE_PRIVATE)
                            .edit()
                            .putInt("count", p.optInt("count", 0))
                            .putString("first", p.optString("first", ""))
                            .apply();
                    activity.runOnUiThread(new Runnable() {
                        @Override
                        public void run() {
                            TodoWidgetProvider.refresh(activity);
                        }
                    });
                    return ok();
                case "http":
                    httpAsync(p.optString("id", ""),
                            p.optString("url", ""),
                            p.optString("method", "POST"),
                            p.optString("body", ""),
                            p.optInt("timeout", 60000),
                            p.optJSONObject("headers"));
                    return ok();
                default:
                    return err("unknown:" + method);
            }
        } catch (Throwable t) {
            return err(String.valueOf(t));
        }
    }

    private String info() {
        try {
            JSONObject o = new JSONObject();
            o.put("ok", true);
            o.put("sdk", Build.VERSION.SDK_INT);
            o.put("brand", Build.BRAND == null ? "" : Build.BRAND);
            o.put("model", Build.MODEL == null ? "" : Build.MODEL);
            o.put("os", Build.VERSION.RELEASE == null ? "" : Build.VERSION.RELEASE);
            o.put("pkg", activity.getPackageName());
            try {
                o.put("version", activity.getPackageManager()
                        .getPackageInfo(activity.getPackageName(), 0).versionName);
            } catch (Throwable ignored) {
                o.put("version", "");
            }
            return o.toString();
        } catch (Throwable t) {
            return err(String.valueOf(t));
        }
    }

    private String netinfo() {
        try {
            JSONArray arr = new JSONArray();
            LinkedHashSet<String> seen = new LinkedHashSet<>();
            Enumeration<NetworkInterface> ifaces = NetworkInterface.getNetworkInterfaces();
            while (ifaces != null && ifaces.hasMoreElements()) {
                NetworkInterface ni = ifaces.nextElement();
                if (ni == null || !ni.isUp() || ni.isLoopback()) continue;
                Enumeration<InetAddress> addrs = ni.getInetAddresses();
                while (addrs.hasMoreElements()) {
                    InetAddress a = addrs.nextElement();
                    if (!(a instanceof Inet4Address) || a.isLoopbackAddress()) continue;
                    String ip = a.getHostAddress();
                    if (ip == null || ip.startsWith("127.") || !seen.add(ip)) continue;
                    arr.put(ip);
                }
            }
            JSONObject o = new JSONObject();
            o.put("ok", true);
            o.put("addresses", arr);
            return o.toString();
        } catch (Throwable t) {
            return err(String.valueOf(t));
        }
    }

    private String perm(String name) {
        boolean value = false;
        try {
            value = permValue(name);
        } catch (Throwable ignored) {
        }
        try {
            JSONObject o = new JSONObject();
            o.put("ok", true);
            o.put("value", value);
            return o.toString();
        } catch (Throwable t) {
            return err(String.valueOf(t));
        }
    }

    private boolean permValue(String name) {
        Context c = activity;
        if ("notification".equals(name)) {
            if (Build.VERSION.SDK_INT < 24) return true;
            NotificationManager nm = (NotificationManager) c.getSystemService(Context.NOTIFICATION_SERVICE);
            boolean enabled = nm != null && nm.areNotificationsEnabled();
            if (!enabled) return false;
            if (Build.VERSION.SDK_INT >= 33) {
                return c.checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS)
                        == PackageManager.PERMISSION_GRANTED;
            }
            return true;
        }
        if ("location_fine".equals(name)) {
            if (Build.VERSION.SDK_INT < 23) return true;
            return c.checkSelfPermission(Manifest.permission.ACCESS_FINE_LOCATION)
                    == PackageManager.PERMISSION_GRANTED;
        }
        if ("location_coarse".equals(name)) {
            if (Build.VERSION.SDK_INT < 23) return true;
            return c.checkSelfPermission(Manifest.permission.ACCESS_COARSE_LOCATION)
                    == PackageManager.PERMISSION_GRANTED;
        }
        if ("location".equals(name)) {
            return permValue("location_fine") || permValue("location_coarse");
        }
        if ("exact".equals(name)) {
            return AlarmScheduler.canExact(c);
        }
        if ("battery".equals(name)) {
            return AlarmScheduler.isIgnoringBattery(c);
        }
        if ("fullscreen".equals(name)) {
            if (Build.VERSION.SDK_INT < 34) return true;
            try {
                NotificationManager nm = (NotificationManager) c.getSystemService(Context.NOTIFICATION_SERVICE);
                return nm == null || nm.canUseFullScreenIntent();
            } catch (Throwable t) {
                return true;
            }
        }
        return false;
    }

    private String ok() {
        return "{\"ok\":true}";
    }

    /**
     * 异步 HTTP：调用立即返回，结果通过 window.__mmBoxHttp 回传。
     * 走原生是为了绕开 WebView 的 CORS 与明文混载限制（局域网 http）。
     */
    private void httpAsync(final String id, final String url, final String method,
                           final String body, final int timeoutMs, final JSONObject headers) {
        new Thread(new Runnable() {
            @Override
            public void run() {
                int status = 0;
                String resp = "";
                String error = null;
                HttpURLConnection conn = null;
                try {
                    conn = (HttpURLConnection) new URL(url).openConnection();
                    conn.setRequestMethod(method == null || method.isEmpty() ? "POST" : method);
                    conn.setConnectTimeout(Math.min(15000, timeoutMs));
                    conn.setReadTimeout(timeoutMs);
                    conn.setDoInput(true);
                    conn.setRequestProperty("Accept", "application/json");
                    // 自定义请求头（例如 Authorization: Bearer ...）；后设置的覆盖默认值
                    if (headers != null) {
                        java.util.Iterator<String> it = headers.keys();
                        while (it.hasNext()) {
                            String name = it.next();
                            String value = headers.optString(name, "");
                            if (name != null && !name.isEmpty()) {
                                conn.setRequestProperty(name, value);
                            }
                        }
                    }
                    if ("POST".equalsIgnoreCase(method)) {
                        conn.setDoOutput(true);
                        conn.setRequestProperty("Content-Type", "application/json; charset=utf-8");
                        byte[] payload = (body == null ? "" : body).getBytes(StandardCharsets.UTF_8);
                        conn.setFixedLengthStreamingMode(payload.length);
                        OutputStream os = conn.getOutputStream();
                        try {
                            os.write(payload);
                        } finally {
                            os.close();
                        }
                    }
                    status = conn.getResponseCode();
                    InputStream is = status >= 400 ? conn.getErrorStream() : conn.getInputStream();
                    resp = readAll(is);
                } catch (Throwable t) {
                    error = t.getMessage() == null ? String.valueOf(t) : t.getMessage();
                } finally {
                    if (conn != null) conn.disconnect();
                }

                final int fStatus = status;
                final String fResp = resp;
                final String fError = error;
                webView.post(new Runnable() {
                    @Override
                    public void run() {
                        try {
                            String js = "window.__mmBoxHttp && window.__mmBoxHttp("
                                    + JSONObject.quote(id) + ","
                                    + fStatus + ","
                                    + JSONObject.quote(fResp) + ","
                                    + (fError == null ? "null" : JSONObject.quote(fError))
                                    + ")";
                            webView.evaluateJavascript(js, null);
                        } catch (Throwable ignored) {
                        }
                    }
                });
            }
        }, "mmbox-http").start();
    }

    private String readAll(InputStream is) throws Exception {
        if (is == null) return "";
        ByteArrayOutputStream buf = new ByteArrayOutputStream();
        byte[] chunk = new byte[4096];
        int n;
        while ((n = is.read(chunk)) > 0) buf.write(chunk, 0, n);
        is.close();
        return new String(buf.toByteArray(), StandardCharsets.UTF_8);
    }

    private String err(String msg) {
        try {
            JSONObject o = new JSONObject();
            o.put("ok", false);
            o.put("error", msg);
            return o.toString();
        } catch (Throwable t) {
            return "{\"ok\":false}";
        }
    }
}
