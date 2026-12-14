/**
 * 知识库接口封装（#2 第三批）
 * ------------------------------------------------------------------
 * 对齐现有网关 /api/kb/*（不改服务端契约）：
 *   GET    /api/kb/documents            文档列表 {documents:[{id,title,source,created_at,chunks}], embed}
 *   POST   /api/kb/documents            {title,text,source?} → {doc:{id,chunks,embedded}}
 *   POST   /api/kb/search               {query,topK?} → {mode, hits:[{id,docId,title,seq,text,score,mode}]}
 *   DELETE /api/kb/documents/<id>       → {ok:true} / NOT_FOUND
 *
 * 限制沿用现有接口口径，不新造：
 *   - 只收纯文本（标题 + 正文），接口不接受 PDF / Word / 图片等二进制文件；
 *   - 单次请求体（JSON 原文）不超过 64*1024 个字符，对应网关 readBody 的上限；
 *   - 标题服务端按 100 字截断，App 提前拦下并提示，避免静默截断。
 *
 * 这里只做调用与本地校验；列表状态、缓存与登录态联动见 common/store/kb-store.js。
 */

import { requestApi, errorText as genericErrorText } from './user-api.js';

export const MAX_BODY_CHARS = 64 * 1024;
/** 仅用于避免把超大文件读进内存；能否上传仍以 JSON 请求体 ≤ 64*1024 字符为准 */
export const MAX_FILE_BYTES = 2 * 1024 * 1024;
export const MAX_TITLE_CHARS = 100;
export const DEFAULT_TITLE = '未命名';
export const SUPPORTED_FILE_EXTENSIONS = ['txt', 'md', 'markdown'];

export const TIMEOUT = {
  list: 10000,
  upload: 20000,
  search: 15000,
  remove: 10000
};

export const ERROR_TEXT = {
  NO_GATEWAY: '还没填工具网关地址，先到连接设置里填上',
  NETWORK: '连不上工具网关，检查网关地址、Wi-Fi 和电脑上的服务',
  TIMEOUT: '请求超时，确认手机和电脑在同一网络后再试',
  SERVER: '工具网关出错了，稍后再试',
  BAD_REQUEST: '请求被网关拒绝，内容可能超过 64KB 上限，精简后再试',
  UNAUTHORIZED: '登录已过期，请重新登录后再试',
  BAD_DOC: '文档内容不合规，正文不能为空，改一下再上传',
  BAD_QUERY: '检索内容不能为空，输入一个问题再查',
  NOT_FOUND: '没有这份文档，可能已被删除，列表已刷新',
  KB_EMPTY: '正文不能为空，粘贴或输入要保存的内容',
  KB_TITLE_TOO_LONG: '标题最多 100 个字，精简一下再上传',
  KB_TOO_LARGE: '文档超出上限（约 64KB，含标题与格式），拆成两份再上传',
  KB_FORMAT_UNSUPPORTED: '只支持纯文本文件（.txt / .md），PDF、Word、图片等请打开后把文字粘贴到正文框',
  KB_EMPTY_QUERY: '先输入要查的内容，比如「42栋怎么走」'
};

export function errorText(code) {
  if (ERROR_TEXT[code]) return ERROR_TEXT[code];
  return genericErrorText(code);
}

export function charLen(s) {
  return Array.from(String(s === undefined || s === null ? '' : s)).length;
}

function withText(r) {
  return Object.assign({}, r, { error: errorText(r.errorCode) });
}

/**
 * 上传前本地校验（规则对齐网关）：
 *   - 正文去空格后不能为空；标题为空时用「未命名」；
 *   - 标题不超过 100 字；
 *   - JSON 请求体不超过 64*1024 字符（和网关 readBody 的 raw.length 上限一致）。
 * 通过返回 { ok:true, value:{title,text,source}, bodyChars }；
 * 失败返回 { ok:false, field, errorCode, message }。
 */
