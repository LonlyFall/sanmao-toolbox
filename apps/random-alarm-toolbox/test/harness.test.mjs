/**
 * 模型侧 harness 单测（证据层 / 决策契约 / 校验门禁 / 确定性渲染 / client 接线）
 *   node test/harness.test.mjs
 */

import { resolveTodoDate } from '../common/agent/parse/date-resolver.js';
import { classifyTodo } from '../common/agent/parse/intent.js';
import {
  buildEvidence,
  buildEvidencePrompt,
  slotsForPeriod
} from '../common/agent/harness/evidence.js';
import {
  DECISION_SCHEMA_VERSION,
  DECISION_SCHEMA,
  VERDICTS,
  RISKS,
  ACTIONS,
  UNKNOWN_REASONS
} from '../common/agent/harness/contract.js';
import { validateDecision, decisionSupport } from '../common/agent/harness/validate.js';
import { renderDecision, fallbackDecision, dailySummary } from '../common/agent/harness/render.js';
import { PROMPT_VERSION } from '../common/agent/llm/prompt.js';
import { createAgent } from '../common/agent/llm/client.js';
import { fixtureFor } from '../../../tools/fixtures.mjs';

const TODAY = '2026-12-10';
const CITY = '广州';

let pass = 0;
let fail = 0;
function check(name, cond, detail) {
  if (cond) {
    pass += 1;
    console.log('PASS  ' + name);
  } else {
    fail += 1;
    console.log('FAIL  ' + name + (detail === undefined ? '' : '  -> ' + JSON.stringify(detail)));
  }
}

function make(title, group, extra = {}) {
  const plan = classifyTodo({ title, city: CITY, today: TODAY });
  const resolution = resolveTodoDate({ title, today: TODAY });
  const date = resolution.resolved_date;
  const payload = group ? fixtureFor(CITY, date, group) : null;
  const evidence = buildEvidence(Object.assign({
    resolver: resolution,
    plan,
    payloads: payload ? [payload] : []
  }, extra));
  return { title, plan, resolution, payload, evidence };
}

/* ---------------- 证据层 ---------------- */

console.log('\n[1] Evidence 归一');
const hourly = make('明天记得去跑步', 'hourly');
check('hourly：判定为 outdoor / need hourly', hourly.plan.mode === 'outdoor' && hourly.plan.need === 'hourly', hourly.plan);
check('hourly：时间槽白名单 [16:00, 18:00]', JSON.stringify(hourly.evidence.allowedSlots) === JSON.stringify(['16:00', '18:00']), hourly.evidence.allowedSlots);
check('hourly：period 未指定时可选全部白名单', JSON.stringify(hourly.evidence.focusSlotsAllowed) === JSON.stringify(['16:00', '18:00']), hourly.evidence.focusSlotsAllowed);
check('hourly：无 required_unknowns（数据完整）', hourly.evidence.requiredUnknowns.length === 0 && hourly.evidence.verdictMustBeUnknown === false, hourly.evidence.requiredUnknowns);
check('hourly：facts 带 id/value/unit/source/validFor', hourly.evidence.facts.some((f) => f.id === 'weather.2026-12-11.hourly.16:00.temp_c' && f.value === 21 && f.unit === '℃' && f.source === 'weather' && f.validFor === '2026-12-11'), hourly.evidence.facts.find((f) => f.id.indexOf('16:00.temp_c') >= 0));
check('hourly：日期事实由 resolver 提供', hourly.evidence.facts.some((f) => f.id === 'date.resolved' && f.value === '2026-12-11' && f.source === 'date-resolver'));

const daily = make('明天出门要不要带伞', 'daily');
check('daily：缺 precip_prob → no_precip_prob 但不必 unknown', daily.evidence.requiredUnknowns.indexOf('no_precip_prob') >= 0 && daily.evidence.verdictMustBeUnknown === false, daily.evidence.requiredUnknowns);
check('daily：没有 hourly 事实', !daily.evidence.facts.some((f) => f.id.indexOf('.hourly.') >= 0) && daily.evidence.allowedSlots.length === 0);
check('daily：仍保留当天概况 facts', daily.evidence.facts.some((f) => f.id.endsWith('.daily.temp_max_c') && f.value === 21) && daily.evidence.facts.some((f) => f.id.endsWith('.daily.condition_day') && f.value === '晴'));

