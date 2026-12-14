/**
 * #14 一句话待办解析服务（契约 v0.1）
 * ------------------------------------------------------------------
 * 端点：POST /v1/todo/parse（挂在工具网关 7801 同一进程内）
 * 流程：
 *   1) 校验请求（错误码与 HTTP 状态严格按契约 §8.2）；
 *   2) 渲染系统提示词：reference_now / Asia/Shanghai / 日期参照表 / 请求里的词库快照；
 *      服务端不读词库数据库，A/B 只差请求里的 lexicon；
 *   3) 调用本机 OpenAI 兼容模型服务，最多重试一次（仅超时/连不上/未就绪/格式错误）；
 *   4) 确定性归一：时间与相对日期由 todo-parse-time 按 reference_now 计算；
 *      词典映射只用本次请求里的快照；提醒语不进入事项；
 *   5) 输出严格对齐 schema-v0.1（顶层回显由服务端写死，字段白名单裁剪，可选字段补 null）。
 * 成功响应体就是 schema 对象；失败是 { ok:false, error:{code,message,retryable,details?} }。
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { extractTime, referenceNowParts, dateTable, weekdayCn, addDays } from './todo-parse-time.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));

export const PARSE_PATH = '/v1/todo/parse';
export const PARSE_SCHEMA_VERSION = 'todo-parse-v0.1';
export const PARSE_PROMPT_VERSION = 'todo-parse-prompt-v0.1';
export const PARSE_TIMEZONE = 'Asia/Shanghai';
export const MAX_INPUT_CHARS = 500;
export const MAX_REQUEST_ID_CHARS = 64;
export const MAX_LEXICON_ENTRIES = 500;
export const MAX_LEXICON_BYTES = 64 * 1024;
export const MAX_QUESTION_CHARS = 40;

export const FROZEN_SCHEMA = JSON.parse(
  fs.readFileSync(path.join(HERE, 'schemas', 'todo-parse-v0.1.json'), 'utf-8')
);

export const ERROR_STATUS = {
  BAD_REQUEST: 400,
  INPUT_EMPTY: 400,
  INPUT_TOO_LONG: 400,
  BAD_REFERENCE_NOW: 400,
  UNSUPPORTED_TIMEZONE: 400,
  UNSUPPORTED_SCHEMA: 422,
  LEXICON_INVALID: 400,
  LEXICON_TOO_LARGE: 413,
  LEXICON_DUPLICATE_TERM: 400,
  MODEL_UNREACHABLE: 503,
  MODEL_NOT_READY: 503,
  MODEL_TIMEOUT: 504,
  MODEL_BAD_OUTPUT: 502,
  RATE_LIMITED: 429,
  INTERNAL: 500
};

const RETRYABLE_ERRORS = new Set([
  'MODEL_UNREACHABLE',
  'MODEL_NOT_READY',
  'MODEL_TIMEOUT',
  'RATE_LIMITED',
  'INTERNAL'
]);

const STATUS_ENUM = ['ok', 'missing', 'ambiguous', 'unrecognized'];
const LOCATION_SOURCES = ['user_text', 'lexicon', 'gps_candidate', 'unknown'];
const LEXICON_TYPES = ['place', 'person', 'org', 'item', 'time_alias', 'other'];
const LEXICON_SOURCES = ['user', 'system', 'import'];
const ACTIONS = ['create', 'clarify', 'reject'];
const TIME_ALIAS_RE = /^([01]\d|2[0-3]):([0-5]\d)(?:-([01]\d|2[0-3]):([0-5]\d))?$/;
const SHANGHAI_ISO_RE = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d{1,9})?\+08:00$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const HHMM_RE = /^([01]\d|2[0-3]):[0-5]\d$/;

function isPlainObject(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

export function charLen(s) {
  return Array.from(String(s === undefined || s === null ? '' : s)).length;
}

function pad2(n) {
  return String(n).padStart(2, '0');
}

function validYmd(iso) {
  if (!DATE_RE.test(String(iso || ''))) return false;
  const y = Number(iso.slice(0, 4));
  const m = Number(iso.slice(5, 7));
  const d = Number(iso.slice(8, 10));
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

export function errorEnvelope(code, message, details) {
  const error = {
    code,
    message: String(message || code),
    retryable: RETRYABLE_ERRORS.has(code)
  };
  if (details !== undefined && details !== null) error.details = details;
  return { ok: false, error };
}

function errorResult(code, message, details) {
  return { status: ERROR_STATUS[code] || 500, body: errorEnvelope(code, message, details) };
}

const ERROR_MESSAGES = {
  BAD_REQUEST: '请求体不是合法 JSON 对象',
  INPUT_EMPTY: 'input_text 不能为空',
  INPUT_TOO_LONG: 'input_text 超过 500 字符',
  BAD_REFERENCE_NOW: 'reference_now 必须是含 +08:00 偏移的 ISO8601 时间',
  UNSUPPORTED_TIMEZONE: 'timezone 只支持 Asia/Shanghai',
  UNSUPPORTED_SCHEMA: '只支持 todo-parse-v0.1',
  LEXICON_INVALID: 'lexicon 字段不符合契约',
  LEXICON_TOO_LARGE: 'lexicon 超过 500 条或 64KB',
  LEXICON_DUPLICATE_TERM: 'lexicon 内 term 重复',
  MODEL_UNREACHABLE: '模型服务连不上',
  MODEL_NOT_READY: '模型服务还没准备好',
  MODEL_TIMEOUT: '模型调用超时',
  MODEL_BAD_OUTPUT: '模型重试后仍没有返回合法结果',
  RATE_LIMITED: '模型服务繁忙，请稍后重试',
  INTERNAL: '解析服务内部错误'
};

/* ------------------------------------------------------------------ */
/* 请求校验                                                            */
/* ------------------------------------------------------------------ */

