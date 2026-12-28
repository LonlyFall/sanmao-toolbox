/**
 * 日期归一（#10 P1）
 * ------------------------------------------------------------------
 * 日期由代码算，模型只填 schema：
 *   - 待办自己的日期（dueAt）优先；
 *   - 没有待办日期时按原文解析；
 *   - 原文没有日期时默认今天，并标记 dateSource='default'，由渲染层在文案里标明。
 *
 * 时区固定 Asia/Shanghai（+08:00）。只做日期与半天/钟点，不做多轮。
 */

const WEEK_CN = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
const WEEK_MAP = { 一: 1, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6, 日: 0, 天: 0 };
const DAYPART = '(凌晨|清晨|早上|上午|中午|午后|下午|傍晚|晚上|夜里)';
const NUM_SRC = '(?:\\d{1,2}|[一二两三四五六七八九十]{1,3})';
const CLOCK = '(?:\\s*(' + NUM_SRC + ')\\s*点(半)?(?:\\s*(' + NUM_SRC + ')\\s*分)?)?';
const TZ_OFFSET_MS = 8 * 3600 * 1000;

export function addDays(iso, n) {
  const d = new Date(iso + 'T12:00:00Z');
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

export function weekdayCn(iso) {
  return WEEK_CN[new Date(iso + 'T12:00:00Z').getUTCDay()];
}

function safeToday(today) {
  return /^\d{4}-\d{2}-\d{2}$/.test(String(today || ''))
    ? String(today)
    : new Date(Date.now() + TZ_OFFSET_MS).toISOString().slice(0, 10);
}

const CN_NUM = { 零: 0, 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 };

/** 中文数字 → 阿拉伯数字：八、十、十一、二十、二十三；非数字返回 NaN */
export function cn2num(v) {
  const s = String(v === null || v === undefined ? '' : v).replace(/\s/g, '');
  if (!s) return NaN;
  if (/^\d+$/.test(s)) return Number(s);
  if (s === '十') return 10;
  const m = /^([一二两三四五六七八九])?十([一二三四五六七八九])?$/.exec(s);
  if (m) return (m[1] ? CN_NUM[m[1]] : 1) * 10 + (m[2] ? CN_NUM[m[2]] : 0);
  if (s.length === 1 && CN_NUM[s] !== undefined) return CN_NUM[s];
  return NaN;
}

function pad(n) {
  return String(n).padStart(2, '0');
}

function daypartPeriod(daypart, hour, half, minute) {
  const word = String(daypart || '');
  if (hour !== undefined && hour !== null && hour !== '') {
    let h = cn2num(hour);
    if (!Number.isFinite(h)) return '';
    if (/下午|傍晚|晚上|夜里/.test(word) && h < 12) h += 12;
    if (/凌晨/.test(word) && h === 12) h = 0;
    if (/中午/.test(word) && h < 6) h += 12;
    if (h < 0 || h >= 24) return '';
    const mmRaw = half === '半' ? 30 : (minute ? cn2num(minute) : 0);
    const mm = Number.isFinite(mmRaw) ? mmRaw : 0;
    if (mm < 0 || mm >= 60) return '';
    return pad(h) + ':' + pad(mm);
  }
  if (!word) return '';
  if (/凌晨|清晨|早上|上午/.test(word)) return 'morning';
  if (/中午/.test(word)) return 'noon';
  if (/午后|下午/.test(word)) return 'afternoon';
  if (/傍晚|晚上|夜里/.test(word)) return 'evening';
  return '';
}

function monthDayDate(today, md) {
  const year = Number(today.slice(0, 4));
  const mm = String(md[1]).padStart(2, '0');
  const dd = String(md[2]).padStart(2, '0');
  let y = year;
  let iso = y + '-' + mm + '-' + dd;
  if (iso < today) y += 1;
  iso = y + '-' + mm + '-' + dd;
  // 2 月 29 日只在闰年成立，继续往后找到有效年份
  for (let i = 0; i < 8; i += 1) {
    const d = new Date(iso + 'T12:00:00Z');
    if (d.getUTCMonth() + 1 === Number(mm) && d.getUTCDate() === Number(dd)) break;
    y += 1;
    iso = y + '-' + mm + '-' + dd;
  }
  return iso;
}

function weekdayTarget(today, prefix, ch, withClock, clock, half, minute) {
  const target = WEEK_MAP[ch];
  if (target === undefined) return null;
  let delta = (target - new Date(today + 'T12:00:00Z').getUTCDay() + 7) % 7;
  if (prefix === '下') delta += 7;
  return {
    date: addDays(today, delta),
    period: daypartPeriod('', clock, half, minute)
  };
}

function weekendCandidates(today, prefix) {
  const dow = new Date(today + 'T12:00:00Z').getUTCDay();
  let delta = (6 - dow + 7) % 7; // 周六
  if (prefix === '下') delta += 7;
  return [addDays(today, delta), addDays(today, delta + 1)];
}

/**
 * 日期词和时间词常被逗号隔开（"明天要早起，早八"）。
 * 在日期词之后继续找一次时段，避免整条落成 unspecified。
 */
function laterPeriod(text, fromIndex) {
  const rest = String(text || '').slice(Math.max(0, fromIndex | 0));
  let mm = new RegExp(DAYPART + CLOCK).exec(rest);
  if (mm) {
    const p = daypartPeriod(mm[1], mm[2], mm[3], mm[4]);
    if (p) return p;
  }
  mm = new RegExp('(' + NUM_SRC + ')\\s*点(半)?(?:\\s*(' + NUM_SRC + ')\\s*分)?').exec(rest);
  if (mm) {
    const p = daypartPeriod('', mm[1], mm[2], mm[3]);
    if (p) return p;
  }
  return '';
}

/**
 * 从一句话里抽日期表达（导出供测试/报告用）。
 * @returns {{raw:string, date:string, period:string, ambiguous:boolean, candidates:string[], isRelative:boolean, kind:string}|null}
 */
export function extractExpression(text, today) {
  const s = String(text || '')
    // 口语「早八」＝早上八点；「早八点」已被正常规则覆盖，这里只补不带「点」的写法
    .replace(/(^|[^\u4e00-\u9fa5])早\s*([一二两三四五六七八九十]|\d{1,2})(?![\s]*[点分])/g, '$1早上$2点')
    .replace(/早\s*([一二两三四五六七八九十])(?=[，,。；;\s]|$)/g, '早上$1点');
  const base = safeToday(today);

  let m = /(\d{4}-\d{2}-\d{2})(?:[ T](\d{1,2}):(\d{2}))?/.exec(s);
  if (m) {
    return {
      raw: m[0].trim(),
      date: m[1],
      period: m[2] ? pad(Number(m[2])) + ':' + m[3] : '',
      ambiguous: false,
      candidates: [],
      isRelative: false,
      kind: 'absolute'
    };
  }

  m = new RegExp('(\\d{1,2})月(\\d{1,2})[日号]\\s*' + DAYPART + '?' + CLOCK).exec(s);
  if (m) {
    return {
      raw: m[0].trim(),
      date: monthDayDate(base, [m[0], m[1], m[2]]),
      period: daypartPeriod(m[3], m[4], m[5], m[6]),
      ambiguous: false,
      candidates: [],
      isRelative: false,
      kind: 'month_day'
    };
  }

  m = /(大后天|三天后)/.exec(s);
  if (m) {
    return { raw: m[1], date: addDays(base, 3), period: '', ambiguous: false, candidates: [], isRelative: true, kind: 'day_after_3' };
  }
  m = /(后儿个)/.exec(s);
  if (m) {
    return { raw: m[1], date: addDays(base, 3), period: '', ambiguous: false, candidates: [], isRelative: true, kind: 'day_after_3' };
  }

  m = new RegExp('(后天)' + DAYPART + '?' + CLOCK).exec(s);
  if (m) {
    const early = daypartPeriod(m[2], m[3], m[4], m[5]);
    return {
      raw: m[0].trim(),
      date: addDays(base, 2),
      period: early || laterPeriod(s, m.index + m[1].length),
      ambiguous: false,
      candidates: [],
      isRelative: true,
      kind: 'day_after'
    };
  }

  m = new RegExp('(明天|明儿|明日|明早|明晚)' + DAYPART + '?' + CLOCK).exec(s);
  if (m) {
    const implied = m[1] === '明早' ? '早上' : m[1] === '明晚' ? '晚上' : '';
    const early = daypartPeriod(m[2] || implied, m[3], m[4], m[5]);
    return {
      raw: m[0].trim(),
      date: addDays(base, 1),
      period: early || laterPeriod(s, m.index + m[1].length),
      ambiguous: false,
      candidates: [],
      isRelative: true,
      kind: 'tomorrow'
    };
  }

  m = new RegExp('(今天|今晚|今儿|今日)' + DAYPART + '?' + CLOCK).exec(s);
  if (m) {
    const implied = m[1] === '今晚' ? '晚上' : '';
    const word = m[2] || implied;
    let period = daypartPeriod(word, m[3], m[4], m[5]);
    if (!period) period = m[1] === '今天' || m[1] === '今日' ? 'daytime_unspecified' : 'unspecified';
    return {
      raw: m[0].trim(),
      date: base,
      period,
      ambiguous: false,
      candidates: [],
      isRelative: true,
      kind: 'today'
    };
  }

  m = /(下|这|本)?周末/.exec(s);
  if (m) {
    return {
      raw: m[0],
      date: '',
      period: '',
      ambiguous: true,
      candidates: weekendCandidates(base, m[1] || ''),
      isRelative: true,
      kind: 'weekend'
    };
  }

  m = /(过两天)/.exec(s);
  if (m) {
    return {
      raw: m[1],
      date: '',
      period: '',
      ambiguous: true,
      candidates: [addDays(base, 2), addDays(base, 3)],
      isRelative: true,
      kind: 'vague_range'
    };
  }

  m = new RegExp('(下|这|本)?(?:周|星期|礼拜)([一二三四五六日天])' + DAYPART + '?' + CLOCK).exec(s);
  if (m) {
    const hit = weekdayTarget(base, m[1] || '', m[2], true, m[4], m[5], m[6]);
    if (hit) {
      return {
        raw: m[0].trim(),
        date: hit.date,
        period: daypartPeriod(m[3], m[4], m[5], m[6]),
        ambiguous: false,
        candidates: [],
        isRelative: true,
        kind: 'weekday'
      };
    }
  }

  m = new RegExp(DAYPART + CLOCK).exec(s);
  if (m) {
    return {
      raw: m[0].trim(),
      date: '',
      period: daypartPeriod(m[1], m[2], m[3], m[4]),
      ambiguous: false,
      candidates: [],
      isRelative: true,
      kind: 'period_only'
    };
  }

  return null;
}

/**
 * 权威日期归一。
 * @param {object} input
 * @param {string} input.title  待办标题
 * @param {string} [input.note] 补充
 * @param {string} input.today  YYYY-MM-DD（Asia/Shanghai）
 * @param {number} [input.dueAt] 待办自己的时间戳（毫秒）
 */
export function resolveTodoDate({ title, note, today, dueAt } = {}) {
  const base = safeToday(today);
  const text = String(title || '') + ' ' + String(note || '');
  const expr = extractExpression(text, base);

  const due = Number(dueAt) > 0 ? new Date(Number(dueAt) + TZ_OFFSET_MS).toISOString().slice(0, 10) : '';
  if (due) {
    return {
      raw_expression: '(待办日期)',
      resolved_date: due,
      resolved_period: expr && expr.period ? expr.period : 'unspecified',
      ambiguous: false,
      need_clarification: false,
      overall_action: 'create',
      candidates: [],
      is_relative: !!(expr && expr.isRelative),
      dateSource: 'todo',
      timezone: 'Asia/Shanghai',
      today: base
    };
  }

  if (expr && expr.ambiguous) {
    return {
      raw_expression: expr.raw,
      resolved_date: null,
      resolved_period: expr.period || 'unspecified',
      ambiguous: true,
      need_clarification: true,
      overall_action: 'clarify',
      candidates: expr.candidates,
      is_relative: true,
      dateSource: 'text',
      timezone: 'Asia/Shanghai',
      today: base
    };
  }

  if (expr) {
    return {
      raw_expression: expr.raw,
      resolved_date: expr.kind === 'period_only' ? base : expr.date,
      resolved_period: expr.period || 'unspecified',
      ambiguous: false,
      need_clarification: false,
      overall_action: 'create',
      candidates: [],
      is_relative: expr.isRelative,
      dateSource: expr.kind === 'period_only' ? 'default' : 'text',
      timezone: 'Asia/Shanghai',
      today: base
    };
  }

  return {
    raw_expression: '(无日期)',
    resolved_date: base,
    resolved_period: 'unspecified',
    ambiguous: false,
    need_clarification: false,
    overall_action: 'create',
    candidates: [],
    is_relative: true,
    dateSource: 'default',
    timezone: 'Asia/Shanghai',
    today: base
  };
}

/** 给提示词注入用的日期对照表（默认今天起七天） */
export function dateTable(today, days = 7) {
  const list = [];
  for (let i = 0; i < days; i += 1) {
    const d = addDays(today, i);
    list.push(d + ' ' + weekdayCn(d));
  }
  return list.join('、');
}
