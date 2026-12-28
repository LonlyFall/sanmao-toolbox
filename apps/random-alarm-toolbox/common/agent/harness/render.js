/**
 * 待办建议 harness · 确定性渲染层
 * ------------------------------------------------------------------
 * 输入只有「已校验的决策」+ Evidence：
 *   - 所有数字、日期、时刻都从 fact 里取，代码插值，不由模型生成；
 *   - 无数据时只说无数据，不写「早上更干燥」这类定性断言；
 *   - 渲染结构与旧版 content 字符串兼容（**加粗**、换行分点），
 *     页面暂时不需要改；trace 里额外带 dataStatus / harnessNotes。
 */

import { dateAnchor, renderAdvice } from '../llm/advice.js';
import { DECISION_SCHEMA_VERSION } from './contract.js';
import { periodLabel } from './evidence.js';

function isNum(v) {
  return typeof v === 'number' && Number.isFinite(v);
}

function factList(evidence) {
  return Array.isArray(evidence && evidence.facts) ? evidence.facts : [];
}

function findValue(facts, suffix, opts = {}) {
  const f = facts.find((x) => {
    const id = String(x.id || '');
    if (!id.endsWith(suffix)) return false;
    if (opts.excludeHourly && id.indexOf('.hourly.') >= 0) return false;
    return true;
  });
  return f ? f.value : undefined;
}

function shortText(value, max) {
  const s = String(value === undefined || value === null ? '' : value);
  if (s.length <= max) return s;
  return s.slice(0, Math.max(0, max - 1)) + '…';
}

/** 当天概况：条件、温度区间、风向风力、当天降水概率。全部来自 facts */
export function dailySummary(evidence) {
  const facts = factList(evidence);
  const day = findValue(facts, '.daily.condition_day');
  const night = findValue(facts, '.daily.condition_night');
  let cond = '';
  if (day && night && day !== night) cond = String(day) + '转' + String(night);
  else cond = String(day || night || '');

  const lo = findValue(facts, '.daily.temp_min_c');
  const hi = findValue(facts, '.daily.temp_max_c');
  const windDir = findValue(facts, '.daily.wind_dir');
  const windScale = findValue(facts, '.daily.wind_scale');
  const precip = findValue(facts, '.precip_prob', { excludeHourly: true });

  const parts = [];
  if (cond) parts.push(cond);
  if (isNum(lo) && isNum(hi)) parts.push(lo + '–' + hi + '℃');
  else if (isNum(lo)) parts.push(lo + '℃');
  else if (isNum(hi)) parts.push(hi + '℃');
  if (windScale) parts.push((windDir ? String(windDir) + ' ' : '') + String(windScale) + ' 级');
  if (isNum(precip)) parts.push('降水概率 ' + precip + '%');
  return parts.join('，');
}

function slotFact(evidence, slot, field) {
  const suffix = '.hourly.' + slot + '.' + field;
  const f = factList(evidence).find((x) => String(x.id || '').endsWith(suffix));
  return f ? f.value : undefined;
}

/** 某个白名单时段的事实摘要 */
export function slotSummary(evidence, slot) {
  const temp = slotFact(evidence, slot, 'temp_c');
  const precip = slotFact(evidence, slot, 'precip_prob');
  let out = '**' + slot + '**';
  if (isNum(temp)) out += ' ' + temp + '℃';
  if (isNum(precip)) out += '、降水概率 ' + precip + '%';
  return out;
}

const VERDICT_PHRASES = {
  suitable: '**适合按原计划进行**',
  caution: '**可以按原计划进行**，但需留意以下提醒',
  unsuitable: '**不建议按原计划进行**'
};

const VERDICT_SHORT = {
  suitable: '适合按原计划进行',
  caution: '可以，留意风险',
  unsuitable: '不建议按原计划进行'
};

const RISK_PHRASES = {
  rain: '注意降雨',
  heat: '注意高温',
  cold: '注意保暖',
  wind: '注意大风',
  sun: '注意防晒'
};

const ACTION_PHRASES = {
  bring_umbrella: '建议带伞',
  wear_more: '注意添衣',
  change_time: '可考虑换个时段',
  avoid_outdoor: '尽量减少户外停留',
  prepare_indoors: '可准备室内备选方案'
};

const UNKNOWN_NOTES = {
  no_hourly: '这一天没有可用的逐小时数据，无法判断该时段是否适合。',
  no_precip_prob: '缺少降水概率数据，无法判断降雨情况。',
  out_of_range: '这天的天气超出可查范围，无法判断是否适合。',
  tool_error: '暂时拿不到天气数据，无法判断是否适合。'
};

function blockingFrom(unknowns) {
  return (unknowns || []).filter((r) =>
    r === 'out_of_range' || r === 'tool_error' || r === 'no_hourly' || r === 'no_slot_for_period');
}

