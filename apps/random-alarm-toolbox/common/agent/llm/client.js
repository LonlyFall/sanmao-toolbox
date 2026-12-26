/**
 * 待办建议客户端（harness v0.2）
 * ------------------------------------------------------------------
 * 代码主导：
 *   1) classifyTodo 判断室内/户外；resolveTodoDate 算日期；
 *   2) 户外由代码先查天气（不交给模型决定是否查）；
 *   3) buildEvidence 把日期/地点/天气归一成 facts + gaps + required_unknowns；
 *   4) 模型只输出 todo-advice-v0.2「决策」JSON（没有 advice_text）；
 *   5) validateDecision 校验引用/时段/结论/风险/行动，失败走确定性兜底；
 *   6) renderDecision 用「决策 + 事实」确定性生成正文。
 *
 * 必须判 unknown 的场景（无 hourly / 诉求时段无数据 / 超出可查范围 /
 * 天气工具失败）由代码直接给确定性结果，不再问模型。
 */

import { buildSystemPrompt, buildUserMessage, PROMPT_VERSION } from './prompt.js';
import { classifyTodo } from '../parse/intent.js';
import { resolveTodoDate, addDays } from '../parse/date-resolver.js';
import { parseAdvice, clarifyText } from './advice.js';
import { buildEvidence, buildEvidencePrompt } from '../harness/evidence.js';
import { DECISION_SCHEMA, DECISION_SCHEMA_VERSION } from '../harness/contract.js';
import { validateDecision } from '../harness/validate.js';
import { renderDecision, fallbackDecision } from '../harness/render.js';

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
      // 结构化决策可复现：用贪心解码，避免同一输入在严格门禁里随机冒出新错误
      temperature: 0,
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
      timeGuard: [],
      dateGuard: [],
      harness: { version: DECISION_SCHEMA_VERSION }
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

    // harness 证据层：所有信息在这里归一成 facts + gaps，模型只读不取
    const evidence = buildEvidence({
      resolver: resolution,
      plan,
      payloads,
      place: todo.place,
      toolError,
      outOfRange
    });
    trace.harness = {
      version: DECISION_SCHEMA_VERSION,
      facts: evidence.facts.length,
      gaps: evidence.gaps.length,
      requiredUnknowns: evidence.requiredUnknowns.slice(),
      focusSlotsAllowed: evidence.focusSlotsAllowed.slice(),
      verdictMustBeUnknown: evidence.verdictMustBeUnknown,
      dataStatus: evidence.dataStatus
    };

    // 代码已经知道必须判 unknown（无 hourly / 时段无数据 / 超出范围 / 工具失败）：
    // 不用再叫模型猜，直接用确定性决策渲染，并说明缺的是什么。
    if (plan.mode === 'outdoor' && evidence.verdictMustBeUnknown) {
      const decision = fallbackDecision(evidence);
      const check = validateDecision({ decision, evidence, plan });
      if (check.ok) {
        const rendered = renderDecision({
          decision,
          evidence,
          resolver: resolution,
          tone,
          mode: opts.mode === 'compact' ? 'compact' : 'daily',
          title: todo.title
        });
        trace.action = 'advice_unknown';
        trace.verdict = decision.verdict;
        trace.unknowns = decision.unknowns.slice();
        trace.risks = [];
        trace.actions = decision.actions.slice();
        trace.evidenceIds = [];
        trace.riskFlags = decision.unknowns.slice();
        trace.dataStatus = rendered.dataStatus;
        trace.harnessNotes = rendered.notes;
        trace.schemaOk = true;
        trace.degraded = '';
        trace.latencyMs = Date.now() - started;
        return { ok: true, content: rendered.content, errorCode: '', trace };
      }
    }

    const notes = [];
    if (plan.mode === 'indoor') {
      notes.push('系统判断：室内事项，本次没有天气数据。按规则 8 输出决策。');
    } else if (plan.mode === 'outdoor') {
      if (payloads.length) {
        notes.push('系统已代查天气，事实见 Evidence；只能引用其中的 fact id。');
      } else if (toolError) {
        notes.push('系统尝试查询天气但失败了；只能按 Evidence 输出决策。');
      } else {
        notes.push('待办日期超出可查的三天范围；只能按 Evidence 输出决策。');
      }
    }

    const evidenceText = buildEvidencePrompt(evidence);
    const messages = [
      {
        role: 'system',
        content: systemMessage.content
          + (notes.length ? '\n\n' + notes.join('\n') : '')
          + '\n\n' + evidenceText
      },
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

    // 第一次结构化调用：只收 todo-advice-v0.2 决策（没有 advice_text 字段）
    let choice;
    try {
      trace.rounds += 1;
      choice = await callModel(messages, { schema: DECISION_SCHEMA });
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
        content: '上面的回答不是合法 JSON。请只输出一个符合 todo-advice-v0.2 的 JSON 对象，不要代码块，不要额外文字。'
      });
      try {
        trace.rounds += 1;
        choice = await callModel(messages, { schema: DECISION_SCHEMA });
        parsed = parseAdvice(choice.message.content);
      } catch (e) {
        trace.latencyMs = Date.now() - started;
        return { ok: false, content: '', errorCode: e.code || AGENT_ERRORS.MODEL_UNREACHABLE, trace };
      }
    }

    let decision = null;
    let usedFallback = false;
    if (!parsed.ok) {
      trace.schemaOk = false;
      trace.degraded = 'schema_invalid';
      usedFallback = true;
    } else {
      trace.modelDecision = parsed.json;
      const check = validateDecision({ decision: parsed.json, evidence, plan });
      trace.schemaOk = check.schemaValid !== false;
      trace.riskFlags = check.riskFlags || [];
      trace.timeGuard = check.timeGuard || [];
      trace.dateGuard = check.dateGuard || [];
      if (check.ok) {
        decision = parsed.json;
        trace.degraded = '';
      } else {
        trace.degraded = check.degraded || 'schema_invalid';
        usedFallback = true;
      }
    }

    // 校验失败 / JSON 两次都不合法 → 确定性兜底决策（仍然只引用 facts）
    if (!decision) decision = fallbackDecision(evidence);
    let rendered = renderDecision({
      decision,
      evidence,
      resolver: resolution,
      tone,
      mode: opts.mode === 'compact' ? 'compact' : 'daily',
      title: todo.title
    });
    let content = rendered.content;

    trace.verdict = decision.verdict;
    trace.risks = decision.risks.slice();
    trace.actions = decision.actions.slice();
    trace.unknowns = decision.unknowns.slice();
    trace.evidenceIds = decision.evidence_ids.slice();
    trace.dataStatus = rendered.dataStatus;
    trace.harnessNotes = rendered.notes;
    trace.fallback = usedFallback;
    trace.harness = Object.assign({}, trace.harness, {
      verdict: decision.verdict,
      risks: decision.risks.slice(),
      actions: decision.actions.slice(),
      unknowns: decision.unknowns.slice(),
      evidenceIds: decision.evidence_ids.slice(),
      fallback: usedFallback
    });

    // 最后一道：渲染结果不合法或空 → 再用确定性兜底决策渲染一次
    if (!content || /^\s*[{[]/.test(content)) {
      trace.schemaOk = false;
      if (!trace.degraded) trace.degraded = 'format_invalid';
      rendered = renderDecision({
        decision: fallbackDecision(evidence),
        evidence,
        resolver: resolution,
        tone,
        mode: opts.mode === 'compact' ? 'compact' : 'daily',
        title: todo.title
      });
      content = rendered.content;
    }

    trace.latencyMs = Date.now() - started;
    return { ok: true, content, errorCode: '', trace };
  }

  return { suggest };
}
