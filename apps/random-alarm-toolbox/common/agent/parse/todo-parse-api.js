/**
 * #14 一句话待办：解析接口客户端（契约 v0.1）
 * ------------------------------------------------------------------
 * POST {gatewayBase}/v1/todo/parse
 *   - 请求带原始一句话、reference_now（Asia/Shanghai，+08:00）、timezone 和
 *     当前词库快照（lexicon-store.snapshotForParse()，空词典传 null）；
 *   - 成功响应严格校验 schema-v0.1 后再交给页面；
 *   - 服务端错误按契约映射成可操作中文提示；
 *   - 只对 MODEL_TIMEOUT / MODEL_UNREACHABLE / MODEL_NOT_READY / RATE_LIMITED
 *     和 retryable 的 5xx 重试一次（退避 500ms），4xx 参数错误不重试；
 *   - 解析结果只是"预填草稿"，是否建单由页面在用户确认保存时决定。
 */

import { postJSON } from '../http.js';
import { normalizeBase } from '../connectivity.js';

export const SCHEMA_VERSION = 'todo-parse-v0.1';
export const TIMEZONE = 'Asia/Shanghai';
export const CLIENT_TIMEOUT = 30000;
export const RETRY_DELAY_MS = 500;
export const MAX_INPUT_CHARS = 500;

const RETRYABLE_CODES = ['MODEL_TIMEOUT', 'MODEL_UNREACHABLE', 'MODEL_NOT_READY', 'RATE_LIMITED'];
const FALLBACK_TEXT = '这次没解析出来，先手动填一下';

export const ERROR_TEXT = {
  NO_GATEWAY: '还没填工具网关地址，先到连接设置里填上',
  NETWORK: '连不上工具网关，检查网关地址、Wi-Fi 和电脑上的服务',
  TIMEOUT: '解析超时了，可以重试，或先手动填写',
  SERVER: '解析服务出错了，稍后再试',
  BAD_REQUEST: '请求格式不对，重试一次',
  INPUT_EMPTY: '先写一句要做什么',
  INPUT_TOO_LONG: '一句话最多 500 字，分两次记吧',
  BAD_REFERENCE_NOW: '手机时间不对，检查系统时间后再试',
  UNSUPPORTED_TIMEZONE: 'App 和电脑上的解析服务版本不一致，先更新一下',
  UNSUPPORTED_SCHEMA: 'App 和电脑上的解析服务版本不一致，先更新一下',
  LEXICON_INVALID: '地点词典数据不符合规则，到「地点词典」检查一下',
  LEXICON_TOO_LARGE: '地点词典太大了，删掉一些词条再试',
  LEXICON_DUPLICATE_TERM: '地点词典里有重复的词，到「地点词典」修一下',
  MODEL_UNREACHABLE: '模型服务连不上，检查电脑上的模型是否启动',
  MODEL_NOT_READY: '模型还没加载好，稍后重试或手动填写',
  MODEL_TIMEOUT: '模型响应超时，稍后重试或手动填写',
  MODEL_BAD_OUTPUT: FALLBACK_TEXT,
  RATE_LIMITED: '模型有点忙，稍后再试',
  INTERNAL: '解析服务出错了，稍后再试',
  BAD_RESPONSE: '解析结果不完整，已退回手动填写'
};

export function errorText(code) {
  return ERROR_TEXT[code] || FALLBACK_TEXT;
}

export function fallbackText() {
  return FALLBACK_TEXT;
}

export function charLen(s) {
  return Array.from(String(s === undefined || s === null ? '' : s)).length;
}

function pad2(n) {
  return String(n).padStart(2, '0');
}

/**
 * 把任意时刻格式化成 Asia/Shanghai 的 ISO8601（+08:00），不依赖手机本地时区。
 * @param {Date|number|string} [value]
 */
export function toShanghaiIso(value) {
  let d;
  if (value instanceof Date) d = value;
  else if (typeof value === 'number' && Number.isFinite(value)) d = new Date(value);
  else if (typeof value === 'string' && value) {
    if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\+08:00$/.test(value)) return value;
    d = new Date(value);
  } else {
    d = new Date();
  }
  if (!d || !Number.isFinite(d.getTime())) d = new Date();
  const shifted = new Date(d.getTime() + 8 * 3600 * 1000);
  return (
    shifted.getUTCFullYear() + '-' +
    pad2(shifted.getUTCMonth() + 1) + '-' +
    pad2(shifted.getUTCDate()) + 'T' +
    pad2(shifted.getUTCHours()) + ':' +
    pad2(shifted.getUTCMinutes()) + ':' +
    pad2(shifted.getUTCSeconds()) + '+08:00'
  );
}

/** 输入校验；返回 { ok:true } 或 { ok:false, errorCode, error } */
export function validateInput(rawText) {
  const text = String(rawText === undefined || rawText === null ? '' : rawText);
  if (!text.trim()) return { ok: false, errorCode: 'INPUT_EMPTY', error: errorText('INPUT_EMPTY') };
  if (charLen(text) > MAX_INPUT_CHARS) return { ok: false, errorCode: 'INPUT_TOO_LONG', error: errorText('INPUT_TOO_LONG') };
  return { ok: true };
}

