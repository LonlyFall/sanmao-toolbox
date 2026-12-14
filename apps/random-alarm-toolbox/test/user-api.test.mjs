/**
 * 登录客户端联调：起一个临时网关（独立数据目录），用 App 自己的
 * user-api / auth 模块走注册、登录、校验、退出、失效与断网路径。
 *   node test/user-api.test.mjs
 */

import { spawn } from 'node:child_process';
import path from 'node:path';
import os from 'node:os';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..', '..', '..');
const PORT = 7803;
const BASE = 'http://127.0.0.1:' + PORT;
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'mmbox-auth-'));

const mem = new Map();

globalThis.uni = {
  getStorageSync(key) {
    return mem.has(key) ? mem.get(key) : '';
  },
  setStorageSync(key, value) {
    mem.set(key, value);
  },
  removeStorageSync(key) {
    mem.delete(key);
  },
  request(opts) {
    const o = opts || {};
    if (o.url && o.url.indexOf('/api/login') >= 0 && o.data && o.data.account === 'timeout-case') {
      setTimeout(() => {
        if (o.fail) o.fail({ errMsg: 'request:fail timeout' });
      }, 30);
      return;
    }
    const ctrl = new AbortController();
    const timer = setTimeout(() => {
      try {
        ctrl.abort();
      } catch (e) {
        /* ignore */
      }
      if (o.fail) o.fail({ errMsg: 'request:fail timeout' });
    }, o.timeout || 60000);

    const headers = Object.assign({}, o.header || {});
    const init = { method: o.method || 'GET', headers, signal: ctrl.signal };
    if (o.data !== undefined && o.data !== null && init.method !== 'GET') {
      init.body = JSON.stringify(o.data);
    }

    fetch(o.url, init)
      .then(async (res) => {
        const text = await res.text();
        let body = null;
        try {
          body = text ? JSON.parse(text) : null;
        } catch (e) {
          body = text;
        }
        clearTimeout(timer);
        if (o.success) o.success({ statusCode: res.status, data: body });
      })
      .catch((e) => {
        clearTimeout(timer);
        if (o.fail) o.fail({ errMsg: e && e.name === 'AbortError' ? 'request:fail timeout' : String((e && e.message) || e) });
      });
  }
};

let pass = 0;
let fail = 0;

function check(name, cond, detail) {
  if (cond) {
    pass += 1;
    console.log('PASS  ' + name);
  } else {
    fail += 1;
    console.log('FAIL  ' + name + (detail === undefined ? '' : '  -> ' + JSON.stringify(detail)));
  }
}

