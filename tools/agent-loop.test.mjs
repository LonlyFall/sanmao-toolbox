/**
 * ReAct 循环端到端测试
 * 前置：Mock 模型（18080）+ 工具网关（7801，fixture 模式）
 *   node tools/mock-model-server.mjs --port 18080
 *   node tools/tool-gateway.mjs --fixture --port 7801
 *   node tools/agent-loop.test.mjs
 */

import { createAgent } from '../apps/random-alarm-toolbox/common/agent/client.js';

const MODEL_BASE = process.env.MODEL_BASE || 'http://127.0.0.1:18080';
const GATEWAY_BASE = process.env.GATEWAY_BASE || 'http://127.0.0.1:7801';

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
    today: '2026-12-10',
    weekday: '星期四',
    postJSON,
    ...overrides
  });
}

const agent = makeAgent();

// 1. 需要天气：一轮工具 + 一轮成文
const r1 = await agent.suggest({ title: '明天记得去跑步' });
check('天气待办返回建议', r1.ok && r1.content.length > 0, r1);
check('轮数为 2', r1.trace.rounds === 2, r1.trace);
check('调用了 get_weather', r1.trace.toolCalls.length === 1 && r1.trace.toolCalls[0].name === 'get_weather', r1.trace.toolCalls);
check('工具参数合法', r1.trace.toolCalls[0].ok === true, r1.trace.toolCalls[0]);
check('日期换算正确', r1.trace.toolCalls[0].args.date === '2026-12-11', r1.trace.toolCalls[0].args);
check('回答含具体时段', /\d{1,2}:\d{2}/.test(r1.content), r1.content);

// 2. 不需要天气：一轮直出
const r2 = await agent.suggest({ title: '下午三点开会，准备材料' });
check('室内待办一轮结束', r2.ok && r2.trace.rounds === 1, r2.trace);
check('室内待办没有工具调用', r2.trace.toolCalls.length === 0, r2.trace.toolCalls);

// 3. 工具网关挂掉：错误要回填给模型，流程不能崩
const brokenAgent = makeAgent({ gatewayBase: 'http://127.0.0.1:7999' });
const r3 = await brokenAgent.suggest({ title: '明天洗车' });
check('网关不可用时不抛异常', typeof r3.ok === 'boolean', r3.errorCode);
check('工具失败被记录', r3.trace.toolCalls.length === 1 && r3.trace.toolCalls[0].ok === false, r3.trace.toolCalls);
check('失败后仍拿到兜底文本', r3.ok === true && r3.content.length > 0, r3.content);

// 4. 模型服务挂掉：明确报错
const deadAgent = makeAgent({ modelBase: 'http://127.0.0.1:19999' });
const r4 = await deadAgent.suggest({ title: '明天洗车' });
check('模型不可达返回错误码', r4.ok === false && r4.errorCode === 'MODEL_UNREACHABLE', r4.errorCode);

// 5. 参数解析容错：网关拒绝非法日期时，错误要能回填
const r5 = await agent.suggest({ title: '后天去海边' });
check('后天换算正确', r5.trace.toolCalls[0].args.date === '2026-12-12', r5.trace.toolCalls[0].args);

console.log('');
console.log(`PASS ${pass}   FAIL ${fail}`);
process.exit(fail ? 1 : 0);
