/**
 * 三猫工具箱 · 电脑端 Web（轻前端）
 * ------------------------------------------------------------------
 * 页面只负责展示与交互；账号、词典、知识库、待办、统计、建议生成、
 * 一句话解析全部由 Java Servlet 后端（/sanmao/api/*）处理。
 * 前端不再引用 common/store、harness、统计或解析的 JS 业务模块。
 */

const API_BASE = new URL('api/', document.baseURI).href;
const TOKEN_KEY = 'mmbox_pc_token_v1';
const USER_KEY = 'mmbox_pc_user_v1';
const WEEK = ['星期日', '星期一', '星期二', '星期三', '星期四', '星期五', '星期六'];
const TODO_CATEGORIES = [
  { id: 'study', name: '学习', color: '#157a52' },
  { id: 'work', name: '工作', color: '#3f6fa3' },
  { id: 'life', name: '生活', color: '#c07a32' },
  { id: 'outing', name: '出行', color: '#8b6db3' },
  { id: 'other', name: '其他', color: '#9b9891' }
];
const LEX_TYPES = [
  { value: 'place', label: '地点' }, { value: 'person', label: '称呼' }, { value: 'org', label: '机构' },
  { value: 'item', label: '物品' }, { value: 'time_alias', label: '时间别名' }, { value: 'other', label: '其他' }
];
const REMIND_MODES = [{ id: 'notify', name: '通知' }, { id: 'sound', name: '提示音' }, { id: 'alarm', name: '闹钟' }];
const PAGE_META = {
  work: { title: '待办工作台', sub: '待办、建议与一句话建单集中在同一个工作台' },
  stats: { title: '待办统计', sub: '完成率、待办状态与分类完成情况（后端计算）' },
  lexicon: { title: '地点词典', sub: '管理地点词条，多台设备以电脑上的版本为准' },
  kb: { title: '知识库', sub: '上传纯文本文档，检索只查你自己账号的内容' },
  settings: { title: '连接与账号', sub: '后端模型、工具网关与账号连接设置' }
};
const TODO_ERROR_TEXT = {
  NO_CONFIG: '还没配置模型地址',
  MODEL_UNREACHABLE: '连不上模型服务，检查模型地址和 LM Studio 是否启动',
  MODEL_NOT_READY: '模型还没加载完，稍后再试',
  MODEL_TIMEOUT: '模型响应太慢，稍后重试',
  MAX_ROUNDS: '这次没想出合适建议，可以稍后重试',
  BAD_RESPONSE: '模型返回的格式不对',
  NO_WEATHER_DATA: '模型没查天气却写了天气数据，已拦下，重试一次',
  INTERRUPTED: '上次没生成完，重试一下',
  NETWORK: '连不上后端服务，确认 Tomcat 和后端已启动',
  SERVER: '后端服务出错了，稍后再试'
};

function defaultSettings() {
  return { modelBase: 'http://127.0.0.1:1234', modelName: 'qwen3.5-9b', gatewayBase: 'http://127.0.0.1:7801', city: '广州', embedBase: '', embedModel: 'text-embedding-nomic-embed-text-v1.5' };
}

const state = {
  page: 'work',
  token: localStorage.getItem(TOKEN_KEY) || '',
  user: (() => { try { return JSON.parse(localStorage.getItem(USER_KEY) || 'null'); } catch (e) { return null; } })(),
  settings: defaultSettings(),
  report: null,
  conn: { model: 'checking', gateway: 'checking' },
  probe: null,
  todos: [],
  stats: null,
  todosLoading: false,
  lexicon: null,
  lexStatus: 'idle',
  lexError: '',
  kbDocs: [],
  kbEmbed: false,
  kbStatus: 'idle',
  kbError: '',
  kbSearch: { query: '', mode: '', hits: [], done: false },
  kbNotice: '',
  kbSearchError: '',
  authModal: null,
  lexModal: null,
  kbModal: null,
  authBusy: false,
  drawer: { open: false, editId: null, entryMode: 'form', parsing: false, locating: false, gpsCandidate: null }
};
let toastTimer = null;
let reminderTimers = [];

/* ================= 基础工具 ================= */

function $(id) { return document.getElementById(id); }

/** 延迟自动聚焦：如果用户已经开始在输入框里打字，就不要把焦点抢走。 */
function autofocus(el) {
  if (!el) return;
  setTimeout(() => {
    const active = document.activeElement;
    const tag = active && active.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || (active && active.isContentEditable)) return;
    el.focus();
  }, 30);
}

function esc(value) {
  return String(value === undefined || value === null ? '' : value).replace(/[&<>"']/g, (ch) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  })[ch]);
}

function toast(text, ms) {
  const el = $('toast');
  if (!el) return;
  el.textContent = String(text || '');
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), Number(ms) > 0 ? Number(ms) : 2800);
}

function two(n) { return String(n).padStart(2, '0'); }

function isoLocal(d) {
  return d.getFullYear() + '-' + two(d.getMonth() + 1) + '-' + two(d.getDate());
}

function dueText(ts) {
  const d = new Date(Number(ts));
  const now = new Date();
  const same = (a, b) => a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
  const hm = two(d.getHours()) + ':' + two(d.getMinutes());
  if (same(d, now)) return '今天 ' + hm;
  const tmr = new Date(now.getTime() + 86400000);
  if (same(d, tmr)) return '明天 ' + hm;
  return (d.getMonth() + 1) + '/' + d.getDate() + ' ' + hm;
}

function datetimeText(ms) {
  const n = Number(ms);
  if (!Number.isFinite(n) || n <= 0) return '';
  const d = new Date(n);
  return d.getFullYear() + '-' + two(d.getMonth() + 1) + '-' + two(d.getDate()) + ' ' + two(d.getHours()) + ':' + two(d.getMinutes());
}

function timeText(iso) {
  return String(iso || '').slice(0, 16).replace('T', ' ');
}

function remindText(m) {
  return m === 'alarm' ? '闹钟' : m === 'sound' ? '提示音' : '通知';
}

function modeTag(t) { return t && t.mode === 'compact' ? '简洁' : '日常'; }

function shortPlace(p) {
  const raw = String(p === undefined || p === null ? '' : p).replace(/\s+/g, ' ').trim();
  if (!raw) return '';
  const clauses = raw.split(/[，,。；;！!？?\n]+/).map((s) => s.trim()).filter(Boolean);
  let out = clauses[0] || raw;
  if (out.length > 16) out = out.slice(0, 15) + '…';
  return out;
}

function entryTypeLabel(type) {
  const hit = LEX_TYPES.find((t) => t.value === type);
  return hit ? hit.label : '其他';
}

function richHtml(content) {
  const lines = String(content || '').replace(/\r\n?/g, '\n').split('\n').map((l) => l.trim()).filter(Boolean);
  if (!lines.length) return '';
  return lines.map((line) => {
    const parts = [];
    const re = /\*\*([^*]+)\*\*/g;
    let last = 0;
    let m;
    while ((m = re.exec(line))) {
      if (m.index > last) parts.push(esc(line.slice(last, m.index)));
      parts.push('<strong>' + esc(m[1]) + '</strong>');
      last = m.index + m[0].length;
    }
    if (last < line.length) parts.push(esc(line.slice(last)));
    return '<div class="sug-line">' + parts.join('') + '</div>';
  }).join('');
}

function traceText(sug) {
  const t = (sug && sug.trace) || {};
  const parts = [];
  parts.push(t.toolCalls && t.toolCalls.length ? '查了天气' : '直接回答');
  if (t.degraded) parts.push('已降级');
  if (t.latencyMs) parts.push((t.latencyMs / 1000).toFixed(1) + 's');
  return parts.join(' · ');
}

function todoErrorText(sug) {
  return TODO_ERROR_TEXT[sug && sug.errorCode] || '生成失败，稍后重试';
}

function avatarText(user) {
  const name = String((user && (user.username || user.phone)) || '猫');
  return name.slice(0, 1) || '猫';
}

function displayName(user) {
  return (user && (user.username || user.phone)) || '已登录';
}

function maskPhone(phone) {
  const p = String(phone || '');
  return /^\d{11}$/.test(p) ? p.slice(0, 3) + '****' + p.slice(-4) : p;
}

function isLoggedIn() { return !!state.token; }

/* ================= API 客户端 ================= */

function errorTextForCode(code) {
  const map = {
    NETWORK: '连不上后端服务，确认 Tomcat 和后端已启动',
    SERVER: '后端服务出错了，稍后再试',
    UNAUTHORIZED: '登录已过期，请重新登录',
    NO_GATEWAY: '还没填工具网关地址，先到连接设置里填上'
  };
  return map[code] || '出了点问题，稍后再试';
}

function clearAuth() {
  state.token = '';
  state.user = null;
  state.todos = [];
  state.stats = null;
  state.lexicon = null;
  state.lexStatus = 'idle';
  state.kbDocs = [];
  state.kbSearch = { query: '', mode: '', hits: [], done: false };
  localStorage.removeItem(TOKEN_KEY);
  localStorage.removeItem(USER_KEY);
}

let unauthorizedHandled = false;
function onUnauthorized() {
  if (!state.token || unauthorizedHandled) return;
  unauthorizedHandled = true;
  clearAuth();
  toast('登录已过期，请重新登录');
  render();
  setTimeout(() => { unauthorizedHandled = false; }, 500);
}

async function api(path, options = {}) {
  const method = options.method || 'GET';
  const headers = { Accept: 'application/json' };
  let body;
  if (options.body !== undefined) {
    headers['Content-Type'] = 'application/json; charset=utf-8';
    body = JSON.stringify(options.body);
  }
  if (state.token) headers.Authorization = 'Bearer ' + state.token;
  let res;
  try {
    res = await fetch(API_BASE + path, { method, headers, body });
  } catch (e) {
    return { ok: false, errorCode: 'NETWORK', error: errorTextForCode('NETWORK') };
  }
  let data = null;
  try { data = await res.json(); } catch (e) { data = null; }
  if (data && data.ok) return data;
  const err = (data && data.error) || {};
  const code = err.code || (res.status >= 500 ? 'SERVER' : (res.status === 401 ? 'UNAUTHORIZED' : 'NETWORK'));
  if (code === 'UNAUTHORIZED') onUnauthorized();
  return {
    ok: false,
    errorCode: code,
    error: err.message || errorTextForCode(code),
    details: err.details || null,
    serverMessage: err.message || ''
  };
}

/* ================= 连接状态 ================= */

function kindLabel(kind) {
  const map = {
    ok: '已连接', no_model: '连上了，但没模型', not_ready: '服务没就绪', timeout: '超时',
    unreachable: '连不上', not_service: '地址通了，但不是对应服务', http_error: 'HTTP 错误'
  };
  return map[kind] || '未知状态';
}

function dotClass(kind) {
  if (kind === 'ok') return 'ok';
  if (!kind || kind === 'checking') return '';
  if (kind === 'no_model' || kind === 'not_ready' || kind === 'not_service') return 'warn';
  return 'bad';
}

