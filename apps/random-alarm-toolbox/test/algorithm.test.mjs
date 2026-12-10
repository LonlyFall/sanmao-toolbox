/**
 * 算法自检：node test/algorithm.test.mjs
 * 纯 ASCII 输出，避免 Windows 控制台编码问题。
 */
import { sampleRatio, getSampler, strategyStats, densityCurve } from '../common/core/strategies.js';
import {
  normalizeWindow,
  planNext,
  planWithin,
  configSignature,
  snoozeTarget,
  MINUTE
} from '../common/core/planner.js';

let pass = 0;
let fail = 0;
const failures = [];

function ok(cond, name, detail) {
  if (cond) {
    pass++;
  } else {
    fail++;
    failures.push(name + (detail ? '  -> ' + detail : ''));
    console.log('FAIL  ' + name + (detail ? '  ' + detail : ''));
  }
}

// 可复现随机源
function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const N = 200000;
console.log('=== 1. distribution shape over [0,1], N=' + N + ' ===');
console.log('strategy        mean   expect   sd     p<0.5   min    max');

const CASES = [
  ['beta-tilt', { meanPos: 0.68, concentration: 6 }],
  ['triangular', { mode: 0.72 }],
  ['power-tilt', { power: 1.6 }],
  ['uniform', {}]
];

const collected = {};

for (const [id, params] of CASES) {
  const rand = mulberry32(20261125);
  const vals = [];
  let min = 1;
  let max = 0;
  let below = 0;
  let sum = 0;
  for (let i = 0; i < N; i++) {
    const v = sampleRatio(id, params, rand);
    vals.push(v);
    sum += v;
    if (v < min) min = v;
    if (v > max) max = v;
    if (v < 0.5) below++;
  }
  const mean = sum / N;
  const variance = vals.reduce((acc, v) => acc + (v - mean) * (v - mean), 0) / N;
  const sd = Math.sqrt(variance);
  const expect = strategyStats(id, params).mean;
  collected[id] = vals;

  console.log(
    id.padEnd(14) +
      mean.toFixed(4) + '  ' + expect.toFixed(4) + '  ' +
      sd.toFixed(4) + '  ' + (below / N).toFixed(3) + '  ' +
      min.toFixed(5) + '  ' + max.toFixed(5)
  );

  ok(min >= 0 && max <= 1, id + ': strictly inside [0,1]', 'min=' + min + ' max=' + max);
  ok(Math.abs(mean - expect) < 0.01, id + ': mean matches analytic value', mean.toFixed(4) + ' vs ' + expect.toFixed(4));
  ok(mean > 0.5, id + ': tilted into the later half', 'mean=' + mean.toFixed(3));

  // 概率密度必须连续、无尖刺：相邻格子均值差不应超过全局均值的 3 倍
  let jump = 0;
  const curve = densityCurve(id, params, 200).map((d) => d[1]);
  for (let i = 1; i < curve.length; i++) jump = Math.max(jump, Math.abs(curve[i] - curve[i - 1]));
  ok(jump < 0.5, id + ': density is smooth (no spike at edges)', 'maxStep=' + jump.toFixed(3));
}

const uniformBand = collected['uniform'].filter((v) => v >= 0.4 && v <= 0.6).length / N;
ok(Math.abs(uniformBand - 0.2) < 0.01, 'uniform sanity: 20% of draws in the middle band', uniformBand.toFixed(3));
ok(
  collected['beta-tilt'].filter((v) => v > 0.5).length / N > 0.7,
  'beta-tilt: >70% of draws land in the later half'
);

// ASCII histogram
console.log('\n=== 2. histogram (60 bins) ===');
for (const id of ['uniform', 'beta-tilt']) {
  const bins = new Array(60).fill(0);
  collected[id].forEach((v) => {
    bins[Math.min(59, Math.floor(v * 60))]++;
  });
  const peak = Math.max(...bins);
  console.log('\n' + id);
  for (let r = 5; r >= 0; r--) {
    let line = '';
    for (let c = 0; c < 60; c++) {
      line += bins[c] / peak > r / 5 ? '#' : ' ';
    }
    console.log('|' + line + '|');
  }
  console.log('+' + '-'.repeat(60) + '+  ->time');
}

