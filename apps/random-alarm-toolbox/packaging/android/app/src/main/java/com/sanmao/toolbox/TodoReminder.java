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
import android.net.Uri;
import android.os.Build;

import org.json.JSONObject;

import java.util.Map;

/**
 * 待办提醒：按待办自己的时间点登记 AlarmManager，到点弹通知。
 *
 * 三种方式由待办自己选（`remind` 字段）：
 *   notify  普通通知，默认提示音
 *   sound   高优先级 + 通知音（类似微信），会响一声
 *   alarm   高优先级 + 闹钟音 + 全屏弹出，按闹钟对待
 *
 * 与随机闹钟（AlarmScheduler）分开存：待办可以有多个，闹钟只有一个。
 */
public final class TodoReminder {

    static final String ACTION = "com.sanmao.toolbox.TODO_REMIND";
    static final String PREFS = "mmbox_todo_reminders";
    static final String CH_NOTIFY = "todo-notify";
    static final String CH_SOUND = "todo-sound";
    static final String CH_ALARM = "todo-alarm";
    static final int NOTIFY_BASE = 51000;

    private TodoReminder() {
    }

    static SharedPreferences prefs(Context c) {
        return c.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
    }

    private static AlarmManager am(Context c) {
        return (AlarmManager) c.getSystemService(Context.ALARM_SERVICE);
    }

    private static String normMode(String mode) {
        if ("sound".equals(mode)) return "sound";
        if ("alarm".equals(mode)) return "alarm";
        return "notify";
    }

    private static int reqCode(String id) {
        return 0x51000000 | (id.hashCode() & 0xFFFFF);
    }

    private static PendingIntent intentFor(Context c, String id, long at, String title, String mode, int flags) {
        Intent i = new Intent(c, TodoReminderReceiver.class);
        i.setAction(ACTION);
        i.setData(Uri.parse("mmbox://todo/" + id));
        i.putExtra("id", id);
        i.putExtra("at", at);
        i.putExtra("title", title);
        i.putExtra("mode", normMode(mode));
        int f = flags | PendingIntent.FLAG_IMMUTABLE;
        return PendingIntent.getBroadcast(c, reqCode(id), i, f);
    }