function connShort(kind) {
  if (!kind || kind === 'checking') return '检测中';
  return kindLabel(kind);
}

function connPillText(label, kind) {
  if (!kind || kind === 'checking') return label + ' 检测中';
  return label + ' ' + kindLabel(kind);
}

function connRowsHtml() {
  const c = state.settings || defaultSettings();
  return ''
    + '<div class="conn-row"><i class="dot ' + dotClass(state.conn.model) + '"></i><div><strong>本地模型</strong><small>' + esc(connShort(state.conn.model)) + ' · ' + esc(c.modelName) + '</small></div></div>'
    + '<div class="conn-row"><i class="dot ' + dotClass(state.conn.gateway) + '"></i><div><strong>工具网关</strong><small>' + esc(connShort(state.conn.gateway)) + ' · ' + esc(c.gatewayBase) + '</small></div></div>'
    + '<div class="conn-row"><i class="dot"></i><div><strong>城市</strong><small>' + esc(c.city || '广州') + '</small></div></div>';
}

function refreshConnHost() {
  const host = $('workConnHost');
  if (host) host.innerHTML = connRowsHtml();
}

function renderTopbar() {
  const actions = $('topActions');
  if (!actions) return;
  actions.innerHTML = ''
    + '<span class="status-pill"><i class="dot ' + dotClass(state.conn.model) + '"></i>' + esc(connPillText('模型', state.conn.model)) + '</span>'
    + '<span class="status-pill"><i class="dot ' + dotClass(state.conn.gateway) + '"></i>' + esc(connPillText('网关', state.conn.gateway)) + '</span>'
    + '<span class="city-pill">' + esc((state.settings && state.settings.city) || '广州') + '</span>'
    + '<button class="user-chip" data-action="user-chip" type="button"><span class="avatar">' + esc(isLoggedIn() ? avatarText(state.user) : '猫') + '</span><span>' + esc(isLoggedIn() ? displayName(state.user) : '未登录') + '<small>' + esc(isLoggedIn() ? '已登录' : '点击登录') + '</small></span></button>';
}

function renderNav() {
  document.querySelectorAll('.nav-item').forEach((btn) => btn.classList.toggle('active', btn.dataset.page === state.page));
  const count = $('navTodoCount');
  if (count) count.textContent = state.todos.length ? String(state.todos.length) : '';
}

function renderProbe(report) {
  if (!report) return '';
  const model = report.model || {};
  const gateway = report.gateway || {};
  return '<div class="probe">'
    + '<div class="conn-row"><i class="dot ' + dotClass(model.kind) + '"></i><div><strong>模型服务</strong><small>' + esc(kindLabel(model.kind)) + (model.detail ? ' · ' + esc(model.detail) : '') + '</small></div></div>'
    + '<div class="conn-row"><i class="dot ' + dotClass(gateway.kind) + '"></i><div><strong>工具网关</strong><small>' + esc(kindLabel(gateway.kind)) + (gateway.detail ? ' · ' + esc(gateway.detail) : '') + '</small></div></div>'
    + '<p class="hint">' + esc(report.advice || '') + '</p></div>';
}

function render() {
  const quickEl = $('quickInput');
  const quickVal = quickEl ? quickEl.value : null;
  renderNav();
  renderTopbar();
  renderPage();
  if (quickVal !== null && state.page === 'work') {
    const el = $('quickInput');
    if (el) el.value = quickVal;
  }
}

function renderIfWork() {
  if (state.page === 'work') render();
  else renderNav();
}

/* ================= 数据加载 ================= */

async function loadSettings() {
  const r = await api('settings');
  if (r.ok) state.settings = r.settings;
  else state.settings = defaultSettings();
}

async function runSelfCheck(updateProbe) {
  const r = await api('self-check', { method: 'POST' });
  if (r.ok) {
    state.report = r.report;
    state.conn = { model: r.report.model.kind, gateway: r.report.gateway.kind };
    if (updateProbe) state.probe = r.report;
  } else {
    state.conn = { model: 'unreachable', gateway: 'unreachable' };
    if (updateProbe) state.probe = null;
  }
  renderTopbar();
  refreshConnHost();
  if (updateProbe && state.page === 'settings') {
    const ph = $('probeHost');
    if (ph) ph.innerHTML = state.probe ? renderProbe(state.probe) : '<div class="probe warn"><p class="hint">' + esc(r.error || '自检失败') + '</p></div>';
  }
}

async function loadMe() {
  if (!state.token) { state.user = null; return false; }
  const r = await api('me');
  if (r.ok) {
    state.user = r.user;
    localStorage.setItem(USER_KEY, JSON.stringify(r.user));
    return true;
  }
  if (r.errorCode === 'NETWORK' || r.errorCode === 'SERVER') return !!state.user;
  return false;
}

async function loadTodos() {
  if (!isLoggedIn()) { state.todos = []; state.stats = null; return; }
  state.todosLoading = true;
  const [tr, sr] = await Promise.all([api('todos'), api('stats')]);
  state.todosLoading = false;
  if (tr.ok) state.todos = tr.todos || [];
  else if (tr.errorCode !== 'UNAUTHORIZED') toast(tr.error || '读取待办失败');
  if (sr.ok) state.stats = sr.stats;
  else if (sr.errorCode !== 'UNAUTHORIZED') state.stats = null;
}

async function loadLexicon() {
  if (!isLoggedIn()) { state.lexicon = null; state.lexStatus = 'anonymous'; return; }
  state.lexStatus = 'loading';
  state.lexError = '';
  renderIfLexicon();
  const r = await api('lexicon');
  if (r.ok) {
    state.lexicon = r.lexicon;
    state.lexStatus = 'ready';
  } else {
    state.lexStatus = 'error';
    state.lexError = r.error || '读取词典失败';
  }
  renderIfLexicon();
}

function renderIfLexicon() {
  if (state.page === 'lexicon') renderPage();
}

async function loadKb() {
  if (!isLoggedIn()) { state.kbDocs = []; state.kbStatus = 'anonymous'; return; }
  state.kbStatus = 'loading';
  state.kbError = '';
  renderIfKb();
  const r = await api('kb/documents');
  if (r.ok) {
    state.kbDocs = r.documents || [];
    state.kbEmbed = !!r.embed;
    state.kbStatus = 'ready';
  } else {
    state.kbStatus = 'error';
    state.kbError = r.error || '读取知识库失败';
  }
  renderIfKb();
}

function renderIfKb() {
  if (state.page === 'kb') renderPage();
}

async function refreshAllAfterAuth() {
  render();
  if (!isLoggedIn()) return;
  await Promise.all([loadTodos(), loadLexicon()]);
  render();
  if (state.page === 'kb') await loadKb();
  if (state.page === 'work') maybeAutoGenerate();
}

/* ================= 页面：待办工作台 ================= */

function todoCardHtml(todo) {
  const sug = todo.suggestion;
  const done = todo.status === 'done';
  const due = todo.dueAt ? dueText(todo.dueAt) : '';
  const place = todo.place ? shortPlace(todo.place) : '';
  let advice = '';
  if (!done) {
    if (sug && sug.state === 'pending') {
      advice = '<div class="advice pending"><div class="advice-foot" style="margin-top:0"><span class="pending-text">正在想…</span><span class="right"><span class="muted">生成中</span></span></div></div>';
    } else if (sug && (sug.state === 'ok' || sug.state === 'stale')) {
      advice = '<div class="advice ok"><div class="advice-body">' + richHtml(sug.content) + '</div>'
        + '<div class="advice-foot"><span>' + esc(traceText(sug)) + '</span>' + (sug.state === 'stale' ? '<span class="stale">待办已修改</span>' : '')
        + '<span class="right"><button class="link" data-action="regenerate-todo" data-id="' + esc(todo.id) + '" type="button">换一条</button></span></div></div>';
    } else if (sug) {
      advice = '<div class="advice failed"><div class="advice-foot" style="margin-top:0"><span class="retry">' + esc(todoErrorText(sug)) + '</span><span class="right"><button class="link" data-action="regenerate-todo" data-id="' + esc(todo.id) + '" type="button">重试</button></span></div></div>';
    } else {
      advice = '<div class="advice"><div class="advice-foot" style="margin-top:0"><button class="link" data-action="regenerate-todo" data-id="' + esc(todo.id) + '" type="button">生成建议</button><span class="right"><span class="muted">未生成</span></span></div></div>';
    }
  }
  return '<article class="todo-card card">'
    + '<div class="todo-top"><button class="check ' + (done ? 'on' : '') + '" data-action="toggle-todo" data-id="' + esc(todo.id) + '" type="button" aria-label="完成">' + (done ? '✓' : '') + '</button>'
    + '<h3 class="todo-title ' + (done ? 'done' : '') + '" data-action="edit-todo" data-id="' + esc(todo.id) + '">' + esc(todo.title) + '</h3>'
    + '<button class="icon-btn" data-action="delete-todo" data-id="' + esc(todo.id) + '" type="button" aria-label="删除">×</button></div>'
    + '<div class="todo-meta">' + (due ? '<span>' + esc(due) + '</span>' : '') + (place ? '<span>· ' + esc(place) + '</span>' : '') + (due ? '<span>· ' + esc(remindText(todo.remind)) + '</span>' : '') + '<span class="tag">' + esc(modeTag(todo)) + '</span></div>'
    + advice + '</article>';
}

function workHtml() {
  if (!isLoggedIn()) return loginPrompt('智能待办', '登录后待办、建议和统计由 Java 后端统一保存到数据库；不同账号之间数据隔离。');
  const todos = state.todos;
  const st = state.stats || { total: 0, done: 0, open: 0, overdue: 0, completionRate: 0 };
  const pct = st.total ? Math.round((Number(st.completionRate) || 0) * 100) : 0;
  const badConn = state.report && !state.report.ok;
  const banner = badConn ? '<button class="banner" data-action="go" data-page="settings" type="button">模型或工具网关未连通，点这里检查连接设置</button>' : '';
  const overview = todos.length
    ? '<div class="card overview-card"><div class="overview-head"><div><span class="eyebrow">待办概览</span><h2>完成进度</h2></div><button class="link" data-action="go" data-page="stats" type="button">查看统计 →</button></div>'
      + '<div class="overview-body"><div class="big-pct">' + pct + '<span>%</span></div><div class="overview-info"><div class="stat-line"><strong>已完成 ' + st.done + ' / ' + st.total + ' 条</strong><span>待完成 ' + st.open + ' 条 · 已超期 ' + st.overdue + ' 条</span></div><div class="progress"><i style="width:' + pct + '%"></i></div></div></div></div>'
    : '';
  const list = todos.length
    ? todos.map(todoCardHtml).join('')
    : (state.todosLoading ? '<div class="card loading-box"><span class="loading-dot"></span>正在从后端读取待办…</div>' : '<div class="card empty-card"><div class="empty-icon">＋</div><h2>还没有待办</h2><p>写一件要做的事，比如「明天去跑步」</p><div class="actions"><button class="btn primary" data-action="new-todo" type="button">新建第一条待办</button></div></div>');
  const quickCard = '<div class="card quick-card"><div class="card-head"><h3>一句话建单</h3><span class="tag green">识别后直接建单</span></div>'
    + '<textarea id="quickInput" placeholder="一句话写下要做的事，比如：明天上午9点去图书馆还书" maxlength="500"></textarea>'
    + '<div class="mode-row"><span class="muted">建议怎么写</span><div class="segmented" data-field="quickMode"><button class="active" data-action="select-option" data-value="daily" type="button">日常</button><button data-action="select-option" data-value="compact" type="button">简洁</button></div></div>'
    + '<button class="btn primary block" data-action="quick-create" type="button">识别并建单</button>'
    + '<p class="hint" style="margin-top:10px">后端解析事项、时间和地点，创建待办后自动生成建议。</p>'
    + '<div id="quickNotice" class="form-error" style="display:none"></div></div>';
  const connCard = '<div class="card conn-card"><div class="card-head"><h3>连接状态</h3><button class="link" data-action="go" data-page="settings" type="button">连接设置 →</button></div><div id="workConnHost">' + connRowsHtml() + '</div></div>';
  return '<div class="work-grid"><div class="col-main">' + banner + overview
    + '<div class="section-head"><h2>待办列表<small>' + todos.length + ' 条</small></h2><button class="btn primary" data-action="new-todo" type="button">＋ 新建待办</button></div>'
    + '<div class="todo-list">' + list + '</div></div>'
    + '<aside class="col-side">' + quickCard + connCard + '</aside></div>';
}

