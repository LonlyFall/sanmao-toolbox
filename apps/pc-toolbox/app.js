/**
 * 三猫工具箱 · 电脑端 Web
 * ------------------------------------------------------------------
 * 与手机 App 共用同一套业务模块（store / api / harness / 统计 / 解析），
 * 这里只重写桌面端布局与交互。待办数据保存在浏览器 localStorage，
 * 账号、词典、知识库与天气走电脑上的工具网关，模型走模型服务。
 */

import * as todoStore from '../random-alarm-toolbox/common/store/todo-store.js';
import * as auth from '../random-alarm-toolbox/common/store/auth-store.js';
import * as lex from '../random-alarm-toolbox/common/store/lexicon-store.js';
import * as kb from '../random-alarm-toolbox/common/store/kb-store.js';
import { postJSON, getJSON } from '../random-alarm-toolbox/common/agent/http.js';
import { createAgent } from '../random-alarm-toolbox/common/agent/llm/client.js';
import { parseRich } from '../random-alarm-toolbox/common/agent/llm/rich.js';
import {
  buildTodoStats,
  TODO_CATEGORIES,
  normalizeCategory
} from '../random-alarm-toolbox/common/analytics/todo-stats.js';
import * as parseApi from '../random-alarm-toolbox/common/agent/parse/todo-parse-api.js';
import * as geo from '../random-alarm-toolbox/common/location/current.js';
import {
  signIn,
  signUp,
  verify,
  signOut
} from '../random-alarm-toolbox/common/agent/api/auth.js';
import {
  validatePhone,
  validateUsername,
  validatePassword,
  errorText as userErrorText
} from '../random-alarm-toolbox/common/agent/api/user-api.js';
import {
  TYPES,
  validateEntry,
  parseTagsText,
  entryTypeLabel,
  errorText as lexErrorText
} from '../random-alarm-toolbox/common/agent/api/lexicon-api.js';
import * as kbApi from '../random-alarm-toolbox/common/agent/api/kb-api.js';
import { runSelfCheck, statusText } from '../random-alarm-toolbox/common/agent/connectivity.js';

const WEEK = ['星期日', '星期一', '星期二', '星期三', '星期四', '星期五', '星期六'];

const PAGE_META = {
  work: { title: '待办工作台', sub: '待办、建议与一句话建单集中在同一个工作台' },
  stats: { title: '待办统计', sub: '完成率、待办状态与分类完成情况' },
  lexicon: { title: '地点词典', sub: '管理地点词条，多台设备以电脑上的版本为准' },
  kb: { title: '知识库', sub: '上传纯文本文档，检索只查你自己账号的内容' },
  settings: { title: '连接与账号', sub: '模型、网关与账号连接设置' }
};

const TODO_ERROR_TEXT = {
  NO_CONFIG: '还没配置模型地址',
  MODEL_UNREACHABLE: '连不上电脑上的模型服务，检查地址和是否已启动',
  MODEL_NOT_READY: '模型还没加载完，稍后再试',
  MODEL_TIMEOUT: '模型响应太慢，稍后重试',
  MAX_ROUNDS: '这次没想出合适建议，可以稍后重试',
  BAD_RESPONSE: '模型返回的格式不对',
  NO_WEATHER_DATA: '模型没查天气却写了天气数据，已拦下，重试一次',
  INTERRUPTED: '上次没生成完，重试一下'
};

const REMIND_MODES = [
  { id: 'notify', name: '通知' },
  { id: 'sound', name: '提示音' },
  { id: 'alarm', name: '闹钟' }
];

const ui = {
  page: 'work',
  conn: { model: 'unconfigured', gateway: 'unconfigured' },
  probe: null,
  authModal: null,
  lexModal: null,
  kbModal: null,
  kbNotice: '',
  kbSearchError: '',
  authBusy: false,
  drawer: {
    open: false,
    editId: null,
    entryMode: 'form',
    parsing: false,
    locating: false,
    gpsCandidate: null
  }
};

let toastTimer = null;
let authCheckPromise = null;
let probeBusy = false;
let reminderTimers = [];
let syncReminderTimer = null;

/* ================= 基础工具 ================= */

function $(id) {
  return document.getElementById(id);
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

function two(n) {
  return String(n).padStart(2, '0');
}

function isoLocal(d) {
  return d.getFullYear() + '-' + two(d.getMonth() + 1) + '-' + two(d.getDate());
}

function config() {
  return todoStore.state.config;
}

function baseUrl() {
  return String(config().gatewayBase || '').trim();
}

function isLoggedIn() {
  return !!auth.state.token;
}

function dueText(ts) {
  const d = new Date(Number(ts));
  const now = new Date();
  const same = (a, b) => a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
  const hm = two(d.getHours()) + ':' + two(d.getMinutes());
  if (same(d, now)) return '今天 ' + hm;
  const tmr = new Date(now.getTime() + 86400000);
  if (same(d, tmr)) return '明天 ' + hm;
  return d.getMonth() + 1 + '/' + d.getDate() + ' ' + hm;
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

function modeTag(t) {
  return t && t.mode === 'compact' ? '简洁' : '日常';
}

function shortPlace(p) {
  return geo.shortPlaceName(p);
}

function userErrorTextFallback(code) {
  return userErrorText(code || 'NETWORK');
}

function todoErrorText(sug) {
  return TODO_ERROR_TEXT[sug && sug.errorCode] || '生成失败，稍后重试';
}

function traceText(sug) {
  const t = (sug && sug.trace) || {};
  const parts = [];
  parts.push(t.toolCalls && t.toolCalls.length ? '查了天气' : '直接回答');
  if (t.degraded) parts.push('已降级');
  if (t.latencyMs) parts.push((t.latencyMs / 1000).toFixed(1) + 's');
  return parts.join(' · ');
}

function richHtml(content) {
  const lines = parseRich(content || '');
  if (!lines.length) return '';
  return lines.map((line) => {
    const segs = line.map((seg) => seg.bold ? '<strong>' + esc(seg.text) + '</strong>' : esc(seg.text)).join('');
    return '<div class="sug-line">' + segs + '</div>';
  }).join('');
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
  if (!/^\d{11}$/.test(p)) return p;
  return p.slice(0, 3) + '****' + p.slice(-4);
}

function accountStatusShort() {
  const map = {
    active: '已登录',
    saved: '待校验',
    offline: '离线',
    expired: '已过期',
    no_gateway: '未填网关',
    anonymous: '未登录'
  };
  return map[auth.state.status] || '未登录';
}

function accountStatusText() {
  const map = {
    active: '已登录，token 已保存在本机',
    saved: '已保存登录，正在校验…',
    offline: '暂时连不上网关，登录状态已保留，可稍后重新校验',
    expired: '登录已过期，请重新登录',
    no_gateway: '还没填网关地址，无法校验登录',
    anonymous: ''
  };
  return map[auth.state.status] || '';
}

/* ================= 连接状态 ================= */

function dotClass(kind) {
  if (kind === 'ok') return 'ok';
  if (!kind || kind === 'checking' || kind === 'unconfigured') return '';
  if (kind === 'no_model' || kind === 'not_ready' || kind === 'not_service') return 'warn';
  return 'bad';
}

function connShort(kind) {
  if (!kind || kind === 'unconfigured') return '未配置';
  if (kind === 'checking') return '检测中';
  return statusText({ kind: kind });
}

function connPillText(label, kind) {
  if (!kind || kind === 'unconfigured') return label + ' 未配置';
  if (kind === 'checking') return label + ' 检测中';
  return label + ' ' + statusText({ kind: kind });
}

function connRowsHtml() {
  const c = config();
  return ''
    + '<div class="conn-row"><i class="dot ' + dotClass(ui.conn.model) + '"></i><div><strong>本地模型</strong><small>' + esc(connShort(ui.conn.model)) + ' · ' + esc(c.modelName || 'qwen3.5-9b') + '</small></div></div>'
    + '<div class="conn-row"><i class="dot ' + dotClass(ui.conn.gateway) + '"></i><div><strong>工具网关</strong><small>' + esc(connShort(ui.conn.gateway)) + ' · ' + esc(c.gatewayBase || '未配置') + '</small></div></div>'
    + '<div class="conn-row"><i class="dot"></i><div><strong>城市</strong><small>' + esc(c.city || '广州') + '</small></div></div>';
}

function refreshConnHost() {
  const host = $('workConnHost');
  if (host) host.innerHTML = connRowsHtml();
}

function renderTopbar() {
  const user = auth.state.user;
  const logged = isLoggedIn();
  const actions = $('topActions');
  if (!actions) return;
  actions.innerHTML = ''
    + '<span class="status-pill"><i class="dot ' + dotClass(ui.conn.model) + '"></i>' + esc(connPillText('模型', ui.conn.model)) + '</span>'
    + '<span class="status-pill"><i class="dot ' + dotClass(ui.conn.gateway) + '"></i>' + esc(connPillText('网关', ui.conn.gateway)) + '</span>'
    + '<span class="city-pill">' + esc(config().city || '广州') + '</span>'
    + '<button class="user-chip" data-action="user-chip" type="button"><span class="avatar">' + esc(logged ? avatarText(user) : '猫') + '</span><span>' + esc(logged ? displayName(user) : '未登录') + '<small>' + esc(logged ? accountStatusShort() : '点击登录') + '</small></span></button>';
}

function renderNav() {
  document.querySelectorAll('.nav-item').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.page === ui.page);
  });
  const count = $('navTodoCount');
  if (count) count.textContent = todoStore.state.todos.length ? String(todoStore.state.todos.length) : '';
}

