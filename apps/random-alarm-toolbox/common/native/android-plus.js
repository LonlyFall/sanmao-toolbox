/**
 * Android 原生能力封装（基于 plus.android 反射，标准基座即可运行，不需要自定义基座）
 * ------------------------------------------------------------------
 * 只做一件事：把 Android 闹钟/通知/权限那些"Java 才有的东西"包装成
 * 带 try/catch 的纯函数，任何一步失败都返回 { ok:false, error }，绝不抛到页面上。
 *
 * 关键取舍：
 *   - 优先 setAlarmClock（系统级闹钟，Doze/省电模式下仍会唤醒，且能在锁屏上拉起界面）；
 *   - 不行退 setExactAndAllowWhileIdle；再不行退 setWindow（±N 分钟，模糊但不丢）；
 *   - 响铃靠 AlarmManager 的 PendingIntent 直接拉起 DCloud 主 Activity，
 *     冷启动后由 App.vue 检查"是否到点"再跳响铃页，不依赖 intent 参数透传。
 */

const RTC_WAKEUP = 0;
const FLAG_ACTIVITY_NEW_TASK = 0x10000000;
const FLAG_UPDATE_CURRENT = 0x08000000;
const FLAG_IMMUTABLE = 0x04000000;
const FLAG_NO_CREATE = 0x20000000;
const PI_REQUEST_CODE = 0x4d42; // "MB"

const NOTIFY_ID = 0x4d42;
const CHANNEL_ID = 'mmbox-random-alarm';
const STREAM_ALARM = 2;

let ringtonePlayer = null;
let vibrateTimer = null;

const classCache = Object.create(null);

export function isAndroid() {
  return typeof plus !== 'undefined' && plus.os && plus.os.name === 'Android';
}

function cls(name) {
  if (!classCache[name]) classCache[name] = plus.android.importClass(name);
  return classCache[name];
}

function ctx() {
  return plus.android.runtimeMainActivity();
}

function pkgName() {
  try {
    return ctx().getPackageName();
  } catch (e) {
    return '';
  }
}

function logErr(scope, e) {
  console.warn('[native:' + scope + ']', (e && e.message) || e);
}

/** Android API 级别；拿不到就用系统版本号兜底映射 */
export function sdkInt() {
  if (!isAndroid()) return 0;
  try {
    const V = cls('android.os.Build$VERSION');
    const v = plus.android.getAttribute(V, 'SDK_INT');
    if (v) return Number(v);
  } catch (e) {
    /* 走下面的映射 */
  }
  const major = parseInt(String(plus.os.version || '0').split('.')[0], 10) || 0;
  const map = { 16: 36, 15: 35, 14: 34, 13: 33, 12: 31, 11: 30, 10: 29, 9: 28, 8: 26, 7: 24, 6: 23 };
  return map[major] || 0;
}

export function deviceInfo() {
  if (!isAndroid()) {
    return { brand: '', model: '', os: '', sdk: 0, version: '', isVivo: false, isIQOO: false };
  }
  let brand = '';
  let model = '';
  try {
    brand = plus.device.vendor || '';
  } catch (e) {}
  try {
    model = plus.device.model || '';
  } catch (e) {}
  const blob = (brand + ' ' + model).toLowerCase();
  return {
    brand,
    model,
    os: String(plus.os.version || ''),
    sdk: sdkInt(),
    version: (function () {
      try {
        return plus.runtime.version || '';
      } catch (e) {
        return '';
      }
    })(),
    isVivo: blob.indexOf('vivo') >= 0,
    isIQOO: blob.indexOf('iqoo') >= 0 || blob.indexOf('vivo') >= 0
  };
}

export function netInfo() {
  return { ok: false, addresses: [] };
}

/** 新版 Android 的权限查询：已授权返回 true */
function checkSelfPermission(perm) {
  try {
    const r = plus.android.invoke(ctx(), 'checkSelfPermission', perm);
    return Number(r) === 0;
  } catch (e) {
    logErr('checkSelfPermission', e);
    return false;
  }
}

function getSystemService(name) {
  return ctx().getSystemService(name);
}

