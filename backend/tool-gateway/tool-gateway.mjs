/**
 * 工具网关（天气 / 附近场所工具）
 * ------------------------------------------------------------------
* 只保留外部工具能力：高德/和风/Open-Meteo 天气与高德附近场所。
 * 账号、地点词典、知识库、待办、建议、一句话解析等业务数据全部由
 * Java Servlet 后端处理；本服务不再读写任何业务数据库。
 * 为兼容未改动的移动 App（仍把 7801 当"网关"），本服务把 /api/* 与
 * /v1/todo/parse 原样转发给 Java 后端（MMBOX_BACKEND_BASE，默认
 * http://127.0.0.1:8080/sanmao），自己不做任何业务计算或落库。
 *
 * 运行（在 backend/tool-gateway 目录或仓库根目录）：
 *   node backend/tool-gateway/tool-gateway.mjs --port 7801
 *   node backend/tool-gateway/tool-gateway.mjs --fixture
 *   node backend/tool-gateway/tool-gateway.mjs --selftest
 *
 * 环境变量见 backend/tool-gateway/env.local.example
 */

import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { fixtureFor } from './fixtures.mjs';

// 自动读取同目录 env.local（本地密钥不进仓库）；已存在的环境变量优先
const HERE = path.dirname(fileURLToPath(import.meta.url));
try {
  const envFile = path.join(HERE, 'env.local');
  if (fs.existsSync(envFile)) {
    for (const line of fs.readFileSync(envFile, 'utf8').split(/\r?\n/)) {
      const m = /^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/.exec(line);
      if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2];
    }
  }
} catch (e) {
  /* 读取 env.local 失败不影响无密钥/fixture 运行 */
}
const args = process.argv.slice(2);
const hasFlag = (f) => args.includes(f);
const argOf = (name, fallback) => {
  const i = args.indexOf(name);
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
};

const PORT = Number(argOf('--port', process.env.PORT || 7801));
// 默认监听所有网卡，手机才连得上；只想本机调试时 --host 127.0.0.1
const HOST = argOf('--host', process.env.HOST_BIND || '0.0.0.0');
const AMAP_KEY = process.env.AMAP_KEY || '';
const AMAP_WEB_SERVICE_KEY = process.env.AMAP_WEB_SERVICE_KEY || AMAP_KEY;
const NEARBY_POI_TYPES = '050000|060000|070000|080000|090000|100000|110000|120000|130000|140000|150000|160000|170000|190000|200000';
const QWEATHER_KEY = process.env.QWEATHER_KEY || '';
// 新账号的 Key 绑定了专属 API Host（形如 xxxx.re.qweatherapi.com），
// 用 devapi.qweather.com 会返回 403 Invalid Host
const QWEATHER_HOST = (process.env.QWEATHER_HOST || '').trim();
const FORCE_FIXTURE = hasFlag('--fixture') || process.env.FIXTURE === '1';
const PROVIDER = process.env.WEATHER_PROVIDER || 'auto';
const OPEN_METEO_ON = process.env.OPEN_METEO !== '0';
// 没有任何 Key 时自动用 Open-Meteo；它不需要注册，且带逐小时与降水概率
const USE_FIXTURE = FORCE_FIXTURE || (!AMAP_KEY && !OPEN_METEO_ON);
// Java Servlet 后端地址：仅用于把移动 App 的旧网关路径原样转发过去
const BACKEND_BASE = (process.env.MMBOX_BACKEND_BASE || 'http://127.0.0.1:8080/sanmao').replace(/\/+$/, '');

const CACHE_TTL = 10 * 60 * 1000;
const UPSTREAM_TIMEOUT = 5000;
const CITY_RE = /^[\u4e00-\u9fa5]{2,10}$/;

/** 和风需要城市 ID，这里只放常用几个；没有映射就走纯高德 */
const QWEATHER_CITY_ID = {
  北京: '101010100',
  上海: '101020100',
  广州: '101280101',
  深圳: '101280601',
  杭州: '101210101',
  成都: '101270101',
  武汉: '101200101',
  西安: '101110101',
  南京: '101190101',
  重庆: '101040100'
};