function renderProbe(report) {
  if (!report) return '';
  const model = report.model || {};
  const gateway = report.gateway || {};
  return ''
    + '<div class="probe">'
    + '<div class="conn-row"><i class="dot ' + dotClass(model.kind) + '"></i><div><strong>模型服务</strong><small>' + esc(statusText({ kind: model.kind })) + (model.detail ? ' · ' + esc(model.detail) : '') + '</small></div></div>'
    + '<div class="conn-row"><i class="dot ' + dotClass(gateway.kind) + '"></i><div><strong>工具网关</strong><small>' + esc(statusText({ kind: gateway.kind })) + (gateway.detail ? ' · ' + esc(gateway.detail) : '') + '</small></div></div>'
    + '<p class="hint">' + esc(report.advice || '') + '</p>'
    + (report.suggestion ? '<p class="hint">建议：' + esc(report.suggestion.label || '') + '</p>' : '')
    + '</div>';
}

async function probeConnectivity() {
  const c = config();
  if (!c.modelBase || !c.gatewayBase) {
    ui.conn = { model: 'unconfigured', gateway: 'unconfigured' };
    renderTopbar();
    refreshConnHost();
    return;
  }
  if (probeBusy) return;
  probeBusy = true;
  ui.conn = { model: 'checking', gateway: 'checking' };
  renderTopbar();
  refreshConnHost();
  try {
    const report = await runSelfCheck({
      modelBase: c.modelBase.replace(/\/+$/, ''),
      modelName: c.modelName || 'qwen3.5-9b',
      gatewayBase: c.gatewayBase.replace(/\/+$/, ''),
      get: getJSON,
      timeoutMs: 6000
    });
    ui.conn = { model: report.model.kind, gateway: report.gateway.kind, report };
    if (ui.page === 'settings') {
      ui.probe = report;
      const ph = $('probeHost');
      if (ph) ph.innerHTML = renderProbe(report);
    }
  } catch (e) {
    ui.conn = { model: 'unreachable', gateway: 'unreachable' };
  }
  probeBusy = false;
  renderTopbar();
  refreshConnHost();
}

/* ================= 待办建议 ================= */

function render() {
  const quickEl = $('quickInput');
  const quickVal = quickEl ? quickEl.value : null;
  renderNav();
  renderTopbar();
  renderPage();
  if (quickVal !== null && ui.page === 'work') {
    const el = $('quickInput');
    if (el) el.value = quickVal;
  }
}

function renderIfWork() {
  if (ui.page === 'work') render();
  else renderNav();
}

async function generateAdvice(todo) {
  if (!todo || (todo.suggestion && todo.suggestion.state === 'pending')) return;
  if (!todoStore.isConfigured()) {
    todoStore.setSuggestion(todo.id, { state: 'failed', errorCode: 'NO_CONFIG', createdAt: Date.now() });
    renderIfWork();
    return;
  }
  todoStore.setSuggestion(todo.id, { state: 'pending', createdAt: Date.now() });
  renderIfWork();

  const cfg = config();
  const now = new Date();
  const agent = createAgent({
    modelBase: cfg.modelBase,
    modelName: cfg.modelName || 'qwen3.5-9b',
    gatewayBase: cfg.gatewayBase,
    city: cfg.city || '广州',
    today: isoLocal(now),
    weekday: WEEK[now.getDay()],
    tone: cfg.adviceTone === 'B' ? 'B' : 'A',
    postJSON
  });

  let r;
  try {
    r = await agent.suggest(
      { title: todo.title, note: todo.note, place: todo.place, dueAt: todo.dueAt },
      { mode: todo.mode === 'compact' ? 'compact' : 'daily' }
    );
  } catch (e) {
    r = { ok: false, errorCode: 'MODEL_UNREACHABLE', trace: {} };
  }

  if (r.ok) {
    todoStore.setSuggestion(todo.id, { state: 'ok', content: r.content, trace: r.trace, createdAt: Date.now() });
  } else {
    todoStore.setSuggestion(todo.id, { state: 'failed', errorCode: r.errorCode || 'MODEL_UNREACHABLE', trace: r.trace, createdAt: Date.now() });
  }
  renderIfWork();
}

function maybeAutoGenerate() {
  if (!todoStore.isConfigured()) return;
  todoStore.state.todos
    .filter((t) => t && t.status === 'open' && !t.suggestion)
    .forEach((t) => { generateAdvice(t); });
}

/* ================= 提醒（浏览器能力） ================= */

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
  const todo = todoStore.find(id);
  if (!todo || todo.status !== 'open') return;
  const title = '三猫工具箱提醒';
  const body = todo.title;
  if ('Notification' in window && Notification.permission === 'granted') {
    try { new Notification(title, { body }); } catch (e) { toast('待办到时间了：' + todo.title, 5000); }
  } else {
    toast('待办到时间了：' + todo.title, 5000);
  }
  if (todo.remind === 'sound' || todo.remind === 'alarm') beep(todo.remind === 'alarm' ? 3 : 1);
}

function syncReminders() {
  clearReminders();
  const now = Date.now();
  const maxDelay = 2147483000;
  (todoStore.state.todos || []).forEach((todo) => {
    if (!todo || todo.status !== 'open' || !todo.dueAt) return;
    const due = Number(todo.dueAt);
    if (!Number.isFinite(due)) return;
    const delay = due - now;
    if (delay <= 0) return;
    const wait = Math.min(delay, maxDelay);
    const timer = setTimeout(() => {
      if (delay > maxDelay) { syncReminders(); return; }
      fireReminder(todo.id);
    }, wait);
    reminderTimers.push(timer);
  });
}

function requestNotificationPermission() {
  if (!('Notification' in window)) return;
  if (Notification.permission === 'default') {
    Notification.requestPermission().then((p) => {
      if (p !== 'granted') toast('没给通知权限，到点可能不会响');
    }).catch(() => {});
  }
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
    + '<div class="todo-meta">'
    + (due ? '<span>' + esc(due) + '</span>' : '')
    + (place ? '<span>· ' + esc(place) + '</span>' : '')
    + (due ? '<span>· ' + esc(remindText(todo.remind)) + '</span>' : '')
    + '<span class="tag">' + esc(modeTag(todo)) + '</span>'
    + '</div>' + advice + '</article>';
}

function workHtml() {
  const todos = todoStore.state.todos;
  const st = buildTodoStats(todos);
  const pct = st.total ? Math.round(st.completionRate * 100) : 0;
  const configured = todoStore.isConfigured();

  const banner = configured ? '' : '<button class="banner" data-action="go" data-page="settings" type="button">还没配置模型地址，点这里设置</button>';
  const overview = todos.length
    ? '<div class="card overview-card"><div class="overview-head"><div><span class="eyebrow">待办概览</span><h2>完成进度</h2></div><button class="link" data-action="go" data-page="stats" type="button">查看统计 →</button></div>'
      + '<div class="overview-body"><div class="big-pct">' + pct + '<span>%</span></div><div class="overview-info"><div class="stat-line"><strong>已完成 ' + st.done + ' / ' + st.total + ' 条</strong><span>待完成 ' + st.open + ' 条 · 已超期 ' + st.overdue + ' 条</span></div><div class="progress"><i style="width:' + pct + '%"></i></div></div></div></div>'
    : '';

  const list = todos.length
    ? todos.map(todoCardHtml).join('')
    : '<div class="card empty-card"><div class="empty-icon">＋</div><h2>还没有待办</h2><p>写一件要做的事，比如「明天去跑步」</p><div class="actions"><button class="btn primary" data-action="new-todo" type="button">新建第一条待办</button></div></div>';

  const quickCard = '<div class="card quick-card"><div class="card-head"><h3>一句话建单</h3><span class="tag green">识别后直接建单</span></div>'
    + '<textarea id="quickInput" placeholder="一句话写下要做的事，比如：明天上午9点去图书馆还书" maxlength="500"></textarea>'
    + '<div class="mode-row"><span class="muted">建议怎么写</span><div class="segmented" data-field="quickMode"><button class="active" data-action="select-option" data-value="daily" type="button">日常</button><button data-action="select-option" data-value="compact" type="button">简洁</button></div></div>'
    + '<button class="btn primary block" data-action="quick-create" type="button">识别并建单</button>'
    + '<p class="hint" style="margin-top:10px">只识别事项、时间和地点；识别后直接建待办并自动生成建议，提醒方式沿用表单里的设置。</p>'
    + '<div id="quickNotice" class="form-error" style="display:none"></div></div>';

  const connCard = '<div class="card conn-card"><div class="card-head"><h3>连接状态</h3><button class="link" data-action="go" data-page="settings" type="button">连接设置 →</button></div><div id="workConnHost">' + connRowsHtml() + '</div></div>';

  return '<div class="work-grid"><div class="col-main">' + banner + overview
    + '<div class="section-head"><h2>待办列表<small>' + todos.length + ' 条</small></h2><button class="btn primary" data-action="new-todo" type="button">＋ 新建待办</button></div>'
    + '<div class="todo-list">' + list + '</div></div>'
    + '<aside class="col-side">' + quickCard + connCard + '</aside></div>';
}

