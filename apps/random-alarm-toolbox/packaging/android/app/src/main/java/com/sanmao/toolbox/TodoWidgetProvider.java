package com.sanmao.toolbox;

import android.app.PendingIntent;
import android.appwidget.AppWidgetManager;
import android.appwidget.AppWidgetProvider;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.widget.RemoteViews;

/**
 * 待办速览小组件。
 *
 * 桌面小组件跑在 launcher 进程里，读不到 WebView 的 localStorage，
 * 所以数据由 JS 通过 NativeBridge 的 "widget" 指令写进 SharedPreferences，
 * 这里只负责把缓存渲染出来。
 */
public class TodoWidgetProvider extends AppWidgetProvider {

    static final String PREFS = "mmbox_widget";

    static void refresh(Context ctx) {
        try {
            AppWidgetManager mgr = AppWidgetManager.getInstance(ctx);
            ComponentName cn = new ComponentName(ctx, TodoWidgetProvider.class);
            int[] ids = mgr.getAppWidgetIds(cn);
            for (int id : ids) {
                mgr.updateAppWidget(id, build(ctx));
            }
        } catch (Throwable ignored) {
        }
    }

    static RemoteViews build(Context ctx) {
        SharedPreferences sp = ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
        int count = sp.getInt("count", 0);
        String first = sp.getString("first", "");

        RemoteViews v = new RemoteViews(ctx.getPackageName(), R.layout.widget_todo);

        if (count > 0) {
            v.setTextViewText(R.id.widget_count, count + " 项待办");
            v.setTextViewText(R.id.widget_title, first.isEmpty() ? "点一下查看" : first);
        } else {
            v.setTextViewText(R.id.widget_count, "暂无待办");
            v.setTextViewText(R.id.widget_title, "点一下，记一件事");
        }

        Intent open = new Intent(ctx, MainActivity.class);
        open.setFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP);
        // 点组件直接进新建待办，而不是回到列表
        open.putExtra("route", "todo-edit");
        PendingIntent pi = PendingIntent.getActivity(
                ctx, 0, open,
                PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
        v.setOnClickPendingIntent(R.id.widget_root, pi);

        return v;
    }

    @Override
    public void onUpdate(Context ctx, AppWidgetManager mgr, int[] ids) {
        for (int id : ids) {
            mgr.updateAppWidget(id, build(ctx));
        }
    }

    @Override
    public void onEnabled(Context ctx) {
        refresh(ctx);
    }
}