const cache = new Map();

// ---------- 时间 ----------

function todayShanghai() {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit'
  }).format(new Date());
}

function addDays(iso, n) {
  const d = new Date(iso + 'T12:00:00Z');
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

// ---------- 输出工具 ----------

function ok(payload) {
  return { ok: true, ...payload };
}

/**
 * 把 hourly 里实际存在的时刻单独列成 time_slots。
 * 模型要"给早上配个钟点"时，直接从这张白名单里挑，比让它自己扫 hourly 数组可靠。
 */
function withTimeSlots(payload) {
  payload.time_slots = Array.isArray(payload.hourly)
    ? payload.hourly.map((h) => h && h.time).filter(Boolean)
    : [];
  return payload;
}

function fail(code, message, extra) {
  return { ok: false, error: Object.assign({ code, message }, extra || {}) };
}

// ---------- 校验 ----------

function validate(input) {
  if (!input || typeof input !== 'object') {
    return fail('BAD_REQUEST', '请求体必须是对象');
  }
  const rawCity = String(input.city || '').trim();
  const city = rawCity.replace(/市$/, '');
  if (!city) return fail('BAD_REQUEST', '缺少 city');
  if (!CITY_RE.test(city)) {
    return fail('BAD_REQUEST', 'city 必须是 2–10 个中文字符');
  }

  const date = String(input.date || '').trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
    return fail('BAD_REQUEST', 'date 必须是 YYYY-MM-DD');
  }
  const today = todayShanghai();
  const latest = addDays(today, 6);
  if (date < today || date > latest) {
    return fail('DATE_OUT_OF_RANGE', `只能查 ${today} 到 ${latest}`);
  }

  const need = input.need === undefined ? 'daily' : String(input.need);
  if (!['daily', 'hourly'].includes(need)) {
    return fail('BAD_REQUEST', 'need 只能是 daily 或 hourly');
  }

  return { ok: true, city, date, need, today };
}

// ---------- 上游 ----------

async function fetchJSON(url) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), UPSTREAM_TIMEOUT);
  try {
    const resp = await fetch(url, { signal: controller.signal });
    if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
    return await resp.json();
  } finally {
    clearTimeout(timer);
  }
}

