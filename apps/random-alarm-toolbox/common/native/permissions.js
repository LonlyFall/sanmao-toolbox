/**
 * 权限编排层
 * ------------------------------------------------------------------
 * 把"能不能响"拆成五个可独立判定的能力项，每项给出：
 *   status: granted / denied / unknown / na
 *   level : required（不授权基本废掉） / recommended（影响体验）
 * 页面只负责渲染，跳转和申请都走这里，避免逻辑散落。
 */
import * as android from './android.js';

export const AUTO_START_KEY = 'mmbox.autostart.confirmed';

function readAutoStartConfirmed() {
  try {
    return !!uni.getStorageSync(AUTO_START_KEY);
  } catch (e) {
    return false;
  }
}

export function confirmAutoStart(done) {
  try {
    if (done) uni.setStorageSync(AUTO_START_KEY, 1);
    else uni.removeStorageSync(AUTO_START_KEY);
  } catch (e) {
    /* ignore */
  }
}

/**
 * @returns {{platform:string, sdk:number, device:object, items:Array, critical:Array, okCount:number}}
 */
export function snapshot() {
  if (!android.isAndroid()) {
    return {
      platform: 'other',
      sdk: 0,
      device: {},
      items: [],
      critical: [],
      okCount: 0,
      supported: false
    };
  }

  const sdk = android.sdkInt();
  const notif = android.hasNotificationPermission();
  const exact = android.canScheduleExact();
  const battery = android.isIgnoringBattery();
  const fullScreen = android.canUseFullScreenIntent();
  const autoStart = readAutoStartConfirmed();
  let loc = { any: false, fine: false };
  try {
    loc = android.locationPermission() || loc;
  } catch (e) {
    loc = { any: false, fine: false };
  }

  const items = [
    {
      id: 'notification',
      title: '通知权限',
      desc: '到点后在通知栏和锁屏提示',
      status: notif ? 'granted' : 'denied',
      level: 'required',
      action: '去开启',
      canRequest: true
    },
    {
      id: 'exact',
      title: '精确闹钟',
      desc: '保证准点响，不然会差十几分钟',
      status: exact ? 'granted' : 'denied',
      level: 'required',
      action: '去开启',
      canRequest: false
    },
    {
      id: 'battery',
      title: '电池优化白名单',
      desc: '防止后台被系统清掉',
      status: battery ? 'granted' : 'denied',
      level: 'required',
      action: '去设置',
      canRequest: false
    },
    {
      id: 'location',
      title: '定位权限',
      desc: '一句话建待办时把当前位置作为地点候选；不给也能手填',
      status: loc.any ? 'granted' : 'denied',
      level: 'recommended',
      action: '去开启',
      canRequest: true
    },
    {
      id: 'autostart',
      title: '自启动',
      desc: '重启手机后自动恢复闹钟',
      status: autoStart ? 'granted' : 'unknown',
      level: 'recommended',
      action: '去开启',
      canRequest: false
    }
  ];

  if (sdk >= 34) {
    items.push({
      id: 'fullscreen',
      title: '全屏通知',
      desc: '锁屏时全屏提醒',
      status: fullScreen ? 'granted' : 'denied',
      level: 'recommended',
      action: '去开启',
      canRequest: false
    });
  }

  const critical = items.filter((i) => i.level === 'required' && i.status !== 'granted');
  const okCount = items.filter((i) => i.status === 'granted').length;

  return {
    platform: 'android',
    sdk,
    device: android.deviceInfo(),
    items,
    critical,
    okCount,
    supported: true,
    total: items.length
  };
}

/** 执行某一项的动作；通知权限会真的弹系统框 */
export function act(id) {
  switch (id) {
    case 'notification':
      return android.requestNotificationPermission().then((r) => {
        if (!r.ok) android.openNotificationSettings();
        return r;
      });
    case 'exact':
      return Promise.resolve({ ok: android.openExactAlarmSettings() });
    case 'battery':
      return Promise.resolve({ ok: android.openBatterySettings() });
    case 'autostart': {
      const r = android.openAutoStartSettings();
      return Promise.resolve(r);
    }
    case 'fullscreen':
      return Promise.resolve({ ok: android.openFullScreenIntentSettings() });
    default:
      return Promise.resolve({ ok: false, error: 'unknown-item' });
  }
}

/** 一句人话总结当前状态，首页横幅用 */
export function summaryText(snap) {
  if (!snap || !snap.supported) return '当前平台不支持系统闹钟，仅可预览抽签';
  if (!snap.critical.length) return '权限齐全，可以放心睡';
  const names = snap.critical.map((i) => i.title).join('、');
  return '还差 ' + snap.critical.length + ' 项：' + names;
}