/* ------------------------------------------------------------------ */
/* 权限状态                                                             */
/* ------------------------------------------------------------------ */

export function hasNotificationPermission() {
  if (!isAndroid()) return false;
  try {
    const nm = getSystemService('notification');
    const enabled = plus.android.invoke(nm, 'areNotificationsEnabled');
    if (!enabled) return false;
    if (sdkInt() >= 33) return checkSelfPermission('android.permission.POST_NOTIFICATIONS');
    return true;
  } catch (e) {
    logErr('notification', e);
    return false;
  }
}

export function canScheduleExact() {
  if (!isAndroid()) return false;
  if (sdkInt() < 31) return true;
  try {
    const am = getSystemService('alarm');
    return !!plus.android.invoke(am, 'canScheduleExactAlarms');
  } catch (e) {
    logErr('canScheduleExact', e);
    return false;
  }
}

export function isIgnoringBattery() {
  if (!isAndroid()) return false;
  try {
    const pm = getSystemService('power');
    return !!plus.android.invoke(pm, 'isIgnoringBatteryOptimizations', pkgName());
  } catch (e) {
    logErr('battery', e);
    return false;
  }
}

/** Android 14 起全屏通知需要单独授权；低版本视为可用 */
export function canUseFullScreenIntent() {
  if (!isAndroid()) return false;
  if (sdkInt() < 34) return true;
  try {
    const nm = getSystemService('notification');
    return !!plus.android.invoke(nm, 'canUseFullScreenIntent');
  } catch (e) {
    logErr('fullScreenIntent', e);
    return true; // 查不到就别拦着用户
  }
}

/* ------------------------------------------------------------------ */
/* 跳转系统设置                                                         */
/* ------------------------------------------------------------------ */

function startIntent(intent) {
  try {
    const pm = ctx().getPackageManager();
    const resolved = plus.android.invoke(intent, 'resolveActivity', pm);
    if (!resolved) return false;
    ctx().startActivity(intent);
    return true;
  } catch (e) {
    logErr('startActivity', e);
    return false;
  }
}

function actionIntent(action, dataUri) {
  const Intent = cls('android.content.Intent');
  const intent = new Intent(action);
  intent.addFlags(FLAG_ACTIVITY_NEW_TASK);
  if (dataUri) {
    const Uri = cls('android.net.Uri');
    intent.setData(Uri.parse(dataUri));
  }
  return intent;
}

function componentIntent(pkg, component) {
  const Intent = cls('android.content.Intent');
  const ComponentName = cls('android.content.ComponentName');
  const intent = new Intent();
  intent.addFlags(FLAG_ACTIVITY_NEW_TASK);
  intent.setComponent(new ComponentName(pkg, component));
  return intent;
}

export function openNotificationSettings() {
  if (!isAndroid()) return false;
  let ok = false;
  try {
    const Intent = cls('android.content.Intent');
    const intent = new Intent('android.settings.APP_NOTIFICATION_SETTINGS');
    intent.addFlags(FLAG_ACTIVITY_NEW_TASK);
    intent.putExtra('android.provider.extra.APP_PACKAGE', pkgName());
    ok = startIntent(intent);
  } catch (e) {
    logErr('openNotificationSettings', e);
  }
  return ok || openAppSettings();
}

export function openExactAlarmSettings() {
  if (!isAndroid()) return false;
  if (sdkInt() >= 31) {
    try {
      const intent = actionIntent('android.settings.REQUEST_SCHEDULE_EXACT_ALARM', 'package:' + pkgName());
      if (startIntent(intent)) return true;
    } catch (e) {
      logErr('openExactAlarmSettings', e);
    }
  }
  return openAppSettings();
}

export function openBatterySettings() {
  if (!isAndroid()) return false;
  try {
    const intent = actionIntent('android.settings.REQUEST_IGNORE_BATTERY_OPTIMIZATIONS', 'package:' + pkgName());
    if (startIntent(intent)) return true;
  } catch (e) {
    logErr('openBatterySettings', e);
  }
  try {
    const fallback = actionIntent('android.settings.IGNORE_BATTERY_OPTIMIZATION_SETTINGS');
    if (startIntent(fallback)) return true;
  } catch (e) {
    logErr('openBatterySettings#fallback', e);
  }
  return openAppSettings();
}

