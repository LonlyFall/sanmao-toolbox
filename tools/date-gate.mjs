/**
 * #10 P1 日期专项门禁
 * ------------------------------------------------------------------
 * 读取日期专项集（默认 Shared/sanmao-issue10-p1/date-evalset-v0.1.1.jsonl），
 * 每条按 gold.reference_now 的日期跑一次 agent.suggest，比较代码 resolver：
 *   resolved_date / resolved_period / ambiguous 必须与 gold 一致。
 *
 * 同时记录：结构化输出是否合法、降级码、歧义澄清、模型填的日期是否一致。
 * 用法：
 *   node tools/date-gate.mjs --rounds 3 --out docs/reports/date-gate-p1-r1-r3.md
 */

import fs from 'node:fs';
import path from 'node:path';
import { fixtureFor, errorPayload } from './fixtures.mjs';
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
const SHARED_DIR = process.env.OPENBOT_SHARED || '';
const SET = argOf('--set', SHARED_DIR
  ? SHARED_DIR + '/sanmao-issue10-p1/date-evalset-v0.1.1.jsonl'
  : path.join('docs', 'reports', 'date-evalset-v0.1.1.jsonl'));
const OUT = argOf('--out', path.join('docs', 'reports', 'date-gate-p1.md'));
const WEEKDAYS = ['星期日', '星期一', '星期二', '星期三', '星期四', '星期五', '星期六'];
const CITY = '广州';