check('slotsForPeriod：上午/08:00 无匹配', slotsForPeriod(['16:00', '18:00'], 'morning').length === 0 && slotsForPeriod(['16:00', '18:00'], '08:00').length === 0);
check('slotsForPeriod：下午→16:00，晚上→18:00', JSON.stringify(slotsForPeriod(['16:00', '18:00'], 'afternoon')) === JSON.stringify(['16:00']) && JSON.stringify(slotsForPeriod(['16:00', '18:00'], 'evening')) === JSON.stringify(['18:00']));

// #9 的核心场景：说明早上八点，但 hourly 只有 16:00 / 18:00
const morningRun = make('明天早上八点去跑步', 'hourly');
check('#9：period 08:00 无可用时间槽 → no_slot_for_period', morningRun.evidence.requiredUnknowns.indexOf('no_slot_for_period') >= 0, morningRun.evidence.requiredUnknowns);
check('#9：代码强制 verdict=unknown，focus 为空', morningRun.evidence.verdictMustBeUnknown === true && morningRun.evidence.focusSlotsAllowed.length === 0 && morningRun.evidence.dataStatus === 'missing');
const evidencePromptText = buildEvidencePrompt(morningRun.evidence);
check('Evidence 文本带 verdict_must_be_unknown 与 fact id', evidencePromptText.indexOf('verdict_must_be_unknown: true') >= 0 && evidencePromptText.indexOf('focus_slots_allowed: []') >= 0 && evidencePromptText.indexOf('weather.2026-12-11.hourly.16:00.temp_c') >= 0, evidencePromptText.slice(0, 200));

const toolErr = make('明天记得去跑步', null, { toolError: true });
check('工具失败：required_unknowns=[tool_error]、must unknown', JSON.stringify(toolErr.evidence.requiredUnknowns) === JSON.stringify(['tool_error']) && toolErr.evidence.verdictMustBeUnknown === true && toolErr.evidence.dataStatus === 'tool_error', toolErr.evidence.requiredUnknowns);
const outRange = make('明天记得去跑步', null, { outOfRange: true });
check('超出可查范围：required_unknowns=[out_of_range]', JSON.stringify(outRange.evidence.requiredUnknowns) === JSON.stringify(['out_of_range']) && outRange.evidence.verdictMustBeUnknown === true && outRange.evidence.dataStatus === 'out_of_range', outRange.evidence.requiredUnknowns);

/* ---------------- 输出规范 / 校验 ---------------- */

console.log('\n[2] 决策契约与校验');
check('契约版本 todo-advice-v0.2', DECISION_SCHEMA_VERSION === 'todo-advice-v0.2' && PROMPT_VERSION === '1.10.0');
check('schema 名称 + strict + 无 advice_text 字段', DECISION_SCHEMA.name === 'todo_advice_decision' && DECISION_SCHEMA.strict === true && !('advice_text' in DECISION_SCHEMA.schema.properties));
check('枚举与 prompt 对齐', VERDICTS.length === 4 && RISKS.length === 5 && ACTIONS.length === 6 && UNKNOWN_REASONS.length === 5);

function good(slot) {
  return {
    schema_version: DECISION_SCHEMA_VERSION,
    verdict: 'suitable',
    focus_slots: [slot],
    evidence_ids: ['weather.2026-12-11.hourly.' + slot + '.temp_c'],
    risks: [],
    actions: ['go_as_planned'],
    unknowns: [],
    confidence: 0.8
  };
}

const vGood = validateDecision({ decision: good('16:00'), evidence: hourly.evidence, plan: hourly.plan });
check('合法 hourly 决策通过', vGood.ok === true && vGood.degraded === '', vGood);

const withProse = Object.assign({}, good('16:00'), { advice_text: '早上更凉爽' });
check('夹带 advice_text → schema_invalid', validateDecision({ decision: withProse, evidence: hourly.evidence, plan: hourly.plan }).degraded === 'schema_invalid');

const badEvidenceId = Object.assign({}, good('16:00'), { evidence_ids: ['weather.2026-12-11.hourly.08:00.temp_c'] });
check('引用不存在的 fact → evidence_invalid', validateDecision({ decision: badEvidenceId, evidence: hourly.evidence, plan: hourly.plan }).degraded === 'evidence_invalid');

