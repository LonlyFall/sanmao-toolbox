# 可选增强：让闹钟扛住「重启」和「杀进程」

当前工程用 `AlarmManager.setAlarmClock` 排闹钟，到点由系统拉起 `io.dcloud.PandoraEntry`，
**进程被杀也能响**。但有两件事 `plus.android` 做不到，必须在清单里静态注册组件：

| 缺口 | 现象 | 原因 |
| --- | --- | --- |
| 没有 `BOOT_COMPLETED` 接收器 | 重启手机后，在打开 App 之前不会响 | AlarmManager 里的闹钟在重启时被清空 |
| 没有静态广播接收器 | 响铃必须依赖 Activity 拉起 | 运行时注册的 receiver 随进程死亡 |

这里放的是**实现规格**，不是可直接编译的插件。原因很实在：UTS 插件的包名
（`uts.sdk.modules.xxx`）与清单里的 `receiver android:name` 必须和编译产物一致，
在没有自定义基座的环境里写死类名，十有八九是错的——宁可给准确步骤，也不塞一段看着能跑、
实际装不上就编译失败的代码。

---

## 落地步骤

1. **建 UTS 插件**：HBuilderX 右键 `uni_modules` → 新建 UTS 插件 → 插件 id 用 `random-alarm-native`。
2. **写两个接收器**（`utssdk/app-android/index.uts`）：

   ```ts
   import BroadcastReceiver from 'android.content.BroadcastReceiver'
   import Context from 'android.content.Context'
   import Intent from 'android.content.Intent'

   export class AlarmReceiver extends BroadcastReceiver {
     override onReceive(context: Context, intent: Intent) {
       // 1) 建高优先级通知渠道（IMPORTANCE_HIGH）
       // 2) Notification.Builder + setFullScreenIntent(pi, true)
       // 3) startActivity(PandoraEntry, FLAG_ACTIVITY_NEW_TASK)
       // 4) 从 SharedPreferences 读出重复规则，排下一次
     }
   }

   export class BootReceiver extends BroadcastReceiver {
     override onReceive(context: Context, intent: Intent) {
       // 读 SharedPreferences 里的 next_at，未来时间则重新 setAlarmClock
     }
   }
   ```

3. **声明组件**（`utssdk/app-android/AndroidManifest.xml`）：

   ```xml
   <manifest xmlns:android="http://schemas.android.com/apk/res/android">
     <uses-permission android:name="android.permission.RECEIVE_BOOT_COMPLETED"/>
     <application>
       <receiver android:name="uts.sdk.modules.randomAlarmNative.AlarmReceiver"
                 android:exported="false"/>
       <receiver android:name="uts.sdk.modules.randomAlarmNative.BootReceiver"
                 android:exported="true">
         <intent-filter>
           <action android:name="android.intent.action.BOOT_COMPLETED"/>
           <action android:name="android.intent.action.LOCKED_BOOT_COMPLETED"/>
           <action android:name="android.intent.action.MY_PACKAGE_REPLACED"/>
         </intent-filter>
       </receiver>
     </application>
   </manifest>
   ```

   `receiver` 的类名以编译产物为准：先编译一次，在 `unpackage/` 里搜
   `uts.sdk.modules` 确认实际包名，再回填。

4. **JS 侧改一行**：`common/native/android-plus.js` 的 `scheduleAlarm` 里，把
   `PendingIntent.getActivity(...)` 换成 `PendingIntent.getBroadcast(..., AlarmReceiver)`，
   并在每次排班成功后把 `at` 写进原生 SharedPreferences（开机时读它）。

5. **必须用自定义基座**：UTS 插件不编译进标准基座，运行前要
   「运行 → 运行到手机 → 制作自定义调试基座」。

---

## 值不值得做

- 如果你的用法是「每天午睡、手机不关机」——**不需要**，现在的实现已经够。
- 如果经常重启手机，或者需要「锁屏状态下不亮屏也能响」——值得，`BootReceiver` 是唯一解。
- 如果只是自己用，另一个更省事的兜底：在系统时钟里设一个 14:05 的普通闹钟，
  万一随机闹钟被系统杀了，还有一道保险。
