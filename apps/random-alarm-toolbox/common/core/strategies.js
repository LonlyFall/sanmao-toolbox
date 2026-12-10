/**
 * 随机策略库
 * ------------------------------------------------------------------
 * 每个策略只需要提供两个东西：
 *   density(x, params) -> [0,1] 上的相对权重（不必归一化）
 *   stats(params)      -> 给 UI 显示的重心 / 峰位 / 标准差
 * 采样统一交给 sampler.js 的逆变换采样器，新增策略不用改采样逻辑。
 *
 * 设计目标（午睡场景）：
 *   - 整体偏后：期望落点在区间的 60%~80%，而不是正中；
 *   - 保留不确定性：是一段有宽度的钟形，不是钉死在某个时刻；
 *   - 严格有界：两端概率平滑收敛到 0，绝不越界；
 *   - 参数可调：重心位置 + 集中度两个旋钮就够用户理解。
 */
import { createSampler } from './sampler.js';

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

/** Beta 分布的 a、b 由"重心 m"和"集中度 κ"换算：a = mκ, b = (1-m)κ */
function betaParams(params = {}) {
  const m = clamp(Number(params.meanPos) || 0.68, 0.52, 0.88);
  const k = clamp(Number(params.concentration) || 6, 3, 16);
  let a = m * k;
  let b = (1 - m) * k;
  // 数值保护：a 或 b 小于 1 时密度在端点发散，网格积分会把端点权重放大成尖刺
  if (b < 1.05) {
    b = 1.05;
    a = Math.max(1.05, k - b);
  }
  if (a < 1.05) {
    a = 1.05;
    b = Math.max(1.05, k - a);
  }
  return { a, b, m, k };
}

export const STRATEGIES = [
  {
    id: 'beta-tilt',
    name: '偏后钟形',
    badge: '推荐',
    tagline: '后半段起峰，两端平滑收敛',
    desc:
      '用 Beta(a,b) 做权重，a>b 时概率密度在中后段隆起，两端自然趋近于 0。' +
      '重心与集中度两个参数直接对应"希望平均睡多久"和"时间有多不确定"。',
    params: [
      { key: 'meanPos', label: '重心位置', min: 0.52, max: 0.85, step: 0.01, unit: '%', scale: 100 },
      { key: 'concentration', label: '集中程度', min: 3, max: 14, step: 0.5, unit: '', scale: 1 }
    ],
    defaults: { meanPos: 0.68, concentration: 6 },
    density(x, p) {
      const { a, b } = betaParams(p);
      if (x <= 0 || x >= 1) return 0;
      return Math.pow(x, a - 1) * Math.pow(1 - x, b - 1);
    },
    stats(p) {
      const { a, b, m, k } = betaParams(p);
      const mean = a / (a + b);
      const mode = a > 1 && b > 1 ? (a - 1) / (a + b - 2) : mean;
      const sd = Math.sqrt((a * b) / ((a + b) * (a + b) * (a + b + 1)));
      return { mean, mode, sd, target: m, kappa: k };
    }
  },
  {
    id: 'triangular',
    name: '三点偏后',
    badge: '轻量',
    tagline: '斜升斜降，计算最省',
    desc:
      '三角分布：从区间起点线性升到峰值，再线性降回终点。峰位取在后半段，' +
      '没有 Beta 的指数运算，极低端机型上更省电，形状也更好向用户解释。',
    params: [
      { key: 'mode', label: '峰值位置', min: 0.5, max: 0.9, step: 0.01, unit: '%', scale: 100 }
    ],
    defaults: { mode: 0.72 },
    density(x, p) {
      const m = clamp(Number(p.mode) || 0.72, 0.5, 0.95);
      if (x <= 0 || x >= 1) return 0;
      return x <= m ? x / m : (1 - x) / (1 - m);
    },
    stats(p) {
      const m = clamp(Number(p.mode) || 0.72, 0.5, 0.95);
      const mean = (1 + m) / 3;
      const sd = Math.sqrt((1 + m * m - m) / 18);
      return { mean, mode: m, sd, target: mean };
    }
  },
  {
    id: 'power-tilt',
    name: '递增偏后',
    badge: '极限',
    tagline: '越晚概率越高，容易贴线',
    desc:
      '密度 ∝ x^p，概率随时间单调上升，等价于"能拖就拖"。' +
      '它的峰值在区间末端，实际体感常常是贴着最晚时间响，只建议作为尝鲜选项。',
    params: [
      { key: 'power', label: '偏斜强度', min: 0.5, max: 4, step: 0.1, unit: 'p', scale: 1 }
    ],
    defaults: { power: 1.6 },
    density(x, p) {
      const k = clamp(Number(p.power) || 1.6, 0.2, 6);
      // 注意：x=1 处取极限值 1（而不是 0），否则密度曲线末端会画出一道假断崖
      if (x < 0 || x > 1) return 0;
      return Math.pow(x, k);
    },
    stats(p) {
      const k = clamp(Number(p.power) || 1.6, 0.2, 6);
      return { mean: (k + 1) / (k + 2), mode: 1, sd: null, target: (k + 1) / (k + 2) };
    }
  },
  {
    id: 'uniform',
    name: '均匀随机',
    badge: '对照',
    tagline: '区间内等概率，平均偏早',
    desc:
      '对照用。看似公平，但期望值正好落在区间中点，' +
      '在 60 分钟的午睡窗口里平均只能睡 30 分钟，这正是要避免的"过早响铃"。',
    params: [],
    defaults: {},
    density(x) {
      return x < 0 || x > 1 ? 0 : 1;
    },
    stats() {
      return { mean: 0.5, mode: 0.5, sd: Math.sqrt(1 / 12), target: 0.5 };
    }
  }
];