export function openFullScreenIntentSettings() {
  if (!isAndroid()) return false;
  if (sdkInt() >= 34) {
    try {
      const intent = actionIntent('android.settings.MANAGE_APP_USE_FULL_SCREEN_INTENT', 'package:' + pkgName());
      if (startIntent(intent)) return true;
    } catch (e) {
      logErr('openFullScreenIntentSettings', e);
    }
  }
  return openNotificationSettings();
}

export function openAppSettings() {
  if (!isAndroid()) return false;
  try {
    return startIntent(actionIntent('android.settings.APPLICATION_DETAILS_SETTINGS', 'package:' + pkgName()));
  } catch (e) {
    logErr('openAppSettings', e);
    return false;
  }
}

/**
 * 自启动 / 后台运行白名单。国产 ROM 没有统一 API，只能挨个试厂商页面。
 * 返回 { ok, via } 便于 UI 告诉用户"没跳成功就手动找"。
 */
const AUTO_START_TARGETS = [
  // vivo / iQOO（OriginOS）：i管家 → 应用管理 → 自启动
  ['com.vivo.permissionmanager', 'com.vivo.permissionmanager.activity.BgStartUpManagerActivity'],
  ['com.iqoo.secure', 'com.iqoo.secure.ui.phoneoptimize.AddWhiteListActivity'],
  ['com.iqoo.secure', 'com.iqoo.secure.ui.phoneoptimize.BgStartUpManager'],
  ['com.vivo.permissionmanager', 'com.vivo.permissionmanager.activity.PurviewTabActivity'],
  // 其它常见 ROM，顺手兼容
  ['com.miui.securitycenter', 'com.miui.permcenter.autostart.AutoStartManagementActivity'],
  ['com.coloros.safecenter', 'com.coloros.safecenter.permission.startup.StartupAppListActivity'],
  ['com.oppo.safe', 'com.oppo.safe.permission.startup.StartupAppListActivity'],
  ['com.huawei.systemmanager', 'com.huawei.systemmanager.startupmgr.ui.StartupNormalAppListActivity'],
  ['com.samsung.android.lool', 'com.samsung.android.sm.ui.battery.BatteryActivity']
];

export function openAutoStartSettings() {
  if (!isAndroid()) return false;
  for (let i = 0; i < AUTO_START_TARGETS.length; i++) {
    const t = AUTO_START_TARGETS[i];
    try {
      if (startIntent(componentIntent(t[0], t[1]))) {
        return { ok: true, via: t[0] };
      }
    } catch (e) {
      /* 该机型没有这个页面，继续试下一个 */
    }
  }
  return { ok: openAppSettings(), via: 'app-details' };
}

/** 应用详情页能让用户手动改"电池 → 后台耗电管理"，作为最后兜底 */
export function openBackgroundSettings() {
  return openBatterySettings();
}

/* ------------------------------------------------------------------ */
/* 申请运行时权限（Android 13+ 的通知权限必须弹系统框）                   */
/* ------------------------------------------------------------------ */

export function requestNotificationPermission() {
  return new Promise((resolve) => {
    if (!isAndroid() || sdkInt() < 33) {
      resolve({ ok: true, skipped: true });
      return;
    }
    try {
      plus.android.requestPermissions(
        ['android.permission.POST_NOTIFICATIONS'],
        (res) => {
          const granted = (res.granted || []).indexOf('android.permission.POST_NOTIFICATIONS') >= 0;
          resolve({ ok: granted });
        },
        (err) => {
          logErr('requestNotificationPermission', err);
          resolve({ ok: false, error: String(err && err.message) });
        }
      );
    } catch (e) {
      logErr('requestNotificationPermission', e);
      resolve({ ok: false, error: String(e && e.message) });
    }
  });
}

/* ------------------------------------------------------------------ */
/* 闹钟调度                                                             */
/* ------------------------------------------------------------------ */

