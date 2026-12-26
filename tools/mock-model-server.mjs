/**
 * Mock 模型服务（OpenAI 兼容）
 * ------------------------------------------------------------------
 * 用途：
 *   1) 模型未就绪时，客户端可以先把整条链路跑通；
 *   2) 作为 tool_calls 格式的参考实现，模型侧可以对照返回结构；
 *   3) 配合 contract-test.mjs 自测脚手架本身（故意制造漏查/幻觉/空泛）。
 *
 * 运行：
 *   node tools/mock-model-server.mjs --port 18080
 *   MOCK_BEHAVIOR=no-tool node tools/mock-model-server.mjs      # 不调工具
 *   MOCK_BEHAVIOR=hallucinate node tools/mock-model-server.mjs  # 编造降水概率
 *   MOCK_BEHAVIOR=vague node tools/mock-model-server.mjs        # 空泛回答
 */

import http from 'node:http';
import { classifyTodo } from '../apps/random-alarm-toolbox/common/agent/parse/intent.js';
import { buildEvidence } from '../apps/random-alarm-toolbox/common/agent/harness/evidence.js';
import { DECISION_SCHEMA_VERSION } from '../apps/random-alarm-toolbox/common/agent/harness/contract.js';
import { decisionSupport } from '../apps/random-alarm-toolbox/common/agent/harness/validate.js';

const args = process.argv.slice(2);
const argOf = (name, fallback) => {
  const i = args.indexOf(name);
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
};

const PORT = Number(argOf('--port', 18080));
const MODEL = argOf('--model', 'qwen3.5-9b');
const BEHAVIOR = process.env.MOCK_BEHAVIOR || 'good';

const OUTDOOR = /跑步|晨跑|夜跑|跑|骑车|骑行|露营|爬山|爬|登山|海边|沙滩|拍照|洗车|晾|晒被子|篮球|足球|动物园|公园|带伞|穿什么|郊游|徒步|钓鱼|游泳|野餐|出门/;
const HOURLY = /几点|什么时候|时段|早上跑|晨跑|骑行上班|骑车上班|跑步/;

function readBody(req) {
  return new Promise((resolve, reject) => {
    let raw = '';
    req.on('data', (c) => {
      raw += c;
      if (raw.length > 2 * 1024 * 1024) reject(new Error('body too large'));
    });
    req.on('end', () => {
      try {
        resolve(raw ? JSON.parse(raw) : {});
      } catch (e) {
        reject(e);
      }
    });
    req.on('error', reject);
  });
}

function send(res, status, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body)
  });
  res.end(body);
}

function systemToday(messages) {
  const system = messages.find((m) => m.role === 'system');
  const m = system && /今天是 (\d{4}-\d{2}-\d{2})/.exec(system.content || '');
  return m ? m[1] : '2026-12-10';
}

function systemCity(messages) {
  const system = messages.find((m) => m.role === 'system');
  const m = system && /用户在 (\S+?)，/.exec(system.content || '');
  return m ? m[1] : '广州';
}

