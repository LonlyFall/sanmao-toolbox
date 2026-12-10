package com.sanmao.toolbox;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;

import java.text.SimpleDateFormat;
import java.util.Date;
import java.util.Locale;

/**
 * 到点接收器。这里是整条链路最关键的一环：
 * 它由 AlarmManager 直接拉起，不依赖应用进程是否还活着。
 */
public class AlarmReceiver extends BroadcastReceiver {

    @Override
    public void onReceive(Context context, Intent intent) {
        long at = intent != null ? intent.getLongExtra("at", 0) : 0;
        String time = at > 0
                ? new SimpleDateFormat("HH:mm", Locale.getDefault()).format(new Date(at))
                : "";

        // 先把声音/振动/通知拉起来，保证即使界面起不来也至少有提醒
        AlarmScheduler.startRing(context, null, "该起来了",
                time.isEmpty() ? "随机闹钟时间到" : "随机闹钟 " + time);

        // 再尝试把界面带到前台（setAlarmClock 触发时系统会临时放行后台启动）
        try {
            Intent open = new Intent(context, MainActivity.class);
            open.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK
                    | Intent.FLAG_ACTIVITY_CLEAR_TOP
                    | Intent.FLAG_ACTIVITY_SINGLE_TOP);
            open.putExtra("ring", true);
            context.startActivity(open);
        } catch (Throwable ignored) {
        }
    }
}
