/**
 * 待办建议 harness · 校验门禁
 * ------------------------------------------------------------------
 * 在 JSON schema 之外，再校验「语义」：
 *   1) evidence_ids 必须真的存在于 facts；
 *   2) focus_slots 必须在 focus_slots_allowed 里；
 *   3) unknowns 必须与 required_unknowns 完全一致；
 *   4) 无数据/聚焦时段缺点时必须 verdict=unknown；
 *   5) risks / actions 必须有对应事实支撑，且遵守阈值。
 *
 * 校验失败返回 ok:false + degraded 码，由 client 走确定性兜底；
 * 不再像旧的 timeGuard 那样悄悄改正文。
 */

import {
  DECISION_KEYS,
  DECISION_SCHEMA_VERSION,
  VERDICTS,
  RISKS,
  ACTIONS,
  UNKNOWN_REASONS
} from './contract.js';

function fail(degraded, extra = {}) {
  return Object.assign({
    ok: false,
    errorCode: '',
    degraded,
    schemaValid: degraded !== 'schema_invalid',
    decision: null,
    riskFlags: [],
    timeGuard: [],
    dateGuard: []
  }, extra);
}

function isNum(v) {
  return typeof v === 'number' && Number.isFinite(v);
}

function isStringArray(v) {
  return Array.isArray(v) && v.every((x) => typeof x === 'string');
}

function uniqueSorted(list) {
  return Array.from(new Set(list || [])).sort();
}

/**
 * 依据决策选中的时段/事实，算出哪些风险、行动有数据支撑。
 * 导出供测试与文档直接查看判定口径。
 */
export function decisionSupport(evidence, decision) {
  const facts = Array.isArray(evidence && evidence.facts) ? evidence.facts : [];
  const focus = new Set((decision && decision.focus_slots) || []);
  const hourlyPattern = /^weather\.[^.]+\.hourly\.(\d{2}:\d{2})\.(.+)$/;

  const hourlyValues = (field) => facts.filter((f) => {
    const m = hourlyPattern.exec(String(f.id || ''));
    return m && focus.has(m[1]) && m[2] === field && isNum(f.value);
  }).map((f) => f.value);

  const dailyValues = (suffix) => facts
    .filter((f) => String(f.id || '').endsWith('.daily.' + suffix) && isNum(f.value))
    .map((f) => f.value);

  const dailyPrecip = facts
    .filter((f) => String(f.id || '').endsWith('.precip_prob') && String(f.id || '').indexOf('.hourly.') < 0 && isNum(f.value))
    .map((f) => f.value);

  const hourlyTemps = hourlyValues('temp_c');
  const hourlyPrecip = hourlyValues('precip_prob');
  const temps = dailyValues('temp_min_c').concat(dailyValues('temp_max_c'), hourlyTemps);
  const maxTemp = temps.length ? Math.max.apply(null, temps) : null;
  const minTemp = temps.length ? Math.min.apply(null, temps) : null;
  const allPrecip = hourlyPrecip.concat(dailyPrecip);
  const maxPrecip = allPrecip.length ? Math.max.apply(null, allPrecip) : null;
  const winds = [];
  facts.forEach((f) => {
    if (!String(f.id || '').endsWith('.daily.wind_scale')) return;
    String(f.value || '').split(/\D+/).filter(Boolean).forEach((n) => winds.push(Number(n)));
  });
  const maxWind = winds.length ? Math.max.apply(null, winds) : null;

  const sun = facts.some((f) => String(f.id || '').endsWith('.daily.condition_day') && /晴/.test(String(f.value || '')));
  const hasWeather = facts.some((f) => String(f.id || '').indexOf('weather.') === 0);

  const risk = {
    rain: maxPrecip !== null && maxPrecip >= 30,
    heat: maxTemp !== null && maxTemp >= 30,
    cold: minTemp !== null && minTemp <= 10,
    wind: maxWind !== null && maxWind >= 5,
    sun
  };

  const action = {
    go_as_planned: true,
    bring_umbrella: risk.rain,
    wear_more: minTemp !== null && minTemp <= 18,
    change_time: Array.isArray(evidence && evidence.allowedSlots) && evidence.allowedSlots.length >= 2,
    avoid_outdoor: hasWeather,
    prepare_indoors: hasWeather
  };

  return { risk, action, scope: { maxTemp, minTemp, maxPrecip, maxWind, sun, hasWeather } };
}