function num(v) {
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

async function fromAmap(city, date, need) {
  const baseUrl =
    'https://restapi.amap.com/v3/weather/weatherInfo?key=' +
    encodeURIComponent(AMAP_KEY) +
    '&city=' +
    encodeURIComponent(city) +
    '&extensions=all';

  const data = await fetchJSON(baseUrl);
  if (String(data.status) !== '1') {
    const info = String(data.info || '高德返回失败');
    if (/INVALID_USER_KEY|SERVICE_NOT_AVAILABLE/.test(String(data.infocode))) {
      return fail('UPSTREAM_ERROR', `高德服务不可用（${data.infocode}）`);
    }
    return fail('UPSTREAM_ERROR', info);
  }

  const forecast = Array.isArray(data.forecasts) ? data.forecasts[0] : null;
  if (!forecast || !Array.isArray(forecast.casts)) {
    return fail('CITY_NOT_FOUND', `未找到城市“${city}”`);
  }
  const cast = forecast.casts.find((c) => c.date === date);
  if (!cast) {
    return fail('DATE_OUT_OF_RANGE', `高德没有 ${date} 的预报`);
  }

  const payload = {
    city,
    date,
    provider: 'amap',
    coverage: ['daily'],
    daily: {
      condition_day: cast.dayweather || '',
      condition_night: cast.nightweather || '',
      temp_min_c: num(cast.nighttemp),
      temp_max_c: num(cast.daytemp),
      wind_dir: cast.daywind || '',
      wind_scale: cast.daypower || ''
    },
    now: null,
    hourly: null,
    missing: ['precip_prob', 'hourly']
  };

  return ok(withTimeSlots(payload));
}

async function attachNow(payload, city) {
  try {
    const url =
      'https://restapi.amap.com/v3/weather/weatherInfo?key=' +
      encodeURIComponent(AMAP_KEY) +
      '&city=' +
      encodeURIComponent(city) +
      '&extensions=base';
    const data = await fetchJSON(url);
    const live = Array.isArray(data.lives) ? data.lives[0] : null;
    if (live) {
      payload.now = {
        temp_c: num(live.temperature),
        humidity: num(live.humidity),
        condition: live.weather || ''
      };
      payload.coverage.push('now');
      payload.missing = payload.missing.filter((m) => m !== 'now');
    }
  } catch (e) {
    /* 实况拿不到不影响主流程 */
  }
  return payload;
}

const qwGeoCache = new Map();

/** 和风的城市 ID：先用内置表，查不到再走 GeoAPI */
async function qweatherLocation(city) {
  if (QWEATHER_CITY_ID[city]) return QWEATHER_CITY_ID[city];
  if (qwGeoCache.has(city)) return qwGeoCache.get(city);
  try {
    const geoBase = QWEATHER_HOST ? 'https://' + QWEATHER_HOST + '/geo/v2/city/lookup' : 'https://geoapi.qweather.com/v2/city/lookup';
    const url =
      geoBase + '?location=' +
      encodeURIComponent(city) +
      '&number=1&key=' +
      encodeURIComponent(QWEATHER_KEY);
    const data = await fetchJSON(url);
    const id = String(data.code) === '200' && data.location && data.location[0]
      ? data.location[0].id
      : null;
    qwGeoCache.set(city, id);
    return id;
  } catch (e) {
    return null;
  }
}

/** 和风：7d 取当天概况，24h 取逐小时与降水概率 */
async function fromQWeather(city, date, need, today) {
  const id = await qweatherLocation(city);
  if (!id) return fail('CITY_NOT_FOUND', '未找到城市“' + city + '”');

  const host = QWEATHER_HOST || 'devapi.qweather.com';
  const base = 'https://' + host + '/v7/weather/';
  const q = '?location=' + id + '&key=' + encodeURIComponent(QWEATHER_KEY);

  const dailyRes = await fetchJSON(base + '7d' + q);
  if (String(dailyRes.code) !== '200') {
    return fail('UPSTREAM_ERROR', '和风返回 ' + dailyRes.code);
  }
  const day = (dailyRes.daily || []).find((d) => d.fxDate === date);
  if (!day) return fail('DATE_OUT_OF_RANGE', '和风没有 ' + date + ' 的预报');

  const payload = {
    city,
    date,
    provider: 'qweather',
    coverage: ['daily'],
    daily: {
      condition_day: day.textDay || '',
      condition_night: day.textNight || '',
      temp_min_c: num(day.tempMin),
      temp_max_c: num(day.tempMax),
      wind_dir: day.windDirDay || '',
      wind_scale: day.windScaleDay || ''
    },
    now: null,
    hourly: null,
    missing: ['hourly', 'precip_prob']
  };

  if (date === today) {
    try {
      const nowRes = await fetchJSON(base + 'now' + q);
      if (String(nowRes.code) === '200' && nowRes.now) {
        payload.now = {
          temp_c: num(nowRes.now.temp),
          humidity: num(nowRes.now.humidity),
          condition: nowRes.now.text || ''
        };
        payload.coverage.push('now');
        payload.missing = payload.missing.filter((m) => m !== 'now');
      }
    } catch (e) {
      /* 实况失败不影响主流程 */
    }
  }

  try {
    const hoursRes = await fetchJSON(base + '24h' + q);
    if (String(hoursRes.code) === '200' && Array.isArray(hoursRes.hourly)) {
      const hours = hoursRes.hourly
        .filter((h) => String(h.fxTime || '').slice(0, 10) === date)
        .map((h) => ({
          time: String(h.fxTime || '').slice(11, 16),
          temp_c: num(h.temp),
          humidity: num(h.humidity),
          precip_prob: num(h.pop)
        }))
        .filter((h) => h.time);

      if (hours.length) {
        payload.hourly = hours;
        payload.coverage.push('hourly');
        payload.missing = payload.missing.filter((m) => m !== 'hourly');
        if (hours.some((h) => h.precip_prob !== null)) {
          payload.coverage.push('precip_prob');
          payload.missing = payload.missing.filter((m) => m !== 'precip_prob');
        }
      }
    }
  } catch (e) {
    /* 逐小时失败就只给当天概况 */
  }

  return ok(withTimeSlots(payload));
}

// ---------- Open-Meteo（无需 Key，带逐小时与降水概率） ----------

const WMO_TEXT = {
  0: '晴', 1: '晴间多云', 2: '多云', 3: '阴',
  45: '雾', 48: '雾凇',
  51: '毛毛雨', 53: '小雨', 55: '中雨',
  56: '冻雨', 57: '冻雨',
  61: '小雨', 63: '中雨', 65: '大雨',
  66: '冻雨', 67: '冻雨',
  71: '小雪', 73: '中雪', 75: '大雪', 77: '米雪',
  80: '阵雨', 81: '强阵雨', 82: '暴雨',
  85: '阵雪', 86: '强阵雪',
  95: '雷阵雨', 96: '雷阵雨伴冰雹', 99: '雷阵雨伴冰雹'
};

const geoCache = new Map();

/** 米每秒 → 蒲福风级 */
function beaufort(ms) {
  const v = Number(ms);
  if (!Number.isFinite(v)) return '';
  const table = [0.3, 1.6, 3.4, 5.5, 8.0, 10.8, 13.9, 17.2, 20.8, 24.5];
  let level = 0;
  for (let i = 0; i < table.length; i += 1) {
    if (v >= table[i]) level = i + 1;
  }
  return String(level);
}

async function geocode(city) {
  if (geoCache.has(city)) return geoCache.get(city);
  const url =
    'https://geocoding-api.open-meteo.com/v1/search?name=' +
    encodeURIComponent(city) +
    '&count=1&language=zh&format=json';
  const data = await fetchJSON(url);
  const hit = Array.isArray(data.results) ? data.results[0] : null;
  const loc = hit ? { lat: hit.latitude, lon: hit.longitude, name: hit.name } : null;
  geoCache.set(city, loc);
  return loc;
}

async function fromOpenMeteo(city, date, need, today) {
  const loc = await geocode(city);
  if (!loc) return fail('CITY_NOT_FOUND', '未找到城市“' + city + '”');

  const url =
    'https://api.open-meteo.com/v1/forecast?latitude=' + loc.lat +
    '&longitude=' + loc.lon +
    '&timezone=Asia%2FShanghai&forecast_days=7' +
    '&current=temperature_2m,relative_humidity_2m,weather_code' +
    '&daily=weather_code,temperature_2m_max,temperature_2m_min,wind_speed_10m_max,wind_direction_10m_dominant' +
    '&hourly=temperature_2m,relative_humidity_2m,precipitation_probability,weather_code';

  const data = await fetchJSON(url);
  const daily = data.daily || {};
  const idx = (daily.time || []).indexOf(date);
  if (idx < 0) return fail('DATE_OUT_OF_RANGE', '只能查今天起七天');

  const hours = [];
  const times = (data.hourly && data.hourly.time) || [];
  for (let i = 0; i < times.length; i += 1) {
    if (String(times[i]).slice(0, 10) !== date) continue;
    hours.push({
      time: String(times[i]).slice(11, 16),
      temp_c: num(data.hourly.temperature_2m[i]),
      humidity: num(data.hourly.relative_humidity_2m[i]),
      precip_prob: num(data.hourly.precipitation_probability[i])
    });
  }

  const payload = {
    city,
    date,
    provider: 'open-meteo',
    coverage: ['daily'],
    daily: {
      condition_day: WMO_TEXT[daily.weather_code[idx]] || '',
      condition_night: WMO_TEXT[daily.weather_code[idx]] || '',
      temp_min_c: num(daily.temperature_2m_min[idx]),
      temp_max_c: num(daily.temperature_2m_max[idx]),
      wind_dir: '',
      wind_scale: beaufort(daily.wind_speed_10m_max[idx])
    },
    now: null,
    hourly: null,
    missing: ['hourly', 'precip_prob']
  };

  if (date === today && data.current) {
    payload.now = {
      temp_c: num(data.current.temperature_2m),
      humidity: num(data.current.relative_humidity_2m),
      condition: WMO_TEXT[data.current.weather_code] || ''
    };
    payload.coverage.push('now');
    payload.missing = payload.missing.filter((m) => m !== 'now');
  }

  if (hours.length) {
    payload.hourly = hours;
    payload.coverage.push('hourly');
    payload.missing = payload.missing.filter((m) => m !== 'hourly');
    if (hours.some((h) => h.precip_prob !== null)) {
      payload.coverage.push('precip_prob');
      payload.missing = payload.missing.filter((m) => m !== 'precip_prob');
    }
  }

  return ok(withTimeSlots(payload));
}

async function build(city, date, need, today) {
  if (USE_FIXTURE) {
    const fx = fixtureFor(city, date, need === 'hourly' ? 'hourly' : 'daily');
    return ok(withTimeSlots({ ...fx, provider: 'fixture' }));
  }

  // 和风 > Open-Meteo > 高德；可用 WEATHER_PROVIDER 强制指定。
  // 和风的 24h 逐小时只覆盖未来 24 小时，超出时改用 Open-Meteo 的 7 天逐小时预报。
  let qweatherPartial = null;
  if (PROVIDER === 'auto' || PROVIDER === 'qweather') {
    if (QWEATHER_KEY) {
      const r = await fromQWeather(city, date, need, today);
      if (PROVIDER === 'qweather') return r;
      if (r.ok) {
        const lacksHourly = need === 'hourly' && (!Array.isArray(r.hourly) || r.hourly.length === 0);
        if (!lacksHourly) return r;
        qweatherPartial = r;
      }
    }
  }
  if (PROVIDER === 'auto' || PROVIDER === 'openmeteo') {
    if (OPEN_METEO_ON) {
      try {
        const r = await fromOpenMeteo(city, date, need, today);
        if (r.ok || !qweatherPartial) return r;
      } catch (e) {
        if (PROVIDER === 'openmeteo') {
          const timeout = e.name === 'AbortError';
          return fail(timeout ? 'UPSTREAM_TIMEOUT' : 'UPSTREAM_ERROR', 'Open-Meteo 请求失败');
        }
      }
    }
  }
  if (qweatherPartial) return qweatherPartial;
  if (PROVIDER === 'amap' && !AMAP_KEY) {
    return fail('UPSTREAM_ERROR', '未配置 AMAP_KEY');
  }

  let result;
  try {
    result = await fromAmap(city, date, need);
  } catch (e) {
    const timeout = e.name === 'AbortError';
    return fail(timeout ? 'UPSTREAM_TIMEOUT' : 'UPSTREAM_ERROR',
      timeout ? '天气服务响应超时' : '天气服务请求失败');
  }
  if (!result.ok) return result;

  const payload = result;
  if (date === today) await attachNow(payload, city);
  return payload;
}

// ---------- HTTP ----------

function readBody(req) {
  return new Promise((resolve, reject) => {
    let raw = '';
    req.on('data', (c) => {
      raw += c;
      if (raw.length > 64 * 1024) reject(new Error('body too large'));
    });
    req.on('end', () => {
      try {
        resolve(raw ? JSON.parse(raw) : {});
      } catch (e) {
        reject(e);
      }
    });
    req.on('error', reject);
  });
}

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization, Accept, Origin, X-Requested-With',
  'Access-Control-Max-Age': '86400'
};

