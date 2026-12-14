/**
 * 待办建议客户端（#10 P1）
 * ------------------------------------------------------------------
 * 代码主导：
 *   1) classifyTodo 判断室内/户外；
 *   2) resolveTodoDate 用代码算日期（待办日期优先，缺日期按今天）；
 *   3) 户外由代码先查天气（不交给模型决定是否查）；
 *   4) 模型只输出 todo-advice-v0.1 JSON schema；
 *   5) 代码校验日期/字段/数值/钟点，失败走确定性降级模板；
 *   6) 正文由代码渲染（A 安全模板默认，B 灰度语气默认关）。
 *
 * 不再把"是否调用工具"交给模型：日期与分类已经是确定性的，
 * 模型乱调工具只会引入参数非法与漏查。
 */

import { buildSystemPrompt, buildUserMessage, PROMPT_VERSION } from './prompt.js';
import { classifyTodo } from '../parse/intent.js';
import { resolveTodoDate, addDays } from '../parse/date-resolver.js';
import {
  ADVICE_SCHEMA,
  parseAdvice,
  validateAdvice,
  renderAdvice,
  safeFallback,
  clarifyText
} from './advice.js';

export const AGENT_ERRORS = {
  MODEL_UNREACHABLE: 'MODEL_UNREACHABLE',
  MODEL_NOT_READY: 'MODEL_NOT_READY',
  MODEL_TIMEOUT: 'MODEL_TIMEOUT',
  BAD_RESPONSE: 'BAD_RESPONSE',
  MAX_ROUNDS: 'MAX_ROUNDS',
  BAD_ARGS: 'BAD_ARGS',
  NO_WEATHER_DATA: 'NO_WEATHER_DATA'
};

function parseArgs(raw) {
  if (raw && typeof raw === 'object') return raw;
  try {
    const v = JSON.parse(String(raw || '{}'));
    return v && typeof v === 'object' ? v : null;
  } catch (e) {
    return null;
  }
}

/**
 * @param {object} options
 * @param {string} options.modelBase     例 http://192.168.1.10:1234
 * @param {string} options.modelName     例 qwen3.5-9b
 * @param {string} options.gatewayBase   例 http://192.168.1.10:7801
 * @param {string} options.city
 * @param {string} options.today         YYYY-MM-DD
 * @param {string} options.weekday       星期X
 * @param {'A'|'B'} [options.tone]       语气档：A 安全模板（默认），B 灰度口语
 * @param {boolean} [options.jsonSchema] 是否启用 response_format（默认 true，失败自动退回）
 * @param {(url:string, body:any, timeoutMs:number) => Promise<any>} options.postJSON
 */