const badSlot = Object.assign({}, good('16:00'), { focus_slots: ['09:00'] });
check('focus_slots 越界 → slot_not_allowed', validateDecision({ decision: badSlot, evidence: hourly.evidence, plan: hourly.plan }).degraded === 'slot_not_allowed');

const noFocus = Object.assign({}, good('16:00'), { focus_slots: [] });
check('hourly 有可用槽却不选 → slot_required', validateDecision({ decision: noFocus, evidence: hourly.evidence, plan: hourly.plan }).degraded === 'slot_required');

const noWeatherEvidence = Object.assign({}, good('16:00'), { evidence_ids: ['date.resolved'] });
check('户外非 unknown 不引天气事实 → evidence_missing', validateDecision({ decision: noWeatherEvidence, evidence: hourly.evidence, plan: hourly.plan }).degraded === 'evidence_missing');

const rainRisk = Object.assign({}, good('16:00'), { verdict: 'caution', risks: ['rain'], actions: ['bring_umbrella'] });
check('降水 5–10% 却选 rain → risk_unsupported', validateDecision({ decision: rainRisk, evidence: hourly.evidence, plan: hourly.plan }).degraded === 'risk_unsupported');

const umbrella = Object.assign({}, good('16:00'), { actions: ['bring_umbrella'] });
check('无 rain 支撑却带伞 → action_unsupported', validateDecision({ decision: umbrella, evidence: hourly.evidence, plan: hourly.plan }).degraded === 'action_unsupported');

const fakeDaily = {
  schema_version: DECISION_SCHEMA_VERSION, verdict: 'suitable', focus_slots: [],
  evidence_ids: ['weather.2026-12-11.daily.temp_max_c'], risks: [], actions: ['go_as_planned'],
  unknowns: [], confidence: 0.8
};
const vDailyMissing = validateDecision({ decision: fakeDaily, evidence: daily.evidence, plan: daily.plan });
check('daily 漏列 no_precip_prob → unknown_mismatch', vDailyMissing.degraded === 'unknown_mismatch', vDailyMissing);
const goodDaily = Object.assign({}, fakeDaily, { unknowns: ['no_precip_prob'] });
check('daily 列出 no_precip_prob 后通过', validateDecision({ decision: goodDaily, evidence: daily.evidence, plan: daily.plan }).ok === true);

const morningGood = {
  schema_version: DECISION_SCHEMA_VERSION, verdict: 'suitable', focus_slots: [],
  evidence_ids: ['weather.2026-12-11.daily.temp_max_c'], risks: [], actions: ['go_as_planned'],
  unknowns: ['no_slot_for_period'], confidence: 0.8
};
check('#9 时段无数据却 verdict=suitable → verdict_inconsistent', validateDecision({ decision: morningGood, evidence: morningRun.evidence, plan: morningRun.plan }).degraded === 'verdict_inconsistent');

const supportHourly = decisionSupport(hourly.evidence, good('16:00'));
check('支撑口径：5–10% 不构成 rain；14℃ 最低温可 wear_more', supportHourly.risk.rain === false && supportHourly.action.wear_more === true && supportHourly.action.change_time === true, supportHourly);
check('判定文案不使用「早上更干燥」这类词', JSON.stringify(supportHourly).indexOf('干燥') < 0);

/* ---------------- 渲染 ---------------- */

console.log('\n[3] 确定性渲染');
const unknownDecision = fallbackDecision(morningRun.evidence);
check('兜底决策：morningRun → unknown', unknownDecision.verdict === 'unknown' && unknownDecision.unknowns.indexOf('no_slot_for_period') >= 0);
const morningRender = renderDecision({
  decision: unknownDecision, evidence: morningRun.evidence, resolver: morningRun.resolution,
  tone: 'A', mode: 'daily', title: morningRun.title
});
check('无数据文案明确说没有逐小时数据 + 可查时段', morningRender.content.indexOf('没有可用的逐小时数据') >= 0 && morningRender.content.indexOf('可查时段：16:00、18:00') >= 0, morningRender.content);
check('无数据文案不写「适合按原计划进行」', morningRender.content.indexOf('适合按原计划进行') < 0 && morningRender.content.indexOf('不建议按原计划进行') < 0, morningRender.content);
check('无数据文案仍复述当天事实（14–21℃）', morningRender.content.indexOf('14–21℃') >= 0);
check('无数据文案 dataStatus=missing', morningRender.dataStatus === 'missing', morningRender.dataStatus);

