const TIMEOUT_RE = /timeout|timed out|超时|ETIMEDOUT/i;
const UNREACHABLE_RE = /refused|ECONNREFUSED|ENETUNREACH|unreachable|No route|Network is unreachable|failed to connect|Unable to resolve|UnknownHost/i;

export function normalizeBase(base) {
  return String(base || '').trim().replace(/\/+$/, '');
}

export function hostPort(base, fallbackPort) {
  const s = normalizeBase(base);
  const m = /^https?:\/\/([^\/:\s]+)(?::(\d+))?/i.exec(s);
  if (!m) return { host: '', port: fallbackPort, text: '未填写' };
  const port = m[2] ? Number(m[2]) : fallbackPort;
  return { host: m[1], port, text: m[1] + ':' + port };
}

export function isTailscaleHost(host) {
  return /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(String(host || ''));
}

export function classifyError(e) {
  const msg = String((e && (e.message || e.errMsg)) || '');
  const status = Number(e && e.status) || 0;
  if ((e && e.name === 'AbortError') || TIMEOUT_RE.test(msg)) {
    return { kind: 'timeout', detail: '请求超时，先确认手机和电脑在同一网络', status };
  }
  if (status >= 400) {
    return { kind: 'http_error', detail: '服务返回 HTTP ' + status, status };
  }
  if (UNREACHABLE_RE.test(msg)) {
    return { kind: 'unreachable', detail: '连不上，端口可能没开或地址不对', status: 0 };
  }
  return { kind: 'unreachable', detail: '连不上，请检查地址、Wi-Fi 或防火墙', status: 0 };
}

export async function probeModel({ modelBase, modelName, get, timeoutMs = 8000 } = {}) {
  if (typeof get !== 'function') throw new Error('probeModel 需要 get');
  const started = Date.now();
  try {
    const data = await get(normalizeBase(modelBase) + '/v1/models', timeoutMs);
    const ids = (data && Array.isArray(data.data) ? data.data : [])
      .map((m) => String((m && m.id) || ''))
      .filter(Boolean);
    const latencyMs = Date.now() - started;
    if (!ids.length) {
      return { kind: 'no_model', detail: '电脑连上了，但模型列表是空的', models: [], latencyMs };
    }
    const wanted = String(modelName || '').trim();
    if (wanted && ids.indexOf(wanted) < 0) {
      return { kind: 'no_model', detail: '连上了，但没有模型 ' + wanted, models: ids, latencyMs };
    }
    return { kind: 'ok', detail: '模型 ' + (wanted || ids[0]) + ' 可用', models: ids, latencyMs };
  } catch (e) {
    const c = classifyError(e);
    const latencyMs = Date.now() - started;
    if (c.kind === 'http_error' && c.status === 404) {
      return { kind: 'not_service', detail: '地址通了，但不是模型服务（/v1/models 404）', latencyMs, status: 404 };
    }
    if (c.kind === 'http_error' && c.status === 503) {
      return { kind: 'no_model', detail: '模型服务在线，但模型没加载', latencyMs, status: 503 };
    }
    return Object.assign({}, c, { latencyMs });
  }
}

export async function probeGateway({ gatewayBase, get, timeoutMs = 8000 } = {}) {
  if (typeof get !== 'function') throw new Error('probeGateway 需要 get');
  const started = Date.now();
  try {
    const health = await get(normalizeBase(gatewayBase) + '/health', timeoutMs);
    const latencyMs = Date.now() - started;
    if (health && health.ok) {
      return {
        kind: 'ok',
        detail: health.fixture ? '网关可用（fixture 数据）' : '网关可用',
        fixture: !!health.fixture,
        latencyMs
      };
    }
    return { kind: 'not_ready', detail: '网关返回了，但状态不是 ok', health, latencyMs };
  } catch (e) {
    const c = classifyError(e);
    const latencyMs = Date.now() - started;
    if (c.kind === 'http_error' && c.status === 404) {
      return { kind: 'not_service', detail: '地址通了，但不是工具网关（/health 404）', latencyMs, status: 404 };
    }
    if (c.kind === 'http_error' && c.status === 503) {
      return { kind: 'not_ready', detail: '工具网关在线，但还没就绪', latencyMs, status: 503 };
    }
    return Object.assign({}, c, { latencyMs });
  }
}