/* ================= 页面：待办统计 ================= */

function statsHtml() {
  const st = buildTodoStats(todoStore.state.todos);
  if (!st.total) {
    return '<div class="card empty-card"><div class="empty-icon">◔</div><h2>还没有可统计的待办</h2><p>添加待办后，这里会展示完成率和分类分析。</p><div class="actions"><button class="btn primary" data-action="load-demo" type="button">载入示例数据</button></div></div>';
  }
  const donePct = Math.round(st.completionRate * 100);
  const cats = st.activeCategories.map((c) => {
    const pct = Math.round(c.completionRate * 100);
    return '<div class="cat-row"><div class="cat-line"><span class="cat-name"><i style="background:' + c.color + '"></i>' + esc(c.name) + '<small>' + c.total + ' 条</small></span><span class="cat-rate">' + pct + '%</span></div>'
      + '<div class="bar"><i style="width:' + pct + '%;background:' + c.color + '"></i></div>'
      + '<span class="cat-sub">已完成 ' + c.done + ' · 待完成 ' + c.open + '</span></div>';
  }).join('');
  const demoBtn = todoStore.hasDemoTodos() ? '<button class="btn ghost sm" data-action="clear-demo" type="button">清除示例数据</button>' : '';
  return '<div class="stats-grid">'
    + '<div class="card stats-hero"><div class="ring" style="background: conic-gradient(var(--green) 0 ' + donePct + '%, #f0ede7 ' + donePct + '% 100%)"><div class="ring-inner"><strong>' + donePct + '%</strong><span>完成率</span></div></div>'
    + '<div><span class="eyebrow">待办总览</span><h2>已完成 ' + st.done + ' / ' + st.total + '</h2><div class="mini-grid"><div class="mini"><strong>' + st.open + '</strong><span>待完成</span></div><div class="mini"><strong class="warn">' + st.overdue + '</strong><span>已超期</span></div><div class="mini"><strong>' + st.categoryCount + '</strong><span>个分类</span></div></div></div></div>'
    + '<div class="card status-card"><div class="card-head"><h3>完成状态</h3><span class="muted">' + st.done + ' / ' + st.total + '</span></div><div class="stack"><i style="width:' + donePct + '%"></i></div><div class="legend"><span><i class="dot done"></i>已完成 ' + st.done + '</span><span><i class="dot open"></i>待完成 ' + st.open + '</span></div><p class="hint" style="margin-top:12px">已超期 ' + st.overdue + ' 条：截止时间已过但尚未勾选完成。</p></div>'
    + '<div class="card cat-card"><div class="card-head"><h3>分类完成情况</h3><span class="muted">手动分类 · 完成率</span></div><div class="cat-grid">' + cats + '</div><p class="hint" style="margin-top:14px">条形长度表示该分类的完成率；分类可在编辑待办时手动选择。</p></div></div>'
    + '<div class="stats-foot">' + demoBtn + '<span class="hint">统计只读取本机待办数据，不上传；分类是人工选择的，不带自动推断。</span></div>';
}

/* ================= 页面：地点词典 / 知识库 ================= */

function loginPrompt(title, text) {
  return '<div class="card login-prompt"><span class="eyebrow">' + esc(title) + '</span><h2>登录后使用</h2><p>' + esc(text) + '</p><div class="actions"><button class="btn primary" data-action="open-login" type="button">去登录</button><button class="btn ghost" data-action="open-register" type="button">注册账号</button><button class="btn ghost" data-action="go" data-page="settings" type="button">连接设置</button></div></div>';
}

function lexiconHtml() {
  if (!isLoggedIn()) return loginPrompt('地点词典', '登录后才能同步和管理电脑上的词条；词库按账号隔离，多台设备以电脑上的版本为准。');
  const st = lex.state;
  const entries = st.lexicon.entries || [];
  if (st.status === 'loading' && !entries.length) return '<div class="card loading-box"><span class="loading-dot"></span>正在从电脑同步词库…</div>';
  let notice = '';
  if (st.status === 'offline') notice = '<div class="notice bad">' + esc(st.error || '暂时连不上电脑') + '，先显示上次同步的词库。<button class="link" data-action="refresh-lexicon" type="button">重试</button></div>';
  else if (st.status === 'error') notice = '<div class="notice bad">' + esc(st.error || '暂时读不到词典') + ' <button class="link" data-action="refresh-lexicon" type="button">重试</button></div>';
  const statusLabel = st.status === 'ready' ? '已同步' : st.status === 'loading' ? '同步中' : st.status === 'offline' ? '离线' : st.status === 'error' ? '读取失败' : '未同步';
  const rows = entries.length ? entries.map((e) => '<tr>'
    + '<td class="cell-strong">' + esc(e.term) + '</td>'
    + '<td><span class="tag green">' + esc(entryTypeLabel(e.type)) + '</span></td>'
    + '<td>' + esc(e.meaning) + '</td>'
    + '<td>' + (e.tags && e.tags.length ? e.tags.map((t) => '<span class="chip" style="margin-right:4px">' + esc(t) + '</span>').join('') : '<span class="muted">—</span>') + '</td>'
    + '<td class="muted">v' + esc(e.version || 1) + '</td>'
    + '<td class="cell-actions"><button class="link" data-action="lex-edit" data-id="' + esc(e.id) + '" type="button">编辑</button><button class="link danger" data-action="lex-delete" data-id="' + esc(e.id) + '" type="button">删除</button></td></tr>').join('')
    : '<tr><td colspan="6" class="table-empty">还没有词条，点「新增词条」添加一个</td></tr>';
  return notice
    + '<div class="card summary-card"><div class="summary-main"><span class="eyebrow">地点词典</span><h2>词库版本 ' + esc(st.lexicon.version || '未同步') + '</h2><p>最后更新 ' + esc(timeText(st.lexicon.updated_at) || '—') + ' · 多台设备以电脑上的版本为准</p></div>'
    + '<div class="summary-stats"><div><strong>' + entries.length + '</strong><span>词条总数</span></div><div><strong style="font-size:14px">' + esc(statusLabel) + '</strong><span>同步状态</span></div></div>'
    + '<div class="actions" style="margin-top:0"><button class="btn ghost" data-action="refresh-lexicon" type="button">刷新</button><button class="btn primary" data-action="lex-add" type="button">＋ 新增词条</button></div></div>'
    + '<div class="card table-card"><table><thead><tr><th>词条</th><th>类型</th><th>含义</th><th>标签</th><th>版本</th><th></th></tr></thead><tbody>' + rows + '</tbody></table></div>'
    + '<p class="footnote">词典只用来理解叫法，不会替你补出没说的地点。新增、编辑、删除都会带上当前版本号，冲突时以电脑端最新版本为准。</p>';
}