const hourlyDecision = Object.assign({}, good('16:00'), { verdict: 'suitable' });
const hourlyRender = renderDecision({
  decision: hourlyDecision, evidence: hourly.evidence, resolver: hourly.resolution,
  tone: 'A', mode: 'daily', title: hourly.title
});
check('有 hourly：渲染白名单时段与温度', hourlyRender.content.indexOf('16:00') >= 0 && hourlyRender.content.indexOf('21℃') >= 0 && hourlyRender.content.indexOf('适合按原计划进行') >= 0, hourlyRender.content);
check('有 hourly：dataStatus=ok', hourlyRender.dataStatus === 'ok');

const dailyDecision = Object.assign({}, goodDaily, { verdict: 'suitable' });
const dailyRender = renderDecision({
  decision: dailyDecision, evidence: daily.evidence, resolver: daily.resolution,
  tone: 'A', mode: 'daily', title: daily.title
});
check('daily：正文说缺少降水概率数据', dailyRender.content.indexOf('缺少降水概率数据') >= 0, dailyRender.content);
check('daily：正文只用当天概况（晴转多云、14–21℃）', dailyRender.content.indexOf('晴转多云') >= 0 && dailyRender.content.indexOf('14–21℃') >= 0, dailyRender.content);
check('daily：不出现未给出的小时刻/断言', !/\d{1,2}:\d{2}/.test(dailyRender.content.replace(/[\d-]+周日|\d{4}-\d{2}-\d{2}/g, '')), dailyRender.content);
check('dailySummary 只由 facts 组装', dailySummary(daily.evidence).indexOf('降水概率') < 0, dailySummary(daily.evidence));

const compactRender = renderDecision({
  decision: hourlyDecision, evidence: hourly.evidence, resolver: hourly.resolution,
  tone: 'A', mode: 'compact', title: hourly.title
});
check('简洁模式：换行分点，每行以「- 」开头', /\n- /.test(compactRender.content) && compactRender.content.indexOf('- 适合按原计划进行') >= 0, compactRender.content);

const indoor = make('写作业', 'daily', { place: '图书馆三楼' });
const indoorDecision = fallbackDecision(indoor.evidence);
const indoorRender = renderDecision({
  decision: indoorDecision, evidence: indoor.evidence, resolver: indoor.resolution,
  tone: 'A', mode: 'daily', title: indoor.title
});
check('室内：确定性文案包含标题与地点', indoorRender.content.indexOf('写作业') >= 0 && indoorRender.content.indexOf('图书馆三楼') >= 0, indoorRender.content);
check('室内：dataStatus=ok（天气已提供）', indoorRender.dataStatus === 'ok', indoorRender.dataStatus);
check('室内：正文展示当天天气', indoorRender.content.indexOf('14–21℃') >= 0 && indoorRender.content.indexOf('晴转多云') >= 0, indoorRender.content);
check('室内：兜底决策引用天气事实并通过校验', indoorDecision.evidence_ids.some((id) => id.indexOf('weather.') === 0), indoorDecision.evidence_ids);

const indoorToolErr = make('写作业', null, { toolError: true });
check('室内查天气失败：不强制 unknown，记录 tool_error', indoorToolErr.evidence.requiredUnknowns.indexOf('tool_error') >= 0 && indoorToolErr.evidence.verdictMustBeUnknown === false && indoorToolErr.evidence.dataStatus === 'tool_error', indoorToolErr.evidence);
const indoorErrRender = renderDecision({
  decision: fallbackDecision(indoorToolErr.evidence), evidence: indoorToolErr.evidence,
  resolver: indoorToolErr.resolution, tone: 'A', mode: 'daily', title: indoorToolErr.title
});
check('室内查天气失败：正文如实说明拿不到天气', indoorErrRender.content.indexOf('暂时拿不到天气数据') >= 0 && indoorErrRender.content.indexOf('写作业') >= 0, indoorErrRender.content);
const indoorCompact = renderDecision({
  decision: indoorDecision, evidence: indoor.evidence, resolver: indoor.resolution,
  tone: 'A', mode: 'compact', title: indoor.title
});
check('室内简洁模式也展示天气', indoorCompact.content.indexOf('14–21℃') >= 0 && /\n- /.test(indoorCompact.content), indoorCompact.content);