/**
 * @param {object} args
 * @param {object} args.decision  模型输出的 todo-advice-v0.2 决策
 * @param {object} args.evidence  buildEvidence 的返回值
 * @param {object} [args.plan]    classifyTodo 的返回值（供兼容/诊断）
 * @returns {{ok:boolean,errorCode:string,degraded:string,schemaValid:boolean,decision:object|null,riskFlags:string[],timeGuard:string[],dateGuard:string[]}}
 */
export function validateDecision({ decision, evidence, plan } = {}) {
  if (!decision || typeof decision !== 'object' || Array.isArray(decision)) return fail('schema_invalid');
  if (!evidence || typeof evidence !== 'object') return fail('schema_invalid');

  const keys = Object.keys(decision);
  if (keys.some((k) => DECISION_KEYS.indexOf(k) < 0)) return fail('schema_invalid');
  for (const k of DECISION_KEYS) {
    if (!(k in decision)) return fail('schema_invalid');
  }
  if (decision.schema_version !== DECISION_SCHEMA_VERSION) return fail('schema_invalid');
  if (VERDICTS.indexOf(decision.verdict) < 0) return fail('schema_invalid');
  if (!isStringArray(decision.focus_slots) || decision.focus_slots.length > 2) return fail('schema_invalid');
  if (!isStringArray(decision.evidence_ids) || decision.evidence_ids.length > 8) return fail('schema_invalid');
  if (!isStringArray(decision.risks) || decision.risks.some((r) => RISKS.indexOf(r) < 0)) return fail('schema_invalid');
  if (!isStringArray(decision.actions) || decision.actions.some((a) => ACTIONS.indexOf(a) < 0)) return fail('schema_invalid');
  if (!isStringArray(decision.unknowns) || decision.unknowns.some((u) => UNKNOWN_REASONS.indexOf(u) < 0)) return fail('schema_invalid');
  if (!isNum(decision.confidence) || decision.confidence < 0 || decision.confidence > 1) return fail('schema_invalid');

  // 1) 证据引用必须真实存在
  const factIds = new Set((evidence.facts || []).map((f) => String(f.id)));
  for (const id of decision.evidence_ids) {
    if (!factIds.has(id)) return fail('evidence_invalid');
  }

  // 2) 聚焦时段只能是允许的白名单
  const allowedSlots = new Set(evidence.focusSlotsAllowed || []);
  for (const slot of decision.focus_slots) {
    if (!allowedSlots.has(slot)) return fail('slot_not_allowed');
  }

  // 3) unknowns 必须原样等于系统算出的 required_unknowns
  const expectedUnknowns = uniqueSorted(evidence.requiredUnknowns || []);
  const gotUnknowns = uniqueSorted(decision.unknowns || []);
  if (JSON.stringify(expectedUnknowns) !== JSON.stringify(gotUnknowns)) return fail('unknown_mismatch');

  // 4) 无数据/时段缺口：必须 unknown，且不得再给风险
  const verdict = decision.verdict;
  if (evidence.verdictMustBeUnknown && verdict !== 'unknown') return fail('verdict_inconsistent');
  if (verdict === 'unknown') {
    if (!decision.unknowns.length) return fail('verdict_inconsistent');
    if (decision.risks.length) return fail('verdict_inconsistent');
    if (decision.focus_slots.length) return fail('verdict_inconsistent');
  } else {
    // 室内外都会展示天气：只要 Evidence 里有天气事实，非 unknown 决策就必须引用至少一条。
    const hasWeatherFacts = (evidence.facts || []).some((f) => String(f.id || '').indexOf('weather.') === 0);
    if (hasWeatherFacts && !decision.evidence_ids.some((id) => id.indexOf('weather.') === 0)) {
      return fail('evidence_missing');
    }
    if (evidence.mode === 'outdoor' && evidence.need === 'hourly' && allowedSlots.size > 0 && decision.focus_slots.length === 0) {
      return fail('slot_required');
    }
  }

  // 5) risks / actions 必须有事实支撑（阈值见 decisionSupport）
  const support = decisionSupport(evidence, decision);
  for (const r of decision.risks) {
    if (!support.risk[r]) return fail('risk_unsupported');
  }
  for (const a of decision.actions) {
    if (!support.action[a]) return fail('action_unsupported');
  }

  const riskFlags = uniqueSorted(decision.risks.concat(decision.unknowns));
  return {
    ok: true,
    errorCode: '',
    degraded: '',
    schemaValid: true,
    decision,
    riskFlags,
    timeGuard: [],
    dateGuard: []
  };
}
