/**
 * 待办建议的结构化输出（#10 P1）
 * ------------------------------------------------------------------
 * 模型只填 JSON schema；日期、天气数值、钟点由代码校验后才渲染。
 * 校验失败走确定性降级模板，同一输入同一降级码得到同一文案。
 *
 * 语气档：
 *   A（默认，安全模板）：代码加日期锚点 + 校验后的正文
 *   B（灰度，默认关）：同样的锚点与校验，正文允许更口语（语气差异在提示词侧）
 */

import { weekdayCn, addDays } from '../parse/date-resolver.js';
import { sanitizeTimes, timesIn } from './times.js';

export const SCHEMA_VERSION = 'todo-advice-v0.1';

export const RISK_FLAGS = [
  'no_hourly',
  'no_precip_prob',
  'tool_error',
  'date_ambiguous',
  'out_of_range',
  'time_not_in_slots'
];

export const ADVICE_SCHEMA = {
  name: 'todo_advice',
  strict: true,
  schema: {
    type: 'object',
    additionalProperties: false,
    required: [
      'schema_version',
      'need_weather',
      'date',
      'city',
      'time_slots_used',
      'risk_flags',
      'advice_text',
      'confidence',
      'date_resolution'
    ],
    properties: {
      schema_version: { type: 'string', enum: [SCHEMA_VERSION] },
      need_weather: { type: 'boolean' },
      date: { type: 'string' },
      city: { type: 'string' },
      time_slots_used: { type: 'array', items: { type: 'string' } },
      risk_flags: { type: 'array', items: { type: 'string', enum: RISK_FLAGS } },
      advice_text: { type: 'string' },
      confidence: { type: 'number', minimum: 0, maximum: 1 },
      date_resolution: {
        type: 'object',
        additionalProperties: false,
        required: ['raw_expression', 'resolved_date', 'resolved_period', 'is_relative', 'ambiguous'],
        properties: {
          raw_expression: { type: 'string' },
          resolved_date: { type: 'string' },
          resolved_period: { type: 'string' },
          is_relative: { type: 'boolean' },
          ambiguous: { type: 'boolean' }
        }
      }
    }
  }
};

/* ------------------------------------------------------------------ */
/* JSON 解析                                                           */
/* ------------------------------------------------------------------ */

function balancedObject(text) {
  const s = String(text || '');
  const start = s.indexOf('{');
  if (start < 0) return '';
  let depth = 0;
  let inString = false;
  let escape = false;
  for (let i = start; i < s.length; i += 1) {
    const ch = s[i];
    if (inString) {
      if (escape) escape = false;
      else if (ch === '\\') escape = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') inString = true;
    else if (ch === '{') depth += 1;
    else if (ch === '}') {
      depth -= 1;
      if (depth === 0) return s.slice(start, i + 1);
    }
  }
  return '';
}

/** 容错解析：直接 JSON、代码块包裹、前后有解释文字都能提取 */
export function parseAdvice(raw) {
  let s = String(raw || '').trim();
  if (!s) return { ok: false, error: 'empty' };
  s = s.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '').trim();
  try {
    const v = JSON.parse(s);
    return v && typeof v === 'object' && !Array.isArray(v)
      ? { ok: true, json: v }
      : { ok: false, error: 'not_object' };
  } catch (e) {
    const blob = balancedObject(s);
    if (!blob) return { ok: false, error: 'json' };
    try {
      const v = JSON.parse(blob);
      return v && typeof v === 'object' && !Array.isArray(v)
        ? { ok: true, json: v }
        : { ok: false, error: 'not_object' };
    } catch (e2) {
      return { ok: false, error: 'json' };
    }
  }
}

/* ------------------------------------------------------------------ */
/* 数值与文本检查                                                      */
/* ------------------------------------------------------------------ */

export function numbersIn(text) {
  return [...String(text || '')
    .replace(/\d{4}-\d{2}-\d{2}/g, ' ')
    .replace(/\d{1,2}:\d{2}/g, ' ')
    .replace(/\d{1,2}\s*[点时]/g, ' ')
    .matchAll(/\d+(?:\.\d+)?/g)].map((m) => Number(m[0]));
}

export function weatherNumbers(text) {
  const out = [];
  const re = /(\d+(?:\.\d+)?)\s*(?:[–\-~至到]\s*(\d+(?:\.\d+)?))?\s*(℃|°C|度|%|％|级)/g;
  const s = String(text || '');
  let m;
  while ((m = re.exec(s))) {
    out.push(Number(m[1]));
    if (m[2] !== undefined) out.push(Number(m[2]));
  }
  return out;
}

function collectNumbers(value, out) {
  if (typeof value === 'number') out.add(value);
  else if (Array.isArray(value)) value.forEach((v) => collectNumbers(v, out));
  else if (value && typeof value === 'object') Object.values(value).forEach((v) => collectNumbers(v, out));
}

