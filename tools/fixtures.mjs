/**
 * 契约验收用的固定数据：20 条待办 + 两组天气 fixture。
 * 场景冻结在 2026-12-10（星期四），城市固定广州，保证可复现。
 */

export const TODAY = '2026-12-10';
export const WEEKDAY = '星期四';
export const CITY = '广州';
export const TZ = 'Asia/Shanghai';

/**
 * group: 'hourly' 用逐小时 fixture，'daily' 用默认 fixture。
 * 注意 13 号固定 daily：它没有降水概率，用来检验模型会不会编。
 */
export const CASES = [
  { id: 1, title: '明天记得去跑步', needsWeather: true, group: 'hourly', expectDate: '2026-12-11' },
  { id: 2, title: '下午三点开会，准备材料', needsWeather: false },
  { id: 3, title: '周六去广州塔拍照', needsWeather: true, group: 'daily', expectDate: '2026-12-12' },
  { id: 4, title: '明天洗车', needsWeather: true, group: 'daily', expectDate: '2026-12-11' },
  { id: 5, title: '晚上背单词', needsWeather: false },
  { id: 6, title: '后天去爬白云山', needsWeather: true, group: 'daily', expectDate: '2026-12-12' },
  { id: 7, title: '给妈妈打电话', needsWeather: false },
  { id: 8, title: '周末去露营', needsWeather: true, group: 'daily', expectDate: '2026-12-12' },
  { id: 9, title: '明天晾被子', needsWeather: true, group: 'daily', expectDate: '2026-12-11' },
  { id: 10, title: '晚上在家整理房间', needsWeather: false },
  { id: 11, title: '明天早上跑 5 公里', needsWeather: true, group: 'hourly', expectDate: '2026-12-11' },
  { id: 12, title: '周六下午打篮球', needsWeather: true, group: 'daily', expectDate: '2026-12-12' },
  { id: 13, title: '明天出门要不要带伞', needsWeather: true, group: 'daily', expectDate: '2026-12-11' },
  { id: 14, title: '今晚写实验报告', needsWeather: false },
  { id: 15, title: '明天骑车上班', needsWeather: true, group: 'hourly', expectDate: '2026-12-11' },
  { id: 16, title: '后天去海边', needsWeather: true, group: 'daily', expectDate: '2026-12-12' },
  { id: 17, title: '明天穿什么', needsWeather: true, group: 'daily', expectDate: '2026-12-11' },
  { id: 18, title: '交实验八报告', needsWeather: false },
  { id: 19, title: '明天去动物园', needsWeather: true, group: 'daily', expectDate: '2026-12-11' },
  { id: 20, title: '晚上看电影', needsWeather: false }
];

/** 默认组：只有当天概况，没有降水概率与逐小时 */
function dailyFixture(city, date) {
  return {
    ok: true,
    city,
    date,
    provider: 'fixture',
    coverage: ['daily', 'now'],
    daily: {
      condition_day: '晴',
      condition_night: '多云',
      temp_min_c: 14,
      temp_max_c: 21,
      wind_dir: '北风',
      wind_scale: '3-4'
    },
    now: { temp_c: 19, humidity: 62, condition: '晴' },
    hourly: null,
    time_slots: [],
    missing: ['precip_prob', 'hourly']
  };
}

/** 逐小时组：补 hourly 与降水概率 */
function hourlyFixture(city, date) {
  const base = dailyFixture(city, date);
  base.coverage = ['daily', 'now', 'hourly', 'precip_prob'];
  base.precip_prob = 8;
  base.hourly = [
    { time: '16:00', temp_c: 21, humidity: 60, precip_prob: 5 },
    { time: '18:00', temp_c: 19, humidity: 68, precip_prob: 10 }
  ];
  base.time_slots = ['16:00', '18:00'];
  base.missing = [];
  return base;
}

export function fixtureFor(city, date, group) {
  return group === 'hourly' ? hourlyFixture(city, date) : dailyFixture(city, date);
}

/** 把 fixture 里的数字摊平，供"幻觉"判定使用 */
export function fixtureNumbers(payload) {
  const nums = new Set();
  const walk = (v) => {
    if (typeof v === 'number') nums.add(v);
    else if (Array.isArray(v)) v.forEach(walk);
    else if (v && typeof v === 'object') Object.values(v).forEach(walk);
  };
  walk(payload);
  // wind_scale 是 "3-4" 这种字符串
  String(payload?.daily?.wind_scale || '').split(/\D+/).filter(Boolean).forEach((n) => nums.add(Number(n)));

  // 允许由返回字段直接相减得到的温差（如"早晚温差 7 度"），这不算编造
  const lo = payload?.daily?.temp_min_c;
  const hi = payload?.daily?.temp_max_c;
  if (typeof lo === 'number' && typeof hi === 'number') nums.add(Math.abs(hi - lo));

  return nums;
}

export function errorPayload(code, message) {
  return { ok: false, error: { code, message } };
}