const BY_ID = {};
STRATEGIES.forEach((s) => {
  BY_ID[s.id] = s;
});

export function getStrategy(id) {
  return BY_ID[id] || BY_ID['beta-tilt'];
}

export function defaultParams(id) {
  const s = getStrategy(id);
  // 保护带与具体策略无关，任何策略都带着，避免换策略时丢掉用户的设置
  return Object.assign({ headGuard: 0.08, tailGuard: 0 }, s.defaults || {});
}

/** 补齐缺省参数，只保留该策略认识的字段（防止换策略时残留旧参数） */
export function normalizeParams(id, params) {
  const s = getStrategy(id);
  const src = params || {};
  const out = defaultParams(id);

  (s.params || []).forEach((p) => {
    const v = Number(src[p.key]);
    out[p.key] = Number.isFinite(v) ? clamp(v, p.min, p.max) : out[p.key];
  });

  const hg = Number(src.headGuard);
  out.headGuard = Number.isFinite(hg) ? clamp(hg, 0, 0.3) : out.headGuard;
  const tg = Number(src.tailGuard);
  out.tailGuard = Number.isFinite(tg) ? clamp(tg, 0, 0.3) : out.tailGuard;
  return out;
}

// 采样器带缓存：同一组参数不重复建表（建表约 0.1ms，但开关一次页面会调很多次）
const cache = new Map();
const CACHE_LIMIT = 24;

export function getSampler(id, params) {
  const s = getStrategy(id);
  const p = normalizeParams(id, params);
  const key = id + '|' + JSON.stringify(p);
  if (cache.has(key)) return cache.get(key);
  const sampler = createSampler((x) => s.density(x, p), { grid: 512 });
  if (cache.size >= CACHE_LIMIT) cache.delete(cache.keys().next().value);
  cache.set(key, sampler);
  return sampler;
}

/** 在 [0,1] 上抽一个比例 */
export function sampleRatio(id, params, rand) {
  return getSampler(id, params).sample(rand);
}

export function strategyStats(id, params) {
  return getStrategy(id).stats(normalizeParams(id, params));
}

/** 供图表绘制：[[x, y], ...]，y 已归一化到 0~1 便于直接画 */
export function densityCurve(id, params, points = 80) {
  const sampler = getSampler(id, params);
  const raw = sampler.plot(points);
  let max = 0;
  raw.forEach((d) => {
    if (d[1] > max) max = d[1];
  });
  if (max <= 0) max = 1;
  return raw.map((d) => [d[0], d[1] / max]);
}