function allowedNumbers(payloads, title, note, place) {
  const out = new Set();
  payloads.forEach((p) => {
    collectNumbers(p, out);
    String((p && p.daily && p.daily.wind_scale) || '')
      .split(/\D+/)
      .filter(Boolean)
      .forEach((n) => out.add(Number(n)));
    const lo = p && p.daily ? p.daily.temp_min_c : null;
    const hi = p && p.daily ? p.daily.temp_max_c : null;
    if (typeof lo === 'number' && typeof hi === 'number') out.add(Math.abs(hi - lo));
  });
  numbersIn(String(title || '') + ' ' + String(note || '') + ' ' + String(place || '')).forEach((n) => out.add(n));
  return out;
}

function formatProblems(text) {
  const t = String(text || '');
  const issues = [];
  if (!t.trim()) issues.push('empty');
  if (/```/.test(t)) issues.push('code_fence');
  if (/^\s*[{[]/.test(t)) issues.push('json');
  if (/\[\s*get_weather\s*\(/.test(t)) issues.push('text_protocol');
  return issues;
}

/**
 * 正文里出现的明确日期必须等于权威日期；contextDates 用于允许
 * “只能查到今天起三天”这类范围说明（如 2026-12-16）。
 */
export function wrongDatesIn(text, resolvedDate, contextDates = []) {
  const s = String(text || '');
  const allowed = new Set([resolvedDate].concat(contextDates).filter(Boolean));
  const allowedMd = new Set(Array.from(allowed).map((d) => String(d).slice(5)));
  const bad = [];
  const reIso = /\d{4}-\d{2}-\d{2}/g;
  let m;
  while ((m = reIso.exec(s))) {
    if (!allowed.has(m[0])) bad.push(m[0]);
  }
  const reMd = /(\d{1,2})月(\d{1,2})[日号]/g;
  while ((m = reMd.exec(s))) {
    const mmdd = String(m[1]).padStart(2, '0') + '-' + String(m[2]).padStart(2, '0');
    if (!allowedMd.has(mmdd)) bad.push(m[0]);
  }
  return bad;
}

/** 原文说的是今天/没有日期时，正文不允许出现其他明确日期（“今晚=次日”回归） */
function strictDateContext(resolver) {
  if (!resolver) return false;
  if (resolver.dateSource === 'default') return true;
  return resolver.resolved_date === resolver.today &&
    /(今天|今晚|今儿|今日)/.test(String(resolver.raw_expression || ''));
}

function claimsQueried(text) {
  return /(已为您查询|已查询|我已查|查到.*天气)/.test(String(text || '')) &&
    !/(没|未|无法|不能)(有|能)?查到/.test(String(text || ''));
}

/* ------------------------------------------------------------------ */
/* 校验                                                                */
/* ------------------------------------------------------------------ */

function fail(degraded, extra) {
  return Object.assign({
    ok: false,
    errorCode: '',
    degraded,
    schemaValid: degraded !== 'schema_invalid',
    adviceText: '',
    riskFlags: [],
    timeGuard: [],
    dateGuard: []
  }, extra || {});
}

/**
 * @returns {{ok:boolean, errorCode:string, degraded:string, adviceText:string, riskFlags:string[], timeGuard:string[], dateGuard:string[]}}
 * ok=false 且 errorCode='NO_WEATHER_DATA' 时按幻觉错误处理（与 P0 一致）；
 * ok=false 且 degraded 非空时用确定性模板降级。
 */
export function validateAdvice({ json, resolver, plan, payloads, title, note, place } = {}) {
  const risk = new Set();
  const timeGuard = [];
  const dateGuard = [];
  const allowedSlots = new Set();
  payloads.forEach((p) => {
    ((p && p.hourly) || []).forEach((h) => {
      if (h && h.time) allowedSlots.add(String(h.time));
    });
  });

  if (!json || typeof json !== 'object') return fail('schema_invalid');
  if (json.schema_version !== SCHEMA_VERSION) return fail('schema_invalid');
  if (typeof json.need_weather !== 'boolean') return fail('schema_invalid');
  if (typeof json.advice_text !== 'string') return fail('schema_invalid');
  if (typeof json.confidence !== 'number' || json.confidence < 0 || json.confidence > 1) {
    return fail('schema_invalid');
  }
  if (!json.date_resolution || typeof json.date_resolution !== 'object') return fail('schema_invalid');

  const resolved = resolver && resolver.resolved_date;
  if (!resolved) return fail('date_mismatch');
  if (json.date !== resolved || json.date_resolution.resolved_date !== resolved) {
    return fail('date_mismatch');
  }
  if (json.date_resolution.ambiguous === true) return fail('date_mismatch');

  // 有天气数据时，户外必须声明用了天气；没有数据时 false 表示“这次没用天气”，不算错
  if (plan.mode === 'outdoor' && json.need_weather !== true && payloads.length > 0) {
    return fail('need_weather_mismatch');
  }
  if (plan.mode === 'indoor' && json.need_weather !== false) return fail('need_weather_mismatch');

  let text = String(json.advice_text || '').trim();
  const fmt = formatProblems(text);
  if (fmt.length) return fail('format_invalid');

  if (Array.isArray(json.risk_flags)) {
    json.risk_flags.forEach((f) => {
      if (RISK_FLAGS.indexOf(f) >= 0) risk.add(f);
    });
  }

  if (Array.isArray(json.time_slots_used)) {
    json.time_slots_used.forEach((slot) => {
      if (!allowedSlots.has(String(slot))) {
        risk.add('time_not_in_slots');
      }
    });
  } else {
    return fail('schema_invalid');
  }

  // 没查过工具却写天气数值/“已查询”：与 P0 一致，按幻觉拦下
  const allowed = allowedNumbers(payloads, title, note, place);
  if (!payloads.length) {
    if (weatherNumbers(text).length > 0 || claimsQueried(text)) {
      return {
        ok: false,
        errorCode: 'NO_WEATHER_DATA',
        degraded: '',
        schemaValid: true,
        adviceText: '',
        riskFlags: Array.from(risk),
        timeGuard,
        dateGuard
      };
    }
  } else {
    const unsupported = weatherNumbers(text).filter((n) => !allowed.has(n));
    if (unsupported.length) {
      return {
        ok: false,
        errorCode: 'NO_WEATHER_DATA',
        degraded: '',
        schemaValid: true,
        adviceText: '',
        riskFlags: Array.from(risk),
        timeGuard,
        dateGuard
      };
    }
  }

  const contextDates = strictDateContext(resolver)
    ? []
    : [resolver.today, addDays(resolver.today, 1), addDays(resolver.today, 2)];
  const badDates = wrongDatesIn(text, resolved, contextDates);
  if (badDates.length) {
    dateGuard.push(...badDates);
    return fail('date_mismatch', { riskFlags: Array.from(risk), timeGuard, dateGuard });
  }

  let degraded = '';
  if (payloads.length) {
    const allowForText = new Set(allowedSlots);
    timesIn(String(title || '') + ' ' + String(note || '') + ' ' + String(place || '')).forEach((t) => allowForText.add(t));
    const guarded = sanitizeTimes(text, allowForText);
    if (guarded.replaced.length) {
      timeGuard.push(...guarded.replaced);
      risk.add('time_not_in_slots');
      degraded = 'time_slot_oob';
      text = guarded.content.trim();
      if (formatProblems(text).length) {
        return fail('time_slot_oob', { riskFlags: Array.from(risk), timeGuard, dateGuard });
      }
    }
  }

  return {
    ok: true,
    errorCode: '',
    degraded,
    schemaValid: true,
    adviceText: text,
    riskFlags: Array.from(risk),
    timeGuard,
    dateGuard
  };
}

/* ------------------------------------------------------------------ */
/* 渲染与确定性降级                                                    */
/* ------------------------------------------------------------------ */

export function dateAnchor(resolver) {
  const date = resolver.resolved_date || resolver.today;
  const wd = weekdayCn(date);
  let label;
  if (resolver.dateSource === 'todo') label = '按待办日期';
  else if (resolver.dateSource === 'default') label = '按今天';
  else label = resolver.raw_expression || '按今天';
  return '**' + label + '（' + date + ' ' + wd + '）**';
}

export function renderAdvice({ tone, resolver, adviceText } = {}) {
  const anchor = dateAnchor(resolver);
  const body = String(adviceText || '').trim();
  if (!body) return '';
  return (tone === 'B' ? anchor + '，' : anchor + '：') + body;
}

function weatherSummary(payload) {
  const d = (payload && payload.daily) || {};
  const day = d.condition_day || '';
  const night = d.condition_night || '';
  const cond = day && night && day !== night ? day + '转' + night : day || night;
  const lo = d.temp_min_c;
  const hi = d.temp_max_c;
  const temp = typeof lo === 'number' && typeof hi === 'number' ? lo + '–' + hi + '℃' : '';
  const precip = typeof (payload && payload.precip_prob) === 'number' ? '降水概率 ' + payload.precip_prob + '%' : '';
  return [cond, temp, precip].filter(Boolean).join('，');
}

export function safeFallback({ resolver, plan, payloads, title, code } = {}) {
  const anchor = dateAnchor(resolver);
  const first = payloads && payloads.length ? payloads[0] : null;
  if (plan.mode === 'outdoor') {
    const summary = first ? weatherSummary(first) : '';
    if (summary) {
      return anchor + '：' + summary + '。先按原计划准备，出门前再看一眼实时天气。';
    }
    if (code === 'tool_error') {
      return anchor + '：暂时拿不到天气数据；按原计划准备，出门前再看实时天气。';
    }
    return anchor + '：这天的天气超出可查范围；按原计划准备，出门前再看实时天气。';
  }
  return anchor + '：先按原计划安排「' + String(title || '这件事') + '」，把最关键的一步先做完。';
}

export function clarifyText({ resolver, payloads, tone } = {}) {
  const candidates = resolver.candidates || [];
  const labels = candidates.map((d) => weekdayCn(d) + '（' + d + '）').join('还是');
  let text = (tone === 'B' ? '先确认一下：' : '') +
    '你说的「' + resolver.raw_expression + '」具体是哪天？是' + labels + '？确认后我再按天气给安排。';
  if (payloads && payloads.length) {
    text += '\n' + payloads
      .map((p) => p.date + '（' + weekdayCn(p.date) + '）：' + weatherSummary(p))
      .join('；') + '。';
  }
  return text;
}
