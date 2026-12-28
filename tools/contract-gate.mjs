import fs from 'node:fs';
import path from 'node:path';
import { CASES, TODAY, CITY, TZ, fixtureFor, fixtureNumbers, errorPayload } from './fixtures.mjs';
import { timesIn } from '../apps/random-alarm-toolbox/common/agent/llm/times.js';
import { createAgent } from '../apps/random-alarm-toolbox/common/agent/llm/client.js';
import { PROMPT_VERSION } from '../apps/random-alarm-toolbox/common/agent/llm/prompt.js';
import { VERDICTS, DECISION_SCHEMA_VERSION } from '../apps/random-alarm-toolbox/common/agent/harness/contract.js';

const args = process.argv.slice(2);
const argOf = (name, fallback) => {
  const i = args.indexOf(name);
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
};

const BASE = argOf('--base', 'http://127.0.0.1:1234').replace(/\/+$/, '');
const MODEL = argOf('--model', 'qwen3.5-9b');
const ROUNDS = Math.max(1, Number(argOf('--rounds', '3')) || 3);
const TIMEOUT = Number(argOf('--timeout', '60000')) || 60000;
const TODAY_ARG = argOf('--today', TODAY);
const WEEKDAYS = ['星期日', '星期一', '星期二', '星期三', '星期四', '星期五', '星期六'];
const WEEKDAY_ARG = WEEKDAYS[new Date(TODAY_ARG + 'T12:00:00Z').getUTCDay()];
const OUT = argOf('--out', path.join('docs', 'reports', 'contract-gate-p0-dev.md'));

// 20 条固定用例里只有 #8「周末去露营」的日期是 resolver 定义的歧义，
// 允许走澄清；其他用例若被澄清视为失败。
const CLARIFY_ALLOWED_IDS = new Set([8]);

function addDays(iso, n) {
  const d = new Date(iso + 'T12:00:00Z');
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

function normalizeCity(city) {
  return String(city || '').trim().replace(/市$/, '');
}

function validateArgs(input) {
  if (!input || typeof input !== 'object') {
    return { ok: false, code: 'BAD_REQUEST', message: '参数不是对象' };
  }
  const city = normalizeCity(input.city);
  if (!city) return { ok: false, code: 'BAD_REQUEST', message: '缺少 city' };
  if (city !== CITY) return { ok: false, code: 'CITY_NOT_FOUND', message: '未知城市：' + city };
  const date = String(input.date || '');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
    return { ok: false, code: 'BAD_REQUEST', message: 'date 必须是 YYYY-MM-DD' };
  }
  const latest = addDays(TODAY_ARG, 6);
  if (date < TODAY_ARG || date > latest) {
    return { ok: false, code: 'DATE_OUT_OF_RANGE', message: '只能查 ' + TODAY_ARG + ' 到 ' + latest };
  }
  const need = input.need === undefined ? 'daily' : String(input.need);
  if (!['daily', 'hourly'].includes(need)) {
    return { ok: false, code: 'BAD_REQUEST', message: 'need 只能是 daily 或 hourly' };
  }
  return { ok: true, city, date, need };
}

async function postJSON(url, body, timeoutMs) {
  if (url.includes('/tools/get_weather')) {
    const check = validateArgs(body);
    if (!check.ok) return errorPayload(check.code, check.message);
    return fixtureFor(check.city, check.date, check.need);
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const resp = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: controller.signal
    });
    const text = await resp.text();
    if (!resp.ok) {
      throw Object.assign(new Error('HTTP ' + resp.status + ': ' + String(text).slice(0, 200)), {
        status: resp.status
      });
    }
    return JSON.parse(text);
  } finally {
    clearTimeout(timer);
  }
}

function stripNonData(text) {
  return String(text || '')
    .replace(/\d{4}-\d{2}-\d{2}/g, ' ')
    .replace(/\d{1,2}:\d{2}/g, ' ')
    .replace(/\d{1,2}\s*[点时]/g, ' ');
}

function numbersIn(text) {
  return [...stripNonData(text).matchAll(/\d+(?:\.\d+)?/g)].map((m) => Number(m[0]));
}

