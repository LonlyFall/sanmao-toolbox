/**
 * 地点词典接口测试（#2 第二批）：起临时网关，跑 CRUD、校验、多端同步冲突、
 * 用户隔离、旧 /api/aliases 兼容、容量上限与重启持久化。
 *   node tools/lexicon-api.test.mjs
 */

import { spawn } from 'node:child_process';
import path from 'node:path';
import os from 'node:os';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const PORT = 7804;
const BASE = `http://127.0.0.1:${PORT}`;
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'mmbox-lexicon-'));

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

async function call(method, p, body, token) {
  const headers = {};
  if (token) headers.Authorization = 'Bearer ' + token;
  const init = { method, headers };
  if (body !== undefined) {
    headers['Content-Type'] = 'application/json';
    init.body = JSON.stringify(body);
  }
  const r = await fetch(BASE + p, init);
  return r.json();
}
const post = (p, body, token) => call('POST', p, body || {}, token);
const put = (p, body, token) => call('PUT', p, body || {}, token);
const get = (p, token) => call('GET', p, undefined, token);
const del = (p, token) => call('DELETE', p, undefined, token);

async function waitReady() {
  for (let i = 0; i < 60; i += 1) {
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

function startGateway() {
  return spawn(process.execPath, ['tools/tool-gateway.mjs', '--port', String(PORT)], {
    cwd: ROOT,
    env: Object.assign({}, process.env, { MMBOX_DATA: TMP, OPEN_METEO: '0', FIXTURE: '1' }),
    stdio: 'ignore'
  });
}

let child = startGateway();

try {
  if (!(await waitReady())) throw new Error('网关没起来');

  const pwd = 'mmbox-2026-pass';
  const tag = String(Date.now()).slice(-8);
  let phoneSeq = 0;
  async function newUser(prefix, name) {
    phoneSeq += 1;
    const phone = prefix + String(Date.now()).slice(-6) + String(phoneSeq).padStart(2, '0');
    const username = name + tag.slice(-4);
    const reg = await post('/api/register', { phone, username, password: pwd });
    if (!reg.ok) throw new Error('注册失败: ' + JSON.stringify(reg));
    const login = await post('/api/login', { account: phone, password: pwd });
    if (!login.ok) throw new Error('登录失败: ' + JSON.stringify(login));
    return { phone, username, token: login.token, id: reg.user.id };
  }

  const A = await newUser('137', '词典甲');
  const B = await newUser('136', '词典乙');
  const C = await newUser('135', '词典丙');

  /* ---------- 1. 未登录 ---------- */
  const noAuthGet = await get('/api/lexicon');
  check('未登录读词典被拒 UNAUTHORIZED', noAuthGet.ok === false && noAuthGet.error.code === 'UNAUTHORIZED', noAuthGet);
  const noAuthPost = await post('/api/lexicon/entries', { term: '42栋', meaning: '教学楼', type: 'place' });
  check('未登录写词典被拒 UNAUTHORIZED', noAuthPost.ok === false && noAuthPost.error.code === 'UNAUTHORIZED', noAuthPost);
  const badToken = await get('/api/lexicon', 'f'.repeat(64));
  check('假 token 被拒 UNAUTHORIZED', badToken.ok === false && badToken.error.code === 'UNAUTHORIZED', badToken);

  /* ---------- 2. 新账号：空快照符合契约 ---------- */
  const empty = await get('/api/lexicon', A.token);
  const L0 = empty.lexicon || {};
  check('新账号读到空词典', empty.ok === true && Array.isArray(L0.entries) && L0.entries.length === 0, empty);
  check('快照字段严格对齐契约', JSON.stringify(Object.keys(L0).sort()) === JSON.stringify(['entries', 'source', 'updated_at', 'version']), L0);
  check('新账号快照 source=user、版本 -00', L0.source === 'user' && /^lex-\d{4}-\d{2}-\d{2}-00$/.test(L0.version), L0.version);
  check('updated_at 是带 +08:00 的 ISO8601', /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\+08:00$/.test(L0.updated_at), L0.updated_at);
  const emptyAgain = await get('/api/lexicon', A.token);
  check('空快照重复读取稳定', emptyAgain.lexicon.version === L0.version && emptyAgain.lexicon.updated_at === L0.updated_at, emptyAgain.lexicon);

  /* ---------- 3. 新增 ---------- */
  const created = await post('/api/lexicon/entries', {
    term: ' 42栋 ', meaning: ' 计算机学院楼 ', type: 'place', tags: ['campus', 'building'], base_version: L0.version
  }, A.token);
  const e1 = created.entry || {};
  check('新增词条成功', created.ok === true && /^lx_\d+$/.test(e1.id), created);
  check('词与含义去首尾空格', e1.term === '42栋' && e1.meaning === '计算机学院楼', e1);
  check('词条字段严格对齐契约', JSON.stringify(Object.keys(e1).sort()) === JSON.stringify(['id', 'meaning', 'tags', 'term', 'type', 'version']), e1);
  check('新词条修订号从 1 开始', e1.version === 1 && e1.type === 'place' && e1.tags.join(',') === 'campus,building', e1);
  const L1 = created.lexicon;
  check('词库级版本随新增 +1', L1.version !== L0.version && L1.version.endsWith('-01') && L1.entries.length === 1, L1.version);

  const dup = await post('/api/lexicon/entries', { term: ' 42栋 ', meaning: '别的楼', type: 'place' }, A.token);
  check('重复词（带空格）被拒 LEXICON_DUPLICATE_TERM', dup.ok === false && dup.error.code === 'LEXICON_DUPLICATE_TERM', dup);
  const afterDup = await get('/api/lexicon', A.token);
  check('重复被拒后词库不变', afterDup.lexicon.version === L1.version && afterDup.lexicon.entries.length === 1, afterDup.lexicon);

  const canteen = await post('/api/lexicon/entries', { term: '老食堂', meaning: '第一食堂', type: 'place', tags: [], base_version: L1.version }, A.token);
  check('加第二条', canteen.ok === true && canteen.lexicon.entries.length === 2 && canteen.lexicon.version.endsWith('-02'), canteen);
  const L2 = canteen.lexicon;

  /* ---------- 4. 字段校验（用户 B，不影响 A） ---------- */
  const invalidCases = [
    ['空词', { term: '   ', meaning: 'x', type: 'place' }, 'term'],
    ['词超 20 字', { term: '字'.repeat(21), meaning: 'x', type: 'place' }, 'term'],
    ['含义为空', { term: '词', meaning: '  ', type: 'place' }, 'meaning'],
    ['含义超 80 字', { term: '词', meaning: '字'.repeat(81), type: 'place' }, 'meaning'],
    ['类型非法', { term: '词', meaning: 'x', type: 'location' }, 'type'],
    ['缺类型', { term: '词', meaning: 'x' }, 'type'],
    ['标签不是数组', { term: '词', meaning: 'x', type: 'item', tags: 'campus' }, 'tags'],
    ['标签超 5 个', { term: '词', meaning: 'x', type: 'item', tags: ['a', 'b', 'c', 'd', 'e', 'f'] }, 'tags'],
    ['单个标签超 12 字', { term: '词', meaning: 'x', type: 'item', tags: ['字'.repeat(13)] }, 'tags'],
    ['空标签', { term: '词', meaning: 'x', type: 'item', tags: [' '] }, 'tags'],
    ['时间别名含义不是时间', { term: '早八', meaning: '早上八点', type: 'time_alias' }, 'meaning'],
    ['时间别名区间倒序', { term: '早八', meaning: '10:00-09:00', type: 'time_alias' }, 'meaning'],
    ['时间别名 24 点非法', { term: '早八', meaning: '24:00', type: 'time_alias' }, 'meaning']
  ];
  let invalidOk = 0;
  for (const [name, body, field] of invalidCases) {
    const r = await post('/api/lexicon/entries', body, B.token);
    const good = r.ok === false && r.error.code === 'LEXICON_INVALID' && r.error.details && r.error.details.field === field && r.error.retryable === false;
    if (good) invalidOk += 1;
    else console.log('  校验失败用例不符: ' + name + ' -> ' + JSON.stringify(r));
  }
  check('13 种非法词条全部 LEXICON_INVALID 且标明字段', invalidOk === invalidCases.length, { invalidOk });
  const bAfterInvalid = await get('/api/lexicon', B.token);
  check('非法请求不落库不升版本', bAfterInvalid.lexicon.entries.length === 0 && bAfterInvalid.lexicon.version === L0.version.replace(/-00$/, '-00'), bAfterInvalid.lexicon);

  for (const [term, meaning] of [['早八', '08:00'], ['早八到十点', '08:00-10:00']]) {
    const r = await post('/api/lexicon/entries', { term, meaning, type: 'time_alias' }, B.token);
    check('时间别名合法：' + meaning, r.ok === true && r.entry.meaning === meaning, r);
  }

  /* ---------- 5. 修改 ---------- */
  const curA = (await get('/api/lexicon', A.token)).lexicon;
  const upd = await post('/api/lexicon/entries/' + e1.id, {
    meaning: '番禺校区教学楼 42 栋', tags: ['campus'], base_version: curA.version
  }, A.token);
  check('修改含义与标签', upd.ok === true && upd.changed === true && upd.entry.meaning === '番禺校区教学楼 42 栋' && upd.entry.tags.join(',') === 'campus', upd);
  check('修改后词条修订号 +1、词库版本 +1', upd.entry.version === 2 && upd.lexicon.version.endsWith('-03'), upd);
  const curA2 = upd.lexicon;

  const noop = await post('/api/lexicon/entries/' + e1.id, { meaning: '番禺校区教学楼 42 栋', base_version: curA2.version }, A.token);
  check('内容没变的保存不升版本', noop.ok === true && noop.changed === false && noop.lexicon.version === curA2.version && noop.entry.version === 2, noop);

  const renameDup = await post('/api/lexicon/entries/' + e1.id, { term: '老食堂', base_version: curA2.version }, A.token);
  check('改成已存在的词被拒 LEXICON_DUPLICATE_TERM', renameDup.ok === false && renameDup.error.code === 'LEXICON_DUPLICATE_TERM', renameDup);

  const editMissing = await post('/api/lexicon/entries/lx_999999', { meaning: 'x', base_version: curA2.version }, A.token);
  check('改不存在的词条 NOT_FOUND', editMissing.ok === false && editMissing.error.code === 'NOT_FOUND', editMissing);

  const staleUpdate = await post('/api/lexicon/entries/' + e1.id, { meaning: '旧版本覆盖', base_version: curA.version }, A.token);
  check('用过期版本修改被拒 LEXICON_CONFLICT', staleUpdate.ok === false && staleUpdate.error.code === 'LEXICON_CONFLICT', staleUpdate);
  check('冲突返回服务端当前版本与快照', staleUpdate.ok === false && staleUpdate.error.details && staleUpdate.error.details.current_version === curA2.version && staleUpdate.error.details.current && staleUpdate.error.details.current.entries.length === 2, staleUpdate.error && staleUpdate.error.details && staleUpdate.error.details.current_version);

  /* ---------- 6. 多端同步 ---------- */
  const loginAgain = await post('/api/login', { account: A.phone, password: pwd });
  const deviceA = loginAgain.token;
  check('第二台设备登录成功', loginAgain.ok === true && typeof deviceA === 'string' && deviceA !== A.token, loginAgain.ok);
  const snapA = (await get('/api/lexicon', deviceA)).lexicon;
  const snapB = (await get('/api/lexicon', A.token)).lexicon;
  check('两台设备读到同一快照', snapA.version === curA2.version && snapB.version === curA2.version && JSON.stringify(snapA.entries) === JSON.stringify(snapB.entries), { a: snapA.version, b: snapB.version });

  // 设备 1（A.token）先加一条，设备 2（deviceA）还拿着旧版本
  const addByOne = await post('/api/lexicon/entries', { term: '图书馆', meaning: '番禺校区图书馆', type: 'place', tags: ['campus'], base_version: snapA.version }, A.token);
  check('设备 1 先写入成功', addByOne.ok === true && addByOne.lexicon.version.endsWith('-04'), addByOne);
  const v4 = addByOne.lexicon;

  const conflictCreate = await post('/api/lexicon/entries', { term: '操场', meaning: '学校操场', type: 'place', base_version: snapA.version }, deviceA);
  check('设备 2 用旧版本新增被拒 LEXICON_CONFLICT', conflictCreate.ok === false && conflictCreate.error.code === 'LEXICON_CONFLICT', conflictCreate);
  check('冲突回传 current_version 与最新整包快照', conflictCreate.ok === false && conflictCreate.error.details.current_version === v4.version && JSON.stringify(conflictCreate.error.details.current.entries) === JSON.stringify(v4.entries), conflictCreate.error && conflictCreate.error.details && conflictCreate.error.details.current_version);

  const refreshed = (await get('/api/lexicon', deviceA)).lexicon;
  check('设备 2 刷新后看到设备 1 的新词条', refreshed.version === v4.version && refreshed.entries.some((e) => e.term === '图书馆'), refreshed.version);
  const retried = await post('/api/lexicon/entries', { term: '操场', meaning: '学校操场', type: 'place', base_version: refreshed.version }, deviceA);
  check('设备 2 按最新版本重试成功', retried.ok === true && retried.lexicon.entries.length === 4 && retried.lexicon.version.endsWith('-05'), retried);
  const v5 = retried.lexicon;
  const finalA = (await get('/api/lexicon', A.token)).lexicon;
  check('两端最终一致（以服务端快照为准）', finalA.version === v5.version && JSON.stringify(finalA.entries) === JSON.stringify(v5.entries), { a: finalA.version, b: v5.version });

  const staleDelete = await del('/api/lexicon/entries/' + e1.id + '?base_version=' + encodeURIComponent(snapA.version), deviceA);
  check('用旧版本删除被拒 LEXICON_CONFLICT', staleDelete.ok === false && staleDelete.error.code === 'LEXICON_CONFLICT' && staleDelete.error.details.current_version === v5.version, staleDelete);

  /* ---------- 7. 删除 ---------- */
  const delOk = await del('/api/lexicon/entries/' + e1.id + '?base_version=' + encodeURIComponent(v5.version), A.token);
  check('删除词条成功', delOk.ok === true && delOk.removed === e1.id && delOk.lexicon.entries.length === 3 && delOk.lexicon.version.endsWith('-06'), delOk);
  check('删除后其他词条保留', delOk.ok === true && !delOk.lexicon.entries.some((e) => e.id === e1.id) && delOk.lexicon.entries.some((e) => e.term === '老食堂'), delOk.lexicon && delOk.lexicon.entries);
  const delAgain = await del('/api/lexicon/entries/' + e1.id + '?base_version=' + encodeURIComponent(delOk.lexicon.version), A.token);
  check('重复删除 NOT_FOUND', delAgain.ok === false && delAgain.error.code === 'NOT_FOUND', delAgain);
  const newCur = (await get('/api/lexicon', A.token)).lexicon;

  /* ---------- 8. 用户隔离 ---------- */
  const bSnap = (await get('/api/lexicon', B.token)).lexicon;
  check('用户 B 看不到用户 A 的词条', bSnap.entries.every((e) => ['早八', '早八到十点'].includes(e.term)) && bSnap.entries.length === 2, bSnap.entries);
  const bTouchA = await post('/api/lexicon/entries/' + e1.id, { meaning: '越权修改', base_version: bSnap.version }, B.token);
  check('用户 B 改 A 的词条 NOT_FOUND', bTouchA.ok === false && bTouchA.error.code === 'NOT_FOUND', bTouchA);
  const bDeleteA = await del('/api/lexicon/entries/' + e1.id + '?base_version=' + encodeURIComponent(bSnap.version), B.token);
  check('用户 B 删 A 的词条 NOT_FOUND', bDeleteA.ok === false && bDeleteA.error.code === 'NOT_FOUND', bDeleteA);
  const aStill = (await get('/api/lexicon', A.token)).lexicon;
  check('A 的词库不受 B 影响', JSON.stringify(aStill) === JSON.stringify(newCur), aStill.version);

  /* ---------- 9. 旧 /api/aliases 兼容层写同一份词典 ---------- */
  const legacyAdd = await post('/api/aliases', { alias: '宿舍', meaning: '东区宿舍' }, C.token);
  check('旧接口新增地点仍可用', legacyAdd.ok === true && legacyAdd.alias && legacyAdd.alias.updated === false && legacyAdd.alias.id > 0, legacyAdd);
  const cLex1 = (await get('/api/lexicon', C.token)).lexicon;
  check('旧接口写入的词出现在新词典里', cLex1.entries.length === 1 && cLex1.entries[0].term === '宿舍' && cLex1.entries[0].meaning === '东区宿舍' && cLex1.entries[0].type === 'place' && cLex1.entries[0].version === 1, cLex1);
  const legacyUpdate = await post('/api/aliases', { alias: '宿舍', meaning: '东区 3 号宿舍楼' }, C.token);
  check('旧接口同名更新映射为修改词条', legacyUpdate.ok === true && legacyUpdate.alias.updated === true, legacyUpdate);
  const cLex2 = (await get('/api/lexicon', C.token)).lexicon;
  check('旧接口更新后词条修订号 +1', cLex2.entries.length === 1 && cLex2.entries[0].version === 2 && cLex2.entries[0].meaning === '东区 3 号宿舍楼', cLex2);
  const legacyList = await get('/api/aliases', C.token);
  check('旧列表接口字段保持 alias', legacyList.ok === true && legacyList.aliases.length === 1 && legacyList.aliases[0].alias === '宿舍', legacyList);
  const legacyDel = await del('/api/aliases/' + legacyList.aliases[0].id, C.token);
  check('旧删除接口映射为删除词条', legacyDel.ok === true, legacyDel);
  const cLex3 = (await get('/api/lexicon', C.token)).lexicon;
  check('旧删除后新词典为空', cLex3.entries.length === 0, cLex3);

  /* ---------- 10. 容量上限 ---------- */
  const D = await newUser('134', '词典丁');
  const E = await newUser('133', '词典戊');
  let dVer = (await get('/api/lexicon', D.token)).lexicon.version;
  let countAdded = 0;
  let countErr = null;
  for (let i = 1; i <= 505; i += 1) {
    const r = await post('/api/lexicon/entries', {
      term: 't' + String(i).padStart(3, '0'), meaning: 'm', type: 'item', base_version: dVer
    }, D.token);
    if (r.ok) {
      dVer = r.lexicon.version;
      countAdded += 1;
    } else {
      countErr = r;
      break;
    }
  }
  check('可加到 500 条', countAdded === 500, countAdded);
  check('第 501 条被拒 LEXICON_TOO_LARGE', countErr && countErr.ok === false && countErr.error.code === 'LEXICON_TOO_LARGE', countErr);
  const dAfter = (await get('/api/lexicon', D.token)).lexicon;
  check('超限失败不污染词库', dAfter.entries.length === 500 && dAfter.version === dVer, { n: dAfter.entries.length, v: dAfter.version });

  let eVer = (await get('/api/lexicon', E.token)).lexicon.version;
  let sizeAdded = 0;
  let sizeErr = null;
  const longTags = ['a'.repeat(12), 'b'.repeat(12), 'c'.repeat(12), 'd'.repeat(12), 'e'.repeat(12)];
  for (let i = 1; i <= 500; i += 1) {
    const r = await post('/api/lexicon/entries', {
      term: '长词条' + String(i).padStart(3, '0'),
      meaning: '义'.repeat(80),
      type: 'item',
      tags: longTags,
      base_version: eVer
    }, E.token);
    if (r.ok) {
      eVer = r.lexicon.version;
      sizeAdded += 1;
    } else {
      sizeErr = r;
      break;
    }
  }
  check('未到 500 条也可触发 64KB 上限', sizeAdded > 0 && sizeAdded < 500 && sizeErr && sizeErr.ok === false && sizeErr.error.code === 'LEXICON_TOO_LARGE', { sizeAdded, err: sizeErr && sizeErr.error });
  const eAfter = (await get('/api/lexicon', E.token)).lexicon;
  check('失败后快照仍在 64KB 内且版本未变', eAfter.entries.length === sizeAdded && eAfter.version === eVer && Buffer.byteLength(JSON.stringify(eAfter), 'utf8') <= 64 * 1024, { n: eAfter.entries.length, bytes: Buffer.byteLength(JSON.stringify(eAfter), 'utf8') });

  /* ---------- 11. 密码不落盘 ---------- */
  const dbFiles = fs.readdirSync(TMP).filter((f) => f.startsWith('users.db'));
  let pwdFound = false;
  for (const f of dbFiles) {
    const buf = fs.readFileSync(path.join(TMP, f));
    if (buf.includes(Buffer.from(pwd, 'utf8'))) pwdFound = true;
  }
  check('数据库文件不含明文密码', dbFiles.length > 0 && !pwdFound, dbFiles);

  /* ---------- 12. 重启后仍在（服务端为准） ---------- */
  const beforeRestart = (await get('/api/lexicon', A.token)).lexicon;
  child.kill();
  await new Promise((r) => setTimeout(r, 600));
  {
    // 模拟旧版本留下的 place_alias 原型数据：合规的应并入词典，超长的跳过
    const { DatabaseSync } = await import('node:sqlite');
    const db = new DatabaseSync(path.join(TMP, 'users.db'));
    const now = Date.now();
    const ins = db.prepare('INSERT INTO place_alias (user_id, alias, meaning, created_at, updated_at) VALUES (?, ?, ?, ?, ?)');
    ins.run(A.id, '旧别名', '旧版留下的地点', now, now);
    ins.run(A.id, '超'.repeat(21), '超长的旧叫法', now, now);
    db.close();
  }
  child = startGateway();
  if (!(await waitReady())) throw new Error('网关重启失败');
  const afterRestart = (await get('/api/lexicon', A.token)).lexicon;
  const imported = afterRestart.entries.find((e) => e.term === '旧别名');
  check('网关重启后原有词条与修订号保留', beforeRestart.entries.every((old) => JSON.stringify(afterRestart.entries.find((e) => e.id === old.id)) === JSON.stringify(old)), { before: beforeRestart.version, after: afterRestart.version });
  check('旧 place_alias 合规数据并入词典并升版本', !!imported && imported.meaning === '旧版留下的地点' && imported.type === 'place' && imported.version === 1 && afterRestart.version.endsWith('-07') && afterRestart.entries.length === 4, { imported, version: afterRestart.version });
  check('超长旧数据不并入词典', !afterRestart.entries.some((e) => e.term === '超'.repeat(21)), afterRestart.entries.map((e) => e.term));
  const aAgain = await get('/api/me', A.token);
  check('重启后登录态仍有效', aAgain.ok === true, aAgain.ok);
} finally {
  try {
    child.kill();
  } catch (e) {
    /* ignore */
  }
}

console.log('');
console.log(`PASS ${pass}   FAIL ${fail}`);
try {
  fs.rmSync(TMP, { recursive: true, force: true });
} catch (e) {
  /* 临时目录删不掉就算了 */
}
process.exit(fail ? 1 : 0);