function kbHtml() {
  if (!isLoggedIn()) return loginPrompt('知识库', '登录后才能查看、上传和检索电脑上属于你账号的文档；知识库按账号隔离。');
  const st = kb.state;
  const docs = st.documents || [];
  if (st.status === 'loading' && !docs.length) return '<div class="card loading-box"><span class="loading-dot"></span>正在从电脑读取文档列表…</div>';
  const totalChunks = docs.reduce((n, d) => n + (Number(d.chunks) || 0), 0);
  let notice = '';
  if (st.status === 'offline') notice += '<div class="notice bad">' + esc(st.error || '暂时连不上电脑') + '，先显示上次读取的列表，检索和上传要等连上后再用。<button class="link" data-action="refresh-kb" type="button">重试</button></div>';
  else if (st.status === 'error') notice += '<div class="notice bad">' + esc(st.error || '暂时读不到知识库') + ' <button class="link" data-action="refresh-kb" type="button">重试</button></div>';
  if (ui.kbNotice) notice += '<div class="notice bad">' + esc(ui.kbNotice) + '</div>';
  const rows = docs.length ? docs.map((d) => '<tr>'
    + '<td class="cell-strong">' + esc(d.title) + '</td>'
    + '<td>' + esc(d.chunks || 0) + ' 段</td>'
    + '<td>' + esc(datetimeText(d.created_at)) + '</td>'
    + '<td class="muted">' + esc(d.source || '手动上传') + '</td>'
    + '<td class="cell-actions"><button class="link danger" data-action="kb-delete" data-id="' + esc(d.id) + '" type="button">删除</button></td></tr>').join('')
    : '<tr><td colspan="5" class="table-empty">还没有文档，点「上传文档」添加一份</td></tr>';
  const search = st.search || { query: '', mode: '', hits: [], done: false };
  const hits = (search.hits || []).map((h) => '<div class="hit"><div class="hit-head"><strong>' + esc(h.title) + '</strong><span>' + Number(h.score || 0).toFixed(2) + '</span></div><p>' + esc(h.text) + '</p><small>来源：《' + esc(h.title) + '》第 ' + (Number(h.seq || 0) + 1) + ' 段 · ' + (h.mode === 'vector' ? '向量检索' : '关键词检索') + '</small></div>').join('');
  const searchBody = search.done
    ? (hits || '<div class="table-empty">没有找到相关内容</div>')
    : '<p class="hint" style="margin-top:12px">输入关键词后检索当前账号的文档片段。</p>';
  return notice
    + '<div class="card summary-card"><div class="summary-main"><span class="eyebrow">知识库</span><h2>文档存在电脑上</h2><p>检索只查你自己账号的内容 · ' + (st.embed ? '向量 + 关键词检索' : '关键词检索') + '</p></div>'
    + '<div class="summary-stats"><div><strong>' + docs.length + '</strong><span>文档</span></div><div><strong>' + totalChunks + '</strong><span>片段</span></div></div>'
    + '<div class="actions" style="margin-top:0"><button class="btn ghost" data-action="refresh-kb" type="button">刷新</button><button class="btn primary" data-action="kb-upload" type="button">＋ 上传文档</button></div></div>'
    + '<div class="kb-grid"><div class="card docs-card"><div class="card-head"><h3>文档列表</h3><span class="muted">' + docs.length + ' 份</span></div><table><thead><tr><th>文档</th><th>段数</th><th>上传时间</th><th>来源</th><th></th></tr></thead><tbody>' + rows + '</tbody></table></div>'
    + '<div class="card search-card"><div class="card-head"><h3>检索</h3><span class="tag">' + (st.embed ? '向量 + 关键词' : '关键词检索') + '</span></div><div class="search-row"><input class="input" id="kbQuery" placeholder="输入关键词，例如：待办" value="' + esc(search.query || '') + '"><button class="btn primary" data-action="kb-search" type="button">检索</button></div>'
    + (ui.kbSearchError ? '<div class="form-error kb-search-error">' + esc(ui.kbSearchError) + '</div>' : '')
    + searchBody + '<p class="hint" style="margin-top:12px">检索结果只来自当前账号；文档删除后不可恢复。</p></div></div>'
    + '<p class="footnote">支持纯文本 .txt / .md 文件；单次请求正文不超过 64KB。文档只保存在电脑端，不上传云端。</p>';
}

/* ================= 页面：连接与账号 ================= */

function accountCardHtml() {
  const logged = isLoggedIn();
  if (!logged) {
    return '<div class="card account-card"><div class="card-head"><h3>账号</h3><span class="tag">未登录</span></div><p class="hint">登录后可同步地点词典与知识库；待办只保存在本机浏览器。</p><div class="actions"><button class="btn primary sm" data-action="open-login" type="button">登录</button><button class="btn ghost sm" data-action="open-register" type="button">注册</button></div></div>';
  }
  const u = auth.state.user;
  const status = auth.state.status;
  const statusTag = status === 'active' ? 'green' : '';
  return '<div class="card account-card"><div class="card-head"><h3>账号</h3><span class="tag ' + statusTag + '">' + esc(status === 'active' ? '已登录' : accountStatusShort()) + '</span></div>'
    + '<div class="user-row"><span class="avatar">' + esc(avatarText(u)) + '</span><div><strong>' + esc(displayName(u)) + '</strong><small>' + esc(u && u.phone ? maskPhone(u.phone) : (accountStatusText() || '已登录')) + '</small></div></div>'
    + '<p class="hint" style="margin-top:8px">' + esc(accountStatusText()) + '</p>'
    + '<div class="actions"><button class="btn ghost sm" data-action="recheck-account" type="button">重新校验</button><button class="btn ghost sm danger" data-action="logout" type="button">退出登录</button></div></div>';
}

function updateAccountHost() {
  const host = $('accountHost');
  if (host) host.innerHTML = accountCardHtml();
}

function settingsHtml() {
  const c = config();
  const modelVal = c.modelBase || 'http://127.0.0.1:1235';
  const gatewayVal = c.gatewayBase || 'http://127.0.0.1:7801';
  return '<div class="form-grid">'
    + '<div class="card form-card"><div class="card-head"><h3>连接设置</h3><span class="tag">保存在本机</span></div>'
    + '<div class="field"><label>模型地址</label><input class="input" id="cfgModelBase" value="' + esc(modelVal) + '"><small>手机端填电脑的局域网或 Tailscale 地址；电脑浏览器用 127.0.0.1:1235（带跨域代理）。</small></div>'
    + '<div class="field"><label>模型名</label><input class="input" id="cfgModelName" value="' + esc(c.modelName || 'qwen3.5-9b') + '"></div>'
    + '<div class="field"><label>工具网关地址</label><input class="input" id="cfgGatewayBase" value="' + esc(gatewayVal) + '"><small>账号、词典、知识库与天气查询共用同一个网关。</small></div>'
    + '<div class="field"><label>城市</label><input class="input" id="cfgCity" value="' + esc(c.city || '广州') + '"><small>天气查询使用；留空时默认广州。</small></div>'
    + '<div class="actions"><button class="btn primary" data-action="save-settings" type="button">保存</button><button class="btn ghost" data-action="test-settings" type="button">连通性自检</button></div>'
    + '<div id="probeHost">' + (ui.probe ? renderProbe(ui.probe) : '') + '</div></div>'
    + '<div class="col-side"><div id="accountHost">' + accountCardHtml() + '</div>'
    + '<div class="card links-card"><div class="card-head"><h3>更多入口</h3></div><button class="link-row" data-action="go" data-page="lexicon" type="button"><span>地点词典</span><span class="muted">→</span></button><button class="link-row" data-action="go" data-page="kb" type="button"><span>知识库</span><span class="muted">→</span></button></div>'
    + '<div class="card links-card"><div class="card-head"><h3>安全说明</h3></div><p class="hint">模型与天气服务的 API Key 只放在电脑端的 tools/env.local；桌面端与手机端都不保存密钥。</p></div></div></div>';
}

/* ================= 页面切换与渲染 ================= */

function renderPage() {
  const meta = PAGE_META[ui.page] || PAGE_META.work;
  const title = $('pageTitle');
  const sub = $('pageSub');
  if (title) title.textContent = meta.title;
  if (sub) sub.textContent = meta.sub;
  const host = $('pageHost');
  if (!host) return;
  let html = '';
  if (ui.page === 'work') html = workHtml();
  else if (ui.page === 'stats') html = statsHtml();
  else if (ui.page === 'lexicon') html = lexiconHtml();
  else if (ui.page === 'kb') html = kbHtml();
  else if (ui.page === 'settings') html = settingsHtml();
  host.innerHTML = html;
}

function openPage(page) {
  if (!PAGE_META[page]) page = 'work';
  if (ui.drawer.open) closeDrawer();
  closeModal();
  ui.page = page;
  render();
  window.scrollTo({ top: 0, behavior: 'auto' });
  if (page === 'work') maybeAutoGenerate();
  else if (page === 'lexicon') refreshLexicon();
  else if (page === 'kb') loadKb();
  else if (page === 'settings') {
    if (isLoggedIn() && auth.state.status !== 'active') {
      ensureAuthVerified().then(() => {
        if (ui.page === 'settings') renderPage();
      });
    }
  }
}

/* ================= 账号认证与验证 ================= */

async function ensureAuthVerified(force) {
  todoStore.init();
  auth.init();
  if (!auth.state.token) return { ok: false, state: 'anonymous' };
  if (!force && auth.state.status === 'active') return { ok: true, state: 'active' };
  const base = baseUrl();
  if (!base) {
    auth.markNoGateway();
    renderTopbar();
    updateAccountHost();
    return { ok: false, state: 'no_gateway' };
  }
  if (authCheckPromise) return authCheckPromise;
  authCheckPromise = verify(base).then((r) => {
    renderTopbar();
    updateAccountHost();
    return r;
  }).finally(() => { authCheckPromise = null; });
  return authCheckPromise;
}

function afterAuthChange() {
  render();
  if (ui.page === 'lexicon') refreshLexicon();
  if (ui.page === 'kb') loadKb();
}

function openAuthModal(mode) {
  ui.authModal = mode === 'register' ? 'register' : 'login';
  ui.lexModal = null;
  ui.kbModal = null;
  renderAuthModal();
}