function buildLaunchIntent(at) {
  const Intent = cls('android.content.Intent');
  const intent = new Intent();
  // DCloud 的入口 Activity，冷启动会走 App.vue 的 onLaunch
  intent.setClassName(ctx(), 'io.dcloud.PandoraEntry');
  intent.setAction('android.intent.action.MAIN');
  intent.addCategory('android.intent.category.LAUNCHER');
  intent.putExtra('mmbox_alarm', 'ring');
  intent.putExtra('mmbox_at', String(at));
  intent.addFlags(FLAG_ACTIVITY_NEW_TASK | 0x20000000); // NEW_TASK | SINGLE_TOP
  return intent;
}

function alarmPendingIntent(at, noCreate) {
  const PendingIntent = cls('android.app.PendingIntent');
  const flags = (noCreate ? FLAG_NO_CREATE : FLAG_UPDATE_CURRENT) | FLAG_IMMUTABLE;
  return PendingIntent.getActivity(ctx(), PI_REQUEST_CODE, buildLaunchIntent(at), flags);
}

/**
 * 设定精确闹钟
 * @param {number} at 绝对时间戳（毫秒）
 * @param {number} fallbackMinutes 精确权限缺失时的模糊窗口（±分钟）
 * @param {{secret?: boolean}} options secret=true 时不用系统闹钟接口，
 *        因为 setAlarmClock 会把时间显示在锁屏和状态栏上——那就等于提前剧透了
 */
export function scheduleAlarm(at, fallbackMinutes = 10, options = {}) {
  if (!isAndroid()) return { ok: false, mode: 'none', error: 'not-android' };
  const result = { ok: false, mode: 'none', error: '' };
  const secret = !!(options && options.secret);

  let am;
  try {
    am = getSystemService('alarm');
  } catch (e) {
    logErr('alarmService', e);
    return { ok: false, mode: 'none', error: 'no-alarm-service' };
  }

  const pi = alarmPendingIntent(at, false);

  // 1) 系统闹钟：优先级最高，Doze 下也能唤醒，锁屏可拉起界面
  //    代价是系统会在锁屏/状态栏显示"下一个闹钟 13:47"，保密模式下必须跳过
  if (!secret && canScheduleExact()) {
    try {
      const info = plus.android.newObject('android.app.AlarmManager$AlarmClockInfo', at, pi);
      plus.android.invoke(am, 'setAlarmClock', info, pi);
      return { ok: true, mode: 'alarm-clock', error: '' };
    } catch (e) {
      logErr('setAlarmClock', e);
      result.error = 'setAlarmClock: ' + ((e && e.message) || e);
    }
  }

  // 2) 精确但非闹钟：允许在 Doze 中触发
  if (canScheduleExact()) {
    try {
      plus.android.invoke(am, 'setExactAndAllowWhileIdle', RTC_WAKEUP, at, pi);
      return { ok: true, mode: 'exact-idle', error: '' };
    } catch (e) {
      logErr('setExactAndAllowWhileIdle', e);
      result.error = 'setExact: ' + ((e && e.message) || e);
    }
  }

  // 3) 没有精确权限：退化成时间窗，至少不会完全丢掉
  try {
    const win = Math.max(1, fallbackMinutes) * 60000;
    plus.android.invoke(am, 'setWindow', RTC_WAKEUP, Math.max(Date.now() + 1000, at - win), win * 2, pi);
    return { ok: true, mode: 'window', error: result.error, early: Math.max(0, Date.now() + win - at) };
  } catch (e) {
    logErr('setWindow', e);
    result.error = 'setWindow: ' + ((e && e.message) || e);
  }

  // 4) 最后的兜底：非精确 set()
  try {
    plus.android.invoke(am, 'set', RTC_WAKEUP, at, pi);
    return { ok: true, mode: 'inexact', error: result.error };
  } catch (e) {
    logErr('set', e);
    result.error = 'set: ' + ((e && e.message) || e);
  }

  return { ok: false, mode: 'none', error: result.error || 'unknown' };
}

