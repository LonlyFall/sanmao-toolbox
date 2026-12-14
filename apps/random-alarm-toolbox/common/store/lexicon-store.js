/**
 * 地点词典同步状态（#2 第二批）
 * ------------------------------------------------------------------
 * 服务端（电脑上的工具网关）是唯一真相源，多台设备以服务端快照版本为准：
 *   - sync()        拉最新整包快照，成功后写本地缓存
 *   - 增 / 改 / 删  都带上当前快照 version 作为 base_version；成功后直接用
 *                   服务端返回的新快照覆盖本地
 *   - 冲突          LEXICON_CONFLICT 时服务端附带最新快照，立即应用并提示重试
 *   - 断网 / 超时   保留上次缓存供查看，写入失败给出可操作提示，不假装成功
 *   - 登录失效      UNAUTHORIZED 清 token 与本地缓存，回登录页
 * 缓存按账号 id 隔离，换账号会清掉上一个账号的缓存。
 */

import * as auth from './auth-store.js';
import * as api from '../agent/api/lexicon-api.js';

const CACHE_KEY = 'mmbox_lexicon_v1';

function emptyLexicon() {
  return { version: '', source: 'user', updated_at: '', entries: [] };
}

function normalizeLexicon(raw) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const entries = Array.isArray(src.entries)
    ? src.entries
        .filter((e) => e && typeof e === 'object' && e.id && e.term)
        .map((e) => ({
          id: String(e.id),
          term: String(e.term),
          meaning: String(e.meaning || ''),
          type: String(e.type || 'other'),
          tags: Array.isArray(e.tags) ? e.tags.map(String) : [],
          version: Number(e.version) || 1
        }))
    : [];
  return {
    version: String(src.version || ''),
    source: src.source || 'user',
    updated_at: String(src.updated_at || ''),
    entries
  };
}

export const state = {
  status: 'idle', // idle | loading | ready | offline | error | anonymous
  lexicon: emptyLexicon(),
  errorCode: '',
  error: '',
  stale: false,
  loaded: false,
  ownerId: null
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
    if (!state.lexicon.version || !state.ownerId) {
      uni.removeStorageSync(CACHE_KEY);
      return;
    }
    uni.setStorageSync(CACHE_KEY, JSON.stringify({ ownerId: state.ownerId, lexicon: state.lexicon, savedAt: Date.now() }));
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
  if (raw && raw.lexicon && owner && raw.ownerId === owner) {
    state.lexicon = normalizeLexicon(raw.lexicon);
    state.ownerId = owner;
    state.stale = true;
  } else {
    state.lexicon = emptyLexicon();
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

/**
 * 页面显示前同步账号归属：换账号或已退出时立刻清掉内存与本地缓存，
 * 避免异步网络请求返回前短暂露出上一个账号的词库。
 */
export function bindOwner() {
  init();
  auth.init();
  if (!auth.state.token || !uid()) {
    if (state.ownerId !== null || state.lexicon.version || state.lexicon.entries.length) clearLocal();
    state.status = 'anonymous';
    state.errorCode = '';
    state.error = '';
    return null;
  }
  ensureOwner();
  return state.ownerId;
}

export function clearLocal() {
  state.lexicon = emptyLexicon();
  state.ownerId = null;
  state.errorCode = '';
  state.error = '';
  state.stale = false;
  removeCache();
}

function applyLexicon(lexicon) {
  state.lexicon = normalizeLexicon(lexicon);
  state.ownerId = uid() || state.ownerId;
  state.status = 'ready';
  state.errorCode = '';
  state.error = '';
  state.stale = false;
  writeCache();
}

function expireSession() {
  auth.markExpired();
  clearLocal();
  state.status = 'anonymous';
  state.errorCode = 'UNAUTHORIZED';
  state.error = api.errorText('UNAUTHORIZED');
}

/** 拉取服务端最新快照；失败时保留缓存并标明离线 / 未登录 */
export async function sync(gatewayBase) {
  init();
  auth.init();
  if (!auth.state.token) {
    clearLocal();
    state.status = 'anonymous';
    state.errorCode = '';
    state.error = '';
    return { ok: false, state: 'anonymous', errorCode: '', error: '' };
  }
  ensureOwner();
  state.status = 'loading';
  state.errorCode = '';
  state.error = '';

  const r = await api.fetchLexicon(gatewayBase, auth.state.token);
  if (r.ok) {
    applyLexicon(r.lexicon);
    return { ok: true, state: 'ready', lexicon: state.lexicon };
  }
  if (r.errorCode === 'UNAUTHORIZED') {
    expireSession();
    return { ok: false, state: 'expired', errorCode: 'UNAUTHORIZED', error: state.error };
  }

  const hasCache = !!state.lexicon.version;
  state.status = hasCache ? 'offline' : 'error';
  state.stale = hasCache;
  state.errorCode = r.errorCode || 'NETWORK';
  state.error = r.error || api.errorText(state.errorCode);
  return { ok: false, state: state.status, errorCode: state.errorCode, error: state.error };
}

async function mutate(gatewayBase, send) {
  init();
  auth.init();
  if (!auth.state.token) {
    clearLocal();
    state.status = 'anonymous';
    return { ok: false, errorCode: 'UNAUTHORIZED', error: api.errorText('UNAUTHORIZED') };
  }
  ensureOwner();

  // 还没有任何快照版本时先拉一次，避免不带 base_version 盲写
  if (!state.lexicon.version) {
    const s = await sync(gatewayBase);
    if (!s.ok && !state.lexicon.version) {
      return { ok: false, errorCode: s.errorCode || state.errorCode || 'NETWORK', error: s.error || state.error || api.errorText('NETWORK') };
    }
  }

  const baseVersion = state.lexicon.version;
  const r = await send(auth.state.token, baseVersion);
  if (r.ok) {
    applyLexicon(r.lexicon);
    return r;
  }

  if (r.errorCode === 'UNAUTHORIZED') {
    expireSession();
    return Object.assign({}, r, { error: state.error });
  }

  if (r.errorCode === 'LEXICON_CONFLICT') {
    const current = r.details && r.details.current;
    if (current && Array.isArray(current.entries)) {
      applyLexicon(current);
    } else {
      await sync(gatewayBase);
    }
    state.errorCode = 'LEXICON_CONFLICT';
    state.error = api.errorText('LEXICON_CONFLICT');
    return Object.assign({}, r, { error: state.error, refreshed: true });
  }

  if (r.errorCode === 'NOT_FOUND') {
    await sync(gatewayBase);
    return Object.assign({}, r, { refreshed: true });
  }

  return r;
}

export function addEntry(gatewayBase, input) {
  return mutate(gatewayBase, (token, baseVersion) => api.createEntry(gatewayBase, token, input, baseVersion));
}

export function editEntry(gatewayBase, id, input) {
  return mutate(gatewayBase, (token, baseVersion) => api.updateEntry(gatewayBase, token, id, input, baseVersion));
}

export function removeEntry(gatewayBase, id) {
  return mutate(gatewayBase, (token, baseVersion) => api.deleteEntry(gatewayBase, token, id, baseVersion));
}

/** 供 #14 一句话建待办读取：返回当前快照（离线时是上次缓存），空词典返回 null */
export function snapshotForParse() {
  init();
  return api.toParseLexicon(state.lexicon);
}