function setAuthBusy(busy) {
  ui.authBusy = !!busy;
  const btn = $('authSubmit');
  if (btn) {
    btn.disabled = !!busy;
    btn.textContent = busy ? (ui.authModal === 'register' ? '注册中…' : '登录中…') : (ui.authModal === 'register' ? '注册并登录' : '登录');
  }
}

function showAuthError(text) {
  const el = $('authError');
  if (!el) return;
  el.textContent = text || '';
  el.style.display = text ? 'block' : 'none';
}

function renderAuthModal() {
  const mode = ui.authModal;
  if (!mode) {
    $('modalRoot').innerHTML = '';
    return;
  }
  const login = mode === 'login';
  const hasGateway = !!baseUrl();
  $('modalRoot').innerHTML = '<div class="modal-backdrop open" data-modal="auth"><div class="modal" role="dialog" aria-modal="true">'
    + '<div class="modal-head"><div><span class="eyebrow">三猫工具箱</span><h2>' + (login ? '登录' : '注册账号') + '</h2></div><button class="icon-btn" data-action="close-modal" type="button" aria-label="关闭">×</button></div>'
    + '<p class="modal-sub">' + (login ? '用手机号或账号名登录；登录后地点词典与知识库会按账号隔离。' : '账号保存在电脑上的工具网关里，不上云；注册成功后会自动登录。') + '</p>'
    + (login
      ? '<div class="field"><label>账号</label><input class="input" id="authAccount" placeholder="手机号或账号名" autocomplete="username"></div><div class="field"><label>密码</label><input class="input" id="authPassword" type="password" placeholder="密码" autocomplete="current-password"></div>'
      : '<div class="field"><label>手机号</label><input class="input" id="authPhone" placeholder="11 位手机号" maxlength="11" inputmode="numeric"></div><div class="field"><label>账号名</label><input class="input" id="authUsername" placeholder="2–20 位，可用中文"></div><div class="field"><label>密码</label><input class="input" id="authPassword" type="password" placeholder="至少 8 位" autocomplete="new-password"></div>')
    + '<div id="authError" class="form-error" style="display:none"></div>'
    + '<div class="modal-foot"><button class="btn primary block" id="authSubmit" data-action="auth-submit" type="button">' + (login ? '登录' : '注册并登录') + '</button></div>'
    + '<div class="auth-switch">' + (login ? '还没有账号？' : '已有账号？') + '<button class="link" data-action="auth-switch" data-mode="' + (login ? 'register' : 'login') + '" type="button">' + (login ? '注册账号' : '去登录') + '</button></div>'
    + (hasGateway ? '' : '<div class="auth-gateway">还没填工具网关地址，登录/注册前需要先在「连接与账号」保存网关地址。</div>')
    + '</div></div>';
  const input = $('authAccount') || $('authPhone');
  if (input) setTimeout(() => input.focus(), 30);
}

async function submitAuth() {
  if (ui.authBusy) return;
  const login = ui.authModal === 'login';
  const base = baseUrl();
  showAuthError('');
  if (!base) {
    showAuthError('还没填工具网关地址，先到「连接与账号」保存网关地址');
    return;
  }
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
    const err = validatePhone(phone) || validateUsername(username) || validatePassword(password);
    if (err) { showAuthError(err); return; }
    payload = { phone, username, password };
  }
  setAuthBusy(true);
  let r;
  try {
    r = login ? await signIn(base, payload.account, payload.password) : await signUp(base, payload);
  } catch (e) {
    r = { ok: false, errorCode: 'NETWORK', error: '连不上工具网关，检查网关地址和电脑上的服务' };
  }
  setAuthBusy(false);
  if (!r || !r.ok) {
    showAuthError((r && (r.error || r.serverMessage)) || userErrorTextFallback(r && r.errorCode));
    return;
  }
  closeModal();
  toast(login ? '已登录' : '已注册并登录');
  afterAuthChange();
}

async function recheckAccount() {
  if (!isLoggedIn()) { openAuthModal('login'); return; }
  const r = await ensureAuthVerified(true);
  if (r && r.state === 'active') toast('登录有效');
  else if (r && r.state === 'offline') toast('连不上网关，登录状态先保留');
  else if (r && r.state === 'no_gateway') toast('先填工具网关地址');
  else if (r && r.state === 'expired') toast('登录已过期，请重新登录');
  if (ui.page === 'settings') renderPage();
  else render();
}

async function doLogout() {
  if (!isLoggedIn()) return;
  if (!window.confirm('退出后这台浏览器不再保留登录状态，重新登录后才能继续用账号里的词库和知识库。')) return;
  await signOut(baseUrl());
  lex.bindOwner();
  kb.bindOwner();
  ui.kbNotice = '';
  ui.kbSearchError = '';
  toast('已退出登录');
  render();
  if (ui.page === 'lexicon') refreshLexicon();
  if (ui.page === 'kb') loadKb();
}

/* ================= 地点词典 ================= */

async function refreshLexicon() {
  todoStore.init();
  auth.init();
  if (isLoggedIn() && auth.state.status !== 'active') await ensureAuthVerified();
  lex.bindOwner();
  if (!isLoggedIn()) {
    if (ui.page === 'lexicon') renderPage();
    return;
  }
  const base = baseUrl();
  const p = lex.sync(base);
  if (ui.page === 'lexicon') renderPage();
  await p;
  if (ui.page === 'lexicon') renderPage();
}

function openLexModal(id) {
  const entry = id ? (lex.state.lexicon.entries || []).find((e) => String(e.id) === String(id)) : null;
  ui.lexModal = { id: entry ? entry.id : null };
  ui.authModal = null;
  ui.kbModal = null;
  const type = entry ? entry.type : 'place';
  $('modalRoot').innerHTML = '<div class="modal-backdrop open" data-modal="lex"><div class="modal" role="dialog" aria-modal="true">'
    + '<div class="modal-head"><div><span class="eyebrow">地点词典</span><h2>' + (entry ? '编辑词条' : '新增词条') + '</h2></div><button class="icon-btn" data-action="close-modal" type="button" aria-label="关闭">×</button></div>'
    + '<div class="field"><label>词条</label><input class="input" id="lexTerm" value="' + esc(entry ? entry.term : '') + '" placeholder="例如：42栋" maxlength="20"></div>'
    + '<div class="field"><label>类型</label><select id="lexType">' + TYPES.map((t) => '<option value="' + esc(t.value) + '"' + (t.value === type ? ' selected' : '') + '>' + esc(t.label) + '</option>').join('') + '</select></div>'
    + '<div class="field"><label>含义</label><textarea id="lexMeaning" placeholder="例如：信息技术学院教学楼">' + esc(entry ? entry.meaning : '') + '</textarea></div>'
    + '<div class="field"><label>标签</label><input class="input" id="lexTags" value="' + esc(entry && entry.tags ? entry.tags.join(', ') : '') + '" placeholder="多个标签用逗号分隔，最多 5 个"><small>标签可选，每个 1–12 个字。</small></div>'
    + '<div id="lexError" class="form-error" style="display:none"></div>'
    + '<div class="modal-foot"><button class="btn ghost left" data-action="close-modal" type="button">取消</button><button class="btn primary" data-action="lex-save" type="button">保存</button></div>'
    + '</div></div>';
  setTimeout(() => { const el = $('lexTerm'); if (el) el.focus(); }, 30);
}

function showLexError(text) {
  const el = $('lexError');
  if (!el) return;
  el.textContent = text || '';
  el.style.display = text ? 'block' : 'none';
}

async function saveLexModal() {
  if (!ui.lexModal) return;
  const input = {
    term: ($('lexTerm') && $('lexTerm').value || '').trim(),
    meaning: ($('lexMeaning') && $('lexMeaning').value || '').trim(),
    type: $('lexType') ? $('lexType').value : 'place',
    tags: parseTagsText($('lexTags') ? $('lexTags').value : '')
  };
  const checked = validateEntry(input);
  if (!checked.ok) { showLexError(checked.message); return; }
  const btn = document.querySelector('#modalRoot [data-action="lex-save"]');
  if (btn) btn.disabled = true;
  let r;
  try {
    r = ui.lexModal.id
      ? await lex.editEntry(baseUrl(), ui.lexModal.id, checked.value)
      : await lex.addEntry(baseUrl(), checked.value);
  } catch (e) {
    r = { ok: false, errorCode: 'NETWORK', error: '连不上工具网关，检查网络后再试' };
  }
  if (btn) btn.disabled = false;
  if (r && r.ok) {
    const wasEdit = !!ui.lexModal.id;
    closeModal();
    toast(wasEdit ? '已保存' : '已添加');
    if (ui.page === 'lexicon') renderPage();
  } else {
    showLexError((r && (r.error || r.serverMessage)) || lexErrorText(r && r.errorCode || 'NETWORK'));
  }
}

async function deleteLexEntry(id) {
  if (!window.confirm('删除后其他设备同步时也会消失，确定删除这个词条吗？')) return;
  let r;
  try {
    r = await lex.removeEntry(baseUrl(), id);
  } catch (e) {
    r = { ok: false, errorCode: 'NETWORK', error: '删除失败，检查网络后再试' };
  }
  if (!r || !r.ok) { toast((r && r.error) || '删除失败'); }
  else toast('已删除');
  if (ui.page === 'lexicon') renderPage();
}

