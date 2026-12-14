/**
 * #14 App 端解析客户端联调
 * ------------------------------------------------------------------
 * 用 App 自己的 todo-parse-api 模块走真实的 uni.request 适配（Node 里换成 fetch），
 * 覆盖：纯函数、A/B 请求体、create/clarify/reject、失败退回文案、
 * 客户端一次重试、超时、网络不可达、响应 schema 校验与草稿映射。
 *   node test/todo-parse.test.mjs
 */

import http from 'node:http';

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
    if (o.data !== undefined && o.data !== null && init.method !== 'GET') init.body = JSON.stringify(o.data);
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

mem.set('mmbox_auth_v1', JSON.stringify({
  token: 'f'.repeat(64),
  user: { id: 7, phone: '13800001234', username: '解析猫' },
  savedAt: Date.now()
}));
mem.set('mmbox_lexicon_v1', JSON.stringify({
  ownerId: 7,
  lexicon: {
    version: 'lex-2026-12-14-01',
    source: 'user',
    updated_at: '2026-12-14T10:00:00+08:00',
    entries: [
      { id: 'lx_42', term: '42栋', meaning: '计算机学院楼', type: 'place', tags: ['campus'], version: 1 }
    ]
  },
  savedAt: Date.now()
}));

const parseApi = await import('../common/agent/parse/todo-parse-api.js');
const lexStore = await import('../common/store/lexicon-store.js');
const REF = '2026-12-14T12:00:00+08:00';

function successBody(inputText, parse, referenceNow) {
  return {
    schema_version: 'todo-parse-v0.1',
    input_text: inputText,
    timezone: 'Asia/Shanghai',
    reference_now: referenceNow || REF,
    parse
  };
}

function createParse(extra) {
  return Object.assign({
    item: { value: '去图书馆还书', status: 'ok', evidence: '去图书馆还书' },
    time: {
      status: 'ok', expression: '明天上午9点', date: '2026-12-15', time_start: '09:00', time_end: null,
      is_relative: true, need_clarification: false, clarification_question: null
    },
    location: { value: '图书馆', status: 'ok', source: 'user_text', evidence: '图书馆' },
    overall_action: 'create',
    confidence: 0.9,
    notes: null
  }, extra || {});
}

/* ---------- fake gateway ---------- */
let scenario = 'create';
let delayMs = 0;
let calls = 0;
const captured = [];
const gateway = http.createServer((req, res) => {
  if (req.method !== 'POST' || req.url !== '/v1/todo/parse') {
    res.writeHead(404, { 'Content-Type': 'application/json' });
    res.end('{"ok":false}');
    return;
  }
  const chunks = [];
  req.on('data', (c) => chunks.push(c));
  req.on('end', () => {
    calls += 1;
    let body = {};
    try {
      body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    } catch (e) {
      body = {};
    }
    captured.push(body);
    const send = (status, obj) => {
      res.writeHead(status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(obj));
    };
    const run = () => {
      if (scenario === 'retry503' && calls === 1) {
        return send(503, { ok: false, error: { code: 'MODEL_NOT_READY', message: '模型还没加载', retryable: true } });
      }
      if (scenario === 'input400') {
        return send(400, { ok: false, error: { code: 'INPUT_EMPTY', message: 'input_text 不能为空', retryable: false } });
      }
      if (scenario === 'badshape') {
        return send(200, { schema_version: 'todo-parse-v0.1', input_text: body.input_text, timezone: 'Asia/Shanghai', reference_now: body.reference_now });
      }
      if (scenario === 'clarify') {
        return send(200, successBody(body.input_text, createParse({
          time: {
            status: 'ambiguous', expression: '明天上午', date: '2026-12-15', time_start: null, time_end: null,
            is_relative: true, need_clarification: true, clarification_question: '上午几点出发？'
          },
          overall_action: 'clarify',
          confidence: 0.8
        }), body.reference_now));
      }
      if (scenario === 'reject') {
        return send(200, successBody(body.input_text, createParse({
          item: { value: null, status: 'unrecognized', evidence: null },
          time: { status: 'missing', expression: null, date: null, time_start: null, time_end: null, is_relative: false, need_clarification: false, clarification_question: null },
          location: { value: null, status: 'missing', source: 'unknown', evidence: null },
          overall_action: 'reject', confidence: 0, notes: 'not_a_todo'
        }), body.reference_now));
      }
      if (scenario === 'lexicon') {
        const hasLex = body.lexicon && body.lexicon.entries && body.lexicon.entries.length;
        return send(200, successBody(body.input_text, createParse({
          location: hasLex
            ? { value: '计算机学院楼', status: 'ok', source: 'lexicon', evidence: '42栋' }
            : { value: '42栋', status: 'ok', source: 'user_text', evidence: '42栋' }
        }), body.reference_now));
      }
      return send(200, successBody(body.input_text, createParse(), body.reference_now));
    };
    if (delayMs) setTimeout(run, delayMs);
    else run();
  });
});
await new Promise((r) => gateway.listen(0, '127.0.0.1', r));
const BASE = 'http://127.0.0.1:' + gateway.address().port;

