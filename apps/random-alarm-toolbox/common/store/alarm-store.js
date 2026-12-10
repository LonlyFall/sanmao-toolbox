/**
 * 全局状态与业务动作
 * ------------------------------------------------------------------
 * 页面不直接算时间、不直接碰原生，只调用这里的动作。
 * 一条铁律：只要配置没变，已经抽好的时刻就不重抽——否则用户每打开一次 App
 * 响铃时间都会变，那就不是"随机"而是"乱"了。
 */
import { reactive } from 'vue';
import * as storage from './storage.js';
import { mergeConfig, cloneDefault } from './config.js';
import * as native from '../native/android.js';
import * as perms from '../native/permissions.js';
import {
  planNext,
  configSignature,
  pushRecent,
  snoozeTarget,
  MINUTE
} from '../core/planner.js';
import { normalizeParams } from '../core/strategies.js';

const MISS_WINDOW = 20 * MINUTE; // 到点后 20 分钟内打开 App 仍算"正在响"

export const state = reactive({
  // 注意：这里不能直接读本地存储。模块可能在 plus 就绪前求值，
  // 一旦读到空值就会被 memo 缓存成默认配置，真实配置再也读不回来。
  config: cloneDefault(),
  plan: null, // 下一次
  firing: null, // 正在响的那一次（响铃页用）
  perm: { supported: false, items: [], critical: [], okCount: 0, total: 0, device: {} },
  device: {},
  scheduleMode: 'none',
  scheduleError: '',
  ready: false
});

function serializePlan(p) {
  if (!p) return null;
  return {
    at: p.at,
    windowStart: p.windowStart,
    windowEnd: p.windowEnd,
    lo: p.lo,
    hi: p.hi,
    dayStart: p.dayStart,
    ratioInWindow: p.ratioInWindow,
    spanMin: p.spanMin,
    strategyId: p.strategyId,
    clipped: !!p.clipped,
    snooze: !!p.snooze,
    snoozeCount: Number(p.snoozeCount) || 0,
    fired: !!p.fired,
    sig: p.sig
  };
}

function persist() {
  state.config.plan = serializePlan(state.plan);
  storage.saveConfig(state.config);
}

function applySchedule(at) {
  if (!state.config.enabled || !at) {
    native.cancelAlarm();
    state.scheduleMode = 'none';
    return;
  }
  // 注意：不要再传 secret。实测 vivo 会冻结非闹钟类定时器，
  // setExactAndAllowWhileIdle 到点不响；只有 setAlarmClock 能可靠唤醒。
  const r = native.scheduleAlarm(at, state.config.fallbackWindowMin);
  state.scheduleMode = r.mode;
  state.scheduleError = r.error || '';
  if (!r.ok) console.warn('[store] schedule failed', r);
}

/** 配置没变、但要换一种调度方式（例如开启隐私模式）时，按原时刻重新登记 */
export function reapplySchedule() {
  if (!state.config.enabled || !state.plan) return false;
  applySchedule(state.plan.at);
  return true;
}

/** 临时把下一次响铃挪到 minutes 分钟后，用来验证链路，响过之后会回到正常抽签 */
export function testIn(minutes = 1) {
  const at = Date.now() + Math.max(1, minutes) * 60000;
  const plan = {
    at,
    windowStart: at - 60000,
    windowEnd: at + 60000,
    lo: at,
    hi: at,
    dayStart: at,
    ratioInWindow: 0.5,
    spanMin: 2,
    strategyId: state.config.strategy.id,
    clipped: false,
    snooze: false,
    snoozeCount: 0,
    fired: false,
    sig: 'test'
  };
  state.plan = plan;
  persist();
  // 测试不受总开关限制，否则关着闹钟点测试会静默失败
  const r = native.scheduleAlarm(at, 1);
  state.scheduleMode = r.mode;
  state.scheduleError = r.error || '';
  return plan;
}

/** 重新抽一次；after 用于"响过之后顺延到下一次"，avoid 用于手动重抽时避开刚刚那个点 */
export function rebuildPlan(after, avoid) {
  const cfg = state.config;
  if (!cfg.enabled) {
    state.plan = null;
    persist();
    return null;
  }

  // avoid 只在"确实有一个旧落点"时才生效，避免把 0 塞进历史记录
  if (Number.isFinite(avoid) && avoid > 0) {
    cfg.recent = pushRecent(cfg.recent, avoid, cfg.antiRepeat.keep);
  }

  const p = planNext(cfg, Date.now(), undefined, { after: after || 0 });
  if (!p.ok) {
    state.plan = null;
    state.config.plan = null;
    state.scheduleError = p.reason;
    storage.saveConfig(cfg);
    return null;
  }

  p.sig = configSignature(cfg);
  p.fired = false;
  state.plan = p;
  applySchedule(p.at);
  persist();
  return p;
}

