// UI smoke test for the H5 build: renders pages with a mocked native bridge
// and asserts that no clock time leaks into the plan display.
const path = require('path');
const http = require('http');
const fs = require('fs');
const puppeteer = require('C:/Users/user/.workbuddy/binaries/node/workspace/node_modules/puppeteer-core');

const ROOT = path.resolve(__dirname, '../h5/dist/build/h5');
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'application/javascript', '.css': 'text/css', '.json': 'application/json' };

const server = http.createServer((req, res) => {
  const url = decodeURIComponent(req.url.split('?')[0]);
  const file = path.join(ROOT, url === '/' ? 'index.html' : url);
  fs.readFile(file, (err, buf) => {
    if (err) {
      fs.readFile(path.join(ROOT, 'index.html'), (e2, idx) => {
        res.writeHead(200, { 'Content-Type': MIME['.html'] });
        res.end(idx);
      });
      return;
    }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream' });
    res.end(buf);
  });
});

const MOCK = `
window.MMBoxNative = {
  call: function (method, payload) {
    function ok(o) { o = o || {}; o.ok = true; return JSON.stringify(o); }
    switch (method) {
      case 'info': return ok({ sdk: 34, brand: 'vivo', model: 'V2309A', os: '14', pkg: 'com.sanmao.toolbox' });
      case 'netinfo': return ok({ addresses: ['192.168.1.23', '100.64.0.10'] });
      case 'perm': return ok({ value: true });
      case 'schedule': return ok({ mode: 'exact-idle' });
      case 'http': {
        var o = {};
        try { o = JSON.parse(payload || '{}'); } catch (e) {}
        var xhr = new XMLHttpRequest();
        try { xhr.open(o.method || 'GET', o.url || '', true); } catch (e) {
          if (window.__mmBoxHttp) window.__mmBoxHttp(o.id, 0, '', String(e));
          return ok();
        }
        xhr.timeout = o.timeout || 60000;
        var hs = o.headers || {};
        Object.keys(hs).forEach(function (k) { xhr.setRequestHeader(k, hs[k]); });
        if (o.body) xhr.setRequestHeader('Content-Type', 'application/json');
        xhr.onload = function () {
          if (window.__mmBoxHttp) window.__mmBoxHttp(o.id, xhr.status, xhr.responseText, null);
        };
        xhr.onerror = function () {
          if (window.__mmBoxHttp) window.__mmBoxHttp(o.id, 0, '', 'network error');
        };
        xhr.ontimeout = function () {
          if (window.__mmBoxHttp) window.__mmBoxHttp(o.id, 0, '', 'timeout');
        };
        xhr.send(o.body || null);
        return ok();
      }
      default: return ok();
    }
  }
};
`;

