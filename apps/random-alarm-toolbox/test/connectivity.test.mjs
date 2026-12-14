import {
  hostPort,
  isTailscaleHost,
  probeModel,
  probeGateway,
  buildReport,
  runSelfCheck,
  statusText
} from '../common/agent/connectivity.js';

let pass = 0;
let fail = 0;

function check(name, cond, detail) {
  if (cond) {
    pass += 1;
    console.log(`PASS  ${name}`);
  } else {
    fail += 1;
    console.log(`FAIL  ${name}${detail === undefined ? '' : '  -> ' + JSON.stringify(detail)}`);
  }
}

function httpError(status) {
  return Object.assign(new Error('HTTP ' + status), { status });
}

function timeoutError() {
  return Object.assign(new Error('timeout'), { name: 'AbortError' });
}

function refusedError() {
  return Object.assign(new Error('failed to connect: ECONNREFUSED'), { status: 0 });
}

function fake(routes) {
  return async (url) => {
    const key = Object.keys(routes).find((k) => url.indexOf(k) >= 0);
    if (!key) throw Object.assign(new Error('unexpected ' + url), { status: 0 });
    const value = routes[key];
    if (value instanceof Error) throw value;
    return value;
  };
}

const modelBase = 'http://192.168.1.20:1234';
const gatewayBase = 'http://192.168.1.10:7801';

const okModels = { data: [{ id: 'qwen3.5-9b' }] };

const mOk = await probeModel({
  modelBase,
  modelName: 'qwen3.5-9b',
  get: fake({ '/v1/models': okModels })
});
check('模型正常返回 ok', mOk.kind === 'ok' && mOk.models[0] === 'qwen3.5-9b', mOk);

const mEmpty = await probeModel({ modelBase, modelName: 'qwen3.5-9b', get: fake({ '/v1/models': { data: [] } }) });
check('模型列表为空判 no_model', mEmpty.kind === 'no_model', mEmpty);

const mWrong = await probeModel({
  modelBase,
  modelName: 'other-model',
  get: fake({ '/v1/models': okModels })
});
check('模型名不匹配判 no_model', mWrong.kind === 'no_model', mWrong);

const m503 = await probeModel({ modelBase, modelName: 'qwen3.5-9b', get: fake({ '/v1/models': httpError(503) }) });
check('模型 503 判 no_model', m503.kind === 'no_model', m503);

const m404 = await probeModel({ modelBase, modelName: 'qwen3.5-9b', get: fake({ '/v1/models': httpError(404) }) });
check('模型 404 判 not_service', m404.kind === 'not_service', m404);

const mTimeout = await probeModel({ modelBase, modelName: 'qwen3.5-9b', get: fake({ '/v1/models': timeoutError() }) });
check('模型超时判 timeout', mTimeout.kind === 'timeout', mTimeout);

const mRefused = await probeModel({ modelBase, modelName: 'qwen3.5-9b', get: fake({ '/v1/models': refusedError() }) });
check('模型拒绝连接判 unreachable', mRefused.kind === 'unreachable', mRefused);

const gOk = await probeGateway({ gatewayBase, get: fake({ '/health': { ok: true, fixture: false } }) });
check('网关正常返回 ok', gOk.kind === 'ok' && gOk.fixture === false, gOk);

const gFixture = await probeGateway({ gatewayBase, get: fake({ '/health': { ok: true, fixture: true } }) });
check('网关 fixture 标记正确', gFixture.kind === 'ok' && gFixture.fixture === true, gFixture);

const gNotReady = await probeGateway({ gatewayBase, get: fake({ '/health': { ok: false } }) });
check('网关返回 ok=false 判 not_ready', gNotReady.kind === 'not_ready', gNotReady);

const g404 = await probeGateway({ gatewayBase, get: fake({ '/health': httpError(404) }) });
check('网关 404 判 not_service', g404.kind === 'not_service', g404);

const g500 = await probeGateway({ gatewayBase, get: fake({ '/health': httpError(500) }) });
check('网关 500 判 http_error', g500.kind === 'http_error', g500);

const bothOk = buildReport({ model: mOk, gateway: gOk, modelBase, gatewayBase, modelName: 'qwen3.5-9b' });
check('两端都通判 ok', bothOk.ok === true, bothOk);
check('两端都通给正向建议', /都通了/.test(bothOk.advice), bothOk.advice);

const noModel = buildReport({ model: mEmpty, gateway: gOk, modelBase, gatewayBase });
check('无模型时提示加载模型', /模型没加载/.test(noModel.advice) && noModel.suggestion === null, noModel);

const modelDown = buildReport({ model: mRefused, gateway: gOk, modelBase, gatewayBase });
check(
  '模型不通时建议复用网关主机',
  modelDown.suggestion && modelDown.suggestion.field === 'modelBase' &&
    modelDown.suggestion.value === 'http://192.168.1.10:1234',
  modelDown
);

const gatewayDown = buildReport({ model: mOk, gateway: gRefused(), modelBase, gatewayBase });
check(
  '网关不通时建议复用模型主机',
  gatewayDown.suggestion && gatewayDown.suggestion.field === 'gatewayBase' &&
    gatewayDown.suggestion.value === 'http://192.168.1.20:7801',
  gatewayDown
);

function gRefused() {
  return {
    kind: 'unreachable',
    detail: '连不上',
    latencyMs: 1
  };
}

const bothDown = buildReport({ model: mRefused, gateway: gRefused(), modelBase, gatewayBase });
check('两端都不通给地址检查建议', /连不上电脑/.test(bothDown.advice), bothDown);

const hp = hostPort('http://100.64.0.10:1235', 1234);
check('hostPort 解析主机与端口', hp.host === '100.64.0.10' && hp.port === 1235, hp);
const hpDefault = hostPort('http://192.168.1.5', 7801);
check('hostPort 缺省端口', hpDefault.port === 7801 && hpDefault.text === '192.168.1.5:7801', hpDefault);
check('Tailscale 地址识别', isTailscaleHost('100.64.0.10') === true, null);
check('局域网地址不误判 Tailscale', isTailscaleHost('192.168.1.20') === false, null);

const selfCheck = await runSelfCheck({
  modelBase,
  modelName: 'qwen3.5-9b',
  gatewayBase,
  get: fake({ '/v1/models': okModels, '/health': { ok: true } })
});
check('runSelfCheck 汇总两端', selfCheck.ok === true, selfCheck);
check('statusText 文案', statusText({ kind: 'no_model' }) === '连上了，但没模型', null);

console.log('');
console.log(`PASS ${pass}   FAIL ${fail}`);
process.exit(fail ? 1 : 0);
