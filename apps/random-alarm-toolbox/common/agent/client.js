/**
 * ReAct 客户端（contract v1.0.0 §6–§7）
 * ------------------------------------------------------------------
 * 只负责"发消息 → 处理 tool_calls → 回填 → 再发"，不碰 UI、不碰存储。
 * 传输层通过 postJSON 注入，因此既能在 App 里跑，也能在 Node 里做端到端测试。
 */

import { buildSystemPrompt, buildUserMessage, TOOLS, PROMPT_VERSION } from './prompt.js';
import { sanitizeTimes, timesIn } from './times.js';
import { classifyTodo } from './intent.js';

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
    maxRounds = 3,
    maxCallsPerRound = 2,
    log = () => {}
  } = options;

  if (typeof postJSON !== 'function') {
    throw new Error('createAgent 需要注入 postJSON');
  }

  const systemMessage = {
    role: 'system',
    content: buildSystemPrompt({ today, weekday, city, tz })
  };

  async function callModel(messages, toolChoice = 'auto') {
    let res;
    try {
      res = await postJSON(
        modelBase.replace(/\/+$/, '') + '/v1/chat/completions',
        {
          model: modelName,
          messages,
          tools: TOOLS,
          tool_choice: toolChoice,
          parallel_tool_calls: false,
          // 强制关闭思考：LM Studio 的开关会被重载重置，
          // 实测 reasoning_effort=none 能让 reasoning_tokens 归零
          reasoning_effort: 'none',
          temperature: 0.7,
          top_p: 0.8,
          top_k: 20,
          max_tokens: 800,
          stream: false,
          chat_template_kwargs: { enable_thinking: false }
        },
        modelTimeoutMs
      );
    } catch (e) {
      const code = e && e.name === 'AbortError' ? AGENT_ERRORS.MODEL_TIMEOUT
        : e && e.status === 503 ? AGENT_ERRORS.MODEL_NOT_READY
          : AGENT_ERRORS.MODEL_UNREACHABLE;
      const err = new Error(e && e.message ? e.message : 'model request failed');
      err.code = code;
      throw err;
    }

    const choice = res && Array.isArray(res.choices) ? res.choices[0] : null;
    if (!choice || !choice.message) {
      const err = new Error('bad response shape');
      err.code = AGENT_ERRORS.BAD_RESPONSE;
      throw err;
    }
    return choice;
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

  /**
   * 生成一条建议。
   * @returns {{ok:boolean, content:string, errorCode:string, trace:object}}
   */
  async function suggest(todo, opts = {}) {
    const started = Date.now();
    const trace = {
      rounds: 0,
      toolCalls: [],
      latencyMs: 0,
      promptVersion: PROMPT_VERSION,
      model: modelName
    };
    const plan = classifyTodo({ title: todo.title, note: todo.note, city, today });
    trace.classification = plan;

    const payloads = [];
    const notes = [];
    let toolChoice = 'auto';
    let prefetch = null;

    if (plan.mode === 'indoor') {
      toolChoice = 'none';
      notes.push('系统判断：这是室内事项，不要调用任何工具，直接给出建议。');
    } else if (plan.mode === 'outdoor') {
      if (plan.date) {
        const args = { city: plan.city, date: plan.date, need: plan.need };
        const call = {
          id: 'call_prefetch_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
          type: 'function',
          function: { name: 'get_weather', arguments: JSON.stringify(args) }
        };
        const { entry, payload } = await callTool(call);
        entry.forced = true;
        trace.toolCalls.push(entry);
        if (payload && payload.ok) payloads.push(payload);
        trace.forcedWeather = true;
        notes.push('系统已代查本次天气，结果在随后的工具消息里。直接使用该结果写建议，不要再调用 get_weather。');
        toolChoice = 'none';
        prefetch = { call, payload };
      } else {
        toolChoice = 'none';
        notes.push('系统判断：该待办涉及户外活动，但日期超出可查询范围或无法确定（只能查今天起三天）。请直接说明查不到该日期的天气，不要编造，也不要调用工具。');
      }
    }

    const systemContent = notes.length
      ? systemMessage.content + '\n\n' + notes.join('\n')
      : systemMessage.content;
    const messages = [
      { role: 'system', content: systemContent },
      { role: 'user', content: buildUserMessage({ title: todo.title, note: todo.note, mode: opts.mode }) }
    ];

    if (prefetch) {
      messages.push({ role: 'assistant', content: '', tool_calls: [prefetch.call] });
      messages.push({ role: 'tool', tool_call_id: prefetch.call.id, content: JSON.stringify(prefetch.payload) });
    }

    for (let round = 0; round < maxRounds; round += 1) {
      trace.rounds += 1;

      let choice;
      try {
        choice = await callModel(messages, toolChoice);
      } catch (e) {
        trace.latencyMs = Date.now() - started;
        log('[agent] model failed', e.code, e.message);
        return { ok: false, content: '', errorCode: e.code || AGENT_ERRORS.MODEL_UNREACHABLE, trace };
      }

      const toolCalls = Array.isArray(choice.message.tool_calls) ? choice.message.tool_calls : [];

      if (!toolCalls.length) {
        let content = String(choice.message.content || '').trim();

        // 时刻兜底：只查过天气时才管，且用户自己写的时间不算越界
        if (payloads.length && content) {
          const allowed = new Set();
          payloads.forEach((p) => {
            const hours = p && Array.isArray(p.hourly) ? p.hourly : [];
            hours.forEach((h) => {
              if (h && h.time) allowed.add(String(h.time));
            });
          });
          timesIn(String(todo.title || '') + ' ' + String(todo.note || '')).forEach((t) => allowed.add(t));

          const guarded = sanitizeTimes(content, allowed);
          if (guarded.replaced.length) {
            trace.timeGuard = guarded.replaced;
            content = guarded.content;
          }
        }

        // 没调过工具却给出天气数值或"已为您查询"——属于编造，宁可不显示
        if (!payloads.length && content) {
          const claimsWeather = /(℃|°C|％|%)/.test(content);
          const claimsQueried = /(已为您查询|已查询|我已查|查到.*天气)/.test(content) &&
            !/(没|未|无法|不能)(有|能)?查到/.test(content);
          if (claimsWeather || claimsQueried) {
            trace.latencyMs = Date.now() - started;
            trace.noDataClaim = true;
            return { ok: false, content: '', errorCode: AGENT_ERRORS.NO_WEATHER_DATA, trace };
          }
        }

        trace.latencyMs = Date.now() - started;
        return { ok: true, content, errorCode: '', trace };
      }

      // 已经到最后一轮还在要工具：不再给机会，直接兜底
      if (round === maxRounds - 1) {
        trace.latencyMs = Date.now() - started;
        return { ok: false, content: '', errorCode: AGENT_ERRORS.MAX_ROUNDS, trace };
      }

      messages.push({
        role: 'assistant',
        content: choice.message.content || '',
        tool_calls: toolCalls
      });

      for (let i = 0; i < toolCalls.length && i < maxCallsPerRound; i += 1) {
        const tc = toolCalls[i];
        const { entry, payload } = await callTool(tc);
        trace.toolCalls.push(entry);
        if (payload && payload.ok) payloads.push(payload);
        messages.push({
          role: 'tool',
          tool_call_id: tc.id || `call_${trace.toolCalls.length}`,
          content: JSON.stringify(payload)
        });
      }
    }

    trace.latencyMs = Date.now() - started;
    return { ok: false, content: '', errorCode: AGENT_ERRORS.MAX_ROUNDS, trace };
  }

  return { suggest };
}
