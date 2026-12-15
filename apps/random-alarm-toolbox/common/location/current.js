/**
 * #15 定位（前台单次取点，仅作地点候选）
 * ------------------------------------------------------------------
 * 约束：
 *   - 只在用户主动点“使用当前位置”时调用一次，不申请后台定位、不保存轨迹/坐标；
 *   - 原生失败（拒绝/关闭/超时/无原生）都返回可操作错误，由页面降级到手填/常用地点；
 *   - 手填、解析结果、词典/常用地点永远优先于 GPS，GPS 只做候选。
 */

import * as native from '../native/android.js';
import { getJSON } from '../agent/http.js';

export const PRIVACY_TEXT = '定位仅在你主动使用“使用当前位置”时于前台单次获取，用于补全待办地点并交给智能体生成建议；不会在后台定位，也不会保存行动轨迹。拒绝授权仍可手填地点或选择常用地点。';

export const DEFAULT_COMMON_PLACES = ['图书馆', '食堂', '公司', '宿舍', '家'];

/**
 * 列表/常用地点 chip 的短地点名：最多保留前两个短句，过长按字符截断并加省略号。
 * 只用于展示；待办里保存的 place 和传给智能体的地点仍是完整释义。
 */
export function shortPlaceName(place, maxLen = 16) {
  const raw = String(place === undefined || place === null ? '' : place).replace(/\s+/g, ' ').trim();
  if (!raw) return '';
  const limit = Number(maxLen) > 0 ? Math.floor(Number(maxLen)) : 16;
  const clauses = raw.split(/[，,。；;！!？?\n]+/).map((s) => s.trim()).filter(Boolean);
  let short = clauses.length ? clauses.slice(0, 2).join('，') : raw;
  const chars = Array.from(short);
  if (chars.length > limit) short = chars.slice(0, limit).join('') + '…';
  return short;
}

export const LOCATION_ERROR_TEXT = {
  PERMISSION_DENIED: '没拿到定位权限，流程不会中断：请在下方手填地点，或选一个常用地点继续。',
  LOCATION_DISABLED: '系统定位已关闭，请到系统设置里开启定位；也可以先手填地点或选常用地点。',
  LOCATION_TIMEOUT: '定位超时了，可能是室内信号弱；可以重试，或直接手填地点/选常用地点。',
  UNSUPPORTED: '当前环境不支持自动定位，请手填地点或选常用地点继续。',
  NO_NATIVE: '当前环境没有定位能力，请手填地点或选常用地点继续。',
  LOCATION_UNAVAILABLE: '暂时取不到当前位置，可以重试，或手填地点/选常用地点。',
  INVALID_COORDS: '定位返回的坐标无效，请重试或手填地点。'
};

export function errorText(code) {
  return LOCATION_ERROR_TEXT[code] || LOCATION_ERROR_TEXT.LOCATION_UNAVAILABLE;
}

export function formatCoordinateLabel(lat, lng) {
  return '当前位置（' + Number(lat).toFixed(5) + ', ' + Number(lng).toFixed(5) + '）';
}

/** 数据源适配层：只接受带坐标的真实候选，按球面距离筛选，不猜测楼栋。 */
export function rankNearbyPlaces(origin, places, radius = 1000) {
  const valid = (lat, lng) => lat !== null && lng !== null && lat !== '' && lng !== '' && Number.isFinite(Number(lat)) && Number.isFinite(Number(lng)) && Math.abs(Number(lat)) <= 90 && Math.abs(Number(lng)) <= 180;
  if (!origin || !valid(origin.lat, origin.lng)) return [];
  const rad = (v) => Number(v) * Math.PI / 180;
  const seen = new Set();
  return (Array.isArray(places) ? places : []).filter((p) => p && String(p.name || '').trim() && valid(p.lat, p.lng)).map((p) => {
    const a = Math.sin(rad(p.lat - origin.lat) / 2) ** 2 + Math.cos(rad(origin.lat)) * Math.cos(rad(p.lat)) * Math.sin(rad(p.lng - origin.lng) / 2) ** 2;
    const distance = 6371000 * 2 * Math.asin(Math.sqrt(Math.min(1, a)));
    return { label: String(p.name).trim(), distance, lat: Number(p.lat), lng: Number(p.lng) };
  }).filter((p) => p.distance <= radius).sort((a, b) => a.distance - b.distance).filter((p) => {
    if (seen.has(p.label)) return false;
    seen.add(p.label);
    return true;
  }).slice(0, 8);
}

