/**
 * 用户接口测试：起一个临时网关（独立数据目录），跑完整流程
 *   node tools/user-api.test.mjs
 */

import { spawn } from 'node:child_process';
import path from 'node:path';
import os from 'node:os';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const PORT = 7802;
const BASE = `http://127.0.0.1:${PORT}`;
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'mmbox-users-'));

let pass = 0;
let fail = 0;

function check(name, cond, detail) {
  if (cond) {
    pass += 1;
    console.log('PASS  ' + name);
  } else {
    fail += 1;
    console.log('FAIL  ' + name + (detail ? '  → ' + JSON.stringify(detail) : ''));
  }
}

async function post(p, body, token) {
  const r = await fetch(BASE + p, {
    method: 'POST',
    headers: Object.assign({ 'Content-Type': 'application/json' }, token ? { Authorization: 'Bearer ' + token } : {}),
    body: JSON.stringify(body || {})
  });
  return r.json();
}

async function get(p, token) {
  const r = await fetch(BASE + p, {
    headers: token ? { Authorization: 'Bearer ' + token } : {}
  });
  return r.json();
}

async function del(p, token) {
  const r = await fetch(BASE + p, {
    method: 'DELETE',
    headers: token ? { Authorization: 'Bearer ' + token } : {}
  });
  return r.json();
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

const child = spawn(process.execPath, ['tools/tool-gateway.mjs', '--port', String(PORT)], {
  cwd: ROOT,
  env: Object.assign({}, process.env, { MMBOX_DATA: TMP, OPEN_METEO: '0', FIXTURE: '1' }),
  stdio: 'ignore'
});

try {
  if (!(await waitReady())) throw new Error('网关没起来');

  const phone = '138' + String(Date.now()).slice(-8);
  const username = '测试猫' + String(Date.now()).slice(-4);
  const pwd = 'mmbox-2026-pass';

  // 注册
  const reg = await post('/api/register', { phone, username, password: pwd });
  check('注册成功', reg.ok && reg.user && reg.user.id > 0, reg);
  check('返回不含密码字段', reg.user && !('pwd_hash' in reg.user) && !('pwd_salt' in reg.user), reg.user);

  // 注册校验
  const dupPhone = await post('/api/register', { phone, username: username + 'x', password: pwd });
  check('手机号重复被拒', dupPhone.ok === false && dupPhone.error.code === 'PHONE_TAKEN', dupPhone);

  const badPhone = await post('/api/register', { phone: '12345', username: 'x1', password: pwd });
  check('手机号格式校验', badPhone.ok === false && badPhone.error.code === 'BAD_PHONE', badPhone);

  const weak = await post('/api/register', { phone: '13900000001', username: 'x2', password: '123' });
  check('弱密码被拒', weak.ok === false && weak.error.code === 'WEAK_PASSWORD', weak);

  // 登录
  const login = await post('/api/login', { account: phone, password: pwd });
  check('登录成功', login.ok && typeof login.token === 'string' && login.token.length >= 64, login.ok);
  const token = login.token;
  // 测试从本机发起，所以是"本机"而不是"局域网"
  check('登录返回最近位置', login.user && ['本机', '局域网'].includes(login.user.lastLoginHint), login.user);

  const wrong = await post('/api/login', { account: phone, password: 'wrong-password' });
  check('错密码被拒', wrong.ok === false && wrong.error.code === 'BAD_CREDENTIALS', wrong);

  // 需要登录的接口
  const noAuth = await get('/api/me');
  check('未登录访问被拒', noAuth.ok === false && noAuth.error.code === 'UNAUTHORIZED', noAuth);

  const me = await get('/api/me', token);
  check('带 token 取到资料', me.ok && me.user && me.user.phone === phone, me.ok);

  // 地点词典
  const add = await post('/api/aliases', { alias: '42栋', meaning: '番禺校区教学楼 42 栋，从宿舍步行约 8 分钟' }, token);
  check('新增地点', add.ok && add.alias && add.alias.id > 0, add);

  const again = await post('/api/aliases', { alias: '42栋', meaning: '番禺校区教学楼 42 栋，在湖边' }, token);
  check('同名地点是更新不是新增', again.ok && again.alias.updated === true, again);

  const list = await get('/api/aliases', token);
  check('列表只有一条', list.ok && list.aliases.length === 1, list.aliases);
  check('含义已更新', list.aliases[0].meaning.includes('湖边'), list.aliases[0]);

  const empty = await post('/api/aliases', { alias: '', meaning: 'x' }, token);
  check('空叫法被拒', empty.ok === false && empty.error.code === 'BAD_ALIAS', empty);

  const removed = await del('/api/aliases/' + list.aliases[0].id, token);
  check('删除地点', removed.ok === true, removed);

  const after = await get('/api/aliases', token);
  check('删除后为空', after.ok && after.aliases.length === 0, after.aliases);

  // 登出
  const out = await post('/api/logout', {}, token);
  check('登出成功', out.ok === true, out);
  const stale = await get('/api/me', token);
  check('登出后 token 失效', stale.ok === false && stale.error.code === 'UNAUTHORIZED', stale);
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
