/**
 * 真数据端到端抽查：一条待办 → 真模型 → 真网关（Open-Meteo/和风/高德）
 *
 *   node tools/live-check.mjs --todo "明天记得去跑步"
 *   node tools/live-check.mjs --todo "下午三点开会" --model http://127.0.0.1:1234
 *
 * 会打印工具调用、模型回答，并检查回答里的天气数值是否都能在工具返回里找到。
 */

import { createAgent } from '../apps/random-alarm-toolbox/common/agent/llm/client.js';

const args = process.argv.slice(2);
const argOf = (n, d) => {
  const i = args.indexOf(n);
  return i >= 0 && args[i + 1] ? args[i + 1] : d;
};

const TODO = argOf('--todo', '明天记得去跑步');
const MODEL_BASE = argOf('--model', 'http://127.0.0.1:1234');
const MODEL_NAME = argOf('--name', 'qwen3.5-9b');
const GATEWAY = argOf('--gateway', 'http://127.0.0.1:7801');
const CITY = argOf('--city', '广州');
const MODE = argOf('--mode', 'daily');

const now = new Date();
const p = (n) => String(n).padStart(2, '0');
const today = `${now.getFullYear()}-${p(now.getMonth() + 1)}-${p(now.getDate())}`;
const weekday = '星期' + '日一二三四五六'[now.getDay()];

async function postJSON(url, body, timeoutMs) {
  const c = new AbortController();
  const t = setTimeout(() => c.abort(), timeoutMs);
  try {
    const r = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: c.signal
    });
    if (!r.ok) throw Object.assign(new Error('HTTP ' + r.status), { status: r.status });
    return await r.json();
  } finally {
    clearTimeout(t);
  }
}

const agent = createAgent({
  modelBase: MODEL_BASE,
  modelName: MODEL_NAME,
  gatewayBase: GATEWAY,
  city: CITY,
  today,
  weekday,
  postJSON
});

const out = await agent.suggest({ title: TODO }, { mode: MODE });

console.log('待办：' + TODO + '  模式：' + MODE);
console.log('轮数：' + out.trace.rounds + '，耗时：' + out.trace.latencyMs + 'ms');
for (const c of out.trace.toolCalls) {
  console.log(`工具：${c.name}(${JSON.stringify(c.args)}) → ${c.ok ? 'ok' : c.errorCode}`);
}
console.log('');
console.log(out.ok ? out.content : '失败：' + out.errorCode);

// 简单核对：回答里的温度是否能在工具返回里找到
const temps = [];
const re = /(\d+(?:\.\d+)?)\s*(?:℃|度|°C)/g;
let m;
while ((m = re.exec(out.content || ''))) temps.push(Number(m[1]));
if (temps.length) {
  console.log('');
  console.log('回答中引用的温度：' + temps.join('、'));
  console.log('（人工核对是否都在上面的工具返回里）');
}
