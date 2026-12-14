/**
 * #14 一句话待办解析服务测试
 * ------------------------------------------------------------------
 * 1) 纯服务层：请求校验、词库快照校验、提示词 A/B、schema 归一、重试与错误码；
 * 2) HTTP 层：起临时网关（端口 7807）+ 本地 mock 模型，验证 /v1/todo/parse 路由、
 *    成功响应严格对齐冻结 schema、错误码与 HTTP 状态；
 * 3) 冻结 schema 副本与 Shared/sanmao-issue14-prep/schema-v0.1.json 一致（存在才比较）。
 *   node tools/todo-parse.test.mjs
 */

import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  createTodoParser,
  validateParseRequest,
  validateResponseShape,
  normalizeParse,
  stripReminderTail,
  buildSystemPrompt,
  FROZEN_SCHEMA,
  MODEL_SCHEMA,
  PARSE_PROMPT_VERSION
} from './todo-parse.mjs';
import { extractTime } from './todo-parse-time.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const PORT = 7807;
const BASE = 'http://127.0.0.1:' + PORT;
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'mmbox-parse-'));
// 外部共享目录通过 OPENBOT_SHARED 指定；未设置时用仓库内副本
const SHARED_SCHEMA = process.env.OPENBOT_SHARED
  ? process.env.OPENBOT_SHARED + '/sanmao-issue14-prep/schema-v0.1.json'
  : 'tools/schemas/todo-parse-v0.1.json';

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

const REF = '2026-12-14T12:00:00+08:00';

function reqBody(extra) {
  return Object.assign({
    schema_version: 'todo-parse-v0.1',
    request_id: 'req-test-001',
    input_text: '明天上午9点去图书馆还书',
    reference_now: REF,
    timezone: 'Asia/Shanghai',
    lexicon: null
  }, extra || {});
}

function goodModel(parse, top) {
  return JSON.stringify(Object.assign({
    schema_version: 'todo-parse-v0.1',
    input_text: '明天上午9点去图书馆还书',
    timezone: 'Asia/Shanghai',
    reference_now: REF,
    parse
  }, top || {}));
}

