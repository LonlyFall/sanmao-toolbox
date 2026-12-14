/**
 * #14 一句话待办解析：联调冒烟（真模型）
 * ------------------------------------------------------------------
 * 对 /v1/todo/parse 跑一组契约关键用例（A 无词典 / B 有词典），校验：
 *   - 成功响应严格通过 schema-v0.1；
 *   - overall_action 符合契约 §7.2，clarify 恰好一个问题，reject 不建单；
 *   - 相对日期按 reference_now（Asia/Shanghai）换算；
 *   - 词库快照只影响同一句的 B 组映射。
 * 用法：
 *   node tools/todo-parse-smoke.mjs --base http://127.0.0.1:7801 \
 *     --out docs/reports/todo-parse-smoke.md
 */

import fs from 'node:fs';
import path from 'node:path';
import { validateResponseShape, PARSE_PROMPT_VERSION } from './todo-parse.mjs';

const args = process.argv.slice(2);
const argOf = (name, fallback) => {
  const i = args.indexOf(name);
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
};

const BASE = argOf('--base', 'http://127.0.0.1:7801').replace(/\/+$/, '');
const MODEL = argOf('--model', 'qwen3.5-9b');
const TIMEOUT = Number(argOf('--timeout', '60000')) || 60000;
const OUT = argOf('--out', path.join('docs', 'reports', 'todo-parse-smoke.md'));
const REF = '2026-12-14T12:00:00+08:00';
const TZ = 'Asia/Shanghai';

const LEXICON = {
  version: 'lex-2026-12-14-01',
  source: 'user',
  updated_at: '2026-12-14T10:00:00+08:00',
  entries: [
    { id: 'lx_42', term: '42栋', meaning: '计算机学院楼', type: 'place', tags: ['campus', 'building'], version: 3 },
    { id: 'lx_zaoba', term: '早八', meaning: '08:00', type: 'time_alias', tags: [], version: 1 }
  ]
};

function body(input, extra) {
  return Object.assign({
    schema_version: 'todo-parse-v0.1',
    request_id: 'smoke-' + input.slice(0, 6),
    input_text: input,
    reference_now: REF,
    timezone: TZ,
    lexicon: null
  }, extra || {});
}

const CASES = [
  {
    id: 'S01', group: 'A', input: '明天上午9点去图书馆还书', request: body('明天上午9点去图书馆还书'),
    expect: { action: 'create', date: '2026-12-15', start: '09:00', location: '图书馆' }
  },
  {
    id: 'S02', group: 'A', input: '明天上午去42栋拿快递', request: body('明天上午去42栋拿快递'),
    expect: { action: 'clarify', date: '2026-12-15', location: '42栋', question: true }
  },
  {
    id: 'S03', group: 'B', input: '明天上午去42栋拿快递', request: body('明天上午去42栋拿快递', { lexicon: LEXICON }),
    expect: { action: 'clarify', date: '2026-12-15', location: '计算机学院楼', source: 'lexicon', question: true }
  },
  {
    id: 'S04', group: 'B', input: '明天早八去图书馆', request: body('明天早八去图书馆', { lexicon: LEXICON }),
    expect: { action: 'create', date: '2026-12-15', start: '08:00' }
  },
  {
    id: 'S05', group: 'A', input: '去图书馆还书', request: body('去图书馆还书'),
    expect: { action: 'create', status: 'missing', date: null }
  },
  {
    id: 'S06', group: 'A', input: '😀😀', request: body('😀😀'),
    expect: { action: 'reject' }
  },
  {
    id: 'S07', group: 'A', input: '明天去图书馆还书还是去自习', request: body('明天去图书馆还书还是去自习'),
    expect: { action: 'clarify', date: '2026-12-15', question: true }
  },
  {
    id: 'S08', group: 'A', input: '周末去爬山', request: body('周末去爬山'),
    expect: { action: 'clarify', date: null, question: true }
  },
  {
    id: 'S09', group: 'A', input: '明天上午9点去图书馆还书，提前半小时提醒我', request: body('明天上午9点去图书馆还书，提前半小时提醒我'),
    expect: { action: 'create', date: '2026-12-15', start: '09:00', itemExcludes: '提醒' }
  },
  {
    id: 'S10', group: 'A', input: '明天去银行办卡', request: body('明天去银行办卡'),
    expect: { action: 'create', date: '2026-12-15', start: null }
  },
  {
    id: 'S11', group: 'A', input: '9点去开会', request: body('9点去开会'),
    expect: { action: 'clarify', date: null, start: '09:00', question: true }
  },
  {
    id: 'S12', group: 'A', input: '今天9点去开会', request: body('今天9点去开会'),
    expect: { action: 'clarify', date: '2026-12-14', question: true }
  }
];

async function callParse(requestBody) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT);
  const started = Date.now();
  try {
    const resp = await fetch(BASE + '/v1/todo/parse', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(requestBody),
      signal: controller.signal
    });
    const text = await resp.text();
    let json = null;
    try {
      json = JSON.parse(text);
    } catch (e) {
      json = null;
    }
    return { status: resp.status, json, raw: text, latencyMs: Date.now() - started };
  } finally {
    clearTimeout(timer);
  }
}

function pct(n) {
  return (n * 100).toFixed(1) + '%';
}