function unknownSentences(evidence, decision, place) {
  const reasons = decision.unknowns || [];
  const blocking = blockingFrom(reasons);
  const out = [];
  if (blocking.indexOf('out_of_range') >= 0) out.push(UNKNOWN_NOTES.out_of_range);
  else if (blocking.indexOf('tool_error') >= 0) out.push(UNKNOWN_NOTES.tool_error);
  else if (blocking.indexOf('no_hourly') >= 0) out.push(UNKNOWN_NOTES.no_hourly);
  else if (blocking.indexOf('no_slot_for_period') >= 0) {
    const allowed = evidence.allowedSlots || [];
    const label = periodLabel(evidence.period);
    out.push((/^\d/.test(label) ? label + ' ' : label) + '没有可用的逐小时数据（可查时段：' + allowed.join('、') + '），无法判断该时段是否适合。');
  }
  if (reasons.indexOf('no_precip_prob') >= 0) out.push(UNKNOWN_NOTES.no_precip_prob);
  if (!out.length) out.push('暂时没有足够的数据来判断。');
  if (!(blocking.indexOf('out_of_range') >= 0 || blocking.indexOf('tool_error') >= 0)) {
    const daily = dailySummary(evidence);
    if (daily) out.push('当天' + daily + '。');
  }
  const actions = (decision.actions || []).filter((a) => a !== 'go_as_planned' && ACTION_PHRASES[a]);
  if (actions.length) out.push(actions.map((a) => ACTION_PHRASES[a]).join('，') + '。');
  out.push('先按原计划准备，出门前再看一眼实时天气。');
  if (place) out.push('地点：**' + place + '**。');
  return out;
}

function regularBody(evidence, decision, place) {
  const facts = factList(evidence);
  const focus = decision.focus_slots || [];
  const out = [];
  if (focus.length) {
    out.push(focus.map((s) => slotSummary(evidence, s)).join('；') + '。');
  } else {
    const daily = dailySummary(evidence);
    if (daily) out.push('当天' + daily + '。');
  }
  if (VERDICT_PHRASES[decision.verdict]) out.push(VERDICT_PHRASES[decision.verdict] + '。');
  const risks = (decision.risks || []).map((r) => RISK_PHRASES[r]).filter(Boolean);
  if (risks.length) out.push(risks.join('，') + '。');
  const actions = (decision.actions || []).filter((a) => a !== 'go_as_planned' && ACTION_PHRASES[a]);
  if (actions.length) out.push(actions.map((a) => ACTION_PHRASES[a]).join('，') + '。');
  if ((decision.unknowns || []).indexOf('no_precip_prob') >= 0) out.push(UNKNOWN_NOTES.no_precip_prob);
  if (place) out.push('地点：**' + place + '**。');
  return out.join('');
}

/** 室内 / 一般事项：同样展示当天天气，并按决策附带可执行的提醒 */
function indoorBody(evidence, decision, place, title) {
  const facts = factList(evidence);
  const out = [];
  out.push('先按原计划安排「' + String(title || '这件事') + '」，把最关键的一步先做完。');
  const daily = dailySummary(evidence);
  if (daily) out.push('当天' + daily + '。');
  else if (evidence.dataStatus === 'out_of_range') out.push(UNKNOWN_NOTES.out_of_range);
  else if (evidence.dataStatus === 'tool_error') out.push(UNKNOWN_NOTES.tool_error);
  else out.push('暂时拿不到天气数据，无法给出天气建议。');
  if (VERDICT_PHRASES[decision.verdict]) out.push(VERDICT_PHRASES[decision.verdict] + '。');
  const risks = (decision.risks || []).map((r) => RISK_PHRASES[r]).filter(Boolean);
  if (risks.length) out.push(risks.join('，') + '。');
  const actions = (decision.actions || []).filter((a) => a !== 'go_as_planned' && ACTION_PHRASES[a]);
  if (actions.length) out.push(actions.map((a) => ACTION_PHRASES[a]).join('，') + '。');
  if (daily && (decision.unknowns || []).indexOf('no_precip_prob') >= 0) out.push(UNKNOWN_NOTES.no_precip_prob);
  if (place) out.push('地点：**' + place + '**。');
  return out.join('');
}