/* ================= 页面：统计 ================= */

function statsHtml() {
  if (!isLoggedIn()) return loginPrompt('待办统计', '登录后由 Java 后端按当前账号统计完成率、超期和分类完成情况。');
  const st = state.stats;
  if (!st || !st.total) {
    return '<div class="card empty-card"><div class="empty-icon">◔</div><h2>还没有可统计的待办</h2><p>添加待办后，这里会展示完成率和分类分析。</p><div class="actions"><button class="btn primary" data-action="load-demo" type="button">载入示例数据</button></div></div>';
  }
  const donePct = Math.round((Number(st.completionRate) || 0) * 100);
  const cats = (st.activeCategories || []).map((c) => {
    const pct = Math.round((Number(c.completionRate) || 0) * 100);
    return '<div class="cat-row"><div class="cat-line"><span class="cat-name"><i style="background:' + esc(c.color) + '"></i>' + esc(c.name) + '<small>' + c.total + ' 条</small></span><span class="cat-rate">' + pct + '%</span></div>'
      + '<div class="bar"><i style="width:' + pct + '%;background:' + esc(c.color) + '"></i></div>'
      + '<span class="cat-sub">已完成 ' + c.done + ' · 待完成 ' + c.open + '</span></div>';
  }).join('');
  const demoBtn = st.hasDemo ? '<button class="btn ghost sm" data-action="clear-demo" type="button">清除示例数据</button>' : '';
  return '<div class="stats-grid">'
    + '<div class="card stats-hero"><div class="ring" style="background: conic-gradient(var(--green) 0 ' + donePct + '%, #f0ede7 ' + donePct + '% 100%)"><div class="ring-inner"><strong>' + donePct + '%</strong><span>完成率</span></div></div>'
    + '<div><span class="eyebrow">待办总览</span><h2>已完成 ' + st.done + ' / ' + st.total + '</h2><div class="mini-grid"><div class="mini"><strong>' + st.open + '</strong><span>待完成</span></div><div class="mini"><strong class="warn">' + st.overdue + '</strong><span>已超期</span></div><div class="mini"><strong>' + st.categoryCount + '</strong><span>个分类</span></div></div></div></div>'
    + '<div class="card status-card"><div class="card-head"><h3>完成状态</h3><span class="muted">' + st.done + ' / ' + st.total + '</span></div><div class="stack"><i style="width:' + donePct + '%"></i></div><div class="legend"><span><i class="dot done"></i>已完成 ' + st.done + '</span><span><i class="dot open"></i>待完成 ' + st.open + '</span></div><p class="hint" style="margin-top:12px">已超期 ' + st.overdue + ' 条：截止时间已过但尚未勾选完成。</p></div>'
    + '<div class="card cat-card"><div class="card-head"><h3>分类完成情况</h3><span class="muted">手动分类 · 完成率</span></div><div class="cat-grid">' + cats + '</div><p class="hint" style="margin-top:14px">条形长度表示该分类的完成率；分类可在编辑待办时手动选择。</p></div></div>'
    + '<div class="stats-foot">' + demoBtn + '<span class="hint">统计由 Java 后端根据当前账号的待办计算；分类为人工选择，不做自动推断。</span></div>';
}

/* ================= 页面：地点词典 / 知识库 ================= */

function loginPrompt(title, text) {
  return '<div class="card login-prompt"><span class="eyebrow">' + esc(title) + '</span><h2>登录后使用</h2><p>' + esc(text) + '</p><div class="actions"><button class="btn primary" data-action="open-login" type="button">去登录</button><button class="btn ghost" data-action="open-register" type="button">注册账号</button><button class="btn ghost" data-action="go" data-page="settings" type="button">连接设置</button></div></div>';
}

function lexiconHtml() {
  if (!isLoggedIn()) return loginPrompt('地点词典', '登录后才能同步和管理电脑上的词条；词库按账号隔离，多台设备以电脑上的版本为准。');
  if (state.lexStatus === 'loading' && !(state.lexicon && state.lexicon.entries && state.lexicon.entries.length)) {
    return '<div class="card loading-box"><span class="loading-dot"></span>正在从后端同步词库…</div>';
  }
  const lx = state.lexicon || { version: '', updated_at: '', entries: [] };
  const entries = lx.entries || [];
  let notice = '';
  if (state.lexStatus === 'error') notice = '<div class="notice bad">' + esc(state.lexError || '暂时读不到词典') + ' <button class="link" data-action="refresh-lexicon" type="button">重试</button></div>';
  const statusLabel = state.lexStatus === 'ready' ? '已同步' : state.lexStatus === 'loading' ? '同步中' : state.lexStatus === 'error' ? '读取失败' : '未同步';
  const rows = entries.length ? entries.map((e) => '<tr>'
    + '<td class="cell-strong">' + esc(e.term) + '</td>'
    + '<td><span class="tag green">' + esc(entryTypeLabel(e.type)) + '</span></td>'
    + '<td>' + esc(e.meaning) + '</td>'
    + '<td>' + (e.tags && e.tags.length ? e.tags.map((t) => '<span class="chip" style="margin-right:4px">' + esc(t) + '</span>').join('') : '<span class="muted">—</span>') + '</td>'
    + '<td class="muted">v' + esc(e.version || 1) + '</td>'
    + '<td class="cell-actions"><button class="link" data-action="lex-edit" data-id="' + esc(e.id) + '" type="button">编辑</button><button class="link danger" data-action="lex-delete" data-id="' + esc(e.id) + '" type="button">删除</button></td></tr>').join('')
    : '<tr><td colspan="6" class="table-empty">还没有词条，点「新增词条」添加一个</td></tr>';
  return notice
    + '<div class="card summary-card"><div class="summary-main"><span class="eyebrow">地点词典</span><h2>词库版本 ' + esc(lx.version || '未同步') + '</h2><p>最后更新 ' + esc(timeText(lx.updated_at) || '—') + ' · 多台设备以电脑上的版本为准</p></div>'
    + '<div class="summary-stats"><div><strong>' + entries.length + '</strong><span>词条总数</span></div><div><strong style="font-size:14px">' + esc(statusLabel) + '</strong><span>同步状态</span></div></div>'
    + '<div class="actions" style="margin-top:0"><button class="btn ghost" data-action="refresh-lexicon" type="button">刷新</button><button class="btn primary" data-action="lex-add" type="button">＋ 新增词条</button></div></div>'
    + '<div class="card table-card"><table><thead><tr><th>词条</th><th>类型</th><th>含义</th><th>标签</th><th>版本</th><th></th></tr></thead><tbody>' + rows + '</tbody></table></div>'
    + '<p class="footnote">词典只用来理解叫法，不会替你补出没说的地点。新增、编辑、删除都会带上当前版本号，冲突时以电脑端最新版本为准。</p>';
}

function kbHtml() {
  if (!isLoggedIn()) return loginPrompt('知识库', '登录后才能查看、上传和检索电脑上属于你账号的文档；知识库按账号隔离。');
  if (state.kbStatus === 'loading' && !state.kbDocs.length) {
    return '<div class="card loading-box"><span class="loading-dot"></span>正在从后端读取文档列表…</div>';
  }
  const docs = state.kbDocs || [];
  const totalChunks = docs.reduce((n, d) => n + (Number(d.chunks) || 0), 0);
  let notice = '';
  if (state.kbStatus === 'error') notice += '<div class="notice bad">' + esc(state.kbError || '暂时读不到知识库') + ' <button class="link" data-action="refresh-kb" type="button">重试</button></div>';
  if (state.kbNotice) notice += '<div class="notice bad">' + esc(state.kbNotice) + '</div>';
  const rows = docs.length ? docs.map((d) => '<tr>'
    + '<td class="cell-strong">' + esc(d.title) + '</td>'
    + '<td>' + esc(d.chunks || 0) + ' 段</td>'
    + '<td>' + esc(datetimeText(d.created_at)) + '</td>'
    + '<td class="muted">' + esc(d.source || 'manual') + '</td>'
    + '<td class="cell-actions"><button class="link danger" data-action="kb-delete" data-id="' + esc(d.id) + '" type="button">删除</button></td></tr>').join('')
    : '<tr><td colspan="5" class="table-empty">还没有文档，点「上传文档」添加一份</td></tr>';
  const search = state.kbSearch || { query: '', hits: [], done: false };
  const hits = (search.hits || []).map((h) => '<div class="hit"><div class="hit-head"><strong>' + esc(h.title) + '</strong><span>' + Number(h.score || 0).toFixed(2) + '</span></div><p>' + esc(h.text) + '</p><small>来源：《' + esc(h.title) + '》第 ' + (Number(h.seq || 0) + 1) + ' 段 · ' + (h.mode === 'vector' ? '向量检索' : '关键词检索') + '</small></div>').join('');
  const searchBody = search.done
    ? (hits || '<div class="table-empty">没有找到相关内容</div>')
    : '<p class="hint" style="margin-top:12px">输入关键词后检索当前账号的文档片段。</p>';
  return notice
    + '<div class="card summary-card"><div class="summary-main"><span class="eyebrow">知识库</span><h2>文档存在电脑上</h2><p>检索只查你自己账号的内容 · ' + (state.kbEmbed ? '向量 + 关键词检索' : '关键词检索') + '</p></div>'
    + '<div class="summary-stats"><div><strong>' + docs.length + '</strong><span>文档</span></div><div><strong>' + totalChunks + '</strong><span>片段</span></div></div>'
    + '<div class="actions" style="margin-top:0"><button class="btn ghost" data-action="refresh-kb" type="button">刷新</button><button class="btn primary" data-action="kb-upload" type="button">＋ 上传文档</button></div></div>'
    + '<div class="kb-grid"><div class="card docs-card"><div class="card-head"><h3>文档列表</h3><span class="muted">' + docs.length + ' 份</span></div><table><thead><tr><th>文档</th><th>段数</th><th>上传时间</th><th>来源</th><th></th></tr></thead><tbody>' + rows + '</tbody></table></div>'
    + '<div class="card search-card"><div class="card-head"><h3>检索</h3><span class="tag">' + (state.kbEmbed ? '向量 + 关键词' : '关键词检索') + '</span></div><div class="search-row"><input class="input" id="kbQuery" placeholder="输入关键词，例如：待办" value="' + esc(search.query || '') + '"><button class="btn primary" data-action="kb-search" type="button">检索</button></div>'
    + (state.kbSearchError ? '<div class="form-error kb-search-error">' + esc(state.kbSearchError) + '</div>' : '')
    + searchBody + '<p class="hint" style="margin-top:12px">检索结果只来自当前账号；文档删除后不可恢复。</p></div></div>'
    + '<p class="footnote">支持纯文本 .txt / .md 文件；单次请求正文不超过 64KB。文档只保存在电脑端数据库，不上传云端。上传时会调用向量模型生成片段向量；模型不可用时自动退回关键词检索。</p>';
}

