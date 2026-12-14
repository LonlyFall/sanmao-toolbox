/**
 * WebView 壳后端
 * ------------------------------------------------------------------
 * 与 android-plus.js 暴露完全相同的 API，但底层是把调用打包成 JSON
 * 丢给 window.MMBoxNative.call(method, payload)，由 Java 侧执行。
 *
 * 约定：桥永远同步返回 JSON 字符串，且绝不抛异常；这里再做一层 try/catch 兜底。
 */

function bridge() {
  return typeof window !== 'undefined' ? window.MMBoxNative : null;
}

let infoCache = null;

function call(method, payload) {
  const b = bridge();
  if (!b) return { ok: false, error: 'no-bridge' };
  try {
    const raw = b.call(method, JSON.stringify(payload || {}));
    return raw ? JSON.parse(raw) : {};
  } catch (e) {
    console.warn('[shell]', method, e);
    return { ok: false, error: String(e) };
  }
}

function info() {
  if (!infoCache) infoCache = call('info');
  return infoCache || {};
}

export function isAndroid() {
  return !!bridge();
}

export function sdkInt() {
  return Number(info().sdk) || 0;
}

export function deviceInfo() {
  const i = info();
  const brand = i.brand || '';
  const model = i.model || '';
  const blob = (brand + ' ' + model).toLowerCase();
  return {
    brand,
    model,
    os: i.os || '',
    sdk: Number(i.sdk) || 0,
    version: i.version || '',
    isVivo: blob.indexOf('vivo') >= 0,
    isIQOO: blob.indexOf('iqoo') >= 0 || blob.indexOf('vivo') >= 0
  };
}

export function netInfo() {
  const r = call('netinfo', {});
  const list = Array.isArray(r.addresses) ? r.addresses : [];
  return {
    ok: !!r.ok,
    addresses: list.map((x) => String(x || '')).filter(Boolean)
  };
}

function perm(name) {
  const r = call('perm', { name });
  return !!r.value;
}

export function hasNotificationPermission() {
  return perm('notification');
}

export function canScheduleExact() {
  return perm('exact');
}

export function isIgnoringBattery() {
  return perm('battery');
}

export function canUseFullScreenIntent() {
  return perm('fullscreen');
}

function openTarget(target) {
  const r = call('open', { target });
  return !!r.ok;
}

export function openNotificationSettings() {
  return openTarget('notification');
}

export function openExactAlarmSettings() {
  return openTarget('exact');
}

export function openBatterySettings() {
  return openTarget('battery');
}

export function openFullScreenIntentSettings() {
  return openTarget('fullscreen');
}

export function openAppSettings() {
  return openTarget('app');
}

export function openAutoStartSettings() {
  const ok = openTarget('autostart');
  return { ok, via: 'native' };
}

export function openBackgroundSettings() {
  return openBatterySettings();
}

export function requestNotificationPermission() {
  return new Promise((resolve) => {
    let done = false;
    const finish = (granted) => {
      if (done) return;
      done = true;
      if (typeof window !== 'undefined') window.__mmboxPermResult = null;
      resolve({ ok: !!granted });
    };
    if (typeof window !== 'undefined') window.__mmboxPermResult = finish;
    const r = call('requestNotification');
    if (r && r.ok === false) {
      finish(false);
      return;
    }
    // 系统弹窗可能被用户挂着不理，20 秒后按当前状态收尾
    setTimeout(() => finish(hasNotificationPermission()), 20000);
  });
}

export function scheduleAlarm(at, fallbackMinutes, options = {}) {
  const r = call('schedule', {
    at: Math.round(at),
    fallback: fallbackMinutes || 10,
    secret: !!(options && options.secret)
  });
  return { ok: !!r.ok, mode: r.mode || 'none', error: r.error || '' };
}

export function cancelAlarm() {
  const r = call('cancel');
  return { ok: !!r.ok };
}

export function nextSystemAlarmIn() {
  return null;
}

export function postAlarmNotification() {
  // 壳里由 Java 侧统一发通知，这里不重复触发
  return false;
}

export function cancelAlarmNotification() {
  return true;
}

export function startAlarmSound() {
  return { ok: true };
}

export function stopAlarmSound() {
  // 桥没有单独的"只停声音"接口，直接整体停（页面超时逻辑也只关心停下来）
  call('stopRing');
}

export function startVibrate() {
  // 由 ring 一并启动
}

export function stopVibrate() {
  // 由 stopAlarmSound 一并处理
}

export function wakeScreen() {
  // 由 ring 一并处理
}

export function releaseScreenFlags() {
  // 由 stopRing 一并处理
}

/** 当前定位权限状态（仅前台定位所需的两项） */
export function locationPermission() {
  const fine = perm('location_fine');
  const coarse = perm('location_coarse');
  return { fine, coarse, any: fine || coarse };
}

