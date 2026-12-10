/** 本地持久化：一个 key 存全部配置，写入前做一次 JSON 序列化以剥离 Vue 响应式代理 */
import { cloneDefault, mergeConfig } from './config.js';

const KEY = 'mmbox.random-alarm.config.v1';

let memo = null;

function readRaw() {
  try {
    const v = uni.getStorageSync(KEY);
    if (!v) return null;
    return typeof v === 'string' ? JSON.parse(v) : v;
  } catch (e) {
    console.warn('[storage] read failed', e);
    return null;
  }
}

export function loadConfig(force) {
  if (memo && !force) return memo;
  const raw = readRaw();
  const cfg = mergeConfig(cloneDefault(), raw || {});
  // 兜底修复历史脏数据
  if (!Array.isArray(cfg.repeatDays)) cfg.repeatDays = cloneDefault().repeatDays;
  if (!Array.isArray(cfg.recent)) cfg.recent = [];
  memo = cfg;
  return cfg;
}

export function saveConfig(cfg) {
  memo = cfg;
  try {
    uni.setStorageSync(KEY, JSON.stringify(cfg));
    return true;
  } catch (e) {
    console.warn('[storage] write failed', e);
    return false;
  }
}

export function clearConfig() {
  memo = null;
  try {
    uni.removeStorageSync(KEY);
  } catch (e) {
    /* ignore */
  }
}
