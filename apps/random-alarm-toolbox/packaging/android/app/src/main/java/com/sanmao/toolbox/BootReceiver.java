package com.sanmao.toolbox;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;

/**
 * 开机 / 应用更新 / 系统时间变化后，按存盘的计划把闹钟重新登记一遍。
 * AlarmManager 里的闹钟在重启后会丢失，这一步是"重启自恢复"的唯一解。
 */
public class BootReceiver extends BroadcastReceiver {

    @Override
    public void onReceive(Context context, Intent intent) {
        long at = AlarmScheduler.prefs(context).getLong(AlarmScheduler.KEY_AT, 0);
        if (at > System.currentTimeMillis() + 5000) {
            boolean secret = AlarmScheduler.prefs(context).getBoolean(AlarmScheduler.KEY_SECRET, true);
            AlarmScheduler.schedule(context, at, 10, secret);
        }
        // 待办提醒也要重新登记，否则重启后不会再响
        TodoReminder.rescheduleAll(context);
    }
}