export function validateUpload(input) {
  const src = input && typeof input === 'object' ? input : {};
  const rawTitle = src.title === undefined || src.title === null ? '' : String(src.title).trim();
  if (charLen(rawTitle) > MAX_TITLE_CHARS) {
    return { ok: false, field: 'title', errorCode: 'KB_TITLE_TOO_LONG', message: errorText('KB_TITLE_TOO_LONG') };
  }
  const text = typeof src.text === 'string' ? src.text : '';
  if (!text.trim()) {
    return { ok: false, field: 'text', errorCode: 'KB_EMPTY', message: errorText('KB_EMPTY') };
  }
  const title = rawTitle || DEFAULT_TITLE;
  const value = { title, text, source: 'app' };
  const bodyChars = JSON.stringify(value).length;
  if (bodyChars > MAX_BODY_CHARS) {
    return {
      ok: false,
      field: 'text',
      errorCode: 'KB_TOO_LARGE',
      bodyChars,
      message: '文档太长了（当前 ' + bodyChars + ' 字符，上限 ' + MAX_BODY_CHARS + '，含标题与格式），拆成两份再上传'
    };
  }
  return { ok: true, value, bodyChars };
}

/** 仅支持纯文本文件类型：.txt / .md / .markdown */
export function validateFileFormat(name) {
  const base = String(name || '').trim();
  const m = /\.([A-Za-z0-9]+)$/.exec(base);
  const ext = m ? m[1].toLowerCase() : '';
  if (SUPPORTED_FILE_EXTENSIONS.indexOf(ext) >= 0) return { ok: true, ext };
  return { ok: false, errorCode: 'KB_FORMAT_UNSUPPORTED', message: errorText('KB_FORMAT_UNSUPPORTED') };
}

/** 从文件名取默认标题（去掉扩展名、截到 100 字） */
export function titleFromFileName(name) {
  const base = String(name || '').trim().replace(/^.*[\\/]/, '');
  const stem = base.replace(/\.[A-Za-z0-9]+$/, '').trim() || base;
  return Array.from(stem).slice(0, MAX_TITLE_CHARS).join('');
}

export function validateQuery(query) {
  const q = String(query === undefined || query === null ? '' : query).trim();
  if (!q) return { ok: false, errorCode: 'KB_EMPTY_QUERY', message: errorText('KB_EMPTY_QUERY') };
  return { ok: true, value: q };
}

export async function fetchDocuments(gatewayBase, token, timeoutMs) {
  const r = await requestApi('GET', gatewayBase, '/kb/documents', null, token, timeoutMs || TIMEOUT.list);
  return r.ok ? r : withText(r);
}

export async function uploadDocument(gatewayBase, token, input, timeoutMs) {
  const checked = validateUpload(input);
  if (!checked.ok) {
    return { ok: false, errorCode: checked.errorCode, error: checked.message, field: checked.field };
  }
  const r = await requestApi('POST', gatewayBase, '/kb/documents', checked.value, token, timeoutMs || TIMEOUT.upload);
  return r.ok ? r : withText(r);
}

export async function searchKnowledge(gatewayBase, token, query, topK, timeoutMs) {
  const checked = validateQuery(query);
  if (!checked.ok) return { ok: false, errorCode: checked.errorCode, error: checked.message };
  const body = { query: checked.value };
  const k = Number(topK);
  if (Number.isFinite(k) && k > 0) body.topK = Math.floor(k);
  const r = await requestApi('POST', gatewayBase, '/kb/search', body, token, timeoutMs || TIMEOUT.search);
  return r.ok ? r : withText(r);
}

export async function deleteDocument(gatewayBase, token, id, timeoutMs) {
  const path = '/kb/documents/' + encodeURIComponent(String(id === undefined || id === null ? '' : id));
  const r = await requestApi('DELETE', gatewayBase, path, null, token, timeoutMs || TIMEOUT.remove);
  return r.ok ? r : withText(r);
}
