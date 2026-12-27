/**
 * 待办本地存储（契约 §8）
 * ------------------------------------------------------------------
 * 全部存在本机，不上传。建议与待办同一条记录，删待办即删建议。
 */

import { normalizeCategory, createDemoTodos } from '../analytics/todo-stats.js';

const TODO_KEY = 'mmbox_todos_v1';
const CFG_KEY = 'mmbox_agent_cfg_v1';

const DEFAULT_CONFIG = {
  modelBase: '',
  modelName: 'qwen3.5-9b',
  gatewayBase: '',
  city: '广州',
  // 语气档：A 安全模板（默认）；B 灰度口语，默认关闭
  adviceTone: 'A'
};

export const state = {
  todos: [],
  config: Object.assign({}, DEFAULT_CONFIG),
  loaded: false
};

function read(key, fallback) {
  try {
    const raw = uni.getStorageSync(key);
    if (!raw) return fallback;
    return typeof raw === 'string' ? JSON.parse(raw) : raw;
  } catch (e) {
    return fallback;
  }
}

function write(key, value) {
  try {
    uni.setStorageSync(key, JSON.stringify(value));
  } catch (e) {
    /* 存储满或不可用时静默失败，不影响内存态 */
  }
}

export function init() {
  const todos = read(TODO_KEY, []);
  state.todos = Array.isArray(todos) ? todos : [];
  const cfg = read(CFG_KEY, null);
  state.config = Object.assign({}, DEFAULT_CONFIG, cfg || {});
  state.loaded = true;
  // 旧数据没有分类：补齐为“其他”，保证统计页和编辑页都不出现空分类。
  let dirty = false;
  state.todos.forEach((t) => {
    if (!t || typeof t !== 'object') return;
    const cat = normalizeCategory(t.category);
    if (t.category !== cat) {
      t.category = cat;
      dirty = true;
    }
  });
  // 上次退出时还在 pending 的，标记为失败，避免永远转圈
  state.todos.forEach((t) => {
    if (t.suggestion && t.suggestion.state === 'pending') {
      t.suggestion = { state: 'failed', errorCode: 'INTERRUPTED', createdAt: Date.now() };
      dirty = true;
    }
  });
  if (dirty) write(TODO_KEY, state.todos);
  return state;
}

export function config() {
  return state.config;
}

export function saveConfig(patch) {
  state.config = Object.assign({}, state.config, patch || {});
  write(CFG_KEY, state.config);
  return state.config;
}

export function isConfigured() {
  return !!(state.config.modelBase && state.config.gatewayBase);
}

function nextId() {
  return Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
}

const REMIND_MODES = ['notify', 'sound', 'alarm'];

/** add({title, note, dueAt, place, remind, mode}) ；也兼容 add(title, note) */
export function add(input, note) {
  const it = typeof input === 'string' ? { title: input, note } : (input || {});
  const now = Date.now();
  const todo = {
    id: nextId(),
    title: String(it.title || '').trim(),
    note: String(it.note || '').trim(),
    dueAt: Number(it.dueAt) > 0 ? Number(it.dueAt) : null,
    place: String(it.place || '').trim(),
    remind: REMIND_MODES.indexOf(it.remind) >= 0 ? it.remind : 'notify',
    mode: it.mode === 'compact' ? 'compact' : 'daily',
    category: normalizeCategory(it.category),
    createdAt: now,
    updatedAt: now,
    completedAt: null,
    status: 'open',
    suggestion: null
  };
  if (it.demo) todo.demo = true;
  state.todos.unshift(todo);
  write(TODO_KEY, state.todos);
  return todo;
}

export function update(id, patch) {
  const todo = state.todos.find((t) => t.id === id);
  if (!todo) return null;
  if (patch && Object.prototype.hasOwnProperty.call(patch, 'category')) {
    patch = Object.assign({}, patch, { category: normalizeCategory(patch.category) });
  }
  Object.assign(todo, patch, { updatedAt: Date.now() });
  write(TODO_KEY, state.todos);
  return todo;
}

export function remove(id) {
  const i = state.todos.findIndex((t) => t.id === id);
  if (i >= 0) {
    state.todos.splice(i, 1);
    write(TODO_KEY, state.todos);
  }
}

export function toggleDone(id) {
  const todo = state.todos.find((t) => t.id === id);
  if (!todo) return;
  todo.status = todo.status === 'done' ? 'open' : 'done';
  todo.completedAt = todo.status === 'done' ? Date.now() : null;
  todo.updatedAt = Date.now();
  write(TODO_KEY, state.todos);
  return todo;
}

/** 加入一组用于演示统计的示例待办；替换旧示例，不碰真实待办。 */
export function addDemoTodos(now = Date.now()) {
  const demo = createDemoTodos(now);
  const others = state.todos.filter((t) => !t || !t.demo);
  state.todos = others.concat(demo).sort((a, b) => Number(b.createdAt || 0) - Number(a.createdAt || 0));
  write(TODO_KEY, state.todos);
  return demo.length;
}

export function removeDemoTodos() {
  const before = state.todos.length;
  state.todos = state.todos.filter((t) => !t || !t.demo);
  if (state.todos.length !== before) write(TODO_KEY, state.todos);
  return before - state.todos.length;
}

export function hasDemoTodos() {
  return state.todos.some((t) => t && t.demo);
}

export function setSuggestion(id, suggestion) {
  const todo = state.todos.find((t) => t.id === id);
  if (!todo) return;
  todo.suggestion = suggestion;
  todo.updatedAt = Date.now();
  write(TODO_KEY, state.todos);
}

/** 待办内容变了，旧建议作废但仍可读 */
export function markStale(id) {
  const todo = state.todos.find((t) => t.id === id);
  if (todo && todo.suggestion && todo.suggestion.state === 'ok') {
    todo.suggestion = Object.assign({}, todo.suggestion, { state: 'stale' });
    write(TODO_KEY, state.todos);
  }
}

export function find(id) {
  return state.todos.find((t) => t.id === id) || null;
}

export function active() {
  return state.todos.filter((t) => t.status === 'open');
}
