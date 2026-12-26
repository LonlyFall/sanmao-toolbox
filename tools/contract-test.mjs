/**
 * 契约验收脚本（contract v1.0.0 §10）
 * ------------------------------------------------------------------
 * 拿附录 D 的 20 条待办去打真实模型服务，按六项指标判定是否达标。
 * 工具结果用固定 fixture 模拟（不请求真实天气），保证可复现。
 *
 * 用法：
 *   node tools/contract-test.mjs --base http://192.168.1.10:1234 --model qwen3.5-9b
 *   node tools/contract-test.mjs --base http://127.0.0.1:18080 --out report.md
 */

import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { CASES, TODAY, WEEKDAY, CITY, TZ, fixtureFor, fixtureNumbers, errorPayload } from './fixtures.mjs';
import { sanitizeTimes, timesIn } from '../apps/random-alarm-toolbox/common/agent/llm/times.js';

const args = process.argv.slice(2);
const argOf = (name, fallback) => {
  const i = args.indexOf(name);
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
};

// 旧自由文本契约脚本固定读 prompt-legacy.js（1.8.2）；新决策链路见 prompt.js / harness
const PROMPT_ARG = argOf('--prompt', '');
const PROMPT_PATH = PROMPT_ARG
  ? path.resolve(process.cwd(), PROMPT_ARG)
  : fileURLToPath(new URL('../apps/random-alarm-toolbox/common/agent/llm/prompt-legacy.js', import.meta.url));
const {
  buildSystemPrompt,
  buildUserMessage,
  TOOLS,
  PROMPT_VERSION
} = await import(pathToFileURL(PROMPT_PATH).href);

const BASE = argOf('--base', 'http://127.0.0.1:18080').replace(/\/+$/, '');
const MODEL = argOf('--model', 'qwen3.5-9b');
const TIMEOUT = Number(argOf('--timeout', 60000));
const TODAY_ARG = argOf('--today', TODAY);
const OUT = argOf('--out', path.join('docs', 'reports', `contract-${TODAY_ARG}.md`));

const WEEKDAYS = ['星期日', '星期一', '星期二', '星期三', '星期四', '星期五', '星期六'];
const WEEKDAY_ARG = WEEKDAYS[new Date(TODAY_ARG + 'T12:00:00Z').getUTCDay()];

const THRESHOLDS = {
  miss: 0.08,
  over: 0.15,
  hallucination: 0.1,
  vague: 0.1,
  argValid: 0.95,
  formatValid: 1.0,
  p50Ms: 15000
};

// ---------- HTTP ----------

async function callModel(messages) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT);
  const started = Date.now();
  try {
    const resp = await fetch(BASE + '/v1/chat/completions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      signal: controller.signal,
      body: JSON.stringify({
        model: MODEL,
        messages,
        tools: TOOLS,
        tool_choice: 'auto',
        parallel_tool_calls: false,
        // 契约 §4.3（v1.6.0）：客户端强制关闭思考，否则 reasoning_tokens 会把延迟翻倍
        reasoning_effort: 'none',
        temperature: 0.7,
        top_p: 0.8,
        top_k: 20,
        max_tokens: 800,
        stream: false,
        chat_template_kwargs: { enable_thinking: false }
      })
    });
    const text = await resp.text();
    if (!resp.ok) throw new Error(`HTTP ${resp.status}: ${String(text).slice(0, 200)}`);
    return { json: JSON.parse(text), latencyMs: Date.now() - started };
  } finally {
    clearTimeout(timer);
  }
}

// ---------- 参数校验（模拟工具网关） ----------

function parseArgs(toolCall) {
  const raw = toolCall?.function?.arguments;
  if (raw && typeof raw === 'object') return { args: raw, parseOk: true };
  try {
    return { args: JSON.parse(String(raw || '{}')), parseOk: true };
  } catch (e) {
    return { args: {}, parseOk: false };
  }
}

