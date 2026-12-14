/**
 * 知识库状态（#2 第三批）
 * ------------------------------------------------------------------
 * 服务端（电脑上的工具网关）是唯一真相源，文档按账号保存在服务端：
 *   - sync()          拉取当前账号的文档列表，成功后写本地缓存（只缓存列表，不缓存检索结果）
 *   - upload()        先本地校验（正文非空、标题 ≤100 字、JSON ≤64KB），成功后再刷新列表
 *   - search()        检索当前账号的内容，结果带出处（文档标题 + 段号）；不落盘
 *   - removeDocument() 删除文档并刷新列表
 *   - 断网 / 超时     保留上次列表供查看，操作失败给出可操作提示，不假装成功
 *   - 登录失效        UNAUTHORIZED 清 token 与本地缓存，回登录页
 * 缓存按账号 id 隔离；退出、换账号或 token 失效时立即清空（auth.js 退出/换号时调用 clearLocal）。
 */

import * as auth from './auth-store.js';
import * as api from '../agent/api/kb-api.js';

const CACHE_KEY = 'mmbox_kb_v1';

function emptySearch() {
  return { query: '', mode: '', hits: [], at: 0, done: false };
}

function normalizeDoc(d) {
  const id = Number(d.id);
  return {
    id: Number.isFinite(id) ? id : String(d.id),
    title: String(d.title || api.DEFAULT_TITLE),
    chunks: Number(d.chunks) || 0,
    source: String(d.source || ''),
    created_at: Number(d.created_at) || 0
  };
}

function normalizeDocs(raw) {
  if (!Array.isArray(raw)) return [];
  return raw.filter((d) => d && typeof d === 'object' && d.id !== undefined && d.id !== null).map(normalizeDoc);
}

function normalizeHit(h) {
  const src = h && typeof h === 'object' ? h : {};
  return {
    id: src.id,
    docId: src.docId !== undefined ? src.docId : src.doc_id,
    title: String(src.title || api.DEFAULT_TITLE),
    seq: Number(src.seq) || 0,
    text: String(src.text || ''),
    score: Number(src.score) || 0,
    mode: src.mode === 'vector' ? 'vector' : 'keyword'
  };
}

export const state = {
  status: 'idle', // idle | loading | ready | offline | error | anonymous
  documents: [],
  embed: false,
  errorCode: '',
  error: '',
  stale: false,
  loaded: false,
  hasData: false,
  ownerId: null,
  search: emptySearch()
};

function uid() {
  const u = auth.state.user;
  return u && u.id ? u.id : null;
}

function readCache() {
  try {
    const raw = uni.getStorageSync(CACHE_KEY);
    if (!raw) return null;
    return typeof raw === 'string' ? JSON.parse(raw) : raw;
  } catch (e) {
    return null;
  }
}

function writeCache() {
  try {
    if (!state.ownerId) {
      uni.removeStorageSync(CACHE_KEY);
      return;
    }
    uni.setStorageSync(
      CACHE_KEY,
      JSON.stringify({ ownerId: state.ownerId, documents: state.documents, embed: state.embed, savedAt: Date.now() })
    );
  } catch (e) {
    /* 存储不可用时只保留内存态 */
  }
}

function removeCache() {
  try {
    uni.removeStorageSync(CACHE_KEY);
  } catch (e) {
    /* ignore */
  }
}

export function init() {
  if (state.loaded) return state;
  auth.init();
  const owner = uid();
  const raw = readCache();
  if (raw && Array.isArray(raw.documents) && owner && raw.ownerId === owner) {
    state.documents = normalizeDocs(raw.documents);
    state.embed = !!raw.embed;
    state.ownerId = owner;
    state.stale = true;
    state.hasData = true;
  } else {
    state.documents = [];
    state.embed = false;
    state.ownerId = owner;
    if (raw) removeCache();
  }
  state.loaded = true;
  return state;
}

/** 换账号时清空上一个账号的缓存；首次登录只认领不沿用旧数据 */
function ensureOwner() {
  const owner = uid();
  if (!owner) return;
  if (state.ownerId !== null && state.ownerId !== owner) clearLocal();
  state.ownerId = owner;
}

/** 清空最近一次检索结果（不影响文档列表与缓存） */
export function clearSearch() {
  state.search = emptySearch();
}

/** 退出 / 换账号 / token 失效时立即清理内存与本地缓存 */
export function clearLocal() {
  state.documents = [];
  state.embed = false;
  state.ownerId = null;
  state.errorCode = '';
  state.error = '';
  state.stale = false;
  state.hasData = false;
  state.search = emptySearch();
  state.status = 'anonymous';
  removeCache();
}

/**
 * 页面显示前同步账号归属：换账号或已退出时立刻清掉内存与本地缓存，
 * 避免异步请求返回前短暂露出上一个账号的文档。
 */