try {
  /* ---------- 1. 纯函数 ---------- */
  console.log('[1] 纯函数');
  check('toShanghaiIso 跨日按 +08:00', parseApi.toShanghaiIso(new Date('2026-12-14T18:30:00Z')) === '2026-12-15T02:30:00+08:00');
  check('toShanghaiIso 同日按 +08:00', parseApi.toShanghaiIso(new Date('2026-12-14T04:00:00Z')) === '2026-12-14T12:00:00+08:00');
  check('已是 +08:00 的串原样保留', parseApi.toShanghaiIso(REF) === REF);
  check('空输入被拦下', (() => {
    const r = parseApi.validateInput('   ');
    return !r.ok && r.errorCode === 'INPUT_EMPTY';
  })());
  check('超过 500 字被拦下', (() => {
    const r = parseApi.validateInput('字'.repeat(501));
    return !r.ok && r.errorCode === 'INPUT_TOO_LONG';
  })());
  check('正常输入通过', parseApi.validateInput('明天去图书馆').ok);

  const reqBody = parseApi.buildRequest({ inputText: ' 明天早八去图书馆 ', referenceNow: new Date('2026-12-14T04:00:00Z'), lexicon: null, requestId: 'req-x' });
  check('请求字段严格对齐契约', reqBody.schema_version === 'todo-parse-v0.1' && reqBody.timezone === 'Asia/Shanghai' && reqBody.reference_now === REF && reqBody.lexicon === null && reqBody.request_id === 'req-x');
  check('input_text 原样保留空白', reqBody.input_text === ' 明天早八去图书馆 ');
  check('request_id 自动生成且不超 64 字符', (() => {
    const r = parseApi.buildRequest({ inputText: '明天去图书馆', referenceNow: REF });
    return typeof r.request_id === 'string' && r.request_id.length >= 1 && r.request_id.length <= 64;
  })());

  const goodResp = successBody('明天上午9点去图书馆还书', createParse());
  check('正常响应通过校验', parseApi.validateParseResponse(goodResp).ok);
  check('缺 parse 被拒', !parseApi.validateParseResponse({ schema_version: 'todo-parse-v0.1', input_text: 'x', timezone: 'Asia/Shanghai', reference_now: REF }).ok);
  check('clarify 缺问题被拒', !parseApi.validateParseResponse(successBody('x', createParse({
    time: { status: 'ambiguous', expression: '上午', date: null, time_start: null, time_end: null, is_relative: true, need_clarification: true, clarification_question: null },
    overall_action: 'clarify'
  }))).ok);
  check('create 却带澄清问题被拒', !parseApi.validateParseResponse(successBody('x', createParse({
    time: { status: 'ok', expression: '明天', date: '2026-12-15', time_start: null, time_end: null, is_relative: true, need_clarification: true, clarification_question: '几点？' }
  }))).ok);
  check('日期格式错误被拒', !parseApi.validateParseResponse(successBody('x', createParse({
    time: { status: 'ok', expression: '明天', date: '2026/12/15', time_start: null, time_end: null, is_relative: true, need_clarification: false, clarification_question: null }
  }))).ok);
  check('gps_candidate 被拒', !parseApi.validateParseResponse(successBody('x', createParse({
    location: { value: '图书馆', status: 'ok', source: 'gps_candidate', evidence: '图书馆' }
  }))).ok);

  const draft = parseApi.mapParseToDraft(goodResp);
  check('create 草稿预填事项/日期/时间/地点', draft.title === '去图书馆还书' && draft.dueDate === '2026-12-15' && draft.dueTime === '09:00' && draft.place === '图书馆');
  const dateOnly = parseApi.mapParseToDraft(successBody('明天去银行', createParse({
    item: { value: '去银行', status: 'ok', evidence: '去银行' },
    time: { status: 'ok', expression: '明天', date: '2026-12-15', time_start: null, time_end: null, is_relative: true, need_clarification: false, clarification_question: null },
    location: { value: null, status: 'missing', source: 'unknown', evidence: null }
  })));
  check('只有日期时不编造钟点', dateOnly.dueDate === '2026-12-15' && dateOnly.dueTime === '');
  const clarifyDraft = parseApi.mapParseToDraft(successBody('明天上午去42栋拿快递', createParse({
    item: { value: '拿快递', status: 'ok', evidence: '拿快递' },
    time: { status: 'ambiguous', expression: '明天上午', date: '2026-12-15', time_start: null, time_end: null, is_relative: true, need_clarification: true, clarification_question: '上午几点？' },
    location: { value: '42栋', status: 'ok', source: 'user_text', evidence: '42栋' },
    overall_action: 'clarify'
  })));
  check('clarify 也预填已识别字段', clarifyDraft.title === '拿快递' && clarifyDraft.dueDate === '2026-12-15' && clarifyDraft.dueTime === '' && clarifyDraft.place === '42栋');
  const rejected = parseApi.mapParseToDraft(successBody('😀😀', createParse({
    item: { value: null, status: 'unrecognized', evidence: null },
    time: { status: 'missing', expression: null, date: null, time_start: null, time_end: null, is_relative: false, need_clarification: false, clarification_question: null },
    location: { value: null, status: 'missing', source: 'unknown', evidence: null },
    overall_action: 'reject', confidence: 0, notes: 'not_a_todo'
  })));
  check('reject 不产生预填字段', !rejected.title && !rejected.dueDate && !rejected.place);
  check('错误文案覆盖失败降级', parseApi.errorText('MODEL_BAD_OUTPUT') === parseApi.fallbackText());
  check('未知错误码也有兜底文案', typeof parseApi.errorText('WHATEVER') === 'string' && parseApi.errorText('WHATEVER').length > 0);

  /* ---------- 2. 客户端 A/B 与决策 ---------- */
  console.log('\n[2] 客户端请求与决策');
  scenario = 'create';
  const aRes = await parseApi.parseTodo(BASE, { inputText: '明天上午9点去图书馆还书', referenceNow: REF, lexicon: null });
  check('A 组 create 成功', aRes.ok && aRes.data.parse.overall_action === 'create' && aRes.attempts === 1);
  const lastA = captured[captured.length - 1];
  check('A 组请求 lexicon=null', lastA.lexicon === null);
  check('请求 reference_now/timezone/schema 正确', lastA.reference_now === REF && lastA.timezone === 'Asia/Shanghai' && lastA.schema_version === 'todo-parse-v0.1');

  lexStore.bindOwner();
  const snapshot = lexStore.snapshotForParse();
  check('snapshotForParse 返回词库快照', !!snapshot && snapshot.version === 'lex-2026-12-14-01' && snapshot.entries[0].term === '42栋');
  scenario = 'lexicon';
  const bRes = await parseApi.parseTodo(BASE, { inputText: '明天上午去42栋拿快递', referenceNow: REF, lexicon: snapshot });
  const lastB = captured[captured.length - 1];
  check('B 组请求携带快照', !!lastB.lexicon && lastB.lexicon.version === 'lex-2026-12-14-01' && lastB.lexicon.entries[0].meaning === '计算机学院楼');
  check('B 组地点映射结果', bRes.ok && bRes.data.parse.location.source === 'lexicon' && bRes.data.parse.location.value === '计算机学院楼');

  scenario = 'clarify';
  const clarifyRes = await parseApi.parseTodo(BASE, { inputText: '明天上午去42栋拿快递', referenceNow: REF, lexicon: null });
  check('clarify 结果透传一个问题', clarifyRes.ok && clarifyRes.data.parse.overall_action === 'clarify' && clarifyRes.data.parse.time.clarification_question === '上午几点出发？');

  scenario = 'reject';
  const rejectRes = await parseApi.parseTodo(BASE, { inputText: '😀😀', referenceNow: REF, lexicon: null });
  check('reject 结果正常返回，不当作错误', rejectRes.ok && rejectRes.data.parse.overall_action === 'reject');

  const emptyRes = await parseApi.parseTodo(BASE, { inputText: '   ', referenceNow: REF });
  check('本地空输入不发请求', !emptyRes.ok && emptyRes.errorCode === 'INPUT_EMPTY' && emptyRes.attempts === 0);

  const noBase = await parseApi.parseTodo('', { inputText: '明天去图书馆', referenceNow: REF });
  check('没有网关地址给出可操作提示', !noBase.ok && noBase.errorCode === 'NO_GATEWAY' && noBase.error.indexOf('连接设置') >= 0);

  /* ---------- 3. 重试、超时、错误 ---------- */
  console.log('\n[3] 重试与错误');
  scenario = 'retry503';
  calls = 0;
  const retryRes = await parseApi.parseTodo(BASE, { inputText: '明天上午9点去图书馆还书', referenceNow: REF });
  check('503 自动重试一次后成功', retryRes.ok && retryRes.attempts === 2 && calls === 2);

  scenario = 'input400';
  calls = 0;
  const badInputRes = await parseApi.parseTodo(BASE, { inputText: '明天去图书馆', referenceNow: REF });
  check('400 参数错误不重试', !badInputRes.ok && badInputRes.errorCode === 'INPUT_EMPTY' && calls === 1);

  scenario = 'badshape';
  calls = 0;
  const shapeRes = await parseApi.parseTodo(BASE, { inputText: '明天去图书馆', referenceNow: REF });
  check('响应不合 schema → BAD_RESPONSE 并提示退回手填', !shapeRes.ok && shapeRes.errorCode === 'BAD_RESPONSE' && shapeRes.error.indexOf('手动填写') >= 0);

  scenario = 'create';
  delayMs = 400;
  calls = 0;
  const timeoutRes = await parseApi.parseTodo(BASE, { inputText: '明天去图书馆', referenceNow: REF, timeoutMs: 100 });
  delayMs = 0;
  check('客户端超时 → TIMEOUT，不重试', !timeoutRes.ok && timeoutRes.errorCode === 'TIMEOUT' && calls === 1);

  const netRes = await parseApi.parseTodo('http://127.0.0.1:9', { inputText: '明天去图书馆', referenceNow: REF, timeoutMs: 800 });
  check('网关不可达 → NETWORK，不假装成功', !netRes.ok && netRes.errorCode === 'NETWORK' && netRes.error.indexOf('连不上') >= 0);

  console.log('\n===== PASS ' + pass + '  FAIL ' + fail + ' =====');
} finally {
  gateway.close();
}

process.exit(fail ? 1 : 0);