function validateLexicon(raw) {
  if (raw === undefined || raw === null) return { ok: true, value: null };
  if (!isPlainObject(raw)) return errorResult('LEXICON_INVALID', 'lexicon 必须是对象或 null');

  let bytes = 0;
  try {
    bytes = Buffer.byteLength(JSON.stringify(raw), 'utf8');
  } catch (e) {
    return errorResult('LEXICON_INVALID', 'lexicon 无法序列化');
  }
  if (bytes > MAX_LEXICON_BYTES) {
    return errorResult('LEXICON_TOO_LARGE', 'lexicon 序列化后超过 64KB', { bytes, limit_bytes: MAX_LEXICON_BYTES });
  }

  if (typeof raw.version !== 'string' || !raw.version.trim() || charLen(raw.version.trim()) > 64) {
    return errorResult('LEXICON_INVALID', 'lexicon.version 必须是 1–64 字符的字符串');
  }
  if (LEXICON_SOURCES.indexOf(raw.source) < 0) {
    return errorResult('LEXICON_INVALID', 'lexicon.source 只能是 user / system / import');
  }
  if (typeof raw.updated_at !== 'string' || !SHANGHAI_ISO_RE.test(raw.updated_at)) {
    return errorResult('LEXICON_INVALID', 'lexicon.updated_at 必须是含 +08:00 的 ISO8601 时间');
  }
  if (!Array.isArray(raw.entries)) {
    return errorResult('LEXICON_INVALID', 'lexicon.entries 必须是数组');
  }
  if (raw.entries.length > MAX_LEXICON_ENTRIES) {
    return errorResult('LEXICON_TOO_LARGE', 'lexicon 超过 500 条', { entries: raw.entries.length, limit_entries: MAX_LEXICON_ENTRIES });
  }

  const entries = [];
  const seen = new Set();
  for (let i = 0; i < raw.entries.length; i += 1) {
    const e = raw.entries[i];
    if (!isPlainObject(e)) return errorResult('LEXICON_INVALID', '词条必须是对象', { index: i });
    if (e.id !== undefined && typeof e.id !== 'string') {
      return errorResult('LEXICON_INVALID', '词条 id 必须是字符串', { index: i });
    }
    if (typeof e.term !== 'string') return errorResult('LEXICON_INVALID', '词条 term 必须是字符串', { index: i });
    const term = e.term.trim();
    if (charLen(term) < 1 || charLen(term) > 20) {
      return errorResult('LEXICON_INVALID', '词条 term 长度必须是 1–20 字符', { index: i });
    }
    if (typeof e.meaning !== 'string') return errorResult('LEXICON_INVALID', '词条 meaning 必须是字符串', { index: i });
    const meaning = e.meaning.trim();
    if (charLen(meaning) < 1 || charLen(meaning) > 80) {
      return errorResult('LEXICON_INVALID', '词条 meaning 长度必须是 1–80 字符', { index: i });
    }
    if (LEXICON_TYPES.indexOf(e.type) < 0) {
      return errorResult('LEXICON_INVALID', '词条 type 不在允许的枚举内', { index: i });
    }
    if (e.type === 'time_alias') {
      const m = TIME_ALIAS_RE.exec(meaning);
      const ordered = !m || !m[3] || m[1] + m[2] < m[3] + m[4];
      if (!m || !ordered) {
        return errorResult('LEXICON_INVALID', 'time_alias 的 meaning 必须是 HH:mm 或 HH:mm-HH:mm', { index: i });
      }
    }
    let tags = [];
    if (e.tags !== undefined && e.tags !== null) {
      if (!Array.isArray(e.tags)) return errorResult('LEXICON_INVALID', '词条 tags 必须是数组', { index: i });
      if (e.tags.length > 5) return errorResult('LEXICON_INVALID', '词条 tags 最多 5 个', { index: i });
      for (const t of e.tags) {
        if (typeof t !== 'string') return errorResult('LEXICON_INVALID', '标签必须是字符串', { index: i });
        const tt = t.trim();
        if (charLen(tt) < 1 || charLen(tt) > 12) {
          return errorResult('LEXICON_INVALID', '每个标签长度必须是 1–12 字符', { index: i });
        }
        tags.push(tt);
      }
    }
    if (!Number.isInteger(e.version) || e.version < 1) {
      return errorResult('LEXICON_INVALID', '词条 version 必须是从 1 开始的整数', { index: i });
    }
    if (seen.has(term)) {
      return errorResult('LEXICON_DUPLICATE_TERM', '同一快照内 term 去首尾空格后必须唯一', { index: i });
    }
    seen.add(term);
    const entry = { term, meaning, type: e.type, tags, version: e.version };
    if (typeof e.id === 'string') entry.id = e.id;
    entries.push(entry);
  }

  return {
    ok: true,
    value: { version: raw.version.trim(), source: raw.source, updated_at: raw.updated_at, entries }
  };
}

/**
 * 校验解析请求；通过返回 { ok:true, value:{...} }，失败返回 { ok:false, result:{status,body} }。
 */
export function validateParseRequest(input) {
  if (!isPlainObject(input)) {
    return { ok: false, result: errorResult('BAD_REQUEST', ERROR_MESSAGES.BAD_REQUEST) };
  }

  if (input.schema_version !== undefined && input.schema_version !== null && input.schema_version !== PARSE_SCHEMA_VERSION) {
    return { ok: false, result: errorResult('UNSUPPORTED_SCHEMA', ERROR_MESSAGES.UNSUPPORTED_SCHEMA) };
  }

  if (input.request_id !== undefined && input.request_id !== null) {
    if (typeof input.request_id !== 'string' || charLen(input.request_id) < 1 || charLen(input.request_id) > MAX_REQUEST_ID_CHARS) {
      return { ok: false, result: errorResult('BAD_REQUEST', 'request_id 必须是 1–64 字符的字符串') };
    }
  }

  if (typeof input.input_text !== 'string') {
    return { ok: false, result: errorResult('BAD_REQUEST', 'input_text 必须是字符串') };
  }
  if (!input.input_text.trim()) {
    return { ok: false, result: errorResult('INPUT_EMPTY', ERROR_MESSAGES.INPUT_EMPTY) };
  }
  if (charLen(input.input_text) > MAX_INPUT_CHARS) {
    return { ok: false, result: errorResult('INPUT_TOO_LONG', ERROR_MESSAGES.INPUT_TOO_LONG) };
  }

  if (typeof input.reference_now !== 'string' || !SHANGHAI_ISO_RE.test(input.reference_now)) {
    return { ok: false, result: errorResult('BAD_REFERENCE_NOW', ERROR_MESSAGES.BAD_REFERENCE_NOW) };
  }
  const ref = referenceNowParts(input.reference_now);
  if (!ref) {
    return { ok: false, result: errorResult('BAD_REFERENCE_NOW', ERROR_MESSAGES.BAD_REFERENCE_NOW) };
  }

  if (input.timezone !== PARSE_TIMEZONE) {
    return { ok: false, result: errorResult('UNSUPPORTED_TIMEZONE', ERROR_MESSAGES.UNSUPPORTED_TIMEZONE) };
  }

  const lex = validateLexicon(input.lexicon);
  if (!lex.ok) return { ok: false, result: lex };

  return {
    ok: true,
    value: {
      input_text: input.input_text,
      reference_now: input.reference_now,
      timezone: input.timezone,
      request_id: typeof input.request_id === 'string' ? input.request_id : '',
      lexicon: lex.value,
      ref
    }
  };
}

/* ------------------------------------------------------------------ */
/* 提示词与模型 schema                                                 */
/* ------------------------------------------------------------------ */

export function renderLexiconBlock(lexicon) {
  if (!lexicon || !Array.isArray(lexicon.entries) || !lexicon.entries.length) return '';
  const lines = [];
  lines.push('用户词库（版本 ' + lexicon.version + '，来源 ' + lexicon.source + '，更新时间 ' + lexicon.updated_at + '）：');
  for (const e of lexicon.entries) {
    const tags = e.tags && e.tags.length ? ' tags: ' + e.tags.join(',') : '';
    lines.push('- ' + e.term + ' => ' + e.meaning + ' [' + e.type + ']' + tags);
  }
  lines.push('规则：词库只用于理解词义和别名，不得据此虚构地点、时间或事项；用户原文优先。');
  lines.push('词库用法：仅当用户原话里出现某个词条的“词”时，才按它的“含义”理解；地点词条命中时 location.value 写含义、location.source 写 "lexicon"、location.evidence 写用户原词。time_alias 词条的含义是 HH:mm 或 HH:mm-HH:mm，命中时据此填 time_start/time_end。没有命中的词条不要使用。');
  return lines.join('\n');
}