function send(res, status, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(status, {
    ...CORS_HEADERS,
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body)
  });
  res.end(body);
}

function readRawBody(req, limitBytes = 2 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size > limitBytes) {
        reject(new Error('body too large'));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

/**
 * 透明转发到 Java 后端：不解析/不修改业务数据，只搬运请求和响应。
 * 这样移动 App 的旧配置（gatewayBase=...:7801）可以继续使用，而真正的
 * 业务逻辑与数据全部在 Java Servlet 后端。
 */
async function proxyToBackend(req, res, url) {
  let body;
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    try {
      body = await readRawBody(req);
    } catch (e) {
      return send(res, 413, fail('BAD_REQUEST', '请求体过大'));
    }
  }
  const headers = { Accept: req.headers.accept || 'application/json' };
  if (req.headers.authorization) headers.Authorization = req.headers.authorization;
  if (req.headers['content-type']) headers['Content-Type'] = req.headers['content-type'];
  const target = BACKEND_BASE + url.pathname + url.search;
  try {
    const upstream = await fetch(target, {
      method: req.method,
      headers,
      body: body && body.length ? body : undefined
    });
    const buf = Buffer.from(await upstream.arrayBuffer());
    res.writeHead(upstream.status, {
      ...CORS_HEADERS,
      'Content-Type': upstream.headers.get('content-type') || 'application/json; charset=utf-8',
      'Content-Length': buf.length
    });
    res.end(buf);
  } catch (e) {
    console.error('[gateway] 转发到 Java 后端失败', target, e && e.message);
    send(res, 502, fail('NETWORK', '业务后端暂时不可用，请确认 Java 服务已启动'));
  }
}