/* ================= 知识库 ================= */

async function loadKb() {
  todoStore.init();
  auth.init();
  if (isLoggedIn() && auth.state.status !== 'active') await ensureAuthVerified();
  kb.bindOwner();
  if (!isLoggedIn()) {
    if (ui.page === 'kb') renderPage();
    return;
  }
  const base = baseUrl();
  const p = kb.sync(base);
  if (ui.page === 'kb') renderPage();
  await p;
  if (ui.page === 'kb') renderPage();
}

function openKbModal() {
  ui.kbModal = {};
  ui.authModal = null;
  ui.lexModal = null;
  $('modalRoot').innerHTML = '<div class="modal-backdrop open" data-modal="kb"><div class="modal" style="width:560px" role="dialog" aria-modal="true">'
    + '<div class="modal-head"><div><span class="eyebrow">知识库</span><h2>上传文档</h2></div><button class="icon-btn" data-action="close-modal" type="button" aria-label="关闭">×</button></div>'
    + '<p class="modal-sub">支持 .txt / .md 文件，也可以直接粘贴正文；文档保存在电脑上，只属于当前账号。</p>'
    + '<div class="field"><label>文件名或标题</label><input class="input" id="kbTitle" placeholder="例如：课程设计说明" maxlength="100"></div>'
    + '<div class="field"><label>正文</label><textarea id="kbText" placeholder="粘贴文档正文，或点下面选择文件"></textarea>'
    + '<div style="margin-top:8px"><label class="file-label" for="kbFile">选择 .txt / .md 文件</label><input class="file-input" id="kbFile" type="file" accept=".txt,.md,.markdown,text/plain,text/markdown"><span class="file-hint" id="kbFileHint"></span></div></div>'
    + '<div id="kbError" class="form-error" style="display:none"></div>'
    + '<div class="modal-foot"><button class="btn ghost left" data-action="close-modal" type="button">取消</button><button class="btn primary" data-action="kb-save" type="button">上传</button></div>'
    + '</div></div>';
  setTimeout(() => { const el = $('kbTitle'); if (el) el.focus(); }, 30);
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
  const fmt = kbApi.validateFileFormat(file.name);
  if (!fmt.ok) { showKbError(fmt.message); return; }
  if (Number(file.size) > kbApi.MAX_FILE_BYTES) {
    showKbError(kbApi.errorText('KB_TOO_LARGE'));
    return;
  }
  let content;
  try {
    content = await file.text();
  } catch (e) {
    showKbError('读取文件失败，可以打开文件把文字粘贴到正文框');
    return;
  }
  const titleEl = $('kbTitle');
  if (titleEl && !titleEl.value.trim()) titleEl.value = kbApi.titleFromFileName(file.name);
  const textEl = $('kbText');
  if (textEl) textEl.value = content;
  const hint = $('kbFileHint');
  if (hint) hint.textContent = '已读取 ' + file.name + '（' + kbApi.charLen(content) + ' 字），确认后点「上传」';
  showKbError('');
}

async function saveKbModal() {
  if (!ui.kbModal) return;
  const title = ($('kbTitle') && $('kbTitle').value || '').trim();
  const text = $('kbText') ? $('kbText').value : '';
  const checked = kbApi.validateUpload({ title, text });
  if (!checked.ok) { showKbError(checked.message); return; }
  const btn = document.querySelector('#modalRoot [data-action="kb-save"]');
  if (btn) btn.disabled = true;
  let r;
  try {
    r = await kb.upload(baseUrl(), { title, text });
  } catch (e) {
    r = { ok: false, errorCode: 'NETWORK', error: '上传失败，检查网络后再试' };
  }
  if (btn) btn.disabled = false;
  if (r && r.ok) {
    closeModal();
    ui.kbNotice = '';
    ui.kbSearchError = '';
    toast('已上传');
    if (ui.page === 'kb') renderPage();
  } else {
    showKbError((r && (r.error || r.serverMessage)) || '上传失败');
  }
}

async function searchKb() {
  const input = $('kbQuery');
  const query = input ? input.value : '';
  const checked = kbApi.validateQuery(query);
  if (!checked.ok) {
    ui.kbSearchError = checked.message;
    if (ui.page === 'kb') renderPage();
    return;
  }
  let r;
  try {
    r = await kb.search(baseUrl(), checked.value);
  } catch (e) {
    r = { ok: false, errorCode: 'NETWORK', error: '检索失败，检查网络后再试' };
  }
  ui.kbSearchError = r && r.ok ? '' : ((r && r.error) || '检索失败，稍后再试');
  if (ui.page === 'kb') renderPage();
}

async function deleteKbDoc(id) {
  if (!window.confirm('删除后这份文档的片段也会一起删除，不可恢复，确定删除吗？')) return;
  let r;
  try {
    r = await kb.removeDocument(baseUrl(), id);
  } catch (e) {
    r = { ok: false, errorCode: 'NETWORK', error: '删除失败，检查网络后再试' };
  }
  if (!r || !r.ok) ui.kbNotice = (r && r.error) || '删除失败，稍后再试';
  else { ui.kbNotice = ''; ui.kbSearchError = ''; toast('已删除'); }
  if (ui.page === 'kb') renderPage();
}

/* ================= 连接设置 ================= */

function readSettingsForm() {
  return {
    modelBase: ($('cfgModelBase') && $('cfgModelBase').value || '').trim(),
    modelName: ($('cfgModelName') && $('cfgModelName').value || '').trim(),
    gatewayBase: ($('cfgGatewayBase') && $('cfgGatewayBase').value || '').trim(),
    city: ($('cfgCity') && $('cfgCity').value || '').trim()
  };
}

function validateSettingsForm(f) {
  if (!/^https?:\/\/.+/.test(f.modelBase)) return '模型服务地址要以 http:// 开头';
  if (!/^https?:\/\/.+/.test(f.gatewayBase)) return '工具网关地址要以 http:// 开头';
  if (!f.modelName) return '模型名不能为空';
  return '';
}

function saveSettings() {
  const f = readSettingsForm();
  const err = validateSettingsForm(f);
  if (err) { toast(err); return; }
  todoStore.saveConfig({
    modelBase: f.modelBase.replace(/\/+$/, ''),
    modelName: f.modelName,
    gatewayBase: f.gatewayBase.replace(/\/+$/, ''),
    city: f.city || '广州'
  });
  ui.probe = null;
  const ph = $('probeHost');
  if (ph) ph.innerHTML = '';
  toast('已保存');
  renderTopbar();
  refreshConnHost();
  if (isLoggedIn()) ensureAuthVerified(true);
  probeConnectivity();
}

async function testSettings() {
  const f = readSettingsForm();
  const err = validateSettingsForm(f);
  const ph = $('probeHost');
  if (err) {
    if (ph) ph.innerHTML = '<div class="probe warn"><p class="hint">' + esc(err) + '</p></div>';
    return;
  }
  if (ph) ph.innerHTML = '<div class="probe"><p class="hint">正在检测模型与工具网关…</p></div>';
  try {
    const report = await runSelfCheck({
      modelBase: f.modelBase.replace(/\/+$/, ''),
      modelName: f.modelName,
      gatewayBase: f.gatewayBase.replace(/\/+$/, ''),
      get: getJSON,
      timeoutMs: 8000
    });
    ui.probe = report;
    if (ph) ph.innerHTML = renderProbe(report);
  } catch (e) {
    if (ph) ph.innerHTML = '<div class="probe warn"><p class="hint">自检失败：' + esc((e && e.message) || '网络错误') + '</p></div>';
  }
}

/* ================= 新建 / 编辑待办抽屉 ================= */