/** 把「到点」这件事记账，并立刻排下一次 */
function consumeFire(plan) {
  const cfg = state.config;
  cfg.recent = pushRecent(cfg.recent, plan.at, cfg.antiRepeat.keep);
  cfg.stats.fired = (cfg.stats.fired || 0) + 1;

  if (cfg.repeatMode === 'once') {
    cfg.enabled = false;
    cfg.plan = null;
    state.plan = null;
    native.cancelAlarm();
    storage.saveConfig(cfg);
    return;
  }

  const next = planNext(cfg, Date.now(), undefined, { after: plan.at });
  if (next.ok) {
    next.sig = configSignature(cfg);
    next.fired = false;
    state.plan = next;
    applySchedule(next.at);
  } else {
    state.plan = null;
  }
  persist();
}

export function init() {
  if (state.ready) return;
  state.config = storage.loadConfig(true);
  state.device = native.deviceInfo();
  refreshPermissions();

  const cfg = state.config;
  const now = Date.now();
  const saved = cfg.plan;

  if (cfg.enabled && saved && saved.at) {
    if (now >= saved.at && now - saved.at < MISS_WINDOW && !saved.fired) {
      // 闹钟把我们叫醒了：先记账，再排下一次
      state.firing = Object.assign({}, saved, { fired: true });
      consumeFire(saved);
    } else if (saved.at > now + 2000 && saved.sig === configSignature(cfg)) {
      // 计划仍然有效，重新向系统登记一次（手机重启后 AlarmManager 里的闹钟会丢）
      state.plan = saved;
      applySchedule(saved.at);
    } else {
      rebuildPlan(saved.at && saved.at < now ? saved.at : 0);
    }
  } else if (cfg.enabled) {
    rebuildPlan(0);
  }

  state.ready = true;
}

export function refreshPermissions() {
  state.perm = perms.snapshot();
  state.device = state.perm.device || native.deviceInfo();
}

export function setEnabled(on) {
  state.config.enabled = !!on;
  if (!on) {
    native.cancelAlarm();
    state.plan = null;
    state.firing = null;
    persist();
    return null;
  }
  const p = rebuildPlan(0);
  return p;
}

export function reshuffle() {
  const prev = state.plan ? state.plan.at : 0;
  return rebuildPlan(0, prev);
}

/** 局部更新配置；影响随机结果的字段变化时才重排 */
export function update(patch) {
  const before = configSignature(state.config);
  const merged = mergeConfig(state.config, patch);
  merged.strategy.params = normalizeParams(merged.strategy.id, merged.strategy.params);
  const after = configSignature(merged);
  state.config = merged;

  if (!state.config.enabled) {
    persist();
    return { replanned: false };
  }
  if (before !== after) {
    rebuildPlan(0);
    return { replanned: true };
  }
  persist();
  return { replanned: false };
}

/** 每隔几秒调用：返回"刚触发"的计划，页面据此跳响铃页 */
export function tick() {
  if (!state.config.enabled) return null;
  const p = state.plan;
  if (!p || p.fired) return null;
  const now = Date.now();
  if (now >= p.at && now - p.at < MISS_WINDOW) {
    state.firing = Object.assign({}, p, { fired: true });
    consumeFire(p);
    return state.firing;
  }
  return null;
}

export function snooze() {
  const fired = state.firing || state.plan;
  if (!fired) return { ok: false, reason: 'no-plan' };

  const cfg = state.config;
  const used = Number(fired.snoozeCount) || 0;
  if (used >= cfg.snooze.maxTimes) return { ok: false, reason: 'max-times' };

  const r = snoozeTarget(cfg, fired, Date.now());
  if (!r.ok) return r;

  const plan = Object.assign({}, fired, {
    at: r.at,
    fired: false,
    snooze: true,
    snoozeCount: used + 1,
    sig: configSignature(cfg)
  });
  cfg.stats.snoozed = (cfg.stats.snoozed || 0) + 1;
  state.plan = plan;
  cfg.enabled = true;
  state.firing = null;
  applySchedule(r.at);
  persist();
  return { ok: true, at: r.at, minutes: r.minutes };
}

export function dismiss() {
  state.firing = null;
  persist();
}

/** 恢复出厂：清空配置与计划，关闭闹钟 */
export function resetAll() {
  native.cancelAlarm();
  state.plan = null;
  state.firing = null;
  const fresh = cloneDefault();
  state.config = fresh;
  storage.clearConfig();
  storage.saveConfig(fresh);
}

export function nextLabel() {
  return state.plan ? state.plan.at : 0;
}

export function planIsExact() {
  return state.scheduleMode === 'alarm-clock' || state.scheduleMode === 'exact-idle';
}
