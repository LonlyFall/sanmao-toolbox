/**
 * 排班器：把"配置 + 当前时间"翻译成"下一次具体响铃时刻"
 * ------------------------------------------------------------------
 * 负责所有边界情况，UI 层不再自己算时间：
 *   - 跨零点窗口（23:30 ~ 00:20）
 *   - 今天的窗口已过 → 顺延到下一个重复日
 *   - 用户在窗口中途打开 App → 只在"现在之后"的剩余区间里抽
 *   - 头尾保护带、整分对齐、防重复重抽
 */
import { sampleRatio } from './strategies.js';

export const MINUTE = 60000;
export const DAY_MS = 86400000;
export const MIN_SPAN_MIN = 5;

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

/** 把 0~1439 的起止分钟规范化，跨零点时 end 会大于 1440 */
export function normalizeWindow(win) {
  const rawStart = Number(win && win.start);
  const rawEnd = Number(win && win.end);
  const start = clamp(Number.isFinite(rawStart) ? Math.round(rawStart) : 780, 0, 1439);
  let end = clamp(Number.isFinite(rawEnd) ? Math.round(rawEnd) : 840, 0, 1439);
  let cross = false;
  if (end <= start) {
    if (end === start) {
      return { start, end, cross: false, spanMin: 0, valid: false };
    }
    end += 1440;
    cross = true;
  }
  const spanMin = end - start;
  return { start, end, cross, spanMin, valid: spanMin >= MIN_SPAN_MIN };
}