export function buildReport({ model, gateway, modelBase, gatewayBase, modelName } = {}) {
  const modelHost = hostPort(modelBase, 1234);
  const gatewayHost = hostPort(gatewayBase, 7801);
  const ok = model.kind === 'ok' && gateway.kind === 'ok';

  let advice = '';
  if (ok) {
    advice = '模型和工具网关都通了，可以正常生成建议。';
  } else if (model.kind === 'no_model') {
    advice = '电脑网络是通的，但模型没加载。请在电脑上打开 LM Studio，加载 ' +
      (modelName || 'qwen3.5-9b') + '，确认端口 1234 后再测。';
  } else if (model.kind === 'not_service') {
    advice = '模型地址能连上，但不像 LM Studio 服务。检查端口 1234，地址不要带多余路径。';
  } else if (gateway.kind === 'not_ready' || gateway.kind === 'no_model') {
    advice = '模型可用，但工具网关没就绪。请在电脑上启动 tool-gateway，确认 7801 端口。';
  } else if (gateway.kind === 'not_service') {
    advice = '工具网关地址能连上，但不像网关服务。检查端口 7801。';
  } else if (model.kind === 'timeout' || gateway.kind === 'timeout') {
    advice = '请求超时。先确认手机和电脑在同一 Wi-Fi；如果电脑换了 IP，用 Tailscale 固定地址。';
  } else if (model.kind === 'unreachable' && gateway.kind === 'unreachable') {
    advice = '连不上电脑。检查电脑地址是否变了（ipconfig 或 tailscale ip -4）、防火墙是否放行 1234 和 7801、手机是否在同一 Wi-Fi。';
  } else if (model.kind === 'unreachable') {
    advice = '连不上模型服务。网关能通说明电脑在线，试试把模型地址改成网关同一台电脑的 1234 端口。';
  } else if (gateway.kind === 'unreachable') {
    advice = '连不上工具网关。模型能通说明电脑在线，试试把网关地址改成模型同一台电脑的 7801 端口。';
  } else {
    advice = '至少有一项没通，按上面的状态逐项排查。';
  }

  const modelHostIssue = ['unreachable', 'timeout', 'not_service'].includes(model.kind);
  const gatewayHostIssue = ['unreachable', 'timeout', 'not_service'].includes(gateway.kind);
  let suggestion = null;
  if (modelHostIssue && gateway.kind === 'ok' && gatewayHost.host && gatewayHost.host !== modelHost.host) {
    suggestion = {
      field: 'modelBase',
      value: 'http://' + gatewayHost.host + ':1234',
      label: '模型地址改用 ' + gatewayHost.host + ':1234'
    };
  } else if (gatewayHostIssue && model.kind === 'ok' && modelHost.host && modelHost.host !== gatewayHost.host) {
    suggestion = {
      field: 'gatewayBase',
      value: 'http://' + modelHost.host + ':7801',
      label: '网关地址改用 ' + modelHost.host + ':7801'
    };
  }

  return {
    ok,
    headline: ok ? '都通了' : '有问题，按建议处理',
    model,
    gateway,
    modelHost,
    gatewayHost,
    advice,
    suggestion
  };
}

export async function runSelfCheck({ modelBase, modelName, gatewayBase, get, timeoutMs = 8000 } = {}) {
  const [model, gateway] = await Promise.all([
    probeModel({ modelBase, modelName, get, timeoutMs }),
    probeGateway({ gatewayBase, get, timeoutMs })
  ]);
  return buildReport({ model, gateway, modelBase, gatewayBase, modelName });
}

export function statusText(item) {
  const map = {
    ok: '已连接',
    no_model: '连上了，但没模型',
    not_ready: '服务没就绪',
    timeout: '超时',
    unreachable: '连不上',
    not_service: '地址通了，但不是对应服务',
    http_error: 'HTTP 错误'
  };
  return map[item && item.kind] || '未知状态';
}