async function handleWeather(req, res) {
  let input;
  try {
    input = await readBody(req);
  } catch (e) {
    return send(res, 400, fail('BAD_REQUEST', 'JSON 解析失败'));
  }

  const checked = validate(input);
  if (!checked.ok) return send(res, 200, checked);

  const { city, date, need, today } = checked;
  const key = `${city}|${date}|${need}`;
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < CACHE_TTL) {
    return send(res, 200, { ...hit.value, cached: true });
  }

  const started = Date.now();
  const payload = await build(city, date, need, today);
  cache.set(key, { at: Date.now(), value: payload });

  console.log(
    `[tool] ${city} ${date} ${need} → ${payload.ok ? payload.provider : payload.error.code} ${Date.now() - started}ms`
  );
  return send(res, 200, payload);
}
async function fetchAmap(endpoint, params) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 3500);
  try {
    const query = new URLSearchParams({ ...params, key: AMAP_WEB_SERVICE_KEY });
    const resp = await fetch('https://restapi.amap.com' + endpoint + '?' + query, { signal: controller.signal });
    if (!resp.ok) return null;
    const data = await resp.json();
    return data && data.status === '1' ? data : null;
  } catch (e) {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

// 客户端只传前台 GPS 坐标；转换与密钥只留在服务端，返回同坐标系的候选供客户端排序。
async function handleNearbyPlaces(res, url) {
  if (!AMAP_WEB_SERVICE_KEY) return send(res, 503, fail('POI_UNAVAILABLE', '附近场所服务未配置，可手填或选择常用地点'));
  const rawLat = String(url.searchParams.get('lat') || '').trim();
  const rawLng = String(url.searchParams.get('lng') || '').trim();
  const rawRadius = String(url.searchParams.get('radius') || '').trim();
  const num = /^-?\d+(?:\.\d+)?$/;
  const lat = Number(rawLat);
  const lng = Number(rawLng);
  if (!num.test(rawLat) || !num.test(rawLng) || !Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) {
    return send(res, 400, fail('BAD_REQUEST', '定位坐标无效'));
  }
  if (rawRadius && (!num.test(rawRadius) || !(Number(rawRadius) > 0))) return send(res, 400, fail('BAD_REQUEST', '附近范围无效'));
  const radius = Math.min(3000, Math.max(100, Number(rawRadius) || 1000));
  const converted = await fetchAmap('/v3/assistant/coordinate/convert', {
    locations: lng.toFixed(6) + ',' + lat.toFixed(6),
    coordsys: 'gps'
  });
  const originPair = String(converted && converted.locations || '').split(',');
  if (originPair.length !== 2) return send(res, 502, fail('POI_UNAVAILABLE', '暂时无法获取附近场所，可手填或选择常用地点'));
  const originLng = Number(originPair[0]);
  const originLat = Number(originPair[1]);
  if (!Number.isFinite(originLat) || !Number.isFinite(originLng) || Math.abs(originLat) > 90 || Math.abs(originLng) > 180) {
    return send(res, 502, fail('POI_UNAVAILABLE', '暂时无法获取附近场所，可手填或选择常用地点'));
  }
  const around = await fetchAmap('/v5/place/around', {
    location: originLng.toFixed(6) + ',' + originLat.toFixed(6),
    radius: String(radius),
    types: NEARBY_POI_TYPES,
    sortrule: 'distance',
    page_size: '25'
  });
  if (!around) return send(res, 502, fail('POI_UNAVAILABLE', '暂时无法获取附近场所，可手填或选择常用地点'));
  const pois = [];
  for (const p of Array.isArray(around.pois) ? around.pois : []) {
    if (!p || typeof p.name !== 'string' || !p.name.trim()) continue;
    const pair = String(p.location || '').split(',');
    if (pair.length !== 2) continue;
    const plng = Number(pair[0]);
    const plat = Number(pair[1]);
    if (!Number.isFinite(plat) || !Number.isFinite(plng) || Math.abs(plat) > 90 || Math.abs(plng) > 180) continue;
    pois.push({ name: p.name.trim(), lat: plat, lng: plng });
  }
  return send(res, 200, { ok: true, origin: { lat: originLat, lng: originLng }, pois });
}

const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://localhost');

  // 允许 Java 后端或本地浏览器直接调用
  if (req.method === 'OPTIONS') {
    res.writeHead(204, CORS_HEADERS);
    res.end();
    return;
  }

  if (req.method === 'GET' && url.pathname === '/health') {
    return send(res, 200, {
      ok: true,
      role: 'tool-gateway',
      fixture: USE_FIXTURE,
      provider: PROVIDER,
      amap: !!AMAP_KEY,
      qweather: !!QWEATHER_KEY,
      openMeteo: OPEN_METEO_ON,
      today: todayShanghai()
    });
  }

  // 移动 App 兼容：业务接口全部转发给 Java 后端；Node 不处理任何业务数据
  if (url.pathname.startsWith('/api/') || url.pathname === '/v1/todo/parse') {
    return proxyToBackend(req, res, url);
  }

  if (req.method === 'POST' && url.pathname === '/tools/get_weather') {
    return handleWeather(req, res).catch((e) => {
      console.error('[tool] 未捕获异常', e);
      if (!res.headersSent) send(res, 500, fail('UPSTREAM_ERROR', '网关内部错误'));
    });
  }

  if (req.method === 'GET' && url.pathname === '/tools/location/nearby') {
    return handleNearbyPlaces(res, url).catch((e) => {
      console.error('[tool] 附近场所异常', e);
      if (!res.headersSent) send(res, 500, fail('POI_UNAVAILABLE', '暂时无法获取附近场所，可手填或选择常用地点'));
    });
  }

  return send(res, 404, fail('BAD_REQUEST', 'not found'));
});