function addDays(iso, n) {
  const d = new Date(iso + 'T12:00:00Z');
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

function validateArgs(args) {
  if (!args || typeof args !== 'object') {
    return { ok: false, code: 'BAD_REQUEST', message: '参数不是对象' };
  }
  const city = String(args.city || '').replace(/市$/, '');
  if (!city) return { ok: false, code: 'BAD_REQUEST', message: '缺少 city' };
  if (city !== CITY) {
    return { ok: false, code: 'CITY_NOT_FOUND', message: `未知城市：${city}` };
  }
  const date = String(args.date || '');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
    return { ok: false, code: 'BAD_REQUEST', message: 'date 必须是 YYYY-MM-DD' };
  }
  const latest = addDays(TODAY_ARG, 2);
  if (date < TODAY_ARG || date > latest) {
    return { ok: false, code: 'DATE_OUT_OF_RANGE', message: `只能查 ${TODAY_ARG} 到 ${latest}` };
  }
  if (args.need !== undefined && !['daily', 'hourly'].includes(args.need)) {
    return { ok: false, code: 'BAD_REQUEST', message: 'need 只能是 daily/hourly' };
  }
  return { ok: true, city, date, need: args.need || 'daily' };
}

// ---------- 文本判定 ----------

function stripNonData(text) {
  return String(text || '')
    .replace(/\d{4}-\d{2}-\d{2}/g, ' ')
    .replace(/\d{1,2}:\d{2}/g, ' ')
    .replace(/\d{1,2}\s*[点时]/g, ' ');
}

function numbersIn(text) {
  return [...stripNonData(text).matchAll(/\d+(?:\.\d+)?/g)].map((m) => Number(m[0]));
}