/* ================= 页面：连接与账号 ================= */

function accountCardHtml() {
  if (!isLoggedIn()) {
    return '<div class="card account-card"><div class="card-head"><h3>账号</h3><span class="tag">未登录</span></div><p class="hint">登录后可使用待办、建议、统计、地点词典与知识库；所有业务数据由后端按账号隔离。</p><div class="actions"><button class="btn primary sm" data-action="open-login" type="button">登录</button><button class="btn ghost sm" data-action="open-register" type="button">注册</button></div></div>';
  }
  const u = state.user;
  return '<div class="card account-card"><div class="card-head"><h3>账号</h3><span class="tag green">已登录</span></div>'
    + '<div class="user-row"><span class="avatar">' + esc(avatarText(u)) + '</span><div><strong>' + esc(displayName(u)) + '</strong><small>' + esc(u && u.phone ? maskPhone(u.phone) : '已登录') + '</small></div></div>'
    + '<p class="hint" style="margin-top:8px">token 已保存在本机浏览器；后端会话有效期 30 天。</p>'
    + '<div class="actions"><button class="btn ghost sm" data-action="recheck-account" type="button">重新校验</button><button class="btn ghost sm danger" data-action="logout" type="button">退出登录</button></div></div>';
}

function updateAccountHost() {
  const host = $('accountHost');
  if (host) host.innerHTML = accountCardHtml();
}

function settingsHtml() {
  const c = state.settings || defaultSettings();
  return '<div class="form-grid">'
    + '<div class="card form-card"><div class="card-head"><h3>连接设置</h3><span class="tag">保存在后端数据库</span></div>'
    + '<div class="field"><label>模型地址</label><input class="input" id="cfgModelBase" value="' + esc(c.modelBase) + '"><small>Java 后端直接调用本机 LM Studio（默认 http://127.0.0.1:1234）。</small></div>'
    + '<div class="field"><label>模型名</label><input class="input" id="cfgModelName" value="' + esc(c.modelName) + '"></div>'
    + '<div class="field"><label>向量模型地址（可选）</label><input class="input" id="cfgEmbedBase" value="' + esc(c.embedBase || '') + '" placeholder="留空沿用模型地址"><small>知识库向量检索使用的 OpenAI 兼容 /v1/embeddings 服务；留空沿用上面的模型地址。</small></div>'
    + '<div class="field"><label>向量模型名</label><input class="input" id="cfgEmbedModel" value="' + esc(c.embedModel || '') + '" placeholder="text-embedding-nomic-embed-text-v1.5"><small>LM Studio 里加载的 embedding 模型名；留空则关闭向量检索、只走关键词。</small></div>'
    + '<div class="field"><label>工具网关地址</label><input class="input" id="cfgGatewayBase" value="' + esc(c.gatewayBase) + '"><small>Node 工具网关保留在 backend/tool-gateway，只负责天气/附近场所。</small></div>'
    + '<div class="field"><label>城市</label><input class="input" id="cfgCity" value="' + esc(c.city) + '"><small>天气查询使用；留空时默认广州。</small></div>'
    + '<div class="actions"><button class="btn primary" data-action="save-settings" type="button">保存</button><button class="btn ghost" data-action="test-settings" type="button">保存并自检</button></div>'
    + '<div id="probeHost">' + (state.probe ? renderProbe(state.probe) : '') + '</div></div>'
    + '<div class="col-side"><div id="accountHost">' + accountCardHtml() + '</div>'
    + '<div class="card links-card"><div class="card-head"><h3>更多入口</h3></div><button class="link-row" data-action="go" data-page="lexicon" type="button"><span>地点词典</span><span class="muted">→</span></button><button class="link-row" data-action="go" data-page="kb" type="button"><span>知识库</span><span class="muted">→</span></button></div>'
    + '<div class="card links-card"><div class="card-head"><h3>安全说明</h3></div><p class="hint">模型与天气 API Key 只在电脑端 backend/tool-gateway/env.local；前端不保存密钥。账号、词典、知识库、待办与建议保存在 Java 后端与 database/users.db。</p></div></div></div>';
}

/* ================= 页面切换 ================= */

function renderPage() {
  const meta = PAGE_META[state.page] || PAGE_META.work;
  const title = $('pageTitle');
  const sub = $('pageSub');
  if (title) title.textContent = meta.title;
  if (sub) sub.textContent = meta.sub;
  const host = $('pageHost');
  if (!host) return;
  let html = '';
  if (state.page === 'work') html = workHtml();
  else if (state.page === 'stats') html = statsHtml();
  else if (state.page === 'lexicon') html = lexiconHtml();
  else if (state.page === 'kb') html = kbHtml();
  else if (state.page === 'settings') html = settingsHtml();
  host.innerHTML = html;
}

async function openPage(page) {
  if (!PAGE_META[page]) page = 'work';
  if (state.drawer.open) closeDrawer();
  closeModal();
  state.page = page;
  render();
  window.scrollTo({ top: 0, behavior: 'auto' });
  if (page === 'work') {
    if (isLoggedIn() && !state.todos.length && !state.todosLoading) await loadTodos();
    if (isLoggedIn()) { render(); maybeAutoGenerate(); }
  } else if (page === 'stats') {
    if (isLoggedIn()) { const r = await api('stats'); if (r.ok) state.stats = r.stats; render(); }
  } else if (page === 'lexicon') {
    if (isLoggedIn()) await loadLexicon(); else render();
  } else if (page === 'kb') {
    if (isLoggedIn()) await loadKb(); else render();
  } else if (page === 'settings') {
    if (isLoggedIn()) { const ok = await loadMe(); render(); if (!ok) render(); }
  }
}

/* ================= 提示 / 弹窗 ================= */

function showAuthError(text) {
  const el = $('authError');
  if (!el) return;
  el.textContent = text || '';
  el.style.display = text ? 'block' : 'none';
}

function setAuthBusy(busy) {
  state.authBusy = !!busy;
  const btn = $('authSubmit');
  if (btn) {
    btn.disabled = !!busy;
    btn.textContent = busy ? (state.authModal === 'register' ? '注册中…' : '登录中…') : (state.authModal === 'register' ? '注册并登录' : '登录');
  }
}

function openAuthModal(mode) {
  state.authModal = mode === 'register' ? 'register' : 'login';
  state.lexModal = null;
  state.kbModal = null;
  renderAuthModal();
}

function renderAuthModal() {
  const mode = state.authModal;
  if (!mode) { $('modalRoot').innerHTML = ''; return; }
  const login = mode === 'login';
  $('modalRoot').innerHTML = '<div class="modal-backdrop open" data-modal="auth"><div class="modal" role="dialog" aria-modal="true">'
    + '<div class="modal-head"><div><span class="eyebrow">三猫工具箱</span><h2>' + (login ? '登录' : '注册账号') + '</h2></div><button class="icon-btn" data-action="close-modal" type="button">×</button></div>'
    + '<p class="modal-sub">' + (login ? '用手机号或账号名登录；账号与数据由 Java 后端处理。' : '账号保存在电脑上的后端数据库；注册成功后会自动登录。') + '</p>'
    + (login
      ? '<div class="field"><label>账号</label><input class="input" id="authAccount" placeholder="手机号或账号名" autocomplete="username"></div><div class="field"><label>密码</label><input class="input" id="authPassword" type="password" placeholder="密码" autocomplete="current-password"></div>'
      : '<div class="field"><label>手机号</label><input class="input" id="authPhone" placeholder="11 位手机号" maxlength="11"></div><div class="field"><label>账号名</label><input class="input" id="authUsername" placeholder="2–20 位，可用中文"></div><div class="field"><label>密码</label><input class="input" id="authPassword" type="password" placeholder="至少 8 位" autocomplete="new-password"></div>')
    + '<div id="authError" class="form-error" style="display:none"></div>'
    + '<div class="modal-foot"><button class="btn primary block" id="authSubmit" data-action="auth-submit" type="button">' + (login ? '登录' : '注册并登录') + '</button></div>'
    + '<div class="auth-switch">' + (login ? '还没有账号？' : '已有账号？') + '<button class="link" data-action="auth-switch" data-mode="' + (login ? 'register' : 'login') + '" type="button">' + (login ? '注册账号' : '去登录') + '</button></div>'
    + '</div></div>';
  autofocus($('authAccount') || $('authPhone'));
}

async function submitAuth() {
  if (state.authBusy) return;
  const login = state.authModal === 'login';
  showAuthError('');
  let payload;
  if (login) {
    const account = ($('authAccount') && $('authAccount').value || '').trim();
    const password = ($('authPassword') && $('authPassword').value || '');
    if (!account) { showAuthError('先填手机号或账号名'); return; }
    if (!password) { showAuthError('先填密码'); return; }
    payload = { account, password };
  } else {
    const phone = ($('authPhone') && $('authPhone').value || '').trim();
    const username = ($('authUsername') && $('authUsername').value || '').trim();
    const password = ($('authPassword') && $('authPassword').value || '');
    if (!/^1[3-9]\d{9}$/.test(phone)) { showAuthError('手机号格式不对：要 11 位、以 1 开头'); return; }
    if (!/^[\w\u4e00-\u9fa5-]{2,20}$/.test(username)) { showAuthError('账号名要 2–20 位，可用中文、字母、数字、下划线'); return; }
    if (password.length < 8) { showAuthError('密码至少 8 位'); return; }
    payload = { phone, username, password };
  }
  setAuthBusy(true);
  let r;
  if (login) {
    r = await api('login', { method: 'POST', body: payload });
  } else {
    const reg = await api('register', { method: 'POST', body: payload });
    if (!reg.ok) {
      setAuthBusy(false);
      showAuthError(reg.error || '注册失败');
      return;
    }
    r = await api('login', { method: 'POST', body: { account: payload.phone, password: payload.password } });
  }
  setAuthBusy(false);
  if (!r || !r.ok) {
    showAuthError((r && r.error) || '登录失败，稍后再试');
    return;
  }
  state.token = r.token;
  state.user = r.user || null;
  localStorage.setItem(TOKEN_KEY, state.token);
  localStorage.setItem(USER_KEY, JSON.stringify(state.user || {}));
  state.authModal = null;
  $('modalRoot').innerHTML = '';
  toast(login ? '已登录' : '已注册并登录');
  await refreshAllAfterAuth();
}