function drawerHtml() {
  const d = ui.drawer;
  const isEdit = !!d.editId;
  const todo = isEdit ? todoStore.find(d.editId) : null;
  const due = todo && todo.dueAt ? new Date(todo.dueAt) : null;
  const vals = {
    title: todo ? todo.title : '',
    note: todo ? todo.note : '',
    dueDate: due ? isoLocal(due) : '',
    dueTime: due ? two(due.getHours()) + ':' + two(due.getMinutes()) : '',
    place: todo ? todo.place : '',
    remind: todo ? (todo.remind || 'notify') : 'notify',
    mode: todo ? (todo.mode === 'compact' ? 'compact' : 'daily') : 'daily',
    category: todo ? normalizeCategory(todo.category) : 'other'
  };
  const commonPlaces = geo.collectCommonPlaces({
    lexiconEntries: lex.state.lexicon.entries || [],
    recentTodos: todoStore.state.todos,
    defaults: geo.DEFAULT_COMMON_PLACES
  });
  const quickActive = !isEdit && d.entryMode === 'quick';
  const formActive = isEdit || d.entryMode === 'form';
  const tabs = isEdit ? '' : '<div class="drawer-tabs"><button class="drawer-tab ' + (quickActive ? 'active' : '') + '" data-action="drawer-tab" data-tab="quick" type="button">一句话</button><button class="drawer-tab ' + (formActive ? 'active' : '') + '" data-action="drawer-tab" data-tab="form" type="button">表单</button></div>';
  const categoryChips = TODO_CATEGORIES.map((c) => '<button class="chip ' + (vals.category === c.id ? 'active' : '') + '" data-action="select-option" data-value="' + esc(c.id) + '" type="button">' + esc(c.name) + '</button>').join('');
  const placeChips = commonPlaces.map((p) => '<button class="chip ' + (vals.place === p ? 'active' : '') + '" data-action="pick-place" data-value="' + esc(p) + '" type="button">' + esc(p) + '</button>').join('');
  const remindBtns = REMIND_MODES.map((m) => '<button class="' + (vals.remind === m.id ? 'active' : '') + '" data-action="select-option" data-value="' + m.id + '" type="button">' + m.name + '</button>').join('');
  const formModeBtns = '<button class="' + (vals.mode === 'daily' ? 'active' : '') + '" data-action="select-option" data-value="daily" type="button">日常</button><button class="' + (vals.mode === 'compact' ? 'active' : '') + '" data-action="select-option" data-value="compact" type="button">简洁</button>';
  const quickModeBtns = '<button class="active" data-action="select-option" data-value="daily" type="button">日常</button><button data-action="select-option" data-value="compact" type="button">简洁</button>';

  return '<div class="drawer-backdrop open" id="drawerBackdrop"><aside class="drawer" role="dialog" aria-modal="true" aria-labelledby="drawerTitle">'
    + '<div class="drawer-head"><div><span class="eyebrow">智能待办</span><h2 id="drawerTitle">' + (isEdit ? '编辑待办' : '新建待办') + '</h2></div><button class="icon-btn" data-action="drawer-close" type="button" aria-label="关闭">×</button></div>'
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
  root.innerHTML = ui.drawer.open ? drawerHtml() : '';
}

function openDrawerNew() {
  ui.drawer = { open: true, editId: null, entryMode: 'form', parsing: false, locating: false, gpsCandidate: null };
  renderDrawer();
  setTimeout(() => { const el = $('drTitle'); if (el) el.focus(); }, 30);
}

function openDrawerEdit(id) {
  const todo = todoStore.find(id);
  if (!todo) { toast('这条待办已经不存在了'); return; }
  ui.drawer = { open: true, editId: id, entryMode: 'form', parsing: false, locating: false, gpsCandidate: null };
  renderDrawer();
  setTimeout(() => { const el = $('drTitle'); if (el) el.focus(); }, 30);
}

function closeDrawer() {
  ui.drawer.open = false;
  ui.drawer.editId = null;
  ui.drawer.parsing = false;
  ui.drawer.locating = false;
  ui.drawer.gpsCandidate = null;
  renderDrawer();
}

function switchDrawerTab(tab) {
  if (ui.drawer.editId) return;
  ui.drawer.entryMode = tab === 'quick' ? 'quick' : 'form';
  const root = $('drawerRoot');
  if (!root) return;
  root.querySelectorAll('.drawer-tab').forEach((b) => b.classList.toggle('active', b.dataset.tab === ui.drawer.entryMode));
  root.querySelectorAll('.drawer-pane').forEach((p) => {
    p.style.display = p.dataset.pane === ui.drawer.entryMode ? 'block' : 'none';
  });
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
  if (parts.length !== 3 || hm.length !== 2) return null;
  if (parts.some((n) => !Number.isFinite(n)) || hm.some((n) => !Number.isFinite(n))) return null;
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
  if (placeGroup) {
    placeGroup.querySelectorAll('[data-action="pick-place"]').forEach((b) => b.classList.toggle('active', b.dataset.value === (draft.place || '')));
  }
}

function createTodoFromDraft(raw, draft, mode, remind, category) {
  const rawTrim = String(raw || '').trim();
  const title = rawTrim && rawTrim.length <= 60 ? rawTrim : String((draft && draft.title) || '').trim();
  if (!title) return null;
  const dueAt = draft && draft.dueDate && draft.dueTime ? composeDueAt(draft.dueDate, draft.dueTime) : null;
  return todoStore.add({
    title,
    note: '',
    dueAt,
    place: String((draft && draft.place) || '').trim(),
    remind: remind || 'notify',
    mode: mode === 'compact' ? 'compact' : 'daily',
    category: normalizeCategory(category || 'other')
  });
}

async function parseQuickText(raw, base) {
  const check = parseApi.validateInput(raw);
  if (!check.ok) return { ok: false, message: check.error };
  if (!base) return { ok: false, message: '还没填工具网关地址，先到连接与账号填写并保存' };
  try {
    lex.bindOwner();
    const lexicon = lex.snapshotForParse();
    const res = await parseApi.parseTodo(base, { inputText: raw, lexicon });
    if (!res || !res.ok) return { ok: false, message: (res && res.error) || '这次没解析出来，先手动填一下' };
    const action = res.data.parse.overall_action;
    const draft = parseApi.mapParseToDraft(res.data);
    return { ok: true, action, draft, question: res.data.parse.time.clarification_question || '能再具体说一点吗？' };
  } catch (e) {
    return { ok: false, message: '解析失败，检查网络后再试' };
  }
}