export function buildSystemPrompt({ referenceNow, timezone, lexicon }) {
  const ref = referenceNowParts(referenceNow);
  const today = ref.date;
  const table = dateTable(today, 8);
  const lexiconBlock = renderLexiconBlock(lexicon);

  const lines = [];
  lines.push('你是“三猫工具箱”的待办解析器。把用户的一句话解析成结构化 JSON（schema todo-parse-v0.1）。只输出一个 JSON 对象，不要 markdown 代码块，不要解释。');
  lines.push('');
  lines.push('【基准时间】现在 = ' + referenceNow + '（' + timezone + '，' + weekdayCn(today) + '，当地时刻 ' + ref.time + '）。所有相对日期只能以这个基准时间换算，不得使用其他日期。');
  lines.push('日期参照表：' + table + '。');
  lines.push('');
  lines.push('【只抽三样】事项 item、时间 time、地点 location。不抽提醒方式、优先级、金额、人数；不把一句话拆成多条待办；不做多轮。');
  lines.push('');
  lines.push('【item】value 是用户要做的动作短语，保留原文用词；时间表达、地点表达和“提前半小时提醒我/记得叫我”等提醒语不属于事项。status：动作明确为 ok；有多种意图或候选（含“还是”“或者”“顺便”两件事）为 ambiguous，value 保留原短语；只有时间/地点没有可识别的事为 missing，value=null；表情、寒暄、语气词、无意义文字、纯标点为 unrecognized，value=null。evidence 填原文里的事项片段，可为 null。');
  lines.push('');
  lines.push('【time】');
  lines.push('- 有明确钟点时 status=ok：time_start 用 24 小时制 HH:mm（下午3点=15:00，晚上8点=20:00，8点半=08:30，9点15分=09:15；中文数字钟点同样换算：早上八点/上午八点/早八/八点=08:00，下午两点=14:00，晚上八点=20:00，八点半=08:30，十点=10:00，十一点=11:00，十二点=12:00）；“8点到9点”“14:00-16:00”同时填 time_start 和 time_end；单个时刻 time_end=null。已经说出确定钟点（含“早八”“早上八点”这类说法）时直接 status=ok 并填好 time_start，不要再追问几点。');
  lines.push('- 只有模糊时段（早上/上午/中午/下午/晚上/傍晚/凌晨/清晨，或只说今晚/明晚/明早）没有具体钟点时：status=ambiguous，time_start/time_end=null，并在 clarification_question 追问几点；能确定的 date 仍要填（如“明天上午”的 date 是明天）。');
  lines.push('- 只有日期、没有时段和钟点（如“明天去银行”）：status=ok，date 填换算后的日期，time_start/time_end=null。');
  lines.push('- date 只有能唯一确定时才填 YYYY-MM-DD：今天/今晚=当天，明天/明早/明晚=+1 天，后天=+2 天，大后天/后儿个=+3 天，周X/星期X/礼拜X=下一个该星期几（同一天就是当天），下周一…=下一个自然周的周X；绝对日期按原文。周末、过两天、下周(不带星期)、下个月、月底、明年、等会、改天等不能落到具体日期：date=null，status=ambiguous，并澄清。');
  lines.push('- 没说时间：status=missing，expression/date/time_start/time_end 全为 null，is_relative=false。没说日期但说了具体钟点（如“9点去开会”）：date=null，status=ambiguous，问哪一天。');
  lines.push('- 如果相对日期落在今天但钟点早于基准时刻，不要自动滚到明天：status=ambiguous，问题写“这个时间已经过了，是今天还是明天？”。');
  lines.push('- is_relative：出现今天/明天/后天/周X/星期X/礼拜X/今晚/明早/周末等相对词就为 true（即使同时有具体钟点）；只有“2026-12-20”“12月18号”这类绝对日期为 false；没有时间也为 false。');
  lines.push('- 并列候选（如“3点或5点”“周三或周四”“周末”）不猜具体值：status=ambiguous。');
  lines.push('');
  lines.push('【location】value 是用户原文的地点词；地点必须是事情发生或要去的场所/目的地（如图书馆、公司、食堂、宿舍阳台、教学楼A座）。物品所在的表面、部位或容器（如桌面、桌上、包里、口袋里、抽屉里）不是地点：原话出现这类词时，location 仍须 status=missing、value=null、source="unknown"、evidence=null，不要把它抽成地点。用户没写地点：status=missing，value=null，source="unknown"，evidence=null，不要补全猜测。指示性/需依赖语境或词库才能确定的地点表达（如老地方、那里、那个地方、这边、原地）：没有词库命中时 status=ambiguous，value/evidence 保留原词，source="user_text"，overall_action=clarify 并追问具体是哪里，不要臆造具体地点；词库命中时按词库映射为 ok/lexicon。地点有多个候选（“……或……”）：status=ambiguous，value 保留原短语，source="user_text"，并澄清。绝不要使用 gps_candidate。没写地点不追问，整体仍可 create。');
  lines.push('');
  lines.push('【overall_action】');
  lines.push('- create：item=ok，time 是 ok 或 missing，location 是 ok 或 missing。缺时间或缺地点时仍为 create，对应字段保持缺失，不要编造，也不要因为没有时间/地点就改为 clarify。');
  lines.push('- clarify：item=ambiguous 或 missing；或 time=ambiguous/unrecognized；或 location=ambiguous；或多意图/多候选；或只有时间/地点没有事项（问“要做什么？”）。一次只问一个槽位，问题必须能直接回答、不编造选项，最长 40 个字。');
  lines.push('- reject：不是待办（表情、寒暄、语气词、纯标点、乱码、测试词）。reject 时 item.value=null、item.status="unrecognized"、time 全为 missing/null/false、location.value=null、location.status="missing"、location.source="unknown"、confidence=0、notes="not_a_todo"。');
  lines.push('- overall_action=clarify 时 time.need_clarification=true，且 time.clarification_question 非空（地点、事项、多意图的澄清问题也都放在 time.clarification_question，此时 time.status 如实填写，不要因此改成 ambiguous）。create 或 reject 时 need_clarification=false，clarification_question=null。');
  lines.push('');
  lines.push('【输出】单个 JSON 对象，字段齐全，不增删字段：');
  lines.push('{"schema_version":"todo-parse-v0.1","input_text":"原样回显用户这句话","timezone":"Asia/Shanghai","reference_now":"原样回显基准时间","parse":{"item":{"value":null,"status":"ok|missing|ambiguous|unrecognized","evidence":null},"time":{"status":"ok|missing|ambiguous|unrecognized","expression":null,"date":null,"time_start":null,"time_end":null,"is_relative":false,"need_clarification":false,"clarification_question":null},"location":{"value":null,"status":"ok|missing|ambiguous|unrecognized","source":"user_text|lexicon|unknown|null","evidence":null},"overall_action":"create|clarify|reject","confidence":0.9,"notes":null}}');
  lines.push('confidence 是 0 到 1 的数字，仅作参考；notes 只写诊断（如 "not_a_todo"、"多意图"），通常为 null，不要把没抽到的字段写进 notes。');
  if (lexiconBlock) {
    lines.push('');
    lines.push('【本次请求携带的用户词库快照】');
    lines.push(lexiconBlock);
  }
  return lines.join('\n');
}

function buildModelSchema() {
  const schema = JSON.parse(JSON.stringify(FROZEN_SCHEMA));
  delete schema.$schema;
  delete schema.$id;
  delete schema.title;
  delete schema.description;
  const visit = (node) => {
    if (!node || typeof node !== 'object') return;
    if (node.properties) {
      node.required = Object.keys(node.properties);
      Object.keys(node.properties).forEach((k) => visit(node.properties[k]));
    }
  };
  visit(schema);
  return { name: 'todo_parse', strict: true, schema };
}

export const MODEL_SCHEMA = buildModelSchema();

/* ------------------------------------------------------------------ */
/* 归一：事项清洗、词典映射、时间与决策                                  */
/* ------------------------------------------------------------------ */

const TARGET_TAIL = '(?:提醒我(?:一下)?|叫我(?:一下)?|通知我(?:一下)?|提醒一下|记得通知|定(?:个|一个)?闹钟|设(?:个|一个)?(?:提醒|闹钟)|设置提醒|闹钟提醒我)';