export function createAgent(options) {
  const {
    modelBase,
    modelName,
    gatewayBase,
    city,
    today,
    weekday,
    tz = 'Asia/Shanghai',
    postJSON,
    modelTimeoutMs = 60000,
    toolTimeoutMs = 8000,
    log = () => {}
  } = options;

  if (typeof postJSON !== 'function') {
    throw new Error('createAgent 需要注入 postJSON');
  }

  const tone = options.tone === 'B' ? 'B' : 'A';
  const jsonSchema = options.jsonSchema !== false;
  const toneNote = tone === 'B'
    ? '语气：自然口语，像朋友提醒；事实、日期与数值不得变化。'
    : '语气：克制、清晰，像安全模板；先给结论，再给一两条可执行安排。';

  const systemMessage = {
    role: 'system',
    content: buildSystemPrompt({ today, weekday, city, tz }) + '\n\n' + toneNote
  };

  async function callModel(messages, opts = {}) {
    const body = {
      model: modelName,
      messages,
      // 强制关闭思考：LM Studio 的开关会被重载重置，
      // 实测 reasoning_effort=none 能让 reasoning_tokens 归零
      reasoning_effort: 'none',
      temperature: 0.5,
      top_p: 0.8,
      top_k: 20,
      max_tokens: 1000,
      stream: false,
      chat_template_kwargs: { enable_thinking: false }
    };
    if (opts.schema && jsonSchema) {
      body.response_format = { type: 'json_schema', json_schema: opts.schema };
    }

    const url = modelBase.replace(/\/+$/, '') + '/v1/chat/completions';
    let res;
    try {
      res = await postJSON(url, body, modelTimeoutMs);
    } catch (e) {
      // 旧版 LM Studio 不认识 response_format：去掉后重试一次
      if (body.response_format && e && e.status >= 400 && e.status < 500) {
        delete body.response_format;
        try {
          res = await postJSON(url, body, modelTimeoutMs);
        } catch (e2) {
          throw normalizeModelError(e2);
        }
      } else {
        throw normalizeModelError(e);
      }
    }

    const choice = res && Array.isArray(res.choices) ? res.choices[0] : null;
    if (!choice || !choice.message) {
      const err = new Error('bad response shape');
      err.code = AGENT_ERRORS.BAD_RESPONSE;
      throw err;
    }
    return choice;
  }

  function normalizeModelError(e) {
    const code = e && e.name === 'AbortError' ? AGENT_ERRORS.MODEL_TIMEOUT
      : e && e.status === 503 ? AGENT_ERRORS.MODEL_NOT_READY
        : e && e.status === 400 ? AGENT_ERRORS.BAD_RESPONSE
          : AGENT_ERRORS.MODEL_UNREACHABLE;
    const err = new Error(e && e.message ? e.message : 'model request failed');
    err.code = code;
    err.status = e && e.status;
    return err;
  }

  async function callTool(toolCall) {
    const name = toolCall && toolCall.function ? String(toolCall.function.name || '') : '';
    const started = Date.now();
    const base = {
      name,
      args: null,
      ok: false,
      errorCode: '',
      latencyMs: 0
    };

    if (name !== 'get_weather') {
      base.errorCode = 'UNKNOWN_TOOL';
      base.latencyMs = Date.now() - started;
      return { entry: base, payload: { ok: false, error: { code: 'BAD_REQUEST', message: '未知工具 ' + name } } };
    }

    const args = parseArgs(toolCall.function.arguments);
    if (!args) {
      base.errorCode = AGENT_ERRORS.BAD_ARGS;
      base.latencyMs = Date.now() - started;
      return { entry: base, payload: { ok: false, error: { code: 'BAD_REQUEST', message: 'arguments 不是合法 JSON' } } };
    }
    base.args = args;

    try {
      const payload = await postJSON(gatewayBase.replace(/\/+$/, '') + '/tools/get_weather', args, toolTimeoutMs);
      base.ok = !!(payload && payload.ok);
      base.errorCode = base.ok ? '' : (payload && payload.error ? payload.error.code : 'UPSTREAM_ERROR');
      base.latencyMs = Date.now() - started;
      return { entry: base, payload };
    } catch (e) {
      base.errorCode = e && e.name === 'AbortError' ? 'UPSTREAM_TIMEOUT' : 'UPSTREAM_ERROR';
      base.latencyMs = Date.now() - started;
      return {
        entry: base,
        payload: { ok: false, error: { code: base.errorCode, message: '天气服务请求失败' } }
      };
    }
  }

  function weatherArgs(date, need, plan) {
    return { city: plan.city, date, need };
  }

  async function prefetch(plan, date, need, trace) {
    const call = {
      id: 'call_prefetch_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
      type: 'function',
      function: { name: 'get_weather', arguments: JSON.stringify(weatherArgs(date, need, plan)) }
    };
    const { entry, payload } = await callTool(call);
    entry.forced = true;
    trace.toolCalls.push(entry);
    return { call, payload };
  }

  /**
   * 生成一条建议。
   * @param {{title:string, note?:string, dueAt?:number}} todo
   * @returns {{ok:boolean, content:string, errorCode:string, trace:object}}
   */
  async function suggest(todo, opts = {}) {
    const started = Date.now();
    const trace = {
      rounds: 0,
      toolCalls: [],
      latencyMs: 0,
      promptVersion: PROMPT_VERSION,
      model: modelName,
      tone,
      action: 'advice',
      schemaOk: true,
      degraded: '',
      riskFlags: [],
      dateGuard: []
    };

    const plan = classifyTodo({ title: todo.title, note: todo.note, city, today });
    trace.classification = plan;

    const resolution = resolveTodoDate({
      title: todo.title,
      note: todo.note,
      today,
      dueAt: todo.dueAt
    });
    trace.dateResolution = resolution;

    // 日期歧义（周末/过两天）：先查可查的候选日天气，再给澄清问句
    if (resolution.ambiguous) {
      const payloads = [];
      if (plan.mode === 'outdoor') {
        const latest = addDays(today, 2);
        for (const d of resolution.candidates || []) {
          if (d >= today && d <= latest) {
            const { payload } = await prefetch(plan, d, plan.need, trace);
            if (payload && payload.ok) payloads.push(payload);
          }
        }
      }
      trace.rounds = 0;
      trace.action = 'clarify';
      trace.riskFlags = ['date_ambiguous'];
      trace.latencyMs = Date.now() - started;
      return {
        ok: true,
        content: clarifyText({ resolver: resolution, payloads, tone }),
        errorCode: '',
        trace
      };
    }

    // 户外：代码先查天气，模型不碰工具
    const payloads = [];
    let toolError = false;
    let outOfRange = false;
    let prefetched = null;

    if (plan.mode === 'outdoor') {
      const date = resolution.resolved_date;
      const latest = addDays(today, 2);
      if (date && date >= today && date <= latest) {
        prefetched = await prefetch(plan, date, plan.need, trace);
        if (prefetched.payload && prefetched.payload.ok) payloads.push(prefetched.payload);
        else toolError = true;
      } else {
        outOfRange = true;
      }
    }

    const notes = [];
    if (plan.mode === 'indoor') {
      notes.push('系统判断：室内事项，本次没有天气数据。advice_text 不要写天气数值。');
    } else if (plan.mode === 'outdoor') {
      if (payloads.length) {
        notes.push('系统已代查天气，数据在随后的工具消息里；advice_text 只能使用这些数据。');
      } else if (toolError) {
        notes.push('系统尝试查询天气但失败了；advice_text 不要写天气数值或“已查询”。');
      } else {
        notes.push('待办日期超出可查的三天范围；advice_text 不要写天气数值，直说查不到。');
      }
    }

    const messages = [
      { role: 'system', content: notes.length ? systemMessage.content + '\n\n' + notes.join('\n') : systemMessage.content },
      {
        role: 'user',
        content: buildUserMessage({
          title: todo.title,
          note: todo.note,
          place: todo.place,
          dueAt: todo.dueAt || null,
          classify: plan.mode,
          mode: opts.mode,
          resolution,
          today
        })
      }
    ];

    if (prefetched) {
      messages.push({ role: 'assistant', content: '', tool_calls: [prefetched.call] });
      messages.push({ role: 'tool', tool_call_id: prefetched.call.id, content: JSON.stringify(prefetched.payload) });
    }

    // 第一次结构化调用
    let choice;
    try {
      trace.rounds += 1;
      choice = await callModel(messages, { schema: ADVICE_SCHEMA });
    } catch (e) {
      trace.latencyMs = Date.now() - started;
      log('[agent] model failed', e.code, e.message);
      return { ok: false, content: '', errorCode: e.code || AGENT_ERRORS.MODEL_UNREACHABLE, trace };
    }

    let parsed = parseAdvice(choice.message.content);

    // JSON 不合法：用同一条 schema 修复一次
    if (!parsed.ok) {
      messages.push({ role: 'assistant', content: String(choice.message.content || '') });
      messages.push({
        role: 'user',
        content: '上面的回答不是合法 JSON。请只输出一个符合 todo-advice-v0.1 的 JSON 对象，不要代码块，不要额外文字。'
      });
      try {
        trace.rounds += 1;
        choice = await callModel(messages, { schema: ADVICE_SCHEMA });
        parsed = parseAdvice(choice.message.content);
      } catch (e) {
        trace.latencyMs = Date.now() - started;
        return { ok: false, content: '', errorCode: e.code || AGENT_ERRORS.MODEL_UNREACHABLE, trace };
      }
    }

    let content = '';
    if (!parsed.ok) {
      trace.schemaOk = false;
      trace.degraded = 'schema_invalid';
      content = safeFallback({ resolver: resolution, plan, payloads, title: todo.title, code: 'schema_invalid' });
    } else {
      trace.adviceJson = parsed.json;
      const check = validateAdvice({
        json: parsed.json,
        resolver: resolution,
        plan,
        payloads,
        title: todo.title,
        note: todo.note,
        place: todo.place
      });
      trace.schemaOk = check.schemaValid !== false;
      trace.riskFlags = check.riskFlags || [];
      trace.timeGuard = check.timeGuard || [];
      trace.dateGuard = check.dateGuard || [];
      trace.modelDate = parsed.json.date_resolution && parsed.json.date_resolution.resolved_date;
      trace.modelDateField = parsed.json.date;

      if (check.errorCode === AGENT_ERRORS.NO_WEATHER_DATA) {
        trace.latencyMs = Date.now() - started;
        trace.noDataClaim = true;
        return { ok: false, content: '', errorCode: AGENT_ERRORS.NO_WEATHER_DATA, trace };
      }

      if (!check.ok) {
        trace.degraded = check.degraded || 'schema_invalid';
        content = safeFallback({
          resolver: resolution,
          plan,
          payloads,
          title: todo.title,
          code: trace.degraded
        });
      } else {
        trace.degraded = check.degraded || '';
        content = renderAdvice({ tone, resolver: resolution, adviceText: check.adviceText });
      }
    }

    // 最后一道：正文不合法或空 → 确定性模板
    if (!content || /^\s*[{[]/.test(content)) {
      trace.schemaOk = false;
      if (!trace.degraded) trace.degraded = 'format_invalid';
      content = safeFallback({ resolver: resolution, plan, payloads, title: todo.title, code: trace.degraded });
    }

    trace.latencyMs = Date.now() - started;
    return { ok: true, content, errorCode: '', trace };
  }

  return { suggest };
}