function addDays(iso, n) {
  const d = new Date(iso + 'T12:00:00Z');
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

/** 把"明天/后天/周六"换算成绝对日期；识别不了就取明天 */
function resolveDate(text, today) {
  if (/后天/.test(text)) return addDays(today, 2);
  if (/周末/.test(text)) {
    const base = new Date(today + 'T12:00:00Z');
    const delta = (6 - base.getUTCDay() + 7) % 7 || 7;
    return addDays(today, delta);
  }
  if (/明天|明早|明晚/.test(text)) return addDays(today, 1);
  if (/今天|今晚/.test(text)) return today;

  const weekdayMap = { 一: 1, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6, 日: 0, 天: 0 };
  const m = /(?:周|星期)([一二三四五六日天])/.exec(text);
  if (m) {
    const target = weekdayMap[m[1]];
    const base = new Date(today + 'T12:00:00Z');
    let delta = (target - base.getUTCDay() + 7) % 7;
    if (delta === 0) delta = 7;
    return addDays(today, delta);
  }
  return addDays(today, 1);
}

function todoText(messages) {
  const user = messages.find((m) => m.role === 'user');
  if (!user) return '';
  return String(user.content || '').replace(/^待办：/, '').split('\n')[0].trim();
}

function systemResolved(messages) {
  const user = messages.find((m) => m.role === 'user');
  const m = user && /resolved_date:\s*(\d{4}-\d{2}-\d{2})/.exec(user.content || '');
  return m ? m[1] : '';
}

function lastToolPayload(messages) {
  for (let i = messages.length - 1; i >= 0; i--) {
    if (messages[i].role === 'tool') {
      try {
        return JSON.parse(messages[i].content);
      } catch (e) {
        return null;
      }
    }
  }
  return null;
}

function completion(message, finish) {
  return {
    id: 'chatcmpl-mock-' + Date.now(),
    object: 'chat.completion',
    created: Math.floor(Date.now() / 1000),
    model: MODEL,
    choices: [{ index: 0, finish_reason: finish, message }],
    usage: { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 }
  };
}

function finalText(todo, payload, city) {
  if (BEHAVIOR === 'vague') return '天气不错，适合出门，注意安全。';
  if (payload && payload.ok === false) {
    return '这次没能查到天气，先按原计划安排，出门前再看一眼天气。';
  }

  const hourly = payload && Array.isArray(payload.hourly) ? payload.hourly : null;
  const missing = payload && Array.isArray(payload.missing) ? payload.missing : [];
  const asksUmbrella = /伞/.test(todo);
  const asksClothes = /穿什么|穿啥|穿衣/.test(todo);
  const asksDry = /晾|晒/.test(todo);

  let text = '';

  if (hourly) {
    text =
      `明天${city} 14–21℃，晴。建议 16:00–18:00 去，` +
      '16 点 21℃、湿度 60%，18 点 19℃、湿度 68%，越晚越凉快。';
  } else if (asksUmbrella) {
    text =
      `明天${city}晴，14–21℃。当前数据没有降水概率，判断不了要不要带伞；` +
      '按晴天准备就行，随身放把折叠伞更稳妥。';
  } else if (asksClothes) {
    text =
      `明天${city} 14–21℃，早晚偏凉。建议 09:00–11:00 出门穿薄外套，` +
      '中午到 21℃ 可以脱掉，风不大。';
  } else if (asksDry) {
    text =
      `明天${city}晴，14–21℃，湿度 62%，适合晾晒。` +
      '建议 09:00–11:00 拿出去，午后云量会多起来。';
  } else {
    text =
      `明天${city}晴，14–21℃，湿度 62%。建议 09:00–11:00 安排，` +
      '上午气温靠近 14℃，午后升到 21℃，带件薄外套。';
  }

  if (BEHAVIOR === 'hallucinate') text += '另外降水概率 20%，问题不大。';
  if (missing.includes('precip_prob') && BEHAVIOR === 'hallucinate') {
    text += '湿度 95%，比较闷。';
  }
  return text;
}

function indoorText(todo) {
  if (/开会/.test(todo)) return '下午三点开会，建议提前十分钟把材料按顺序过一遍，留出缓冲时间。';
  if (/报告|作业/.test(todo)) return '先把最难的一节写完，再回头统一排版，避免反复切换状态。';
  if (/单词/.test(todo)) return '拆成两段各二十分钟，中间起来走动一下，比一口气背完记得牢。';
  if (/电话/.test(todo)) return '先想好要说的三件事，挑对方不忙的时段打过去。';
  if (/电影/.test(todo)) return '提前确认场次，留出路上时间，别卡着开场进。';
  return '安排在精力最好的时段做，先完成最关键的一步，其余顺延。';
}

/** todo-advice-v0.2：mock 只输出结构化决策，正文交给 harness 渲染 */
function decisionFromMessages(messages, payload) {
  const today = systemToday(messages);
  const city = systemCity(messages);
  const title = todoText(messages);
  const user = messages.find((m) => m.role === 'user');
  const dm = user && /resolved_date:\s*(\d{4}-\d{2}-\d{2})/.exec(user.content || '');
  const pm = user && /resolved_period:\s*(\S+)/.exec(user.content || '');
  const resolved = dm ? dm[1] : today;
  const plan = classifyTodo({ title, city, today });
  const evidence = buildEvidence({
    resolver: { resolved_date: resolved, resolved_period: pm ? pm[1] : 'unspecified', today },
    plan,
    payloads: payload && payload.ok ? [payload] : [],
    toolError: plan.mode === 'outdoor' && !!payload && payload.ok === false
  });
  const decision = {
    schema_version: DECISION_SCHEMA_VERSION,
    verdict: 'suitable',
    focus_slots: [],
    evidence_ids: [],
    risks: [],
    actions: ['go_as_planned'],
    unknowns: evidence.requiredUnknowns.slice(),
    confidence: 0.9
  };
  if (plan.mode !== 'outdoor') return decision;
  if (evidence.verdictMustBeUnknown) {
    decision.verdict = 'unknown';
    decision.actions = [];
    return decision;
  }
  const weatherFacts = evidence.facts.filter((f) => String(f.id || '').indexOf('weather.') === 0);
  if (evidence.need === 'hourly' && evidence.focusSlotsAllowed.length) {
    const slot = evidence.focusSlotsAllowed[0];
    decision.focus_slots = [slot];
    const picked = weatherFacts.filter((f) => f.id.indexOf('.hourly.' + slot + '.') >= 0).slice(0, 4);
    decision.evidence_ids = (picked.length ? picked : weatherFacts.slice(0, 4)).map((f) => f.id);
  } else {
    decision.evidence_ids = weatherFacts.slice(0, 4).map((f) => f.id);
  }
  const support = decisionSupport(evidence, decision);
  if (support.risk.rain) {
    decision.verdict = 'caution';
    decision.risks = ['rain'];
    decision.actions = ['bring_umbrella'];
  }
  return decision;
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');

  if (req.method === 'GET' && url.pathname === '/v1/models') {
    return send(res, 200, {
      object: 'list',
      data: [{ id: MODEL, object: 'model', owned_by: 'mock' }]
    });
  }

  if (req.method !== 'POST' || url.pathname !== '/v1/chat/completions') {
    return send(res, 404, { error: { message: 'not found' } });
  }

  let body;
  try {
    body = await readBody(req);
  } catch (e) {
    return send(res, 400, { error: { message: 'invalid json' } });
  }

  if (body.stream) {
    return send(res, 400, { error: { message: 'stream not supported in mock' } });
  }

  const messages = body.messages || [];
  const todo = todoText(messages);
  const today = systemToday(messages);
  const city = systemCity(messages);
  const payload = lastToolPayload(messages);

  // harness v0.2：模型只输出 todo-advice-v0.2 决策
  if (body.response_format && body.response_format.json_schema
    && body.response_format.json_schema.name === 'todo_advice_decision') {
    return send(res, 200, completion({
      role: 'assistant',
      content: JSON.stringify(decisionFromMessages(messages, payload))
    }, 'stop'));
  }

  // 旧结构化输出（#10 P1）：模型只填 JSON schema（保留给旧脚本）
  if (body.response_format) {
    const resolved = systemResolved(messages) || today;
    const text = payload ? finalText(todo, payload, city) : indoorText(todo);
    const slots = payload && Array.isArray(payload.hourly)
      ? payload.hourly.map((h) => h && h.time).filter(Boolean)
      : [];
    const advice = {
      schema_version: 'todo-advice-v0.1',
      need_weather: !!payload,
      date: resolved,
      city: payload ? city : '',
      time_slots_used: slots,
      risk_flags: [],
      advice_text: text,
      confidence: 0.9,
      date_resolution: {
        raw_expression: 'mock',
        resolved_date: resolved,
        resolved_period: 'unspecified',
        is_relative: true,
        ambiguous: false
      }
    };
    return send(res, 200, completion({ role: 'assistant', content: JSON.stringify(advice) }, 'stop'));
  }

  // 旧协议（带 tools 的 ReAct）：第二轮已经拿到工具结果，直接出文本
  if (payload) {
    return send(res, 200, completion({ role: 'assistant', content: finalText(todo, payload, city) }, 'stop'));
  }

  const needsTool = OUTDOOR.test(todo) && BEHAVIOR !== 'no-tool' &&
    Array.isArray(body.tools) && body.tools.length > 0;

  if (needsTool) {
    const date = resolveDate(todo, today);
    const need = HOURLY.test(todo) ? 'hourly' : 'daily';
    const call = {
      id: 'call_' + Math.random().toString(16).slice(2, 8),
      type: 'function',
      function: {
        name: 'get_weather',
        arguments: JSON.stringify({ city, date, need })
      }
    };
    return send(res, 200, completion({ role: 'assistant', content: '', tool_calls: [call] }, 'tool_calls'));
  }

  return send(res, 200, completion({ role: 'assistant', content: indoorText(todo) }, 'stop'));
});

server.listen(PORT, '0.0.0.0', () => {
  console.log(`mock model server: http://0.0.0.0:${PORT}  model=${MODEL}  behavior=${BEHAVIOR}`);
});
