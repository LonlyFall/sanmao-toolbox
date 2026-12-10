package com.sanmao.toolbox;

import android.app.AlarmManager;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.media.AudioAttributes;
import android.media.AudioManager;
import android.media.MediaPlayer;
import android.media.Ringtone;
import android.media.RingtoneManager;
import android.net.Uri;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.os.PowerManager;
import android.os.VibrationEffect;
import android.os.Vibrator;
import android.provider.Settings;

/**
 * 闹钟调度、通知、响铃与振动的原生实现。
 * 全静态方法，进程被杀后由 AlarmReceiver / BootReceiver 重新拉起。
 */
public final class AlarmScheduler {

    static final String CHANNEL_ID = "mmbox-alarm-v2";
    static final int NOTIFY_ID = 40201;
    static final int PI_ALARM = 40202;
    static final int PI_OPEN = 40203;
    static final String PREFS = "mmbox_alarm";
    static final String KEY_AT = "next_at";
    static final String KEY_SECRET = "secret_mode";
    static final String KEY_TONE = "tone_uri";

    private static MediaPlayer player;

    private AlarmScheduler() {
    }

    static SharedPreferences prefs(Context c) {
        return c.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
    }

    private static AlarmManager am(Context c) {
        return (AlarmManager) c.getSystemService(Context.ALARM_SERVICE);
    }

    static boolean canExact(Context c) {
        if (Build.VERSION.SDK_INT < 31) return true;
        try {
            return am(c).canScheduleExactAlarms();
        } catch (Throwable t) {
            return false;
        }
    }

    /**
     * 闹钟的 operation 用广播接收器：广播能拉起进程，不受"后台启动 Activity"限制，
     * 是挂后台时唯一可靠的唤醒方式。界面由接收器里的 startActivity + 全屏通知再争取。
     */
    private static PendingIntent alarmIntent(Context c, long at) {
        Intent i = new Intent(c, AlarmReceiver.class);
        i.setAction("com.sanmao.toolbox.ALARM");
        i.putExtra("at", at);
        int flags = PendingIntent.FLAG_UPDATE_CURRENT;
        if (Build.VERSION.SDK_INT >= 23) flags |= PendingIntent.FLAG_IMMUTABLE;
        return PendingIntent.getBroadcast(c, PI_ALARM, i, flags);
    }

    /**
     * 排闹钟，返回实际使用的模式，供 JS 显示"系统闹钟 / 精确提醒"。
     * secret=true 时不用 setAlarmClock：那会把时间显示在锁屏和状态栏上，
     * 而随机闹钟的意义就是到点才知道。改用 setExactAndAllowWhileIdle，
     * 系统不会登记"下一个闹钟"，代价是失去闹钟类应用的临时白名单。
     */
    static String schedule(Context c, long at, int fallbackMinutes, boolean secret) {
        if (at <= 0) return "none";
        AlarmManager m = am(c);
        PendingIntent pi = alarmIntent(c, at);
        String mode;

        if (canExact(c)) {
            if (!secret) {
                try {
                    m.setAlarmClock(new AlarmManager.AlarmClockInfo(at, pi), pi);
                    mode = "alarm-clock";
                } catch (Throwable t) {
                    mode = exactOrInexact(c, m, at, pi);
                }
            } else {
                mode = exactOrInexact(c, m, at, pi);
            }
        } else {
            long win = Math.max(1, fallbackMinutes) * 60_000L;
            try {
                long start = Math.max(System.currentTimeMillis() + 1000L, at - win);
                m.setWindow(AlarmManager.RTC_WAKEUP, start, win * 2, pi);
                mode = "window";
            } catch (Throwable t) {
                m.set(AlarmManager.RTC_WAKEUP, at, pi);
                mode = "inexact";
            }
        }

        prefs(c).edit().putLong(KEY_AT, at).putBoolean(KEY_SECRET, secret).apply();
        return mode;
    }