async function quickCreateFromCard() {
  const input = $('quickInput');
  const notice = $('quickNotice');
  const raw = input ? input.value.trim() : '';
  const mode = activeValue(document.querySelector('.quick-card'), 'quickMode', 'daily');
  const showNotice = (text) => {
    if (!notice) return;
    notice.textContent = text || '';
    notice.style.display = text ? 'block' : 'none';
  };
  if (!raw) { showNotice('先写一句要做的事'); return; }
  showNotice('');
  const btn = document.querySelector('[data-action="quick-create"]');
  if (btn) { btn.disabled = true; btn.textContent = '识别中…'; }
  const res = await parseQuickText(raw, baseUrl());
  if (btn) { btn.disabled = false; btn.textContent = '识别并建单'; }
  if (!res.ok) { showNotice(res.message); return; }
  if (res.action === 'create') {
    const todo = createTodoFromDraft(raw, res.draft, mode, 'notify', 'other');
    if (!todo) { openDrawerNew(); applyDraftToForm(res.draft); switchDrawerTab('form'); showFormNotice('没听清要做什么，先手动填一下'); return; }
    if (input) input.value = '';
    toast('已创建待办，正在生成建议');
    syncReminders();
    render();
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
  if (ui.drawer.parsing) return;
  const rawEl = $('drQuickText');
  const raw = rawEl ? rawEl.value.trim() : '';
  const notice = $('drQuickNotice');
  const showNotice = (text) => {
    if (!notice) return;
    notice.textContent = text || '';
    notice.style.display = text ? 'block' : 'none';
  };
  if (!raw) { showNotice('先写一句要做的事'); return; }
  ui.drawer.parsing = true;
  showNotice('');
  const btn = document.querySelector('#drawerRoot [data-action="parse-quick"]');
  if (btn) { btn.disabled = true; btn.textContent = '识别中…'; }
  const res = await parseQuickText(raw, baseUrl());
  ui.drawer.parsing = false;
  if (btn) { btn.disabled = false; btn.textContent = '识别并创建'; }
  if (!res.ok) { showNotice(res.message); return; }
  if (res.action === 'create') {
    const vals = readDrawerForm();
    const mode = activeValue(document.querySelector('#drawerRoot .drawer-pane[data-pane="quick"]'), 'quickMode', 'daily');
    const todo = createTodoFromDraft(raw, res.draft, mode, vals.remind, vals.category);
    if (!todo) { applyDraftToForm(res.draft); switchDrawerTab('form'); showFormNotice('没听清要做什么，先手动填一下'); return; }
    closeDrawer();
    toast('已创建待办，正在生成建议');
    syncReminders();
    render();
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
  const isEdit = !!ui.drawer.editId;
  const vals = readDrawerForm();
  if (!vals.title) { toast('先写一句要做什么'); return; }
  if (vals.dueDate && !vals.dueTime) { toast('选了日期还要选时间；不想提醒就清除时间'); return; }
  const dueAt = vals.dueDate && vals.dueTime ? composeDueAt(vals.dueDate, vals.dueTime) : null;
  if ((vals.dueDate || vals.dueTime) && !dueAt) { toast('提醒时间要晚于现在'); return; }
  const payload = {
    title: vals.title,
    note: vals.note,
    dueAt,
    place: vals.place,
    remind: vals.remind,
    mode: vals.mode,
    category: vals.category
  };
  let todo;
  if (isEdit) {
    todo = todoStore.update(ui.drawer.editId, payload);
    todoStore.markStale(ui.drawer.editId);
  } else {
    todo = todoStore.add(payload);
  }
  closeDrawer();
  render();
  syncReminders();
  if (dueAt) requestNotificationPermission();
  if (isEdit) {
    toast('已保存');
  } else {
    toast('已创建待办，正在生成建议');
    generateAdvice(todo);
  }
}

function deleteDrawerTodo() {
  const id = ui.drawer.editId;
  if (!id) return;
  if (!window.confirm('删除这条待办和它的建议吗？')) return;
  todoStore.remove(id);
  closeDrawer();
  render();
  syncReminders();
  toast('已删除');
}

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
  const cand = ui.drawer.gpsCandidate;
  if (!cand) { host.innerHTML = ''; return; }
  const chips = cand.candidates.map((c) => '<button class="chip" data-action="pick-gps" data-value="' + esc(c.label) + '" type="button">' + esc(c.label) + '</button>').join('');
  host.innerHTML = '<div class="gps-panel"><p class="hint">当前位置候选：可点选填入，或直接手填地点。</p><div class="gps-candidates"><button class="chip" data-action="pick-gps" data-value="' + esc(cand.label) + '" type="button">' + esc(cand.label) + '</button>' + chips + '</div></div>';
}

function browserLocation(timeoutMs) {
  return new Promise((resolve, reject) => {
    if (!navigator.geolocation) { reject(new Error('当前浏览器不支持定位')); return; }
    navigator.geolocation.getCurrentPosition(resolve, reject, {
      enableHighAccuracy: false,
      timeout: timeoutMs || 15000,
      maximumAge: 60000
    });
  });
}

async function useCurrentLocation() {
  if (ui.drawer.locating) return;
  ui.drawer.locating = true;
  setLocNotice('正在获取当前位置…', false);
  try {
    const pos = await browserLocation(15000);
    const raw = {
      ok: true,
      lat: pos.coords.latitude,
      lng: pos.coords.longitude,
      accuracy: pos.coords.accuracy,
      precision: pos.coords.accuracy && pos.coords.accuracy <= 100 ? 'fine' : 'coarse',
      address: '',
      provider: 'browser'
    };
    const res = geo.normalizeResult(raw);
    if (!res.ok) {
      setLocNotice(res.errorText || '定位失败，可手填地点', true);
      return;
    }
    const base = baseUrl();
    let nearby = { pois: [], origin: null, available: false };
    try {
      if (base && auth.state.token) nearby = await geo.fetchNearbyPlaces(base, res, { token: auth.state.token });
    } catch (e) { /* ignore */ }
    const candidates = geo.rankNearbyPlaces(nearby.origin, nearby.pois);
    ui.drawer.gpsCandidate = { label: res.label, candidates };
    const placeInput = $('drPlace');
    const current = placeInput ? placeInput.value.trim() : '';
    if (!current && placeInput) placeInput.value = res.label;
    if (!current) setLocNotice('已填入当前位置坐标；可在下方选择附近场所或手动修改。', false);
    else setLocNotice('已取到当前位置候选；你已填写的地点保持不变，可点下方候选填入。', false);
    renderGpsCandidates();
  } catch (e) {
    const msg = e && e.code === 1 ? '定位权限被拒绝' : (e && e.code === 3 ? '定位超时' : '当前浏览器无法获取位置');
    setLocNotice(msg + '，可以手填地点或选择常用地点。', true);
  } finally {
    ui.drawer.locating = false;
  }
}

/* ================= 弹窗通用 ================= */

function closeModal() {
  ui.authModal = null;
  ui.lexModal = null;
  ui.kbModal = null;
  const root = $('modalRoot');
  if (root) root.innerHTML = '';
}

/* ================= 事件处理 ================= */

async function handleAction(action, el) {
  switch (action) {
    case 'go':
      openPage(el.dataset.page);
      break;
    case 'user-chip':
      if (isLoggedIn()) openPage('settings');
      else openAuthModal('login');
      break;
    case 'new-todo':
      openDrawerNew();
      break;
    case 'edit-todo':
      openDrawerEdit(el.dataset.id);
      break;
    case 'toggle-todo': {
      const t = todoStore.toggleDone(el.dataset.id);
      render();
      syncReminders();
      if (t && t.status === 'open' && storeSuggestionMissing(t)) generateAdvice(t);
      break;
    }
    case 'delete-todo':
      if (window.confirm('删除这条待办和它的建议吗？')) {
        todoStore.remove(el.dataset.id);
        if (ui.drawer.editId === el.dataset.id) closeDrawer();
        render();
        syncReminders();
      }
      break;
    case 'regenerate-todo': {
      const t = todoStore.find(el.dataset.id);
      if (t) generateAdvice(t);
      break;
    }
    case 'quick-create':
      await quickCreateFromCard();
      break;
    case 'load-demo':
      todoStore.addDemoTodos();
      render();
      syncReminders();
      toast('已加入 14 条示例待办');
      break;
    case 'clear-demo':
      todoStore.removeDemoTodos();
      render();
      syncReminders();
      toast('已移除示例待办');
      break;
    case 'refresh-lexicon':
      await refreshLexicon();
      break;
    case 'lex-add':
      openLexModal(null);
      break;
    case 'lex-edit':
      openLexModal(el.dataset.id);
      break;
    case 'lex-delete':
      await deleteLexEntry(el.dataset.id);
      break;
    case 'lex-save':
      await saveLexModal();
      break;
    case 'refresh-kb':
      await loadKb();
      break;
    case 'kb-upload':
      openKbModal();
      break;
    case 'kb-delete':
      await deleteKbDoc(el.dataset.id);
      break;
    case 'kb-search':
      await searchKb();
      break;
    case 'kb-save':
      await saveKbModal();
      break;
    case 'save-settings':
      saveSettings();
      break;
    case 'test-settings':
      await testSettings();
      break;
    case 'recheck-account':
      await recheckAccount();
      break;
    case 'logout':
      await doLogout();
      break;
    case 'open-login':
      openAuthModal('login');
      break;
    case 'open-register':
      openAuthModal('register');
      break;
    case 'auth-switch':
      openAuthModal(el.dataset.mode);
      break;
    case 'auth-submit':
      await submitAuth();
      break;
    case 'close-modal':
      closeModal();
      break;
    case 'drawer-close':
      closeDrawer();
      break;
    case 'drawer-save':
      await saveDrawer();
      break;
    case 'drawer-delete':
      deleteDrawerTodo();
      break;
    case 'drawer-tab':
      switchDrawerTab(el.dataset.tab);
      break;
    case 'parse-quick':
      await parseQuickInDrawer();
      break;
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
      ui.drawer.gpsCandidate = null;
      renderGpsCandidates();
      break;
    }
    case 'pick-gps': {
      const input = $('drPlace');
      if (input) input.value = el.dataset.value || '';
      setLocNotice('已填入候选地点：' + (el.dataset.value || ''), false);
      break;
    }
    case 'use-location':
      await useCurrentLocation();
      break;
    default:
      break;
  }
}

function storeSuggestionMissing(t) {
  return t && t.status === 'open' && !t.suggestion;
}

function bindEvents() {
  document.querySelectorAll('.nav-item').forEach((btn) => {
    btn.addEventListener('click', () => openPage(btn.dataset.page));
  });

  document.addEventListener('click', (e) => {
    const target = e.target;
    if (!(target instanceof Element)) return;
    if (target.classList.contains('drawer-backdrop')) { closeDrawer(); return; }
    if (target.classList.contains('modal-backdrop')) { closeModal(); return; }
    const el = target.closest('[data-action]');
    if (!el) return;
    const action = el.dataset.action;
    Promise.resolve(handleAction(action, el)).catch((err) => {
      console.error('[pc] action failed', action, err);
      toast((err && err.message) || '操作失败，稍后再试');
    });
  });

  document.addEventListener('change', (e) => {
    const target = e.target;
    if (target && target.id === 'kbFile') onKbFileChange(target);
  });

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      if (ui.authModal || ui.lexModal || ui.kbModal) closeModal();
      else if (ui.drawer.open) closeDrawer();
    }
    if (e.key === 'Enter' && (ui.authModal === 'login' || ui.authModal === 'register')) {
      const target = e.target;
      if (target && (target.tagName === 'INPUT')) {
        e.preventDefault();
        submitAuth();
      }
    }
  });
}

/* ================= 启动 ================= */

async function boot() {
  todoStore.init();
  auth.init();
  lex.init();
  kb.init();
  const c = config();
  ui.conn = c.modelBase && c.gatewayBase
    ? { model: 'checking', gateway: 'checking' }
    : { model: 'unconfigured', gateway: 'unconfigured' };
  bindEvents();
  render();
  syncReminders();
  if (isLoggedIn()) ensureAuthVerified();
  if (c.modelBase && c.gatewayBase) probeConnectivity();
  maybeAutoGenerate();
}

boot().catch((e) => {
  console.error('[pc] boot failed', e);
  const host = $('pageHost');
  if (host) host.innerHTML = '<div class="card empty-card"><h2>页面启动失败</h2><p>' + esc((e && e.message) || '未知错误') + '</p></div>';
});
