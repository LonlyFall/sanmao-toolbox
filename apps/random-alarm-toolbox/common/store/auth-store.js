/**
 * 登录态本地存储（#2 第一批）
 * ------------------------------------------------------------------
 * 只保存服务端签发的 token 和公开资料；密码从不经过这里，也不落盘。
 * token 由网关签发，30 天有效；启动时用 /api/me 校验是否还有效。
 */

const AUTH_KEY = 'mmbox_auth_v1';

/**
 * status 流转：
 *   anonymous —— 没有 token
 *   saved     —— 本地有 token，还没校验（刚启动）
 *   active    —— /api/me 校验通过
 *   offline   —— 有 token，但连不上网关，先保留登录态
 *   expired   —— 服务端明确说 token 失效，已清空
 *   no_gateway—— 有 token，但还没填网关地址
 */
export const state = {
  token: '',
  user: null,
  status: 'anonymous',
  errorCode: '',
  checkedAt: 0,
  loaded: false
};

function read() {
  try {
    const raw = uni.getStorageSync(AUTH_KEY);
    if (!raw) return null;
    return typeof raw === 'string' ? JSON.parse(raw) : raw;
  } catch (e) {
    return null;
  }
}

function write() {
  try {
    if (!state.token) {
      uni.removeStorageSync(AUTH_KEY);
      return;
    }
    uni.setStorageSync(
      AUTH_KEY,
      JSON.stringify({
        token: state.token,
        user: state.user,
        savedAt: Date.now()
      })
    );
  } catch (e) {
    /* 存储不可用时只保留内存态，不影响本次使用 */
  }
}

export function init() {
  if (state.loaded) return state;
  const raw = read();
  if (raw && typeof raw.token === 'string' && raw.token) {
    state.token = raw.token;
    state.user = raw.user && typeof raw.user === 'object' ? raw.user : null;
    state.status = 'saved';
  }
  state.loaded = true;
  return state;
}

export function isLoggedIn() {
  return !!state.token;
}

export function save(token, user) {
  state.token = String(token || '');
  state.user = user && typeof user === 'object' ? user : null;
  state.status = state.token ? 'active' : 'anonymous';
  state.errorCode = '';
  state.checkedAt = Date.now();
  write();
  return state;
}

export function markValidated(user) {
  if (user && typeof user === 'object') state.user = user;
  state.status = 'active';
  state.errorCode = '';
  state.checkedAt = Date.now();
  write();
  return state;
}

export function markOffline(errorCode) {
  state.status = 'offline';
  state.errorCode = String(errorCode || 'NETWORK');
  state.checkedAt = Date.now();
  return state;
}

export function markNoGateway() {
  state.status = 'no_gateway';
  state.errorCode = 'NO_GATEWAY';
  return state;
}

export function markExpired() {
  state.token = '';
  state.user = null;
  state.status = 'expired';
  state.errorCode = 'UNAUTHORIZED';
  state.checkedAt = Date.now();
  write();
  return state;
}

export function clear() {
  state.token = '';
  state.user = null;
  state.status = 'anonymous';
  state.errorCode = '';
  state.checkedAt = 0;
  write();
  return state;
}