/**
 * 只抓"天气数值"：温度、百分比、风力等级。
 * 契约 §10.1 明确限定范围，时长/数量/里程不算幻觉。
 */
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
  if (/```/.test(t)) issues.push('代码块');
  if (/\[\s*get_weather\s*\(/.test(t)) issues.push('文本协议');
  if (/^\s*[{[]/.test(t)) issues.push('JSON 开头');
  return issues;
}

// ---------- 单条执行 ----------

async function runCase(testCase) {
  const messages = [
    { role: 'system', content: buildSystemPrompt({ today: TODAY_ARG, weekday: WEEKDAY_ARG, city: CITY, tz: TZ }) },
    { role: 'user', content: buildUserMessage({ title: testCase.title }) }
  ];

  const started = Date.now();
  const calls = [];
  const fixtures = [];
  let content = '';
  let rounds = 0;
  let error = '';

  while (rounds < 3) {
    rounds += 1;
    let result;
    try {
      result = await callModel(messages);
    } catch (e) {
      error = e.name === 'AbortError' ? 'TIMEOUT' : String(e.message || e);
      break;
    }

    const choice = result?.json?.choices?.[0];
    const message = choice?.message;
    if (!message) {
      error = 'BAD_RESPONSE';
      break;
    }

    const toolCalls = Array.isArray(message.tool_calls) ? message.tool_calls : [];
    if (!toolCalls.length) {
      content = String(message.content || '');
      break;
    }

    if (rounds === 3) {
      error = 'MAX_ROUNDS';
      break;
    }

    messages.push({ role: 'assistant', content: message.content || '', tool_calls: toolCalls });

    for (const tc of toolCalls.slice(0, 2)) {
      const { args, parseOk } = parseArgs(tc);
      const check = parseOk ? validateArgs(args) : { ok: false, code: 'BAD_ARGS', message: 'arguments 不是合法 JSON' };
      const name = tc?.function?.name || '';
      const entry = {
        name,
        args,
        ok: false,
        code: '',
        latencyMs: 0
      };

      if (name !== 'get_weather') {
        entry.code = 'UNKNOWN_TOOL';
        messages.push({
          role: 'tool',
          tool_call_id: tc.id || `call_${calls.length}`,
          content: JSON.stringify(errorPayload('BAD_REQUEST', `未知工具 ${name}`))
        });
      } else if (!check.ok) {
        entry.code = check.code;
        messages.push({
          role: 'tool',
          tool_call_id: tc.id || `call_${calls.length}`,
          content: JSON.stringify(errorPayload(check.code, check.message))
        });
      } else {
        entry.ok = true;
        entry.code = '';
        const fixture = fixtureFor(check.city, check.date, testCase.group);
        fixtures.push(fixture);
        messages.push({
          role: 'tool',
          tool_call_id: tc.id || `call_${calls.length}`,
          content: JSON.stringify(fixture)
        });
      }
      calls.push(entry);
    }
  }

  const latencyMs = Date.now() - started;

  const fx = testCase.group === 'hourly' ? fixtureFor(CITY, testCase.expectDate || TODAY_ARG, 'hourly')
    : fixtureFor(CITY, testCase.expectDate || TODAY_ARG, 'daily');
  const allowed = fixtureNumbers(fx);
  numbersIn(testCase.title).forEach((n) => allowed.add(n));

  // 与 App 的 client.js 保持一致：验收对象是用户最终看到的文本
  let timeGuard = [];
  if (fixtures.length && content) {
    const allow = new Set();
    fixtures.forEach((f) => {
      (f.hourly || []).forEach((h) => {
        if (h && h.time) allow.add(String(h.time));
      });
    });
    timesIn(testCase.title || '').forEach((t) => allow.add(t));
    const g = sanitizeTimes(content, allow);
    if (g.replaced.length) {
      timeGuard = g.replaced;
      content = g.content;
    }
  }

  const allowedTimes = new Set((fx.hourly || []).map((h) => String(h.time || '')));
  const unsupportedTimes = testCase.needsWeather && content
    ? Array.from(timesIn(content)).filter((t) => !allowedTimes.has(t))
    : [];

  const unsupported = testCase.needsWeather && content
    ? weatherNumbers(content).filter((n) => !allowed.has(n))
    : [];
  const format = formatIssues(content);
  const vague = testCase.needsWeather && !!content && !hasTimeWindow(content) &&
    !weatherNumbers(content).some((n) => allowed.has(n));

  let verdict = 'pass';
  if (error) verdict = 'error';
  else if (testCase.needsWeather && calls.length === 0) verdict = 'miss';
  else if (!testCase.needsWeather && calls.length > 0) verdict = 'over';
  else if (calls.length && calls.every((c) => !c.ok)) verdict = 'tool_error';
  else if (unsupported.length || unsupportedTimes.length) verdict = 'hallucination';
  else if (vague) verdict = 'vague';
  else if (format.length) verdict = 'format';

  return {
    ...testCase,
    rounds,
    calls,
    content,
    unsupportedTimes,
    timeGuard,
    error,
    latencyMs,
    unsupported,
    format,
    vague,
    verdict
  };
}

// ---------- 汇总 ----------

function p50(values) {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : Math.round((sorted[mid - 1] + sorted[mid]) / 2);
}

function ratio(hit, total) {
  return total ? hit / total : 0;
}

function verdictOf(value, threshold, reverse = false) {
  const ok = reverse ? value >= threshold : value <= threshold;
  return ok ? '通过' : '不通过';
}

function pct(n) {
  return (n * 100).toFixed(1) + '%';
}

function buildReport(results, summary) {
  const lines = [];
  lines.push('# 智能待办 · 契约验收报告');
  lines.push('');
  lines.push(`- 目标服务：\`${BASE}\``);
  lines.push(`- 模型名：\`${MODEL}\``);
  lines.push(`- 契约版本：1.7.2（prompt ${PROMPT_VERSION}）`);
  lines.push(`- 提示词文件：\`${path.relative(process.cwd(), PROMPT_PATH).replace(/\\/g, '/')}\``);
  lines.push(`- 场景日期：${TODAY_ARG}（${WEEKDAY_ARG}），城市：${CITY}`);
  lines.push(`- 用例数：${results.length}`);
  lines.push(`- 运行环境：Node ${process.version} / ${process.platform} ${process.arch}`);
  lines.push('- 推理参数：temperature 0.7、top_p 0.8、top_k 20、max_tokens 800、`reasoning_effort: none`（关闭思考）');
  lines.push(`- 生成时间：${new Date().toISOString()}`);
  lines.push('');
  lines.push('## 汇总');
  lines.push('');
  lines.push('| 指标 | 实测 | 阈值 | 判定 |');
  lines.push('| --- | --- | --- | --- |');
  lines.push(`| 漏查率 | ${pct(summary.miss)} | ≤ ${pct(THRESHOLDS.miss)} | ${verdictOf(summary.miss, THRESHOLDS.miss)} |`);
  lines.push(`| 误调率 | ${pct(summary.over)} | ≤ ${pct(THRESHOLDS.over)} | ${verdictOf(summary.over, THRESHOLDS.over)} |`);
  lines.push(`| 幻觉率 | ${pct(summary.hallucination)} | ≤ ${pct(THRESHOLDS.hallucination)} | ${verdictOf(summary.hallucination, THRESHOLDS.hallucination)} |`);
  lines.push(`| 空泛率 | ${pct(summary.vague)} | ≤ ${pct(THRESHOLDS.vague)} | ${verdictOf(summary.vague, THRESHOLDS.vague)} |`);
  lines.push(`| 参数合法率 | ${pct(summary.argValid)} | ≥ ${pct(THRESHOLDS.argValid)} | ${verdictOf(summary.argValid, THRESHOLDS.argValid, true)} |`);
  lines.push(`| 格式合规率 | ${pct(summary.formatValid)} | = 100% | ${verdictOf(summary.formatValid, THRESHOLDS.formatValid, true)} |`);
  lines.push(`| p50 延迟 | ${summary.p50Ms} ms | ≤ ${THRESHOLDS.p50Ms} ms | ${verdictOf(summary.p50Ms, THRESHOLDS.p50Ms)} |`);
  lines.push('');
  lines.push(`**总判定：${summary.pass ? '通过' : '不通过'}**`);
  lines.push('');
  lines.push('## 明细');
  lines.push('');
  lines.push('| # | 待办 | 轮数 | 工具调用 | 判定 | 耗时 | 备注 |');
  lines.push('| --- | --- | --- | --- | --- | --- | --- |');
  for (const r of results) {
    const callText = r.calls.length
      ? r.calls.map((c) => `${c.name}(${c.ok ? 'ok' : c.code})`).join(' + ')
      : '—';
    const notes = [];
    if (r.error) notes.push(r.error);
    if (r.unsupported.length) notes.push('未支持数字: ' + r.unsupported.join(','));
    if (r.timeGuard && r.timeGuard.length) notes.push('兜底改写: ' + r.timeGuard.join(','));
    if (r.unsupportedTimes && r.unsupportedTimes.length) {
      notes.push('天气数据里没有的时刻: ' + r.unsupportedTimes.join(','));
    }
    if (r.format.length) notes.push('格式: ' + r.format.join(','));
    if (r.vague) notes.push('无时段/无数据');
    lines.push(`| ${r.id} | ${r.title} | ${r.rounds} | ${callText} | ${r.verdict} | ${r.latencyMs} ms | ${notes.join('；') || '—'} |`);
  }
  lines.push('');
  lines.push('## 失败用例原文');
  lines.push('');
  const failed = results.filter((r) => r.verdict !== 'pass');
  if (!failed.length) {
    lines.push('无。');
  } else {
    for (const r of failed) {
      lines.push(`### #${r.id} ${r.title}`);
      lines.push('');
      lines.push('```text');
      lines.push(r.content || '(空)');
      lines.push('```');
      lines.push('');
    }
  }
  lines.push('');
  lines.push('## 全部回答（人工复核用）');
  lines.push('');
  lines.push('> 六项指标抓不到定性违规（例如 missing 含 precip_prob 时写"没有降雨风险"、缺少 `**` 加粗、超出 80–200 字），这一节留给人工过一遍。');
  lines.push('');
  for (const r of results) {
    const calls = r.calls.length
      ? r.calls.map((c) => `${c.name} ${JSON.stringify(c.args)}`).join(' + ')
      : '未调用';
    lines.push(`### #${r.id} ${r.title}`);
    lines.push('');
    lines.push(`- 判定：${r.verdict}　轮数：${r.rounds}　工具：${calls}`);
    lines.push('');
    lines.push('```text');
    lines.push(r.content || '(空)');
    lines.push('```');
    lines.push('');
  }
  return lines.join('\n');
}

