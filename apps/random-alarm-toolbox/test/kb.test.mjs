/**
 * 知识库 App 端联调（#2 第三批）：起临时网关（独立数据目录、端口 7806），用 App 自己的
 * kb-api / kb-store / auth 模块走 未登录、本地校验、上传、列表、检索、跨用户隔离、
 * 删除、超时、断网、重启缓存、登录失效、退出/换账号清缓存。
 *   node test/kb.test.mjs
 */

import { spawn } from 'node:child_process';
import path from 'node:path';
import os from 'node:os';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..', '..', '..');
const PORT = 7806;
const BASE = 'http://127.0.0.1:' + PORT;
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'mmbox-kb-app-'));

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
    if (globalThis.__forceKbTimeout && String(o.url || '').indexOf('/api/kb') >= 0) {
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
    env: Object.assign({}, process.env, { MMBOX_DATA: TMP, OPEN_METEO: '0', FIXTURE: '1', EMBED_BASE: '' }),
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
  const kbApi = await import('../common/agent/api/kb-api.js');
  const kbStore = await import('../common/store/kb-store.js');

  authStore.init();
  kbStore.init();

  const pwd = 'mmbox-kb-2026-pass';
  const tag = String(Date.now()).slice(-6);
  const phone = '133' + tag + '01';
  const username = '知识猫' + tag.slice(-4);
  const phone2 = '135' + tag + '02';
  const username2 = '知识猫乙' + tag.slice(-4);

  /* ---------- 1. 纯函数：上传校验、格式、大小上限、错误文案 ---------- */
  const v1 = kbApi.validateUpload({ title: ' 校园地点 ', text: '42栋是教学楼。\n\n图书馆在42栋北侧。' });
  check('合法上传：标题去空格、source=app、正文原样保留', v1.ok === true && v1.value.title === '校园地点' && v1.value.source === 'app' && v1.value.text.indexOf('\n\n') > 0, v1);
  check('标题留空用「未命名」', kbApi.validateUpload({ title: '   ', text: '随手记' }).value.title === '未命名');
  const emptyCases = [{ title: 'x', text: '' }, { title: 'x', text: '   \n\t ' }, { title: 'x', text: 123 }, { title: 'x' }];
  const emptyOk = emptyCases.every((c) => {
    const r = kbApi.validateUpload(c);
    return r.ok === false && r.errorCode === 'KB_EMPTY' && r.field === 'text' && r.message.indexOf('正文不能为空') >= 0;
  });
  check('正文为空/只有空白/非字符串都被本地拦下', emptyOk);
  check('标题 100 字通过', kbApi.validateUpload({ title: '题'.repeat(100), text: '正文' }).ok === true);
  const longTitle = kbApi.validateUpload({ title: '题'.repeat(101), text: '正文' });
  check('标题 101 字被拦并提示精简', longTitle.ok === false && longTitle.errorCode === 'KB_TITLE_TOO_LONG' && longTitle.field === 'title' && longTitle.message.indexOf('100') >= 0, longTitle);

  const overhead = JSON.stringify({ title: 'T', text: '', source: 'app' }).length;
  const nMax = kbApi.MAX_BODY_CHARS - overhead;
  const atLimit = kbApi.validateUpload({ title: 'T', text: 'a'.repeat(nMax) });
  const overLimit = kbApi.validateUpload({ title: 'T', text: 'a'.repeat(nMax + 1) });
  check('上限口径与网关一致：JSON 请求体 65536 字符通过', kbApi.MAX_BODY_CHARS === 65536 && atLimit.ok === true && atLimit.bodyChars === 65536, { ok: atLimit.ok, chars: atLimit.bodyChars });
  check('超出 1 个字符即被本地拦下 KB_TOO_LARGE 并提示拆成两份', overLimit.ok === false && overLimit.errorCode === 'KB_TOO_LARGE' && overLimit.field === 'text' && overLimit.bodyChars === 65537 && overLimit.message.indexOf('65537') >= 0 && overLimit.message.indexOf('拆成两份') >= 0, overLimit);

  check('纯文本文件格式：.txt / .MD / .markdown 通过', kbApi.validateFileFormat('notes.txt').ok && kbApi.validateFileFormat('README.MD').ok && kbApi.validateFileFormat('a.b.markdown').ok);
  const badExts = ['paper.pdf', '简历.docx', 'photo.png', 'archive.txt.zip', 'noext', ''];
  const badExtOk = badExts.every((n) => {
    const r = kbApi.validateFileFormat(n);
    return r.ok === false && r.errorCode === 'KB_FORMAT_UNSUPPORTED' && r.message.indexOf('.txt') >= 0 && r.message.indexOf('粘贴') >= 0;
  });
  check('PDF / Word / 图片 / 无扩展名提示只支持纯文本并可粘贴', badExtOk);
  check('从文件名取标题：去路径去扩展名并截到 100 字', kbApi.titleFromFileName('C:\\docs\\校园 地点.md') === '校园 地点' && kbApi.charLen(kbApi.titleFromFileName('长'.repeat(130) + '.txt')) === 100);

  check('检索问题去空格后可用', kbApi.validateQuery('  42栋怎么走 ').ok === true && kbApi.validateQuery('  42栋怎么走 ').value === '42栋怎么走');
  const emptyQuery = kbApi.validateQuery('   ');
  check('空检索问题被本地拦下并给例子', emptyQuery.ok === false && emptyQuery.errorCode === 'KB_EMPTY_QUERY' && emptyQuery.message.indexOf('比如') >= 0, emptyQuery);
  check('错误文案可操作', ['KB_TOO_LARGE', 'KB_FORMAT_UNSUPPORTED', 'BAD_REQUEST'].every((c) => kbApi.errorText(c).indexOf('64KB') >= 0 || kbApi.errorText(c).indexOf('.txt') >= 0) && kbApi.errorText('UNAUTHORIZED').indexOf('重新登录') >= 0 && kbApi.errorText('NETWORK').indexOf('检查网关地址') >= 0 && kbApi.errorText('TIMEOUT').indexOf('超时') >= 0 && kbApi.errorText('NOT_FOUND').indexOf('列表已刷新') >= 0 && kbApi.errorText('BAD_DOC').indexOf('正文不能为空') >= 0 && kbApi.errorText('BAD_QUERY').indexOf('检索内容不能为空') >= 0);

  /* ---------- 2. 未登录 ---------- */
  const anon = await kbStore.sync(BASE);
  check('未登录同步标记 anonymous 且不报错刷屏', anon.ok === false && anon.state === 'anonymous' && kbStore.state.status === 'anonymous' && kbStore.state.documents.length === 0, anon);
  const anonUp = await kbStore.upload(BASE, { title: 'x', text: '未登录不该上传' });
  const anonSearch = await kbStore.search(BASE, '42栋');
  const anonDel = await kbStore.removeDocument(BASE, 1);
  check('未登录上传/检索/删除都被拒并提示登录', anonUp.ok === false && anonUp.errorCode === 'UNAUTHORIZED' && anonUp.error.indexOf('登录') >= 0 && anonSearch.errorCode === 'UNAUTHORIZED' && anonDel.errorCode === 'UNAUTHORIZED' && kbStore.state.documents.length === 0, { anonUp, anonSearch });

  /* ---------- 3. 注册登录 + 空列表 ---------- */
  const up = await auth.signUp(BASE, { phone, username, password: pwd });
  check('注册并自动登录（A）', up.ok === true && authStore.state.status === 'active' && !!authStore.state.token, up);
  const userIdA = authStore.state.user.id;
  const boundA = kbStore.bindOwner();
  const s0 = await kbStore.sync(BASE);
  check('登录后读到空知识库（ready）', boundA === userIdA && s0.ok === true && kbStore.state.status === 'ready' && kbStore.state.documents.length === 0 && kbStore.state.embed === false && kbStore.state.hasData === true, { s0, status: kbStore.state.status });
  check('空列表也写入账号缓存且不含 token/password', (function () {
    const raw = mem.get('mmbox_kb_v1');
    if (!raw) return false;
    const c = JSON.parse(raw);
    return c.ownerId === userIdA && Array.isArray(c.documents) && c.documents.length === 0 && raw.indexOf(authStore.state.token) < 0 && raw.indexOf(pwd) < 0 && !('token' in c) && !('password' in c);
  })());

  /* ---------- 4. 上传文档 ---------- */
  const textA = '42栋是番禺校区的教学楼，从宿舍步行大约 8 分钟。\n\n图书馆在 42 栋北侧，二楼有自习区。';
  const up1 = await kbStore.upload(BASE, { title: '学校地点', text: textA });
  check('上传文档成功并刷新列表', up1.ok === true && up1.refreshed === true && up1.doc && up1.doc.chunks >= 1 && up1.doc.id > 0 && kbStore.state.documents.length === 1, up1);
  const doc1 = kbStore.state.documents[0];
  check('列表显示标题、段数、添加时间', doc1 && doc1.id === up1.doc.id && doc1.title === '学校地点' && doc1.chunks === up1.doc.chunks && doc1.created_at > 0, doc1);
  check('上传成功后列表写入本地缓存', (mem.get('mmbox_kb_v1') || '').indexOf('学校地点') >= 0);

  const longText = Array.from({ length: 12 }, (_, i) => '第' + (i + 1) + '段：' + '这是用来测试切片长度的一段说明文字。'.repeat(3)).join('\n\n');
  const up2 = await kbStore.upload(BASE, { title: '长文', text: longText });
  check('长文切成多片并排在列表最前', up2.ok === true && up2.doc.chunks >= 2 && kbStore.state.documents.length === 2 && kbStore.state.documents[0].title === '长文' && kbStore.state.documents[0].chunks === up2.doc.chunks, up2);
  const docLongId = up2.doc.id;

  const up3 = await kbStore.upload(BASE, { title: '   ', text: '随手记：周五交实验报告。' });
  check('标题留空上传后显示「未命名」', up3.ok === true && kbStore.state.documents.length === 3 && kbStore.state.documents[0].title === '未命名', up3);
  const docUntitledId = up3.doc.id;

  const countBeforeBad = kbStore.state.documents.length;
  const badEmpty = await kbStore.upload(BASE, { title: '空文档', text: '   ' });
  const badBig = await kbStore.upload(BASE, { title: '超长', text: 'a'.repeat(70000) });
  const badTitle = await kbStore.upload(BASE, { title: '题'.repeat(101), text: '正文' });
  check('空正文/超 64KB/标题超 100 字都在本地拦下、列表不变', badEmpty.errorCode === 'KB_EMPTY' && badBig.errorCode === 'KB_TOO_LARGE' && badTitle.errorCode === 'KB_TITLE_TOO_LONG' && kbStore.state.documents.length === countBeforeBad, { badEmpty, badBig: badBig.errorCode, badTitle });

  /* ---------- 5. 检索 ---------- */
  const s1 = await kbStore.search(BASE, '42栋怎么走');
  const h1 = (s1.hits || [])[0] || {};
  check('检索命中自己的文档并带出处（标题/段号/片段）', s1.ok === true && s1.mode === 'keyword' && s1.hits.length > 0 && h1.title === '学校地点' && h1.docId === doc1.id && typeof h1.seq === 'number' && h1.text.indexOf('42栋') >= 0 && h1.score > 0, s1);
  check('检索结果同步到 store（query/mode/hits/done）', kbStore.state.search.query === '42栋怎么走' && kbStore.state.search.done === true && kbStore.state.search.mode === 'keyword' && kbStore.state.search.hits.length === s1.hits.length);
  const s2 = await kbStore.search(BASE, '   ');
  check('空检索问题本地拦下、不清掉上一次结果', s2.ok === false && s2.errorCode === 'KB_EMPTY_QUERY' && s2.error.indexOf('比如') >= 0 && kbStore.state.search.query === '42栋怎么走', s2);
  const s3 = await kbStore.search(BASE, 'zzqqxx 不存在的词');
  check('没有相关片段时返回空列表且标记已检索', s3.ok === true && s3.hits.length === 0 && kbStore.state.search.done === true && kbStore.state.search.hits.length === 0, s3);
  const s4 = await kbStore.search(BASE, '42栋', 1);
  check('topK 参数透传给服务端', s4.ok === true && s4.hits.length === 1, s4.hits && s4.hits.length);
  check('检索结果不写入本地缓存（只缓存文档列表）', (function () {
    const c = JSON.parse(mem.get('mmbox_kb_v1') || '{}');
    const keys = Object.keys(c).sort();
    return JSON.stringify(keys) === JSON.stringify(['documents', 'embed', 'ownerId', 'savedAt']) && mem.get('mmbox_kb_v1').indexOf('42栋怎么走') < 0 && !('search' in c);
  })());

  /* ---------- 6. 第二个账号：隔离、换账号立即清缓存 ---------- */
  const upB = await auth.signUp(BASE, { phone: phone2, username: username2, password: pwd });
  check('注册并切换到第二个账号（B）', upB.ok === true && authStore.state.user.id !== userIdA, upB);
  check('换账号登录时立即清掉 A 的知识库缓存', !mem.has('mmbox_kb_v1') && kbStore.state.documents.length === 0 && kbStore.state.ownerId === null && kbStore.state.search.done === false, { docs: kbStore.state.documents.length, owner: kbStore.state.ownerId });
  const boundB = kbStore.bindOwner();
  const sB0 = await kbStore.sync(BASE);
  check('B 同步只看到自己的空列表', boundB === authStore.state.user.id && sB0.ok === true && kbStore.state.documents.length === 0 && kbStore.state.ownerId === boundB, sB0);

  const directB = await kbApi.uploadDocument(BASE, authStore.state.token, { title: '我的爱好', text: '周末喜欢去天河城看电影，常去的咖啡店在体育西路。' });
  check('B 通过接口封装上传自己的文档', directB.ok === true && directB.doc.chunks >= 1, directB);
  const sB1 = await kbStore.sync(BASE);
  check('B 刷新列表只有自己的 1 份文档', sB1.ok === true && kbStore.state.documents.length === 1 && kbStore.state.documents[0].title === '我的爱好', kbStore.state.documents);
  const bSearchA = await kbStore.search(BASE, '42栋怎么走');
  check('B 搜不到 A 的内容', bSearchA.ok === true && bSearchA.hits.length === 0, bSearchA);
  const bSearchOwn = await kbStore.search(BASE, '天河城 咖啡');
  check('B 能搜到自己的内容', bSearchOwn.ok === true && bSearchOwn.hits.length > 0 && bSearchOwn.hits[0].title === '我的爱好', bSearchOwn);
  const bDelA = await kbStore.removeDocument(BASE, doc1.id);
  check('B 删 A 的文档无效，提示已刷新且列表不变', bDelA.ok === false && bDelA.errorCode === 'NOT_FOUND' && bDelA.refreshed === true && bDelA.error.indexOf('列表已刷新') >= 0 && kbStore.state.documents.length === 1, bDelA);

  /* ---------- 7. 切回 A：服务端恢复、删除 ---------- */
  const backA = await auth.signIn(BASE, phone, pwd);
  const boundA2 = kbStore.bindOwner();
  check('切回 A 登录后不沿用 B 的缓存，重新同步恢复自己的 3 份文档', backA.ok === true && boundA2 === userIdA && kbStore.state.documents.length === 0, { n: kbStore.state.documents.length });
  const sA1 = await kbStore.sync(BASE);
  const titlesA = kbStore.state.documents.map((d) => d.title).sort();
  check('A 的文档从服务端完整恢复', sA1.ok === true && kbStore.state.documents.length === 3 && JSON.stringify(titlesA) === JSON.stringify(['学校地点', '未命名', '长文'].sort()), titlesA);

  const del1 = await kbStore.removeDocument(BASE, docUntitledId);
  check('删除文档成功并刷新列表', del1.ok === true && del1.refreshed === true && kbStore.state.documents.length === 2 && !kbStore.state.documents.some((d) => d.id === docUntitledId), del1);
  check('删除成功后清掉旧检索结果，避免继续引用已删文档', kbStore.state.search.done === false && kbStore.state.search.hits.length === 0);
  const delSearch = await kbStore.search(BASE, '随手记 实验报告');
  check('删除后检索不到这份文档的片段', delSearch.ok === true && delSearch.hits.length === 0, delSearch);
  const delAgain = await kbStore.removeDocument(BASE, docUntitledId);
  check('重复删除提示没有这份文档并刷新列表', delAgain.ok === false && delAgain.errorCode === 'NOT_FOUND' && delAgain.refreshed === true && delAgain.error.indexOf('列表已刷新') >= 0 && kbStore.state.documents.length === 2, delAgain);

  /* ---------- 8. 超时：保留列表、不假装成功 ---------- */
  globalThis.__forceKbTimeout = true;
  const timeoutSync = await kbStore.sync(BASE);
  check('同步超时标记离线并保留缓存列表', timeoutSync.ok === false && timeoutSync.errorCode === 'TIMEOUT' && timeoutSync.state === 'offline' && kbStore.state.status === 'offline' && kbStore.state.stale === true && kbStore.state.documents.length === 2 && timeoutSync.error.indexOf('超时') >= 0, timeoutSync);
  const timeoutUp = await kbStore.upload(BASE, { title: '超时测试', text: '不应写入的正文' });
  const timeoutSearch = await kbStore.search(BASE, '42栋');
  const timeoutDel = await kbStore.removeDocument(BASE, doc1.id);
  check('超时上传/检索/删除都失败并提示检查网络，列表不变', timeoutUp.ok === false && timeoutUp.errorCode === 'TIMEOUT' && timeoutUp.error.indexOf('超时') >= 0 && timeoutSearch.ok === false && timeoutSearch.errorCode === 'TIMEOUT' && timeoutDel.ok === false && timeoutDel.errorCode === 'TIMEOUT' && kbStore.state.documents.length === 2 && !kbStore.state.documents.some((d) => d.title === '超时测试'), { timeoutUp, timeoutSearch, timeoutDel });
  globalThis.__forceKbTimeout = false;

  /* ---------- 9. 断网：保留缓存、操作失败 ---------- */
  child.kill();
  await sleep(700);
  const offlineSync = await kbStore.sync(BASE);
  check('断网同步保留缓存并提示检查网络', offlineSync.ok === false && ['NETWORK', 'TIMEOUT'].indexOf(offlineSync.errorCode) >= 0 && offlineSync.state === 'offline' && kbStore.state.status === 'offline' && kbStore.state.documents.length === 2 && offlineSync.error.length > 0, offlineSync);
  const offlineUp = await kbStore.upload(BASE, { title: '断网测试', text: '不应写入的正文' });
  const offlineSearch = await kbStore.search(BASE, '42栋');
  const offlineDel = await kbStore.removeDocument(BASE, doc1.id);
  check('断网上传/检索/删除失败且列表不变', offlineUp.ok === false && ['NETWORK', 'TIMEOUT'].indexOf(offlineUp.errorCode) >= 0 && offlineSearch.ok === false && offlineDel.ok === false && kbStore.state.documents.length === 2, { offlineUp, offlineSearch, offlineDel });

  /* ---------- 10. 重启恢复：本地缓存 + 网关持久化 ---------- */
  const kbRestart = await import('../common/store/kb-store.js?restart=1');
  kbRestart.init();
  check('模拟 App 重启：从本地缓存恢复文档列表与归属账号', kbRestart.state.documents.length === 2 && kbRestart.state.ownerId === userIdA && kbRestart.state.stale === true && kbRestart.state.hasData === true && kbRestart.state.search.done === false, { n: kbRestart.state.documents.length, owner: kbRestart.state.ownerId, stale: kbRestart.state.stale });

  child = startGateway();
  if (!(await waitReady())) throw new Error('网关重启失败');
  const back = await kbStore.sync(BASE);
  check('网关重启后重新同步成功且文档持久化', back.ok === true && kbStore.state.status === 'ready' && kbStore.state.stale === false && kbStore.state.documents.length === 2 && kbStore.state.documents.some((d) => d.id === docLongId), back);

  /* ---------- 11. 登录失效：清登录态与知识库缓存 ---------- */
  await userApi.logout(BASE, authStore.state.token);
  const expired = await kbStore.sync(BASE);
  check('token 服务端失效：同步识别 UNAUTHORIZED', expired.ok === false && expired.errorCode === 'UNAUTHORIZED' && expired.state === 'expired', expired);
  check('失效后清登录态与知识库缓存（内存 + 本地）', !authStore.state.token && authStore.state.status === 'expired' && kbStore.state.status === 'anonymous' && kbStore.state.documents.length === 0 && kbStore.state.search.done === false && !mem.has('mmbox_auth_v1') && !mem.has('mmbox_kb_v1'), { status: kbStore.state.status });
  const afterExpiredUp = await kbStore.upload(BASE, { title: '失效后', text: '不应写入' });
  const afterExpiredSearch = await kbStore.search(BASE, '42栋');
  check('失效后上传/检索直接提示重新登录且不发请求', afterExpiredUp.ok === false && afterExpiredUp.errorCode === 'UNAUTHORIZED' && afterExpiredUp.error.indexOf('重新登录') >= 0 && afterExpiredSearch.errorCode === 'UNAUTHORIZED', { afterExpiredUp, afterExpiredSearch });

  /* ---------- 12. 设置页 verify 发现失效：同样清知识库缓存 ---------- */
  const li1 = await auth.signIn(BASE, phone, pwd);
  const resync = await kbStore.sync(BASE);
  check('重新登录 A 后重新同步恢复 2 份文档', li1.ok === true && resync.ok === true && kbStore.state.documents.length === 2, resync);
  await userApi.logout(BASE, authStore.state.token);
  const verified = await auth.verify(BASE);
  check('verify 发现 token 失效时同步清掉知识库缓存', verified.ok === false && verified.state === 'expired' && !authStore.state.token && !mem.has('mmbox_kb_v1') && kbStore.state.documents.length === 0 && kbStore.state.status === 'anonymous', { verified, hasCache: mem.has('mmbox_kb_v1'), n: kbStore.state.documents.length });

  /* ---------- 13. 主动退出 / 换账号：缓存立即清空，不泄露给下一个账号 ---------- */
  await auth.signIn(BASE, phone, pwd);
  await kbStore.sync(BASE);
  check('退出前 A 的缓存存在', mem.has('mmbox_kb_v1') && kbStore.state.documents.length === 2);
  await auth.signOut(BASE);
  check('退出登录后立即清空知识库内存与本地缓存', !mem.has('mmbox_kb_v1') && kbStore.state.documents.length === 0 && kbStore.state.ownerId === null && kbStore.state.status === 'anonymous' && !mem.has('mmbox_auth_v1'), { status: kbStore.state.status, n: kbStore.state.documents.length });
  check('退出后 bindOwner 返回 null 且保持匿名空态', kbStore.bindOwner() === null && kbStore.state.status === 'anonymous' && kbStore.state.documents.length === 0);

  await auth.signIn(BASE, phone, pwd);
  await kbStore.sync(BASE);
  const bBefore = mem.get('mmbox_kb_v1') || '';
  const liB = await auth.signIn(BASE, phone2, pwd);
  check('不退出直接换账号登录 B：立即清掉 A 的缓存', liB.ok === true && bBefore.indexOf('学校地点') >= 0 && !mem.has('mmbox_kb_v1') && kbStore.state.documents.length === 0 && kbStore.state.ownerId === null, { hasCache: mem.has('mmbox_kb_v1'), n: kbStore.state.documents.length });
  const boundB2 = kbStore.bindOwner();
  const sB2 = await kbStore.sync(BASE);
  check('B 同步只看到自己的文档，不泄露 A 的内容', boundB2 === authStore.state.user.id && sB2.ok === true && kbStore.state.documents.length === 1 && kbStore.state.documents[0].title === '我的爱好' && (mem.get('mmbox_kb_v1') || '').indexOf('学校地点') < 0, kbStore.state.documents);

  /* ---------- 14. 本地存储不含明文密码 / token ---------- */
  let leaked = false;
  for (const value of mem.values()) {
    const s = String(value);
    if (s.indexOf(pwd) >= 0) leaked = true;
  }
  check('手机本地存储不含明文密码', !leaked && mem.has('mmbox_auth_v1') && mem.has('mmbox_kb_v1'));
  check('知识库缓存只存归属账号、文档列表与检索方式', (function () {
    const c = JSON.parse(mem.get('mmbox_kb_v1'));
    const raw = mem.get('mmbox_kb_v1');
    return c.ownerId === authStore.state.user.id && Array.isArray(c.documents) && typeof c.embed === 'boolean' && !('token' in c) && !('password' in c) && raw.indexOf(authStore.state.token) < 0;
  })());
  await auth.signOut(BASE);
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
