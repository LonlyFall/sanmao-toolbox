/**
 * #14 一句话待办：确定性时间证据抽取
 * ------------------------------------------------------------------
 * 契约 v0.1 §5 要求相对日期以 reference_now 为唯一基准，时区固定 Asia/Shanghai。
 * 这里只从原文识别时间表达并按 +08:00 的日期换算，不读服务器当前时间，也不靠模型做算术：
 *   - 绝对日期：YYYY-MM-DD / YYYY年M月D日 / M月D日
 *   - 相对日期：今天/明天/后天/大后天/后儿个/周X/星期X/礼拜X
 *   - 无法落到具体日期：周末/过两天/下周/下个月/月底/明年/等会 → date=null 并要求澄清
 *   - 钟点：9点 / 9点半 / 09:00 / 9点15分 / 8点到9点 / 14:00-16:00
 *   - 歧义：3点或5点、周三或周四 → 不猜具体值
 * 返回的 date/time_start/time_end 都是 Asia/Shanghai 本地值，不带时区后缀。
 */

const DAY_WEEK = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
const WEEK_MAP = { 一: 1, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6, 日: 0, 天: 0 };

const PERIOD_RE_SRC = '(凌晨|清晨|早上|早晨|上午|中午|午后|下午|傍晚|晚上|夜里|夜晚|晚间)';
// 中文数字钟点：八点 / 八点半 / 八点十五 / 十一点 / 十二点整；口语“早八”（早八点由“八点”直接匹配）
const CN_NUM_CHARS = '零〇一二两三四五六七八九十';
const CN_CLOCK_SRC = '[' + CN_NUM_CHARS + ']{1,3}点(?:半|一刻|三刻|整|[' + CN_NUM_CHARS + ']{1,3}分?)?';
const IDIOM_ZAOBA_SRC = '早[二三四五六七八九十](?![点几儿])';
const CLOCK_SRC = '(\\d{1,2}:\\d{2}|\\d{1,2}\\s*[点时](?:半|\\d{1,2}\\s*分?)?|' + CN_CLOCK_SRC + '|' + IDIOM_ZAOBA_SRC + ')';
const ALT_DATE_SRC = '(?:今天|今日|明天|明日|后天|大后天|周[一二三四五六日天]|星期[一二三四五六日天]|礼拜[一二三四五六日天])';

const RANGE_RE = new RegExp(CLOCK_SRC + '\\s*(?:到|至|~|—|–|－|-)\\s*' + CLOCK_SRC);
const ALT_CLOCK_RE = new RegExp(CLOCK_SRC + '\\s*(?:或|或者|还是)\\s*' + CLOCK_SRC);
const SINGLE_CLOCK_RE = new RegExp(CLOCK_SRC);
const ALT_DATE_RE = new RegExp(ALT_DATE_SRC + '\\s*(?:或|或者|还是|、)\\s*' + ALT_DATE_SRC);

function pad2(n) {
  return String(n).padStart(2, '0');
}