(async () => {
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const port = server.address().port;
  const base = 'http://127.0.0.1:' + port + '/index.html';

  // 本地 mock 网关：/api/me 验证启动校验与失效跳转；/api/lexicon 验证词典页 CRUD 与冲突
  let meMode = 'ok';
  let lexRev = 0;
  let lexSeq = 0;
  let lexEntries = [];
  let injectConflict = false;
  const lexVersion = () => 'lex-2026-12-14-' + String(lexRev).padStart(2, '0');
  const lexSnap = () => ({
    version: lexVersion(),
    source: 'user',
    updated_at: '2026-12-14T10:00:00+08:00',
    entries: lexEntries.map((e) => Object.assign({}, e, { tags: e.tags.slice() }))
  });
  const jsonOut = (res, obj) => {
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify(obj));
  };
  const authServer = http.createServer((req, res) => {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, DELETE, OPTIONS');
    if (req.method === 'OPTIONS') {
      res.writeHead(204);
      res.end();
      return;
    }
    if (req.url.indexOf('/api/me') === 0) {
      if (meMode === 'ok') {
        jsonOut(res, {
          ok: true,
          user: { id: 7, phone: '13800001234', username: '回归猫' },
          aliases: []
        });
      } else {
        jsonOut(res, { ok: false, error: { code: 'UNAUTHORIZED', message: '请先登录' } });
      }
      return;
    }
    if (req.url.indexOf('/api/lexicon') === 0) {
      const chunks = [];
      req.on('data', (c) => chunks.push(c));
      req.on('end', () => {
        let body = {};
        try {
          body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
        } catch (e) {
          body = {};
        }
        const urlPath = req.url.split('?')[0];
        if (req.method === 'GET' && urlPath === '/api/lexicon') {
          jsonOut(res, { ok: true, lexicon: lexSnap() });
          return;
        }
        if (req.method === 'POST' && urlPath === '/api/lexicon/entries') {
          const term = String(body.term || '').trim();
          if (lexEntries.some((e) => e.term === term)) {
            jsonOut(res, { ok: false, error: { code: 'LEXICON_DUPLICATE_TERM', message: '词典里已经有「' + term + '」了' } });
            return;
          }
          lexRev += 1;
          const entry = {
            id: 'lx_' + (++lexSeq),
            term,
            meaning: String(body.meaning || '').trim(),
            type: body.type || 'place',
            tags: Array.isArray(body.tags) ? body.tags.slice() : [],
            version: 1
          };
          lexEntries.push(entry);
          jsonOut(res, { ok: true, entry, lexicon: lexSnap() });
          return;
        }
        const m = /^\/api\/lexicon\/entries\/(lx_\d+)$/.exec(urlPath);
        if (m && req.method === 'POST') {
          const idx = lexEntries.findIndex((e) => e.id === m[1]);
          if (idx < 0) {
            jsonOut(res, { ok: false, error: { code: 'NOT_FOUND', message: '没有这个词条' } });
            return;
          }
          if (injectConflict) {
            injectConflict = false;
            lexRev += 1;
            lexEntries.push({ id: 'lx_' + (++lexSeq), term: '图书馆', meaning: '番禺校区图书馆', type: 'place', tags: ['campus'], version: 1 });
            jsonOut(res, {
              ok: false,
              error: {
                code: 'LEXICON_CONFLICT',
                message: '其他设备刚更新了词典，请按最新内容再改一次',
                retryable: false,
                details: { current_version: lexVersion(), current: lexSnap() }
              }
            });
            return;
          }
          const cur = lexEntries[idx];
          const next = Object.assign({}, cur, {
            term: String(body.term || cur.term).trim(),
            meaning: String(body.meaning || cur.meaning).trim(),
            type: body.type || cur.type,
            tags: Array.isArray(body.tags) ? body.tags.slice() : cur.tags,
            version: cur.version + 1
          });
          lexEntries[idx] = next;
          lexRev += 1;
          jsonOut(res, { ok: true, entry: next, lexicon: lexSnap(), changed: true });
          return;
        }
        if (m && req.method === 'DELETE') {
          const before = lexEntries.length;
          lexEntries = lexEntries.filter((e) => e.id !== m[1]);
          if (lexEntries.length === before) {
            jsonOut(res, { ok: false, error: { code: 'NOT_FOUND', message: '没有这个词条' } });
            return;
          }
          lexRev += 1;
          jsonOut(res, { ok: true, removed: m[1], lexicon: lexSnap() });
          return;
        }
        jsonOut(res, { ok: false, error: { code: 'BAD_REQUEST', message: 'mock 未实现' } });
      });
      return;
    }
    res.writeHead(404, { 'Content-Type': 'application/json' });
    res.end('{"ok":false}');
  });
  await new Promise((r) => authServer.listen(0, '127.0.0.1', r));
  const authBase = 'http://127.0.0.1:' + authServer.address().port;

  const browser = await puppeteer.launch({
    executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe',
    headless: 'new',
    args: ['--no-sandbox', '--disable-gpu', '--font-render-hinting=none']
  });
  const page = await browser.newPage();
  await page.setViewport({ width: 390, height: 844, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
  const errors = [];
  page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
  page.on('console', (m) => { if (m.type() === 'error') errors.push('console: ' + m.text()); });

  await page.evaluateOnNewDocument(MOCK);
  await page.goto(base + '#/pages/index/index', { waitUntil: 'networkidle0' });
  await new Promise((r) => setTimeout(r, 700));

  // enable the alarm
  await page.evaluate(() => {
    const sw = document.querySelector('.status-card .switch');
    if (sw) sw.click();
  });
  await new Promise((r) => setTimeout(r, 1200));
  await page.screenshot({ path: path.join(__dirname, 'home-on.png') });

  const homeCard = await page.evaluate(() => {
    const el = document.querySelector('.status-card');
    return el ? el.innerText.replace(/\s+/g, ' ').trim() : '';
  });

  await page.evaluate(() => { location.hash = '#/pages/alarm/index'; });
  await new Promise((r) => setTimeout(r, 900));
  await page.screenshot({ path: path.join(__dirname, 'alarm.png') });
  const alarmText = await page.evaluate(() => document.body.innerText.replace(/\s+/g, ' '));

  await page.evaluate(() => { location.hash = '#/pages/alarm/settings'; });
  await new Promise((r) => setTimeout(r, 900));
  await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
  await new Promise((r) => setTimeout(r, 400));
  await page.screenshot({ path: path.join(__dirname, 'settings-bottom.png') });

  await page.evaluate(() => { location.hash = '#/pages/permissions/index'; });
  await new Promise((r) => setTimeout(r, 800));
  await page.screenshot({ path: path.join(__dirname, 'permissions.png') });
  const permText = await page.evaluate(() => document.body.innerText.replace(/\s+/g, ' '));

  // 待办页：种两条数据，看正常建议与生成中两种状态
  await page.evaluate(() => {
    const now = Date.now();
    localStorage.setItem('mmbox_todos_v1', JSON.stringify([
      {
        id: 't1', title: '明天记得去跑步', note: '', createdAt: now, updatedAt: now, status: 'open',
        dueAt: now + 3 * 3600 * 1000, place: '学校操场', remind: 'alarm', mode: 'daily',
        suggestion: {
          state: 'ok',
          content: '明天广州**中雨**，气温 **11–14℃**，降水概率最高 **92%**。建议**改到室内**或取消跑步；若坚持出门，注意 **18:00** 前后雨势最大。',
          trace: { rounds: 2, latencyMs: 4800, toolCalls: [{ name: 'get_weather', ok: true }] },
          createdAt: now
        }
      },
      {
        id: 't2', title: '下午三点开会，准备材料', note: '', createdAt: now - 60000, updatedAt: now - 60000,
        status: 'open',
        dueAt: now + 70 * 60 * 1000, place: '教学楼 42栋', remind: 'notify', mode: 'compact',
        suggestion: {
          state: 'ok',
          content: '- 今天 **多云**，气温 **14–19℃**，室内开会不受影响。\n- 建议 **14:30** 前把材料打印好，避开 **15:00** 的会议高峰。\n- 会议室空调偏冷，带件**薄外套**。',
          trace: { rounds: 1, latencyMs: 2600, toolCalls: [] },
          createdAt: now - 30000
        }
      },
      {
        id: 't3', title: '给妈妈打电话', note: '', createdAt: now - 120000, updatedAt: now - 120000,
        status: 'done', suggestion: null
      }
    ]));
    localStorage.setItem('mmbox_agent_cfg_v1', JSON.stringify({
      modelBase: 'http://192.168.1.10:1234',
      modelName: 'qwen3.5-9b',
      gatewayBase: 'http://192.168.1.10:7801',
      city: '广州',
      mode: 'daily'
    }));
  });
  await page.evaluate(() => { location.hash = '#/pages/todo/index'; });
  await page.reload({ waitUntil: 'networkidle0' });
  await new Promise((r) => setTimeout(r, 900));
  await page.screenshot({ path: path.join(__dirname, 'todo.png') });

  await page.evaluate(() => { location.hash = '#/pages/todo/edit'; });
  await new Promise((r) => setTimeout(r, 900));
  await page.screenshot({ path: path.join(__dirname, 'todo-edit.png') });

  await page.evaluate(() => { location.hash = '#/pages/todo/settings'; });
  await new Promise((r) => setTimeout(r, 800));
  await page.screenshot({ path: path.join(__dirname, 'todo-settings.png') });

  // 登录 / 注册页：本地没有 token，只渲染表单，不发起网络请求
  await page.evaluate(() => { location.hash = '#/pages/auth/login'; });
  await new Promise((r) => setTimeout(r, 900));
  await page.screenshot({ path: path.join(__dirname, 'auth-login.png') });
  const loginText = await page.evaluate(() => document.body.innerText.replace(/\s+/g, ' '));

  await page.evaluate(() => { location.hash = '#/pages/auth/register'; });
  await new Promise((r) => setTimeout(r, 900));
  await page.screenshot({ path: path.join(__dirname, 'auth-register.png') });
  const registerText = await page.evaluate(() => document.body.innerText.replace(/\s+/g, ' '));

  // 已登录态：seed token + 指向本地 mock 网关，启动校验应自动登录
  await page.evaluate((mockBase) => {
    localStorage.setItem('mmbox_auth_v1', JSON.stringify({
      token: 'f'.repeat(64),
      user: { id: 7, phone: '13800001234', username: '回归猫' },
      savedAt: Date.now()
    }));
    localStorage.setItem('mmbox_agent_cfg_v1', JSON.stringify({
      modelBase: 'http://192.168.1.10:1234',
      modelName: 'qwen3.5-9b',
      gatewayBase: mockBase,
      city: '广州',
      mode: 'daily'
    }));
  }, authBase);
  await page.reload({ waitUntil: 'networkidle0' });
  await new Promise((r) => setTimeout(r, 1200));
  await page.evaluate(() => { location.hash = '#/pages/todo/settings'; });
  await new Promise((r) => setTimeout(r, 900));
  await page.screenshot({ path: path.join(__dirname, 'auth-settings.png') });
  const authSettingsText = await page.evaluate(() => document.body.innerText.replace(/\s+/g, ' '));

  // ---------- 地点词典页（#2 第二批）：空态、新增、编辑、冲突刷新重试、删除、重复词 ----------
  const nap = (ms) => new Promise((r) => setTimeout(r, ms));
  const bodyText = () => page.evaluate(() => document.body.innerText.replace(/\s+/g, ' '));
  const setEditorInput = async (idx, value) => {
    await page.evaluate((i, val) => {
      const host = document.querySelectorAll('.editor input')[i];
      if (!host) return;
      const input = host.tagName === 'INPUT' ? host : host.querySelector('input');
      if (!input) return;
      const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
      setter.call(input, val);
      input.dispatchEvent(new Event('input', { bubbles: true }));
    }, idx, value);
  };
  const clickContaining = (selector, text) => page.evaluate((sel, txt) => {
    const hits = Array.from(document.querySelectorAll(sel));
    const hit = hits.find((el) => (el.innerText || '').replace(/\s+/g, ' ').trim().indexOf(txt) >= 0);
    if (!hit) return false;
    hit.click();
    return true;
  }, selector, text);
  const entryAction = (term, action) => page.evaluate((t, a) => {
    const rows = Array.from(document.querySelectorAll('.entry'));
    const row = rows.find((el) => (el.innerText || '').indexOf(t) >= 0);
    if (!row) return false;
    const acts = Array.from(row.querySelectorAll('.act'));
    const hit = acts.find((el) => (el.innerText || '').trim().indexOf(a) >= 0);
    if (!hit) return false;
    hit.click();
    return true;
  }, term, action);

  await page.evaluate(() => { location.hash = '#/pages/lexicon/index'; });
  await nap(1300);
  const lexEmptyText = await bodyText();
  await page.screenshot({ path: path.join(__dirname, 'lexicon-empty.png') });

  await page.click('.add-btn');
  await nap(450);
  await setEditorInput(0, '42栋');
  await setEditorInput(1, '计算机学院楼');
  await setEditorInput(2, 'campus, building');
  await nap(150);
  await page.click('.editor .primary');
  await nap(900);
  const lexOneText = await bodyText();

  await page.click('.add-btn');
  await nap(450);
  await setEditorInput(0, '早八');
  await setEditorInput(1, '08:00');
  await clickContaining('.editor .chip', '时间别名');
  await setEditorInput(2, 'time, morning');
  await nap(150);
  await page.click('.editor .primary');
  await nap(900);
  const lexTwoText = await bodyText();
  await page.screenshot({ path: path.join(__dirname, 'lexicon-list.png') });

  await entryAction('42栋', '编辑');
  await nap(600);
  const editPrefilled = await page.evaluate(() => Array.from(document.querySelectorAll('.editor input')).map((host) => {
    const input = host.tagName === 'INPUT' ? host : host.querySelector('input');
    return input ? input.value : '';
  }));
  await page.screenshot({ path: path.join(__dirname, 'lexicon-edit.png') });
  await setEditorInput(1, '计算机学院楼 A 座');
  await nap(150);
  await page.click('.editor .primary');
  await nap(900);
  const lexEditedText = await bodyText();

  await entryAction('早八', '编辑');
  await nap(600);
  await setEditorInput(1, '08:00-09:30');
  await nap(150);
  injectConflict = true;
  await page.click('.editor .primary');
  await nap(1000);
  const lexConflictText = await bodyText();
  const conflictFormOpen = await page.evaluate(() => !!document.querySelector('.editor'));
  await page.screenshot({ path: path.join(__dirname, 'lexicon-conflict.png') });

  await page.click('.editor .primary');
  await nap(1000);
  const lexRetryText = await bodyText();

  await entryAction('图书馆', '删除');
  await nap(350);
  const lexConfirmText = await bodyText();
  await entryAction('图书馆', '确认删除');
  await nap(900);
  const lexDeletedText = await bodyText();

  await page.click('.add-btn');
  await nap(450);
  await setEditorInput(0, '42栋');
  await setEditorInput(1, '重复测试');
  await nap(150);
  await page.click('.editor .primary');
  await nap(900);
  const lexDupError = await page.evaluate(() => {
    const el = document.querySelector('.form-error');
    return el ? el.innerText.replace(/\s+/g, ' ').trim() : '';
  });
  await page.screenshot({ path: path.join(__dirname, 'lexicon-duplicate.png') });
  await page.click('.editor .ghost');
  await nap(400);
  const lexFinalText = await bodyText();

  const lexPages = {
    emptyRendered: lexEmptyText.indexOf('还没有词条') >= 0 && lexEmptyText.indexOf('lex-2026-12-14-00') >= 0,
    created: lexOneText.indexOf('42栋') >= 0 && lexOneText.indexOf('计算机学院楼') >= 0 && lexOneText.indexOf('lex-2026-12-14-01') >= 0,
    secondCreated: lexTwoText.indexOf('早八') >= 0 && lexTwoText.indexOf('时间别名') >= 0 && lexTwoText.indexOf('lex-2026-12-14-02') >= 0,
    editPrefilled: editPrefilled[0] === '42栋' && editPrefilled[1] === '计算机学院楼' && editPrefilled[2] === 'campus, building',
    edited: lexEditedText.indexOf('计算机学院楼 A 座') >= 0 && lexEditedText.indexOf('v2') >= 0 && lexEditedText.indexOf('lex-2026-12-14-03') >= 0,
    conflictNotice: lexConflictText.indexOf('其他设备刚更新了词典') >= 0 && lexConflictText.indexOf('番禺校区图书馆') >= 0 && lexConflictText.indexOf('lex-2026-12-14-04') >= 0 && conflictFormOpen,
    conflictRetried: lexRetryText.indexOf('08:00-09:30') >= 0 && lexRetryText.indexOf('番禺校区图书馆') >= 0 && lexRetryText.indexOf('lex-2026-12-14-05') >= 0,
    deleteConfirm: lexConfirmText.indexOf('删除后其他设备同步时也会消失') >= 0,
    deleted: lexDeletedText.indexOf('番禺校区图书馆') < 0 && lexDeletedText.indexOf('共 2 条') >= 0 && lexDeletedText.indexOf('lex-2026-12-14-06') >= 0,
    duplicateHint: lexDupError.indexOf('已经有「42栋」') >= 0,
    afterDuplicateCancel: lexFinalText.indexOf('共 2 条') >= 0 && lexFinalText.indexOf('lex-2026-12-14-06') >= 0
  };

  // token 失效：mock 返回 UNAUTHORIZED，App 应清 token 并跳登录页
  meMode = 'unauthorized';
  await page.reload({ waitUntil: 'networkidle0' });
  await new Promise((r) => setTimeout(r, 1800));
  const expiredHash = await page.evaluate(() => location.hash);
  const expiredTokenGone = await page.evaluate(() => !localStorage.getItem('mmbox_auth_v1'));

  const leaks = {
    home: (homeCard.match(/\b\d{1,2}:\d{2}\b/g) || []),
    alarm: (alarmText.match(/\b\d{1,2}:\d{2}\b/g) || []),
    permissions: (permText.match(/\b\d{1,2}:\d{2}\b/g) || [])
  };

  const authPages = {
    loginRendered: loginText.indexOf('登录账号') >= 0 && loginText.indexOf('工具网关') >= 0,
    registerRendered: registerText.indexOf('注册账号') >= 0 && registerText.indexOf('手机号') >= 0,
    loggedInSettings: authSettingsText.indexOf('已登录') >= 0 && authSettingsText.indexOf('退出登录') >= 0,
    expiredCleared: expiredTokenGone,
    expiredToLogin: expiredHash.indexOf('pages/auth/login') >= 0,
    expiredHash
  };

  await browser.close();
  server.close();
  authServer.close();
  console.log(JSON.stringify({ homeCard, leaks, authPages, lexPages, errors }, null, 2));
})();