for (const [name, ctx] of [['hourly', hourly], ['daily', daily], ['morning', morningRun], ['toolError', toolErr], ['outOfRange', outRange], ['indoor', indoor]]) {
  const dec = fallbackDecision(ctx.evidence);
  const v = validateDecision({ decision: dec, evidence: ctx.evidence, plan: ctx.plan });
  check('兜底决策可过校验：' + name, v.ok === true, v.degraded);
}

/* ---------------- client 接线 ---------------- */

console.log('\n[4] client 接线');

function completion(content) {
  return { choices: [{ message: { role: 'assistant', content: JSON.stringify(content) } }] };
}

// 4.1 #9 场景：无 08:00 数据 → client 不叫模型，直接给确定性 unknown
{
  let modelCalls = 0;
  const agent = createAgent({
    modelBase: 'http://fake-model', gatewayBase: 'http://fake-gw', city: CITY,
    modelName: 'qwen-test', today: TODAY, weekday: '星期四', tone: 'A',
    postJSON: async (url) => {
      if (url.endsWith('/tools/get_weather')) return fixtureFor(CITY, '2026-12-11', 'hourly');
      modelCalls += 1;
      return completion(good('16:00'));
    }
  });
  const r = await agent.suggest({ title: '明天早上八点去跑步' }, { mode: 'daily' });
  check('#9 client：ok=true 且没有调用模型', r.ok === true && modelCalls === 0, { modelCalls, r });
  check('#9 client：trace.verdict=unknown / degraded 为空', r.trace.verdict === 'unknown' && r.trace.degraded === '' && r.trace.unknowns.indexOf('no_slot_for_period') >= 0, r.trace);
  check('#9 client：content 说明没有逐小时数据', r.content.indexOf('没有可用的逐小时数据') >= 0 && r.content.indexOf('适合按原计划进行') < 0, r.content);
  check('#9 client：仍记录 1 次工具调用', r.trace.toolCalls.length === 1 && r.trace.toolCalls[0].forced === true, r.trace.toolCalls);
}

// 4.2 合法决策：模型只收 todo-advice-v0.2 schema，系统消息里带 Evidence
{
  let capturedBody = null;
  const agent = createAgent({
    modelBase: 'http://fake-model', gatewayBase: 'http://fake-gw', city: CITY,
    modelName: 'qwen-test', today: TODAY, weekday: '星期四', tone: 'A',
    postJSON: async (url, body) => {
      if (url.endsWith('/tools/get_weather')) return fixtureFor(CITY, '2026-12-11', 'hourly');
      capturedBody = body;
      return completion(good('16:00'));
    }
  });
  const r = await agent.suggest({ title: '明天记得去跑步' }, { mode: 'daily' });
  check('client：请求 schema 为 todo_advice_decision', !!capturedBody && capturedBody.response_format.json_schema.name === 'todo_advice_decision', capturedBody && capturedBody.response_format && capturedBody.response_format.json_schema.name);
  check('client：系统消息带 Evidence 与 required_unknowns', !!capturedBody && capturedBody.messages[0].content.indexOf('系统证据 Evidence') >= 0 && capturedBody.messages[0].content.indexOf('required_unknowns: []') >= 0);
  check('client：合法决策渲染成功', r.ok === true && r.trace.verdict === 'suitable' && r.trace.degraded === '' && r.content.indexOf('16:00') >= 0, { trace: r.trace, content: r.content });
  check('client：trace 带 facts/gaps/evidenceIds', r.trace.harness && r.trace.harness.facts > 0 && Array.isArray(r.trace.evidenceIds), r.trace.harness);
}

