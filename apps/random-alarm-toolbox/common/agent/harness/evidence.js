/**
 * 待办建议 harness · 证据层
 * ------------------------------------------------------------------
 * 把日期、地点、天气等上游数据归一成 facts + gaps：
 *   - 每条 fact 带 id / value / source，能带单位的带 unit、能带日期的带 validFor；
 *   - 缺失也显式记为 gap，不让模型从「字段是 null」去猜；
 *   - 模型只读 evidence，不负责获取信息，也不得编造 facts 之外的任何事实。
 *
 * 纯函数、无 Node API，App（uni-app）与 tests 共用。
 */

const BLOCKING_UNKNOWNS = ['out_of_range', 'tool_error', 'no_hourly', 'no_slot_for_period'];

const PERIOD_RANGES = {
  morning: [5, 12],
  noon: [11, 14],
  afternoon: [12, 18],
  evening: [18, 24]
};

const PERIOD_LABELS = {
  morning: '上午',
  noon: '中午',
  afternoon: '下午',
  evening: '晚上',
  daytime_unspecified: '白天',
  unspecified: '全天'
};

function isNum(v) {
  return typeof v === 'number' && Number.isFinite(v);
}

function isText(v) {
  return typeof v === 'string' && v.trim() !== '';
}

function pad2(n) {
  return String(n).padStart(2, '0');
}

function normalizeSlot(slot) {
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(slot === undefined || slot === null ? '' : slot).trim());
  if (!m) return '';
  const h = Number(m[1]);
  const min = Number(m[2]);
  if (h > 23 || min > 59) return '';
  return pad2(h) + ':' + pad2(min);
}

function slotMinutes(slot) {
  return Number(slot.slice(0, 2)) * 60 + Number(slot.slice(3, 5));
}

export function periodLabel(period) {
  const p = String(period || 'unspecified');
  if (PERIOD_LABELS[p]) return PERIOD_LABELS[p];
  return p;
}

/** 某一 half-day / 时刻能覆盖哪些已存在的 hourly 时刻 */
export function slotsForPeriod(slots, period) {
  const all = Array.from(new Set((slots || []).map(normalizeSlot).filter(Boolean)))
    .sort((a, b) => slotMinutes(a) - slotMinutes(b));
  const p = String(period || 'unspecified');
  if (!p || p === 'unspecified' || p === 'daytime_unspecified') return all;
  if (PERIOD_RANGES[p]) {
    const lo = PERIOD_RANGES[p][0];
    const hi = PERIOD_RANGES[p][1];
    return all.filter((s) => {
      const h = Number(s.slice(0, 2));
      return h >= lo && h < hi;
    });
  }
  const exact = normalizeSlot(p);
  if (exact) return all.filter((s) => s === exact);
  return all;
}

function addGap(gaps, id, reason) {
  if (!gaps.some((g) => g.id === id && g.reason === reason)) gaps.push({ id, reason });
}

function addFact(facts, id, value, opts = {}) {
  if (value === undefined || value === null) return;
  if (typeof value === 'string' && value.trim() === '') return;
  if (typeof value === 'number' && !Number.isFinite(value)) return;
  const fact = { id, value, source: opts.source || 'weather' };
  if (opts.unit) fact.unit = opts.unit;
  if (opts.validFor) fact.validFor = opts.validFor;
  facts.push(fact);
}

/**
 * @param {object} ctx
 * @param {object} ctx.resolver  resolveTodoDate 的返回值（含 resolved_date / resolved_period）
 * @param {object} ctx.plan      classifyTodo 的返回值（含 mode / need）
 * @param {object[]} ctx.payloads 工具网关的成功天气 payload
 * @param {string} [ctx.place]   用户填写/选中的地点
 * @param {boolean} [ctx.toolError]  户外待办查天气失败
 * @param {boolean} [ctx.outOfRange] 待办日期超出可查三天
 * @returns {object} evidence
 */