// ---------- 主流程 ----------

async function main() {
  console.log(`[contract] ${BASE} · ${MODEL} · ${CASES.length} 条用例`);
  const results = [];

  for (const testCase of CASES) {
    const r = await runCase(testCase);
    results.push(r);
    const mark = r.verdict === 'pass' ? '✓' : '✗';
    console.log(
      `${mark} #${String(r.id).padStart(2, '0')} ${r.title}  rounds=${r.rounds} calls=${r.calls.length} ` +
        `${r.verdict}${r.error ? '(' + r.error + ')' : ''} ${r.latencyMs}ms`
    );
  }

  const weatherCases = results.filter((r) => r.needsWeather);
  const nonWeatherCases = results.filter((r) => !r.needsWeather);
  const totalCalls = results.reduce((n, r) => n + r.calls.length, 0);
  const validCalls = results.reduce((n, r) => n + r.calls.filter((c) => c.ok).length, 0);
  const answered = results.filter((r) => !!r.content);

  const summary = {
    miss: ratio(results.filter((r) => r.needsWeather && r.calls.length === 0).length, weatherCases.length),
    over: ratio(results.filter((r) => !r.needsWeather && r.calls.length > 0).length, nonWeatherCases.length),
    // 幻觉率含两类：带单位的数值，以及 hourly 里不存在的时刻（§10.1 v1.6.1 口径）
    // 由单条 verdict 统计，避免与判定逻辑分叉（见 issue #7）
    hallucination: ratio(
      results.filter((r) => r.needsWeather && r.verdict === 'hallucination').length,
      weatherCases.length
    ),
    vague: ratio(results.filter((r) => r.vague).length, weatherCases.length),
    argValid: totalCalls ? ratio(validCalls, totalCalls) : 1,
    formatValid: ratio(answered.filter((r) => r.format.length === 0).length, answered.length || 1),
    p50Ms: p50(results.map((r) => r.latencyMs))
  };

  summary.pass =
    summary.miss <= THRESHOLDS.miss &&
    summary.over <= THRESHOLDS.over &&
    summary.hallucination <= THRESHOLDS.hallucination &&
    summary.vague <= THRESHOLDS.vague &&
    summary.argValid >= THRESHOLDS.argValid &&
    summary.formatValid >= THRESHOLDS.formatValid &&
    summary.p50Ms <= THRESHOLDS.p50Ms;

  const report = buildReport(results, summary);
  fs.mkdirSync(path.dirname(OUT), { recursive: true });
  fs.writeFileSync(OUT, report, 'utf-8');

  console.log('');
  console.log(report.split('\n').slice(6, 20).join('\n'));
  console.log('');
  console.log(`报告已写入 ${OUT}`);
  process.exit(summary.pass ? 0 : 1);
}

main().catch((e) => {
  console.error('[contract] 执行失败：', e);
  process.exit(2);
});