// ---------- 自检 ----------

async function selftest() {
  const base = `http://127.0.0.1:${PORT}`;
  const today = todayShanghai();
  const cases = [
    { name: '今天 daily', body: { city: '广州', date: today, need: 'daily' } },
    { name: '明天 hourly', body: { city: '广州', date: addDays(today, 1), need: 'hourly' } },
    { name: '超范围', body: { city: '广州', date: addDays(today, 9), need: 'daily' } },
    { name: '城市非法', body: { city: 'Guangzhou', date: today } },
    { name: '参数缺失', body: { city: '广州' } }
  ];
  for (const c of cases) {
    const resp = await fetch(base + '/tools/get_weather', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(c.body)
    });
    const json = await resp.json();
    const tag = json.ok ? `ok(${json.provider})` : `err(${json.error.code})`;
    console.log(`  ${c.name.padEnd(10)} → ${tag}`);
  }
}

server.listen(PORT, HOST, async () => {
  console.log(
    `tool gateway: http://${HOST}:${PORT}  provider=${PROVIDER}  fixture=${USE_FIXTURE}  ` +
    `qweather=${!!QWEATHER_KEY}${QWEATHER_HOST ? '@' + QWEATHER_HOST : ''} openMeteo=${OPEN_METEO_ON} amap=${!!AMAP_KEY}`
  );
  if (hasFlag('--selftest')) {
    try {
      await selftest();
    } finally {
      server.close(() => process.exit(0));
    }
  }
});
