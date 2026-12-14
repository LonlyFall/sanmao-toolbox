/**
 * 地点词典接口封装（#2 第二批）
 * ------------------------------------------------------------------
 * 对齐 #14 契约 v0.1 §6：词条 {id, term, meaning, type, tags, version}，
 * 快照 {version, source, updated_at, entries}。服务端是唯一真相源：
 *   GET    /api/lexicon                         读整包快照
 *   POST   /api/lexicon/entries                 新增（带 base_version）
 *   POST   /api/lexicon/entries/<id>            修改 / 重命名（带 base_version）
 *   DELETE /api/lexicon/entries/<id>?base_version=...  删除
 * 写入统一用 POST / DELETE，Android 壳与 H5 预览都走得通。
 *
 * 这里只做调用与表单校验；状态、缓存与冲突后的刷新见 common/store/lexicon-store.js。
 */

import { requestApi, errorText as genericErrorText } from './user-api.js';

const TIMEOUT = 10000;

export const TYPES = [
  { value: 'place', label: '地点' },
  { value: 'person', label: '称呼' },
  { value: 'org', label: '机构' },
  { value: 'item', label: '物品' },
  { value: 'time_alias', label: '时间别名' },
  { value: 'other', label: '其他' }
];

export const ERROR_TEXT = {
  NO_GATEWAY: '还没填工具网关地址，先到连接设置里填上',
  NETWORK: '连不上工具网关，检查网关地址、Wi-Fi 和电脑上的服务',
  TIMEOUT: '请求超时，确认手机和电脑在同一网络后再试',
  SERVER: '工具网关出错了，稍后再试',
  UNAUTHORIZED: '登录已过期，请重新登录',
  LEXICON_INVALID: '词条填写不符合规则，按提示改一下',
  LEXICON_DUPLICATE_TERM: '词典里已经有这个词了，直接编辑那一条就行',
  LEXICON_TOO_LARGE: '词典已满（最多 500 条或 64KB），删掉一些再加',
  LEXICON_CONFLICT: '其他设备刚更新了词典，已刷新为最新，请确认后再改',
  NOT_FOUND: '没有这个词条，可能已被其他设备删除'
};

export function errorText(code) {
  if (ERROR_TEXT[code]) return ERROR_TEXT[code];
  if (code === 'BAD_REQUEST') return '请求格式不对，重试一次';
  return genericErrorText(code);
}

export function charLen(s) {
  return Array.from(String(s === undefined || s === null ? '' : s)).length;
}

export function entryTypeLabel(type) {
  const hit = TYPES.find((t) => t.value === type);
  return hit ? hit.label : '其他';
}

/** 把输入框里的标签串拆成数组：支持中英文逗号、顿号与空格分隔 */
export function parseTagsText(text) {
  const out = [];
  String(text || '')
    .split(/[,，、\s]+/)
    .map((s) => s.trim())
    .filter(Boolean)
    .forEach((t) => {
      if (out.indexOf(t) < 0) out.push(t);
    });
  return out;
}

const TIME_ALIAS_RE = /^([01]\d|2[0-3]):([0-5]\d)(?:-([01]\d|2[0-3]):([0-5]\d))?$/;

/**
 * 表单校验，规则与服务端 user-store.mjs 保持一致。
 * 通过返回 { ok:true, value:{ term, meaning, type, tags } }；
 * 失败返回 { ok:false, field, message }，message 可直接展示给用户。
 */