// 4.3 校验失败 → 确定性兜底（不再展示风险断言）
{
  const badDecision = Object.assign({}, good('16:00'), { verdict: 'caution', risks: ['rain'], actions: ['bring_umbrella'] });
  const agent = createAgent({
    modelBase: 'http://fake-model', gatewayBase: 'http://fake-gw', city: CITY,
    modelName: 'qwen-test', today: TODAY, weekday: '星期四', tone: 'A',
    postJSON: async (url) => url.endsWith('/tools/get_weather')
      ? fixtureFor(CITY, '2026-12-11', 'hourly')
      : completion(badDecision)
  });
  const r = await agent.suggest({ title: '明天记得去跑步' }, { mode: 'daily' });
  check('client：无支撑风险被拦 → degraded=risk_unsupported', r.ok === true && r.trace.degraded === 'risk_unsupported' && r.trace.fallback === true, r.trace);
  check('client：兜底正文不出现「注意降雨 / 带伞」', r.content.indexOf('注意降雨') < 0 && r.content.indexOf('带伞') < 0, r.content);
  check('client：兜底仍使用真实事实（16:00 / 21℃）', r.content.indexOf('16:00') >= 0 && r.content.indexOf('21℃') >= 0, r.content);
}

// 4.4 模型返回旧版 v0.1（带 advice_text）→ schema_invalid 兜底
{
  const oldStyle = {
    schema_version: 'todo-advice-v0.1', need_weather: true, date: '2026-12-11', city: CITY,
    time_slots_used: ['16:00'], risk_flags: [], advice_text: '早上更凉爽', confidence: 0.9,
    date_resolution: { raw_expression: '明天', resolved_date: '2026-12-11', resolved_period: 'unspecified', is_relative: true, ambiguous: false }
  };
  const agent = createAgent({
    modelBase: 'http://fake-model', gatewayBase: 'http://fake-gw', city: CITY,
    modelName: 'qwen-test', today: TODAY, weekday: '星期四', tone: 'A',
    postJSON: async (url) => url.endsWith('/tools/get_weather')
      ? fixtureFor(CITY, '2026-12-11', 'hourly')
      : completion(oldStyle)
  });
  const r = await agent.suggest({ title: '明天记得去跑步' }, { mode: 'daily' });
  check('client：旧版自由文本响应 → schema_invalid 兜底', r.ok === true && r.trace.degraded === 'schema_invalid' && r.trace.fallback === true, r.trace);
  check('client：旧版自由文本内容不会进入正文', r.content.indexOf('早上更凉爽') < 0, r.content);
}

// 室内待办：同样预查天气并展示
{
  let capturedBody = null;
  let weatherCalls = 0;
  const indoorModelDecision = {
    schema_version: DECISION_SCHEMA_VERSION,
    verdict: 'suitable',
    focus_slots: [],
    evidence_ids: ['weather.2026-12-10.daily.condition_day'],
    risks: [],
    actions: ['go_as_planned'],
    unknowns: ['no_precip_prob'],
    confidence: 0.8
  };
  const agent = createAgent({
    modelBase: 'http://fake-model', gatewayBase: 'http://fake-gw', city: CITY,
    modelName: 'qwen-test', today: TODAY, weekday: '星期四', tone: 'A',
    postJSON: async (url, body) => {
      if (url.endsWith('/tools/get_weather')) {
        weatherCalls += 1;
        return fixtureFor(CITY, '2026-12-10', 'daily');
      }
      capturedBody = body;
      return completion(indoorModelDecision);
    }
  });
  const r = await agent.suggest({ title: '写作业' }, { mode: 'daily' });
  check('室内 client：预查天气 1 次', weatherCalls === 1 && r.trace.toolCalls.length === 1 && r.trace.toolCalls[0].name === 'get_weather', { weatherCalls, toolCalls: r.trace.toolCalls });
  check('室内 client：系统消息含室内天气事实', !!capturedBody && capturedBody.messages[0].content.indexOf('weather.2026-12-10.daily.condition_day') >= 0, capturedBody && capturedBody.messages[0].content.slice(-300));
  check('室内 client：正文含当天天气且校验通过', r.ok === true && r.trace.degraded === '' && r.content.indexOf('14–21℃') >= 0 && r.content.indexOf('写作业') >= 0, { trace: r.trace, content: r.content });
}

console.log('');
console.log(`PASS ${pass}   FAIL ${fail}`);
process.exit(fail ? 1 : 0);