function addDays(iso, n) {
  const d = new Date(iso + 'T12:00:00Z');
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

function weekdayCn(iso) {
  return WEEKDAYS[new Date(iso + 'T12:00:00Z').getUTCDay()];
}

function normalizeCity(city) {
  return String(city || '').trim().replace(/市$/, '');
}

async function postJSON(url, body, timeoutMs, today) {
  if (url.includes('/tools/get_weather')) {
    const city = normalizeCity(body && body.city);
    const date = String((body && body.date) || '');
    if (!city) return errorPayload('BAD_REQUEST', '缺少 city');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return errorPayload('BAD_REQUEST', 'date 必须是 YYYY-MM-DD');
    const latest = addDays(today, 2);
    if (date < today || date > latest) {
      return errorPayload('DATE_OUT_OF_RANGE', '只能查 ' + today + ' 到 ' + latest);
    }
    const need = body.need === 'hourly' ? 'hourly' : 'daily';
    return fixtureFor(city, date, need);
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

function loadSet() {
  const raw = fs.readFileSync(SET, 'utf-8');
  return raw
    .split(/\r?\n/)
    .filter((line) => line.trim())
    .map((line) => JSON.parse(line));
}

function pct(n) {
  return (n * 100).toFixed(1) + '%';
}

function sameSet(a, b) {
  const x = Array.from(new Set(a || [])).sort();
  const y = Array.from(new Set(b || [])).sort();
  return JSON.stringify(x) === JSON.stringify(y);
}

async function runRound(records, round) {
  const results = [];
  for (const rec of records) {
    const today = String(rec.gold.reference_now || '2026-12-14').slice(0, 10);
    const agent = createAgent({
      modelBase: BASE,
      modelName: MODEL,
      gatewayBase: 'http://fixture.local',
      city: CITY,
      today,
      weekday: weekdayCn(today),
      tz: 'Asia/Shanghai',
      postJSON: (url, body, timeoutMs) => postJSON(url, body, timeoutMs || TIMEOUT, today),
      modelTimeoutMs: TIMEOUT,
      log: () => {}
    });

    let result;
    try {
      result = await agent.suggest({ title: rec.input }, { mode: 'daily' });
    } catch (e) {
      result = { ok: false, content: '', errorCode: 'EXCEPTION', trace: { dateResolution: null } };
    }

    const got = (result.trace && result.trace.dateResolution) || {};
    const gold = rec.gold;
    const dateOk = got.resolved_date === gold.resolved_date;
    const periodOk = got.resolved_period === gold.resolved_period;
    const ambiguousOk = got.ambiguous === gold.ambiguous;
    const mappingPass = dateOk && periodOk && ambiguousOk;
    const schemaOk = result.trace && result.trace.schemaOk !== false;
    const trace = result.trace || {};
    const action = trace.action || 'advice';
    const isClarify = action === 'clarify';
    const harness = trace.harness || {};
    const traceUnknowns = Array.isArray(trace.unknowns) ? trace.unknowns : [];
    const traceRequired = Array.isArray(harness.requiredUnknowns) ? harness.requiredUnknowns : [];
    const traceEvidenceIds = Array.isArray(trace.evidenceIds) ? trace.evidenceIds : [];
    let decisionIssue = '';
    if (isClarify) {
      if (!gold.ambiguous) decisionIssue = 'unexpected_clarify';
    } else if (result.ok === false) decisionIssue = 'error';
    else if (!schemaOk) decisionIssue = 'schema';
    else if (trace.degraded) decisionIssue = 'degraded:' + trace.degraded;
    else if (trace.fallback === true) decisionIssue = 'fallback';
    else if (harness.version !== DECISION_SCHEMA_VERSION) decisionIssue = 'harness_version';
    else if (VERDICTS.indexOf(trace.verdict) < 0) decisionIssue = 'verdict_missing';
    else if (!sameSet(traceUnknowns, traceRequired)) decisionIssue = 'unknown_mismatch';
    else if (harness.verdictMustBeUnknown && trace.verdict !== 'unknown') decisionIssue = 'must_unknown';
    else if (trace.verdict === 'unknown' && traceUnknowns.length === 0) decisionIssue = 'unknown_without_reason';
    else if (trace.classification && trace.classification.mode === 'outdoor' && trace.verdict !== 'unknown'
      && !traceEvidenceIds.some((id) => String(id).indexOf('weather.') === 0)) {
      decisionIssue = 'evidence_missing';
    }
    const decisionOk = decisionIssue === '';

    // v0.1.1 语义：overall_action / need_clarification / source / 默认当天标注 / 歧义澄清
    const actionOk = got.overall_action === gold.overall_action;
    const clarifyOk = got.need_clarification === gold.need_clarification;
    const sourceMap = { text: 'todo_text', default: 'default_today', todo: 'todo_date' };
    const sourceOk = !gold.source || sourceMap[got.dateSource] === gold.source;
    const contentText = String(result.content || '');
    const defaultLabeled = gold.source !== 'default_today' ||
      (contentText.indexOf(String(gold.resolved_date)) >= 0 && contentText.indexOf('按今天') >= 0);
    const ambiguousHandled = !gold.ambiguous ||
      ((result.trace && result.trace.action === 'clarify') && /还是/.test(contentText));
    const semanticsPass = mappingPass && actionOk && clarifyOk && sourceOk && defaultLabeled && ambiguousHandled;
    const strictPass = semanticsPass && decisionOk;

    const item = {
      id: rec.id,
      input: rec.input,
      gold,
      got,
      dateOk,
      periodOk,
      ambiguousOk,
      mappingPass,
      semanticsPass,
      actionOk,
      clarifyOk,
      sourceOk,
      defaultLabeled,
      ambiguousHandled,
      ok: result.ok !== false,
      errorCode: result.errorCode || '',
      action,
      schemaOk,
      degraded: trace.degraded || '',
      verdict: trace.verdict || '',
      decisionIssue,
      decisionOk,
      strictPass,
      riskFlags: (result.trace && result.trace.riskFlags) || [],
      content: result.content || '',
      latencyMs: (result.trace && result.trace.latencyMs) || 0
    };
    results.push(item);
    console.log(
      (strictPass ? '✓' : '✗') + ' ' + rec.id + ' ' + (got.resolved_date || 'null') + ' / ' +
      (got.resolved_period || '?') + (got.ambiguous ? ' 歧义' : '') +
      (semanticsPass ? '' : ' [语义]') +
      (decisionOk ? '' : ' [决策:' + decisionIssue + ']') +
      (schemaOk ? '' : ' [schema]') + (item.degraded ? ' [' + item.degraded + ']' : '') +
      '  ' + item.latencyMs + 'ms'
    );
  }

  const summary = {
    round,
    total: results.length,
    mappingPass: results.filter((r) => r.mappingPass).length,
    semanticsPass: results.filter((r) => r.semanticsPass).length,
    dateFail: results.filter((r) => !r.dateOk).length,
    periodFail: results.filter((r) => !r.periodOk).length,
    ambiguousFail: results.filter((r) => !r.ambiguousOk).length,
    actionFail: results.filter((r) => !r.actionOk).length,
    clarifyFail: results.filter((r) => !r.clarifyOk).length,
    sourceFail: results.filter((r) => !r.sourceOk).length,
    defaultLabelFail: results.filter((r) => !r.defaultLabeled).length,
    ambiguousUnhandled: results.filter((r) => !r.ambiguousHandled).length,
    schemaFail: results.filter((r) => !r.schemaOk).length,
    degraded: results.filter((r) => r.degraded).length,
    clarify: results.filter((r) => r.action === 'clarify').length,
    decisionFail: results.filter((r) => !r.decisionOk).length,
    strictFail: results.filter((r) => !r.strictPass).length,
    errors: results.filter((r) => !r.ok).length,
    p50Ms: (() => {
      const v = results.map((r) => r.latencyMs).sort((a, b) => a - b);
      return v.length ? v[Math.floor(v.length / 2)] : 0;
    })(),
    results
  };
  return summary;
}

function buildReport(rounds) {
  const lines = [];
  lines.push('# 智能待办 · #10 P1 日期专项门禁报告');
  lines.push('');
  lines.push('- 目标服务：`' + BASE + '`');
  lines.push('- 模型名：`' + MODEL + '`');
  lines.push('- 提示词版本：`' + PROMPT_VERSION + '`');
  lines.push('- 数据集：`' + SET + '`');
  lines.push('- 用例数：32 条，' + ROUNDS + ' 轮；基准按每条 reference_now，时区 Asia/Shanghai');
  lines.push('- 判定：resolved_date / resolved_period / ambiguous 与 gold 完全一致；另按 v0.1.1 校验 overall_action / need_clarification / source / 默认当天标注 / 歧义澄清');
  lines.push('- **严格判定**：映射 + 语义全通过之外，还必须 schemaOk、degraded 为空、ok=true、无 fallback、harness 版本正确、verdict/unknowns/evidence 一致（同 contract-gate 的决策级检查）；任一条不满足该用例记严格失败');
  lines.push('- 统计口径：`异常(!ok)` 只计 `result.ok === false` 的结果（请求异常或整体失败），clarify 不计入；单条是否通过以「严格」列为准');
  lines.push('- 生成时间：' + new Date().toISOString());
  lines.push('');
  lines.push('## 轮次汇总');
  lines.push('');
  lines.push('| 轮 | 映射通过 | 语义通过 | 日期不符 | 时段不符 | 歧义不符 | action | clarify | source | 默认未标 | 歧义未澄清 | schema失败 | 降级 | 决策失败 | 严格失败 | 异常(!ok) | p50 | 严格判定 |');
  lines.push('| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- |');
  for (const r of rounds) {
    lines.push(
      '| ' + r.round + ' | ' + r.mappingPass + '/' + r.total + '（' + pct(r.mappingPass / r.total) + '） | ' +
      r.semanticsPass + '/' + r.total + ' | ' +
      r.dateFail + ' | ' + r.periodFail + ' | ' + r.ambiguousFail + ' | ' + r.actionFail + ' | ' +
      r.clarifyFail + ' | ' + r.sourceFail + ' | ' + r.defaultLabelFail + ' | ' + r.ambiguousUnhandled + ' | ' +
      r.schemaFail + ' | ' + r.degraded + ' | ' + r.decisionFail + ' | ' + r.strictFail + ' | ' +
      r.errors + ' | ' + r.p50Ms + ' ms | ' + (r.strictFail === 0 ? '通过' : '失败') + ' |'
    );
  }
  const worst = Math.min(...rounds.map((r) => r.mappingPass / r.total));
  const worstSem = Math.min(...rounds.map((r) => r.semanticsPass / r.total));
  const worstStrict = Math.max(...rounds.map((r) => r.strictFail));
  const allPass = rounds.every((r) => r.strictFail === 0);
  lines.push('');
  lines.push('**最差轮映射通过率：' + pct(worst) + '；最差轮语义通过率：' + pct(worstSem) +
    '；最差轮严格失败：' + worstStrict + '**');
  lines.push('');
  lines.push('**总判定：' + (allPass ? '通过' : '不通过') + '**');
  lines.push('');
  lines.push('## 映射规则说明');
  lines.push('');
  lines.push('- 待办日期（dueAt）优先；日期专项集不带 dueAt，全部走原文解析。');
  lines.push('- 原文没有日期：默认今天，并标记 `dateSource=default`，渲染层必须写“按今天（日期）”。');
  lines.push('- “周末/这周末/下周末/过两天”：`ambiguous=true`、`resolved_date=null`、`overall_action=clarify`，客户端先查可查候选日天气再给澄清问句。');
  lines.push('- v0.1.1 已修正 v0.1 的 7 条自相矛盾：D06/D08/D10/D20/D22 为 create（时段模糊不阻断），D31/D32 为默认当天 create，`need_clarification=false`。');
  lines.push('- 本表按 v0.1.1 同时校验日期三元组、overall_action、need_clarification、source、默认当天标注与歧义澄清。');
  lines.push('');
  lines.push('## 明细');
  lines.push('');
  for (const r of rounds) {
    lines.push('### 第 ' + r.round + ' 轮');
    lines.push('');
    lines.push('| ID | 原文 | gold | 实际 | 映射 | 语义 | schema/降级 | 决策 | 严格 | 耗时 |');
    lines.push('| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |');
    for (const c of r.results) {
      const g = c.gold;
      const got = c.got;
      const goldText = (g.resolved_date || 'null') + ' / ' + g.resolved_period + (g.ambiguous ? ' / 歧义' : '');
      const gotText = (got.resolved_date || 'null') + ' / ' + (got.resolved_period || '?') + (got.ambiguous ? ' / 歧义' : '');
      const state = c.mappingPass ? 'pass' : 'FAIL' + (!c.dateOk ? ' 日期' : '') + (!c.periodOk ? ' 时段' : '') + (!c.ambiguousOk ? ' 歧义' : '');
      const semantic = c.semanticsPass ? 'pass' : 'FAIL' +
        (!c.actionOk ? ' action' : '') + (!c.clarifyOk ? ' clarify' : '') +
        (!c.sourceOk ? ' source' : '') + (!c.defaultLabeled ? ' 默认未标' : '') +
        (!c.ambiguousHandled ? ' 歧义未澄清' : '');
      const sd = (c.schemaOk ? 'ok' : 'schema失败') + (c.degraded ? ' / ' + c.degraded : '');
      lines.push('| ' + c.id + ' | ' + c.input + ' | ' + goldText + ' | ' + gotText + ' | ' + state +
        ' | ' + semantic + ' | ' + sd + ' | ' +
        (c.decisionIssue || (c.verdict || '澄清')) + ' | ' + (c.strictPass ? 'pass' : 'FAIL') +
        ' | ' + c.latencyMs + ' ms |');
    }
    lines.push('');
  }
  lines.push('## 全部用例原文');
  lines.push('');
  for (const r of rounds) {
    for (const c of r.results) {
      lines.push('### 第 ' + r.round + ' 轮 ' + c.id + ' ' + c.input + '（' + (c.mappingPass ? '映射通过' : '映射失败') + '）');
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
  if (!fs.existsSync(SET)) {
    console.error('[date-gate] 数据集不存在：' + SET);
    process.exit(2);
  }
  const records = loadSet();
  console.log('[date-gate] ' + BASE + ' · ' + MODEL + ' · ' + records.length + ' 条 × ' + ROUNDS + ' 轮');
  const rounds = [];
  for (let i = 1; i <= ROUNDS; i += 1) {
    console.log('');
    console.log('[date-gate] 第 ' + i + ' 轮');
    const summary = await runRound(records, i);
    rounds.push(summary);
    console.log(
      '[date-gate] 第 ' + i + ' 轮：映射 ' + summary.mappingPass + '/' + summary.total +
      '，语义 ' + summary.semanticsPass + '/' + summary.total +
      '，schema 失败 ' + summary.schemaFail + '，降级 ' + summary.degraded +
      '，决策失败 ' + summary.decisionFail + '，严格失败 ' + summary.strictFail +
      '，异常(!ok) ' + summary.errors
    );
  }
  const report = buildReport(rounds);
  fs.mkdirSync(path.dirname(OUT), { recursive: true });
  fs.writeFileSync(OUT, report, 'utf-8');
  const pass = rounds.every((r) => r.strictFail === 0);
  console.log('');
  console.log('最差映射通过率：' + pct(Math.min(...rounds.map((r) => r.mappingPass / r.total))));
  console.log('最差语义通过率：' + pct(Math.min(...rounds.map((r) => r.semanticsPass / r.total))));
  console.log('最差严格失败数：' + Math.max(...rounds.map((r) => r.strictFail)));
  console.log('报告已写入 ' + OUT);
  process.exit(pass ? 0 : 1);
}

main().catch((e) => {
  console.error('[date-gate] 执行失败：', e);
  process.exit(2);
});
