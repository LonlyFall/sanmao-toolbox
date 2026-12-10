/**
 * 通用逆变换采样器（Inverse Transform Sampling）
 * ------------------------------------------------------------------
 * 为什么不用 Box-Muller / 正态：正态的支撑集是 (-∞, +∞)，
 * 截断之后会在端点堆积质量，"不超出区间"要靠硬截断，分布形状也被破坏。
 *
 * 这里的做法：
 *   1) 传入一个定义在 [0,1] 上的密度函数（不需要归一化，甚至不需要解析积分）；
 *   2) 在网格上做梯形积分得到离散 CDF 表；
 *   3) 采样时取 r = rand() * 总质量，二分查找落在哪个格子，
 *      再在格子内做线性插值反解 x。
 *
 * 好处：
 *   - 结果恒在 [0,1]，天然满足"不超出设定区间"；
 *   - 任意形状的权重都能用，后续加新策略只要写一个 density 函数；
 *   - 无拒绝采样，耗时稳定（约 10 次二分），适合低配机型；
 *   - 可以复现（传入自带的 rand 即可）。
 */
export function createSampler(density, options = {}) {
  const n = Math.min(2048, Math.max(64, Math.floor(options.grid || 512)));
  const w = new Float64Array(n + 1);
  const cdf = new Float64Array(n + 1);

  let maxW = 0;
  let sum = 0;
  for (let i = 0; i <= n; i++) {
    const x = i / n;
    let v = density(x);
    if (!Number.isFinite(v) || v < 0) v = 0;
    w[i] = v;
    if (v > maxW) maxW = v;
    sum += v;
  }

  // 密度全为 0（或数值异常）时退回均匀分布，保证采样器永远可用
  if (sum <= 0) {
    for (let i = 0; i <= n; i++) w[i] = 1;
    maxW = 1;
  }

  for (let i = 1; i <= n; i++) {
    cdf[i] = cdf[i - 1] + ((w[i - 1] + w[i]) * 0.5) / n;
  }
  const total = cdf[n];

  // 均值 / 众数：顺便给 UI 显示"重心在哪"
  let area = 0;
  let firstMoment = 0;
  let modeX = 0;
  for (let i = 0; i < n; i++) {
    const mass = ((w[i] + w[i + 1]) * 0.5) / n;
    const xm = (i + 0.5) / n;
    area += mass;
    firstMoment += mass * xm;
    if (w[i] > w[modeX]) modeX = i;
  }

  function inverseCDF(q) {
    const target = Math.min(Math.max(q, 0), 1) * total;
    let lo = 0;
    let hi = n;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (cdf[mid] < target) lo = mid + 1;
      else hi = mid;
    }
    const i = Math.max(1, lo);
    const cellMass = cdf[i] - cdf[i - 1];
    let t = cellMass > 0 ? (target - cdf[i - 1]) / cellMass : 0;
    if (!Number.isFinite(t)) t = 0;
    t = Math.min(1, Math.max(0, t));
    return (i - 1 + t) / n;
  }

  return {
    grid: n,
    /**
     * 抽一个 [0,1) 的比例
     * @param {() => number} rand 随机源，默认 Math.random
     */
    sample(rand) {
      const r = typeof rand === 'function' ? rand() : Math.random();
      const q = Math.min(0.999999999, Math.max(0, r));
      return inverseCDF(q);
    },
    quantile(q) {
      return inverseCDF(q);
    },
    pdf(x) {
      if (x <= 0) return w[0];
      if (x >= 1) return w[n];
      const p = x * n;
      const i = Math.floor(p);
      const t = p - i;
      return w[i] * (1 - t) + w[i + 1] * t;
    },
    /** 归一化均值，理论值应与参数的目标重心一致 */
    mean() {
      return area > 0 ? firstMoment / area : 0.5;
    },
    mode() {
      return maxW > 0 ? modeX / n : 0.5;
    },
    /** 用于绘制：返回 [[x, pdf], ...] 采样点 */
    plot(points = 64) {
      const out = [];
      for (let i = 0; i <= points; i++) out.push([i / points, this.pdf(i / points)]);
      return out;
    }
  };
}
