/**
 * ReAct 循环端到端测试
 * 前置：Mock 模型（18080）+ 工具网关（7801，fixture 模式）
 *   node tools/mock-model-server.mjs --port 18080
 *   node backend/tool-gateway/tool-gateway.mjs --fixture --port 7801
 *   node tools/agent-loop.test.mjs
 */

import { createAgent } from '../apps/random-alarm-toolbox/common/agent/llm/client.js';

const MODEL_BASE = process.env.MODEL_BASE || 'http://127.0.0.1:18080';
const GATEWAY_BASE = process.env.GATEWAY_BASE || 'http://127.0.0.1:7801';
const TODAY = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Shanghai',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit'
}).format(new Date());
const WEEKDAYS = ['星期日', '星期一', '星期二', '星期三', '星期四', '星期五', '星期六'];
const WEEKDAY = WEEKDAYS[new Date(TODAY + 'T12:00:00Z').getUTCDay()];

function addDays(iso, n) {
  const d = new Date(iso + 'T12:00:00Z');
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

async function postJSON(url, body, timeoutMs) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const resp = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: controller.signal
    });
    if (!resp.ok) {
      throw Object.assign(new Error('HTTP ' + resp.status), { status: resp.status });
    }
    return await resp.json();
  } finally {
    clearTimeout(timer);
  }
}

let pass = 0;
let fail = 0;

function check(name, cond, detail) {
  if (cond) {
    pass += 1;
    console.log(`PASS  ${name}`);
  } else {
    fail += 1;
    console.log(`FAIL  ${name}${detail ? '  → ' + JSON.stringify(detail) : ''}`);
  }
}

function makeAgent(overrides = {}) {
  return createAgent({
    modelBase: MODEL_BASE,
    modelName: 'qwen3.5-9b',
    gatewayBase: GATEWAY_BASE,
    city: '广州',
    today: TODAY,
    weekday: WEEKDAY,
    postJSON,
    ...overrides
  });
}

const agent = makeAgent();

// 1. 需要天气：代码预查 + 一轮成文
const r1 = await agent.suggest({ title: '明天记得去跑步' });
check('天气待办返回建议', r1.ok && r1.content.length > 0, r1);
check('天气待办分类为 outdoor', r1.trace.classification.mode === 'outdoor', r1.trace.classification);
check('预查后直接成文，轮数为 1', r1.trace.rounds === 1, r1.trace);
check('调用了 get_weather', r1.trace.toolCalls.length === 1 && r1.trace.toolCalls[0].name === 'get_weather', r1.trace.toolCalls);
check('调用来自代码预查', r1.trace.toolCalls[0].forced === true, r1.trace.toolCalls[0]);
check('工具参数合法', r1.trace.toolCalls[0].ok === true, r1.trace.toolCalls[0]);
check('日期换算正确', r1.trace.toolCalls[0].args.date === addDays(TODAY, 1), r1.trace.toolCalls[0].args);
check('跑步使用 hourly', r1.trace.toolCalls[0].args.need === 'hourly', r1.trace.toolCalls[0].args);
check('回答含具体时段', /\d{1,2}:\d{2}/.test(r1.content), r1.content);

// 2. 室内也查天气并展示，但只查当天概况
const r2 = await agent.suggest({ title: '下午三点开会，准备材料' });
check('室内待办分类为 indoor', r2.trace.classification.mode === 'indoor', r2.trace.classification);
check('室内待办一轮结束', r2.ok && r2.trace.rounds === 1, r2.trace);
check('室内待办也调用 get_weather 查当天', r2.trace.toolCalls.length === 1 && r2.trace.toolCalls[0].name === 'get_weather' && r2.trace.toolCalls[0].args.need === 'daily', r2.trace.toolCalls);
check('室内回答展示天气信息', r2.content.indexOf('℃') >= 0 && r2.content.indexOf('开会') >= 0, r2.content);

// 3. 工具网关挂掉：错误要回填给模型，流程不能崩
const brokenAgent = makeAgent({ gatewayBase: 'http://127.0.0.1:7999' });
const r3 = await brokenAgent.suggest({ title: '明天洗车' });
check('网关不可用时不抛异常', typeof r3.ok === 'boolean', r3.errorCode);
check('工具失败被记录', r3.trace.toolCalls.length === 1 && r3.trace.toolCalls[0].ok === false, r3.trace.toolCalls);
check('失败后仍拿到兜底文本', r3.ok === true && r3.content.length > 0, r3.content);
check('兜底文本不编天气数值', !/(℃|°C|％|%)/.test(r3.content), r3.content);

// 4. 模型服务挂掉：明确报错
const deadAgent = makeAgent({ modelBase: 'http://127.0.0.1:19999' });
const r4 = await deadAgent.suggest({ title: '明天洗车' });
check('模型不可达返回错误码', r4.ok === false && r4.errorCode === 'MODEL_UNREACHABLE', r4.errorCode);

// 5. 参数解析容错：网关拒绝非法日期时，错误要能回填
const r5 = await agent.suggest({ title: '后天去海边' });
check('后天换算正确', r5.trace.toolCalls[0].args.date === addDays(TODAY, 2), r5.trace.toolCalls[0].args);

console.log('');
console.log(`PASS ${pass}   FAIL ${fail}`);
process.exit(fail ? 1 : 0);