/** 去掉黏在事项末尾的提醒语（提醒方式不由解析接口抽取） */
export function stripReminderTail(value) {
  let s = String(value === undefined || value === null ? '' : value).trim();
  if (!s) return '';
  const clauseRe = new RegExp('[，,；;\\s]+(?:请|记得|别忘了|到时候)?(?:提前[^，,。；;\\s]{0,10}|早[点些]?)?' + TARGET_TAIL + '[^，,。；;]*$');
  let prev;
  do {
    prev = s;
    s = s.replace(clauseRe, '').trim();
  } while (s !== prev);
  s = s.replace(/(?:[，,]\s*(?:请|记得|别忘了)?(?:提前[^，,。；;\s]{0,10})?(?:提醒|叫我|通知)(?:一下|我)?|(?:记得|请|别忘了)(?:提前[^，,。；;\s]{0,10})?(?:提醒|叫我|通知)(?:一下|我)?)$/, '').trim();
  s = s.replace(/[，,；;、\s]+$/, '').trim();
  return s;
}

function findTimeAlias(lexicon, inputText) {
  if (!lexicon || !Array.isArray(lexicon.entries) || !lexicon.entries.length) return null;
  const hits = lexicon.entries.filter((e) => e.type === 'time_alias' && e.term && inputText.indexOf(e.term) >= 0);
  if (!hits.length) return null;
  hits.sort((a, b) => b.term.length - a.term.length);
  const hit = hits[0];
  const m = TIME_ALIAS_RE.exec(hit.meaning);
  if (!m) return null;
  return {
    term: hit.term,
    start: m[1] + ':' + m[2],
    end: m[3] ? m[3] + ':' + m[4] : null
  };
}

const LOCATION_DEICTIC_CORE = '(?:(?:这|那|哪|此|该)(?:个|片|块|处)?(?:地方|位置|地点|地儿|去处)|(?:老|旧|原|原来|原本|原先|上次|之前|先前|常去|经常去|熟悉|同一个?|别的?|别|其它|其他|另一|某个?)(?:个|片|块|处)?(?:地方|位置|地点|地儿|去处)|这里|这儿|这边|这边儿|那里|那儿|那边|那边儿|此处|该处|原地)(?:儿)?';
const LOCATION_SURFACE_RE = /^(?:桌|桌子|桌面|台面|柜台面|柜子|柜|抽屉|包|书包|背包|口袋|兜|手|电脑|手机|屏幕|键盘|地板|地面|盒子|箱子|袋子|篮子|冰箱|书架|货架|架子)(?:上|上面|里|里面|中|中间|内|内部|表面|面)?$/;
const LOCATION_DEICTIC_RE = new RegExp('^' + LOCATION_DEICTIC_CORE + '$');
const LOCATION_DEICTIC_IN_TEXT_RE = new RegExp('(?:^|[去到位在于往从回])\\s*(' + LOCATION_DEICTIC_CORE + ')');

function extractDeicticFromInput(userText) {
  const m = LOCATION_DEICTIC_IN_TEXT_RE.exec(String(userText || ''));
  return m ? m[1] : '';
}

// 常见公共场所词表，用于识别明显同音/形近错别字（只改错字，不把普通物品词当地点）
const COMMON_PLACE_TERMS = [
  '图书馆', '实验室', '打印店', '教学楼', '办公楼', '宿舍楼', '实验楼', '实训楼', '行政楼', '综合楼',
  '火车站', '汽车站', '地铁站', '公交站', '高铁站', '飞机场', '体育馆', '游泳馆', '博物馆', '展览馆', '美术馆', '科技馆', '文化馆',
  '电影院', '卫生院', '派出所', '便利店', '理发店', '洗衣店', '咖啡厅', '阅览室', '自习室', '会议室', '办公室', '停车场', '加油站', '充电站', '快递站', '菜市场', '小吃街', '步行街',
  '校医院', '医院', '学校', '食堂', '超市', '药店', '银行', '车站', '机场', '公园', '商场', '邮局', '书店', '教室', '宿舍', '操场', '厕所', '餐厅'
];
const TYPO_CONFUSION_GROUPS = [
  '馆管官棺舘', '院完园圆', '厂场畅', '站战栈', '店电殿', '厅听汀', '楼搂', '室市窒',
  '局居菊', '校效笑', '堂常棠', '巿市', '行航杭', '舍社设', '厕侧测'
];
const TYPO_GROUPS_BY_CHAR = new Map();
for (const group of TYPO_CONFUSION_GROUPS) {
  for (const ch of group) {
    if (!TYPO_GROUPS_BY_CHAR.has(ch)) TYPO_GROUPS_BY_CHAR.set(ch, []);
    TYPO_GROUPS_BY_CHAR.get(ch).push(group);
  }
}
function isConfusableChar(a, b) {
  if (a === b) return false;
  const ga = TYPO_GROUPS_BY_CHAR.get(a);
  const gb = TYPO_GROUPS_BY_CHAR.get(b);
  if (!ga || !gb) return false;
  return ga.some((g) => gb.indexOf(g) >= 0);
}

/** 在文本中找“常用公共场所 + 单个同音/形近错字”，返回规范词与原文错字片段 */
export function findTypoPlace(text, opts) {
  const s = String(text === undefined || text === null ? '' : text);
  if (!s) return null;
  const requireLocative = !!(opts && opts.requireLocative);
  const candidates = [];
  for (const canonical of COMMON_PLACE_TERMS) {
    const len = canonical.length;
    if (s.length < len) continue;
    for (let i = 0; i + len <= s.length; i += 1) {
      const sub = s.slice(i, i + len);
      if (sub === canonical) continue;
      let diffIndex = -1;
      let diffs = 0;
      for (let j = 0; j < len; j += 1) {
        if (sub[j] !== canonical[j]) {
          diffs += 1;
          diffIndex = j;
          if (diffs > 1) break;
        }
      }
      if (diffs !== 1) continue;
      if (!isConfusableChar(canonical[diffIndex], sub[diffIndex])) continue;
      // “图书管理员”是人物称谓，不是地点
      if (canonical === '图书馆' && s[i + len] === '理') continue;
      if (requireLocative) {
        let p = i - 1;
        while (p >= 0 && /\s/.test(s[p])) p -= 1;
        if (p >= 0 && !/[去到位在于往从回至]/.test(s[p])) continue;
      }
      candidates.push({ value: canonical, evidence: sub, index: i });
    }
  }
  if (!candidates.length) return null;
  candidates.sort((a, b) => a.index - b.index || b.evidence.length - a.evidence.length);
  return candidates[0];
}

/** 把 token 内命中的明显错别字地点替换成规范名；无命中返回 null */
function correctPlaceTyposInText(text) {
  let s = String(text === undefined || text === null ? '' : text);
  let changed = false;
  for (let n = 0; n < 5; n += 1) {
    const hit = findTypoPlace(s, { requireLocative: false });
    if (!hit) break;
    s = s.slice(0, hit.index) + hit.value + s.slice(hit.index + hit.evidence.length);
    changed = true;
  }
  return changed ? s : null;
}

function cleanLocationToken(value) {
  return String(value === undefined || value === null ? '' : value)
    .trim()
    .replace(/^[去到位在于往从]\s*/, '')
    .replace(/[，。！？!?、；;：:\s]+$/g, '')
    .trim();
}