/** 归一原生/测试结果：成功必须有合法坐标；地理编码失败时用坐标兜底 */
export function normalizeResult(raw) {
  const r = raw && typeof raw === 'object' ? raw : {};
  if (!r.ok) {
    const code = String(r.error || 'LOCATION_UNAVAILABLE');
    return { ok: false, error: code, errorText: errorText(code), message: String(r.message || '') };
  }
  const lat = Number(r.lat);
  const lng = Number(r.lng);
  if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) {
    return { ok: false, error: 'INVALID_COORDS', errorText: errorText('INVALID_COORDS'), message: '' };
  }
  const accuracy = Number(r.accuracy) > 0 ? Number(r.accuracy) : 0;
  const precision = r.precision === 'coarse'
    ? 'coarse'
    : (r.precision === 'fine' ? 'fine' : (accuracy > 0 && accuracy <= 100 ? 'fine' : 'coarse'));
  const address = String(r.address || '').trim();
  return {
    ok: true,
    label: address || formatCoordinateLabel(lat, lng),
    lat,
    lng,
    accuracy,
    precision,
    address,
    candidates: rankNearbyPlaces({ lat, lng }, r.pois),
    poiNotice: '附近场所仅供选择；未返回场所时可手填或选择常用地点，地址不代表具体楼栋。',
    provider: String(r.provider || ''),
    at: Number(r.at) || Date.now()
  };
}

/**
 * 请求一次前台位置。不依赖 uni 或 DOM，可注入 native 便于单测。
 * 超时由 JS 再兜一层（原生自身也有 12 秒超时）。
 */
export function requestCurrentLocation(options = {}) {
  const impl = options.native || native;
  const timeoutMs = Number(options.timeoutMs) > 0 ? Number(options.timeoutMs) : 15000;
  return new Promise((resolve) => {
    let done = false;
    const finish = (res) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve(normalizeResult(res));
    };
    const timer = setTimeout(() => finish({ ok: false, error: 'LOCATION_TIMEOUT' }), timeoutMs + 300);
    try {
      if (!impl || typeof impl.requestCurrentLocation !== 'function') {
        finish({ ok: false, error: 'UNSUPPORTED' });
        return;
      }
      Promise.resolve(impl.requestCurrentLocation({ timeoutMs })).then(
        (res) => finish(res),
        (e) => finish({ ok: false, error: 'LOCATION_UNAVAILABLE', message: String((e && e.message) || e) })
      );
    } catch (e) {
      finish({ ok: false, error: 'LOCATION_UNAVAILABLE', message: String((e && e.message) || e) });
    }
  });
}

export async function fetchNearbyPlaces(gatewayBase, location, options = {}) {
  const fallback = { pois: [], origin: null, available: false };
  const base = String(gatewayBase || '').trim().replace(/\/+$/, '');
  const token = String(options.token || '').trim();
  if (!base || !token || !location || !Number.isFinite(Number(location.lat)) || !Number.isFinite(Number(location.lng))) return fallback;
  try {
    const radius = Math.min(3000, Math.max(100, Number(options.radius) || 1000));
    const query = '?lat=' + encodeURIComponent(location.lat) + '&lng=' + encodeURIComponent(location.lng) + '&radius=' + radius;
    const response = await getJSON(base + '/api/location/nearby' + query, 8000, { Authorization: 'Bearer ' + token });
    const origin = response && response.origin;
    if (!response || response.ok !== true || !Array.isArray(response.pois) || !origin || !Number.isFinite(Number(origin.lat)) || !Number.isFinite(Number(origin.lng))) return fallback;
    return { pois: response.pois, origin: { lat: Number(origin.lat), lng: Number(origin.lng) }, available: true };
  } catch (_) {
    return fallback;
  }
}

/** 手填/常用/解析出的地点优先；只有空地点或此前就是 GPS 候选时才自动填入 */
export function shouldAutoFillGps(place, placeSource) {
  const hasPlace = !!String(place || '').trim();
  if (!hasPlace) return true;
  return placeSource === 'gps';
}

/** 把定位结果合并进当前地点状态：绝不覆盖用户手填或选中的常用地点 */
export function applyGpsResult({ place, placeSource, candidate } = {}) {
  const currentPlace = String(place || '');
  const currentSource = String(placeSource || '');
  if (!candidate || !candidate.ok) {
    return { place: currentPlace, placeSource: currentSource, applied: false, notice: 'error', coarse: false };
  }
  if (!shouldAutoFillGps(currentPlace, currentSource)) {
    return { place: currentPlace, placeSource: currentSource, applied: false, notice: 'candidate-only', coarse: candidate.precision === 'coarse' };
  }
  return {
    place: candidate.label,
    placeSource: 'gps',
    applied: true,
    notice: candidate.precision === 'coarse' ? 'filled-coarse' : 'filled',
    coarse: candidate.precision === 'coarse'
  };
}

/** 常用地点：优先用户词典里的地点含义，其次最近待办地点，最后内置默认项 */
export function collectCommonPlaces({ lexiconEntries, recentTodos, defaults } = {}) {
  const out = [];
  const add = (v) => {
    const s = String(v === undefined || v === null ? '' : v).trim();
    if (!s || out.indexOf(s) >= 0) return;
    out.push(s);
  };
  (Array.isArray(lexiconEntries) ? lexiconEntries : []).forEach((e) => {
    if (!e || e.type === 'time_alias') return;
    if (e.type && e.type !== 'place') return;
    add(e.meaning || e.term);
  });
  (Array.isArray(recentTodos) ? recentTodos : []).forEach((t) => add(t && t.place));
  const base = Array.isArray(defaults) ? defaults : DEFAULT_COMMON_PLACES;
  base.forEach(add);
  return out.slice(0, 8);
}
