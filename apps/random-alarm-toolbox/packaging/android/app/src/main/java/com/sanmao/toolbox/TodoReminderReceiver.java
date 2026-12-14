package com.sanmao.toolbox;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;

/** 待办到点：由 AlarmManager 拉起，不依赖应用进程是否存活 */
public class TodoReminderReceiver extends BroadcastReceiver {

    @Override
    public void onReceive(Context context, Intent intent) {
        if (intent == null) return;
        String id = intent.getStringExtra("id");
        String title = intent.getStringExtra("title");
        String mode = intent.getStringExtra("mode");
        TodoReminder.fire(context, id, title, mode);
    }
}