function validYmd(y, m, d) {
  if (!Number.isInteger(y) || !Number.isInteger(m) || !Number.isInteger(d)) return false;
  if (m < 1 || m > 12 || d < 1 || d > 31) return false;
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

export function addDays(iso, n) {
  const d = new Date(iso + 'T12:00:00Z');
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

export function weekdayCn(iso) {
  return DAY_WEEK[new Date(iso + 'T12:00:00Z').getUTCDay()];
}

function monthDayToDate(refDate, month, day) {
  const m = Number(month);
  const d = Number(day);
  if (m < 1 || m > 12 || d < 1 || d > 31) return null;
  let y = Number(refDate.slice(0, 4));
  for (let i = 0; i < 9; i += 1) {
    if (validYmd(y, m, d)) {
      const iso = y + '-' + pad2(m) + '-' + pad2(d);
      if (iso >= refDate) return iso;
    }
    y += 1;
  }
  return null;
}

const CN_DIGIT = { 零: 0, 〇: 0, 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 };

/** 解析 0–99 的中文数字：八、十、十一、十五、二十三、零五 */
function cnToNumber(str) {
  const s = String(str || '');
  if (!s) return NaN;
  if (s.length > 1 && (s[0] === '零' || s[0] === '〇')) return cnToNumber(s.slice(1));
  const ten = s.indexOf('十');
  if (ten >= 0) {
    const left = s.slice(0, ten);
    const right = s.slice(ten + 1);
    if (left.length > 1 || right.length > 1) return NaN;
    const tens = left ? CN_DIGIT[left] : 1;
    const ones = right ? CN_DIGIT[right] : 0;
    if (tens === undefined || ones === undefined) return NaN;
    return tens * 10 + ones;
  }
  if (s.length === 1) {
    const v = CN_DIGIT[s];
    return v === undefined ? NaN : v;
  }
  return NaN;
}

function parseClockToken(token) {
  const raw = String(token || '').replace(/\s+/g, '');
  const t = raw.replace(/整$/, '');
  let m = /^(\d{1,2}):(\d{2})$/.exec(t);
  if (m) return { h: Number(m[1]), min: Number(m[2]) };
  m = /^(\d{1,2})[点时](?:(半)|(\d{1,2})分?)?$/.exec(t);
  if (m) {
    const h = Number(m[1]);
    const min = m[2] === '半' ? 30 : (m[3] !== undefined ? Number(m[3]) : 0);
    return { h, min };
  }
  // 口语“早八”＝08:00（早八点等带“点”的写法由上面的中文数字钟点处理）
  m = /^早([二三四五六七八九十])$/.exec(t);
  if (m) {
    const h = cnToNumber(m[1]);
    return Number.isFinite(h) ? { h, min: 0 } : null;
  }
  m = new RegExp('^([' + CN_NUM_CHARS + ']{1,3})点(?:(半)|(一刻)|(三刻)|([' + CN_NUM_CHARS + ']{1,3})分?)?$').exec(t);
  if (!m) return null;
  const h = cnToNumber(m[1]);
  if (!Number.isFinite(h)) return null;
  let min = 0;
  if (m[2] === '半') min = 30;
  else if (m[3] === '一刻') min = 15;
  else if (m[4] === '三刻') min = 45;
  else if (m[5] !== undefined) {
    min = cnToNumber(m[5]);
    if (!Number.isFinite(min)) return null;
  }
  return { h, min };
}

/**
 * 裸“一点”常是“快一点/早一点/一点点/有一点”，没带时段词或分钟时不当作钟点；
 * “下午一点”“一点半”“一点十五”“一点整”仍正常解析。
 */
function isVagueChineseOne(work, match, hasPeriod) {
  const token = String((match && match[1]) || '').replace(/\s+/g, '');
  if (token !== '一点') return false;
  const idx = match.index;
  const before = idx > 0 ? work[idx - 1] : '';
  const after = work[idx + token.length] || '';
  if (before && /[快早晚慢多少有这那差好再等稍提推第另]/.test(before)) return true;
  if (/[点儿也都]/.test(after)) return true;
  if (hasPeriod) return false;
  return true;
}

function clockToHHmm(token, period) {
  const c = parseClockToken(token);
  if (!c) return null;
  let h = c.h;
  const word = String(period || '');
  if (/下午|傍晚|晚上|夜里|夜晚|晚间/.test(word) && h >= 1 && h < 12) h += 12;
  else if (/中午/.test(word) && h >= 1 && h <= 5) h += 12;
  else if (/凌晨/.test(word) && h === 12) h = 0;
  if (h < 0 || h > 23 || c.min < 0 || c.min > 59) return null;
  return pad2(h) + ':' + pad2(c.min);
}

function removeFirst(text, token) {
  const i = text.indexOf(token);
  if (i < 0) return text;
  return text.slice(0, i) + ' ' + text.slice(i + token.length);
}

function findPeriodWord(work, beforeIndex) {
  const re = new RegExp(PERIOD_RE_SRC, 'g');
  let m;
  let first = null;
  let best = null;
  while ((m = re.exec(work))) {
    if (!first) first = { word: m[1], index: m.index };
    if (beforeIndex === undefined || m.index <= beforeIndex) {
      if (!best || m.index > best.index) best = { word: m[1], index: m.index };
    }
  }
  return best || (beforeIndex === undefined ? first : null);
}

/**
 * 从一句话里抽取时间证据。
 * @param {string} text 用户原话
 * @param {string} refDate reference_now 的日期部分 YYYY-MM-DD（Asia/Shanghai）
 * @param {string} [refTime] reference_now 的时刻 HH:mm
 * @returns {object}
 */
export function extractTime(text, refDate, refTime) {
  const original = String(text || '');
  const s = original.replace(/：/g, ':').replace(/\u3000/g, ' ')
    .replace(/([零〇一二两三四五六七八九十]{1,3})月([零〇一二两三四五六七八九十]{1,3})([日号])/g,
      (all, month, day, suffix) => cnToNumber(month) + '月' + cnToNumber(day) + suffix);
  let work = s;
  const ref = /^\d{4}-\d{2}-\d{2}$/.test(String(refDate || '')) ? String(refDate) : '';
  const nowHHmm = /^([01]\d|2[0-3]):[0-5]\d$/.test(String(refTime || '')) ? String(refTime) : '';
  const refDow = ref ? new Date(ref + 'T12:00:00Z').getUTCDay() : 0;

  let date = '';
  let dateExpression = '';
  let impliedPeriod = '';
  let relative = false;
  let dateAmbiguous = false;
  let vagueExpression = '';
  let explicitClock = '';
  let fullIsoExpression = '';

  // 0) 日期候选：周三或周四、明天或后天等 → 歧义，不取其中一天
  if (ALT_DATE_RE.test(s)) {
    dateAmbiguous = true;
    const alt = ALT_DATE_RE.exec(s);
    vagueExpression = alt ? alt[0] : '';
    relative = true;
  }

  // 1) 绝对日期 YYYY-MM-DD（可带 HH:mm）
  if (!dateAmbiguous) {
    const m = /(\d{4})-(\d{1,2})-(\d{1,2})(?:[ T]+(\d{1,2}):(\d{2}))?/.exec(s);
    if (m && validYmd(Number(m[1]), Number(m[2]), Number(m[3]))) {
      date = m[1] + '-' + pad2(Number(m[2])) + '-' + pad2(Number(m[3]));
      dateExpression = m[0].split(/[ T]+/)[0];
      work = removeFirst(work, m[0]);
      if (m[4] !== undefined) {
        const hm = clockToHHmm(m[4] + ':' + m[5], '');
        if (hm) {
          explicitClock = hm;
          fullIsoExpression = m[0].trim();
        }
      }
    }
  }

  // 2) 绝对日期 YYYY年M月D日
  if (!date && !dateAmbiguous) {
    const m = /(\d{4})年(\d{1,2})月(\d{1,2})[日号]?/.exec(s);
    if (m && validYmd(Number(m[1]), Number(m[2]), Number(m[3]))) {
      date = m[1] + '-' + pad2(Number(m[2])) + '-' + pad2(Number(m[3]));
      dateExpression = m[0];
      work = removeFirst(work, m[0]);
    }
  }

  // 3) 绝对日期 M月D日（没有年份，取不早于参考日的最近一次）
  if (!date && !dateAmbiguous) {
    const m = /(\d{1,2})月(\d{1,2})[日号]/.exec(s);
    if (m) {
      const iso = monthDayToDate(ref, m[1], m[2]);
      if (iso) {
        date = iso;
        dateExpression = m[0];
        work = removeFirst(work, m[0]);
      }
    }
  }

  // 4) 相对日：大后天 > 后儿个 > 后天 > 明天 > 今天（长词优先）
  if (!date && !dateAmbiguous) {
    const dayRules = [
      { re: /(大后天)/, n: 3, implied: '' },
      { re: /(后儿个)/, n: 3, implied: '' },
      { re: /(后天)/, n: 2, implied: '' },
      { re: /(明天|明日|明儿个|明儿|明个|明早|明晚)/, n: 1, implied: '' },
      { re: /(今天|今日|今儿|今早|今晚|今夜)/, n: 0, implied: '' }
    ];
    for (const rule of dayRules) {
      const m = rule.re.exec(s);
      if (!m) continue;
      const word = m[1];
      date = addDays(ref, rule.n);
      dateExpression = word;
      relative = true;
      if (word === '明早' || word === '今早') impliedPeriod = '早上';
      if (word === '明晚' || word === '今晚' || word === '今夜') impliedPeriod = '晚上';
      work = removeFirst(work, m[0]);
      break;
    }
  }

  // 5) 周几 / 星期几 / 礼拜几（下/这/本 + 下下）
  if (!date && !dateAmbiguous) {
    const m = /(下下|下|这|本)?(?:周|星期|礼拜)([一二三四五六日天])/.exec(s);
    if (m) {
      const target = WEEK_MAP[m[2]];
      // 带周前缀按自然周计算，而非最近一次周几再加七天。
      let delta = (target - refDow + 7) % 7;
      if (m[1]) {
        const mondayOffset = (refDow + 6) % 7;
        delta = -mondayOffset + (target + 6) % 7;
        if (m[1] === '下') delta += 7;
        if (m[1] === '下下') delta += 14;
      }
      date = addDays(ref, delta);
      dateExpression = m[0];
      relative = true;
      work = removeFirst(work, m[0]);
    }
  }

  // 6) 模糊日期 / 模糊时间词
  let vagueTime = false;
  if (!date && !dateAmbiguous) {
    const vagueRules = [
      { re: /((?:下|这|本)?周末)/, dateVague: true },
      { re: /(过两天|过几天|改天|哪天|月底|月初|下个月|下月|明年|后年)/, dateVague: true },
      { re: /(下周)(?![\s]*(?:[一二三四五六日天]|末))/, dateVague: true },
      { re: /(等[会会儿]+|待[会会儿]+|一会儿|晚点|稍后|回头)/, dateVague: false }
    ];
    for (const rule of vagueRules) {
      const m = rule.re.exec(s);
      if (!m) continue;
      vagueExpression = m[0];
      relative = true;
      if (rule.dateVague) {
        dateAmbiguous = true;
      } else {
        vagueTime = true;
        impliedPeriod = vagueExpression;
      }
      work = removeFirst(work, m[0]);
      break;
    }
  }

  // 7) 钟点：时间段 > 并列候选 > 单个时刻
  let start = null;
  let end = null;
  let clockAmbiguous = false;
  let clockExpression = '';
  let periodWord = '';
  let explicitPeriod = '';
  let rangeMatch = null;
  let altMatch = null;
  let singleMatch = null;

  if (explicitClock) {
    start = explicitClock;
    clockExpression = '';
  } else {
    rangeMatch = RANGE_RE.exec(work);
    altMatch = rangeMatch ? null : ALT_CLOCK_RE.exec(work);
    singleMatch = rangeMatch || altMatch ? null : SINGLE_CLOCK_RE.exec(work);
    const anchor = rangeMatch || altMatch || singleMatch;
    if (anchor) {
      const found = findPeriodWord(work, anchor.index);
      if (found) {
        explicitPeriod = found.word;
        periodWord = found.word;
      }
    }
    if (singleMatch && isVagueChineseOne(work, singleMatch, !!periodWord)) singleMatch = null;
    if (altMatch && isVagueChineseOne(work, altMatch, !!periodWord)) {
      altMatch = null;
      singleMatch = SINGLE_CLOCK_RE.exec(work);
      if (singleMatch && isVagueChineseOne(work, singleMatch, !!periodWord)) singleMatch = null;
    }
    if (rangeMatch) {
      const a = clockToHHmm(rangeMatch[1], periodWord || impliedPeriod);
      const b = clockToHHmm(rangeMatch[2], periodWord || impliedPeriod);
      if (a && b) {
        start = a;
        end = b;
        clockExpression = ((explicitPeriod || '') + rangeMatch[0]).replace(/\s+/g, '');
      } else {
        rangeMatch = null;
      }
    }
    if (!start && altMatch) {
      clockAmbiguous = true;
      clockExpression = ((explicitPeriod || '') + altMatch[0]).replace(/\s+/g, '');
    }
    if (!start && !clockAmbiguous && singleMatch) {
      const a = clockToHHmm(singleMatch[1], periodWord || impliedPeriod);
      if (a) {
        start = a;
        clockExpression = ((explicitPeriod || '') + singleMatch[1]).replace(/\s+/g, '');
      } else {
        singleMatch = null;
      }
    }
  }

  // 8) 只有半天/时段词，没有具体钟点（含“今晚/明早”等隐含时段）
  if (!start && !clockAmbiguous && !explicitClock) {
    const found = findPeriodWord(work);
    if (found) {
      explicitPeriod = found.word;
      periodWord = found.word;
    }
  }
  const effectivePeriod = periodWord || impliedPeriod || '';
  const periodOnly = !explicitClock && !start && !clockAmbiguous && !rangeMatch && !altMatch && !singleMatch && !!effectivePeriod;

  // 9) 表达式拼接
  let expression = '';
  if (fullIsoExpression) {
    expression = fullIsoExpression;
  } else if (clockExpression) {
    if (dateExpression) {
      const sep = /^\d{4}-/.test(dateExpression) ? ' ' : '';
      expression = dateExpression + sep + clockExpression;
    } else {
      expression = clockExpression;
    }
  } else if (dateExpression) {
    expression = dateExpression + (periodOnly && explicitPeriod ? explicitPeriod : '');
  } else if (periodWord && !periodOnly) {
    expression = periodWord;
  } else if (vagueExpression) {
    expression = vagueExpression;
  } else if (periodOnly && periodWord) {
    expression = periodWord;
  }
  if (!expression && vagueExpression && (dateAmbiguous || vagueTime)) expression = vagueExpression;

  // 10) 分类
  let kind = 'none';
  if (date && !dateAmbiguous) kind = 'date';
  else if (dateAmbiguous) kind = 'vague_date';
  else if (start || clockAmbiguous || explicitClock) kind = 'time_only';
  else if (periodOnly || vagueTime) kind = 'period';

  // 11) 今天但时刻已过：不自动滚到明天，交由澄清
  const pastToday = !!(date && date === ref && start && nowHHmm && start < nowHHmm && !dateAmbiguous && !periodOnly);

  const isRelative = !!relative;

  return {
    kind,
    date: date || null,
    dateAmbiguous: !!dateAmbiguous,
    expression: expression || null,
    start: start || null,
    end: end || null,
    period: !!periodOnly,
    periodWord: effectivePeriod || null,
    clockAmbiguous: !!clockAmbiguous,
    vagueTime: !!vagueTime,
    vagueToken: vagueExpression || null,
    isRelative,
    pastToday
  };
}

export function referenceNowParts(referenceNow) {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d{1,9})?\+08:00$/.exec(String(referenceNow || ''));
  if (!m) return null;
  if (!validYmd(Number(m[1]), Number(m[2]), Number(m[3]))) return null;
  if (Number(m[4]) > 23 || Number(m[5]) > 59 || Number(m[6]) > 59) return null;
  return { date: m[1] + '-' + m[2] + '-' + m[3], time: m[4] + ':' + m[5] };
}

export function dateTable(refDate, days = 8) {
  const list = [];
  for (let i = 0; i < days; i += 1) {
    const d = addDays(refDate, i);
    list.push(d + '（' + weekdayCn(d) + '）');
  }
  return list.join('、');
}
