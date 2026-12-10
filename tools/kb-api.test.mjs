/**
 * 知识库接口测试：切片、检索、跨用户隔离
 *   node tools/kb-api.test.mjs
 */

import { spawn } from 'node:child_process';
import path from 'node:path';
import os from 'node:os';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const PORT = 7803;
const BASE = `http://127.0.0.1:${PORT}`;
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'mmbox-kb-'));

let pass = 0;
let fail = 0;
const check = (name, cond, detail) => {
  if (cond) {
    pass += 1;
    console.log('PASS  ' + name);
  } else {
    fail += 1;
    console.log('FAIL  ' + name + (detail ? '  → ' + JSON.stringify(detail) : ''));
  }
};

async function post(p, body, token) {
  const r = await fetch(BASE + p, {
    method: 'POST',
    headers: Object.assign({ 'Content-Type': 'application/json' }, token ? { Authorization: 'Bearer ' + token } : {}),
    body: JSON.stringify(body || {})
  });
  return r.json();
}
async function get(p, token) {
  const r = await fetch(BASE + p, { headers: token ? { Authorization: 'Bearer ' + token } : {} });
  return r.json();
}
async function del(p, token) {
  const r = await fetch(BASE + p, { method: 'DELETE', headers: token ? { Authorization: 'Bearer ' + token } : {} });
  return r.json();
}

async function waitReady() {
  for (let i = 0; i < 40; i += 1) {
    try {
      const r = await fetch(BASE + '/health');
      if (r.ok) return true;
    } catch (e) {
      /* retry */
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  return false;
}

const child = spawn(process.execPath, ['tools/tool-gateway.mjs', '--port', String(PORT)], {
  cwd: ROOT,
  env: Object.assign({}, process.env, { MMBOX_DATA: TMP, OPEN_METEO: '0', FIXTURE: '1', EMBED_BASE: '' }),
  stdio: 'ignore'
});

try {
  if (!(await waitReady())) throw new Error('网关没起来');

  const stamp = String(Date.now()).slice(-6);
  const mk = async (suffix) => {
    // 手机号必须是 11 位：139 + 7 位 + 1 位区分
    const phone = '139' + String(Date.now()).slice(-7) + suffix;
    const username = 'kb' + stamp + suffix;
    await post('/api/register', { phone, username, password: 'kb-test-2026' });
    const r = await post('/api/login', { account: phone, password: 'kb-test-2026' });
    return r.token;
  };

  const ta = await mk('1');
  const tb = await mk('2');
  check('两个用户都已登录', !!ta && !!tb);

  // A：学校地点
  const docA = await post('/api/kb/documents', {
    title: '学校地点',
    text: '42栋是番禺校区的教学楼，从宿舍步行大约 8 分钟。\n\n图书馆在 42 栋北侧，二楼有自习区。'
  }, ta);
  check('A 上传文档', docA.ok && docA.doc.chunks >= 1, docA);

  // 长文应切成多片
  const long = Array.from({ length: 12 }, (_, i) => `第${i + 1}段：` + '这是用来测试切片长度的一段说明文字。'.repeat(3)).join('\n\n');
  const docLong = await post('/api/kb/documents', { title: '长文', text: long }, ta);
  check('长文切成多片', docLong.ok && docLong.doc.chunks >= 2, docLong.doc);

  // B：完全不同的内容
  const docB = await post('/api/kb/documents', {
    title: '我的爱好',
    text: '周末喜欢去天河城看电影，常去的咖啡店在体育西路。'
  }, tb);
  check('B 上传文档', docB.ok, docB);

  // A 搜自己的词
  const hitA = await post('/api/kb/search', { query: '42栋怎么走' }, ta);
  check('A 能搜到 42栋', hitA.ok && (hitA.hits || []).length > 0, hitA);
  check('命中的是 A 的文档', (hitA.hits || [])[0] && hitA.hits[0].title === '学校地点', hitA.hits);

  // 隔离：B 搜同一个词不该命中
  const missB = await post('/api/kb/search', { query: '42栋怎么走' }, tb);
  check('B 搜不到 A 的内容', missB.ok && (missB.hits || []).length === 0, missB);

  // B 能搜到自己的
  const hitB = await post('/api/kb/search', { query: '天河城 咖啡' }, tb);
  check('B 能搜到自己的内容', hitB.ok && (hitB.hits || []).length > 0, hitB);
  check('命中的是 B 的文档', (hitB.hits || [])[0] && hitB.hits[0].title === '我的爱好', hitB.hits);

  // 文档列表
  const docs = await get('/api/kb/documents', ta);
  check('A 有 2 份文档', docs.ok && docs.documents.length === 2, docs.documents);
  check('默认走关键词检索', docs.embed === false, docs.embed);

  // 删除 A 的那份后再搜
  const removed = await del('/api/kb/documents/' + docA.doc.id, ta);
  check('删除文档', removed.ok === true, removed);
  const after = await post('/api/kb/search', { query: '42栋' }, ta);
  check('删除后搜不到', after.ok && (after.hits || []).length === 0, after);

  // 别人不能删我的
  const foreign = await del('/api/kb/documents/' + docLong.doc.id, tb);
  check('跨用户删除无效', foreign.ok === false, foreign);

  // 未登录
  const anon = await post('/api/kb/search', { query: 'x' }, '');
  check('未登录被拒', anon.ok === false && anon.error.code === 'UNAUTHORIZED', anon);
} finally {
  child.kill();
}

console.log('');
console.log(`PASS ${pass}   FAIL ${fail}`);
try {
  fs.rmSync(TMP, { recursive: true, force: true });
} catch (e) {
  /* ignore */
}
process.exit(fail ? 1 : 0);
