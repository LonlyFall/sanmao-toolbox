/**
 * 登录态本地存储 + 表单校验 单测（不依赖网络）
 *   node test/auth-store.test.mjs
 */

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

const AUTH_KEY = 'mmbox_auth_v1';
const auth = await import('../common/store/auth-store.js');
const api = await import('../common/agent/api/user-api.js');

auth.init();
check('空存储时未登录', auth.state.status === 'anonymous' && !auth.isLoggedIn());

const user = { id: 1, phone: '13800001234', username: '测试猫' };
const token = 'a'.repeat(64);
const password = 'mmbox-2026-pass';
auth.save(token, user);

check('保存后状态为已登录', auth.state.status === 'active' && auth.state.token === token);
check('用户资料可读', auth.state.user && auth.state.user.username === '测试猫');
check('只保存 token 与公开资料', (function () {
  const raw = mem.get(AUTH_KEY) || '';
  const saved = JSON.parse(raw);
  return saved.token === token && saved.user.phone === '13800001234';
})(), mem.get(AUTH_KEY));
check('密码不落盘', (function () {
  const raw = mem.get(AUTH_KEY) || '';
  return raw.indexOf(password) < 0 && !/password|passwd|pwd/i.test(raw);
})(), mem.get(AUTH_KEY));

auth.markOffline('NETWORK');
check('离线时保留 token', auth.state.status === 'offline' && auth.isLoggedIn());

auth.markNoGateway();
check('没网关时状态为 no_gateway', auth.state.status === 'no_gateway' && auth.isLoggedIn());

auth.markValidated({ id: 1, phone: '13800001234', username: '测试猫2' });
check('校验通过更新资料', auth.state.status === 'active' && auth.state.user.username === '测试猫2');

const authAfterRestart = await import('../common/store/auth-store.js?restart=1');
authAfterRestart.init();
check('模拟重启后恢复 token', authAfterRestart.state.token === token && authAfterRestart.state.status === 'saved');

auth.markExpired();
check('token 失效后清空本地', !auth.isLoggedIn() && auth.state.status === 'expired' && !mem.has(AUTH_KEY));
check('失效后资料也清空', auth.state.user === null);

auth.save(token, user);
auth.clear();
check('退出登录清空本地', !auth.isLoggedIn() && auth.state.status === 'anonymous' && !mem.has(AUTH_KEY));

check('手机号校验通过', api.validatePhone('13800001234') === '');
check('手机号校验拦截短号', api.validatePhone('12345') !== '');
check('手机号校验拦截非 1 开头', api.validatePhone('23800001234') !== '');
check('用户名允许中文', api.validateUsername('测试猫') === '');
check('用户名拦截 1 个字符', api.validateUsername('x') !== '');
check('用户名拦截非法符号', api.validateUsername('bad name!') !== '');
check('密码 8 位通过', api.validatePassword('12345678') === '');
check('密码短于 8 位拦截', api.validatePassword('123') !== '');
check('注册重复提示可照做', api.errorText('PHONE_TAKEN').indexOf('直接登录') >= 0);
check('网络错误提示可照做', api.errorText('NETWORK').indexOf('检查网关地址') >= 0);
check('未知错误有兜底文案', api.errorText('SOMETHING_NEW').length > 0);

console.log('');
console.log(`PASS ${pass}   FAIL ${fail}`);
process.exit(fail ? 1 : 0);