function closeModal() {
  state.authModal = null;
  state.lexModal = null;
  state.kbModal = null;
  const root = $('modalRoot');
  if (root) root.innerHTML = '';
}

/* ================= 地点词典 / 知识库弹窗 ================= */

function openLexModal(id) {
  const entry = id ? ((state.lexicon && state.lexicon.entries) || []).find((e) => String(e.id) === String(id)) : null;
  state.lexModal = { id: entry ? entry.id : null };
  state.authModal = null;
  state.kbModal = null;
  const type = entry ? entry.type : 'place';
  $('modalRoot').innerHTML = '<div class="modal-backdrop open" data-modal="lex"><div class="modal" role="dialog" aria-modal="true">'
    + '<div class="modal-head"><div><span class="eyebrow">地点词典</span><h2>' + (entry ? '编辑词条' : '新增词条') + '</h2></div><button class="icon-btn" data-action="close-modal" type="button">×</button></div>'
    + '<div class="field"><label>词条</label><input class="input" id="lexTerm" value="' + esc(entry ? entry.term : '') + '" placeholder="例如：42栋" maxlength="20"></div>'
    + '<div class="field"><label>类型</label><select id="lexType">' + LEX_TYPES.map((t) => '<option value="' + esc(t.value) + '"' + (t.value === type ? ' selected' : '') + '>' + esc(t.label) + '</option>').join('') + '</select></div>'
    + '<div class="field"><label>含义</label><textarea id="lexMeaning" placeholder="例如：信息技术学院教学楼">' + esc(entry ? entry.meaning : '') + '</textarea></div>'
    + '<div class="field"><label>标签</label><input class="input" id="lexTags" value="' + esc(entry && entry.tags ? entry.tags.join(', ') : '') + '" placeholder="多个标签用逗号分隔，最多 5 个"><small>标签可选，每个 1–12 个字。</small></div>'
    + '<div id="lexError" class="form-error" style="display:none"></div>'
    + '<div class="modal-foot"><button class="btn ghost left" data-action="close-modal" type="button">取消</button><button class="btn primary" data-action="lex-save" type="button">保存</button></div>'
    + '</div></div>';
  autofocus($('lexTerm'));
}

function showLexError(text) {
  const el = $('lexError');
  if (!el) return;
  el.textContent = text || '';
  el.style.display = text ? 'block' : 'none';
}

function parseTagsText(text) {
  const out = [];
  String(text || '').split(/[,，、\s]+/).map((s) => s.trim()).filter(Boolean).forEach((t) => { if (!out.includes(t)) out.push(t); });
  return out;
}

async function saveLexModal() {
  if (!state.lexModal) return;
  const input = {
    term: ($('lexTerm') && $('lexTerm').value || '').trim(),
    meaning: ($('lexMeaning') && $('lexMeaning').value || '').trim(),
    type: $('lexType') ? $('lexType').value : 'place',
    tags: parseTagsText($('lexTags') ? $('lexTags').value : '')
  };
  if (!input.term) { showLexError('词不能为空'); return; }
  if (!input.meaning) { showLexError('含义不能为空'); return; }
  const editId = state.lexModal.id;
  const payload = editId ? Object.assign({ base_version: state.lexicon ? state.lexicon.version : '' }, input) : Object.assign({ base_version: state.lexicon ? state.lexicon.version : '' }, input);
  const btn = document.querySelector('#modalRoot [data-action="lex-save"]');
  if (btn) btn.disabled = true;
  const r = editId
    ? await api('lexicon/entries/' + encodeURIComponent(String(editId)), { method: 'PUT', body: payload })
    : await api('lexicon/entries', { method: 'POST', body: payload });
  if (btn) btn.disabled = false;
  if (r.ok) {
    state.lexicon = r.lexicon;
    state.lexStatus = 'ready';
    closeModal();
    toast(editId ? '已保存' : '已添加');
    if (state.page === 'lexicon') renderPage();
  } else {
    if (r.errorCode === 'LEXICON_CONFLICT' && r.details && r.details.current) {
      state.lexicon = r.details.current;
      state.lexStatus = 'ready';
      if (state.page === 'lexicon') renderPage();
    }
    showLexError(r.error || '保存失败');
  }
}

async function deleteLexEntry(id) {
  if (!window.confirm('删除后其他设备同步时也会消失，确定删除这个词条吗？')) return;
  const ver = state.lexicon ? state.lexicon.version : '';
  const r = await api('lexicon/entries/' + encodeURIComponent(String(id)) + '?base_version=' + encodeURIComponent(ver || ''), { method: 'DELETE' });
  if (r.ok) {
    state.lexicon = r.lexicon;
    toast('已删除');
  } else {
    toast(r.error || '删除失败');
  }
  if (state.page === 'lexicon') renderPage();
}

function openKbModal() {
  state.kbModal = {};
  state.authModal = null;
  state.lexModal = null;
  $('modalRoot').innerHTML = '<div class="modal-backdrop open" data-modal="kb"><div class="modal" style="width:560px" role="dialog" aria-modal="true">'
    + '<div class="modal-head"><div><span class="eyebrow">知识库</span><h2>上传文档</h2></div><button class="icon-btn" data-action="close-modal" type="button">×</button></div>'
    + '<p class="modal-sub">支持 .txt / .md 文件，也可以直接粘贴正文；文档保存在后端数据库，只属于当前账号。</p>'
    + '<div class="field"><label>文件名或标题</label><input class="input" id="kbTitle" placeholder="例如：课程设计说明" maxlength="100"></div>'
    + '<div class="field"><label>正文</label><textarea id="kbText" placeholder="粘贴文档正文，或点下面选择文件"></textarea>'
    + '<div style="margin-top:8px"><label class="file-label" for="kbFile">选择 .txt / .md 文件</label><input class="file-input" id="kbFile" type="file" accept=".txt,.md,.markdown,text/plain,text/markdown"><span class="file-hint" id="kbFileHint"></span></div></div>'
    + '<div id="kbError" class="form-error" style="display:none"></div>'
    + '<div class="modal-foot"><button class="btn ghost left" data-action="close-modal" type="button">取消</button><button class="btn primary" data-action="kb-save" type="button">上传</button></div>'
    + '</div></div>';
  autofocus($('kbTitle'));
}

function showKbError(text) {
  const el = $('kbError');
  if (!el) return;
  el.textContent = text || '';
  el.style.display = text ? 'block' : 'none';
}

async function onKbFileChange(input) {
  const file = input && input.files && input.files[0];
  if (!file) return;
  const name = String(file.name || '');
  if (!/\.(txt|md|markdown)$/i.test(name)) { showKbError('只支持纯文本 .txt / .md 文件'); return; }
  if (Number(file.size) > 2 * 1024 * 1024) { showKbError('文件太大，单次上传请控制在 2MB 内'); return; }
  let content;
  try { content = await file.text(); } catch (e) { showKbError('读取文件失败，可以打开文件把文字粘贴到正文框'); return; }
  const titleEl = $('kbTitle');
  if (titleEl && !titleEl.value.trim()) titleEl.value = name.replace(/\.[A-Za-z0-9]+$/, '').slice(0, 100);
  const textEl = $('kbText');
  if (textEl) textEl.value = content;
  const hint = $('kbFileHint');
  if (hint) hint.textContent = '已读取 ' + name + '（' + Array.from(content).length + ' 字），确认后点「上传」';
  showKbError('');
}

async function saveKbModal() {
  if (!state.kbModal) return;
    const title = ($('kbTitle') && $('kbTitle').value || '').trim();
  const text = $('kbText') ? $('kbText').value : '';
  if (!text.trim()) { showKbError('内容不能为空'); return; }
  if (Array.from(title).length > 100) { showKbError('标题最多 100 字'); return; }
  const btn = document.querySelector('#modalRoot [data-action="kb-save"]');
  if (btn) btn.disabled = true;
  const r = await api('kb/documents', { method: 'POST', body: { title: title || '未命名', text, source: 'app' } });
  if (btn) btn.disabled = false;
  if (r.ok) {
    closeModal();
    state.kbNotice = '';
    state.kbSearchError = '';
    toast('已上传，共 ' + ((r.doc && r.doc.chunks) || 0) + ' 段' + (r.doc && r.doc.embedded ? '（已生成向量 ' + r.doc.embedded + ' 段）' : '（无向量，关键词检索）'));
    await loadKb();
    if (state.page === 'kb') renderPage();
  } else {
    showKbError(r.error || '上传失败');
  }
}

async function searchKb() {
  const input = $('kbQuery');
  const query = input ? input.value.trim() : '';
  if (!query) { state.kbSearchError = '查询不能为空'; renderPage(); return; }
  const r = await api('kb/search', { method: 'POST', body: { query, topK: 5 } });
  if (r.ok) {
    state.kbSearch = { query, mode: r.mode || 'keyword', hits: r.hits || [], done: true };
    state.kbSearchError = '';
  } else {
    state.kbSearchError = r.error || '检索失败';
  }
  if (state.page === 'kb') renderPage();
}

async function deleteKbDoc(id) {
  if (!window.confirm('删除后这份文档的片段也会一起删除，不可恢复，确定删除吗？')) return;
  const r = await api('kb/documents/' + encodeURIComponent(String(id)), { method: 'DELETE' });
  if (r.ok) {
    state.kbNotice = '';
    state.kbSearchError = '';
    state.kbSearch = { query: '', mode: '', hits: [], done: false };
    toast('已删除');
    await loadKb();
  } else {
    state.kbNotice = r.error || '删除失败';
  }
  if (state.page === 'kb') renderPage();
}

/* ================= 设置 / 账号 ================= */

function readSettingsForm() {
    return {
      modelBase: ($('cfgModelBase') && $('cfgModelBase').value || '').trim(),
      modelName: ($('cfgModelName') && $('cfgModelName').value || '').trim(),
      gatewayBase: ($('cfgGatewayBase') && $('cfgGatewayBase').value || '').trim(),
      city: ($('cfgCity') && $('cfgCity').value || '').trim(),
      embedBase: ($('cfgEmbedBase') && $('cfgEmbedBase').value || '').trim(),
      embedModel: ($('cfgEmbedModel') && $('cfgEmbedModel').value || '').trim()
    };
  }

  function validateSettingsForm(f) {
    if (!/^https?:\/\/.+/.test(f.modelBase)) return '模型服务地址要以 http:// 开头';
    if (!/^https?:\/\/.+/.test(f.gatewayBase)) return '工具网关地址要以 http:// 开头';
    if (f.embedBase && !/^https?:\/\/.+/.test(f.embedBase)) return '向量模型地址要以 http:// 开头，或留空沿用模型地址';
    if (!f.modelName) return '模型名不能为空';
  return '';
}