function makeRequestId() {
  return 'req-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 8);
}

/**
 * 组装契约请求。input_text 原样保留用户输入（不 trim），lexicon 为 null 表示 A 组。
 */
export function buildRequest({ inputText, referenceNow, lexicon, requestId } = {}) {
  return {
    schema_version: SCHEMA_VERSION,
    request_id: requestId || makeRequestId(),
    input_text: String(inputText === undefined || inputText === null ? '' : inputText),
    reference_now: toShanghaiIso(referenceNow),
    timezone: TIMEZONE,
    lexicon: lexicon || null
  };
}

/* ------------------------------------------------------------------ */
/* 响应校验（严格对齐 schema-v0.1）                                     */
/* ------------------------------------------------------------------ */

const STATUSES = ['ok', 'missing', 'ambiguous', 'unrecognized'];

function isObj(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

function validDate(s) {
  return /^\d{4}-\d{2}-\d{2}$/.test(String(s || ''));
}

function validHHmm(s) {
  return /^([01]\d|2[0-3]):[0-5]\d$/.test(String(s || ''));
}

/** 成功响应必须通过这里才允许预填；失败按 BAD_RESPONSE 处理 */
export function validateParseResponse(json) {
  if (!isObj(json)) return { ok: false, error: '响应不是对象' };
  if (json.schema_version !== SCHEMA_VERSION) return { ok: false, error: 'schema_version 不符' };
  if (typeof json.input_text !== 'string' || !json.input_text.length) return { ok: false, error: 'input_text 缺失' };
  if (json.timezone !== TIMEZONE) return { ok: false, error: 'timezone 不符' };
  if (typeof json.reference_now !== 'string') return { ok: false, error: 'reference_now 缺失' };
  const p = json.parse;
  if (!isObj(p)) return { ok: false, error: 'parse 缺失' };
  if (!isObj(p.item) || !isObj(p.time) || !isObj(p.location)) return { ok: false, error: 'parse 三段缺失' };
  if (['create', 'clarify', 'reject'].indexOf(p.overall_action) < 0) return { ok: false, error: 'overall_action 不符' };
  if (typeof p.confidence !== 'number' || p.confidence < 0 || p.confidence > 1) return { ok: false, error: 'confidence 不符' };

  if (STATUSES.indexOf(p.item.status) < 0) return { ok: false, error: 'item.status 不符' };
  if (!(p.item.value === null || typeof p.item.value === 'string')) return { ok: false, error: 'item.value 不符' };
  if (p.item.status === 'ok' && !String(p.item.value || '').trim()) return { ok: false, error: 'item.value 为空' };

  if (STATUSES.indexOf(p.time.status) < 0) return { ok: false, error: 'time.status 不符' };
  if (!(p.time.expression === null || typeof p.time.expression === 'string')) return { ok: false, error: 'time.expression 不符' };
  if (!(p.time.date === null || validDate(p.time.date))) return { ok: false, error: 'time.date 不符' };
  if (!(p.time.time_start === null || validHHmm(p.time.time_start))) return { ok: false, error: 'time.time_start 不符' };
  if (!(p.time.time_end === null || validHHmm(p.time.time_end))) return { ok: false, error: 'time.time_end 不符' };
  if (typeof p.time.is_relative !== 'boolean') return { ok: false, error: 'time.is_relative 不符' };
  if (typeof p.time.need_clarification !== 'boolean') return { ok: false, error: 'time.need_clarification 不符' };
  if (!(p.time.clarification_question === null || typeof p.time.clarification_question === 'string')) {
    return { ok: false, error: 'time.clarification_question 不符' };
  }

  if (STATUSES.indexOf(p.location.status) < 0) return { ok: false, error: 'location.status 不符' };
  if (!(p.location.value === null || typeof p.location.value === 'string')) return { ok: false, error: 'location.value 不符' };
  const src = p.location.source === undefined ? null : p.location.source;
  if (!(src === null || ['user_text', 'lexicon', 'unknown'].indexOf(src) >= 0)) {
    return { ok: false, error: 'location.source 不符' };
  }
  if (p.location.status === 'ok' && !String(p.location.value || '').trim()) return { ok: false, error: 'location.value 为空' };

  if (p.overall_action === 'clarify') {
    if (p.time.need_clarification !== true) return { ok: false, error: 'clarify 缺 need_clarification' };
    if (!String(p.time.clarification_question || '').trim()) return { ok: false, error: 'clarify 缺问题' };
  } else if (p.time.need_clarification !== false || p.time.clarification_question !== null) {
    return { ok: false, error: '非 clarify 却带澄清字段' };
  }
  return { ok: true };
}

/**
 * 把 parsed 结果转成表单草稿。只预填确认识别出来的字段，不猜：
 *   - 事项 ok/ambiguous 且有文本 → title
 *   - 日期与具体钟点同时存在 → dueDate + dueTime（表单只有这一种表示方式）
 *   - 只有日期没有钟点 → 只填日期，留下时间空着
 *   - 地点 ok → place
 *   - reject / missing / 解析失败 → 不填
 */
export function mapParseToDraft(json) {
  const draft = { title: '', dueDate: '', dueTime: '', place: '', recognized: [] };
  const p = json && json.parse ? json.parse : null;
  if (!p || p.overall_action === 'reject') return draft;

  if (p.item && (p.item.status === 'ok' || p.item.status === 'ambiguous') && p.item.value) {
    draft.title = String(p.item.value).trim();
    if (draft.title) draft.recognized.push('事项');
  }
  if (p.time && p.time.status !== 'missing' && p.time.status !== 'unrecognized' && validDate(p.time.date)) {
    draft.dueDate = p.time.date;
    draft.recognized.push('日期');
  }
  if (draft.dueDate && p.time && p.time.status === 'ok' && validHHmm(p.time.time_start)) {
    draft.dueTime = p.time.time_start;
    draft.recognized.push('时间');
  }
  if (p.location && p.location.status === 'ok' && p.location.value) {
    draft.place = String(p.location.value).trim();
    if (draft.place) draft.recognized.push('地点');
  }
  return draft;
}

/* ------------------------------------------------------------------ */
/* 请求与重试                                                          */
/* ------------------------------------------------------------------ */

function resultError(code, attempts, serverMessage) {
  return {
    ok: false,
    errorCode: code,
    error: errorText(code),
    retryable: RETRYABLE_CODES.indexOf(code) >= 0,
    attempts,
    serverMessage: serverMessage || ''
  };
}

function mapTransportError(e) {
  const bodyCode = e && e.body && e.body.error && e.body.error.code;
  if (bodyCode) return bodyCode;
  const status = Number(e && e.status) || 0;
  const msg = String((e && (e.message || e.errMsg)) || '');
  if ((e && e.name === 'AbortError') || /timeout|timed out|超时/i.test(msg)) return 'TIMEOUT';
  if (status >= 500) return 'SERVER';
  if (status >= 400) return 'SERVER';
  return 'NETWORK';
}

/**
 * 调用解析接口。
 * @param {string} gatewayBase 设置页里的工具网关地址（例 http://192.168.1.10:7801）
 * @param {object} options
 * @param {string} options.inputText        用户原话
 * @param {Date|number|string} [options.referenceNow] 基准时间，默认当前时刻，统一转 +08:00
 * @param {object|null} [options.lexicon]   lexicon-store.snapshotForParse()
 * @param {number} [options.timeoutMs]
 * @param {boolean} [options.retry]         默认 true；测试可关
 * @param {string} [options.requestId]
 */
export async function parseTodo(gatewayBase, options = {}) {
  const inputCheck = validateInput(options.inputText);
  if (!inputCheck.ok) {
    return { ok: false, errorCode: inputCheck.errorCode, error: inputCheck.error, retryable: false, attempts: 0 };
  }
  const base = normalizeBase(gatewayBase);
  if (!base) {
    return { ok: false, errorCode: 'NO_GATEWAY', error: errorText('NO_GATEWAY'), retryable: false, attempts: 0 };
  }

  const body = buildRequest({
    inputText: options.inputText,
    referenceNow: options.referenceNow,
    lexicon: options.lexicon,
    requestId: options.requestId
  });
  const url = base + '/v1/todo/parse';
  const timeoutMs = Number(options.timeoutMs) > 0 ? Number(options.timeoutMs) : CLIENT_TIMEOUT;
  const allowRetry = options.retry !== false;
  let attempts = 0;
  let lastCode = '';

  for (let attempt = 1; attempt <= 2; attempt += 1) {
    attempts = attempt;
    try {
      const data = await postJSON(url, body, timeoutMs);
      if (data && data.ok === false && data.error) {
        lastCode = data.error.code || 'SERVER';
        if (allowRetry && attempt < 2 && (RETRYABLE_CODES.indexOf(lastCode) >= 0 || data.error.retryable === true)) {
          await new Promise((r) => setTimeout(r, RETRY_DELAY_MS));
          continue;
        }
        return resultError(lastCode, attempts, data.error.message);
      }
      const shape = validateParseResponse(data);
      if (!shape.ok) {
        return resultError('BAD_RESPONSE', attempts, shape.error);
      }
      return { ok: true, data, errorCode: '', attempts, serverMessage: '' };
    } catch (e) {
      const bodyCode = e && e.body && e.body.error && e.body.error.code;
      lastCode = bodyCode || mapTransportError(e);
      const retryableFlag = !!(e && e.body && e.body.error && e.body.error.retryable);
      const status = Number(e && e.status) || 0;
      const retryableHere = RETRYABLE_CODES.indexOf(lastCode) >= 0 ||
        (retryableFlag && status >= 500) ||
        (lastCode === 'SERVER' && status >= 500);
      if (allowRetry && attempt < 2 && retryableHere) {
        await new Promise((r) => setTimeout(r, RETRY_DELAY_MS));
        continue;
      }
      const serverMessage = (e && e.body && e.body.error && e.body.error.message) || (e && e.message) || '';
      return resultError(bodyCode || lastCode, attempts, serverMessage);
    }
  }
  return resultError(lastCode || 'SERVER', attempts);
}