export function dayStartOf(ts) {
  const d = new Date(ts);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

/** 用 setDate 做加法，跨月、跨年、夏令时都不会算错 */
export function addDays(ts, n) {
  const d = new Date(ts);
  d.setDate(d.getDate() + n);
  return d.getTime();
}

/** weekly 模式下返回允许的星期数组；返回 null 表示"不限" */
export function effectiveDays(cfg) {
  if (cfg.repeatMode !== 'weekly') return null;
  const days = (cfg.repeatDays || []).filter((d) => Number.isInteger(d) && d >= 0 && d <= 6);
  return days.length ? days : null;
}

function minDistance(ts, list) {
  let best = Infinity;
  for (let i = 0; i < list.length; i++) {
    const d = Math.abs(ts - list[i]);
    if (d < best) best = d;
  }
  return best;
}

/**
 * 在给定的绝对时间窗内抽一个点
 * @param {object} cfg 完整配置
 * @param {number} startAt 窗口起点（毫秒时间戳）
 * @param {number} endAt   窗口终点
 * @param {number} now     当前时刻，用于"只在剩余区间里抽"
 */
export function planWithin(cfg, startAt, endAt, now, rand) {
  const spanMs = endAt - startAt;
  if (spanMs < MIN_SPAN_MIN * MINUTE) {
    return { ok: false, reason: 'window-too-short' };
  }

  const sp = (cfg.strategy && cfg.strategy.params) || {};
  const headFrac = clamp(Number(sp.headGuard) || 0, 0, 0.3);
  const tailFrac = clamp(Number(sp.tailGuard) || 0, 0, 0.3);

  let lo = startAt + Math.round(spanMs * headFrac);
  let hi = endAt - Math.round(spanMs * tailFrac);

  // 窗口太窄时放弃保护带，否则可抽范围会塌缩成一个点
  if (hi - lo < 2 * MINUTE) {
    lo = startAt;
    hi = endAt;
  }

  // 已经身处窗口之中：起点推到"现在 + 30 秒"，绝不能抽到过去的时刻
  const earliest = now + 30000;
  let clipped = false;
  if (lo < earliest) {
    lo = Math.min(earliest, hi);
    clipped = true;
  }
  if (hi <= lo) {
    return { ok: false, reason: 'window-passed' };
  }

  const gran = Math.max(0, Number(cfg.granularity) || 0) * MINUTE;
  const span = hi - lo;

  const draw = () => {
    // 剩余不足 90 秒时不再抽，直接取窗口末端，避免"抽完已经过点"
    let t = span < 90000 ? hi : lo + sampleRatio(cfg.strategy.id, sp, rand) * span;
    if (gran > 0) t = Math.round(t / gran) * gran;
    return clamp(t, lo, hi);
  };

  const raw = draw();
  let picked = raw;

  // 防重复：和最近几次的落点太接近就重抽，最多 12 次，取"离历史最远"的兜底
  const recent = (cfg.recent || []).filter((t) => Number.isFinite(t));
  const gapMs =
    cfg.antiRepeat && cfg.antiRepeat.enabled ? Math.max(0, Number(cfg.antiRepeat.gapMin) || 0) * MINUTE : 0;
  let dist = recent.length ? minDistance(picked, recent) : Infinity;
  if (gapMs > 0 && dist < gapMs) {
    for (let i = 0; i < 12; i++) {
      const cand = draw();
      const d = minDistance(cand, recent);
      if (d >= gapMs) {
        picked = cand;
        dist = d;
        break;
      }
      if (d > dist) {
        picked = cand;
        dist = d;
      }
    }
  }

  return {
    ok: true,
    at: picked,
    rawSample: raw,
    // ratioInWindow 用于在密度图上标注"这次抽在哪"
    ratioInWindow: span > 0 ? (picked - startAt) / (endAt - startAt) : 0.5,
    ratioInRange: span > 0 ? (picked - lo) / span : 0.5,
    windowStart: startAt,
    windowEnd: endAt,
    lo,
    hi,
    clipped,
    spanMin: Math.round(spanMs / MINUTE),
    strategyId: cfg.strategy.id,
    resampled: picked !== raw,
    deviationMin: Number.isFinite(dist) ? Math.round(dist / MINUTE) : null
  };
}

/**
 * 计算下一次响铃
 * @param {object} cfg
 * @param {number} now
 * @param {function} rand
 * @param {{after?: number}} opts after: 忽略任何起点早于该时刻的窗口（响铃后顺延用）
 */
export function planNext(cfg, now = Date.now(), rand, opts = {}) {
  const w = normalizeWindow(cfg.window);
  if (!w.valid) {
    return { ok: false, reason: 'window-invalid', spanMin: w.spanMin };
  }

  const days = effectiveDays(cfg);
  const isOnce = cfg.repeatMode !== 'weekly';
  const base = dayStartOf(now);
  const after = Number(opts.after) || 0;
  // 仅一次也允许顺延到明天：晚上设置、次日午睡是最常见的用法
  const limit = isOnce ? 2 : 8;

  for (let i = 0; i < limit; i++) {
    const dayStart = addDays(base, i);
    const weekday = new Date(dayStart).getDay();
    if (days && days.indexOf(weekday) < 0) continue;

    const startAt = dayStart + w.start * MINUTE;
    const endAt = dayStart + w.end * MINUTE;

    if (after && startAt <= after) continue;
    if (endAt - 30000 <= now) continue;

    const p = planWithin(cfg, startAt, endAt, now, rand);
    if (p.ok) {
      p.dayStart = dayStart;
      p.weekday = weekday;
      p.crossMidnight = w.cross;
      p.isOnce = isOnce;
      p.spanMin = w.spanMin;
      return p;
    }
  }

  return { ok: false, reason: 'no-slot' };
}

/** 配置指纹：配置没变就沿用已抽好的时刻，避免"每开一次 App 就重抽一次" */
export function configSignature(cfg) {
  const sp = (cfg.strategy && cfg.strategy.params) || {};
  const keys = Object.keys(sp).sort();
  const paramStr = keys.map((k) => k + ':' + sp[k]).join(',');
  return [
    cfg.window && cfg.window.start,
    cfg.window && cfg.window.end,
    cfg.strategy && cfg.strategy.id,
    paramStr,
    cfg.granularity,
    cfg.repeatMode,
    (cfg.repeatDays || []).join('')
  ].join('~');
}

/** 贪睡目标时刻；不允许超出最晚时间时返回 ok:false */
export function snoozeTarget(cfg, plan, now) {
  const minutes = Math.max(1, Number(cfg.snooze && cfg.snooze.minutes) || 9);
  const at = now + minutes * MINUTE;
  const limit = plan && plan.windowEnd ? plan.windowEnd : Infinity;
  const allow = !!(cfg.snooze && cfg.snooze.allowBeyondEnd);
  if (!allow && at > limit) {
    return { ok: false, reason: 'beyond-window-end', at, limit, minutes };
  }
  return { ok: true, at, minutes };
}

/** 记录落点时滚动保留最近 N 个，供防重复使用 */
export function pushRecent(list, at, keep = 6) {
  const next = (list || []).concat([at]).sort((a, b) => a - b);
  const n = Math.max(1, Number(keep) || 6);
  return next.slice(Math.max(0, next.length - n));
}