async function waitReady() {
  for (let i = 0; i < 40; i += 1) {
    try {
      const r = await fetch(BASE + '/health');
      if (r.ok) return true;
    } catch (e) {
      /* not yet */
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  return false;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const child = spawn(process.execPath, ['tools/tool-gateway.mjs', '--port', String(PORT)], {
  cwd: ROOT,
  env: Object.assign({}, process.env, { MMBOX_DATA: TMP, OPEN_METEO: '0', FIXTURE: '1' }),
  stdio: 'ignore'
});

try {
  if (!(await waitReady())) throw new Error('网关没起来');

  const authStore = await import('../common/store/auth-store.js');
  const auth = await import('../common/agent/api/auth.js');
  const api = await import('../common/agent/api/user-api.js');

  authStore.init();

  const tag = String(Date.now()).slice(-8);
  const phone = '139' + tag;
  const username = '联调猫' + tag.slice(-4);
  const pwd = 'mmbox-2026-pass';

  // 注册并自动登录
  const up = await auth.signUp(BASE, { phone, username, password: pwd });
  check('注册并自动登录', up.ok && authStore.state.token.length >= 64 && authStore.state.user.phone === phone, up);
  check('登录后状态 active', authStore.state.status === 'active');

  const storedRaw = mem.get('mmbox_auth_v1') || '';
  const stored = (function () {
    try {
      return JSON.parse(storedRaw);
    } catch (e) {
      return null;
    }
  })();
  check('本地只存 token 与资料', !!stored && !!stored.token);
  check('本地不含密码', storedRaw.indexOf(pwd) < 0);

  // 启动校验
  const v1 = await auth.verify(BASE);
  check('/api/me 校验自动登录', v1.ok && v1.state === 'active' && authStore.state.status === 'active', v1);

  // 退出并作废旧 token
  const token = authStore.state.token;
  await auth.signOut(BASE);
  check('退出后本地清空', !authStore.state.token && !mem.has('mmbox_auth_v1'));

  const stale = await api.me(BASE, token);
  check('服务端旧 token 已作废', stale.ok === false && stale.errorCode === 'UNAUTHORIZED', stale);

  // 服务端失效 -> verify 自动清理
  const li1 = await auth.signIn(BASE, username, pwd);
  check('用户名也能登录', li1.ok && authStore.state.status === 'active');
  const token2 = authStore.state.token;
  await api.logout(BASE, token2);
  const v2 = await auth.verify(BASE);
  check('token 失效后清空并标记 expired', v2.state === 'expired' && !authStore.state.token && !mem.has('mmbox_auth_v1'), v2);

  // 错误映射
  const wrong = await auth.signIn(BASE, phone, 'wrong-pass-123');
  check('错密码映射 BAD_CREDENTIALS', wrong.ok === false && wrong.errorCode === 'BAD_CREDENTIALS', wrong);

  const dup = await auth.signUp(BASE, { phone, username: username + 'x', password: pwd });
  check('重复手机号映射 PHONE_TAKEN', dup.ok === false && dup.errorCode === 'PHONE_TAKEN', dup);

  const badPhone = await api.register(BASE, { phone: '12345', username: 'x1' + tag.slice(-4), password: pwd });
  check('手机号格式映射 BAD_PHONE', badPhone.ok === false && badPhone.errorCode === 'BAD_PHONE', badPhone);

  const weak = await api.register(BASE, { phone: '13900000001', username: 'x2' + tag.slice(-4), password: '123' });
  check('弱密码映射 WEAK_PASSWORD', weak.ok === false && weak.errorCode === 'WEAK_PASSWORD', weak);

  const badName = await api.register(BASE, { phone: '13900000002', username: 'x', password: pwd });
  check('用户名格式映射 BAD_USERNAME', badName.ok === false && badName.errorCode === 'BAD_USERNAME', badName);

  const timeout = await auth.signIn(BASE, 'timeout-case', 'whatever-123');
  check('超时映射 TIMEOUT', timeout.ok === false && timeout.errorCode === 'TIMEOUT', timeout);

  // 正常登录后再测断网
  const li2 = await auth.signIn(BASE, phone, pwd);
  check('手机号登录成功', li2.ok && authStore.state.status === 'active', li2);

  child.kill();
  await sleep(500);

  const offline = await auth.verify(BASE);
  check('断网时保留登录态并标记 offline', offline.state === 'offline' && !!authStore.state.token, offline);

  const offlineLogin = await auth.signIn(BASE, phone, pwd);
  check(
    '断网登录报 NETWORK/TIMEOUT',
    offlineLogin.ok === false && ['NETWORK', 'TIMEOUT'].indexOf(offlineLogin.errorCode) >= 0,
    offlineLogin
  );

  const noGw = await auth.verify('');
  check('没网关时标记 no_gateway 且保留 token', noGw.state === 'no_gateway' && !!authStore.state.token, noGw);

  const outOffline = await auth.signOut(BASE);
  check('断网退出也清本地', outOffline.ok && !authStore.state.token && !mem.has('mmbox_auth_v1'));
} finally {
  child.kill();
}

console.log('');
console.log(`PASS ${pass}   FAIL ${fail}`);
try {
  fs.rmSync(TMP, { recursive: true, force: true });
} catch (e) {
  /* 临时目录删不掉就算了 */
}
process.exit(fail ? 1 : 0);