function modelParse(extra) {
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

function makeFakeModel(responses) {
  const calls = [];
  const postJSON = async (url, body) => {
    calls.push({ url, body: JSON.parse(JSON.stringify(body)) });
    const next = responses.length > 1 ? responses.shift() : responses[0];
    if (next && next.throw) {
      const err = new Error(next.message || 'model error');
      err.name = next.name || 'Error';
      err.status = next.status;
      throw err;
    }
    return { choices: [{ message: { role: 'assistant', content: next.content } }] };
  };
  return { postJSON, calls };
}

async function run(parser, body) {
  const r = await parser.parse(body);
  return r;
}

/* ------------------------------------------------------------------ */
async function main() {
  console.log('[1] 冻结 schema 副本');
  check('仓库内 schema 文件存在', !!FROZEN_SCHEMA && FROZEN_SCHEMA.$id === 'sanmao.todo.parse.v0.1');
  if (fs.existsSync(SHARED_SCHEMA)) {
    const shared = JSON.parse(fs.readFileSync(SHARED_SCHEMA, 'utf-8').replace(/^\uFEFF/, ''));
    check('仓库 schema 与 Shared 冻结版完全一致', JSON.stringify(shared) === JSON.stringify(FROZEN_SCHEMA));
  } else {
    console.log('SKIP  Shared schema 不存在，跳过一致性比较');
  }
  check('模型 response_format schema 要求 parse 全字段', JSON.stringify(MODEL_SCHEMA.schema.properties.parse.required) === JSON.stringify(['item', 'time', 'location', 'overall_action', 'confidence', 'notes']));
  check('模型 schema 不含 $schema/$id（避免上游语法拒绝）', MODEL_SCHEMA.schema.$schema === undefined && MODEL_SCHEMA.schema.$id === undefined);

  console.log('\n[2] 请求校验');
  const cases = [
    [{ input_text: '  ', reference_now: REF, timezone: 'Asia/Shanghai' }, 'INPUT_EMPTY', 400],
    [{ input_text: 'a'.repeat(501), reference_now: REF, timezone: 'Asia/Shanghai' }, 'INPUT_TOO_LONG', 400],
    [{ input_text: '明天去图书馆', reference_now: '2026-12-14T12:00:00', timezone: 'Asia/Shanghai' }, 'BAD_REFERENCE_NOW', 400],
    [{ input_text: '明天去图书馆', reference_now: '2026-12-14T12:00:00+09:00', timezone: 'Asia/Shanghai' }, 'BAD_REFERENCE_NOW', 400],
    [{ input_text: '明天去图书馆', reference_now: REF, timezone: 'UTC' }, 'UNSUPPORTED_TIMEZONE', 400],
    [{ schema_version: 'todo-parse-v0.2', input_text: '明天去图书馆', reference_now: REF, timezone: 'Asia/Shanghai' }, 'UNSUPPORTED_SCHEMA', 422],
    [{ request_id: 'x'.repeat(65), input_text: '明天去图书馆', reference_now: REF, timezone: 'Asia/Shanghai' }, 'BAD_REQUEST', 400],
    [{ input_text: 42, reference_now: REF, timezone: 'Asia/Shanghai' }, 'BAD_REQUEST', 400]
  ];
  for (const [body, code, status] of cases) {
    const r = validateParseRequest(body);
    check('请求拒绝 ' + code, !r.ok && r.result.status === status && r.result.body.error.code === code && r.result.body.ok === false, r.result);
  }
  const emptyBlank = validateParseRequest({ input_text: '   ', reference_now: REF, timezone: 'Asia/Shanghai' });
  check('全角/空白输入按空处理', !emptyBlank.ok && emptyBlank.result.body.error.code === 'INPUT_EMPTY');
  const okReq = validateParseRequest(reqBody({ lexicon: undefined }));
  check('最小合法请求通过', okReq.ok && okReq.value.lexicon === null);
  check('省略 schema_version 按 v0.1 处理', validateParseRequest({ input_text: '明天交作业', reference_now: REF, timezone: 'Asia/Shanghai' }).ok);
  check('reference_now 解析日期/时刻', okReq.value.ref.date === '2026-12-14' && okReq.value.ref.time === '12:00');

  console.log('\n[3] 词库快照校验');
  const lexBase = {
    version: 'lex-2026-12-14-01', source: 'user', updated_at: '2026-12-14T10:00:00+08:00',
    entries: [
      { id: 'lx_42', term: ' 42栋 ', meaning: '计算机学院楼', type: 'place', tags: ['campus', 'building'], version: 3 },
      { term: '早八', meaning: '08:00', type: 'time_alias', version: 1 }
    ]
  };
  const lexOk = validateParseRequest(reqBody({ lexicon: lexBase }));
  check('合法词库通过并去首尾空格', lexOk.ok && lexOk.value.lexicon.entries[0].term === '42栋');
  check('time_alias 含义校验生效', validateParseRequest(reqBody({
    lexicon: Object.assign({}, lexBase, { entries: [{ term: '早八', meaning: '早晨八点', type: 'time_alias', version: 1 }] })
  })).result.body.error.code === 'LEXICON_INVALID');
  check('词库重复 term（trim 后）被拒', validateParseRequest(reqBody({
    lexicon: Object.assign({}, lexBase, { entries: [{ term: '42栋', meaning: 'a', type: 'place', version: 1 }, { term: '42栋 ', meaning: 'b', type: 'place', version: 1 }] })
  })).result.body.error.code === 'LEXICON_DUPLICATE_TERM');
  check('词库来源枚举被校验', validateParseRequest(reqBody({
    lexicon: Object.assign({}, lexBase, { source: 'imported' })
  })).result.body.error.code === 'LEXICON_INVALID');
  check('词库 updated_at 必须是 +08:00', validateParseRequest(reqBody({
    lexicon: Object.assign({}, lexBase, { updated_at: '2026-12-14T10:00:00Z' })
  })).result.body.error.code === 'LEXICON_INVALID');
  check('超过 500 条返回 LEXICON_TOO_LARGE', validateParseRequest(reqBody({
    lexicon: Object.assign({}, lexBase, { entries: Array.from({ length: 501 }, (_, i) => ({ term: '词' + i, meaning: 'x', type: 'other', version: 1 })) })
  })).result.body.error.code === 'LEXICON_TOO_LARGE');
  const bigMeaning = '字'.repeat(80);
  const hugeEntries = Array.from({ length: 480 }, (_, i) => ({ term: '词' + i, meaning: bigMeaning, type: 'other', tags: ['a', 'b', 'c', 'd', 'e'], version: 1 }));
  check('超过 64KB 返回 LEXICON_TOO_LARGE', validateParseRequest(reqBody({
    lexicon: Object.assign({}, lexBase, { entries: hugeEntries })
  })).result.body.error.code === 'LEXICON_TOO_LARGE');
  check('空词库等价于无词典', validateParseRequest(reqBody({ lexicon: { ...lexBase, entries: [] } })).ok);
  check('lexicon=null 合法', validateParseRequest(reqBody({ lexicon: null })).ok);

  console.log('\n[4] 提示词 A/B 与时间抽取');
  const promptA = buildSystemPrompt({ referenceNow: REF, timezone: 'Asia/Shanghai', lexicon: null });
  const promptB = buildSystemPrompt({ referenceNow: REF, timezone: 'Asia/Shanghai', lexicon: lexOk.value.lexicon });
  check('提示词包含基准时间与 Asia/Shanghai', promptA.indexOf(REF) >= 0 && promptA.indexOf('Asia/Shanghai') >= 0);
  check('提示词包含日期参照表', promptA.indexOf('2026-12-15（周二）') >= 0);
  check('A 组不含用户词库块', promptA.indexOf('本次请求携带的用户词库') < 0);
  check('B 组包含词库版本与词条渲染', promptB.indexOf('lex-2026-12-14-01') >= 0 && promptB.indexOf('42栋 => 计算机学院楼 [place] tags: campus,building') >= 0);
  check('B 组包含词库使用规则', promptB.indexOf('不得据此虚构') >= 0 && promptB.indexOf('location.source') >= 0);
  check('提示词约束表面/容器不当地点', promptA.indexOf('物品所在的表面、部位或容器') >= 0 && promptA.indexOf('桌面') >= 0 && promptA.indexOf('包里') >= 0);
  check('提示词约束指示性地点标歧义', promptA.indexOf('指示性/需依赖语境或词库') >= 0 && promptA.indexOf('老地方') >= 0 && promptA.indexOf('那里') >= 0);
  check('提示词版本固定', PARSE_PROMPT_VERSION === 'todo-parse-prompt-v0.1');

  const dtCases = [
    ['明天上午9点去图书馆还书', 'date', '2026-12-15', '09:00', true],
    ['2026-12-20 14:30 去医院取报告', 'date', '2026-12-20', '14:30', false],
    ['下周一14:00去实训楼上课', 'date', '2026-12-21', '14:00', true],
    ['大后天去车站取票', 'date', '2026-12-17', null, true],
    ['明个早上去跑个步', 'date', '2026-12-15', null, true],
    ['早上去跑步', 'period', null, null, false],
    ['今晚早点睡觉', 'date', '2026-12-14', null, true],
    ['明天早上8点到9点去跑步', 'date', '2026-12-15', '08:00', true],
    ['下午3点或5点开会', 'time_only', null, null, false],
    ['周三或周四去看牙', 'vague_date', null, null, true],
    ['周末去爬山', 'vague_date', null, null, true],
    ['去图书馆还书', 'none', null, null, false],
    ['明天要早起，早八', 'date', '2026-12-15', '08:00', true],
    ['明天要早起，早上八点', 'date', '2026-12-15', '08:00', true],
    ['明天上午八点开会', 'date', '2026-12-15', '08:00', true],
    ['明天早八点去图书馆', 'date', '2026-12-15', '08:00', true],
    ['明天下午两点去图书馆', 'date', '2026-12-15', '14:00', true],
    ['明天下午一点开会', 'date', '2026-12-15', '13:00', true],
    ['明天晚上八点跑步', 'date', '2026-12-15', '20:00', true],
    ['明天晚上八点半跑步', 'date', '2026-12-15', '20:30', true],
    ['明天八点半出门', 'date', '2026-12-15', '08:30', true],
    ['明天八点十五分出门', 'date', '2026-12-15', '08:15', true],
    ['明天八点零五分开门', 'date', '2026-12-15', '08:05', true],
    ['明天十点开会', 'date', '2026-12-15', '10:00', true],
    ['明天十一点开会', 'date', '2026-12-15', '11:00', true],
    ['明天十二点吃饭', 'date', '2026-12-15', '12:00', true],
    ['明天零点睡觉', 'date', '2026-12-15', '00:00', true],
    ['明天二十三点睡觉', 'date', '2026-12-15', '23:00', true],
    ['快一点去图书馆', 'none', null, null, false],
    ['明天早一点出门', 'date', '2026-12-15', null, true]
  ];
  for (const [input, kind, date, start, rel] of dtCases) {
    const d = extractTime(input, '2026-12-14', '12:00');
    check('时间抽取：' + input, d.kind === kind && d.date === date && d.start === start && d.isRelative === rel, d);
  }
  const range = extractTime('明天早上8点到9点去跑步', '2026-12-14', '12:00');
  check('时间段解析出 end', range.end === '09:00');
  const cnRange = extractTime('明天早上八点到九点半去跑步', '2026-12-14', '12:00');
  check('中文数字时间段解析 08:00–09:30', cnRange.date === '2026-12-15' && cnRange.start === '08:00' && cnRange.end === '09:30', cnRange);
  const cnAmb = extractTime('明天下午两点或三点开会', '2026-12-14', '12:00');
  check('中文数字并列候选仍按歧义不猜', cnAmb.clockAmbiguous === true && cnAmb.start === null, cnAmb);
  const past = extractTime('今天9点开会', '2026-12-14', '12:00');
  check('今天已过时刻标记 pastToday', past.pastToday === true && past.date === '2026-12-14');

  console.log('\n[5] 事项提醒语清洗');
  const stripCases = [
    ['去图书馆还书，提前半小时提醒我', '去图书馆还书'],
    ['去医院复诊，记得提醒', '去医院复诊'],
    ['到校门口集合，别忘了叫我', '到校门口集合'],
    ['在食堂吃饭，记得通知', '在食堂吃饭'],
    ['去车站，闹钟提醒我', '去车站'],
    ['找老师，提醒同学交作业', '找老师，提醒同学交作业'],
    ['在群里发通知', '在群里发通知']
  ];
  for (const [input, want] of stripCases) {
    check('提醒语清洗：' + input, stripReminderTail(input) === want, stripReminderTail(input));
  }

  console.log('\n[6] 归一：create / clarify / reject / 词库映射');
  const goodCreate = await run(createTodoParser({ postJSON: makeFakeModel([{ content: goodModel(modelParse()) }]).postJSON, retryDelayMs: 0 }), reqBody());
  check('create 成功 HTTP 200', goodCreate.status === 200 && goodCreate.body.parse.overall_action === 'create');
  check('create 响应通过冻结 schema 校验', validateResponseShape(goodCreate.body).ok, validateResponseShape(goodCreate.body).errors);
  check('顶层回显由服务端写死', goodCreate.body.input_text === '明天上午9点去图书馆还书' && goodCreate.body.reference_now === REF);
  check('create 日期/时刻与契约一致', goodCreate.body.parse.time.date === '2026-12-15' && goodCreate.body.parse.time.time_start === '09:00');
  check('create need_clarification=false 且问题 null', goodCreate.body.parse.time.need_clarification === false && goodCreate.body.parse.time.clarification_question === null);

  const clarifyModel = modelParse({
    time: { status: 'ambiguous', expression: '明天上午', date: '2026-12-15', time_start: null, time_end: null, is_relative: true, need_clarification: true, clarification_question: '上午几点出发？' },
    overall_action: 'clarify',
    confidence: 0.8
  });
  const fakeClarify = makeFakeModel([{ content: goodModel(clarifyModel, { input_text: '明天上午去42栋拿快递' }) }]);
  const clarifyRes = await run(createTodoParser({ postJSON: fakeClarify.postJSON, retryDelayMs: 0 }), reqBody({ input_text: '明天上午去42栋拿快递', request_id: 'req-c-1' }));
  check('clarify 一次只带一个问题', clarifyRes.body.parse.overall_action === 'clarify' && clarifyRes.body.parse.time.need_clarification === true && clarifyRes.body.parse.time.clarification_question === '上午几点出发？');
  check('clarify 保持日期 2026-12-15', clarifyRes.body.parse.time.date === '2026-12-15');

  const fakeReject = makeFakeModel([{ content: goodModel(modelParse({
    item: { value: null, status: 'unrecognized', evidence: null },
    time: { status: 'missing', expression: null, date: null, time_start: null, time_end: null, is_relative: false, need_clarification: false, clarification_question: null },
    location: { value: null, status: 'missing', source: 'unknown', evidence: null },
    overall_action: 'reject', confidence: 0.1, notes: 'not_a_todo'
  }), { input_text: '😀😀' }) }]);
  const rejectRes = await run(createTodoParser({ postJSON: fakeReject.postJSON, retryDelayMs: 0 }), reqBody({ input_text: '😀😀', request_id: 'req-j-1' }));
  check('reject 响应规范化', rejectRes.body.parse.overall_action === 'reject' && rejectRes.body.parse.item.status === 'unrecognized' && rejectRes.body.parse.item.value === null && rejectRes.body.parse.confidence === 0);
  check('reject 问题与 need_clarification 清空', rejectRes.body.parse.time.need_clarification === false && rejectRes.body.parse.time.clarification_question === null);

  const fakeB = makeFakeModel([{ content: goodModel(modelParse({
    time: { status: 'ambiguous', expression: '明天上午', date: '2026-12-15', time_start: null, time_end: null, is_relative: true, need_clarification: true, clarification_question: '上午几点？' },
    location: { value: '42栋', status: 'ok', source: 'user_text', evidence: '42栋' },
    overall_action: 'clarify'
  }), { input_text: '明天上午去42栋拿快递' }) }]);
  const bRes = await run(createTodoParser({ postJSON: fakeB.postJSON, retryDelayMs: 0 }), reqBody({ input_text: '明天上午去42栋拿快递', request_id: 'req-b-1', lexicon: lexOk.value.lexicon }));
  check('B 组地点按快照映射成 meaning', bRes.body.parse.location.value === '计算机学院楼' && bRes.body.parse.location.source === 'lexicon' && bRes.body.parse.location.evidence === '42栋');
  check('B 组请求系统提示词包含词库', fakeB.calls[0].body.messages[0].content.indexOf('42栋 => 计算机学院楼') >= 0);
  check('A/B 用户消息一致（只改 lexicon）', fakeB.calls[0].body.messages[1].content === '用户原话：明天上午去42栋拿快递');

  const fakeAlias = makeFakeModel([{ content: goodModel(modelParse({
    item: { value: '去图书馆', status: 'ok', evidence: '去图书馆' },
    time: { status: 'ok', expression: '明天早八', date: '2026-12-15', time_start: '08:00', time_end: null, is_relative: true, need_clarification: false, clarification_question: null },
    location: { value: '图书馆', status: 'ok', source: 'user_text', evidence: '图书馆' }
  }), { input_text: '明天早八去图书馆' }) }]);
  const aliasRes = await run(createTodoParser({ postJSON: fakeAlias.postJSON, retryDelayMs: 0 }), reqBody({ input_text: '明天早八去图书馆', request_id: 'req-b-2', lexicon: lexOk.value.lexicon }));
  check('time_alias 词条命中后 time_start=08:00', aliasRes.body.parse.time.time_start === '08:00' && aliasRes.body.parse.time.status === 'ok');

  const fakePeriodPromote = makeFakeModel([{ content: goodModel(modelParse({
    time: { status: 'ok', expression: '明天上午', date: '2026-12-15', time_start: null, time_end: null, is_relative: true, need_clarification: false, clarification_question: null }
  }), { input_text: '明天上午去42栋拿快递' }) }]);
  const promoted = await run(createTodoParser({ postJSON: fakePeriodPromote.postJSON, retryDelayMs: 0 }), reqBody({ input_text: '明天上午去42栋拿快递', request_id: 'req-p-1' }));
  check('模型漏判模糊时段时提升为 clarify', promoted.body.parse.overall_action === 'clarify' && promoted.body.parse.time.status === 'ambiguous' && !!promoted.body.parse.time.clarification_question);

  // 真机反馈：已说出“早八/早上八点”等确定钟点，即使模型反问几点也必须 create 且时间正确
  const definiteTimeCases = [
    ['明天要早起，早八', '08:00', '明天早八', '早起'],
    ['明天要早起，早上八点', '08:00', '明天早上八点', '早起'],
    ['明天下午两点去图书馆', '14:00', '明天下午两点', '去图书馆'],
    ['明天晚上八点半跑步', '20:30', '明天晚上八点半', '跑步']
  ];
  for (const [input, wantStart, wantExpr, itemValue] of definiteTimeCases) {
    const undecidedModel = modelParse({
      item: { value: itemValue, status: 'ok', evidence: itemValue },
      time: { status: 'ambiguous', expression: null, date: '2026-12-15', time_start: null, time_end: null, is_relative: true, need_clarification: true, clarification_question: '是早上8:00吗？' },
      location: { value: null, status: 'missing', source: 'unknown', evidence: null },
      overall_action: 'clarify',
      confidence: 0.7
    });
    const defRes = await run(
      createTodoParser({ postJSON: makeFakeModel([{ content: goodModel(undecidedModel, { input_text: input }) }]).postJSON, retryDelayMs: 0 }),
      reqBody({ input_text: input, request_id: 'req-def-' + wantStart })
    );
    const p = defRes.body.parse;
    check('确定钟点不再反问：' + input, defRes.status === 200 && p.overall_action === 'create' && p.time.status === 'ok' && p.time.date === '2026-12-15' && p.time.time_start === wantStart && p.time.time_end === null && p.time.expression === wantExpr && p.time.need_clarification === false && p.time.clarification_question === null, p);
    check('确定钟点响应仍通过 schema：' + input, validateResponseShape(defRes.body).ok, validateResponseShape(defRes.body).errors);
  }

  const fakeNoTime = makeFakeModel([{ content: goodModel(modelParse({
    time: { status: 'ok', expression: null, date: '2026-12-14', time_start: null, time_end: null, is_relative: true, need_clarification: false, clarification_question: null },
    location: { value: '图书馆', status: 'ok', source: 'user_text', evidence: '图书馆' }
  }), { input_text: '去图书馆还书' }) }]);
  const noTime = await run(createTodoParser({ postJSON: fakeNoTime.postJSON, retryDelayMs: 0 }), reqBody({ input_text: '去图书馆还书', request_id: 'req-d-1' }));
  check('无时间仍按契约 create，且不臆造日期', noTime.body.parse.overall_action === 'create' && noTime.body.parse.time.status === 'missing' && noTime.body.parse.time.date === null);

  console.log('\n[6b] 地点语义：表面/容器不当地点，指示性地点标歧义');

  async function parseOne(inputText, locValue, extra) {
    const opts = extra || {};
    const loc = {
      value: locValue,
      status: opts.status || 'ok',
      source: opts.source || 'user_text',
      evidence: opts.evidence === undefined ? locValue : opts.evidence
    };
    const itemValue = opts.itemValue === undefined ? inputText.replace(/^[去在到]\s*/, '') || inputText : opts.itemValue;
    const model = modelParse({
      item: { value: itemValue, status: 'ok', evidence: itemValue },
      time: { status: 'missing', expression: null, date: null, time_start: null, time_end: null, is_relative: false, need_clarification: false, clarification_question: null },
      location: loc,
      overall_action: opts.action || 'create',
      confidence: 0.9,
      notes: null
    });
    const fake = makeFakeModel([{ content: goodModel(model, { input_text: inputText }) }]);
    return run(createTodoParser({ postJSON: fake.postJSON, retryDelayMs: 0 }), reqBody({
      input_text: inputText,
      request_id: 'req-loc-' + Math.random().toString(36).slice(2, 8),
      lexicon: opts.lexicon || null
    }));
  }

  // D09 + 通用表面/部位/容器表达：模型误抽为 ok 地点，代码必须清成 missing
  const surfaceCases = [
    ['整理桌面文件', '桌面'],
    ['整理桌上文件', '桌上'],
    ['在包里找钥匙', '包里'],
    ['清理抽屉里杂物', '抽屉里'],
    ['翻口袋里找零钱', '口袋里'],
    ['手里拿好证件', '手里'],
    ['把文件放到书架上', '书架上']
  ];
  for (const [input, loc] of surfaceCases) {
    const r = await parseOne(input, loc);
    const p = r.body && r.body.parse;
    check('表面/容器不当地点：' + input + ' -> location missing/create',
      r.status === 200 && p.overall_action === 'create' && p.time.need_clarification === false &&
      p.time.clarification_question === null && p.location.status === 'missing' &&
      p.location.value === null && p.location.source === 'unknown' && p.location.evidence === null &&
      validateResponseShape(r.body).ok, p);
  }

  // 真地点不能被误伤（D/E 已通过样本的代表）
  const realPlaceCases = [
    ['去图书馆还书', '图书馆'],
    ['在实验室做实验记录', '实验室'],
    ['在公司整理报销单', '公司'],
    ['食堂 买早餐', '食堂'],
    ['公司楼下拿外卖', '公司楼下'],
    ['在宿舍阳台晾衣服', '宿舍阳台'],
    ['到图书馆三楼自习', '图书馆三楼'],
    ['去教学楼A座交表', '教学楼A座'],
    ['去 42栋 取东西', '42栋'],
    ['去老食堂吃饭', '老食堂']
  ];
  for (const [input, loc] of realPlaceCases) {
    const r = await parseOne(input, loc);
    const p = r.body && r.body.parse;
    check('真地点保持 ok/create：' + input,
      r.status === 200 && p.overall_action === 'create' && p.location.status === 'ok' &&
      p.location.value === loc && p.location.source === 'user_text' && validateResponseShape(r.body).ok, p);
  }

  // E04 + 通用指示性地点：未命中词库必须 ambiguous + clarify + 单问题
  const deicticCases = [
    ['去老地方拿书', '老地方', '拿书'],
    ['去那里拿书', '那里', '拿书'],
    ['去那个地方拿书', '那个地方', '拿书'],
    ['去老位置拿书', '老位置', '拿书'],
    ['去这边拿书', '这边', '拿书'],
    ['去原地集合', '原地', '集合']
  ];
  for (const [input, loc, item] of deicticCases) {
    const r = await parseOne(input, loc, { itemValue: item });
    const p = r.body && r.body.parse;
    check('指示性地点标歧义：' + input + ' -> ambiguous/clarify',
      r.status === 200 && p.overall_action === 'clarify' && p.time.need_clarification === true &&
      !!p.time.clarification_question && p.location.status === 'ambiguous' &&
      p.location.value === loc && p.location.source === 'user_text' &&
      p.location.evidence === loc && p.item.value === item && p.item.status === 'ok' &&
      validateResponseShape(r.body).ok, p);
  }
  const e04 = await parseOne('去老地方拿书', '老地方', { itemValue: '拿书' });
  check('D09/E04 专项：E04 文案为地点追问', e04.body.parse.time.clarification_question === '具体是哪里？', e04.body.parse.time.clarification_question);

  // 模型漏抽指示性地点（输出 missing/null）时，代码从原话兜底找回并标歧义
  for (const [input, token, item] of [['去那里拿书', '那里', '拿书'], ['去这边拿书', '这边', '拿书']]) {
    const r = await parseOne(input, null, { itemValue: item, status: 'missing', source: 'unknown', evidence: null });
    const p = r.body && r.body.parse;
    check('模型漏抽指示性地点仍标歧义：' + input,
      r.status === 200 && p.overall_action === 'clarify' && p.time.need_clarification === true &&
      !!p.time.clarification_question && p.location.status === 'ambiguous' &&
      p.location.value === token && p.location.source === 'user_text' && p.location.evidence === token &&
      validateResponseShape(r.body).ok, p);
  }

  // I01：模型把错别字地点漏抽为 missing 或直接回显错字，代码兜底/纠正为规范地点名，evidence 保留原文
  const i01Missing = await parseOne('明儿上午9点去图书管还书', null, { itemValue: '去图书馆还书', status: 'missing', source: 'unknown', evidence: null });
  check('I01 模型漏抽错别字地点 -> 规范图书馆/create + 时间保持',
    i01Missing.status === 200 && i01Missing.body.parse.overall_action === 'create' &&
    i01Missing.body.parse.time.need_clarification === false && i01Missing.body.parse.time.date === '2026-12-15' &&
    i01Missing.body.parse.time.time_start === '09:00' &&
    i01Missing.body.parse.location.status === 'ok' && i01Missing.body.parse.location.value === '图书馆' &&
    i01Missing.body.parse.location.source === 'user_text' && i01Missing.body.parse.location.evidence === '图书管' &&
    validateResponseShape(i01Missing.body).ok, i01Missing.body.parse);
  const i01Typo = await parseOne('明儿上午9点去图书管还书', '图书管', { itemValue: '去图书馆还书', evidence: '图书管' });
  check('I01 模型输出错字值 -> value 规范为图书馆，evidence 保留图书管',
    i01Typo.status === 200 && i01Typo.body.parse.overall_action === 'create' &&
    i01Typo.body.parse.location.value === '图书馆' && i01Typo.body.parse.location.evidence === '图书管' &&
    i01Typo.body.parse.location.source === 'user_text' && validateResponseShape(i01Typo.body).ok, i01Typo.body.parse);

  // 通用：常见公共场所的单个同音/形近错别字（不是只修 I01 一句）
  const typoCases = [
    ['去体育管打球', '体育管', '体育馆'],
    ['到实验窒拿报告', '实验窒', '实验室'],
    ['去火车战接人', '火车战', '火车站'],
    ['去停车厂取车', '停车厂', '停车场'],
    ['去公圆散步', '公圆', '公园'],
    ['去超巿买东西', '超巿', '超市'],
    ['去学效开会', '学效', '学校'],
    ['去药电买药', '药电', '药店'],
    ['去打印电打印', '打印电', '打印店'],
    ['去食常吃饭', '食常', '食堂'],
    ['去操厂跑步', '操厂', '操场'],
    ['去宿社拿东西', '宿社', '宿舍'],
    ['去银航取钱', '银航', '银行'],
    ['去邮居寄信', '邮居', '邮局'],
    ['去书电买书', '书电', '书店']
  ];
  for (const [input, typoToken, canonical] of typoCases) {
    const r = await parseOne(input, null, { status: 'missing', source: 'unknown', evidence: null });
    const p = r.body && r.body.parse;
    check('地点错别字规范名：' + input + ' -> ' + canonical,
      r.status === 200 && p.overall_action === 'create' && p.time.need_clarification === false &&
      p.location.status === 'ok' && p.location.value === canonical &&
      p.location.source === 'user_text' && p.location.evidence === typoToken &&
      validateResponseShape(r.body).ok, p);
  }

  // 普通物品/动作词不能被错别字规则误当成地点
  const notPlaceCases = [
    '整理桌面文件',
    '明天打印材料',
    '做实验记录',
    '给导师发邮件',
    '处理超时订单',
    '去打印点东西',
    '找图书管理员'
  ];
  for (const input of notPlaceCases) {
    const r = await parseOne(input, null, { status: 'missing', source: 'unknown', evidence: null });
    const p = r.body && r.body.parse;
    check('非地点不误伤：' + input,
      r.status === 200 && p.overall_action === 'create' && p.location.status === 'missing' &&
      p.location.value === null && p.location.source === 'unknown', p);
  }

  // 错别字地点若命中用户词库（词库含规范名或原文错字），词库映射优先
  const lexTypo = {
    version: 'lex-2026-12-14-11', source: 'user', updated_at: '2026-12-14T10:00:00+08:00',
    entries: [{ term: '图书馆', meaning: '中心图书馆', type: 'place', tags: [], version: 1 }]
  };
  const lexTypoRes = await parseOne('明儿上午9点去图书管还书', null, { itemValue: '去图书馆还书', status: 'missing', source: 'unknown', evidence: null, lexicon: lexTypo });
  check('错别字规范名命中词库 -> value 用词库 meaning/source=lexicon',
    lexTypoRes.status === 200 && lexTypoRes.body.parse.overall_action === 'create' &&
    lexTypoRes.body.parse.location.status === 'ok' && lexTypoRes.body.parse.location.value === '中心图书馆' &&
    lexTypoRes.body.parse.location.source === 'lexicon' && lexTypoRes.body.parse.location.evidence === '图书管',
    lexTypoRes.body.parse);

  // 词库命中时指示性地点可落地为具体地点（需词库）
  const lexDeictic = {
    version: 'lex-2026-12-14-09', source: 'user', updated_at: '2026-12-14T10:00:00+08:00',
    entries: [{ term: '老地方', meaning: '校门口', type: 'place', tags: [], version: 1 }]
  };
  const lexRes = await parseOne('去老地方拿书', '老地方', { itemValue: '拿书', lexicon: lexDeictic });
  check('词库命中老地方 -> ok/lexicon/create',
    lexRes.status === 200 && lexRes.body.parse.overall_action === 'create' &&
    lexRes.body.parse.location.status === 'ok' && lexRes.body.parse.location.value === '校门口' &&
    lexRes.body.parse.location.source === 'lexicon' && lexRes.body.parse.location.evidence === '老地方',
    lexRes.body.parse);
  const lexAmbRes = await parseOne('去老地方拿书', '老地方', { itemValue: '拿书', lexicon: lexDeictic, status: 'ambiguous' });
  check('模型已标 ambiguous 但词库命中仍可落地', lexAmbRes.status === 200 && lexAmbRes.body.parse.overall_action === 'create' && lexAmbRes.body.parse.location.source === 'lexicon' && lexAmbRes.body.parse.location.value === '校门口', lexAmbRes.body.parse);
  const lexMissRes = await parseOne('去老地方拿书', null, { itemValue: '拿书', lexicon: lexDeictic, status: 'missing', source: 'unknown', evidence: null });
  check('模型漏抽但词库命中老地方 -> ok/lexicon/create', lexMissRes.status === 200 && lexMissRes.body.parse.overall_action === 'create' && lexMissRes.body.parse.location.source === 'lexicon' && lexMissRes.body.parse.location.value === '校门口' && lexMissRes.body.parse.location.evidence === '老地方', lexMissRes.body.parse);

  // 多候选 + 词库包含其中一个词条：不得被词库错误吞成单一 ok 地点
  const lexMulti = {
    version: 'lex-2026-12-14-10', source: 'user', updated_at: '2026-12-14T10:00:00+08:00',
    entries: [{ term: '图书馆', meaning: '中心图书馆', type: 'place', tags: [], version: 1 }]
  };
  const multiRes = await parseOne('去图书馆或教学楼还书', '图书馆或教学楼', { lexicon: lexMulti });
  check('多候选地点不被词库误映射，保持 ambiguous/clarify',
    multiRes.status === 200 && multiRes.body.parse.overall_action === 'clarify' &&
    multiRes.body.parse.location.status === 'ambiguous' &&
    multiRes.body.parse.time.need_clarification === true, multiRes.body.parse);

  console.log('\n[7] 重试与错误码');
  const retryFormat = makeFakeModel([
    { content: '不是 JSON' },
    { content: goodModel(modelParse()) }
  ]);
  const retryFormatRes = await run(createTodoParser({ postJSON: retryFormat.postJSON, retryDelayMs: 0 }), reqBody({ request_id: 'req-r-format' }));
  check('格式错误重试一次后成功', retryFormatRes.status === 200 && retryFormat.calls.length === 2);
  check('修复消息会追加到第二次调用', String(retryFormat.calls[1].body.messages[3].content || '').indexOf('todo-parse') >= 0);

  const retryTwiceBad = makeFakeModel([{ content: 'not json' }]);
  const badOut = await run(createTodoParser({ postJSON: retryTwiceBad.postJSON, retryDelayMs: 0 }), reqBody({ request_id: 'req-r-bad' }));
  check('连续两次格式错误返回 MODEL_BAD_OUTPUT 502', badOut.status === 502 && badOut.body.error.code === 'MODEL_BAD_OUTPUT' && badOut.body.error.retryable === false);
  check('格式错误恰好尝试两次', retryTwiceBad.calls.length === 2);

  const timeoutTwice = makeFakeModel([{ throw: true, name: 'AbortError', message: 'timeout' }]);
  const timeoutRes = await run(createTodoParser({ postJSON: timeoutTwice.postJSON, retryDelayMs: 0 }), reqBody({ request_id: 'req-r-timeout' }));
  check('模型超时两次返回 MODEL_TIMEOUT 504（可重试）', timeoutRes.status === 504 && timeoutRes.body.error.code === 'MODEL_TIMEOUT' && timeoutRes.body.error.retryable === true && timeoutTwice.calls.length === 2);

  const downThenUp = makeFakeModel([
    { throw: true, message: 'ECONNREFUSED' },
    { content: goodModel(modelParse()) }
  ]);
  const downUpRes = await run(createTodoParser({ postJSON: downThenUp.postJSON, retryDelayMs: 0 }), reqBody({ request_id: 'req-r-down' }));
  check('第一次连不上、第二次成功 → 200', downUpRes.status === 200 && downThenUp.calls.length === 2);

  const notReadyTwice = makeFakeModel([{ throw: true, status: 503, message: 'loading' }]);
  const notReadyRes = await run(createTodoParser({ postJSON: notReadyTwice.postJSON, retryDelayMs: 0 }), reqBody({ request_id: 'req-r-503' }));
  check('模型 503 → MODEL_NOT_READY 503（可重试）', notReadyRes.status === 503 && notReadyRes.body.error.code === 'MODEL_NOT_READY' && notReadyRes.body.error.retryable === true);

  const rateLimited = makeFakeModel([{ throw: true, status: 429, message: 'busy' }]);
  const rateRes = await run(createTodoParser({ postJSON: rateLimited.postJSON, retryDelayMs: 0 }), reqBody({ request_id: 'req-r-429' }));
  check('模型 429 → RATE_LIMITED，且服务端不重试', rateRes.status === 429 && rateRes.body.error.code === 'RATE_LIMITED' && rateRes.body.error.retryable === true && rateLimited.calls.length === 1);

  const gps = makeFakeModel([{ content: goodModel(modelParse({
    location: { value: '图书馆', status: 'ok', source: 'gps_candidate', evidence: '图书馆' }
  })) }]);
  const gpsRes = await run(createTodoParser({ postJSON: gps.postJSON, retryDelayMs: 0 }), reqBody({ request_id: 'req-gps' }));
  check('v0.1 拒绝 gps_candidate，重试后仍失败返回 MODEL_BAD_OUTPUT', gpsRes.status === 502 && gpsRes.body.error.code === 'MODEL_BAD_OUTPUT');

  const paramsFake = makeFakeModel([{ content: goodModel(modelParse()) }]);
  const paramsRes = await run(createTodoParser({ postJSON: paramsFake.postJSON, retryDelayMs: 0 }), reqBody({ request_id: 'req-params' }));
  const sent = paramsFake.calls[0].body;
  check(
    '模型参数固定 temperature=0 / 关闭思考 / 带 json_schema',
    paramsRes.status === 200 && sent.temperature === 0 && sent.top_p === 0.8 && sent.top_k === 20 &&
      sent.reasoning_effort === 'none' && sent.chat_template_kwargs.enable_thinking === false &&
      sent.response_format.type === 'json_schema'
  );

  console.log('\n[8] HTTP 路由（临时网关 + mock 模型）');
  const mockServer = http.createServer((req, res) => {
    if (req.method !== 'POST' || !req.url.startsWith('/v1/chat/completions')) {
      res.writeHead(404);
      res.end();
      return;
    }
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      let body = {};
      try {
        body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      } catch (e) {
        body = {};
      }
      const input = String(((body.messages || []).find((m) => m.role === 'user') || {}).content || '');
      let content;
      if (input.indexOf('😀') >= 0) {
        content = goodModel(modelParse({
          item: { value: null, status: 'unrecognized', evidence: null },
          time: { status: 'missing', expression: null, date: null, time_start: null, time_end: null, is_relative: false, need_clarification: false, clarification_question: null },
          location: { value: null, status: 'missing', source: 'unknown', evidence: null },
          overall_action: 'reject', confidence: 0, notes: 'not_a_todo'
        }), { input_text: '😀😀' });
      } else if (input.indexOf('上午去42栋') >= 0) {
        content = goodModel(modelParse({
          time: { status: 'ambiguous', expression: '明天上午', date: '2026-12-15', time_start: null, time_end: null, is_relative: true, need_clarification: true, clarification_question: '上午几点出发？' },
          location: { value: '42栋', status: 'ok', source: 'user_text', evidence: '42栋' },
          overall_action: 'clarify'
        }), { input_text: input.replace('用户原话：', '') });
      } else {
        content = goodModel(modelParse(), { input_text: input.replace('用户原话：', '') });
      }
      const out = JSON.stringify({ choices: [{ message: { role: 'assistant', content } }] });
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(out);
    });
  });
  await new Promise((r) => mockServer.listen(0, '127.0.0.1', r));
  const mockPort = mockServer.address().port;
  const child = spawn(process.execPath, ['tools/tool-gateway.mjs', '--port', String(PORT)], {
    cwd: ROOT,
    env: Object.assign({}, process.env, {
      MMBOX_DATA: TMP,
      OPEN_METEO: '0',
      FIXTURE: '1',
      MMBOX_MODEL_BASE: 'http://127.0.0.1:' + mockPort,
      MMBOX_MODEL_NAME: 'mock-parse'
    }),
    stdio: 'ignore'
  });
  try {
    let ready = false;
    for (let i = 0; i < 60; i += 1) {
      try {
        const r = await fetch(BASE + '/health');
        if (r.ok) {
          ready = true;
          break;
        }
      } catch (e) {
        /* not yet */
      }
      await new Promise((r) => setTimeout(r, 250));
    }
    check('临时网关起在 7807', ready);
    const health = await (await fetch(BASE + '/health')).json();
    check('health 标明解析模型', health.todoParse === true && health.parseModel === 'mock-parse');

    const aResp = await fetch(BASE + '/v1/todo/parse', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(reqBody({ request_id: 'http-a' }))
    });
    const aJson = await aResp.json();
    check('HTTP A 组 create 200 + schema 通过', aResp.status === 200 && validateResponseShape(aJson).ok && aJson.parse.overall_action === 'create');

    const bResp = await fetch(BASE + '/v1/todo/parse', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(reqBody({ request_id: 'http-b', input_text: '明天上午去42栋拿快递', lexicon: lexOk.value.lexicon }))
    });
    const bJson = await bResp.json();
    check('HTTP B 组 clarify + 词库映射', bResp.status === 200 && bJson.parse.overall_action === 'clarify' && bJson.parse.location.source === 'lexicon' && bJson.parse.location.value === '计算机学院楼');

    const jResp = await fetch(BASE + '/v1/todo/parse', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(reqBody({ request_id: 'http-j', input_text: '😀😀' }))
    });
    const jJson = await jResp.json();
    check('HTTP reject 200', jResp.status === 200 && jJson.parse.overall_action === 'reject');

    const emptyResp = await fetch(BASE + '/v1/todo/parse', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(reqBody({ input_text: '  ' }))
    });
    const emptyJson = await emptyResp.json();
    check('HTTP 空输入 400 INPUT_EMPTY', emptyResp.status === 400 && emptyJson.ok === false && emptyJson.error.code === 'INPUT_EMPTY');

    const badJsonResp = await fetch(BASE + '/v1/todo/parse', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{oops'
    });
    const badJson = await badJsonResp.json();
    check('HTTP 非法 JSON 400 BAD_REQUEST', badJsonResp.status === 400 && badJson.error.code === 'BAD_REQUEST');

    const getResp = await fetch(BASE + '/v1/todo/parse');
    check('HTTP GET 405', getResp.status === 405);
  } finally {
    child.kill();
    mockServer.close();
  }

  console.log('\n===== PASS ' + pass + '  FAIL ' + fail + ' =====');
  process.exit(fail ? 1 : 0);
}

main().catch((e) => {
  console.error('[todo-parse.test] 执行失败：', e);
  process.exit(2);
});