/** 取消已排的闹钟（同一个 requestCode，天然只有一个） */
export function cancelAlarm() {
  if (!isAndroid()) return { ok: false };
  try {
    const am = getSystemService('alarm');
    const pi = alarmPendingIntent(Date.now(), true);
    if (pi) {
      plus.android.invoke(am, 'cancel', pi);
      plus.android.invoke(pi, 'cancel');
      return { ok: true };
    }
    return { ok: true, note: 'no-pending' };
  } catch (e) {
    logErr('cancelAlarm', e);
    return { ok: false, error: String((e && e.message) || e) };
  }
}

/** 距离下一次系统闹钟还有多久（读系统状态，不是读我们自己存的值） */
export function nextSystemAlarmIn() {
  if (!isAndroid() || sdkInt() < 21) return null;
  try {
    const am = getSystemService('alarm');
    const info = plus.android.invoke(am, 'getNextAlarmClock');
    if (!info) return null;
    const at = plus.android.invoke(info, 'getTriggerTime');
    return Number(at) || null;
  } catch (e) {
    return null;
  }
}

/* ------------------------------------------------------------------ */
/* 通知与响铃                                                           */
/* ------------------------------------------------------------------ */

function ensureChannel() {
  if (sdkInt() < 26) return;
  try {
    const nm = getSystemService('notification');
    const NotificationChannel = cls('android.app.NotificationChannel');
    const channel = new NotificationChannel(CHANNEL_ID, '随机闹钟', 4); // IMPORTANCE_HIGH
    channel.setDescription('随机闹钟到点提醒');
    channel.enableVibration(true);
    channel.setShowBadge(true);
    plus.android.invoke(nm, 'createNotificationChannel', channel);
  } catch (e) {
    logErr('ensureChannel', e);
  }
}

export function postAlarmNotification(title, text) {
  if (!isAndroid()) return false;
  ensureChannel();
  try {
    const nm = getSystemService('notification');
    const Builder = cls('android.app.Notification$Builder');
    const builder = new Builder(ctx(), CHANNEL_ID);
    const pi = alarmPendingIntent(Date.now(), false);

    plus.android.invoke(builder, 'setContentTitle', title || '该起来了');
    plus.android.invoke(builder, 'setContentText', text || '随机闹钟时间到');
    // 图标必须用本应用自己的资源 id；拿不到就别硬塞占位 id，
    // 否则 notify 会直接抛异常，连通知都发不出去
    let icon = 0;
    try {
      const appInfo = plus.android.invoke(ctx(), 'getApplicationInfo');
      icon = plus.android.getAttribute(appInfo, 'icon');
    } catch (e) {
      icon = 0;
    }
    if (!icon) return false;
    plus.android.invoke(builder, 'setSmallIcon', icon);
    plus.android.invoke(builder, 'setAutoCancel', true);
    plus.android.invoke(builder, 'setCategory', 'alarm');
    plus.android.invoke(builder, 'setPriority', 2); // PRIORITY_MAX
    plus.android.invoke(builder, 'setContentIntent', pi);
    // 全屏意图：锁屏时直接铺满，配合 setAlarmClock 拉起 Activity
    try {
      plus.android.invoke(builder, 'setFullScreenIntent', pi, true);
    } catch (e) {
      logErr('setFullScreenIntent', e);
    }
    const notification = plus.android.invoke(builder, 'build');
    plus.android.invoke(nm, 'notify', NOTIFY_ID, notification);
    return true;
  } catch (e) {
    logErr('postAlarmNotification', e);
    return false;
  }
}

export function cancelAlarmNotification() {
  if (!isAndroid()) return;
  try {
    const nm = getSystemService('notification');
    plus.android.invoke(nm, 'cancel', NOTIFY_ID);
  } catch (e) {
    /* ignore */
  }
}