/** 物品所在的表面、部位或容器不是事情发生/要去的场所 */
export function isSurfaceOnlyLocation(location) {
  const tokens = [location && location.value, location && location.evidence]
    .map(cleanLocationToken)
    .filter(Boolean);
  if (!tokens.length) return false;
  return tokens.every((t) => LOCATION_SURFACE_RE.test(t));
}

/** 指示性/依赖语境或词库才能确定的地点表达 */
export function isContextDependentLocation(location) {
  const tokens = [location && location.value, location && location.evidence]
    .map(cleanLocationToken)
    .filter(Boolean);
  if (!tokens.length) return false;
  return tokens.some((t) => LOCATION_DEICTIC_RE.test(t));
}

function mapLocationWithLexicon(location, lexicon, inputText) {
  if (!lexicon || !Array.isArray(lexicon.entries) || !lexicon.entries.length) return location;
  if (location.status !== 'ok' && location.status !== 'ambiguous') return location;
  const candidates = lexicon.entries
    .filter((e) => e.type !== 'time_alias')
    .slice()
    .sort((a, b) => b.term.length - a.term.length);
  for (const e of candidates) {
    const term = e.term;
    const evidenceText = location.evidence ? String(location.evidence).trim() : '';
    // 多候选（如“图书馆或教学楼”）不能因为包含某个词条就被整体映射掉
    const viaEvidence = location.status === 'ok' ? !!evidenceText && evidenceText.indexOf(term) >= 0 : evidenceText === term;
    const viaValue = location.value === term;
    const viaMeaning = location.status === 'ok' && location.value === e.meaning && inputText.indexOf(term) >= 0;
    if (viaEvidence || viaValue || viaMeaning) {
      const mappedEvidence = location.evidence && location.evidence.indexOf(term) >= 0
        ? term
        : (location.evidence || term);
      return {
        value: e.meaning,
        status: 'ok',
        source: 'lexicon',
        evidence: mappedEvidence
      };
    }
  }
  return location;
}

function fallbackQuestion({ item, time, location, reason }) {
  if (reason === 'past_today') return '这个时间已经过了，是今天还是明天？';
  if (reason === 'date_vague' || reason === 'date_missing') return '具体是哪一天？';
  if (reason === 'period_ambiguous' || reason === 'clock_ambiguous') {
    const expr = String(time.expression || '');
    if (/上午|早上|早晨|明早|今早/.test(expr)) return '上午几点？';
    if (/下午|午后/.test(expr)) return '下午几点？';
    if (/晚上|傍晚|夜里|夜晚|晚间|明晚|今晚/.test(expr)) return '晚上几点？';
    if (/中午/.test(expr)) return '中午几点？';
    return '具体是几点？';
  }
  if (item.status === 'missing') return '要做什么？';
  if (item.status === 'ambiguous') return '具体要做哪一件事？';
  if (location.status === 'ambiguous') return '具体是哪里？';
  if (location.status === 'unrecognized') return '地点是哪里？';
  if (time.status === 'ambiguous' || time.status === 'unrecognized') return '具体是几点？';
  return '能再具体说一点吗？';
}

function modelQuestionUsable(raw) {
  if (typeof raw !== 'string') return '';
  const q = raw.trim();
  if (!q) return '';
  if (charLen(q) > MAX_QUESTION_CHARS) return '';
  return q;
}

/**
 * 把模型输出归一成严格符合 schema-v0.1 的 parse；无法归一返回 { ok:false, reason }。
 */
