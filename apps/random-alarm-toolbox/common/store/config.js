/**
 * 配置模型与默认值
 * 所有可调参数集中在这里，页面与算法层都只读这份结构。
 */

export const CONFIG_VERSION = 1;

export const WEEK_ORDER = [1, 2, 3, 4, 5, 6, 0];

export const DEFAULT_CONFIG = {
  version: CONFIG_VERSION,
  enabled: false,

  // 起床时间窗（分钟数，0 点起算）
  window: { start: 13 * 60, end: 14 * 60 },

  repeatMode: 'weekly', // weekly | once
  repeatDays: [1, 2, 3, 4, 5, 6, 0],

  strategy: {
    id: 'beta-tilt',
    params: {
      meanPos: 0.68,
      concentration: 6,
      // 保护带：按窗口比例预留，避免"刚躺下就响"和"永远贴着最晚时间"
      headGuard: 0.08,
      tailGuard: 0
    }
  },

  granularity: 1, // 分钟；0 表示不对齐

  antiRepeat: { enabled: true, gapMin: 4, keep: 6 },

  ring: {
    sound: true,
    vibrate: true,
    maxRingSec: 180,
    volume: 1
  },

  snooze: { enabled: true, minutes: 9, maxTimes: 3, allowBeyondEnd: false },

  fallbackWindowMin: 10,

  recent: [],
  plan: null,
  stats: { scheduled: 0, fired: 0, snoozed: 0 }
};

function isPlainObject(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

/** 深合并：只接受与默认值同类型的字段，防止旧版本残留字段污染配置 */
export function mergeConfig(base, patch) {
  const out = Array.isArray(base) ? base.slice() : Object.assign({}, base);
  if (!isPlainObject(patch)) return out;
  Object.keys(patch).forEach((key) => {
    const val = patch[key];
    if (val === undefined || val === null) return;
    if (isPlainObject(out[key]) && isPlainObject(val)) {
      out[key] = mergeConfig(out[key], val);
    } else if (Array.isArray(out[key]) && Array.isArray(val)) {
      out[key] = val.slice();
    } else if (!(key in out)) {
      // 未知字段直接丢弃，保持配置可预测
      return;
    } else if (typeof out[key] === typeof val || out[key] === null) {
      out[key] = val;
    }
  });
  return out;
}

export function cloneDefault() {
  return JSON.parse(JSON.stringify(DEFAULT_CONFIG));
}