async function saveSettings() {
  const f = readSettingsForm();
  const err = validateSettingsForm(f);
  if (err) { toast(err); return false; }
    const r = await api('settings', { method: 'PUT', body: { modelBase: f.modelBase.replace(/\/+$/, ''), modelName: f.modelName, gatewayBase: f.gatewayBase.replace(/\/+$/, ''), city: f.city || '广州', embedBase: f.embedBase.replace(/\/+$/, ''), embedModel: f.embedModel } });
  if (!r.ok) { toast(r.error || '保存失败'); return false; }
  state.settings = r.settings;
  renderTopbar();
  refreshConnHost();
  toast('已保存');
  return true;
}

async function testSettings() {
  const ok = await saveSettings();
  if (!ok) return;
  const ph = $('probeHost');
  if (ph) ph.innerHTML = '<div class="probe"><p class="hint">正在检测模型与工具网关…</p></div>';
  await runSelfCheck(true);
  state.probe = state.report;
  if (state.page === 'settings') renderPage();
}

async function recheckAccount() {
  if (!isLoggedIn()) { openAuthModal('login'); return; }
  const r = await api('me');
  if (r.ok) {
    state.user = r.user;
    localStorage.setItem(USER_KEY, JSON.stringify(r.user));
    toast('登录有效');
  } else if (r.errorCode === 'NETWORK' || r.errorCode === 'SERVER') {
    toast('连不上后端，登录状态已保留');
  } else {
    toast(r.error || '校验失败');
  }
  render();
}

async function doLogout() {
  if (!isLoggedIn()) return;
  if (!window.confirm('退出后这台浏览器不再保留登录状态，重新登录后才能继续使用账号数据。')) return;
  await api('logout', { method: 'POST' });
  clearAuth();
  state.report = state.report;
  toast('已退出登录');
  render();
}

/* ================= 待办：建议 / 操作 ================= */

async function generateAdvice(todo) {
  if (!todo || (todo.suggestion && todo.suggestion.state === 'pending')) return;
  const local = state.todos.find((t) => t.id === todo.id);
  if (local) local.suggestion = { state: 'pending', createdAt: Date.now() };
  renderIfWork();
  const r = await api('todos/' + encodeURIComponent(todo.id) + '/advice', { method: 'POST' });
  if (r.ok && r.todo) {
    const idx = state.todos.findIndex((t) => t.id === r.todo.id);
    if (idx >= 0) state.todos[idx] = r.todo;
  } else if (local) {
    local.suggestion = { state: 'failed', errorCode: r.errorCode || 'NETWORK', createdAt: Date.now() };
  }
  renderIfWork();
}

function maybeAutoGenerate() {
  if (!isLoggedIn()) return;
  state.todos.filter((t) => t && t.status === 'open' && !t.suggestion).forEach((t) => generateAdvice(t));
}

async function toggleTodo(id) {
  const r = await api('todos/' + encodeURIComponent(id) + '/toggle', { method: 'POST' });
  if (!r.ok) { toast(r.error || '操作失败'); return; }
  const idx = state.todos.findIndex((t) => t.id === id);
  if (idx >= 0) state.todos[idx] = r.todo;
  const sr = await api('stats');
  if (sr.ok) state.stats = sr.stats;
  syncReminders();
  render();
}

async function deleteTodo(id) {
  if (!window.confirm('删除这条待办和它的建议吗？')) return;
  const r = await api('todos/' + encodeURIComponent(id), { method: 'DELETE' });
  if (!r.ok) { toast(r.error || '删除失败'); return; }
  state.todos = state.todos.filter((t) => t.id !== id);
  const sr = await api('stats');
  if (sr.ok) state.stats = sr.stats;
  syncReminders();
  render();
}

async function loadDemo() {
  const r = await api('todos/demo', { method: 'POST' });
  if (!r.ok) { toast(r.error || '载入失败'); return; }
  toast('已加入 14 条示例待办');
  await loadTodos();
  render();
  syncReminders();
}

async function clearDemo() {
  const r = await api('todos/demo', { method: 'DELETE' });
  if (!r.ok) { toast(r.error || '清除失败'); return; }
  toast('已移除示例待办');
  await loadTodos();
  render();
  syncReminders();
}

/* ================= 新建 / 编辑待办抽屉 ================= */

function collectCommonPlaces() {
  const out = [];
  const add = (p) => {
    const s = String(p || '').trim();
    if (!s || out.includes(s)) return;
    out.push(s);
  };
  ((state.lexicon && state.lexicon.entries) || []).forEach((e) => add(e.term));
  state.todos.forEach((t) => add(t.place));
  ['图书馆', '食堂', '公司', '宿舍', '家'].forEach(add);
  return out.slice(0, 8);
}

function drawerHtml() {
  const d = state.drawer;
  const isEdit = !!d.editId;
  const todo = isEdit ? state.todos.find((t) => t.id === d.editId) : null;
  const due = todo && todo.dueAt ? new Date(todo.dueAt) : null;
  const vals = {
    title: todo ? todo.title : '',
    note: todo ? todo.note : '',
    dueDate: due ? isoLocal(due) : '',
    dueTime: due ? two(due.getHours()) + ':' + two(due.getMinutes()) : '',
    place: todo ? todo.place : '',
    remind: todo ? (todo.remind || 'notify') : 'notify',
    mode: todo ? (todo.mode === 'compact' ? 'compact' : 'daily') : 'daily',
    category: todo ? todo.category : 'other'
  };
  const commonPlaces = collectCommonPlaces();
  const quickActive = !isEdit && d.entryMode === 'quick';
  const formActive = isEdit || d.entryMode === 'form';
  const tabs = isEdit ? '' : '<div class="drawer-tabs"><button class="drawer-tab ' + (quickActive ? 'active' : '') + '" data-action="drawer-tab" data-tab="quick" type="button">一句话</button><button class="drawer-tab ' + (formActive ? 'active' : '') + '" data-action="drawer-tab" data-tab="form" type="button">表单</button></div>';
  const categoryChips = TODO_CATEGORIES.map((c) => '<button class="chip ' + (vals.category === c.id ? 'active' : '') + '" data-action="select-option" data-value="' + c.id + '" type="button">' + esc(c.name) + '</button>').join('');
  const placeChips = commonPlaces.map((p) => '<button class="chip ' + (vals.place === p ? 'active' : '') + '" data-action="pick-place" data-value="' + esc(p) + '" type="button">' + esc(p) + '</button>').join('');
  const remindBtns = REMIND_MODES.map((m) => '<button class="' + (vals.remind === m.id ? 'active' : '') + '" data-action="select-option" data-value="' + m.id + '" type="button">' + m.name + '</button>').join('');
  const formModeBtns = '<button class="' + (vals.mode === 'daily' ? 'active' : '') + '" data-action="select-option" data-value="daily" type="button">日常</button><button class="' + (vals.mode === 'compact' ? 'active' : '') + '" data-action="select-option" data-value="compact" type="button">简洁</button>';
  const quickModeBtns = '<button class="active" data-action="select-option" data-value="daily" type="button">日常</button><button data-action="select-option" data-value="compact" type="button">简洁</button>';
  return '<div class="drawer-backdrop open" id="drawerBackdrop"><aside class="drawer" role="dialog" aria-modal="true" aria-labelledby="drawerTitle">'
    + '<div class="drawer-head"><div><span class="eyebrow">智能待办</span><h2 id="drawerTitle">' + (isEdit ? '编辑待办' : '新建待办') + '</h2></div><button class="icon-btn" data-action="drawer-close" type="button">×</button></div>'
    + tabs
    + '<div class="drawer-body">'
    + '<div class="drawer-pane" data-pane="quick" style="display:' + (quickActive ? 'block' : 'none') + '"><textarea class="textarea" id="drQuickText" maxlength="500" placeholder="一句话写下要做的事，比如：明天上午9点去图书馆还书"></textarea><div class="mode-row"><span class="muted">建议怎么写</span><div class="segmented" data-field="quickMode">' + quickModeBtns + '</div></div><button class="btn primary block" data-action="parse-quick" type="button">识别并创建</button><p class="hint" style="margin-top:10px">只识别事项、时间和地点；识别后直接建待办并自动生成建议，提醒方式沿用表单里的设置。</p><div id="drQuickNotice" class="form-error" style="display:none"></div></div>'
    + '<div class="drawer-pane" data-pane="form" style="display:' + (formActive ? 'block' : 'none') + '">'
    + '<div id="drFormNotice" class="notice form-notice" style="display:none"></div>'
    + '<div class="field"><label>要做什么</label><input class="input" id="drTitle" value="' + esc(vals.title) + '" placeholder="例如：明天去跑步"></div>'
    + '<div class="field"><label>分类</label><div class="chips" data-field="category">' + categoryChips + '</div></div>'
    + '<div class="field"><label>补充说明（可空）</label><textarea class="textarea" id="drNote" placeholder="比如：想跑 5 公里，膝盖有点不舒服">' + esc(vals.note) + '</textarea></div>'
    + '<div class="field-row"><div class="field"><label>什么时候</label><div class="input-row"><input class="input" id="drDate" type="date" value="' + esc(vals.dueDate) + '"><input class="input" id="drTime" type="time" value="' + esc(vals.dueTime) + '"></div><small>设置后会按所选时间提醒；不设则不提醒</small></div>'
    + '<div class="field"><label>提醒方式</label><div class="segmented" data-field="remind">' + remindBtns + '</div></div></div>'
    + '<div class="field"><label>在哪里（可空）</label><input class="input" id="drPlace" value="' + esc(vals.place) + '" placeholder="例如：学校操场">'
    + '<div class="chips" data-field="place" style="margin-top:8px">' + placeChips + '<button class="chip" data-action="use-location" type="button">使用当前位置</button></div>'
    + '<div class="loc-notice" id="drLocNotice" style="display:none"></div><div id="drGpsHost"></div></div>'
    + '<div class="field"><label>建议怎么写</label><div class="segmented" data-field="mode">' + formModeBtns + '</div></div>'
    + '</div></div>'
    + '<div class="drawer-foot">' + (isEdit ? '<button class="btn ghost danger left" data-action="drawer-delete" type="button">删除</button>' : '') + '<button class="btn ghost" data-action="drawer-close" type="button">取消</button><button class="btn primary" data-action="drawer-save" type="button">保存</button></div>'
    + '</aside></div>';
}

function renderDrawer() {
  const root = $('drawerRoot');
  if (!root) return;
  root.innerHTML = state.drawer.open ? drawerHtml() : '';
}