export function normalizeParse(modelJson, { req }) {
  const wrapped = isPlainObject(modelJson) && isPlainObject(modelJson.parse) ? modelJson.parse : modelJson;
  if (!isPlainObject(wrapped)) return { ok: false, reason: 'not_object' };
  const p = wrapped;
  if (!isPlainObject(p.item) || !isPlainObject(p.time) || !isPlainObject(p.location)) {
    return { ok: false, reason: 'missing_sections' };
  }
  if (ACTIONS.indexOf(p.overall_action) < 0) return { ok: false, reason: 'bad_overall_action' };
  if (typeof p.confidence !== 'number' || !Number.isFinite(p.confidence) || p.confidence < 0 || p.confidence > 1) {
    return { ok: false, reason: 'bad_confidence' };
  }
  if (p.notes !== undefined && p.notes !== null && typeof p.notes !== 'string') {
    return { ok: false, reason: 'bad_notes' };
  }

  /* ---------- item ---------- */
  const rawItem = p.item;
  if (STATUS_ENUM.indexOf(rawItem.status) < 0) return { ok: false, reason: 'bad_item_status' };
  if (rawItem.value !== null && typeof rawItem.value !== 'string') return { ok: false, reason: 'bad_item_value' };
  if (rawItem.evidence !== undefined && rawItem.evidence !== null && typeof rawItem.evidence !== 'string') {
    return { ok: false, reason: 'bad_item_evidence' };
  }
  let item = {
    value: rawItem.value === null || rawItem.value === undefined ? null : rawItem.value.trim() || null,
    status: rawItem.status,
    evidence: typeof rawItem.evidence === 'string' ? rawItem.evidence.trim() || null : null
  };
  if (item.status === 'missing' || item.status === 'unrecognized') item.value = null;
  if (item.status === 'unrecognized') item.evidence = null;
  if (item.status === 'ok' && !item.value) return { ok: false, reason: 'item_value_required' };

  /* ---------- location ---------- */
  const rawLoc = p.location;
  if (STATUS_ENUM.indexOf(rawLoc.status) < 0) return { ok: false, reason: 'bad_location_status' };
  if (rawLoc.value !== null && rawLoc.value !== undefined && typeof rawLoc.value !== 'string') {
    return { ok: false, reason: 'bad_location_value' };
  }
  if (rawLoc.value === undefined) return { ok: false, reason: 'bad_location_value' };
  let locSource = rawLoc.source === undefined ? null : rawLoc.source;
  if (locSource === 'gps_candidate') return { ok: false, reason: 'gps_candidate_not_allowed' };
  if (locSource !== null && LOCATION_SOURCES.indexOf(locSource) < 0) return { ok: false, reason: 'bad_location_source' };
  if (rawLoc.evidence !== undefined && rawLoc.evidence !== null && typeof rawLoc.evidence !== 'string') {
    return { ok: false, reason: 'bad_location_evidence' };
  }
  let location = {
    value: rawLoc.value === null ? null : rawLoc.value.trim() || null,
    status: rawLoc.status,
    source: locSource,
    evidence: typeof rawLoc.evidence === 'string' ? rawLoc.evidence.trim() || null : null
  };
  if (location.status === 'missing' || location.status === 'unrecognized') {
    location.value = null;
    location.source = 'unknown';
    location.evidence = null;
  } else if (location.status === 'ok') {
    if (!location.value) return { ok: false, reason: 'location_value_required' };
    if (location.source === null) location.source = 'user_text';
  } else if (location.status === 'ambiguous') {
    if (location.source === null) location.source = 'user_text';
  }

  const userText = req.input_text;

  /* ---------- location 语义后处理（模型输出不可靠时由代码兜底） ---------- */
  // 并列候选 → 歧义
  if (location.status === 'ok' && /或|还是/.test((location.value || '') + '|' + (location.evidence || ''))) {
    location.status = 'ambiguous';
    if (!location.source) location.source = 'user_text';
  }
  // 词库先行：命中词库的指示性表达（如“老地方”）按含义落地
  location = mapLocationWithLexicon(location, req.lexicon, userText);
  if (location.source !== 'lexicon') {
    if (location.status !== 'missing' && isSurfaceOnlyLocation(location)) {
      // 桌面/桌上/包里等只是物品所在表面或部位，不是地点
      location = { value: null, status: 'missing', source: 'unknown', evidence: null };
    }
    // 模型已抽出地点但写成明显同音/形近错别字时，value 用规范名、evidence 保留原文
    if ((location.status === 'ok' || location.status === 'ambiguous') && location.value) {
      const fixedValue = correctPlaceTyposInText(location.value);
      if (fixedValue && fixedValue !== location.value) {
        const originalValue = location.value;
        location.value = fixedValue;
        if (!location.evidence) location.evidence = originalValue;
        if (location.status === 'ok') location.source = 'user_text';
        const remapped = mapLocationWithLexicon(location, req.lexicon, userText);
        if (remapped.source === 'lexicon') location = remapped;
      }
    }
    if (location.source !== 'lexicon') {
      if (location.status === 'missing' || location.status === 'unrecognized') {
        // 模型漏抽了指示性地点（如“去那里拿书”）或错别字地点（如“图书管”）时，从原话兜底找回
        const deictic = extractDeicticFromInput(userText);
        if (deictic) {
          const provisional = { value: deictic, status: 'ok', source: 'user_text', evidence: deictic };
          const mapped = mapLocationWithLexicon(provisional, req.lexicon, userText);
          location = mapped.source === 'lexicon'
            ? mapped
            : { value: deictic, status: 'ambiguous', source: 'user_text', evidence: deictic };
        } else {
          const typo = findTypoPlace(userText, { requireLocative: true });
          if (typo) {
            const provisional = { value: typo.value, status: 'ok', source: 'user_text', evidence: typo.evidence };
            const mapped = mapLocationWithLexicon(provisional, req.lexicon, userText);
            location = mapped.source === 'lexicon' ? mapped : provisional;
          }
        }
      } else if ((location.status === 'ok' || location.status === 'ambiguous') && isContextDependentLocation(location)) {
        // 老地方/那里/那个地方等未命中词库时必须标歧义并澄清
        const rawValue = location.value || location.evidence || null;
        if (!rawValue) return { ok: false, reason: 'location_value_required' };
        location = {
          value: rawValue,
          status: 'ambiguous',
          source: 'user_text',
          evidence: location.evidence || rawValue
        };
      } else if (location.status === 'ambiguous' && !location.value && !location.evidence) {
        const deictic = extractDeicticFromInput(userText);
        if (deictic) location = { value: deictic, status: 'ambiguous', source: 'user_text', evidence: deictic };
      }
    }
  }

  /* ---------- time（代码确定性计算） ---------- */
  const rawTime = p.time;
  if (rawTime.expression !== undefined && rawTime.expression !== null && typeof rawTime.expression !== 'string') {
    return { ok: false, reason: 'bad_time_expression' };
  }
  if (rawTime.clarification_question !== undefined && rawTime.clarification_question !== null && typeof rawTime.clarification_question !== 'string') {
    return { ok: false, reason: 'bad_time_question' };
  }
  const det = extractTime(userText, req.ref.date, req.ref.time);
  const alias = findTimeAlias(req.lexicon, userText);
  let aliasExpression = '';
  if (alias) {
    det.start = alias.start;
    det.end = alias.end;
    det.clockAmbiguous = false;
    det.period = false;
    det.vagueTime = false;
    det.kind = det.date && !det.dateAmbiguous ? 'date' : (det.dateAmbiguous ? 'vague_date' : 'time_only');
    const baseExpr = det.dateAmbiguous ? (det.vagueToken || det.date || '') : (det.date || '');
    aliasExpression = (baseExpr ? baseExpr : '') + (baseExpr && det.expression && det.expression.indexOf(alias.term) >= 0 ? '' : alias.term);
    if (det.expression && det.expression.indexOf(alias.term) >= 0) aliasExpression = det.expression;
  }

  let reason = '';
  if (det.kind !== 'none') {
    if (det.dateAmbiguous) reason = 'date_vague';
    else if (det.clockAmbiguous) reason = 'clock_ambiguous';
    else if (det.start && !det.date) reason = 'date_missing';
    else if (det.period) reason = 'period_ambiguous';
    else if (det.pastToday) reason = 'past_today';
  }

  let status = 'missing';
  let expression = null;
  let date = null;
  let timeStart = null;
  let timeEnd = null;
  if (det.kind !== 'none') {
    const modelExpr = typeof rawTime.expression === 'string' ? rawTime.expression.trim() : '';
    const normInput = userText.replace(/：/g, ':');
    const normModelExpr = modelExpr.replace(/：/g, ':');
    expression = modelExpr && normInput.indexOf(normModelExpr) >= 0 ? modelExpr : (aliasExpression || det.expression || null);
    date = det.date || null;
    timeStart = det.start || null;
    timeEnd = det.end || null;
    if (reason) {
      status = 'ambiguous';
      if (reason === 'date_vague') {
        date = null;
        timeStart = null;
        timeEnd = null;
      } else if (reason === 'clock_ambiguous' || reason === 'period_ambiguous') {
        timeStart = null;
        timeEnd = null;
      } else if (reason === 'date_missing') {
        date = null;
      }
    } else {
      status = 'ok';
    }
  }

  /* ---------- 决策表（契约 §7.2） ---------- */
  let action;
  if (item.status === 'unrecognized' || p.overall_action === 'reject') {
    action = 'reject';
  } else {
    const needClarify =
      item.status === 'ambiguous' || item.status === 'missing' ||
      status === 'ambiguous' || status === 'unrecognized' ||
      location.status === 'ambiguous' || location.status === 'unrecognized';
    action = needClarify ? 'clarify' : 'create';
  }

  // 多意图防护：事项里带“还是/或者”但模型标了 ok → 视为歧义，不自动建单
  if (action !== 'reject' && item.status === 'ok' && item.value && /还是|或者/.test(item.value)) {
    item.status = 'ambiguous';
    action = 'clarify';
  }

  if (action === 'reject') {
    return {
      ok: true,
      parse: {
        item: { value: null, status: 'unrecognized', evidence: null },
        time: {
          status: 'missing', expression: null, date: null, time_start: null, time_end: null,
          is_relative: false, need_clarification: false, clarification_question: null
        },
        location: { value: null, status: 'missing', source: 'unknown', evidence: null },
        overall_action: 'reject',
        confidence: 0,
        notes: typeof p.notes === 'string' && p.notes.trim() ? p.notes.trim() : 'not_a_todo'
      }
    };
  }

  if (action !== 'reject') {
    if (typeof item.value === 'string' && item.value) item.value = stripReminderTail(item.value) || null;
    if (item.evidence) item.evidence = stripReminderTail(item.evidence) || item.evidence;
    if (item.status === 'ok' && !item.value) return { ok: false, reason: 'item_value_required' };

    if (location.status === 'ambiguous') action = 'clarify';
  }

  timeStart = timeStart && HHMM_RE.test(timeStart) ? timeStart : null;
  timeEnd = timeEnd && HHMM_RE.test(timeEnd) ? timeEnd : null;
  date = date && validYmd(date) ? date : null;

  let needClarification = action === 'clarify';
  let question = null;
  if (needClarification) {
    let q = '';
    if (reason === 'past_today') {
      q = fallbackQuestion({ item, time: { expression }, location, reason });
    } else {
      q = modelQuestionUsable(rawTime.clarification_question);
      if (!q) q = fallbackQuestion({ item, time: { expression }, location, reason });
    }
    if (charLen(q) > MAX_QUESTION_CHARS) q = fallbackQuestion({ item, time: { expression }, location, reason });
    question = q;
  } else {
    needClarification = false;
    question = null;
  }

  return {
    ok: true,
    parse: {
      item: { value: item.value, status: item.status, evidence: item.evidence },
      time: {
        status,
        expression,
        date,
        time_start: timeStart,
        time_end: timeEnd,
        is_relative: status === 'missing' ? false : det.isRelative,
        need_clarification: needClarification,
        clarification_question: question
      },
      location: { value: location.value, status: location.status, source: location.source, evidence: location.evidence },
      overall_action: action,
      confidence: p.confidence,
      notes: typeof p.notes === 'string' && p.notes.trim() ? p.notes.trim() : null
    }
  };
}

