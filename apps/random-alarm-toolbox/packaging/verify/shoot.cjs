// UI smoke test for the H5 build: renders pages with a mocked native bridge
// and asserts that no clock time leaks into the plan display.
const path = require('path');
const os = require('os');
const http = require('http');
const fs = require('fs');
let puppeteer;
try {
  puppeteer = require('puppeteer-core');
} catch (e) {
  // 本机没装依赖时回落到工作区里的副本；路径可用 PUPPETEER_CORE 覆盖
  const fallback = require('os').homedir()
    + '/.workbuddy/binaries/node/workspace/node_modules/puppeteer-core';
  puppeteer = require(process.env.PUPPETEER_CORE || fallback);
}

const ROOT = path.resolve(__dirname, '../h5/dist/build/h5');
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'application/javascript', '.css': 'text/css', '.json': 'application/json' };

const server = http.createServer((req, res) => {
  const url = decodeURIComponent(req.url.split('?')[0]);
  // 浏览器会自己来要 favicon；H5 构建没有这个文件，回 204 免得污染错误清单
  if (url === '/favicon.ico') {
    res.writeHead(204);
    res.end();
    return;
  }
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
  let kbSeq = 0;
  let kbDocs = [];
  let kbChunks = [];
  const parseCalls = [];
  const modelCalls = [];
  const failedOnce = {};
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
    if (req.url.split('?')[0] === '/favicon.ico') {
      res.writeHead(204);
      res.end();
      return;
    }
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, DELETE, OPTIONS');
    if (req.method === 'OPTIONS') {
      res.writeHead(204);
      res.end();
      return;
    }
    if (req.method === 'POST' && req.url.split('?')[0] === '/tools/get_weather') {
      const chunks = [];
      req.on('data', (c) => chunks.push(c));
      req.on('end', () => {
        let body = {};
        try {
          body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
        } catch (e) {
          body = {};
        }
        jsonOut(res, {
          ok: true,
          city: body.city || '广州',
          date: body.date || '2026-12-15',
          provider: 'mock',
          coverage: ['daily', 'now', 'hourly', 'precip_prob'],
          daily: {
            condition_day: '晴', condition_night: '多云',
            temp_min_c: 14, temp_max_c: 21, wind_dir: '北风', wind_scale: '3-4'
          },
          now: { temp_c: 19, humidity: 62, condition: '晴' },
          hourly: [
            { time: '16:00', temp_c: 21, humidity: 60, precip_prob: 5 },
            { time: '18:00', temp_c: 19, humidity: 68, precip_prob: 10 }
          ],
          time_slots: ['16:00', '18:00'],
          precip_prob: 8,
          missing: []
        });
      });
      return;
    }
    if (req.method === 'POST' && req.url.split('?')[0] === '/v1/chat/completions') {
      const chunks = [];
      req.on('data', (c) => chunks.push(c));
      req.on('end', () => {
        let body = {};
        try {
          body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
        } catch (e) {
          body = {};
        }
        const msgs = Array.isArray(body.messages) ? body.messages : [];
        const userMsg = String((msgs.find((m) => m && m.role === 'user') || {}).content || '');
        const titleMatch = /待办：([^\n]+)/.exec(userMsg);
        modelCalls.push({ title: titleMatch ? titleMatch[1] : '', mode: /格式：简洁/.test(userMsg) ? 'compact' : 'daily' });
        if (userMsg.indexOf('模拟生成失败') >= 0 && !failedOnce[userMsg]) {
          failedOnce[userMsg] = true;
          res.writeHead(500, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: { message: 'mock model failure' } }));
          return;
        }
        const dm = /resolved_date: (\d{4}-\d{2}-\d{2})/.exec(userMsg);
        const date = dm ? dm[1] : '2026-12-14';
        const compact = /格式：简洁/.test(userMsg);
        // harness v0.2：只返回决策 JSON，正文由渲染层生成
        const systemMsg = String((msgs.find((m) => m && m.role === 'system') || {}).content || '');
        const arr = (label) => {
          const m = new RegExp('^' + label + ': (\\[.*\\])$', 'm').exec(systemMsg);
          try {
            return m ? JSON.parse(m[1]) : [];
          } catch (e) {
            return [];
          }
        };
        const modeMatch = /mode: (\w+) \| need: (\w+) \| period: (\S+)/.exec(systemMsg);
        const mode = modeMatch ? modeMatch[1] : 'unknown';
        const focusAllowed = arr('focus_slots_allowed');
        const requiredUnknowns = arr('required_unknowns');
        const mustUnknown = /verdict_must_be_unknown: true/.test(systemMsg);
        const facts = Array.from(systemMsg.matchAll(/^- ((?:weather|date|place)\.[^\s=]+) = /gm), (m) => m[1]);
        const weatherFacts = facts.filter((id) => id.indexOf('weather.') === 0);
        const advice = {
          schema_version: 'todo-advice-v0.2',
          verdict: 'suitable',
          focus_slots: [],
          evidence_ids: [],
          risks: [],
          actions: ['go_as_planned'],
          unknowns: requiredUnknowns,
          confidence: 0.9,
        };
        if (mode === 'outdoor') {
          if (mustUnknown) {
            advice.verdict = 'unknown';
            advice.actions = [];
          } else if (focusAllowed.length) {
            advice.focus_slots = [focusAllowed[0]];
            const forSlot = weatherFacts.filter((id) => id.indexOf('.hourly.' + focusAllowed[0] + '.') >= 0);
            advice.evidence_ids = (forSlot.length ? forSlot : weatherFacts).slice(0, 3);
          } else {
            advice.evidence_ids = weatherFacts.slice(0, 3);
          }
        }
        jsonOut(res, { choices: [{ message: { role: 'assistant', content: JSON.stringify(advice) } }] });
      });
      return;
    }
    if (req.method === 'POST' && req.url.split('?')[0] === '/v1/todo/parse') {
      const chunks = [];
      req.on('data', (c) => chunks.push(c));
      req.on('end', () => {
        let body = {};
        try {
          body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
        } catch (e) {
          body = {};
        }
        const input = String(body.input_text || '');
        parseCalls.push({
          input_text: input,
          reference_now: body.reference_now,
          timezone: body.timezone,
          schema_version: body.schema_version,
          lexicon_version: body.lexicon ? body.lexicon.version : null,
          lexicon_terms: body.lexicon && body.lexicon.entries ? body.lexicon.entries.map((e) => e.term) : []
        });
        const base = {
          schema_version: 'todo-parse-v0.1',
          input_text: input,
          timezone: 'Asia/Shanghai',
          reference_now: body.reference_now || '2026-12-14T12:00:00+08:00'
        };
        const timeOk = {
          status: 'ok', expression: '明天上午9点', date: '2026-12-15', time_start: '09:00', time_end: null,
          is_relative: true, need_clarification: false, clarification_question: null
        };
        const timeAmbiguous = {
          status: 'ambiguous', expression: '明天上午', date: '2026-12-15', time_start: null, time_end: null,
          is_relative: true, need_clarification: true, clarification_question: '上午几点出发？'
        };
        if (input.indexOf('失败') >= 0) {
          res.writeHead(502, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ ok: false, error: { code: 'MODEL_BAD_OUTPUT', message: '模型重试后仍没有返回合法结果', retryable: false } }));
          return;
        }
        if (input.indexOf('😀') >= 0) {
          jsonOut(res, Object.assign(base, {
            parse: {
              item: { value: null, status: 'unrecognized', evidence: null },
              time: { status: 'missing', expression: null, date: null, time_start: null, time_end: null, is_relative: false, need_clarification: false, clarification_question: null },
              location: { value: null, status: 'missing', source: 'unknown', evidence: null },
              overall_action: 'reject', confidence: 0, notes: 'not_a_todo'
            }
          }));
          return;
        }
        if (input.indexOf('42栋') >= 0) {
          const hit = body.lexicon && body.lexicon.entries
            ? body.lexicon.entries.find((e) => e.term === '42栋')
            : null;
          jsonOut(res, Object.assign(base, {
            parse: {
              item: { value: '拿快递', status: 'ok', evidence: '拿快递' },
              time: timeAmbiguous,
              location: hit
                ? { value: hit.meaning, status: 'ok', source: 'lexicon', evidence: '42栋' }
                : { value: '42栋', status: 'ok', source: 'user_text', evidence: '42栋' },
              overall_action: 'clarify', confidence: 0.9, notes: null
            }
          }));
          return;
        }
        jsonOut(res, Object.assign(base, {
          parse: {
            item: { value: '去图书馆还书', status: 'ok', evidence: '去图书馆还书' },
            time: timeOk,
            location: { value: '图书馆', status: 'ok', source: 'user_text', evidence: '图书馆' },
            overall_action: 'create', confidence: 0.95, notes: null
          }
        }));
      });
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
    if (req.url.indexOf('/api/kb') === 0) {
      const chunks = [];
      req.on('data', (c) => chunks.push(c));
      req.on('end', () => {
        const raw = Buffer.concat(chunks).toString('utf8');
        let body = {};
        try {
          body = JSON.parse(raw || '{}');
        } catch (e) {
          body = {};
        }
        const urlPath = req.url.split('?')[0];
        if (raw.length > 64 * 1024) {
          jsonOut(res, { ok: false, error: { code: 'BAD_REQUEST', message: 'JSON 解析失败' } });
          return;
        }
        if (req.method === 'GET' && urlPath === '/api/kb/documents') {
          jsonOut(res, { ok: true, documents: kbDocs.slice().sort((a, b) => b.id - a.id).map((d) => Object.assign({}, d)), embed: false });
          return;
        }
        if (req.method === 'POST' && urlPath === '/api/kb/documents') {
          const text = String(body.text || '');
          if (!text.trim()) {
            jsonOut(res, { ok: false, error: { code: 'BAD_DOC', message: '内容不能为空' } });
            return;
          }
          const pieces = [];
          text.replace(/\r\n/g, '\n').trim().split(/\n{2,}/).map((s) => s.trim()).filter(Boolean).forEach((p) => {
            for (let i = 0; i < p.length; i += 300) pieces.push(p.slice(i, i + 300));
          });
          if (!pieces.length) {
            jsonOut(res, { ok: false, error: { code: 'BAD_DOC', message: '切不出片段' } });
            return;
          }
          const doc = {
            id: ++kbSeq,
            title: String(body.title || '未命名').slice(0, 100),
            source: body.source || 'manual',
            created_at: Date.now(),
            chunks: pieces.length
          };
          kbDocs.push(doc);
          pieces.forEach((t, i) => kbChunks.push({ id: kbChunks.length + 1, docId: doc.id, seq: i, text: t, title: doc.title }));
          jsonOut(res, { ok: true, doc: { id: doc.id, chunks: pieces.length, embedded: 0 } });
          return;
        }
        if (req.method === 'POST' && urlPath === '/api/kb/search') {
          const query = String(body.query || '').trim();
          if (!query) {
            jsonOut(res, { ok: false, error: { code: 'BAD_QUERY', message: '查询不能为空' } });
            return;
          }
          const q = query.toLowerCase().replace(/[^\u4e00-\u9fa5a-z0-9]+/g, '');
          const grams = [];
          for (let i = 0; i < q.length - 1; i += 1) grams.push(q.slice(i, i + 2));
          const hits = kbChunks.map((c) => {
            let hit = 0;
            grams.forEach((g) => {
              if (c.text.toLowerCase().indexOf(g) >= 0) hit += 1;
            });
            return { id: c.id, docId: c.docId, title: c.title, seq: c.seq, text: c.text, score: grams.length ? hit / Math.sqrt(grams.length) : 0, mode: 'keyword' };
          }).filter((x) => x.score > 0).sort((a, b) => b.score - a.score).slice(0, Number(body.topK) || 3);
          jsonOut(res, { ok: true, mode: 'keyword', hits });
          return;
        }
        const kbDel = /^\/api\/kb\/documents\/(\d+)$/.exec(urlPath);
        if (req.method === 'DELETE' && kbDel) {
          const id = Number(kbDel[1]);
          const before = kbDocs.length;
          kbDocs = kbDocs.filter((d) => d.id !== id);
          if (kbDocs.length === before) {
            jsonOut(res, { ok: false, error: { code: 'NOT_FOUND', message: '没有这份文档' } });
            return;
          }
          kbChunks = kbChunks.filter((c) => c.docId !== id);
          jsonOut(res, { ok: true });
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
        dueAt: now + 70 * 60 * 1000, place: '42栋，信息技术学院最大教学楼，多数老师或导员的办公室', remind: 'notify', mode: 'compact',
        suggestion: {
          state: 'ok',
          content: '按待办日期（2026-12-15 周二）：－ 前往信息技术学院最大教学楼找老师或导员。 － 利用室内环境专注完成学习任务。',
          trace: { rounds: 1, latencyMs: 4800, toolCalls: [] },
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
  const todoLayout = await page.evaluate(() => {
    const cards = Array.from(document.querySelectorAll('.card'));
    const byTitle = (title) => cards.find((c) => ((c.querySelector('.title') || {}).innerText || '').trim() === title) || null;
    const c1 = byTitle('明天记得去跑步');
    const c2 = byTitle('下午三点开会，准备材料');
    const c3 = byTitle('给妈妈打电话');
    const box = (el) => (el ? el.getBoundingClientRect() : null);
    const txt = (el) => (el ? el.innerText.replace(/\s+/g, ' ').trim() : '');
    const rightGap = (card, child) => {
      const a = box(card);
      const b = box(child);
      if (!a || !b) return null;
      return Math.round(a.right - b.right);
    };
    const lineTexts = c2 ? Array.from(c2.querySelectorAll('.sug-line')).map((el) => el.innerText.trim()) : [];
    const c2Meta = c2 ? c2.querySelector('.sug-meta') : null;
    const c2Tag = c2 ? c2.querySelector('.sug .tag') : null;
    const c1Meta = c1 ? c1.querySelector('.sug-meta') : null;
    const c1Tag = c1 ? c1.querySelector('.sug .tag') : null;
    const c3Tag = c3 ? c3.querySelector('.sug .tag') : null;
    const sameRow = (a, b) => {
      const x = box(a);
      const y = box(b);
      if (!x || !y) return false;
      return Math.abs((x.top + x.height / 2) - (y.top + y.height / 2)) <= 8;
    };
    return {
      metaHasNoTag: Array.from(document.querySelectorAll('.meta .tag')).length === 0,
      c1MetaText: txt(c1 ? c1.querySelector('.meta') : null),
      c2MetaText: txt(c2 ? c2.querySelector('.meta') : null),
      c1TagInSug: !!(c1 && c1.querySelector('.sug .tag')),
      c2TagInSug: !!(c2 && c2.querySelector('.sug .tag')),
      c3TagInSug: !!(c3 && c3.querySelector('.sug .tag')),
      c1TagGap: rightGap(c1, c1Tag),
      c2TagGap: rightGap(c2, c2Tag),
      c3TagGap: rightGap(c3, c3Tag),
      c1TagSameRowAsMeta: sameRow(c1Tag, c1Meta),
      c2TagSameRowAsMeta: sameRow(c2Tag, c2Meta),
      c2TagRightOfMeta: !!(c2Tag && c2Meta && box(c2Tag).left > box(c2Meta).right),
      lineTexts,
      lineHeights: c2 ? Array.from(c2.querySelectorAll('.sug-line')).map((el) => Math.round(box(el).height)) : []
    };
  });

  await page.evaluate(() => { location.hash = '#/pages/todo/edit'; });
  await new Promise((r) => setTimeout(r, 900));
  await page.screenshot({ path: path.join(__dirname, 'todo-edit-quick.png') });

  await page.evaluate(() => {
    const tabs = Array.from(document.querySelectorAll('.entry-tab'));
    const form = tabs.find((t) => t.textContent.includes('表单'));
    if (form) form.click();
  });
  await new Promise((r) => setTimeout(r, 700));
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
      modelBase: mockBase,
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

  // ---------- 知识库页（#2 第三批）：空态、上传、列表、检索出处、删除、超限/空正文提示 ----------
  const setKbField = async (selector, value, isArea) => {
    await page.evaluate((sel, val, area) => {
      const host = document.querySelector(sel);
      if (!host) return;
      const el = area
        ? (host.tagName === 'TEXTAREA' ? host : host.querySelector('textarea'))
        : (host.tagName === 'INPUT' ? host : host.querySelector('input'));
      if (!el) return;
      const proto = area ? window.HTMLTextAreaElement.prototype : window.HTMLInputElement.prototype;
      const setter = Object.getOwnPropertyDescriptor(proto, 'value').set;
      setter.call(el, val);
      el.dispatchEvent(new Event('input', { bubbles: true }));
    }, selector, value, isArea);
    await nap(180);
  };
  const kbFormError = () => page.evaluate(() => {
    const el = document.querySelector('.kb-editor .form-error');
    return el ? el.innerText.replace(/\s+/g, ' ').trim() : '';
  });
  const docAction = (title, action) => page.evaluate((t, a) => {
    const rows = Array.from(document.querySelectorAll('.doc'));
    const row = rows.find((el) => (el.innerText || '').indexOf(t) >= 0);
    if (!row) return false;
    const acts = Array.from(row.querySelectorAll('.act'));
    const hit = acts.find((el) => (el.innerText || '').trim().indexOf(a) >= 0);
    if (!hit) return false;
    hit.click();
    return true;
  }, title, action);

  await page.evaluate(() => { location.hash = '#/pages/kb/index'; });
  await nap(1400);
  const kbEmptyText = await bodyText();
  await page.screenshot({ path: path.join(__dirname, 'kb-empty.png') });

  await page.click('.upload-btn');
  await nap(500);

  // 文件读取（仅 H5）：不支持的格式给可操作提示；.txt 自动填入标题与正文
  const kbTmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mmbox-kb-smoke-'));
  const badFile = path.join(kbTmp, 'paper.pdf');
  const txtFile = path.join(kbTmp, 'notes.txt');
  fs.writeFileSync(badFile, '%PDF-1.4 fake', 'utf8');
  fs.writeFileSync(txtFile, '读书笔记：图书馆三楼有研讨间，可以提前预约。', 'utf8');
  let chooser = page.waitForFileChooser();
  await page.click('.file-btn');
  await chooser.then((c) => c.accept([badFile]));
  await nap(600);
  const kbBadFileError = await kbFormError();
  chooser = page.waitForFileChooser();
  await page.click('.file-btn');
  await chooser.then((c) => c.accept([txtFile]));
  await nap(800);
  const kbImported = await page.evaluate(() => {
    const host = document.querySelector('.kb-editor input');
    const input = host && (host.tagName === 'INPUT' ? host : host.querySelector('input'));
    const taHost = document.querySelector('.kb-editor textarea');
    const ta = taHost && (taHost.tagName === 'TEXTAREA' ? taHost : taHost.querySelector('textarea'));
    const fh = document.querySelector('.kb-editor .file-hint');
    return { title: input ? input.value : '', text: ta ? ta.value : '', hint: fh ? fh.innerText.replace(/\s+/g, ' ').trim() : '' };
  });
  try {
    fs.rmSync(kbTmp, { recursive: true, force: true });
  } catch (e) {
    /* ignore */
  }

  await setKbField('.kb-editor input', '学校地点');
  await setKbField('.kb-editor textarea', '42栋是番禺校区的教学楼，从宿舍步行大约 8 分钟。\n\n图书馆在 42 栋北侧，二楼有自习区。', true);
  await page.click('.kb-editor .primary');
  await nap(1100);
  const kbOneText = await bodyText();

  await page.click('.upload-btn');
  await nap(500);
  await setKbField('.kb-editor input', '课程笔记');
  await setKbField('.kb-editor textarea', '编译原理的语法分析通常分为自顶向下和自底向上两类。自底向上常用 LR 分析法，需要构造项目集规范族。', true);
  await page.click('.kb-editor .primary');
  await nap(1100);
  const kbTwoText = await bodyText();
  await page.screenshot({ path: path.join(__dirname, 'kb-list.png') });

  await setKbField('.search-card input', '42栋怎么走');
  await page.click('.search-btn');
  await nap(1000);
  const kbSearch1 = await bodyText();

  await setKbField('.search-card input', 'LR 分析法是什么');
  await page.click('.search-btn');
  await nap(1000);
  const kbSearch2 = await bodyText();
  await page.screenshot({ path: path.join(__dirname, 'kb-search.png') });

  await setKbField('.search-card input', 'zzqqxx 不存在的词');
  await page.click('.search-btn');
  await nap(1000);
  const kbMissText = await bodyText();

  // 超限：本地拦下，不发请求，列表不变，填的内容保留在表单里
  await page.click('.upload-btn');
  await nap(500);
  await setKbField('.kb-editor input', '超长文档');
  await setKbField('.kb-editor textarea', 'a'.repeat(70000), true);
  await page.click('.kb-editor .primary');
  await nap(700);
  const kbBigError = await kbFormError();
  const kbTwoAfterBig = await bodyText();
  const kbBigTextKept = await page.evaluate(() => {
    const el = document.querySelector('.kb-editor textarea');
    const ta = el && el.tagName === 'TEXTAREA' ? el : el && el.querySelector('textarea');
    return !!ta && ta.value.length === 70000;
  });
  await page.screenshot({ path: path.join(__dirname, 'kb-upload-error.png') });

  await setKbField('.kb-editor textarea', '   ', true);
  await page.click('.kb-editor .primary');
  await nap(600);
  const kbEmptyError = await kbFormError();
  await page.click('.kb-editor .ghost');
  await nap(450);
  const kbAfterCancel = await bodyText();

  // 删除：二次确认，删除后列表刷新，旧检索结果不再引用已删文档
  await docAction('课程笔记', '删除');
  await nap(400);
  const kbConfirm = await bodyText();
  await docAction('课程笔记', '确认删除');
  await nap(1100);
  const kbDeleted = await bodyText();

  const kbPages = {
    emptyRendered: kbEmptyText.indexOf('还没有文档') >= 0 && kbEmptyText.indexOf('共 0 份文档') >= 0 && kbEmptyText.indexOf('文档（0）') >= 0,
    entryOnSettings: authSettingsText.indexOf('知识库') >= 0,
    badFileHint: kbBadFileError.indexOf('只支持纯文本文件') >= 0 && kbBadFileError.indexOf('粘贴') >= 0,
    txtImported: kbImported.title === 'notes' && kbImported.text.indexOf('图书馆三楼有研讨间') >= 0 && kbImported.hint.indexOf('已读取 notes.txt') >= 0,
    created: kbOneText.indexOf('学校地点') >= 0 && kbOneText.indexOf('共 1 份文档') >= 0 && kbOneText.indexOf('2 段') >= 0 && kbOneText.indexOf('已上传，共 2 段') >= 0,
    secondCreated: kbTwoText.indexOf('课程笔记') >= 0 && kbTwoText.indexOf('共 2 份文档') >= 0 && kbTwoText.indexOf('文档（2）') >= 0,
    searchFirst: /找到 \d+ 条相关片段/.test(kbSearch1) && kbSearch1.indexOf('关键词检索') >= 0 && kbSearch1.indexOf('出处：学校地点 · 第 1 段') >= 0 && kbSearch1.indexOf('42栋是番禺校区') >= 0,
    searchSecond: kbSearch2.indexOf('出处：课程笔记 · 第 1 段') >= 0 && kbSearch2.indexOf('LR 分析法') >= 0 && kbSearch2.indexOf('第 1 段') >= 0,
    searchMiss: kbMissText.indexOf('没找到相关内容') >= 0,
    oversizeHint: kbBigError.indexOf('拆成两份') >= 0 && kbBigError.indexOf('65536') >= 0 && kbTwoAfterBig.indexOf('共 2 份文档') >= 0,
    bigTextKept: kbBigTextKept,
    emptyHint: kbEmptyError.indexOf('正文不能为空') >= 0,
    afterCancel: kbAfterCancel.indexOf('共 2 份文档') >= 0 && kbAfterCancel.indexOf('正文（纯文本）') < 0,
    deleteConfirm: kbConfirm.indexOf('删除后这份文档的所有片段都会移除') >= 0,
    deleted: kbDeleted.indexOf('课程笔记') < 0 && kbDeleted.indexOf('共 1 份文档') >= 0 && kbDeleted.indexOf('文档（1）') >= 0 && kbDeleted.indexOf('出处：课程笔记') < 0,
    finalList: kbDeleted.indexOf('学校地点') >= 0 && kbDeleted.indexOf('2 段') >= 0
  };

  // ---------- 一句话建待办（#14）：create / clarify / reject / 失败降级 ----------
  const quickBody = () => page.evaluate(() => document.body.innerText.replace(/\s+/g, ' '));
  const setQuickText = async (value) => {
    await page.evaluate((val) => {
      const el = document.querySelector('.body textarea') || document.querySelector('.quick-input textarea');
      if (!el) return;
      const pageProto = window.HTMLTextAreaElement && el.tagName === 'TEXTAREA'
        ? window.HTMLTextAreaElement.prototype
        : window.HTMLInputElement.prototype;
      const setter = Object.getOwnPropertyDescriptor(pageProto, 'value').set;
      setter.call(el, val);
      el.dispatchEvent(new Event('input', { bubbles: true }));
    }, value);
    await nap(200);
  };
  const quickInputs = () => page.evaluate(() => Array.from(document.querySelectorAll('.body input')).map((el) => el.value));
  const todosNow = () => page.evaluate(() => {
    try {
      return JSON.parse(localStorage.getItem('mmbox_todos_v1') || '[]');
    } catch (e) {
      return [];
    }
  });
  const clickParse = async () => {
    await page.evaluate(() => {
      const btn = document.querySelector('.parse-btn');
      if (btn) btn.click();
    });
    await nap(900);
  };
  const clickSave = async () => {
    await page.evaluate(() => {
      const el = document.querySelector('.top-side.right');
      if (el) el.click();
    });
    await nap(900);
  };

  const todoBefore = await todosNow();
  const setFormTitle = async (value) => {
    await page.evaluate((val) => {
      const host = document.querySelector('.body input');
      if (!host) return;
      const input = host.tagName === 'INPUT' ? host : host.querySelector('input');
      if (!input) return;
      const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
      setter.call(input, val);
      input.dispatchEvent(new Event('input', { bubbles: true }));
    }, value);
    await nap(200);
  };

  // 1) create：一句话识别后直接建单并返回，不再弹回表单；列表自动生成建议
  await page.evaluate(() => { location.hash = '#/pages/todo/edit'; });
  await page.reload({ waitUntil: 'networkidle0' });
  await nap(900);
  const quickEntryText = await quickBody();
  const quickLayout = await page.evaluate(() => {
    const actions = document.querySelector('.quick-actions');
    const btn = document.querySelector('.parse-btn');
    if (!actions || !btn) return { found: false };
    return {
      found: true,
      btnText: btn.innerText.trim(),
      rightGap: Math.round(actions.getBoundingClientRect().right - btn.getBoundingClientRect().right),
      // #14：去掉「直接填表单」小字，改为图案式模式切换
      hasFormLink: !!document.querySelector('.form-link'),
      modeSwitch: (document.querySelector('.mode-line') || {}).innerText ? document.querySelector('.mode-line').innerText.trim() : ''
    };
  });
  await page.screenshot({ path: path.join(__dirname, 'todo-quick.png') });

  // 编辑页表单态：常用地点 chip 用短名、不换行爆炸、不压住隐私说明；定位按钮靠右
  await clickContaining('.entry-tab', '表单');
  await nap(500);
  const editLayout = await page.evaluate(() => {
    const chips = Array.from(document.querySelectorAll('.loc-chip'));
    const body = document.querySelector('.body');
    const privacy = document.querySelector('.privacy-note');
    const wrap = document.querySelector('.common-wrap');
    const locActions = document.querySelector('.loc-actions');
    const locBtn = document.querySelector('.loc-btn');
    const box = (el) => (el ? el.getBoundingClientRect() : null);
    return {
      chipCount: chips.length,
      chipTexts: chips.map((c) => c.innerText.trim()),
      chipHeights: chips.map((c) => Math.round(box(c).height)),
      chipWithinBody: chips.every((c) => box(c).right <= box(body).right + 1 && box(c).left >= box(body).left - 1),
      chipSingleLine: chips.every((c) => box(c).height <= 40 && (c.innerText || '').indexOf('\n') < 0),
      privacyNotOverlapped: !!(privacy && wrap && box(privacy).bottom <= box(wrap).top + 1),
      locBtnRightGap: locActions && locBtn ? Math.round(box(locActions).right - box(locBtn).right) : null
    };
  });
  await page.screenshot({ path: path.join(__dirname, 'todo-edit-common.png') });
  await clickContaining('.entry-tab', '一句话');
  await nap(500);

  const modelBefore = modelCalls.length;
  // 从待办列表点「+」真实进入编辑页，验证识别后自动返回列表而不是停在表单
  await page.evaluate(() => { location.hash = '#/pages/todo/index'; });
  await page.reload({ waitUntil: 'networkidle0' });
  await nap(1300);
  await page.click('.plus');
  await nap(900);
  const enteredEditHash = await page.evaluate(() => location.hash);
  await setQuickText('明天上午9点去图书馆还书');
  await clickParse();
  await nap(1700);
  const quickAfterCreateHash = await page.evaluate(() => location.hash);
  const quickAfterCreateText = await quickBody();
  const todoAfterCreate = await todosNow();
  const countAfterCreate = todoAfterCreate.length;
  const saved = todoAfterCreate[0] || {};
  let savedDue = '';
  if (saved.dueAt) {
    const dd = new Date(saved.dueAt);
    savedDue = dd.getFullYear() + '-' + String(dd.getMonth() + 1).padStart(2, '0') + '-' + String(dd.getDate()).padStart(2, '0') +
      ' ' + String(dd.getHours()).padStart(2, '0') + ':' + String(dd.getMinutes()).padStart(2, '0');
  }
  const autoList = await page.evaluate(() => {
    const cards = Array.from(document.querySelectorAll('.card'));
    const card = cards.find((c) => (((c.querySelector('.title') || {}).innerText || '').trim()) === '去图书馆还书');
    const sug = card ? card.querySelector('.sug') : null;
    const tag = sug ? sug.querySelector('.tag') : null;
    const bodyBox = card && sug ? sug.getBoundingClientRect() : null;
    const tagBox = tag ? tag.getBoundingClientRect() : null;
    return {
      found: !!card,
      pending: !!(card && card.querySelector('.sug-pending')),
      ok: !!(card && card.querySelector('.sug-body') && card.querySelector('.sug-body .sug-line')),
      text: sug ? sug.innerText.replace(/\s+/g, ' ').trim() : '',
      tagInSug: !!tag,
      tagText: tag ? tag.innerText.trim() : '',
      tagAtBottomRight: !!(bodyBox && tagBox && bodyBox.right - tagBox.right < 30 && bodyBox.bottom - tagBox.bottom < 30 && tagBox.left > bodyBox.left + bodyBox.width / 2)
    };
  });
  const modelAfterAuto = modelCalls.length;
  await page.screenshot({ path: path.join(__dirname, 'todo-auto.png') });
  await page.reload({ waitUntil: 'networkidle0' });
  await nap(1300);
  const modelAfterReload = modelCalls.length;

  // 2) clarify：只问一个槽位，未确认不建单；切到表单能看到已识别字段
  await page.evaluate(() => { location.hash = '#/pages/todo/edit'; });
  await page.reload({ waitUntil: 'networkidle0' });
  await nap(900);
  await setQuickText('明天上午去42栋拿快递');
  await clickParse();
  const quickClarifyText = await quickBody();
  const todoAfterClarify = await todosNow();
  await page.screenshot({ path: path.join(__dirname, 'todo-quick-clarify.png') });
  await clickContaining('.form-link', '直接填表单');
  await nap(500);
  const quickClarifyInputs = await quickInputs();
  const quickClarifyFormText = await quickBody();

  // 3) reject：不建单、保留原文
  await page.evaluate(() => { location.hash = '#/pages/todo/edit'; });
  await page.reload({ waitUntil: 'networkidle0' });
  await nap(900);
  await setQuickText('😀😀');
  await clickParse();
  const quickRejectText = await quickBody();
  const todoAfterReject = await todosNow();
  await page.screenshot({ path: path.join(__dirname, 'todo-quick-reject.png') });

  // 4) 解析失败：退回手填表单，原文保留，不预填猜测字段
  await page.evaluate(() => { location.hash = '#/pages/todo/edit'; });
  await page.reload({ waitUntil: 'networkidle0' });
  await nap(900);
  await setQuickText('明天去图书馆还书但模拟失败');
  await clickParse();
  const quickFallbackText = await quickBody();
  const quickFallbackInputs = await quickInputs();
  const todoAfterFailure = await todosNow();
  await page.screenshot({ path: path.join(__dirname, 'todo-quick-fallback.png') });
  await page.evaluate(() => {
    const tabs = Array.from(document.querySelectorAll('.entry-tab'));
    const quick = tabs.find((el) => (el.innerText || '').indexOf('一句话') >= 0);
    if (quick) quick.click();
  });
  await nap(400);
  const rawRetained = await page.evaluate(() => {
    const el = document.querySelector('.body textarea');
    return el ? el.value : '';
  });

  // 5) 表单保存新待办：返回列表自动生成建议
  const modelBeforeForm = modelCalls.length;
  await page.evaluate(() => { location.hash = '#/pages/todo/edit'; });
  await page.reload({ waitUntil: 'networkidle0' });
  await nap(900);
  await clickContaining('.entry-tab', '表单');
  await nap(400);
  await setFormTitle('手写整理资料');
  await clickSave();
  await nap(600);
  const todoAfterForm = await todosNow();
  const formSaved = todoAfterForm[0] || {};
  await page.evaluate(() => { location.hash = '#/pages/todo/index'; });
  await page.reload({ waitUntil: 'networkidle0' });
  await nap(1700);
  const formAuto = await page.evaluate(() => {
    const cards = Array.from(document.querySelectorAll('.card'));
    const card = cards.find((c) => (((c.querySelector('.title') || {}).innerText || '').trim()) === '手写整理资料');
    return { found: !!card, ok: !!(card && card.querySelector('.sug-body .sug-line')), pending: !!(card && card.querySelector('.sug-pending')) };
  });
  const modelAfterForm = modelCalls.length;

  // 6) 自动生成失败：保留可点重试；点重试后成功
  await page.evaluate(() => { location.hash = '#/pages/todo/edit'; });
  await page.reload({ waitUntil: 'networkidle0' });
  await nap(900);
  await clickContaining('.entry-tab', '表单');
  await nap(400);
  await setFormTitle('模拟生成失败');
  await clickSave();
  await nap(2600);
  await page.evaluate(() => { location.hash = '#/pages/todo/index'; });
  await page.reload({ waitUntil: 'networkidle0' });
  await nap(1700);
  const failState = await page.evaluate(() => {
    const cards = Array.from(document.querySelectorAll('.card'));
    const card = cards.find((c) => (((c.querySelector('.title') || {}).innerText || '').trim()) === '模拟生成失败');
    let todo = null;
    try { todo = JSON.parse(localStorage.getItem('mmbox_todos_v1') || '[]')[0] || null; } catch (e) {}
    return {
      found: !!card,
      failedState: !!(todo && todo.suggestion && todo.suggestion.state === 'failed'),
      retryShown: !!(card && card.querySelector('.sug-fail .retry')),
      errorText: card && card.querySelector('.fail-text') ? card.querySelector('.fail-text').innerText.trim() : ''
    };
  });
  await page.screenshot({ path: path.join(__dirname, 'todo-auto-failed.png') });
  await page.evaluate(() => {
    const cards = Array.from(document.querySelectorAll('.card'));
    const card = cards.find((c) => (((c.querySelector('.title') || {}).innerText || '').trim()) === '模拟生成失败');
    const retry = card ? card.querySelector('.retry') : null;
    if (retry) retry.click();
  });
  await nap(1600);
  const retryState = await page.evaluate(() => {
    const cards = Array.from(document.querySelectorAll('.card'));
    const card = cards.find((c) => (((c.querySelector('.title') || {}).innerText || '').trim()) === '模拟生成失败');
    let todo = null;
    try { todo = JSON.parse(localStorage.getItem('mmbox_todos_v1') || '[]').find((t) => t.title === '模拟生成失败') || null; } catch (e) {}
    return { ok: !!(card && card.querySelector('.sug-body .sug-line')), state: todo && todo.suggestion ? todo.suggestion.state : '' };
  });

  const quickPages = {
    entryRendered: quickEntryText.indexOf('一句话') >= 0 && quickEntryText.indexOf('识别并创建') >= 0,
    directCreated: enteredEditHash.indexOf('pages/todo/edit') >= 0 && todoAfterCreate.length === todoBefore.length + 1 &&
      saved.title === '去图书馆还书' && savedDue === '2026-12-15 09:00' && saved.place === '图书馆' && saved.remind === 'notify' &&
      quickAfterCreateHash.indexOf('pages/todo/index') >= 0 && quickAfterCreateText.indexOf('去图书馆还书') >= 0,
    autoGeneratedAfterCreate: autoList.found && autoList.ok && !autoList.pending &&
      (autoList.text.indexOf('适合按原计划进行') >= 0 || autoList.text.indexOf('最关键的一步') >= 0) &&
      autoList.tagInSug && autoList.tagText === '日常' && autoList.tagAtBottomRight,
    autoGeneratedOnlyOnce: modelAfterAuto === modelBefore + 1 && modelAfterReload === modelAfterAuto,
    clarifyShown: quickClarifyText.indexOf('上午几点出发？') >= 0 && quickClarifyText.indexOf('需要你补一句') >= 0,
    clarifyNoCreate: todoAfterClarify.length === countAfterCreate,
    clarifyPrefilledForm: quickClarifyInputs[0] === '拿快递' && quickClarifyInputs[1] === '计算机学院楼 A 座' &&
      quickClarifyFormText.indexOf('2026-12-15') >= 0,
    rejectNoCreate: quickRejectText.indexOf('没听清') >= 0 && todoAfterReject.length === countAfterCreate,
    fallbackToForm: quickFallbackText.indexOf('这次没解析出来，先手动填一下') >= 0 &&
      quickFallbackText.indexOf('原话：明天去图书馆还书但模拟失败') >= 0,
    fallbackNoGuessedFields: quickFallbackInputs.every((v) => !v) && todoAfterFailure.length === countAfterCreate,
    formSaveAutoGenerated: formSaved.title === '手写整理资料' && formAuto.found && formAuto.ok && !formAuto.pending && modelAfterForm === modelBeforeForm + 1,
    failKeepsRetry: failState.found && failState.failedState && failState.retryShown && failState.errorText.length > 0,
    retrySucceeds: retryState.ok && retryState.state === 'ok',
    fallbackInputs: quickFallbackInputs,
    counts: {
      before: todoBefore.length,
      afterCreate: todoAfterCreate.length,
      afterClarify: todoAfterClarify.length,
      afterReject: todoAfterReject.length,
      afterFailure: todoAfterFailure.length,
      afterForm: todoAfterForm.length
    },
    autoFlow: {
      modelBefore,
      modelAfterAuto,
      modelAfterReload,
      modelBeforeForm,
      modelAfterForm,
      enteredEditHash,
      hashAfterCreate: quickAfterCreateHash,
      autoList
    },
    rawTextRetained: rawRetained === '明天去图书馆还书但模拟失败',
    parseCalls: parseCalls.length,
    refNowOk: parseCalls.every((c) => /\+08:00$/.test(String(c.reference_now || ''))),
    timezoneOk: parseCalls.every((c) => c.timezone === 'Asia/Shanghai'),
    lexiconSent: parseCalls.every((c) => !!c.lexicon_version) && parseCalls.some((c) => (c.lexicon_terms || []).indexOf('42栋') >= 0)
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
  // 失败降级用例会故意触发 502（解析失败）和 500（模型生成失败重试），浏览器控制台会记资源错误，属于预期
  const expectedErrors = errors.filter((e) => /502 \(Bad Gateway\)|500 \(Internal Server Error\)/.test(e));
  const unexpectedErrors = errors.filter((e) => !/502 \(Bad Gateway\)|500 \(Internal Server Error\)/.test(e));
  console.log(JSON.stringify({
    homeCard,
    leaks,
    authPages,
    lexPages,
    kbPages,
    todoLayout,
    quickLayout,
    editLayout,
    quickPages,
    errors: unexpectedErrors,
    expectedErrors
  }, null, 2));
})();