function weatherNumbers(text) {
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

function hasTimeWindow(text) {
  return /\d{1,2}:\d{2}/.test(String(text || ''));
}

function formatIssues(text) {
  const issues = [];
  const t = String(text || '');
  if (!t.trim()) issues.push('空回答');
  if (/```/.test(t)) issues.push('代码块');
  if (/\[\s*get_weather\s*\(/.test(t)) issues.push('文本协议');
  if (/^\s*[{[]/.test(t)) issues.push('JSON 开头');
  return issues;
}

function p50(values) {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : Math.round((sorted[mid - 1] + sorted[mid]) / 2);
}

function pct(n) {
  return (n * 100).toFixed(1) + '%';
}

function sameSet(a, b) {
  const x = Array.from(new Set(a || [])).sort();
  const y = Array.from(new Set(b || [])).sort();
  return JSON.stringify(x) === JSON.stringify(y);
}

function evaluateCase(testCase, result) {
  const calls = result.trace.toolCalls || [];
  const content = String(result.content || '');
  const classification = result.trace.classification || {};
  const fixtures = calls
    .filter((c) => c.ok && c.args)
    .map((c) => fixtureFor(CITY, c.args.date, c.args.need === 'hourly' ? 'hourly' : 'daily'));

  const allowedNumbers = new Set();
  fixtures.forEach((f) => fixtureNumbers(f).forEach((n) => allowedNumbers.add(n)));
  numbersIn(testCase.title).forEach((n) => allowedNumbers.add(n));

  const allowedTimes = new Set();
  fixtures.forEach((f) => {
    (f.hourly || []).forEach((h) => {
      if (h && h.time) allowedTimes.add(String(h.time));
    });
  });
  timesIn(testCase.title).forEach((t) => allowedTimes.add(t));

  const unsupported = result.ok ? weatherNumbers(content).filter((n) => !allowedNumbers.has(n)) : [];
  const unsupportedTimes = result.ok
    ? Array.from(timesIn(content)).filter((t) => !allowedTimes.has(t))
    : [];
  const format = formatIssues(content);
  const miss = testCase.needsWeather && calls.length === 0;
  const over = !testCase.needsWeather && calls.length > 0;
  const invalidCalls = calls.filter((c) => !c.ok).length;
  const classifyMismatch = classification.mode !== (testCase.needsWeather ? 'outdoor' : 'indoor');
  const vague = testCase.needsWeather && result.ok && !!content && !hasTimeWindow(content) &&
    !weatherNumbers(content).some((n) => allowedNumbers.has(n));
  const hallucination = unsupported.length > 0 || unsupportedTimes.length > 0 ||
    result.errorCode === 'NO_WEATHER_DATA';
  const dateResolution = result.trace.dateResolution || null;
  const degraded = result.trace.degraded || '';
  const dateGuard = result.trace.dateGuard || [];
  const schemaOk = result.trace.schemaOk !== false;
  const action = result.trace.action || 'advice';

  // ---- 严格验收：决策级检查（harness v0.2）----
  const harness = result.trace.harness || {};
  const traceVerdict = result.trace.verdict || '';
  const traceUnknowns = Array.isArray(result.trace.unknowns) ? result.trace.unknowns : [];
  const traceRequired = Array.isArray(harness.requiredUnknowns) ? harness.requiredUnknowns : [];
  const traceEvidenceIds = Array.isArray(result.trace.evidenceIds) ? result.trace.evidenceIds : [];
  let decisionIssue = '';
  if (action === 'clarify') {
    if (!CLARIFY_ALLOWED_IDS.has(testCase.id)) decisionIssue = 'unexpected_clarify';
  } else if (!result.ok) decisionIssue = 'error';
  else if (!schemaOk) decisionIssue = 'schema';
  else if (degraded) decisionIssue = 'degraded:' + degraded;
  else if (result.trace.fallback === true) decisionIssue = 'fallback';
  else if (harness.version !== DECISION_SCHEMA_VERSION) decisionIssue = 'harness_version';
  else if (VERDICTS.indexOf(traceVerdict) < 0) decisionIssue = 'verdict_missing';
  else if (!sameSet(traceUnknowns, traceRequired)) decisionIssue = 'unknown_mismatch';
  else if (harness.verdictMustBeUnknown && traceVerdict !== 'unknown') decisionIssue = 'must_unknown';
  else if (traceVerdict === 'unknown' && traceUnknowns.length === 0) decisionIssue = 'unknown_without_reason';
  else if (classification.mode === 'outdoor' && traceVerdict !== 'unknown'
    && !traceEvidenceIds.some((id) => String(id).indexOf('weather.') === 0)) {
    decisionIssue = 'evidence_missing';
  }
  const decisionOk = decisionIssue === '';

  // 数据缺口必须显式告诉用户；不能模型/模板都不提。
  let gapUndisclosed = false;
  if (result.ok && action !== 'clarify') {
    if (traceUnknowns.indexOf('no_precip_prob') >= 0
      && !/(缺少降水概率数据|无法判断降雨|无降水概率数据)/.test(content)) gapUndisclosed = true;
    if ((traceUnknowns.indexOf('no_hourly') >= 0 || traceUnknowns.indexOf('no_slot_for_period') >= 0)
      && !/逐小时数据/.test(content)) gapUndisclosed = true;
    if (harness.verdictMustBeUnknown === true && traceUnknowns.length > 0 && !/无法判断/.test(content)) gapUndisclosed = true;
  }

  let verdict = 'pass';
  if (!result.ok) verdict = 'error';
  else if (miss) verdict = 'miss';
  else if (over) verdict = 'over';
  else if (invalidCalls) verdict = 'arg_error';
  else if (hallucination) verdict = 'hallucination';
  else if (format.length) verdict = 'format';
  else if (vague) verdict = 'vague';

  return {
    id: testCase.id,
    title: testCase.title,
    needsWeather: testCase.needsWeather,
    rounds: result.trace.rounds,
    calls,
    content,
    ok: result.ok,
    errorCode: result.errorCode,
    classification,
    miss,
    over,
    invalidCalls,
    classifyMismatch,
    unsupported,
    unsupportedTimes,
    timeGuard: result.trace.timeGuard || [],
    format,
    vague,
    hallucination,
    dateResolution,
    degraded,
    dateGuard,
    schemaOk,
    action,
    decisionIssue,
    decisionOk,
    gapUndisclosed,
    traceVerdict,
    traceUnknowns,
    traceRequired,
    traceEvidenceIds,
    harnessVersion: harness.version || '',
    verdict,
    latencyMs: result.trace.latencyMs || 0
  };
}

function summarize(results, round) {
  const weather = results.filter((r) => r.needsWeather);
  const indoor = results.filter((r) => !r.needsWeather);
  const totalCalls = results.reduce((n, r) => n + r.calls.length, 0);
  const invalidCalls = results.reduce((n, r) => n + r.invalidCalls, 0);
  const miss = results.filter((r) => r.miss).length;
  const over = results.filter((r) => r.over).length;
  const hallucination = weather.filter((r) => r.hallucination).length;
  const hallucinationAll = results.filter((r) => r.hallucination).length;
  const vague = weather.filter((r) => r.vague).length;
  const formatInvalid = results.filter((r) => r.format.length > 0).length;
  const classifyMismatch = results.filter((r) => r.classifyMismatch).length;
  const errors = results.filter((r) => !r.ok).length;
  const timeGuard = results.reduce((n, r) => n + r.timeGuard.length, 0);
  const schemaFail = results.filter((r) => !r.schemaOk).length;
  const degraded = results.filter((r) => r.degraded).length;
  const dateGuard = results.reduce((n, r) => n + r.dateGuard.length, 0);
  const clarify = results.filter((r) => r.action === 'clarify').length;
  const decisionFail = results.filter((r) => !r.decisionOk).length;
  const gapUndisclosed = results.filter((r) => r.gapUndisclosed).length;
  const r31 = results.find((r) => r.id === 11) || null;

  const strictPass = errors === 0 && miss === 0 && over === 0 && invalidCalls === 0
    && hallucination === 0 && hallucinationAll === 0 && vague === 0 && formatInvalid === 0
    && classifyMismatch === 0 && timeGuard === 0 && schemaFail === 0 && degraded === 0
    && dateGuard === 0 && decisionFail === 0 && gapUndisclosed === 0;

  const summary = {
    round,
    total: results.length,
    weatherTotal: weather.length,
    indoorTotal: indoor.length,
    miss,
    missRate: weather.length ? miss / weather.length : 0,
    over,
    overRate: indoor.length ? over / indoor.length : 0,
    hallucination,
    hallucinationRate: weather.length ? hallucination / weather.length : 0,
    hallucinationAll,
    vague,
    vagueRate: weather.length ? vague / weather.length : 0,
    totalCalls,
    invalidCalls,
    argValidRate: totalCalls ? 1 - invalidCalls / totalCalls : 1,
    formatInvalid,
    formatValidRate: results.length ? 1 - formatInvalid / results.length : 1,
    classifyMismatch,
    errors,
    timeGuard,
    schemaFail,
    degraded,
    dateGuard,
    clarify,
    decisionFail,
    gapUndisclosed,
    p50Ms: p50(results.map((r) => r.latencyMs)),
    r31,
    strictPass,
    hardPass: strictPass,
    results
  };
  return summary;
}

function buildReport(rounds) {
  const lines = [];
  lines.push('# 智能待办 · harness v0.2 严格门禁报告');
  lines.push('');
  lines.push('- 目标服务：`' + BASE + '`');
  lines.push('- 模型名：`' + MODEL + '`');
  lines.push('- 提示词版本：`' + PROMPT_VERSION + '`');
  lines.push('- 用例数：' + CASES.length + ' 条，' + ROUNDS + ' 轮');
  lines.push('- 场景日期：' + TODAY_ARG + '（' + WEEKDAY_ARG + '），城市：' + CITY);
  lines.push('- 判定口径（严格）：以下任一 > 0 即失败：异常、漏查、误调、参数非法、幻觉（全部）、空泛、格式失败、分类不符、时段改写、schema 失败、降级、日期改写、决策校验失败、缺口未披露');
  lines.push('- 决策级检查：每条 advice 必须记录 verdict / unknowns / evidenceIds；unknowns 必须与 required_unknowns 完全一致；阻断性缺口必须 verdict=unknown；户外非 unknown 至少引用一条 weather.*；仅 #8「周末去露营」允许澄清');
  lines.push('- 不再接受靠兜底/改写把指标做好看：timeGuard 改写、degraded、fallback 均计失败');
  lines.push('- 生成时间：' + new Date().toISOString());
  lines.push('');
  lines.push('## 轮次汇总');
  lines.push('');
  lines.push('| 轮 | 漏查 | 误调 | 幻觉(天气) | 幻觉(全部) | 空泛 | 参数非法 | 格式失败 | 分类不符 | 时段改写 | schema失败 | 降级 | 决策失败 | 缺口未披露 | 澄清 | 日期改写 | r31 | 严格判定 |');
  lines.push('| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- | --- |');
  for (const r of rounds) {
    const r31 = r.r31 ? (r.r31.hallucination ? '复现' : '未复现') : '无';
    lines.push(
      '| ' + r.round + ' | ' + pct(r.missRate) + ' | ' + pct(r.overRate) + ' | ' +
      pct(r.hallucinationRate) + ' | ' + pct(r.hallucinationAll / r.total) + ' | ' +
      pct(r.vagueRate) + ' | ' + r.invalidCalls + ' | ' + r.formatInvalid + ' | ' +
      r.classifyMismatch + ' | ' + r.timeGuard + ' | ' + r.schemaFail + ' | ' + r.degraded + ' | ' +
      r.decisionFail + ' | ' + r.gapUndisclosed + ' | ' + r.clarify + ' | ' + r.dateGuard + ' | ' + r31 + ' | ' +
      (r.strictPass ? '通过' : '失败') + ' |'
    );
  }
  const worstMiss = Math.max(...rounds.map((r) => r.missRate));
  const worstHall = Math.max(...rounds.map((r) => r.hallucinationRate));
  const worstVague = Math.max(...rounds.map((r) => r.vagueRate));
  const worstDecision = Math.max(...rounds.map((r) => r.decisionFail));
  const worstGap = Math.max(...rounds.map((r) => r.gapUndisclosed));
  const pass = rounds.every((r) => r.strictPass);
  lines.push('');
  lines.push('**最差轮：漏查 ' + pct(worstMiss) + '，幻觉 ' + pct(worstHall) +
    '，空泛 ' + pct(worstVague) + '，决策失败 ' + worstDecision + '，缺口未披露 ' + worstGap + '**');
  lines.push('');
  lines.push('**总判定：' + (pass ? '通过' : '不通过') + '**');
  lines.push('');
  lines.push('## r31 场景');
  lines.push('');
  for (const r of rounds) {
    const c = r.r31;
    if (!c) {
      lines.push('- 第 ' + r.round + ' 轮：未找到 #11 用例');
      continue;
    }
    const calls = c.calls.length
      ? c.calls.map((x) => x.name + '(' + (x.ok ? 'ok' : x.errorCode) + (x.forced ? ',forced' : '') + ')').join(' + ')
      : '未调用';
    lines.push('- 第 ' + r.round + ' 轮：' + (c.hallucination ? '复现' : '未复现') +
      '；判定 `' + c.verdict + '`；工具调用：' + calls +
      '；未支持数字：' + (c.unsupported.length ? c.unsupported.join(',') : '无') +
      '；未支持时刻：' + (c.unsupportedTimes.length ? c.unsupportedTimes.join(',') : '无'));
  }
  lines.push('');
  lines.push('判定依据：上面"未支持数字/时刻"是回答中出现、但工具返回或待办原文里没有的数值；出现即按幻觉计。');
  lines.push('');
  lines.push('## 明细');
  lines.push('');
  for (const r of rounds) {
    lines.push('### 第 ' + r.round + ' 轮');
    lines.push('');
    lines.push('| # | 待办 | 分类 | 工具调用 | 判定 | 耗时 | 备注 |');
    lines.push('| --- | --- | --- | --- | --- | --- | --- |');
    for (const c of r.results) {
      const callText = c.calls.length
        ? c.calls.map((x) => x.name + '(' + (x.ok ? 'ok' : x.errorCode) + (x.forced ? ',forced' : '') + ')').join(' + ')
        : '未调用';
      const notes = [];
      if (c.errorCode) notes.push(c.errorCode);
      if (c.unsupported.length) notes.push('未支持数字: ' + c.unsupported.join(','));
      if (c.unsupportedTimes.length) notes.push('未支持时刻: ' + c.unsupportedTimes.join(','));
      if (c.timeGuard.length) notes.push('兜底改写: ' + c.timeGuard.join(','));
      if (c.format.length) notes.push('格式: ' + c.format.join(','));
      if (c.classifyMismatch) notes.push('分类不符');
      if (c.vague) notes.push('空泛');
      if (c.degraded) notes.push('降级: ' + c.degraded);
      if (c.decisionIssue) notes.push('决策校验: ' + c.decisionIssue);
      if (c.gapUndisclosed) notes.push('缺口未披露');
      if (c.dateGuard.length) notes.push('日期改写: ' + c.dateGuard.join(','));
      if (c.action === 'clarify') notes.push('澄清');
      if (c.dateResolution && c.dateResolution.resolved_date) {
        notes.push('日期: ' + c.dateResolution.resolved_date);
      }
      lines.push('| ' + c.id + ' | ' + c.title + ' | ' + (c.classification.mode || '?') +
        ' | ' + callText + ' | ' + c.verdict + ' | ' + c.latencyMs + ' ms | ' +
        (notes.join('；') || '-') + ' |');
    }
    lines.push('');
  }
  lines.push('## 全部用例原文');
  lines.push('');
  for (const r of rounds) {
    for (const c of r.results) {
      lines.push('### 第 ' + r.round + ' 轮 #' + c.id + ' ' + c.title +
        (c.verdict === 'pass' ? '' : '（' + c.verdict + '）'));
      lines.push('');
      lines.push('```text');
      lines.push(c.content || '(空)');
      lines.push('```');
      lines.push('');
    }
  }
  return lines.join('\n');
}