console.log('\n=== 3. window / boundary logic ===');

// 3.1 普通窗口
const baseCfg = {
  enabled: true,
  window: { start: 13 * 60, end: 14 * 60 },
  repeatMode: 'weekly',
  repeatDays: [0, 1, 2, 3, 4, 5, 6],
  strategy: { id: 'beta-tilt', params: { meanPos: 0.68, concentration: 6, headGuard: 0.08, tailGuard: 0 } },
  granularity: 1,
  antiRepeat: { enabled: true, gapMin: 4, keep: 6 },
  recent: [],
  snooze: { enabled: true, minutes: 9, maxTimes: 3, allowBeyondEnd: false }
};

const d1 = new Date(2026, 10, 25, 12, 0, 0, 0).getTime(); // 2026-11-25 12:00 local
const p1 = planNext(baseCfg, d1, mulberry32(7));
ok(p1.ok, 'normal window: plan created');
ok(p1.at > d1, 'normal window: in the future');
ok(p1.ratioInWindow >= 0.07 && p1.ratioInWindow <= 1, 'normal window: inside guard band', 'ratio=' + p1.ratioInWindow.toFixed(3));
ok(p1.at % MINUTE === 0, 'normal window: aligned to whole minute');
ok(new Date(p1.at).getDate() === 25, 'normal window: still today');

// 3.2 保护带
const guardCfg = JSON.parse(JSON.stringify(baseCfg));
guardCfg.strategy.params.headGuard = 0.25;
const p2 = planNext(guardCfg, d1, mulberry32(9));
ok(p2.at >= d1 + 60 * MINUTE + 15 * MINUTE - MINUTE, 'head guard: never rings in the first 25%', new Date(p2.at).toTimeString().slice(0, 5));

// 3.3 窗口已过 -> 顺延
const late = new Date(2026, 10, 25, 15, 30, 0, 0).getTime();
const p3 = planNext(baseCfg, late, mulberry32(11));
ok(p3.ok && p3.dayStart > late, 'passed window: rolls to next day');
ok(new Date(p3.at).getDate() === 26, 'passed window: lands on the 26th');

// 3.4 仅一次模式，当天窗口已过 -> 顺延到明天的那一次
const onceCfg = JSON.parse(JSON.stringify(baseCfg));
onceCfg.repeatMode = 'once';
const p4 = planNext(onceCfg, late, mulberry32(13));
ok(p4.ok && new Date(p4.at).getDate() === 26, 'once mode: rolls to tomorrow');

// 3.5 跨零点
const crossCfg = JSON.parse(JSON.stringify(baseCfg));
crossCfg.window = { start: 23 * 60 + 30, end: 20 };
const w = normalizeWindow(crossCfg.window);
ok(w.cross && w.end === 24 * 60 + 20 && w.spanMin === 50, 'cross-midnight: window normalized', JSON.stringify(w));
const night = new Date(2026, 10, 25, 23, 0, 0, 0).getTime();
const p5 = planNext(crossCfg, night, mulberry32(17));
ok(p5.ok, 'cross-midnight: plan created');
ok(p5.at > night && p5.at < night + 90 * MINUTE, 'cross-midnight: lands after 23:30 same night');

// 3.6 窗口中途打开 App
const mid = new Date(2026, 10, 25, 13, 40, 0, 0).getTime();
const p6 = planNext(baseCfg, mid, mulberry32(19));
ok(p6.ok && p6.at > mid, 'mid-window: never returns a past time');
ok(p6.clipped === true, 'mid-window: flagged as clipped');

// 3.7 响铃后顺延到下一次
const p7 = planNext(baseCfg, p1.at + 1000, mulberry32(23), { after: p1.at });
ok(p7.ok && p7.dayStart > p1.dayStart, 'after fire: skips to the next occurrence', new Date(p7.at).toString());