/**
 * 前台单次取点：call('location') 立即返回，结果由 Java 侧通过
 * window.__mmBoxLocation(id, resultJson) 回调。只在用户点击时调用。
 */
export function requestCurrentLocation(options = {}) {
  return new Promise((resolve) => {
    let done = false;
    const id = 'loc_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 7);
    const finish = (raw) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      if (typeof window !== 'undefined' && window.__mmBoxLocation) {
        // 保留全局回调供下次请求覆盖，但清掉本次引用
        if (window.__mmBoxLocationId === id) {
          window.__mmBoxLocation = null;
          window.__mmBoxLocationId = '';
        }
      }
      let r = raw;
      if (typeof raw === 'string' && raw) {
        try { r = JSON.parse(raw); } catch (e) { r = { ok: false, error: 'LOCATION_UNAVAILABLE' }; }
      }
      resolve(r && typeof r === 'object' ? r : { ok: false, error: 'LOCATION_UNAVAILABLE' });
    };
    if (typeof window !== 'undefined') {
      window.__mmBoxLocationId = id;
      window.__mmBoxLocation = function (cbId, raw) {
        if (cbId !== id) return;
        finish(raw);
      };
    }
    const timeoutMs = Number(options.timeoutMs) > 0 ? Number(options.timeoutMs) : 15000;
    const timer = setTimeout(() => finish({ ok: false, error: 'LOCATION_TIMEOUT' }), timeoutMs + 1500);
    const r = call('location', { id });
    if (!r || r.ok === false) {
      finish({ ok: false, error: (r && r.error) || 'LOCATION_UNAVAILABLE' });
    }
  });
}

/** 壳里用原生 HTTP：WebView 直接 fetch 会被 CORS 和明文混载拦掉 */
export function httpAvailable() {
  return true;
}

export function httpRequest(opts = {}) {
  const r = call('http', {
    id: opts.id || '',
    url: opts.url || '',
    method: opts.method || 'POST',
    body: opts.body || '',
    timeout: opts.timeout || 60000,
    headers: opts.headers || {}
  });
  return { ok: !!(r && r.ok !== false), error: (r && r.error) || '' };
}

/** 把待办摘要推给桌面小组件（数据落在 SharedPreferences） */
export function syncWidget(data = {}) {
  const r = call('widget', { count: data.count || 0, first: data.first || '' });
  return { ok: !!(r && r.ok !== false) };
}

/** 登记一条待办提醒：mode = notify | sound | alarm */
export function remind(data = {}) {
  const r = call('remind', {
    id: data.id || '',
    at: data.at || 0,
    title: data.title || '',
    mode: data.mode || 'notify'
  });
  return { ok: !!(r && r.ok !== false) };
}

/** 取消一条待办提醒 */
export function unremind(id) {
  const r = call('unremind', { id: id || '' });
  return { ok: !!(r && r.ok !== false) };
}

/** 重启/重装后把存盘的提醒重新登记一遍 */
export function rescheduleReminders() {
  const r = call('reschedule', {});
  return { ok: !!(r && r.ok !== false) };
}

/** 取走"通过小组件/通知进来时要跳哪一页"，取一次即清空 */
export function consumeRoute() {
  const r = call('route', {});
  return r && r.route ? String(r.route) : '';
}

let toneHandler = null;

if (typeof window !== 'undefined') {
  window.__mmBoxTonePicked = function (name) {
    if (toneHandler) toneHandler(name || '');
  };
}

/** 选完铃声后由原生回调，name 是文件名 */
export function setToneHandler(fn) {
  toneHandler = fn;
}

/** 打开系统文件选择器挑本地音频 */
export function pickRingtone() {
  call('pickRingtone');
  return true;
}

export function resetRingtone() {
  call('resetTone');
  return true;
}

/** 当前铃声信息：title 显示用，custom 表示是否用户自选 */
export function ringtoneInfo() {
  const r = call('ringtone');
  return {
    title: (r && r.ok && r.title) ? String(r.title) : '',
    custom: !!(r && r.custom)
  };
}

/** 当前系统闹铃的名称，用来在设置里显示"会用哪个声音" */
export function ringtoneTitle() {
  const r = call('ringtone');
  return (r && r.ok && r.title) ? String(r.title) : '';
}

export function startRinging(payload = {}) {  const r = call('ring', {
    title: payload.title || '该起来了',
    text: payload.text || '随机闹钟时间到',
    maxSec: payload.maxSec || 180
  });
  return { ok: !!r.ok, error: r.error || '' };
}

export function stopRinging() {
  call('stopRing');
}

export function diagnostics() {
  const i = info();
  return {
    android: true,
    sdk: Number(i.sdk) || 0,
    pkg: i.pkg || '',
    notification: hasNotificationPermission(),
    exact: canScheduleExact(),
    battery: isIgnoringBattery(),
    fullScreen: canUseFullScreenIntent(),
    device: deviceInfo()
  };
}