/* ------------------------------------------------------------------ */
/* 响应 schema 校验（冻结的 schema-v0.1）                               */
/* ------------------------------------------------------------------ */

export function validateResponseShape(resp) {
  const errors = [];
  const bad = (m) => errors.push(m);
  if (!isPlainObject(resp)) return { ok: false, errors: ['response 不是对象'] };
  const topKeys = Object.keys(resp).sort();
  const expectTop = ['input_text', 'parse', 'reference_now', 'schema_version', 'timezone'];
  if (JSON.stringify(topKeys) !== JSON.stringify(expectTop)) bad('顶层字段不符: ' + topKeys.join(','));
  if (resp.schema_version !== PARSE_SCHEMA_VERSION) bad('schema_version');
  if (typeof resp.input_text !== 'string' || resp.input_text.length < 1) bad('input_text');
  if (resp.timezone !== PARSE_TIMEZONE) bad('timezone');
  if (typeof resp.reference_now !== 'string') bad('reference_now');
  const p = resp.parse;
  if (!isPlainObject(p)) return { ok: false, errors: errors.concat('parse 不是对象') };
  const allowedParse = ['item', 'time', 'location', 'overall_action', 'confidence', 'notes'];
  for (const k of Object.keys(p)) if (allowedParse.indexOf(k) < 0) bad('parse 多余字段 ' + k);
  for (const k of ['item', 'time', 'location', 'overall_action', 'confidence']) {
    if (!(k in p)) bad('parse 缺少 ' + k);
  }
  if (ACTIONS.indexOf(p.overall_action) < 0) bad('overall_action');
  if (typeof p.confidence !== 'number' || p.confidence < 0 || p.confidence > 1) bad('confidence');
  if (p.notes !== null && p.notes !== undefined && typeof p.notes !== 'string') bad('notes');

  const it = p.item;
  if (!isPlainObject(it)) bad('item');
  else {
    for (const k of Object.keys(it)) if (['value', 'status', 'evidence'].indexOf(k) < 0) bad('item 多余字段 ' + k);
    if (!(it.value === null || typeof it.value === 'string')) bad('item.value');
    if (STATUS_ENUM.indexOf(it.status) < 0) bad('item.status');
    if ('evidence' in it && !(it.evidence === null || typeof it.evidence === 'string')) bad('item.evidence');
  }

  const tm = p.time;
  if (!isPlainObject(tm)) bad('time');
  else {
    const timeKeys = ['status', 'expression', 'date', 'time_start', 'time_end', 'is_relative', 'need_clarification', 'clarification_question'];
    for (const k of Object.keys(tm)) if (timeKeys.indexOf(k) < 0) bad('time 多余字段 ' + k);
    for (const k of timeKeys) if (!(k in tm)) bad('time 缺少 ' + k);
    if (STATUS_ENUM.indexOf(tm.status) < 0) bad('time.status');
    if (!(tm.expression === null || typeof tm.expression === 'string')) bad('time.expression');
    if (!(tm.date === null || (typeof tm.date === 'string' && DATE_RE.test(tm.date) && validYmd(tm.date)))) bad('time.date');
    if (!(tm.time_start === null || (typeof tm.time_start === 'string' && HHMM_RE.test(tm.time_start)))) bad('time.time_start');
    if (!(tm.time_end === null || (typeof tm.time_end === 'string' && HHMM_RE.test(tm.time_end)))) bad('time.time_end');
    if (typeof tm.is_relative !== 'boolean') bad('time.is_relative');
    if (typeof tm.need_clarification !== 'boolean') bad('time.need_clarification');
    if (!(tm.clarification_question === null || typeof tm.clarification_question === 'string')) bad('time.clarification_question');
  }

  const lc = p.location;
  if (!isPlainObject(lc)) bad('location');
  else {
    for (const k of Object.keys(lc)) if (['value', 'status', 'source', 'evidence'].indexOf(k) < 0) bad('location 多余字段 ' + k);
    if (!(lc.value === null || typeof lc.value === 'string')) bad('location.value');
    if (STATUS_ENUM.indexOf(lc.status) < 0) bad('location.status');
    if ('source' in lc) {
      const srcOk = lc.source === null || LOCATION_SOURCES.indexOf(lc.source) >= 0;
      if (!srcOk) bad('location.source');
      if (lc.source === 'gps_candidate') bad('location.source gps_candidate 不得使用');
    }
    if ('evidence' in lc && !(lc.evidence === null || typeof lc.evidence === 'string')) bad('location.evidence');
  }

  // 契约 §7.3 的语义一致性
  if (p.overall_action === 'clarify') {
    if (!tm || tm.need_clarification !== true) bad('clarify 时 need_clarification 必须为 true');
    if (!tm || typeof tm.clarification_question !== 'string' || !tm.clarification_question.trim()) bad('clarify 时必须有澄清问题');
    if (tm && typeof tm.clarification_question === 'string' && charLen(tm.clarification_question) > MAX_QUESTION_CHARS) bad('澄清问题超过 40 字');
  } else if (tm) {
    if (tm.need_clarification !== false) bad('非 clarify 时 need_clarification 必须为 false');
    if (tm.clarification_question !== null) bad('非 clarify 时 clarification_question 必须为 null');
  }
  if (lc && lc.source === 'gps_candidate') bad('gps_candidate 不得使用');
  return { ok: errors.length === 0, errors };
}

/* ------------------------------------------------------------------ */
/* 解析服务                                                            */
/* ------------------------------------------------------------------ */

function parseModelJson(raw) {
  let s = String(raw === undefined || raw === null ? '' : raw).trim();
  if (!s) return { ok: false, reason: 'empty_output' };
  s = s.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '').trim();
  try {
    const v = JSON.parse(s);
    return isPlainObject(v) ? { ok: true, json: v } : { ok: false, reason: 'not_object' };
  } catch (e) {
    const start = s.indexOf('{');
    if (start < 0) return { ok: false, reason: 'not_json' };
    let depth = 0;
    let inStr = false;
    let esc = false;
    let end = -1;
    for (let i = start; i < s.length; i += 1) {
      const ch = s[i];
      if (inStr) {
        if (esc) esc = false;
        else if (ch === '\\') esc = true;
        else if (ch === '"') inStr = false;
        continue;
      }
      if (ch === '"') inStr = true;
      else if (ch === '{') depth += 1;
      else if (ch === '}') {
        depth -= 1;
        if (depth === 0) {
          end = i;
          break;
        }
      }
    }
    if (end < 0) return { ok: false, reason: 'not_json' };
    try {
      const v = JSON.parse(s.slice(start, end + 1));
      return isPlainObject(v) ? { ok: true, json: v } : { ok: false, reason: 'not_object' };
    } catch (e2) {
      return { ok: false, reason: 'not_json' };
    }
  }
}