export function buildEvidence({
  resolver = {},
  plan = {},
  payloads = [],
  place = '',
  toolError = false,
  outOfRange = false
} = {}) {
  const facts = [];
  const gaps = [];
  const resolvedDate = resolver.resolved_date || '';
  const today = resolver.today || '';
  const period = String(resolver.resolved_period || 'unspecified');
  const mode = plan.mode || 'unknown';
  const need = plan.need || 'daily';
  const okPayloads = (payloads || []).filter((p) => p && p !== null && p.ok !== false);

  // ---- 系统事实：日期 / 地点 ----
  if (resolvedDate) addFact(facts, 'date.resolved', resolvedDate, { source: 'date-resolver', validFor: resolvedDate });
  if (today) addFact(facts, 'date.today', today, { source: 'date-resolver' });
  if (isText(place)) addFact(facts, 'place.name', String(place).trim(), { source: 'user' });

  // ---- 天气事实 ----
  let allowedSlots = [];
  for (const p of okPayloads) {
    const date = String(p.date || resolvedDate || '');
    const prefix = 'weather.' + date;
    const validFor = date || undefined;

    if (p.daily && typeof p.daily === 'object') {
      for (const key of ['condition_day', 'condition_night', 'wind_dir']) {
        if (isText(p.daily[key])) addFact(facts, `${prefix}.daily.${key}`, p.daily[key], { source: 'weather', validFor });
      }
      if (isText(p.daily.wind_scale)) {
        addFact(facts, `${prefix}.daily.wind_scale`, String(p.daily.wind_scale), { source: 'weather', unit: '级', validFor });
      }
      if (isNum(p.daily.temp_min_c)) addFact(facts, `${prefix}.daily.temp_min_c`, p.daily.temp_min_c, { source: 'weather', unit: '℃', validFor });
      if (isNum(p.daily.temp_max_c)) addFact(facts, `${prefix}.daily.temp_max_c`, p.daily.temp_max_c, { source: 'weather', unit: '℃', validFor });
    } else {
      addGap(gaps, `${prefix}.daily`, 'missing');
    }

    if (isNum(p.precip_prob)) addFact(facts, `${prefix}.precip_prob`, p.precip_prob, { source: 'weather', unit: '%', validFor });

    if (p.now && typeof p.now === 'object') {
      if (isNum(p.now.temp_c)) addFact(facts, `${prefix}.now.temp_c`, p.now.temp_c, { source: 'weather', unit: '℃', validFor });
      if (isNum(p.now.humidity)) addFact(facts, `${prefix}.now.humidity`, p.now.humidity, { source: 'weather', unit: '%', validFor });
      if (isText(p.now.condition)) addFact(facts, `${prefix}.now.condition`, p.now.condition, { source: 'weather', validFor });
    }

    if (Array.isArray(p.hourly)) {
      for (const h of p.hourly) {
        const slot = normalizeSlot(h && h.time);
        if (!slot) continue;
        const hp = `${prefix}.hourly.${slot}`;
        if (isNum(h.temp_c)) addFact(facts, `${hp}.temp_c`, h.temp_c, { source: 'weather', unit: '℃', validFor });
        if (isNum(h.humidity)) addFact(facts, `${hp}.humidity`, h.humidity, { source: 'weather', unit: '%', validFor });
        if (isNum(h.precip_prob)) addFact(facts, `${hp}.precip_prob`, h.precip_prob, { source: 'weather', unit: '%', validFor });
        if (isText(h.condition)) addFact(facts, `${hp}.condition`, h.condition, { source: 'weather', validFor });
      }
    }

    const declared = Array.isArray(p.time_slots)
      ? p.time_slots
      : (Array.isArray(p.hourly) ? p.hourly.map((h) => h && h.time) : []);
    declared.forEach((s) => {
      const n = normalizeSlot(s);
      if (n) allowedSlots.push(n);
    });

    for (const m of Array.isArray(p.missing) ? p.missing : []) {
      if (isText(m)) addGap(gaps, `${prefix}.${m}`, 'missing');
    }
  }

  allowedSlots = Array.from(new Set(allowedSlots)).sort((a, b) => slotMinutes(a) - slotMinutes(b));

  const periodSpecific = !['', 'unspecified', 'daytime_unspecified'].includes(period);
  const isHourly = mode === 'outdoor' && need === 'hourly';
  const focusSlotsAllowed = isHourly ? slotsForPeriod(allowedSlots, period) : [];

  // ---- 数据缺口（由代码判断，模型只负责原样列出）----
  const requiredUnknowns = [];
  if (mode === 'outdoor') {
    if (outOfRange) {
      requiredUnknowns.push('out_of_range');
      addGap(gaps, 'weather', 'out_of_range');
    } else if (toolError) {
      requiredUnknowns.push('tool_error');
      addGap(gaps, 'weather', 'tool_error');
    } else {
      if (isHourly && allowedSlots.length === 0) {
        requiredUnknowns.push('no_hourly');
        addGap(gaps, 'weather.hourly', 'no_hourly');
      } else if (isHourly && periodSpecific && focusSlotsAllowed.length === 0) {
        requiredUnknowns.push('no_slot_for_period');
        addGap(gaps, `weather.hourly.${period}`, 'no_slot_for_period');
      }
      const hasPrecip = facts.some((f) => f.id.endsWith('.precip_prob') && isNum(f.value));
      if (!hasPrecip) {
        requiredUnknowns.push('no_precip_prob');
        addGap(gaps, 'weather.precip_prob', 'no_precip_prob');
      }
    }
  }

  const verdictMustBeUnknown = requiredUnknowns.some((r) => BLOCKING_UNKNOWNS.indexOf(r) >= 0);

  let dataStatus = 'no_weather_needed';
  if (mode === 'outdoor') {
    if (outOfRange) dataStatus = 'out_of_range';
    else if (toolError) dataStatus = 'tool_error';
    else if (!okPayloads.length) dataStatus = 'missing';
    else if (requiredUnknowns.some((r) => BLOCKING_UNKNOWNS.indexOf(r) >= 0)) dataStatus = 'missing';
    else dataStatus = 'ok';
  }

  return {
    date: resolvedDate,
    today,
    period,
    periodLabel: periodLabel(period),
    mode,
    need,
    city: plan.city || '',
    place: isText(place) ? String(place).trim() : '',
    facts,
    gaps,
    allowedSlots,
    focusSlotsAllowed,
    requiredUnknowns,
    verdictMustBeUnknown,
    dataStatus
  };
}

