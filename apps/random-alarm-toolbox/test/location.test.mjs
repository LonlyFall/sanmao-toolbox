/**
 * #15 定位权限定向测试（纯逻辑 + 降级 + 优先级 + 智能体链路 + 清单约束）
 * node test/location.test.mjs
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as geo from '../common/location/current.js';
import { buildUserMessage } from '../common/agent/llm/prompt.js';
import { createAgent } from '../common/agent/llm/client.js';
import * as native from '../common/native/android.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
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

console.log('[1] 隐私文案与结果归一');
check('隐私文案与产品口径逐字一致', geo.PRIVACY_TEXT === '定位仅在你主动使用“使用当前位置”时于前台单次获取，用于补全待办地点并交给智能体生成建议；不会在后台定位，也不会保存行动轨迹。拒绝授权仍可手填地点或选择常用地点。');
const fine = geo.normalizeResult({ ok: true, lat: 23.123456, lng: 113.654321, accuracy: 18, precision: 'fine', address: '天河城', provider: 'gps', at: 1 });
check('成功结果带地址 -> label 用地址', fine.ok && fine.label === '天河城' && fine.precision === 'fine' && fine.lat === 23.123456);
const noAddr = geo.normalizeResult({ ok: true, lat: 23.123456, lng: 113.654321, accuracy: 900, precision: 'coarse', address: '' });
check('地理编码为空 -> 坐标兜底 label', noAddr.ok && noAddr.label.indexOf('当前位置（23.12346, 113.65432）') === 0 && noAddr.precision === 'coarse');
const coarseOnly = geo.normalizeResult({ ok: true, lat: 23, lng: 113, accuracy: 800 });
check('仅大致位置（精度大）-> 按 coarse 工作不崩', coarseOnly.ok && coarseOnly.precision === 'coarse');
check('非法坐标 -> 可操作错误', !geo.normalizeResult({ ok: true, lat: 999, lng: 113 }).ok && geo.errorText('INVALID_COORDS').indexOf('手填') >= 0);
for (const code of ['PERMISSION_DENIED', 'LOCATION_DISABLED', 'LOCATION_TIMEOUT', 'UNSUPPORTED', 'LOCATION_UNAVAILABLE']) {
  const r = geo.normalizeResult({ ok: false, error: code });
  check('失败码 ' + code + ' -> 有降级提示', !r.ok && r.error === code && r.errorText === geo.errorText(code) && /手填|常用地点|重试/.test(r.errorText));
}

console.log('\n[2] 单次请求与失败兜底');
let calls = 0;
const okAsync = await geo.requestCurrentLocation({ timeoutMs: 100, native: { requestCurrentLocation: async () => { calls += 1; return { ok: true, lat: 23, lng: 113, accuracy: 30, address: '图书馆' }; } } });
check('注入原生成功后只请求一次', okAsync.ok && calls === 1 && okAsync.label === '图书馆');
const denied = await geo.requestCurrentLocation({ timeoutMs: 100, native: { requestCurrentLocation: async () => ({ ok: false, error: 'PERMISSION_DENIED' }) } });
check('拒绝授权 -> PERMISSION_DENIED 可操作提示', !denied.ok && denied.error === 'PERMISSION_DENIED' && denied.errorText.indexOf('手填地点') >= 0);
const timeout = await geo.requestCurrentLocation({ timeoutMs: 15, native: { requestCurrentLocation: () => new Promise(() => {}) } });
check('原生不返回 -> JS 超时兜底', !timeout.ok && timeout.error === 'LOCATION_TIMEOUT' && timeout.errorText.indexOf('手填地点') >= 0);
const unsupported = await geo.requestCurrentLocation({ timeoutMs: 100, native: {} });
check('无原生能力（H5/无桥）-> UNSUPPORTED 不抛异常', !unsupported.ok && unsupported.error === 'UNSUPPORTED');
const noAndroid = await native.requestCurrentLocation({ timeoutMs: 100 });
check('非 Android 环境 dispatch -> UNSUPPORTED', !noAndroid.ok && noAndroid.error === 'UNSUPPORTED');

console.log('\n[3] 手填/词典/常用地点永远优先于 GPS');
const filled = geo.applyGpsResult({ place: '', placeSource: '', candidate: okAsync });
check('地点为空 -> 自动填入 GPS 候选并标记 gps', filled.applied && filled.place === '图书馆' && filled.placeSource === 'gps');
const manual = geo.applyGpsResult({ place: '公司', placeSource: 'manual', candidate: okAsync });
check('手填地点 -> 不被 GPS 覆盖，只留候选', !manual.applied && manual.place === '公司' && manual.placeSource === 'manual' && manual.notice === 'candidate-only');
const common = geo.applyGpsResult({ place: '食堂', placeSource: 'common', candidate: okAsync });
check('常用地点 -> 不被 GPS 覆盖', !common.applied && common.place === '食堂' && common.placeSource === 'common');
const parsed = geo.applyGpsResult({ place: '42栋', placeSource: 'parsed', candidate: okAsync });
check('一句话/词典解析地点 -> 不被 GPS 覆盖', !parsed.applied && parsed.place === '42栋' && parsed.placeSource === 'parsed');
const regps = geo.applyGpsResult({ place: '旧候选', placeSource: 'gps', candidate: okAsync });
check('原地点就是 GPS 候选 -> 可刷新为新候选', regps.applied && regps.place === '图书馆' && regps.placeSource === 'gps');
const coarseFill = geo.applyGpsResult({ place: '', placeSource: '', candidate: noAddr });
check('大致位置也能作为候选填入并标注', coarseFill.applied && coarseFill.coarse && coarseFill.notice === 'filled-coarse' && coarseFill.place.indexOf('当前位置（') === 0);
const commonPlaces = geo.collectCommonPlaces({
  lexiconEntries: [
    { term: '42栋', meaning: '计算机学院楼', type: 'place' },
    { term: '早八', meaning: '08:00', type: 'time_alias' },
    { term: '食堂', meaning: '', type: 'place' }
  ],
  recentTodos: [{ place: '图书馆三楼' }, { place: '计算机学院楼' }, { place: '' }],
  defaults: geo.DEFAULT_COMMON_PLACES
});
check('常用地点合并词典/最近/默认并去重', commonPlaces[0] === '计算机学院楼' && commonPlaces[1] === '食堂' && commonPlaces[2] === '图书馆三楼' && commonPlaces.indexOf('计算机学院楼') === commonPlaces.lastIndexOf('计算机学院楼'));
check('常用地点不含时间别名', commonPlaces.indexOf('08:00') < 0);

console.log('\n[4] 地点进入待办建议/智能体链路');
const msg = buildUserMessage({ title: '写作业', place: '图书馆三楼', mode: 'daily', today: '2026-12-14' });
check('buildUserMessage 带入地点行', msg.indexOf('待办：写作业') >= 0 && msg.indexOf('\n地点：图书馆三楼') >= 0);
check('未提供地点时旧格式不变', buildUserMessage({ title: '写作业', mode: 'daily' }).indexOf('地点：') < 0);
let captured = null;
const fakeAdvice = {
  schema_version: 'todo-advice-v0.1', need_weather: false, date: '2026-12-14', city: '',
  time_slots_used: [], risk_flags: [], advice_text: '建议 **19:00** 前完成，地点在 **图书馆三楼**。', confidence: 0.9,
  date_resolution: { raw_expression: '(无日期)', resolved_date: '2026-12-14', resolved_period: 'unspecified', is_relative: false, ambiguous: false }
};
const agent = createAgent({
  modelBase: 'http://fake-model', modelName: 'qwen-test', gatewayBase: 'http://fake-gw', city: '广州',
  today: '2026-12-14', weekday: '周日', tone: 'A',
  postJSON: async (url, body) => {
    captured = body;
    return { choices: [{ message: { content: JSON.stringify(fakeAdvice) } }] };
  }
});
const sug = await agent.suggest({ title: '写作业', note: '', place: '图书馆三楼', dueAt: null }, { mode: 'daily' });
check('agent.suggest 用户消息包含地点数据源', !!captured && captured.messages && captured.messages[1].content.indexOf('\n地点：图书馆三楼') >= 0, captured && captured.messages && captured.messages[1]);
check('agent.suggest 带地点仍正常返回建议', sug.ok && sug.content.indexOf('图书馆三楼') >= 0, sug);

console.log('\n[5] Android 清单与无后台/无轨迹约束');
const manifest = fs.readFileSync(path.join(ROOT, 'packaging/android/app/src/main/AndroidManifest.xml'), 'utf8');
const uniManifest = fs.readFileSync(path.join(ROOT, 'manifest.json'), 'utf8');
check('APK 清单含 FINE + COARSE 前台定位权限', manifest.indexOf('android.permission.ACCESS_FINE_LOCATION') >= 0 && manifest.indexOf('android.permission.ACCESS_COARSE_LOCATION') >= 0);
check('uni-app 清单也声明两项前台定位权限', uniManifest.indexOf('ACCESS_FINE_LOCATION') >= 0 && uniManifest.indexOf('ACCESS_COARSE_LOCATION') >= 0);
check('没有后台定位权限', manifest.indexOf('ACCESS_BACKGROUND_LOCATION') < 0 && uniManifest.indexOf('ACCESS_BACKGROUND_LOCATION') < 0);
check('没有新增前台服务/轨迹存储代码', manifest.indexOf('FOREGROUND_SERVICE_LOCATION') < 0);
const editSrc = fs.readFileSync(path.join(ROOT, 'pages/todo/edit.vue'), 'utf8');
check('编辑页含入口、隐私说明与常用地点降级', editSrc.indexOf('使用当前位置') >= 0 && editSrc.indexOf('privacyText') >= 0 && editSrc.indexOf('常用地点') >= 0 && editSrc.indexOf('pickCommonPlace') >= 0);
check('编辑页不把坐标写入待办（只保存 place 文本）', editSrc.indexOf('lat: this.gpsCandidate') >= 0 || editSrc.indexOf('payload = {') >= 0 ? editSrc.slice(editSrc.indexOf('const payload = {'), editSrc.indexOf('const payload = {') + 260).indexOf('lat') < 0 : false);
check('待办首页把 place 传给 agent.suggest', fs.readFileSync(path.join(ROOT, 'pages/todo/index.vue'), 'utf8').indexOf('place: todo.place') >= 0);
const bridge = fs.readFileSync(path.join(ROOT, 'packaging/android/app/src/main/java/com/sanmao/toolbox/NativeBridge.java'), 'utf8');
const main = fs.readFileSync(path.join(ROOT, 'packaging/android/app/src/main/java/com/sanmao/toolbox/MainActivity.java'), 'utf8');
check('原生桥有单次 location 调用与权限查询', bridge.indexOf('case "location"') >= 0 && bridge.indexOf('location_fine') >= 0 && bridge.indexOf('location_coarse') >= 0);
check('原生定位覆盖权限/关闭/超时/大致位置', main.indexOf('PERMISSION_DENIED') >= 0 && main.indexOf('LOCATION_DISABLED') >= 0 && main.indexOf('LOCATION_TIMEOUT') >= 0 && main.indexOf('grantedFine') >= 0 && main.indexOf('getFromLocation') >= 0);

console.log('\n===== PASS ' + pass + '  FAIL ' + fail + ' =====');
process.exit(fail ? 1 : 0);