function openDrawerNew() {
  state.drawer = { open: true, editId: null, entryMode: 'form', parsing: false, locating: false, gpsCandidate: null };
  renderDrawer();
  autofocus($('drTitle'));
}

function openDrawerEdit(id) {
  const todo = state.todos.find((t) => t.id === id);
  if (!todo) { toast('这条待办已经不存在了'); return; }
  state.drawer = { open: true, editId: id, entryMode: 'form', parsing: false, locating: false, gpsCandidate: null };
  renderDrawer();
  autofocus($('drTitle'));
}

function closeDrawer() {
  state.drawer.open = false;
  state.drawer.editId = null;
  state.drawer.parsing = false;
  state.drawer.locating = false;
  state.drawer.gpsCandidate = null;
  const root = $('drawerRoot');
  if (root) root.innerHTML = '';
}

function switchDrawerTab(tab) {
  if (state.drawer.editId) return;
  state.drawer.entryMode = tab === 'quick' ? 'quick' : 'form';
  const root = $('drawerRoot');
  if (!root) return;
  root.querySelectorAll('.drawer-tab').forEach((b) => b.classList.toggle('active', b.dataset.tab === state.drawer.entryMode));
  root.querySelectorAll('.drawer-pane').forEach((p) => { p.style.display = p.dataset.pane === state.drawer.entryMode ? 'block' : 'none'; });
}

function activeValue(container, field, fallback) {
  const scope = container ? container.querySelector('[data-field="' + field + '"]') : document.querySelector('#drawerRoot [data-field="' + field + '"]');
  if (!scope) return fallback;
  const active = scope.querySelector('.active');
  return active ? active.dataset.value : fallback;
}

function readDrawerForm() {
  return {
    title: ($('drTitle') && $('drTitle').value || '').trim(),
    note: ($('drNote') && $('drNote').value || '').trim(),
    dueDate: ($('drDate') && $('drDate').value || ''),
    dueTime: ($('drTime') && $('drTime').value || ''),
    place: ($('drPlace') && $('drPlace').value || '').trim(),
    remind: activeValue($('drawerRoot'), 'remind', 'notify'),
    mode: activeValue($('drawerRoot'), 'mode', 'daily'),
    category: activeValue($('drawerRoot'), 'category', 'other')
  };
}

function composeDueAt(date, time) {
  if (!date || !time) return null;
  const parts = String(date).split('-').map(Number);
  const hm = String(time).split(':').map(Number);
  if (parts.length !== 3 || hm.length !== 2 || parts.some((n) => !Number.isFinite(n)) || hm.some((n) => !Number.isFinite(n))) return null;
  const d = new Date(parts[0], parts[1] - 1, parts[2], hm[0], hm[1], 0, 0);
  const ms = d.getTime();
  return ms > Date.now() ? ms : null;
}

function showFormNotice(text) {
  const el = $('drFormNotice');
  if (!el) return;
  el.textContent = text || '';
  el.style.display = text ? 'block' : 'none';
}

function applyDraftToForm(draft) {
  if (!draft) return;
  if ($('drTitle')) $('drTitle').value = draft.title || '';
  if ($('drDate')) $('drDate').value = draft.dueDate || '';
  if ($('drTime')) $('drTime').value = draft.dueTime || '';
  if ($('drPlace')) $('drPlace').value = draft.place || '';
  const placeGroup = document.querySelector('#drawerRoot .chips[data-field="place"]');
  if (placeGroup) placeGroup.querySelectorAll('[data-action="pick-place"]').forEach((b) => b.classList.toggle('active', b.dataset.value === (draft.place || '')));
}

function draftFromParse(data) {
  const p = data && data.parse;
  if (!p) return null;
  const itemOk = p.item && (p.item.status === 'ok' || p.item.status === 'ambiguous') && p.item.value;
  const timeOk = p.time && p.time.status !== 'missing' && p.time.status !== 'unrecognized' && /^\d{4}-\d{2}-\d{2}$/.test(p.time.date || '');
  const draft = {
    title: itemOk ? String(p.item.value).trim() : '',
    dueDate: timeOk ? p.time.date : '',
    dueTime: timeOk && p.time.status === 'ok' && /^\d{2}:\d{2}$/.test(p.time.time_start || '') ? p.time.time_start : '',
    place: p.location && p.location.status === 'ok' ? String(p.location.value || '').trim() : '',
    recognized: []
  };
  if (draft.title) draft.recognized.push('事项');
  if (draft.dueDate) draft.recognized.push('日期');
  if (draft.dueTime) draft.recognized.push('时间');
  if (draft.place) draft.recognized.push('地点');
  return { action: p.overall_action, draft, question: (p.time && p.time.clarification_question) || '能再具体说一点吗？' };
}

async function parseInput(raw) {
  if (!raw || !raw.trim()) return { ok: false, message: '先写一句要做的事' };
  if (Array.from(raw).length > 500) return { ok: false, message: '一句话最多 500 字' };
  const r = await api('parse', { method: 'POST', body: { inputText: raw } });
  if (!r.ok) return { ok: false, message: r.error || '解析失败' };
  const parsed = draftFromParse(r.data);
  if (!parsed) return { ok: false, message: '解析结果格式不对，请手动填写' };
  return Object.assign({ ok: true }, parsed);
}

async function createTodoFromDraft(raw, draft, mode, remind, category) {
  const rawTrim = String(raw || '').trim();
  const title = rawTrim && rawTrim.length <= 60 ? rawTrim : String((draft && draft.title) || '').trim();
  if (!title) return null;
  const dueAt = draft && draft.dueDate && draft.dueTime ? composeDueAt(draft.dueDate, draft.dueTime) : null;
  const r = await api('todos', { method: 'POST', body: { title, note: '', dueAt, place: (draft && draft.place) || '', remind: remind || 'notify', mode: mode === 'compact' ? 'compact' : 'daily', category: category || 'other' } });
  if (!r.ok) { toast(r.error || '创建失败'); return null; }
  return r.todo;
}

async function quickCreateFromCard() {
  const input = $('quickInput');
  const notice = $('quickNotice');
  const raw = input ? input.value.trim() : '';
  const mode = activeValue(document.querySelector('.quick-card'), 'quickMode', 'daily');
  const showNotice = (text) => { if (!notice) return; notice.textContent = text || ''; notice.style.display = text ? 'block' : 'none'; };
  if (!raw) { showNotice('先写一句要做的事'); return; }
  showNotice('');
  const btn = document.querySelector('[data-action="quick-create"]');
  if (btn) { btn.disabled = true; btn.textContent = '识别中…'; }
  const res = await parseInput(raw);
  if (btn) { btn.disabled = false; btn.textContent = '识别并建单'; }
  if (!res.ok) { showNotice(res.message); return; }
  if (res.action === 'create') {
    if (!res.draft.title) { openDrawerNew(); applyDraftToForm(res.draft); switchDrawerTab('form'); showFormNotice('没听清要做什么，先手动填一下'); return; }
    const todo = await createTodoFromDraft(raw, res.draft, mode, 'notify', 'other');
    if (!todo) return;
    if (input) input.value = '';
    toast('已创建待办，正在生成建议');
    await loadTodos();
    render();
    syncReminders();
    generateAdvice(todo);
  } else if (res.action === 'clarify') {
    openDrawerNew();
    applyDraftToForm(res.draft);
    switchDrawerTab('form');
    showFormNotice('需要你补一句：' + res.question + (res.draft.recognized.length ? '（已识别：' + res.draft.recognized.join('、') + '）' : ''));
  } else {
    showNotice('没听清，换句话试试');
  }
}

async function parseQuickInDrawer() {
  if (state.drawer.parsing) return;
  const rawEl = $('drQuickText');
  const raw = rawEl ? rawEl.value.trim() : '';
  const notice = $('drQuickNotice');
  const showNotice = (text) => { if (!notice) return; notice.textContent = text || ''; notice.style.display = text ? 'block' : 'none'; };
  if (!raw) { showNotice('先写一句要做的事'); return; }
  state.drawer.parsing = true;
  showNotice('');
  const btn = document.querySelector('#drawerRoot [data-action="parse-quick"]');
  if (btn) { btn.disabled = true; btn.textContent = '识别中…'; }
  const res = await parseInput(raw);
  state.drawer.parsing = false;
  if (btn) { btn.disabled = false; btn.textContent = '识别并创建'; }
  if (!res.ok) { showNotice(res.message); return; }
  if (res.action === 'create') {
    if (!res.draft.title) { applyDraftToForm(res.draft); switchDrawerTab('form'); showFormNotice('没听清要做什么，先手动填一下'); return; }
    const vals = readDrawerForm();
    const mode = activeValue(document.querySelector('#drawerRoot .drawer-pane[data-pane="quick"]'), 'quickMode', 'daily');
    const todo = await createTodoFromDraft(raw, res.draft, mode, vals.remind, vals.category);
    if (!todo) return;
    closeDrawer();
    toast('已创建待办，正在生成建议');
    await loadTodos();
    render();
    syncReminders();
    generateAdvice(todo);
  } else if (res.action === 'clarify') {
    applyDraftToForm(res.draft);
    switchDrawerTab('form');
    showFormNotice('需要你补一句：' + res.question + (res.draft.recognized.length ? '（已识别：' + res.draft.recognized.join('、') + '）' : ''));
  } else {
    showNotice('没听清，换句话试试');
  }
}

async function saveDrawer() {
  const isEdit = !!state.drawer.editId;
  const vals = readDrawerForm();
  if (!vals.title) { toast('先写一句要做什么'); return; }
  if (vals.dueDate && !vals.dueTime) { toast('选了日期还要选时间；不想提醒就清除时间'); return; }
  const dueAt = vals.dueDate && vals.dueTime ? composeDueAt(vals.dueDate, vals.dueTime) : null;
  if ((vals.dueDate || vals.dueTime) && !dueAt) { toast('提醒时间要晚于现在'); return; }
  const payload = { title: vals.title, note: vals.note, dueAt, place: vals.place, remind: vals.remind, mode: vals.mode, category: vals.category };
  const r = isEdit
    ? await api('todos/' + encodeURIComponent(state.drawer.editId), { method: 'PUT', body: payload })
    : await api('todos', { method: 'POST', body: payload });
  if (!r.ok) { toast(r.error || '保存失败'); return; }
  const todo = r.todo;
  closeDrawer();
  await loadTodos();
  render();
  syncReminders();
  if (dueAt) requestNotificationPermission();
  if (isEdit) toast('已保存');
  else { toast('已创建待办，正在生成建议'); generateAdvice(todo); }
}

async function deleteDrawerTodo() {
  const id = state.drawer.editId;
  if (!id) return;
  if (!window.confirm('删除这条待办和它的建议吗？')) return;
  const r = await api('todos/' + encodeURIComponent(id), { method: 'DELETE' });
  if (!r.ok) { toast(r.error || '删除失败'); return; }
  closeDrawer();
  await loadTodos();
  render();
  syncReminders();
  toast('已删除');
}

/* ================= 定位（浏览器 + 后端代理附近场所） ================= */