    /** 登记一条提醒；at 已过期则不登记 */
    static void schedule(Context c, String id, long at, String title, String mode) {
        if (id == null || id.isEmpty() || at <= System.currentTimeMillis() + 1000) {
            cancel(c, id);
            return;
        }
        ensureChannels(c);

        String m = normMode(mode);
        try {
            JSONObject o = new JSONObject();
            o.put("at", at);
            o.put("title", title == null ? "" : title);
            o.put("mode", m);
            prefs(c).edit().putString("t:" + id, o.toString()).apply();
        } catch (Throwable ignored) {
        }

        PendingIntent pi = intentFor(c, id, at, title, m, PendingIntent.FLAG_UPDATE_CURRENT);
        AlarmManager a = am(c);
        try {
            boolean exact = true;
            if (Build.VERSION.SDK_INT >= 31) exact = a.canScheduleExactAlarms();
            if (exact) {
                a.setExactAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, at, pi);
            } else {
                a.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, at, pi);
            }
        } catch (Throwable t) {
            try {
                a.set(AlarmManager.RTC_WAKEUP, at, pi);
            } catch (Throwable ignored) {
            }
        }
    }

    static void cancel(Context c, String id) {
        if (id == null || id.isEmpty()) return;
        try {
            PendingIntent pi = intentFor(c, id, 0, "", "notify", PendingIntent.FLAG_NO_CREATE);
            if (pi != null) am(c).cancel(pi);
        } catch (Throwable ignored) {
        }
        prefs(c).edit().remove("t:" + id).apply();
    }

    static void forget(Context c, String id) {
        if (id != null) prefs(c).edit().remove("t:" + id).apply();
    }

    /** 重启/更新/改时间后，把所有还没到点的提醒重新登记 */
    static void rescheduleAll(Context c) {
        ensureChannels(c);
        long now = System.currentTimeMillis();
        SharedPreferences sp = prefs(c);
        Map<String, ?> all = sp.getAll();
        for (Map.Entry<String, ?> e : all.entrySet()) {
            String key = e.getKey();
            if (!key.startsWith("t:")) continue;
            String id = key.substring(2);
            try {
                JSONObject o = new JSONObject(String.valueOf(e.getValue()));
                long at = o.optLong("at", 0);
                if (at > now + 1000) {
                    schedule(c, id, at, o.optString("title", ""), o.optString("mode", "notify"));
                } else {
                    forget(c, id);
                }
            } catch (Throwable ignored) {
            }
        }
    }

    static void ensureChannels(Context c) {
        if (Build.VERSION.SDK_INT < 26) return;
        NotificationManager nm = (NotificationManager) c.getSystemService(Context.NOTIFICATION_SERVICE);
        if (nm == null) return;

        NotificationChannel notify = new NotificationChannel(
                CH_NOTIFY, "待办提醒", NotificationManager.IMPORTANCE_DEFAULT);
        notify.setDescription("到时间时提醒你有一条待办");
        nm.createNotificationChannel(notify);

        NotificationChannel sound = new NotificationChannel(
                CH_SOUND, "待办提醒（提示音）", NotificationManager.IMPORTANCE_HIGH);
        sound.setDescription("来一声提示音，类似微信");
        sound.setSound(android.provider.Settings.System.DEFAULT_NOTIFICATION_URI,
                new AudioAttributes.Builder()
                        .setUsage(AudioAttributes.USAGE_NOTIFICATION)
                        .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
                        .build());
        sound.enableVibration(true);
        nm.createNotificationChannel(sound);

        NotificationChannel alarm = new NotificationChannel(
                CH_ALARM, "待办提醒（闹钟）", NotificationManager.IMPORTANCE_HIGH);
        alarm.setDescription("按闹钟处理：全屏弹出并响铃");
        alarm.setSound(android.provider.Settings.System.DEFAULT_ALARM_ALERT_URI,
                new AudioAttributes.Builder()
                        .setUsage(AudioAttributes.USAGE_ALARM)
                        .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
                        .build());
        alarm.enableVibration(true);
        alarm.setVibrationPattern(new long[]{0, 600, 400, 600});
        nm.createNotificationChannel(alarm);
    }

    /** 到点：发通知 */
    static void fire(Context c, String id, String title, String mode) {
        ensureChannels(c);
        NotificationManager nm = (NotificationManager) c.getSystemService(Context.NOTIFICATION_SERVICE);
        if (nm == null) return;

        String m = normMode(mode);
        String ch = "sound".equals(m) ? CH_SOUND : "alarm".equals(m) ? CH_ALARM : CH_NOTIFY;

        Intent open = new Intent(c, MainActivity.class);
        open.setFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP);
        open.putExtra("route", "todo");
        PendingIntent pi = PendingIntent.getActivity(
                c, reqCode(id), open, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);

        Notification.Builder b;
        if (Build.VERSION.SDK_INT >= 26) {
            b = new Notification.Builder(c, ch);
        } else {
            b = new Notification.Builder(c);
            if (!"notify".equals(m)) {
                b.setSound(Uri.parse("alarm".equals(m)
                        ? android.provider.Settings.System.DEFAULT_ALARM_ALERT_URI.toString()
                        : android.provider.Settings.System.DEFAULT_NOTIFICATION_URI.toString()));
            }
        }

        String text = title == null || title.isEmpty() ? "你有一条待办到点了" : title;
        b.setSmallIcon(android.R.drawable.ic_lock_idle_alarm)
                .setContentTitle("待办提醒")
                .setContentText(text)
                .setAutoCancel(true)
                .setContentIntent(pi)
                .setWhen(System.currentTimeMillis());

        if (Build.VERSION.SDK_INT >= 21) {
            b.setCategory("alarm".equals(m) ? Notification.CATEGORY_ALARM : Notification.CATEGORY_REMINDER);
        }
        if ("alarm".equals(m) && Build.VERSION.SDK_INT >= 21) {
            b.setFullScreenIntent(pi, true);
        }

        try {
            nm.notify(NOTIFY_BASE + (id == null ? 0 : (id.hashCode() & 0x3FF)), b.build());
        } catch (Throwable ignored) {
        }

        // 一次性提醒，触发后从存盘里移除，避免重启后又响一次
        forget(c, id);
    }
}
