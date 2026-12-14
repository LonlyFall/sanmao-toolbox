/**
 * 登录会话（#2 第一批）
 * ------------------------------------------------------------------
 * 把 user-api 的服务端调用和 auth-store 的本地登录态拼在一起，
 * 页面只调这里的 signIn / signUp / verify / signOut。
 */

import * as auth from '../../store/auth-store.js';
import * as api from './user-api.js';
import { clearLocal as clearKbCache } from '../../store/kb-store.js';

function clearCacheOnSwitch(prevOwner) {
  const next = auth.state.user && auth.state.user.id ? auth.state.user.id : null;
  if (prevOwner !== null && prevOwner !== undefined && next !== prevOwner) clearKbCache();
}

export async function signIn(gatewayBase, account, password) {
  auth.init();
  const prevOwner = auth.state.user && auth.state.user.id ? auth.state.user.id : null;
  const r = await api.login(gatewayBase, { account, password });
  if (!r.ok) return r;
  auth.save(r.token, r.user);
  clearCacheOnSwitch(prevOwner);
  return { ok: true, user: r.user, aliases: r.aliases || [] };
}

/** 注册成功后立刻用同一账号登录，免去用户再填一次 */
export async function signUp(gatewayBase, input) {
  auth.init();
  const prevOwner = auth.state.user && auth.state.user.id ? auth.state.user.id : null;
  const reg = await api.register(gatewayBase, input);
  if (!reg.ok) return reg;
  const r = await api.login(gatewayBase, { account: input.phone, password: input.password });
  if (!r.ok) {
    return Object.assign({}, r, { registered: true });
  }
  auth.save(r.token, r.user);
  clearCacheOnSwitch(prevOwner);
  return { ok: true, user: r.user };
}

/**
 * 启动/回到设置页时校验本地 token：
 *   active    —— 校验通过
 *   expired   —— 服务端说失效，本地已清空（调用方负责引导重新登录）
 *   offline   —— 网络不通，保留登录态
 *   no_gateway—— 还没填网关地址
 *   anonymous —— 本来就没登录
 */
export async function verify(gatewayBase) {
  auth.init();
  if (!auth.state.token) return { ok: false, state: 'anonymous' };
  if (!gatewayBase) {
    auth.markNoGateway();
    return { ok: false, state: 'no_gateway', error: api.errorText('NO_GATEWAY') };
  }
  const r = await api.me(gatewayBase, auth.state.token);
  if (r.ok) {
    auth.markValidated(r.user);
    return { ok: true, state: 'active', user: r.user };
  }
  if (r.errorCode === 'UNAUTHORIZED') {
    auth.markExpired();
    clearKbCache();
    return { ok: false, state: 'expired', error: api.errorText('UNAUTHORIZED') };
  }
  auth.markOffline(r.errorCode);
  return { ok: false, state: 'offline', errorCode: r.errorCode, error: r.error };
}

/** 本地先退出，再尽力通知服务端作废 token；服务端失败不影响本地结果 */
export async function signOut(gatewayBase) {
  auth.init();
  const token = auth.state.token;
  auth.clear();
  clearKbCache();
  if (!token || !gatewayBase) return { ok: true };
  try {
    await api.logout(gatewayBase, token);
  } catch (e) {
    /* 已经本地退出；服务端 token 会自然过期 */
  }
  return { ok: true };
}
