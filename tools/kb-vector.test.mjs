/**
 * 向量检索链路测试：用一个假的 /v1/embeddings 验证
 * 取向量 → 存 BLOB → 余弦排序 → mode=vector
 *   node tools/kb-vector.test.mjs
 */

import http from 'node:http';
import { spawn } from 'node:child_process';
import path from 'node:path';
import os from 'node:os';
import fs from 'node:fs';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'mmbox-vec-'));

let pass = 0;
let fail = 0;
const check = (n, c, d) => {
  if (c) {
    pass += 1;
    console.log('PASS  ' + n);
  } else {
    fail += 1;
    console.log('FAIL  ' + n + (d ? '  → ' + JSON.stringify(d) : ''));
  }
};

/** 假 embedding：把文本映射成 16 维，字面重合度越高向量越接近 */
function fakeVec(text) {
  const v = new Array(16).fill(0);
  const s = String(text || '');
  for (let i = 0; i < s.length - 1; i += 1) {
    const h = crypto.createHash('md5').update(s.slice(i, i + 2)).digest()[0];
    v[h % 16] += 1;
  }
  const norm = Math.sqrt(v.reduce((a, b) => a + b * b, 0)) || 1;
  return v.map((x) => x / norm);
}

const embedServer = http.createServer((req, res) => {
  let raw = '';
  req.on('data', (c) => { raw += c; });
  req.on('end', () => {
    let body = {};
    try { body = JSON.parse(raw || '{}'); } catch (e) { /* ignore */ }
    const inputs = Array.isArray(body.input) ? body.input : [body.input || ''];
    const data = inputs.map((t, i) => ({ object: 'embedding', index: i, embedding: fakeVec(t) }));
    const out = JSON.stringify({ object: 'list', data, model: body.model || 'fake' });
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(out);
  });
});

async function main() {
  await new Promise((r) => embedServer.listen(0, '127.0.0.1', r));
  const embedPort = embedServer.address().port;
  const PORT = 7804;
  const BASE = `http://127.0.0.1:${PORT}`;

  const child = spawn(process.execPath, ['tools/tool-gateway.mjs', '--port', String(PORT)], {
    cwd: ROOT,
    env: Object.assign({}, process.env, {
      MMBOX_DATA: TMP,
      OPEN_METEO: '0',
      FIXTURE: '1',
      EMBED_BASE: `http://127.0.0.1:${embedPort}`,
      EMBED_MODEL: 'fake-embed'
    }),
    stdio: 'ignore'
  });

  const post = async (p, body, token) => {
    const r = await fetch(BASE + p, {
      method: 'POST',
      headers: Object.assign({ 'Content-Type': 'application/json' }, token ? { Authorization: 'Bearer ' + token } : {}),
      body: JSON.stringify(body || {})
    });
    return r.json();
  };

  try {
    let ready = false;
    for (let i = 0; i < 40 && !ready; i += 1) {
      try {
        const r = await fetch(BASE + '/health');
        if (r.ok) ready = true;
      } catch (e) {
        await new Promise((r2) => setTimeout(r2, 250));
      }
    }
    check('网关起来', ready);

    const phone = '138' + String(Date.now()).slice(-8);
    await post('/api/register', { phone, username: 'vec' + String(Date.now()).slice(-5), password: 'vec-test-2026' });
    const login = await post('/api/login', { account: phone, password: 'vec-test-2026' });
    const token = login.token;
    check('登录成功', !!token);

    const doc = await post('/api/kb/documents', {
      title: '课程资料',
      text: '编译原理的语法分析通常分为自顶向下和自底向上两类。\n\n自底向上常用 LR 分析法，需要构造项目集规范族。'
    }, token);
    check('上传并生成向量', doc.ok && doc.doc.embedded === doc.doc.chunks, doc.doc);

    const hit = await post('/api/kb/search', { query: 'LR 分析法是什么' }, token);
    check('检索走向量模式', hit.ok && hit.mode === 'vector', hit.mode);
    check('命中相关片段', (hit.hits || []).length > 0 && hit.hits[0].text.includes('LR'), hit.hits);

    // 假 embedding 的绝对值没有意义，只验证"相关 > 无关"这个相对性质
    const irrelevant = await post('/api/kb/search', { query: '今天晚饭吃什么' }, token);
    const sRel = (hit.hits || [])[0] ? hit.hits[0].score : 0;
    const sIrr = (irrelevant.hits || [])[0] ? irrelevant.hits[0].score : 0;
    check('相关查询得分高于无关查询', sRel > sIrr, { sRel, sIrr });
  } finally {
    child.kill();
    embedServer.close();
  }
}

await main();
console.log('');
console.log(`PASS ${pass}   FAIL ${fail}`);
try {
  fs.rmSync(TMP, { recursive: true, force: true });
} catch (e) {
  /* ignore */
}
process.exit(fail ? 1 : 0);