    private static String exactOrInexact(Context c, AlarmManager m, long at, PendingIntent pi) {
        try {
            m.setExactAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, at, pi);
            return "exact-idle";
        } catch (Throwable t) {
            m.set(AlarmManager.RTC_WAKEUP, at, pi);
            return "inexact";
        }
    }

    static void cancel(Context c) {
        try {
            Intent i = new Intent(c, AlarmReceiver.class);
            i.setAction("com.sanmao.toolbox.ALARM");
            int flags = PendingIntent.FLAG_NO_CREATE;
            if (Build.VERSION.SDK_INT >= 23) flags |= PendingIntent.FLAG_IMMUTABLE;
            PendingIntent pi = PendingIntent.getBroadcast(c, PI_ALARM, i, flags);
            if (pi != null) {
                am(c).cancel(pi);
                pi.cancel();
            }
        } catch (Throwable ignored) {
        }
        prefs(c).edit().putLong(KEY_AT, 0).apply();
    }

    static void ensureChannel(Context c) {
        if (Build.VERSION.SDK_INT < 26) return;
        try {
            NotificationManager nm = (NotificationManager) c.getSystemService(Context.NOTIFICATION_SERVICE);
            // v2：渠道静音，声音统一交给 MediaPlayer，避免通知音和闹铃叠在一起响
            NotificationChannel ch = new NotificationChannel(
                    CHANNEL_ID, "随机闹钟", NotificationManager.IMPORTANCE_HIGH);
            ch.setDescription("随机闹钟到点提醒");
            ch.setSound(null, null);
            ch.enableVibration(false);
            ch.setShowBadge(true);
            ch.setLockscreenVisibility(Notification.VISIBILITY_PUBLIC);
            nm.createNotificationChannel(ch);
        } catch (Throwable ignored) {
        }
    }

    private static PendingIntent openIntent(Context c) {
        Intent open = new Intent(c, MainActivity.class);
        open.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        open.putExtra("ring", true);
        int flags = PendingIntent.FLAG_UPDATE_CURRENT;
        if (Build.VERSION.SDK_INT >= 23) flags |= PendingIntent.FLAG_IMMUTABLE;
        return PendingIntent.getActivity(c, PI_OPEN, open, flags);
    }

    /** 高优先级 + 全屏意图，锁屏也能铺满 */
    static void notifyAlarm(Context c, String title, String text) {
        ensureChannel(c);
        try {
            NotificationManager nm = (NotificationManager) c.getSystemService(Context.NOTIFICATION_SERVICE);
            PendingIntent pi = openIntent(c);

            Notification.Builder b;
            if (Build.VERSION.SDK_INT >= 26) {
                b = new Notification.Builder(c, CHANNEL_ID);
            } else {
                b = new Notification.Builder(c);
            }
            b.setContentTitle(title != null ? title : "该起来了");
            b.setContentText(text != null ? text : "随机闹钟时间到");
            b.setSmallIcon(R.mipmap.ic_launcher);
            b.setAutoCancel(true);
            b.setCategory(Notification.CATEGORY_ALARM);
            b.setPriority(Notification.PRIORITY_MAX);
            b.setVisibility(Notification.VISIBILITY_PUBLIC);
            b.setContentIntent(pi);
            try {
                b.setFullScreenIntent(pi, true);
            } catch (Throwable ignored) {
            }
            nm.notify(NOTIFY_ID, b.build());
        } catch (Throwable ignored) {
        }
    }

    static void cancelNotification(Context c) {
        try {
            NotificationManager nm = (NotificationManager) c.getSystemService(Context.NOTIFICATION_SERVICE);
            nm.cancel(NOTIFY_ID);
        } catch (Throwable ignored) {
        }
    }

    /** 用户自己挑的铃声（SAF 拿到的持久 URI），空串表示跟随系统 */
    static String toneUri(Context c) {
        return prefs(c).getString(KEY_TONE, "");
    }

    static void setToneUri(Context c, String uri) {
        prefs(c).edit().putString(KEY_TONE, uri == null ? "" : uri).apply();
    }

    /** 从 content URI 里取文件名，取不到就给个兜底 */
    static String toneName(Context c, String uriStr) {
        if (uriStr == null || uriStr.isEmpty()) return "";
        try {
            Uri uri = Uri.parse(uriStr);
            android.database.Cursor cur = c.getContentResolver()
                    .query(uri, null, null, null, null);
            if (cur != null) {
                try {
                    int idx = cur.getColumnIndex(android.provider.OpenableColumns.DISPLAY_NAME);
                    if (idx >= 0 && cur.moveToFirst()) {
                        String n = cur.getString(idx);
                        if (n != null && !n.isEmpty()) return n;
                    }
                } finally {
                    cur.close();
                }
            }
        } catch (Throwable ignored) {
        }
        return "已选铃声";
    }

    /** 当前系统闹铃的名字，设置页用来显示"会用哪个声音" */
    static String ringtoneTitle(Context c) {
        String custom = toneUri(c);
        if (!custom.isEmpty()) return toneName(c, custom);
        try {
            Uri uri = RingtoneManager.getDefaultUri(RingtoneManager.TYPE_ALARM);
            if (uri == null) uri = Settings.System.DEFAULT_ALARM_ALERT_URI;
            if (uri == null) return "";
            Ringtone r = RingtoneManager.getRingtone(c, uri);
            if (r == null) return "";
            String t = r.getTitle(c);
            return t == null ? "" : t;
        } catch (Throwable t) {
            return "";
        }
    }

    /** 依次尝试系统闹铃/铃声，任何一个能播就算成功。国产 ROM 上 TYPE_ALARM 偶尔是空 URI */
    static boolean startSound(Context c) {
        stopSound();

        // 不调整音量：跟随用户当前的闹钟音量，避免半夜被拉到最大
        java.util.List<Uri> candidates = new java.util.ArrayList<>();
        String custom = toneUri(c);
        if (!custom.isEmpty()) {
            try {
                candidates.add(Uri.parse(custom));
            } catch (Throwable ignored) {
            }
        }
        candidates.add(RingtoneManager.getDefaultUri(RingtoneManager.TYPE_ALARM));
        candidates.add(Settings.System.DEFAULT_ALARM_ALERT_URI);
        candidates.add(RingtoneManager.getDefaultUri(RingtoneManager.TYPE_RINGTONE));
        candidates.add(Settings.System.DEFAULT_RINGTONE_URI);

        for (Uri uri : candidates) {
            if (uri == null) continue;
            try {
                MediaPlayer p = new MediaPlayer();
                p.setAudioAttributes(new AudioAttributes.Builder()
                        .setUsage(AudioAttributes.USAGE_ALARM)
                        .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
                        .build());
                p.setDataSource(c, uri);
                p.setLooping(true);
                p.prepare();
                p.start();
                player = p;
                return true;
            } catch (Throwable t) {
                player = null;
            }
        }
        return false;
    }

    static void stopSound() {
        if (player != null) {
            try {
                player.stop();
                player.release();
            } catch (Throwable ignored) {
            }
            player = null;
        }
    }

    static void startVibrate(Context c) {
        try {
            Vibrator v = (Vibrator) c.getSystemService(Context.VIBRATOR_SERVICE);
            if (v == null || !v.hasVibrator()) return;
            long[] pattern = {0, 600, 400, 600, 400, 600};
            if (Build.VERSION.SDK_INT >= 26) {
                AudioAttributes attrs = new AudioAttributes.Builder()
                        .setUsage(AudioAttributes.USAGE_ALARM)
                        .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
                        .build();
                v.vibrate(VibrationEffect.createWaveform(pattern, 0), attrs);
            } else {
                v.vibrate(pattern, 0);
            }
        } catch (Throwable ignored) {
        }
    }

    static void stopVibrate(Context c) {
        try {
            Vibrator v = (Vibrator) c.getSystemService(Context.VIBRATOR_SERVICE);
            if (v != null) v.cancel();
        } catch (Throwable ignored) {
        }
    }

    static void wake(MainActivity activity) {
        if (activity == null) return;
        activity.runOnUiThread(new Runnable() {
            @Override
            public void run() {
                try {
                    if (Build.VERSION.SDK_INT >= 27) {
                        activity.setShowWhenLocked(true);
                        activity.setTurnScreenOn(true);
                    }
                    activity.getWindow().addFlags(android.view.WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
                } catch (Throwable ignored) {
                }
            }
        });
    }

    static void releaseScreen(MainActivity activity) {
        if (activity == null) return;
        activity.runOnUiThread(new Runnable() {
            @Override
            public void run() {
                try {
                    if (Build.VERSION.SDK_INT >= 27) {
                        activity.setShowWhenLocked(false);
                        activity.setTurnScreenOn(false);
                    }
                    activity.getWindow().clearFlags(android.view.WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
                } catch (Throwable ignored) {
                }
            }
        });
    }

    static void startRing(Context c, MainActivity activity, String title, String text) {
        startRing(c, activity, title, text, 180);
    }

    static void startRing(Context c, MainActivity activity, String title, String text, int maxSec) {
        ensureChannel(c);
        acquireWake(c);
        notifyAlarm(c, title, text);
        startSound(c);
        startVibrate(c);
        if (activity != null) wake(activity);

        // 原生侧兜底自动停：界面没起来时也不会响一整夜
        ringCtx = c.getApplicationContext();
        handler.removeCallbacks(autoStop);
        handler.postDelayed(autoStop, Math.max(20, maxSec) * 1000L);
    }

    static void stopRing(Context c, MainActivity activity) {
        handler.removeCallbacks(autoStop);
        stopSound();
        stopVibrate(c);
        cancelNotification(c);
        releaseWake();
        if (activity != null) releaseScreen(activity);
    }

    private static final Handler handler = new Handler(Looper.getMainLooper());
    private static Context ringCtx;

    private static final Runnable autoStop = new Runnable() {
        @Override
        public void run() {
            try {
                stopSound();
                if (ringCtx != null) {
                    stopVibrate(ringCtx);
                    cancelNotification(ringCtx);
                }
                releaseWake();
            } catch (Throwable ignored) {
            }
        }
    };

    private static PowerManager.WakeLock wakeLock;

    /** 响铃期间握住 CPU，避免广播处理完进程就被冻结 */
    static void acquireWake(Context c) {
        try {
            if (wakeLock != null && wakeLock.isHeld()) return;
            PowerManager pm = (PowerManager) c.getSystemService(Context.POWER_SERVICE);
            if (pm == null) return;
            wakeLock = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "mmbox:ring");
            wakeLock.setReferenceCounted(false);
            wakeLock.acquire(5 * 60 * 1000L);
        } catch (Throwable ignored) {
        }
    }

    static void releaseWake() {
        try {
            if (wakeLock != null && wakeLock.isHeld()) wakeLock.release();
        } catch (Throwable ignored) {
        }
    }

    static boolean isIgnoringBattery(Context c) {
        try {
            android.os.PowerManager pm = (android.os.PowerManager) c.getSystemService(Context.POWER_SERVICE);
            return pm != null && pm.isIgnoringBatteryOptimizations(c.getPackageName());
        } catch (Throwable t) {
            return false;
        }
    }

    static void openSettings(Context c, String target) {
        String pkg = c.getPackageName();
        Intent intent = null;
        try {
            switch (target) {
                case "notification":
                    intent = new Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS);
                    intent.putExtra("android.provider.extra.APP_PACKAGE", pkg);
                    break;
                case "exact":
                    if (Build.VERSION.SDK_INT >= 31) {
                        intent = new Intent(Settings.ACTION_REQUEST_SCHEDULE_EXACT_ALARM);
                        intent.setData(Uri.parse("package:" + pkg));
                    }
                    break;
                case "battery":
                    intent = new Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS);
                    intent.setData(Uri.parse("package:" + pkg));
                    break;
                case "fullscreen":
                    if (Build.VERSION.SDK_INT >= 34) {
                        intent = new Intent(Settings.ACTION_MANAGE_APP_USE_FULL_SCREEN_INTENT);
                        intent.setData(Uri.parse("package:" + pkg));
                    }
                    break;
                case "autostart":
                    if (openAutoStart(c)) return;
                    break;
                default:
                    break;
            }
        } catch (Throwable ignored) {
        }

        if (intent != null) {
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            try {
                if (intent.resolveActivity(c.getPackageManager()) != null) {
                    c.startActivity(intent);
                    return;
                }
            } catch (Throwable ignored) {
            }
        }
        openAppDetails(c);
    }

    /** 国产 ROM 的自启动页没有统一 API，挨个试，失败就退应用详情 */
    private static boolean openAutoStart(Context c) {
        String[][] targets = {
                {"com.vivo.permissionmanager", "com.vivo.permissionmanager.activity.BgStartUpManagerActivity"},
                {"com.iqoo.secure", "com.iqoo.secure.ui.phoneoptimize.AddWhiteListActivity"},
                {"com.iqoo.secure", "com.iqoo.secure.ui.phoneoptimize.BgStartUpManager"},
                {"com.vivo.permissionmanager", "com.vivo.permissionmanager.activity.PurviewTabActivity"},
                {"com.miui.securitycenter", "com.miui.permcenter.autostart.AutoStartManagementActivity"},
                {"com.coloros.safecenter", "com.coloros.safecenter.permission.startup.StartupAppListActivity"},
                {"com.huawei.systemmanager", "com.huawei.systemmanager.startupmgr.ui.StartupNormalAppListActivity"}
        };
        for (String[] t : targets) {
            try {
                Intent i = new Intent();
                i.setComponent(new android.content.ComponentName(t[0], t[1]));
                i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                if (i.resolveActivity(c.getPackageManager()) != null) {
                    c.startActivity(i);
                    return true;
                }
            } catch (Throwable ignored) {
            }
        }
        return false;
    }

    private static void openAppDetails(Context c) {
        try {
            Intent i = new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS);
            i.setData(Uri.parse("package:" + c.getPackageName()));
            i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            c.startActivity(i);
        } catch (Throwable ignored) {
        }
    }
}