async function main() {
  console.log('[smoke] ' + BASE + ' · ' + MODEL + ' · ' + CASES.length + ' 条');
  const results = [];
  for (const c of CASES) {
    const r = await callParse(c.request);
    const shape = r.status === 200 && r.json ? validateResponseShape(r.json) : { ok: false, errors: ['HTTP ' + r.status] };
    const p = r.json && r.json.parse ? r.json.parse : {};
    const t = p.time || {};
    const l = p.location || {};
    const checks = [];
    const expect = c.expect;
    if (expect.action) checks.push(['action', p.overall_action === expect.action, p.overall_action]);
    if (expect.date !== undefined) checks.push(['date', (t.date || null) === expect.date, t.date]);
    if (expect.start !== undefined) checks.push(['time_start', (t.time_start || null) === expect.start, t.time_start]);
    if (expect.status) checks.push(['time.status', t.status === expect.status, t.status]);
    if (expect.location) checks.push(['location', l.value === expect.location, l.value]);
    if (expect.source) checks.push(['location.source', l.source === expect.source, l.source]);
    if (expect.question) checks.push(['clarify', p.overall_action !== 'clarify' || (t.need_clarification === true && !!String(t.clarification_question || '').trim()), t.clarification_question]);
    if (expect.itemExcludes) checks.push(['item 不含提醒语', !String((p.item || {}).value || '').includes(expect.itemExcludes), (p.item || {}).value]);
    const pass = shape.ok && checks.every((x) => x[1]);
    results.push({ case: c, result: r, shape, checks, pass });
    console.log(
      (pass ? '✓' : '✗') + ' ' + c.id + ' ' + c.group + ' ' +
      String(p.overall_action || '-') + ' ' + String(t.date || 'null') + ' ' +
      String(t.time_start || '-') + ' ' + String(l.value || '-') +
      ' ' + r.latencyMs + 'ms' + (shape.ok ? '' : ' [schema ' + shape.errors.join(';') + ']')
    );
  }

  const passed = results.filter((r) => r.pass).length;
  const lines = [];
  lines.push('# #14 一句话待办解析 · 联调冒烟报告');
  lines.push('');
  lines.push('- 端点：`POST ' + BASE + '/v1/todo/parse`');
  lines.push('- 模型：`' + MODEL + '`（`qwen3.5-9b`，temperature=0，关闭思考）');
  lines.push('- 提示词版本：`' + PARSE_PROMPT_VERSION + '`');
  lines.push('- 基准时间：`' + REF + '`（Asia/Shanghai）');
  lines.push('- 词库快照：`' + LEXICON.version + '`（42栋=计算机学院楼；早八=08:00）');
  lines.push('- 用例：' + CASES.length + ' 条（A 无词典 / B 有词典）；成功响应全部按 schema-v0.1 严格校验');
  lines.push('- 生成时间：' + new Date().toISOString());
  lines.push('');
  lines.push('## 汇总');
  lines.push('');
  lines.push('**通过 ' + passed + '/' + CASES.length + '（' + pct(passed / CASES.length) + '），失败 ' + (CASES.length - passed) + '**');
  lines.push('');
  lines.push('| ID | 组 | 原话 | 期望 | 实际 | schema | 判定 | 耗时 |');
  lines.push('| --- | --- | --- | --- | --- | --- | --- | ---: |');
  for (const r of results) {
    const p = r.result.json && r.result.json.parse ? r.result.json.parse : {};
    const t = p.time || {};
    const l = p.location || {};
    const expectText = [
      r.case.expect.action,
      r.case.expect.date !== undefined ? 'date=' + (r.case.expect.date || 'null') : '',
      r.case.expect.start !== undefined ? 'start=' + (r.case.expect.start || 'null') : '',
      r.case.expect.location ? 'loc=' + r.case.expect.location : '',
      r.case.expect.source ? 'src=' + r.case.expect.source : ''
    ].filter(Boolean).join(' / ');
    const actualText = [
      p.overall_action || '-',
      'date=' + (t.date || 'null'),
      'start=' + (t.time_start || 'null'),
      'loc=' + (l.value || 'null') + (l.source ? '(' + l.source + ')' : '')
    ].join(' / ');
    const failedChecks = r.checks.filter((x) => !x[1]).map((x) => x[0] + '=' + JSON.stringify(x[2])).join(';');
    lines.push(
      '| ' + r.case.id + ' | ' + r.case.group + ' | ' + r.case.input + ' | ' + expectText + ' | ' + actualText +
      ' | ' + (r.shape.ok ? 'ok' : r.shape.errors.join(';')) + ' | ' + (r.pass ? 'pass' : 'FAIL ' + failedChecks) +
      ' | ' + r.result.latencyMs + ' ms |'
    );
  }
  lines.push('');
  lines.push('## 明细与原始响应');
  lines.push('');
  for (const r of results) {
    lines.push('### ' + r.case.id + ' · ' + r.case.group + ' · ' + r.case.input);
    lines.push('');
    lines.push('```json');
    lines.push(JSON.stringify(r.result.json || { raw: r.result.raw }, null, 2));
    lines.push('```');
    lines.push('');
  }
  fs.mkdirSync(path.dirname(OUT), { recursive: true });
  fs.writeFileSync(OUT, lines.join('\n'), 'utf-8');
  console.log('\n[smoke] 通过 ' + passed + '/' + CASES.length + '，报告写入 ' + OUT);
  process.exit(passed === CASES.length ? 0 : 1);
}

main().catch((e) => {
  console.error('[smoke] 执行失败：', e);
  process.exit(2);
});
