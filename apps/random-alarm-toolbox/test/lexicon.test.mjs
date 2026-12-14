/**
 * 词典客户端联调（#2 第二批）：起临时网关（独立数据目录），用 App 自己的
 * lexicon-api / lexicon-store / auth 模块走 未登录、CRUD、校验、多端冲突、
 * 离线缓存、超时、失效、换账号隔离 与 #14 快照映射。
 *   node test/lexicon.test.mjs
 */

import { spawn } from 'node:child_process';
import path from 'node:path';
import os from 'node:os';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..', '..', '..');
const PORT = 7805;
const BASE = 'http://127.0.0.1:' + PORT;
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'mmbox-lex-app-'));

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
    if (globalThis.__forceLexTimeout && String(o.url || '').indexOf('/api/lexicon') >= 0) {
      setTimeout(() => {
        if (o.fail) o.fail({ errMsg: 'request:fail timeout' });
      }, 20);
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

function startGateway() {
  return spawn(process.execPath, ['tools/tool-gateway.mjs', '--port', String(PORT)], {
    cwd: ROOT,
    env: Object.assign({}, process.env, { MMBOX_DATA: TMP, OPEN_METEO: '0', FIXTURE: '1' }),
    stdio: 'ignore'
  });
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let child = startGateway();

try {
  if (!(await waitReady())) throw new Error('网关没起来');

  const authStore = await import('../common/store/auth-store.js');
  const auth = await import('../common/agent/api/auth.js');
  const userApi = await import('../common/agent/api/user-api.js');
  const lexApi = await import('../common/agent/api/lexicon-api.js');
  const lexStore = await import('../common/store/lexicon-store.js');

  authStore.init();
  lexStore.init();

  const pwd = 'mmbox-2026-pass';
  const tag = String(Date.now()).slice(-7);
  const phone = '132' + String(Date.now()).slice(-6) + '01';
  const username = '词库猫' + tag.slice(-4);

  /* ---------- 1. 纯函数：表单校验与文案 ---------- */
  check('校验通过并去空格', (function () {
    const r = lexApi.validateEntry({ term: ' 42栋 ', meaning: ' 计算机学院楼 ', type: 'place', tags: ['campus', 'building'] });
    return r.ok && r.value.term === '42栋' && r.value.meaning === '计算机学院楼' && r.value.tags.length === 2;
  })());
  const badCases = [
    [{ term: '  ', meaning: 'x', type: 'place' }, 'term'],
    [{ term: '字'.repeat(21), meaning: 'x', type: 'place' }, 'term'],
    [{ term: '词', meaning: '', type: 'place' }, 'meaning'],
    [{ term: '词', meaning: '字'.repeat(81), type: 'place' }, 'meaning'],
    [{ term: '词', meaning: 'x', type: 'nope' }, 'type'],
    [{ term: '词', meaning: 'x', type: 'item', tags: ['a', 'b', 'c', 'd', 'e', 'f'] }, 'tags'],
    [{ term: '词', meaning: 'x', type: 'item', tags: ['字'.repeat(13)] }, 'tags'],
    [{ term: '早八', meaning: '早上八点', type: 'time_alias' }, 'meaning'],
    [{ term: '早八', meaning: '10:00-09:00', type: 'time_alias' }, 'meaning']
  ];
  let badOk = 0;
  for (const [input, field] of badCases) {
    const r = lexApi.validateEntry(input);
    if (!r.ok && r.field === field && typeof r.message === 'string' && r.message.length > 0) badOk += 1;
  }
  check('9 种非法输入被本地校验拦下并标明字段', badOk === badCases.length, badOk);
  check('时间别名合法输入通过', lexApi.validateEntry({ term: '早八', meaning: '08:00-09:30', type: 'time_alias', tags: [] }).ok === true);
  check('标签串支持中英文逗号、顿号、空格并去重', (function () {
    const t = lexApi.parseTagsText('campus, building，东区、campus 教学楼');
    return t.length === 4 && t[0] === 'campus' && t[3] === '教学楼';
  })(), lexApi.parseTagsText('campus, building，东区、campus 教学楼'));
  check('类型显示名正确', lexApi.entryTypeLabel('time_alias') === '时间别名' && lexApi.entryTypeLabel('place') === '地点' && lexApi.entryTypeLabel('???') === '其他');
  check('错误文案可操作', lexApi.errorText('LEXICON_CONFLICT').indexOf('其他设备') >= 0 && lexApi.errorText('LEXICON_DUPLICATE_TERM').indexOf('已经有') >= 0 && lexApi.errorText('LEXICON_TOO_LARGE').indexOf('删掉') > 0 && lexApi.errorText('NETWORK').indexOf('检查网关地址') >= 0 && lexApi.errorText('TIMEOUT').indexOf('超时') >= 0 && lexApi.errorText('UNAUTHORIZED').indexOf('重新登录') >= 0);
  check('空词典转 #14 快照为 null', lexApi.toParseLexicon({ version: 'lex-x', entries: [] }) === null && lexApi.toParseLexicon(null) === null);

  /* ---------- 2. 未登录 ---------- */
  const anon = await lexStore.sync(BASE);
  check('未登录同步标记 anonymous 且不报错刷屏', anon.ok === false && anon.state === 'anonymous' && lexStore.state.entries !== null && lexStore.state.lexicon.entries.length === 0, anon);
  const anonAdd = await lexStore.addEntry(BASE, { term: '42栋', meaning: '计算机学院楼', type: 'place', tags: [] });
  check('未登录新增被拒并提示重新登录', anonAdd.ok === false && anonAdd.errorCode === 'UNAUTHORIZED' && anonAdd.error.indexOf('重新登录') >= 0, anonAdd);
  check('未登录不能拿到解析快照', lexStore.snapshotForParse() === null);

  /* ---------- 3. 注册并同步 ---------- */
  const up = await auth.signUp(BASE, { phone, username, password: pwd });
  check('注册并自动登录', up.ok === true && authStore.state.status === 'active', up);
  lexStore.state.loaded = true;
  const s0 = await lexStore.sync(BASE);
  check('登录后拉到空词库', s0.ok === true && lexStore.state.status === 'ready' && lexStore.state.lexicon.entries.length === 0 && /-00$/.test(lexStore.state.lexicon.version), s0);
  check('空词库解析快照为 null', lexStore.snapshotForParse() === null);

  /* ---------- 4. 新增与重复 ---------- */
  const add1 = await lexStore.addEntry(BASE, { term: ' 42栋 ', meaning: ' 计算机学院楼 ', type: 'place', tags: ['campus', 'building'] });
  check('新增词条成功并更新本地快照', add1.ok === true && lexStore.state.lexicon.entries.length === 1 && /-01$/.test(lexStore.state.lexicon.version), add1);
  const entry1 = lexStore.state.lexicon.entries[0];
  check('新词条修订号 1、词与含义已去空格', entry1.term === '42栋' && entry1.meaning === '计算机学院楼' && entry1.version === 1 && entry1.type === 'place', entry1);
  const parseSnap = lexStore.snapshotForParse();
  check('#14 快照字段与契约一致', !!parseSnap && JSON.stringify(Object.keys(parseSnap).sort()) === JSON.stringify(['entries', 'source', 'updated_at', 'version']) && JSON.stringify(Object.keys(parseSnap.entries[0]).sort()) === JSON.stringify(['id', 'meaning', 'tags', 'term', 'type', 'version']) && parseSnap.source === 'user' && /\+08:00$/.test(parseSnap.updated_at), parseSnap);
  check('同步后本地缓存写入 mmbox_lexicon_v1', (function () {
    const raw = mem.get('mmbox_lexicon_v1') || '';
    return raw.indexOf('42栋') >= 0 && raw.indexOf('lex-') >= 0;
  })());

  const v1 = lexStore.state.lexicon.version;
  const dup = await lexStore.addEntry(BASE, { term: ' 42栋 ', meaning: '别的楼', type: 'place', tags: [] });
  check('重复词被拒并提示直接编辑', dup.ok === false && dup.errorCode === 'LEXICON_DUPLICATE_TERM' && dup.error.indexOf('已经有') >= 0, dup);
  check('重复失败不改本地快照', lexStore.state.lexicon.version === v1 && lexStore.state.lexicon.entries.length === 1, lexStore.state.lexicon.version);

  const badAdd = await lexStore.addEntry(BASE, { term: '字'.repeat(21), meaning: 'x', type: 'place', tags: [] });
  check('非法输入不发请求、本地直接拦下', badAdd.ok === false && badAdd.errorCode === 'LEXICON_INVALID' && badAdd.field === 'term' && lexStore.state.lexicon.version === v1, badAdd);

  const add2 = await lexStore.addEntry(BASE, { term: '早八', meaning: '08:00', type: 'time_alias', tags: [] });
  check('新增时间别名', add2.ok === true && add2.entry.type === 'time_alias' && add2.entry.meaning === '08:00' && /-02$/.test(lexStore.state.lexicon.version), add2);
  const id2 = add2.entry.id;

  /* ---------- 5. 编辑 ---------- */
  const edit1 = await lexStore.editEntry(BASE, entry1.id, { term: '42栋', meaning: '计算机学院楼 A 座', type: 'place', tags: ['campus'] });
  check('编辑词条成功，词条修订号与词库版本递增', edit1.ok === true && edit1.changed === true && lexStore.state.lexicon.entries.find((e) => e.id === entry1.id).meaning === '计算机学院楼 A 座' && edit1.entry.version === 2 && /-03$/.test(lexStore.state.lexicon.version), edit1);
  const editNoop = await lexStore.editEntry(BASE, edit1.entry.id, { term: '42栋', meaning: '计算机学院楼 A 座', type: 'place', tags: ['campus'] });
  check('原样保存不升版本', editNoop.ok === true && editNoop.changed === false && lexStore.state.lexicon.version.endsWith('-03'), editNoop);
  const editDup = await lexStore.editEntry(BASE, id2, { term: '42栋', meaning: '08:00', type: 'time_alias', tags: [] });
  check('改名撞到已有词被拒', editDup.ok === false && editDup.errorCode === 'LEXICON_DUPLICATE_TERM' && lexStore.state.lexicon.version.endsWith('-03'), editDup);

  /* ---------- 6. 多端同步与冲突 ---------- */
  const login2 = await userApi.login(BASE, { account: username, password: pwd });
  check('第二台设备拿到独立 token', login2.ok === true && login2.token && login2.token !== authStore.state.token, login2.ok);
  const device2View = await lexApi.fetchLexicon(BASE, login2.token);
  check('第二台设备读到同一快照', device2View.ok === true && device2View.lexicon.version === lexStore.state.lexicon.version && device2View.lexicon.entries.length === 2, device2View.lexicon && device2View.lexicon.version);
  const device2Add = await lexApi.createEntry(BASE, login2.token, { term: '老食堂', meaning: '第一食堂', type: 'place', tags: ['campus'] }, device2View.lexicon.version);
  check('第二台设备先新增一条', device2Add.ok === true && device2Add.lexicon.version.endsWith('-04'), device2Add);

  const staleEdit = await lexStore.editEntry(BASE, edit1.entry.id, { term: '42栋', meaning: '本机旧版本改的', type: 'place', tags: ['campus'] });
  check('本机拿旧版本保存被拒 LEXICON_CONFLICT', staleEdit.ok === false && staleEdit.errorCode === 'LEXICON_CONFLICT' && staleEdit.refreshed === true, staleEdit);
  check('冲突后本地立即换成服务端最新快照', lexStore.state.lexicon.version.endsWith('-04') && lexStore.state.lexicon.entries.some((e) => e.term === '老食堂') && lexStore.state.lexicon.entries.find((e) => e.id === edit1.entry.id).meaning === '计算机学院楼 A 座', { v: lexStore.state.lexicon.version, entries: lexStore.state.lexicon.entries });
  check('冲突提示可照做', staleEdit.error.indexOf('其他设备') >= 0 && staleEdit.error.indexOf('确认') > 0, staleEdit.error);
  check('冲突的半途修改没有污染缓存', (mem.get('mmbox_lexicon_v1') || '').indexOf('本机旧版本改的') < 0);

  const retryEdit = await lexStore.editEntry(BASE, edit1.entry.id, { term: '42栋', meaning: '本机旧版本改的', type: 'place', tags: ['campus'] });
  check('按最新版本重试保存成功', retryEdit.ok === true && lexStore.state.lexicon.version.endsWith('-05') && retryEdit.entry.version === 3, retryEdit);
  const finalDevice2 = await lexApi.fetchLexicon(BASE, login2.token);
  check('两端最终读到同一快照', finalDevice2.ok === true && finalDevice2.lexicon.version === lexStore.state.lexicon.version && JSON.stringify(finalDevice2.lexicon.entries) === JSON.stringify(lexStore.state.lexicon.entries), finalDevice2.lexicon && finalDevice2.lexicon.version);

  /* ---------- 7. 删除 ---------- */
  const canteen = lexStore.state.lexicon.entries.find((e) => e.term === '老食堂');
  const del1 = await lexStore.removeEntry(BASE, canteen.id);
  check('删除词条成功', del1.ok === true && lexStore.state.lexicon.entries.length === 2 && !lexStore.state.lexicon.entries.some((e) => e.term === '老食堂') && lexStore.state.lexicon.version.endsWith('-06'), del1.lexicon && del1.lexicon.version);
  const delAgain = await lexStore.removeEntry(BASE, canteen.id);
  check('删已被删的词提示并刷新', delAgain.ok === false && delAgain.errorCode === 'NOT_FOUND' && delAgain.refreshed === true && delAgain.error.indexOf('没有这个词条') >= 0 && lexStore.state.lexicon.entries.length === 2, delAgain);

  /* ---------- 8. 超时 / 断网：保留缓存，不假装成功 ---------- */
  const v6 = lexStore.state.lexicon.version;
  globalThis.__forceLexTimeout = true;
  const timeoutSync = await lexStore.sync(BASE);
  check('同步超时标记离线并保留缓存', timeoutSync.ok === false && lexStore.state.status === 'offline' && lexStore.state.errorCode === 'TIMEOUT' && lexStore.state.stale === true && lexStore.state.lexicon.entries.length === 2 && lexStore.state.lexicon.version === v6 && timeoutSync.error.indexOf('超时') >= 0, timeoutSync);
  check('离线时解析快照仍可用（上次缓存）', lexStore.snapshotForParse() && lexStore.snapshotForParse().version === v6 && lexStore.snapshotForParse().entries.length === 2);
  const timeoutAdd = await lexStore.addEntry(BASE, { term: '操场', meaning: '学校操场', type: 'place', tags: [] });
  check('超时新增失败、提示可操作、本地不变', timeoutAdd.ok === false && timeoutAdd.errorCode === 'TIMEOUT' && timeoutAdd.error.indexOf('超时') >= 0 && lexStore.state.lexicon.version === v6 && lexStore.state.lexicon.entries.length === 2, timeoutAdd);
  globalThis.__forceLexTimeout = false;

  child.kill();
  await sleep(600);
  const offlineSync = await lexStore.sync(BASE);
  check('断网同步保留缓存并提示检查网络', offlineSync.ok === false && (offlineSync.errorCode === 'NETWORK' || offlineSync.errorCode === 'TIMEOUT') && lexStore.state.status === 'offline' && lexStore.state.lexicon.entries.length === 2 && lexStore.state.lexicon.version === v6 && offlineSync.error.length > 0, offlineSync);
  const offlineAdd = await lexStore.addEntry(BASE, { term: '操场', meaning: '学校操场', type: 'place', tags: [] });
  check('断网新增失败、本地不变', offlineAdd.ok === false && ['NETWORK', 'TIMEOUT'].indexOf(offlineAdd.errorCode) >= 0 && lexStore.state.lexicon.version === v6 && lexStore.state.lexicon.entries.length === 2, offlineAdd);
  const offlineDel = await lexStore.removeEntry(BASE, canteen.id);
  check('断网删除失败、列表不变', offlineDel.ok === false && lexStore.state.lexicon.entries.length === 2 && lexStore.state.lexicon.version === v6, offlineDel);

  /* ---------- 9. 重启恢复：本地缓存 + 网关持久化 ---------- */
  const lexRestart = await import('../common/store/lexicon-store.js?restart=1');
  lexRestart.init();
  check('模拟 App 重启：从本地缓存恢复词库', lexRestart.state.lexicon.entries.length === 2 && lexRestart.state.lexicon.version === v6 && lexRestart.state.ownerId === authStore.state.user.id && lexRestart.state.stale === true, { n: lexRestart.state.lexicon.entries.length, v: lexRestart.state.lexicon.version });

  child = startGateway();
  if (!(await waitReady())) throw new Error('网关重启失败');
  const back = await lexStore.sync(BASE);
  check('网关重启后重新同步成功且内容持久化', back.ok === true && lexStore.state.status === 'ready' && lexStore.state.stale === false && lexStore.state.lexicon.version === v6 && lexStore.state.lexicon.entries.length === 2, back);

  /* ---------- 10. 登录失效 ---------- */
  await userApi.logout(BASE, authStore.state.token);
  const expired = await lexStore.sync(BASE);
  check('token 服务端失效：同步识别 UNAUTHORIZED', expired.ok === false && expired.errorCode === 'UNAUTHORIZED' && expired.state === 'expired', expired);
  check('失效后清登录态与词典缓存', !authStore.state.token && authStore.state.status === 'expired' && lexStore.state.status === 'anonymous' && lexStore.state.lexicon.entries.length === 0 && !mem.has('mmbox_auth_v1') && !mem.has('mmbox_lexicon_v1'), { status: lexStore.state.status });
  const afterExpiredAdd = await lexStore.addEntry(BASE, { term: '操场', meaning: '学校操场', type: 'place', tags: [] });
  check('失效后新增提示重新登录且不发请求', afterExpiredAdd.ok === false && afterExpiredAdd.errorCode === 'UNAUTHORIZED' && afterExpiredAdd.error.indexOf('重新登录') >= 0, afterExpiredAdd);

  /* ---------- 11. 换账号隔离与再次登录恢复 ---------- */
  const li1 = await auth.signIn(BASE, phone, pwd);
  check('重新登录原账号', li1.ok === true, li1);
  const resync = await lexStore.sync(BASE);
  check('原账号词库仍在服务端', resync.ok === true && lexStore.state.lexicon.entries.length === 2 && lexStore.state.lexicon.version === v6, resync);
  const beforeSwitch = mem.get('mmbox_lexicon_v1') || '';

  const phone2 = '131' + String(Date.now()).slice(-6) + '02';
  const username2 = '词库猫乙' + tag.slice(-4);
  const up2 = await auth.signUp(BASE, { phone: phone2, username: username2, password: pwd });
  check('注册并切换到第二个账号', up2.ok === true && authStore.state.user.id !== lexStore.state.ownerId, up2);
  const syncU2 = await lexStore.sync(BASE);
  check('换账号后同步不泄露上一个账号的词库', syncU2.ok === true && lexStore.state.lexicon.entries.length === 0 && lexStore.state.ownerId === authStore.state.user.id && !/-06$/.test(lexStore.state.lexicon.version), { v: lexStore.state.lexicon.version, n: lexStore.state.lexicon.entries.length });
  check('换账号后旧缓存被覆盖', beforeSwitch.indexOf('42栋') >= 0 && (mem.get('mmbox_lexicon_v1') || '').indexOf('42栋') < 0 && lexStore.snapshotForParse() === null);

  const liBack = await auth.signIn(BASE, username, pwd);
  check('切回原账号登录', liBack.ok === true, liBack);
  const sBack = await lexStore.sync(BASE);
  check('切回原账号后从服务端恢复自己的词库', sBack.ok === true && lexStore.state.lexicon.entries.length === 2 && lexStore.state.lexicon.version === v6, sBack);

  /* ---------- 12. 密码不落盘 ---------- */
  let leaked = false;
  for (const value of mem.values()) {
    if (String(value).indexOf(pwd) >= 0) leaked = true;
  }
  check('手机本地存储不含明文密码', !leaked && mem.has('mmbox_auth_v1') && mem.has('mmbox_lexicon_v1'));
  check('本地缓存只存词库与账号 id', (function () {
    const c = JSON.parse(mem.get('mmbox_lexicon_v1'));
    return c && c.ownerId === authStore.state.user.id && c.lexicon && Array.isArray(c.lexicon.entries) && !('token' in c) && !('password' in c);
  })());

  /* ---------- 13. 主动退出：页面显示前立刻清掉上一个账号的缓存 ---------- */
  await auth.signOut(BASE);
  const bound = lexStore.bindOwner();
  check('退出登录后 bindOwner 立即清空内存与本地缓存', bound === null && lexStore.state.status === 'anonymous' && lexStore.state.lexicon.entries.length === 0 && lexStore.state.ownerId === null && !mem.has('mmbox_lexicon_v1') && !mem.has('mmbox_auth_v1'), { status: lexStore.state.status, n: lexStore.state.lexicon.entries.length });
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