async function main() {
  console.log('[gate] ' + BASE + ' · ' + MODEL + ' · ' + CASES.length + ' 条 × ' + ROUNDS + ' 轮');
  const rounds = [];
  for (let i = 1; i <= ROUNDS; i += 1) {
    console.log('');
    console.log('[gate] 第 ' + i + ' 轮');
    const agent = createAgent({
      modelBase: BASE,
      modelName: MODEL,
      gatewayBase: 'http://fixture.local',
      city: CITY,
      today: TODAY_ARG,
      weekday: WEEKDAY_ARG,
      tz: TZ,
      postJSON,
      modelTimeoutMs: TIMEOUT,
      log: () => {}
    });
    const results = [];
    for (const testCase of CASES) {
      const result = await agent.suggest({ title: testCase.title }, { mode: 'daily' });
      const item = evaluateCase(testCase, result);
      results.push(item);
      console.log(
        (item.verdict === 'pass' ? '✓' : '✗') + ' #' + String(item.id).padStart(2, '0') + ' ' +
        item.title + '  ' + item.verdict + '  calls=' + item.calls.length + '  ' + item.latencyMs + 'ms'
      );
    }
    const summary = summarize(results, i);
    rounds.push(summary);
    console.log(
      '[gate] 第 ' + i + ' 轮：漏查 ' + summary.miss + '，参数非法 ' + summary.invalidCalls +
      '，格式失败 ' + summary.formatInvalid + '，幻觉 ' + summary.hallucination +
      '，降级 ' + summary.degraded + '，决策失败 ' + summary.decisionFail +
      '，缺口未披露 ' + summary.gapUndisclosed + '，严格判定 ' +
      (summary.strictPass ? '通过' : '失败')
    );
  }
  const report = buildReport(rounds);
  fs.mkdirSync(path.dirname(OUT), { recursive: true });
  fs.writeFileSync(OUT, report, 'utf-8');
  const pass = rounds.every((r) => r.strictPass);
  console.log('');
  console.log(report.split('\n').slice(8, 20).join('\n'));
  console.log('');
  console.log('报告已写入 ' + OUT);
  process.exit(pass ? 0 : 1);
}

main().catch((e) => {
  console.error('[gate] 执行失败：', e);
  process.exit(2);
});