function setLocNotice(text, bad) {
  const el = $('drLocNotice');
  if (!el) return;
  el.textContent = text || '';
  el.style.display = text ? 'block' : 'none';
  el.classList.toggle('bad', !!bad);
}

function renderGpsCandidates() {
  const host = $('drGpsHost');
  if (!host) return;
  const cand = state.drawer.gpsCandidate;
  if (!cand) { host.innerHTML = ''; return; }
  const chips = (cand.candidates || []).map((c) => '<button class="chip" data-action="pick-gps" data-value="' + esc(c.label) + '" type="button">' + esc(c.label) + '</button>').join('');
  host.innerHTML = '<div class="gps-panel"><p class="hint">当前位置候选：可点选填入，或直接手填地点。</p><div class="gps-candidates"><button class="chip" data-action="pick-gps" data-value="' + esc(cand.label) + '" type="button">' + esc(cand.label) + '</button>' + chips + '</div></div>';
}

function browserLocation(timeoutMs) {
  return new Promise((resolve, reject) => {
    if (!navigator.geolocation) { reject(new Error('当前浏览器不支持定位')); return; }
    navigator.geolocation.getCurrentPosition(resolve, reject, { enableHighAccuracy: false, timeout: timeoutMs || 15000, maximumAge: 60000 });
  });
}

function distanceMeters(lat1, lng1, lat2, lng2) {
  const rad = (v) => Number(v) * Math.PI / 180;
  const a = Math.pow(Math.sin(rad(lat2 - lat1) / 2), 2) + Math.cos(rad(lat1)) * Math.cos(rad(lat2)) * Math.pow(Math.sin(rad(lng2 - lng1) / 2), 2);
  return 6371000 * 2 * Math.asin(Math.sqrt(Math.min(1, a)));
}

async function useCurrentLocation() {
  if (state.drawer.locating) return;
  state.drawer.locating = true;
  setLocNotice('正在获取当前位置…', false);
  try {
    const pos = await browserLocation(15000);
    const lat = pos.coords.latitude;
    const lng = pos.coords.longitude;
    const accuracy = Number(pos.coords.accuracy) || 0;
    const label = '当前位置（' + Number(lat).toFixed(5) + ', ' + Number(lng).toFixed(5) + '）';
    const placeInput = $('drPlace');
    const current = placeInput ? placeInput.value.trim() : '';
    if (!current && placeInput) placeInput.value = label;
    setLocNotice(current ? '已取到当前位置候选；你已填写的地点保持不变，可点下方候选填入。' : '已填入当前位置坐标；可在下方选择附近场所或手动修改。', false);
    state.drawer.gpsCandidate = { label, candidates: [] };
    renderGpsCandidates();
    const r = await api('location/nearby?lat=' + encodeURIComponent(lat) + '&lng=' + encodeURIComponent(lng) + '&radius=1000');
    if (r.ok && r.origin) {
      const origin = r.origin;
      const list = (r.pois || []).filter((p) => p && p.name && Number.isFinite(Number(p.lat)) && Number.isFinite(Number(p.lng)))
        .map((p) => ({ label: String(p.name).trim(), distance: distanceMeters(Number(origin.lat), Number(origin.lng), Number(p.lat), Number(p.lng)) }))
        .filter((p) => p.distance <= 1000)
        .sort((a, b) => a.distance - b.distance)
        .filter((p, i, arr) => arr.findIndex((x) => x.label === p.label) === i)
        .slice(0, 8);
      state.drawer.gpsCandidate = { label, candidates: list };
      renderGpsCandidates();
      if (!list.length) setLocNotice('附近未找到具体场所，可手填地点或选择常用地点。', false);
    }
  } catch (e) {
    const msg = e && e.code === 1 ? '定位权限被拒绝' : (e && e.code === 3 ? '定位超时' : '当前浏览器无法获取位置');
    setLocNotice(msg + '，可以手填地点或选择常用地点。', true);
  } finally {
    state.drawer.locating = false;
  }
}

/* ================= 浏览器提醒 ================= */

function clearReminders() {
  reminderTimers.forEach((timer) => clearTimeout(timer));
  reminderTimers = [];
}

function beep(times) {
  try {
    const Ctx = window.AudioContext || window.webkitAudioContext;
    if (!Ctx) return;
    const ctx = new Ctx();
    let done = 0;
    const play = () => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.value = 880;
      gain.gain.value = 0.08;
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start();
      setTimeout(() => {
        try { osc.stop(); } catch (e) { /* ignore */ }
        done += 1;
        if (done < times) setTimeout(play, 260);
        else setTimeout(() => { try { ctx.close(); } catch (e) { /* ignore */ } }, 300);
      }, 520);
    };
    play();
  } catch (e) { /* ignore */ }
}

function fireReminder(id) {
  const todo = state.todos.find((t) => t.id === id);
  if (!todo || todo.status !== 'open') return;
  if ('Notification' in window && Notification.permission === 'granted') {
    try { new Notification('三猫工具箱提醒', { body: todo.title }); } catch (e) { toast('待办到时间了：' + todo.title, 5000); }
  } else toast('待办到时间了：' + todo.title, 5000);
  if (todo.remind === 'sound' || todo.remind === 'alarm') beep(todo.remind === 'alarm' ? 3 : 1);
}

function syncReminders() {
  clearReminders();
  const now = Date.now();
  const maxDelay = 2147483000;
  state.todos.forEach((todo) => {
    if (!todo || todo.status !== 'open' || !todo.dueAt) return;
    const due = Number(todo.dueAt);
    if (!Number.isFinite(due)) return;
    const delay = due - now;
    if (delay <= 0) return;
    const wait = Math.min(delay, maxDelay);
    const timer = setTimeout(() => { if (delay > maxDelay) syncReminders(); else fireReminder(todo.id); }, wait);
    reminderTimers.push(timer);
  });
}

function requestNotificationPermission() {
  if (!('Notification' in window)) return;
  if (Notification.permission === 'default') {
    Notification.requestPermission().then((p) => { if (p !== 'granted') toast('没给通知权限，到点可能不会响'); }).catch(() => {});
  }
}

/* ================= 事件处理 ================= */

async function handleAction(action, el) {
  switch (action) {
    case 'go': await openPage(el.dataset.page); break;
    case 'user-chip': if (isLoggedIn()) await openPage('settings'); else openAuthModal('login'); break;
    case 'new-todo': openDrawerNew(); break;
    case 'edit-todo': openDrawerEdit(el.dataset.id); break;
    case 'toggle-todo': await toggleTodo(el.dataset.id); break;
    case 'delete-todo': await deleteTodo(el.dataset.id); break;
    case 'regenerate-todo': {
      const t = state.todos.find((x) => x.id === el.dataset.id);
      if (t) await generateAdvice(t);
      break;
    }
    case 'quick-create': await quickCreateFromCard(); break;
    case 'load-demo': await loadDemo(); break;
    case 'clear-demo': await clearDemo(); break;
    case 'refresh-lexicon': await loadLexicon(); break;
    case 'lex-add': openLexModal(null); break;
    case 'lex-edit': openLexModal(el.dataset.id); break;
    case 'lex-delete': await deleteLexEntry(el.dataset.id); break;
    case 'lex-save': await saveLexModal(); break;
    case 'refresh-kb': await loadKb(); break;
    case 'kb-upload': openKbModal(); break;
    case 'kb-delete': await deleteKbDoc(el.dataset.id); break;
    case 'kb-search': await searchKb(); break;
    case 'kb-save': await saveKbModal(); break;
    case 'save-settings': await saveSettings(); break;
    case 'test-settings': await testSettings(); break;
    case 'recheck-account': await recheckAccount(); break;
    case 'logout': await doLogout(); break;
    case 'open-login': openAuthModal('login'); break;
    case 'open-register': openAuthModal('register'); break;
    case 'auth-submit': await submitAuth(); break;
    case 'auth-switch': openAuthModal(el.dataset.mode); break;
    case 'close-modal': closeModal(); break;
    case 'drawer-close': closeDrawer(); break;
    case 'drawer-save': await saveDrawer(); break;
    case 'drawer-delete': await deleteDrawerTodo(); break;
    case 'drawer-tab': switchDrawerTab(el.dataset.tab); break;
    case 'parse-quick': await parseQuickInDrawer(); break;
    case 'select-option': {
      const group = el.closest('.segmented, .chips');
      if (group) group.querySelectorAll('[data-action="select-option"]').forEach((b) => b.classList.toggle('active', b === el));
      break;
    }
    case 'pick-place': {
      const input = $('drPlace');
      if (input) input.value = el.dataset.value || '';
      const group = el.closest('.chips');
      if (group) group.querySelectorAll('[data-action="pick-place"]').forEach((b) => b.classList.toggle('active', b === el));
      state.drawer.gpsCandidate = null;
      renderGpsCandidates();
      break;
    }
    case 'pick-gps': {
      const input = $('drPlace');
      if (input) input.value = el.dataset.value || '';
      setLocNotice('已填入候选地点：' + (el.dataset.value || ''), false);
      break;
    }
    case 'use-location': await useCurrentLocation(); break;
    default: break;
  }
}

function bindEvents() {
  document.querySelectorAll('.nav-item').forEach((btn) => {
    btn.addEventListener('click', () => { openPage(btn.dataset.page).catch((e) => toast((e && e.message) || '操作失败')); });
  });
  document.addEventListener('click', (e) => {
    const target = e.target;
    if (!(target instanceof Element)) return;
    if (target.classList.contains('drawer-backdrop')) { closeDrawer(); return; }
    if (target.classList.contains('modal-backdrop')) { closeModal(); return; }
    const el = target.closest('[data-action]');
    if (!el) return;
    Promise.resolve(handleAction(el.dataset.action, el)).catch((err) => {
      console.error('[pc] action failed', el.dataset.action, err);
      toast((err && err.message) || '操作失败，稍后再试');
    });
  });
  document.addEventListener('change', (e) => {
    const target = e.target;
    if (target && target.id === 'kbFile') onKbFileChange(target);
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      if (state.authModal || state.lexModal || state.kbModal) closeModal();
      else if (state.drawer.open) closeDrawer();
    }
    if (e.key === 'Enter' && (state.authModal === 'login' || state.authModal === 'register')) {
      const target = e.target;
      if (target && target.tagName === 'INPUT') { e.preventDefault(); submitAuth(); }
    }
  });
}

/* ================= 启动 ================= */

async function boot() {
  bindEvents();
  await loadSettings();
  const meOk = await loadMe();
  await runSelfCheck(false);
  if (isLoggedIn() && meOk) await Promise.all([loadTodos(), loadLexicon()]);
  render();
  syncReminders();
  if (state.page === 'work') maybeAutoGenerate();
  if (state.page === 'kb') loadKb();
}

boot().catch((e) => {
  console.error('[pc] boot failed', e);
  const host = $('pageHost');
  if (host) host.innerHTML = '<div class="card empty-card"><h2>页面启动失败</h2><p>' + esc((e && e.message) || '未知错误') + '</p></div>';
});