function compactLines(evidence, decision, place, title) {
  const lines = [];
  if (evidence.mode !== 'outdoor') {
    lines.push('- 先按原计划安排「' + shortText(title, 12) + '」');
    lines.push('- 把最关键的一步先做完');
    const daily = dailySummary(evidence);
    if (daily) lines.push('- ' + daily);
    else if (evidence.dataStatus === 'out_of_range') lines.push('- 天气超出可查范围');
    else if (evidence.dataStatus === 'tool_error') lines.push('- 暂时拿不到天气数据');
    else lines.push('- 暂时拿不到天气数据');
    if (VERDICT_SHORT[decision.verdict]) lines.push('- ' + VERDICT_SHORT[decision.verdict]);
    const extras = (decision.risks || []).map((r) => RISK_PHRASES[r]).filter(Boolean)
      .concat((decision.actions || []).filter((a) => a !== 'go_as_planned' && ACTION_PHRASES[a]).map((a) => ACTION_PHRASES[a]));
    if (extras.length) lines.push('- ' + extras.join(' · '));
    if (daily && (decision.unknowns || []).indexOf('no_precip_prob') >= 0) lines.push('- 无降水概率数据');
    if (place) lines.push('- 地点：' + shortText(place, 14));
    return lines;
  }
  if (decision.verdict === 'unknown') {
    const reasons = decision.unknowns || [];
    if (reasons.indexOf('out_of_range') >= 0) lines.push('- 天气超出可查范围');
    else if (reasons.indexOf('tool_error') >= 0) lines.push('- 暂时拿不到天气数据');
    else if (reasons.indexOf('no_hourly') >= 0) lines.push('- 无逐小时数据');
    else if (reasons.indexOf('no_slot_for_period') >= 0) lines.push('- ' + periodLabel(evidence.period) + '无逐小时数据');
    if (reasons.indexOf('no_precip_prob') >= 0) lines.push('- 无降水概率数据');
    const daily = dailySummary(evidence);
    if (daily) lines.push('- ' + daily);
    lines.push('- 无法判断，先按原计划准备');
    if (place) lines.push('- 地点：' + shortText(place, 14));
    return lines;
  }
  const focus = decision.focus_slots || [];
  if (focus.length) {
    focus.forEach((s) => {
      const temp = slotFact(evidence, s, 'temp_c');
      const precip = slotFact(evidence, s, 'precip_prob');
      let line = '- ' + s;
      if (isNum(temp)) line += ' ' + temp + '℃';
      if (isNum(precip)) line += '·降水 ' + precip + '%';
      lines.push(line);
    });
  } else {
    const daily = dailySummary(evidence);
    if (daily) lines.push('- ' + daily);
  }
  lines.push('- ' + VERDICT_SHORT[decision.verdict]);
  const extras = (decision.risks || []).map((r) => RISK_PHRASES[r]).filter(Boolean)
    .concat((decision.actions || []).filter((a) => a !== 'go_as_planned' && ACTION_PHRASES[a]).map((a) => ACTION_PHRASES[a]));
  if (extras.length) lines.push('- ' + extras.join(' · '));
  if ((decision.unknowns || []).indexOf('no_precip_prob') >= 0) lines.push('- 无降水概率数据');
  if (place) lines.push('- 地点：' + shortText(place, 14));
  return lines;
}

/**
 * 渲染已校验的决策。返回 { content, dataStatus, notes, verdict }。
 * content 与旧版一致：**日期锚点** + 正文；前端 rich.js 仍可照常解析。
 */
export function renderDecision({ decision, evidence, resolver, tone, mode, title } = {}) {
  const compact = mode === 'compact';
  const place = evidence && evidence.place ? evidence.place : '';
  let body;
  if (evidence && evidence.mode === 'outdoor') {
    body = compact
      ? compactLines(evidence, decision, place, title).join('\n')
      : (decision.verdict === 'unknown'
        ? unknownSentences(evidence, decision, place).join('')
        : regularBody(evidence, decision, place));
  } else {
    if (compact) {
      body = compactLines(evidence, decision, place, title).join('\n');
    } else {
      body = indoorBody(evidence, decision, place, title);
    }
  }
  const content = renderAdvice({ tone, resolver, adviceText: body });
  const notes = [];
  if (evidence && (evidence.gaps || []).length) {
    (evidence.requiredUnknowns || []).forEach((r) => notes.push(r));
  }
  return {
    content,
    dataStatus: evidence ? evidence.dataStatus : 'missing',
    notes: Array.from(new Set(notes)),
    verdict: decision ? decision.verdict : ''
  };
}

/**
 * 模型输出不合法/拿不到模型时的确定性兜底决策。
 * 它只引用 facts、只给安全判断（caution 或 unknown），不编造任何事实。
 */
export function fallbackDecision(evidence) {
  const base = {
    schema_version: DECISION_SCHEMA_VERSION,
    verdict: 'suitable',
    focus_slots: [],
    evidence_ids: [],
    risks: [],
    actions: ['go_as_planned'],
    unknowns: Array.from(new Set((evidence && evidence.requiredUnknowns) || [])),
    confidence: 0.5
  };
  if (!evidence) return base;
  const weatherIds = (evidence.facts || [])
    .filter((f) => String(f.id || '').indexOf('weather.') === 0)
    .slice(0, 4)
    .map((f) => f.id);
  // 室内/一般事项也引用天气事实（没有天气数据时为空），其余保持稳定兜底。
  base.evidence_ids = weatherIds;
  if (evidence.mode !== 'outdoor') return base;
  if (evidence.verdictMustBeUnknown) {
    base.verdict = 'unknown';
    base.actions = [];
    base.evidence_ids = [];
    return base;
  }
  base.verdict = 'caution';
  if (evidence.need === 'hourly' && (evidence.focusSlotsAllowed || []).length) {
    base.focus_slots = [evidence.focusSlotsAllowed[0]];
  }
  return base;
}

export { dateAnchor };