/** 用系统闹钟铃声循环播放；没有可用铃声时静默失败，由震动兜底 */
export function startAlarmSound() {
  if (!isAndroid()) return { ok: false };
  stopAlarmSound();
  try {
    const RingtoneManager = cls('android.media.RingtoneManager');
    let uri = RingtoneManager.getDefaultUri(4); // TYPE_ALARM
    if (!uri) uri = RingtoneManager.getDefaultUri(2); // TYPE_RINGTONE

    const MediaPlayer = cls('android.media.MediaPlayer');
    const player = new MediaPlayer();
    plus.android.invoke(player, 'setDataSource', ctx(), uri);
    plus.android.invoke(player, 'setAudioStreamType', STREAM_ALARM);
    plus.android.invoke(player, 'setLooping', true);
    plus.android.invoke(player, 'prepare');

    // 闹钟通道音量拉满（免打扰下无效，这是系统限制）
    try {
      const audio = getSystemService('audio');
      const max = plus.android.invoke(audio, 'getStreamMaxVolume', STREAM_ALARM);
      plus.android.invoke(audio, 'setStreamVolume', STREAM_ALARM, max, 0);
    } catch (e) {
      /* ignore */
    }

    plus.android.invoke(player, 'start');
    ringtonePlayer = player;
    return { ok: true };
  } catch (e) {
    logErr('startAlarmSound', e);
    return { ok: false, error: String((e && e.message) || e) };
  }
}

export function stopAlarmSound() {
  if (ringtonePlayer) {
    try {
      plus.android.invoke(ringtonePlayer, 'stop');
      plus.android.invoke(ringtonePlayer, 'release');
    } catch (e) {
      /* ignore */
    }
    ringtonePlayer = null;
  }
}

/** 原生振动，重复节奏；页面退出时务必 stopVibrate */
export function startVibrate() {
  if (!isAndroid()) return;
  stopVibrate();
  try {
    const v = getSystemService('vibrator');
    plus.android.invoke(v, 'vibrate', 1200);
  } catch (e) {
    logErr('vibrate', e);
  }
  // 用 JS 循环补节奏，比给 Java 传 long[] 更稳
  vibrateTimer = setInterval(() => {
    try {
      plus.device.vibrate(400);
    } catch (e) {
      /* ignore */
    }
  }, 1600);
}

export function stopVibrate() {
  if (vibrateTimer) {
    clearInterval(vibrateTimer);
    vibrateTimer = null;
  }
  if (!isAndroid()) return;
  try {
    const v = getSystemService('vibrator');
    plus.android.invoke(v, 'cancel');
  } catch (e) {
    /* ignore */
  }
}

/** 锁屏点亮 + 常亮，让用户一眼看见响铃页 */
export function wakeScreen() {
  if (!isAndroid()) return;
  try {
    const win = ctx().getWindow();
    plus.android.invoke(win, 'addFlags', 0x00000080); // FLAG_KEEP_SCREEN_ON
    if (sdkInt() >= 27) {
      plus.android.invoke(ctx(), 'setShowWhenLocked', true);
      plus.android.invoke(ctx(), 'setTurnScreenOn', true);
    } else {
      plus.android.invoke(win, 'addFlags', 0x00400000 | 0x00200000); // SHOW_WHEN_LOCKED | TURN_SCREEN_ON
    }
  } catch (e) {
    logErr('wakeScreen', e);
  }
}

export function releaseScreenFlags() {
  if (!isAndroid()) return;
  try {
    const win = ctx().getWindow();
    plus.android.invoke(win, 'clearFlags', 0x00000080);
    if (sdkInt() >= 27) {
      plus.android.invoke(ctx(), 'setShowWhenLocked', false);
      plus.android.invoke(ctx(), 'setTurnScreenOn', false);
    }
  } catch (e) {
    /* ignore */
  }
}

/** 一次性把响铃需要的东西全打开 */
/** HBuilderX 运行时用 uni.request，不需要原生 HTTP */
export function httpAvailable() {
  return false;
}

export function httpRequest() {
  return { ok: false, error: 'plus runtime uses uni.request' };
}

/** HBuilderX 运行时没有桌面小组件 */
export function syncWidget() {
  return { ok: false };
}

/** HBuilderX 运行时没有原生提醒 */
export function remind() {
  return { ok: false };
}

export function unremind() {
  return { ok: false };
}

export function rescheduleReminders() {
  return { ok: false };
}

export function consumeRoute() {
  return '';
}


/** HBuilderX 运行时没有文件选择器的等价能力，只能跟随系统闹铃 */
export function setToneHandler() {}

export function pickRingtone() {
  return false;
}

export function resetRingtone() {
  return false;
}