// 3.8 重复日筛选
const weekend = JSON.parse(JSON.stringify(baseCfg));
weekend.repeatDays = [0, 6];
const wed = new Date(2026, 10, 25, 0, 10, 0, 0).getTime(); // 2026-11-25 is Wednesday
const p8 = planNext(weekend, wed, mulberry32(29));
const wd = new Date(p8.at).getDay();
ok(p8.ok && (wd === 0 || wd === 6), 'repeat days: only weekend allowed', 'got weekday ' + wd);

// 3.9 防重复
const antiCfg = JSON.parse(JSON.stringify(baseCfg));
antiCfg.window = { start: 8 * 60, end: 10 * 60 };
antiCfg.strategy.params.headGuard = 0;
antiCfg.antiRepeat = { enabled: true, gapMin: 20, keep: 6 };
antiCfg.recent = [new Date(2026, 10, 25, 8, 30, 0, 0).getTime()];
const morning = new Date(2026, 10, 25, 7, 0, 0, 0).getTime();
const p9 = planNext(antiCfg, morning, mulberry32(31));
const gapMin = Math.abs(p9.at - antiCfg.recent[0]) / MINUTE;
ok(gapMin >= 15, 'anti-repeat: keeps distance from recent draws', 'gap=' + gapMin.toFixed(0) + 'min');

// 3.10 贪睡越界
const snoozeCfg = JSON.parse(JSON.stringify(baseCfg));
const fakePlan = { windowEnd: d1 + 60 * MINUTE };
const s1 = snoozeTarget(snoozeCfg, fakePlan, d1 + 58 * MINUTE);
ok(!s1.ok && s1.reason === 'beyond-window-end', 'snooze: blocked when it would pass the end');
snoozeCfg.snooze.allowBeyondEnd = true;
const s2 = snoozeTarget(snoozeCfg, fakePlan, d1 + 58 * MINUTE);
ok(s2.ok, 'snooze: allowed when user permits overflow');

// 3.11 退化窗口
const bad = normalizeWindow({ start: 600, end: 600 });
ok(!bad.valid, 'degenerate window rejected');
const tinyCfg = JSON.parse(JSON.stringify(baseCfg));
tinyCfg.window = { start: 600, end: 602 };
const p10 = planNext(tinyCfg, d1, mulberry32(37));
ok(!p10.ok && p10.reason === 'window-invalid', 'too-short window rejected');

// 3.12 剩余窗口极短
const edge = new Date(2026, 10, 25, 13, 59, 10, 0).getTime();
const p11 = planNext(baseCfg, edge, mulberry32(41));
ok(!p11.ok || p11.at > edge, 'near-end: never returns a past time');

// 3.13 配置指纹稳定性
const sig1 = configSignature(baseCfg);
const sig2 = configSignature(JSON.parse(JSON.stringify(baseCfg)));
const changed = JSON.parse(JSON.stringify(baseCfg));
changed.strategy.params.meanPos = 0.7;
ok(sig1 === sig2, 'signature: stable for identical config');
ok(sig1 !== configSignature(changed), 'signature: changes when params change');

// 3.14 长跑稳定性：连续 500 次排班不越界
let allInside = true;
const seqCfg = JSON.parse(JSON.stringify(baseCfg));
const rnd = mulberry32(97);
let cursor = new Date(2026, 10, 25, 0, 5, 0, 0).getTime();
for (let i = 0; i < 500; i++) {
  const p = planNext(seqCfg, cursor, rnd);
  if (!p.ok) { allInside = false; break; }
  const day = new Date(p.at);
  const start = new Date(p.windowStart);
  const end = new Date(p.windowEnd);
  if (p.at < p.lo - 1 || p.at > p.hi + 1) allInside = false;
  if (day.getTime() < start.getTime() || day.getTime() > end.getTime()) allInside = false;
  seqCfg.recent = (seqCfg.recent || []).concat([p.at]).slice(-6);
  cursor = p.at + 60000;
}
ok(allInside, '500 consecutive plans: every draw stays inside its window');

console.log('\n=== result ===');
console.log('PASS ' + pass + '   FAIL ' + fail);
if (fail) {
  failures.forEach((f) => console.log(' - ' + f));
  process.exit(1);
}
console.log('all good');