/** 给模型看的 evidence 文本：只列 facts / gaps / 允许项，不让模型猜 */
export function buildEvidencePrompt(evidence) {
  const lines = [];
  lines.push('系统证据 Evidence（只能引用 facts 的 id；facts 里没有的事实、数值、日期、时刻一律不得使用）：');
  lines.push('date: ' + (evidence.date || '(无)') + ' | mode: ' + evidence.mode + ' | need: ' + evidence.need + ' | period: ' + evidence.period);
  lines.push('focus_slots_allowed: ' + JSON.stringify(evidence.focusSlotsAllowed || []));
  lines.push('verdict_must_be_unknown: ' + (evidence.verdictMustBeUnknown ? 'true' : 'false'));
  lines.push('required_unknowns: ' + JSON.stringify(evidence.requiredUnknowns || []));
  lines.push('facts:');
  for (const f of evidence.facts || []) {
    let line = '- ' + f.id + ' = ' + JSON.stringify(f.value);
    if (f.unit) line += ' ' + f.unit;
    line += ' [source=' + f.source;
    if (f.validFor) line += ', validFor=' + f.validFor;
    line += ']';
    lines.push(line);
  }
  if ((evidence.gaps || []).length) {
    lines.push('gaps:');
    for (const g of evidence.gaps) lines.push('- ' + g.id + ': ' + g.reason);
  }
  return lines.join('\n');
}