export function ringtoneInfo() {
  return { title: ringtoneTitle(), custom: false };
}

/** 当前系统闹铃的名称；取不到就返回空串，界面显示"系统默认" */
export function ringtoneTitle() {
  if (!isAndroid()) return '';
  try {
    const rm = cls('android.media.RingtoneManager');
    const uri = plus.android.invoke(rm, 'getDefaultUri', 4); // TYPE_ALARM
    if (!uri) return '';
    const tone = plus.android.invoke(rm, 'getRingtone', ctx(), uri);
    if (!tone) return '';
    const title = plus.android.invoke(tone, 'getTitle', ctx());
    return title ? String(title) : '';
  } catch (e) {
    return '';
  }
}

export function startRinging(payload = {}) {
  wakeScreen();
  postAlarmNotification(payload.title, payload.text);
  const sound = startAlarmSound();
  startVibrate();
  return sound;
}

export function stopRinging() {
  stopAlarmSound();
  stopVibrate();
  cancelAlarmNotification();
  releaseScreenFlags();
}

/** 诊断信息，权限页底部展示，方便排查"为什么不响" */
/** 当前前台定位权限状态（Android 6+ 运行时权限） */
export function locationPermission() {
  if (!isAndroid()) return { fine: false, coarse: false, any: false };
  let fine = false;
  let coarse = false;
  try {
    if (sdkInt() >= 23) {
      fine = checkSelfPermission('android.permission.ACCESS_FINE_LOCATION');
      coarse = checkSelfPermission('android.permission.ACCESS_COARSE_LOCATION');
    } else {
      fine = true;
      coarse = true;
    }
  } catch (e) {
    logErr('locationPermission', e);
  }
  return { fine, coarse, any: fine || coarse };
}

/**
 * 前台单次取点：uni-app App 运行时走 HTML5+ 定位（无后台、无轨迹）。
 * 失败统一返回 { ok:false, error }，由页面降级到手填/常用地点。
 */
export function requestCurrentLocation(options = {}) {
  return new Promise((resolve) => {
    if (!isAndroid() || typeof plus === 'undefined' || !plus.geolocation) {
      resolve({ ok: false, error: 'UNSUPPORTED' });
      return;
    }
    const timeoutMs = Number(options.timeoutMs) > 0 ? Number(options.timeoutMs) : 15000;
    let done = false;
    const finish = (res) => {
      if (done) return;
      done = true;
      resolve(res);
    };
    setTimeout(() => finish({ ok: false, error: 'LOCATION_TIMEOUT' }), timeoutMs + 1000);
    try {
      plus.geolocation.getCurrentPosition(
        (pos) => {
          const c = (pos && pos.coords) || {};
          const acc = Number(c.accuracy) || 0;
          const fine = locationPermission().fine;
          finish({
            ok: true,
            lat: Number(c.latitude),
            lng: Number(c.longitude),
            accuracy: acc,
            precision: fine && acc > 0 && acc <= 100 ? 'fine' : 'coarse',
            address: '',
            provider: 'system',
            at: Date.now()
          });
        },
        (err) => {
          const msg = String((err && err.message) || '');
          let code = 'LOCATION_UNAVAILABLE';
          if (/permission|denied|auth/i.test(msg)) code = 'PERMISSION_DENIED';
          else if (/timeout/i.test(msg)) code = 'LOCATION_TIMEOUT';
          else if (/disabled|provider|location/i.test(msg)) code = 'LOCATION_DISABLED';
          finish({ ok: false, error: code, message: msg });
        },
        { provider: 'system', timeout: timeoutMs, enableHighAccuracy: true, geocode: false }
      );
    } catch (e) {
      finish({ ok: false, error: 'LOCATION_UNAVAILABLE', message: String((e && e.message) || e) });
    }
  });
}

export function diagnostics() {
  if (!isAndroid()) return { android: false };
  return {
    android: true,
    sdk: sdkInt(),
    pkg: pkgName(),
    notification: hasNotificationPermission(),
    exact: canScheduleExact(),
    battery: isIgnoringBattery(),
    fullScreen: canUseFullScreenIntent(),
    device: deviceInfo()
  };
}