export function bindOwner() {
  init();
  auth.init();
  if (!auth.state.token || !uid()) {
    if (state.ownerId !== null || state.documents.length || state.hasData || state.search.done || readCache()) {
      clearLocal();
    }
    state.status = 'anonymous';
    state.errorCode = '';
    state.error = '';
    return null;
  }
  ensureOwner();
  return state.ownerId;
}

function applyList(documents, embed) {
  state.documents = normalizeDocs(documents);
  state.embed = !!embed;
  state.ownerId = uid() || state.ownerId;
  state.status = 'ready';
  state.errorCode = '';
  state.error = '';
  state.stale = false;
  state.hasData = true;
  writeCache();
}

function expireSession() {
  auth.markExpired();
  clearLocal();
  state.status = 'anonymous';
  state.errorCode = 'UNAUTHORIZED';
  state.error = api.errorText('UNAUTHORIZED');
}

function noSession() {
  clearLocal();
  return { ok: false, errorCode: 'UNAUTHORIZED', error: api.errorText('UNAUTHORIZED') };
}

/** 拉取当前账号的文档列表；失败时保留缓存并标明离线 / 未登录 */
export async function sync(gatewayBase) {
  init();
  auth.init();
  if (!auth.state.token) {
    clearLocal();
    return { ok: false, state: 'anonymous', errorCode: '', error: '' };
  }
  ensureOwner();
  state.status = 'loading';
  state.errorCode = '';
  state.error = '';

  const r = await api.fetchDocuments(gatewayBase, auth.state.token);
  if (r.ok) {
    applyList(r.documents, r.embed);
    return { ok: true, state: 'ready', documents: state.documents };
  }
  if (r.errorCode === 'UNAUTHORIZED') {
    expireSession();
    return { ok: false, state: 'expired', errorCode: 'UNAUTHORIZED', error: state.error };
  }

  state.status = state.hasData ? 'offline' : 'error';
  state.stale = state.hasData;
  state.errorCode = r.errorCode || 'NETWORK';
  state.error = r.error || api.errorText(state.errorCode);
  return { ok: false, state: state.status, errorCode: state.errorCode, error: state.error };
}

/** 上传纯文本文档；本地校验不过不发请求，成功后刷新列表 */
export async function upload(gatewayBase, input) {
  init();
  auth.init();
  if (!auth.state.token) return noSession();
  ensureOwner();

  const checked = api.validateUpload(input);
  if (!checked.ok) {
    return { ok: false, errorCode: checked.errorCode, error: checked.message, field: checked.field };
  }
  const r = await api.uploadDocument(gatewayBase, auth.state.token, checked.value);
  if (r.ok) {
    const s = await sync(gatewayBase);
    return { ok: true, doc: r.doc, refreshed: !!s.ok };
  }
  if (r.errorCode === 'UNAUTHORIZED') {
    expireSession();
    return Object.assign({}, r, { error: state.error });
  }
  return r;
}

/** 检索当前账号的知识库；结果只放内存，不写本地缓存 */
export async function search(gatewayBase, query, topK) {
  init();
  auth.init();
  if (!auth.state.token) return noSession();
  ensureOwner();

  const checked = api.validateQuery(query);
  if (!checked.ok) {
    return { ok: false, errorCode: checked.errorCode, error: checked.message };
  }
  const r = await api.searchKnowledge(gatewayBase, auth.state.token, checked.value, topK);
  if (r.ok) {
    const hits = Array.isArray(r.hits) ? r.hits.map(normalizeHit) : [];
    const mode = String(r.mode || (hits[0] && hits[0].mode) || 'keyword');
    state.search = { query: checked.value, mode, hits, at: Date.now(), done: true };
    return { ok: true, query: checked.value, mode, hits };
  }
  if (r.errorCode === 'UNAUTHORIZED') {
    expireSession();
    return Object.assign({}, r, { error: state.error });
  }
  return r;
}

/** 删除文档；成功后刷新列表，已被删除（NOT_FOUND）也会刷新并给出可读提示 */
export async function removeDocument(gatewayBase, id) {
  init();
  auth.init();
  if (!auth.state.token) return noSession();
  ensureOwner();

  const r = await api.deleteDocument(gatewayBase, auth.state.token, id);
  if (r.ok) {
    clearSearch();
    const s = await sync(gatewayBase);
    return { ok: true, refreshed: !!s.ok };
  }
  if (r.errorCode === 'UNAUTHORIZED') {
    expireSession();
    return Object.assign({}, r, { error: state.error });
  }
  if (r.errorCode === 'NOT_FOUND') {
    await sync(gatewayBase);
    return Object.assign({}, r, { error: api.errorText('NOT_FOUND'), refreshed: true });
  }
  return r;
}
