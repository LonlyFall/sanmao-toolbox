/**
 * 用户接口调用（#2 第一批）
 * ------------------------------------------------------------------
 * 对网关的 /api/register、/api/login、/api/me、/api/logout 做一层薄封装：
 *   - 业务错误（网关返回 ok:false）统一成 errorCode + 可读提示
 *   - 网络错误区分「连不上」「超时」「服务端错误」
 *   - 登录后的接口带 Authorization: Bearer <token>
 *
 * 不在这里做状态保存；会话拼装见 common/agent/api/auth.js。
 */

import { getJSON, postJSON, deleteJSON } from '../http.js';
import { normalizeBase } from '../connectivity.js';

const DEFAULT_TIMEOUT = 10000;

/** 服务端错误码 + 本地错误码，统一成一句能照做的话 */
export const ERROR_TEXT = {
  NO_GATEWAY: '还没填工具网关地址，先到连接设置里填上',
  NETWORK: '连不上工具网关，检查网关地址、Wi-Fi 和电脑上的服务',
  TIMEOUT: '请求超时，确认手机和电脑在同一网络后再试',
  SERVER: '工具网关出错了，稍后再试',
  BAD_REQUEST: '请求格式不对，重试一次',
  BAD_PHONE: '手机号格式不对：要 11 位、以 1 开头',
  BAD_USERNAME: '账号名要 2–20 位，可用中文、字母、数字、下划线',
  WEAK_PASSWORD: '密码至少 8 位',
  PHONE_TAKEN: '这个手机号已经注册过，直接登录就行',
  USERNAME_TAKEN: '账号名已被占用，换一个试试',
  BAD_CREDENTIALS: '账号或密码不对，检查后重试',
  UNAUTHORIZED: '登录已过期，请重新登录'
};

export function errorText(code) {
  return ERROR_TEXT[code] || '出了点问题，稍后再试';
}

/* ---------- 表单校验（规则与网关 user-store.mjs 保持一致） ---------- */

export function validatePhone(value) {
  return /^1[3-9]\d{9}$/.test(String(value || '').trim()) ? '' : ERROR_TEXT.BAD_PHONE;
}

export function validateUsername(value) {
  const s = String(value || '').trim();
  if (!s) return '账号名不能为空';
  if (!/^[\w\u4e00-\u9fa5-]{2,20}$/.test(s)) return ERROR_TEXT.BAD_USERNAME;
  return '';
}

export function validatePassword(value) {
  return String(value || '').length >= 8 ? '' : ERROR_TEXT.WEAK_PASSWORD;
}

/* ---------- 请求与错误归一 ---------- */

function mapError(e) {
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
 * 通用网关调用（GET / POST / DELETE）。错误结果保留 errorCode、serverMessage，
 * 以及网关可选回的 retryable / details（词典冲突时 details.current 是最新快照）。
 */
export async function requestApi(method, gatewayBase, path, payload, token, timeoutMs) {
  const base = normalizeBase(gatewayBase);
  if (!base) {
    return { ok: false, errorCode: 'NO_GATEWAY', error: errorText('NO_GATEWAY') };
  }
  const url = base + '/api' + path;
  const headers = token ? { Authorization: 'Bearer ' + token } : null;
  try {
    let data;
    if (method === 'GET') data = await getJSON(url, timeoutMs || DEFAULT_TIMEOUT, headers);
    else if (method === 'DELETE') data = await deleteJSON(url, timeoutMs || DEFAULT_TIMEOUT, headers);
    else data = await postJSON(url, payload || {}, timeoutMs || DEFAULT_TIMEOUT, headers);
    if (data && data.ok) return Object.assign({ ok: true }, data);
    const err = (data && data.error) || {};
    const code = err.code || 'SERVER';
    return {
      ok: false,
      errorCode: code,
      error: errorText(code),
      serverMessage: err.message || '',
      retryable: !!err.retryable,
      details: err.details || null
    };
  } catch (e) {
    const code = mapError(e);
    return { ok: false, errorCode: code, error: errorText(code) };
  }
}

function call(method, gatewayBase, path, payload, token, timeoutMs) {
  return requestApi(method, gatewayBase, path, payload, token, timeoutMs);
}

/* ---------- 四个接口 ---------- */

export function register(gatewayBase, body, timeoutMs) {
  return call('POST', gatewayBase, '/register', {
    phone: String((body && body.phone) || '').trim(),
    username: String((body && body.username) || '').trim(),
    password: String((body && body.password) || '')
  }, '', timeoutMs);
}

export function login(gatewayBase, body, timeoutMs) {
  return call('POST', gatewayBase, '/login', {
    account: String((body && body.account) || '').trim(),
    password: String((body && body.password) || '')
  }, '', timeoutMs);
}

export function me(gatewayBase, token, timeoutMs) {
  return call('GET', gatewayBase, '/me', null, token, timeoutMs || 8000);
}

export function logout(gatewayBase, token, timeoutMs) {
  return call('POST', gatewayBase, '/logout', {}, token, timeoutMs || 5000);
}