async function defaultPostJSON(url, body, timeoutMs) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const resp = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: controller.signal
    });
    const text = await resp.text();
    if (!resp.ok) {
      const err = new Error('HTTP ' + resp.status);
      err.status = resp.status;
      err.body = text;
      throw err;
    }
    try {
      return JSON.parse(text);
    } catch (e) {
      const err = new Error('模型服务返回的不是 JSON');
      err.code = 'MODEL_BAD_OUTPUT';
      throw err;
    }
  } finally {
    clearTimeout(timer);
  }
}

function classifyModelFailure(e) {
  if (e && e.code === 'MODEL_BAD_OUTPUT') return 'MODEL_BAD_OUTPUT';
  if (e && e.name === 'AbortError') return 'MODEL_TIMEOUT';
  const status = Number(e && e.status) || 0;
  if (status === 429) return 'RATE_LIMITED';
  if (status === 503) return 'MODEL_NOT_READY';
  if (status === 0) return 'MODEL_UNREACHABLE';
  return 'INTERNAL';
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * @param {object} options
 * @param {string} options.modelBase           http://127.0.0.1:1234
 * @param {string} options.modelName           qwen3.5-9b
 * @param {number} [options.modelTimeoutMs]    20000（契约可配置 15–30 秒）
 * @param {number} [options.retryDelayMs]      150
 * @param {function} [options.postJSON]        注入用（测试）
 * @param {function} [options.log]             日志（只写元数据，不写用户原文）
 */
export function createTodoParser(options = {}) {
  const modelBase = String(options.modelBase || 'http://127.0.0.1:1234').replace(/\/+$/, '');
  const modelName = String(options.modelName || 'qwen3.5-9b');
  const modelTimeoutMs = Number(options.modelTimeoutMs) > 0 ? Number(options.modelTimeoutMs) : 20000;
  const retryDelayMs = Number(options.retryDelayMs) >= 0 ? Number(options.retryDelayMs) : 150;
  const postJSON = typeof options.postJSON === 'function' ? options.postJSON : defaultPostJSON;
  const log = typeof options.log === 'function' ? options.log : () => {};

  async function invokeModel(messages) {
    const body = {
      model: modelName,
      messages,
      reasoning_effort: 'none',
      temperature: 0,
      top_p: 0.8,
      top_k: 20,
      max_tokens: 800,
      stream: false,
      chat_template_kwargs: { enable_thinking: false },
      response_format: { type: 'json_schema', json_schema: MODEL_SCHEMA }
    };
    const url = modelBase + '/v1/chat/completions';
    let res;
    try {
      res = await postJSON(url, body, modelTimeoutMs);
    } catch (e) {
      // 旧版 LM Studio 不识别 response_format：去掉后再发一次（属于同一次尝试）
      if (body.response_format && e && e.status >= 400 && e.status < 500 && e.status !== 429) {
        delete body.response_format;
        try {
          res = await postJSON(url, body, modelTimeoutMs);
        } catch (e2) {
          return { ok: false, code: classifyModelFailure(e2), status: e2 && e2.status };
        }
      } else {
        return { ok: false, code: classifyModelFailure(e), status: e && e.status };
      }
    }
    const choice = res && Array.isArray(res.choices) ? res.choices[0] : null;
    if (!choice || !choice.message || typeof choice.message.content !== 'string') {
      return { ok: false, code: 'MODEL_BAD_OUTPUT' };
    }
    return { ok: true, content: choice.message.content };
  }

  /**
   * 解析一条请求。
   * @returns {{status:number, body:object}}
   */
  async function parse(input) {
    const startedAll = Date.now();
    const checked = validateParseRequest(input);
    if (!checked.ok) {
      log('[parse] code=' + checked.result.body.error.code + ' status=' + checked.result.status + ' latencyMs=' + (Date.now() - startedAll));
      return checked.result;
    }
    const req = checked.value;
    const lexTag = req.lexicon && req.lexicon.entries.length ? req.lexicon.version : 'none';
    const system = buildSystemPrompt({
      referenceNow: req.reference_now,
      timezone: req.timezone,
      lexicon: req.lexicon
    });
    const messages = [
      { role: 'system', content: system },
      { role: 'user', content: '用户原话：' + req.input_text }
    ];

    let lastCode = 'INTERNAL';
    let attempts = 0;
    for (let attempt = 1; attempt <= 2; attempt += 1) {
      attempts = attempt;
      const started = Date.now();
      const outcome = await invokeModel(messages);
      const latencyMs = Date.now() - started;
      if (!outcome.ok) {
        lastCode = outcome.code || 'INTERNAL';
        log('[parse] req=' + (req.request_id || '-') + ' lexicon=' + lexTag + ' attempt=' + attempt + ' model_code=' + lastCode + ' latencyMs=' + latencyMs);
        const retryableHere = ['MODEL_UNREACHABLE', 'MODEL_NOT_READY', 'MODEL_TIMEOUT'].indexOf(lastCode) >= 0;
        if (retryableHere && attempt < 2) {
          if (retryDelayMs) await sleep(retryDelayMs);
          continue;
        }
        break;
      }

      const parsed = parseModelJson(outcome.content);
      if (parsed.ok) {
        const norm = normalizeParse(parsed.json, { req });
        if (norm.ok) {
          const resp = {
            schema_version: PARSE_SCHEMA_VERSION,
            input_text: req.input_text,
            timezone: PARSE_TIMEZONE,
            reference_now: req.reference_now,
            parse: norm.parse
          };
          const shape = validateResponseShape(resp);
          if (shape.ok) {
            log('[parse] req=' + (req.request_id || '-') + ' lexicon=' + lexTag + ' action=' + resp.parse.overall_action + ' attempts=' + attempts + ' latencyMs=' + (Date.now() - startedAll) + ' prompt=' + PARSE_PROMPT_VERSION);
            return { status: 200, body: resp };
          }
          log('[parse] req=' + (req.request_id || '-') + ' internal_shape_error=' + shape.errors.join(';'));
        }
        const why = parsed.ok ? (norm.reason || 'shape_invalid') : parsed.reason;
        lastCode = 'MODEL_BAD_OUTPUT';
        log('[parse] req=' + (req.request_id || '-') + ' lexicon=' + lexTag + ' attempt=' + attempt + ' format_error=' + why + ' latencyMs=' + latencyMs);
        messages.push({ role: 'assistant', content: String(outcome.content || '') });
        messages.push({
          role: 'user',
          content: '上一次输出不是合法的 todo-parse-v0.1 JSON（' + why + '）。请只输出一个符合 schema 的 JSON 对象，不要代码块，不要额外文字。'
        });
        continue;
      }
      lastCode = 'MODEL_BAD_OUTPUT';
      log('[parse] req=' + (req.request_id || '-') + ' lexicon=' + lexTag + ' attempt=' + attempt + ' format_error=' + parsed.reason + ' latencyMs=' + latencyMs);
      messages.push({ role: 'assistant', content: String(outcome.content || '') });
      messages.push({
        role: 'user',
        content: '上一次输出不是合法 JSON。请只输出一个符合 todo-parse-v0.1 schema 的 JSON 对象，不要代码块，不要额外文字。'
      });
    }

    const code = lastCode === 'MODEL_BAD_OUTPUT' || ERROR_STATUS[lastCode] ? lastCode : 'INTERNAL';
    log('[parse] req=' + (req.request_id || '-') + ' lexicon=' + lexTag + ' failed=' + code + ' attempts=' + attempts + ' latencyMs=' + (Date.now() - startedAll));
    return errorResult(code, ERROR_MESSAGES[code] || ERROR_MESSAGES.INTERNAL);
  }

  return { parse, modelBase, modelName, modelTimeoutMs, promptVersion: PARSE_PROMPT_VERSION };
}