export function validateEntry(input) {
  const src = input && typeof input === 'object' ? input : {};
  const bad = (field, message) => ({ ok: false, field, message });

  if (typeof src.term !== 'string') return bad('term', '词不能为空');
  const term = src.term.trim();
  const termLen = charLen(term);
  if (termLen < 1) return bad('term', '词不能为空');
  if (termLen > 20) return bad('term', '词最多 20 个字');

  if (typeof src.meaning !== 'string') return bad('meaning', '含义不能为空');
  const meaning = src.meaning.trim();
  const meaningLen = charLen(meaning);
  if (meaningLen < 1) return bad('meaning', '含义不能为空');
  if (meaningLen > 80) return bad('meaning', '含义最多 80 个字');

  const type = typeof src.type === 'string' ? src.type.trim() : '';
  if (!TYPES.some((t) => t.value === type)) return bad('type', '要选一个词条类型');

  const rawTags = src.tags === undefined || src.tags === null ? [] : src.tags;
  if (!Array.isArray(rawTags)) return bad('tags', '标签要写成列表');
  const tags = [];
  for (const raw of rawTags) {
    if (typeof raw !== 'string') return bad('tags', '标签必须是文字');
    const t = raw.trim();
    const l = charLen(t);
    if (l < 1 || l > 12) return bad('tags', '每个标签 1–12 个字，不能留空');
    if (tags.indexOf(t) < 0) tags.push(t);
  }
  if (tags.length > 5) return bad('tags', '标签最多 5 个');

  if (type === 'time_alias') {
    const m = TIME_ALIAS_RE.exec(meaning);
    const ordered = !m || !m[3] || m[1] + m[2] < m[3] + m[4];
    if (!m || !ordered) return bad('meaning', '类型是「时间别名」时，含义要写成 08:00 或 08:00-09:30');
  }

  return { ok: true, value: { term, meaning, type, tags } };
}

function withText(r) {
  return Object.assign({}, r, { error: errorText(r.errorCode) });
}

/**
 * 把快照转成 #14 解析请求里的 lexicon 字段；空词典返回 null（契约推荐用 null）。
 * 只保留契约字段，防止本地缓存里的额外字段混进请求。
 */
export function toParseLexicon(lexicon) {
  if (!lexicon || !Array.isArray(lexicon.entries) || !lexicon.entries.length) return null;
  return {
    version: String(lexicon.version || ''),
    source: lexicon.source || 'user',
    updated_at: String(lexicon.updated_at || ''),
    entries: lexicon.entries.map((e) => ({
      id: e.id,
      term: e.term,
      meaning: e.meaning,
      type: e.type,
      tags: Array.isArray(e.tags) ? e.tags.slice() : [],
      version: e.version
    }))
  };
}

export async function fetchLexicon(gatewayBase, token, timeoutMs) {
  const r = await requestApi('GET', gatewayBase, '/lexicon', null, token, timeoutMs || TIMEOUT);
  return r.ok ? r : withText(r);
}

export async function createEntry(gatewayBase, token, input, baseVersion, timeoutMs) {
  const checked = validateEntry(input);
  if (!checked.ok) {
    return { ok: false, errorCode: 'LEXICON_INVALID', error: checked.message, field: checked.field };
  }
  const body = Object.assign({}, checked.value);
  if (baseVersion) body.base_version = baseVersion;
  const r = await requestApi('POST', gatewayBase, '/lexicon/entries', body, token, timeoutMs || TIMEOUT);
  return r.ok ? r : withText(r);
}

export async function updateEntry(gatewayBase, token, id, input, baseVersion, timeoutMs) {
  const checked = validateEntry(input);
  if (!checked.ok) {
    return { ok: false, errorCode: 'LEXICON_INVALID', error: checked.message, field: checked.field };
  }
  const body = Object.assign({}, checked.value);
  if (baseVersion) body.base_version = baseVersion;
  const path = '/lexicon/entries/' + encodeURIComponent(String(id || ''));
  const r = await requestApi('POST', gatewayBase, path, body, token, timeoutMs || TIMEOUT);
  return r.ok ? r : withText(r);
}

export async function deleteEntry(gatewayBase, token, id, baseVersion, timeoutMs) {
  let path = '/lexicon/entries/' + encodeURIComponent(String(id || ''));
  if (baseVersion) path += '?base_version=' + encodeURIComponent(baseVersion);
  const r = await requestApi('DELETE', gatewayBase, path, null, token, timeoutMs || TIMEOUT);
  return r.ok ? r : withText(r);
}
