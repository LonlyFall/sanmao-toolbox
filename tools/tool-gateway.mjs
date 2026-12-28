/**
 * 工具网关（contract v1.0.0 §5.3）
 * ------------------------------------------------------------------
 * 模型不执行工具，客户端把 tool_calls 的参数打到这里，由网关做校验、
 * 请求高德/和风、规范化成契约规定的结构，再回填给模型。
 *
 * 运行：
 *   AMAP_KEY=xxx node tools/tool-gateway.mjs --port 7801
 *   node tools/tool-gateway.mjs --fixture          # 无 Key 时用固定数据开发
 *   node tools/tool-gateway.mjs --selftest         # 自检：起服务、打三次、打印、退出
 *
 * 环境变量：
 *   AMAP_KEY       高德 Web 服务 Key（必填，否则自动降级 fixture）
 *   QWEATHER_KEY   和风天气 Key（可选，用于逐小时与降水概率）
 *   PORT           默认 7801
 *   FIXTURE=1      强制 fixture
 */

import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { fixtureFor } from './fixtures.mjs';
import { createUserStore } from './user-store.mjs';
import { chunkText, embedTexts, rankChunks, toBuffer } from './kb.mjs';
import { createTodoParser, PARSE_PATH, errorEnvelope } from './todo-parse.mjs';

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

// 用户库：默认放在仓库根目录的 data/users.db，测试可用 MMBOX_DATA 指向临时目录
const HERE = path.dirname(fileURLToPath(import.meta.url));
const DATA_DIR = process.env.MMBOX_DATA || path.join(HERE, '..', 'data');
const users = createUserStore(path.join(DATA_DIR, 'users.db'));

// 可选的 embedding 服务（OpenAI 兼容 /v1/embeddings）；不配就走中文二元词检索
const EMBED_BASE = process.env.EMBED_BASE || '';
const EMBED_MODEL = process.env.EMBED_MODEL || '';

// #14 一句话待办解析：复用本网关的 /v1/todo/parse。模型地址/名字/超时可用环境变量覆盖；
// 服务端超时按契约限制在 15–30 秒（默认 20 秒）。解析服务不读词库数据库，只用请求里的快照。
const PARSE_MODEL_BASE = (process.env.MMBOX_MODEL_BASE || process.env.MODEL_BASE || 'http://127.0.0.1:1234').replace(/\/+$/, '');
const PARSE_MODEL_NAME = process.env.MMBOX_MODEL_NAME || process.env.MODEL_NAME || 'qwen3.5-9b';
const PARSE_TIMEOUT_RAW = Number(argOf('--parse-timeout', process.env.MMBOX_PARSE_TIMEOUT_MS || 20000));
const PARSE_TIMEOUT_MS = Number.isFinite(PARSE_TIMEOUT_RAW)
  ? Math.min(30000, Math.max(15000, PARSE_TIMEOUT_RAW))
  : 20000;
const todoParser = createTodoParser({
  modelBase: PARSE_MODEL_BASE,
  modelName: PARSE_MODEL_NAME,
  modelTimeoutMs: PARSE_TIMEOUT_MS,
  log: (line) => console.log(line)
});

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

function bearer(req) {
  const h = String(req.headers.authorization || '');
  return h.replace(/^Bearer\s+/i, '').trim();
}

function clientIp(req) {
  const fwd = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim();
  return fwd || String(req.socket.remoteAddress || '').replace(/^::ffff:/, '');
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

/**
 * 用户接口。业务错误一律 200 + ok:false，和工具网关保持一致，
 * 客户端只需要看 error.code。
 */
async function handleApi(req, res, url) {
  const p = url.pathname;
  const method = req.method;

  let body = {};
  if (method === 'POST' || method === 'PUT') {
    try {
      body = await readBody(req);
    } catch (e) {
      return send(res, 200, fail('BAD_REQUEST', 'JSON 解析失败'));
    }
  }

  const token = bearer(req);

  try {
    if (method === 'POST' && p === '/api/register') {
      const r = users.register(body);
      return send(res, 200, { ok: true, user: r.user });
    }

    if (method === 'POST' && p === '/api/login') {
      const r = users.login({
        account: body.account,
        password: body.password,
        ip: clientIp(req),
        ua: req.headers['user-agent']
      });
      return send(res, 200, { ok: true, token: r.token, user: r.user, aliases: r.aliases });
    }

    if (method === 'POST' && p === '/api/logout') {
      users.logout(token);
      return send(res, 200, { ok: true });
    }

    const user = users.userByToken(token);
    if (!user) {
      return send(res, 200, fail('UNAUTHORIZED', '请先登录'));
    }

    if (method === 'GET' && p === '/api/me') {
      return send(res, 200, { ok: true, user, aliases: users.listAliases(user.id) });
    }

    if (method === 'GET' && p === '/api/location/nearby') {
      return await handleNearbyPlaces(res, url);
    }

    // ---------- 地点词典（#2 第二批，对齐 #14 契约 v0.1 §6） ----------
    // GET /api/lexicon 取整包快照；增改 POST，删除 DELETE，均带 base_version 做乐观并发控制。
    if (method === 'GET' && p === '/api/lexicon') {
      return send(res, 200, { ok: true, lexicon: users.getLexicon(user.id) });
    }

    if (method === 'POST' && p === '/api/lexicon/entries') {
      const r = users.createLexiconEntry(user.id, body);
      return send(res, 200, { ok: true, entry: r.entry, lexicon: r.lexicon });
    }

    const lexEntry = /^\/api\/lexicon\/entries\/([^/]+)$/.exec(p);
    if (lexEntry) {
      const entryId = decodeURIComponent(lexEntry[1]);
      if (method === 'POST' || method === 'PUT') {
        const r = users.updateLexiconEntry(user.id, entryId, body);
        return send(res, 200, { ok: true, entry: r.entry, lexicon: r.lexicon, changed: r.changed });
      }
      if (method === 'DELETE') {
        const baseVersion = url.searchParams.get('base_version') || undefined;
        const r = users.deleteLexiconEntry(user.id, entryId, baseVersion);
        return send(res, 200, { ok: true, removed: r.removed, lexicon: r.lexicon });
      }
    }

    if (method === 'GET' && p === '/api/aliases') {
      return send(res, 200, { ok: true, aliases: users.listAliases(user.id) });
    }

    if (method === 'POST' && p === '/api/aliases') {
      const alias = users.upsertAlias(user.id, body.alias, body.meaning);
      return send(res, 200, { ok: true, alias });
    }

    if (method === 'POST' && p === '/api/kb/documents') {
      const text = String(body.text || '');
      if (!text.trim()) return send(res, 200, fail('BAD_DOC', '内容不能为空'));
      const pieces = chunkText(text);
      if (!pieces.length) return send(res, 200, fail('BAD_DOC', '切不出片段'));

      const docId = users.createDoc(user.id, body.title || '未命名', body.source || 'manual');
      const ids = users.addChunks(user.id, docId, pieces);

      let embedded = 0;
      if (EMBED_BASE) {
        try {
          const vecs = await embedTexts(EMBED_BASE, EMBED_MODEL, pieces);
          if (vecs && vecs.length === pieces.length) {
            vecs.forEach((v, i) => {
              users.saveEmbedding(user.id, ids[i], toBuffer(v));
              embedded += 1;
            });
          }
        } catch (e) {
          /* 拿不到向量就保留关键词检索 */
        }
      }

      return send(res, 200, { ok: true, doc: { id: docId, chunks: pieces.length, embedded } });
    }

    if (method === 'GET' && p === '/api/kb/documents') {
      return send(res, 200, { ok: true, documents: users.listDocs(user.id), embed: !!EMBED_BASE });
    }

    const kbDel = /^\/api\/kb\/documents\/(\d+)$/.exec(p);
    if (method === 'DELETE' && kbDel) {
      const removed = users.removeDoc(user.id, kbDel[1]);
      return send(res, 200, removed ? { ok: true } : fail('NOT_FOUND', '没有这份文档'));
    }

    if (method === 'POST' && p === '/api/kb/search') {
      const query = String(body.query || '').trim();
      if (!query) return send(res, 200, fail('BAD_QUERY', '查询不能为空'));

      let qvec = null;
      if (EMBED_BASE) {
        try {
          const v = await embedTexts(EMBED_BASE, EMBED_MODEL, [query]);
          qvec = v && v[0] ? v[0] : null;
        } catch (e) {
          /* 退回关键词 */
        }
      }

      // 关键：只取当前用户的片段，SQL 层已经按 user_id 过滤
      const chunks = users.chunksForUser(user.id);
      const hits = rankChunks(chunks, query, qvec, Number(body.topK) || 3);
      return send(res, 200, {
        ok: true,
        mode: hits.length ? hits[0].mode : (EMBED_BASE ? 'vector' : 'keyword'),
        hits
      });
    }

    const del = /^\/api\/aliases\/(\d+)$/.exec(p);
    if (method === 'DELETE' && del) {
      const removed = users.removeAlias(user.id, del[1]);
      return send(res, 200, removed
        ? { ok: true }
        : fail('NOT_FOUND', '没有这条地点'));
    }

    return send(res, 404, fail('NOT_FOUND', '未知接口'));
  } catch (e) {
    const extra = {};
    if (typeof e.retryable === 'boolean') extra.retryable = e.retryable;
    if (e.details !== undefined) extra.details = e.details;
    return send(res, 200, fail(e.code || 'ERROR', e.message || '操作失败', extra));
  }
}

// ---------- #14 POST /v1/todo/parse ----------
// 契约要求成功响应直接是 schema-v0.1 对象，错误用 {ok:false,error} 且带对应 HTTP 状态，
// 所以这条路由不走 /api 那套“业务错误一律 200”的约定。
const PARSE_BODY_LIMIT = 512 * 1024;

function readRawBody(req, limitBytes) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    let done = false;
    req.on('data', (c) => {
      if (done) return;
      total += c.length;
      if (total > limitBytes) {
        done = true;
        reject(Object.assign(new Error('body too large'), { code: 'TOO_LARGE' }));
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => {
      if (done) return;
      done = true;
      resolve(Buffer.concat(chunks).toString('utf8'));
    });
    req.on('error', (e) => {
      if (done) return;
      done = true;
      reject(e);
    });
  });
}

async function handleTodoParse(req, res) {
  let raw;
  try {
    raw = await readRawBody(req, PARSE_BODY_LIMIT);
  } catch (e) {
    if (e && e.code === 'TOO_LARGE') {
      return send(res, 413, errorEnvelope('LEXICON_TOO_LARGE', '请求体过大'));
    }
    return send(res, 400, errorEnvelope('BAD_REQUEST', '读取请求体失败'));
  }
  let input;
  try {
    input = JSON.parse(raw || 'null');
  } catch (e) {
    return send(res, 400, errorEnvelope('BAD_REQUEST', 'JSON 解析失败'));
  }
  const result = await todoParser.parse(input);
  return send(res, result.status, result.body);
}

const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://localhost');

  // Browser H5 preview (cross-origin) sends a preflight before authenticated JSON calls.
  if (req.method === 'OPTIONS') {
    res.writeHead(204, CORS_HEADERS);
    res.end();
    return;
  }

  if (req.method === 'GET' && url.pathname === '/health') {
    return send(res, 200, {
      ok: true,
      fixture: USE_FIXTURE,
      provider: PROVIDER,
      amap: !!AMAP_KEY,
      qweather: !!QWEATHER_KEY,
      openMeteo: OPEN_METEO_ON,
      embed: !!EMBED_BASE,
      today: todayShanghai(),
      todoParse: true,
      parseModel: PARSE_MODEL_NAME
    });
  }

  if (url.pathname === PARSE_PATH) {
    if (req.method !== 'POST') {
      return send(res, 405, errorEnvelope('BAD_REQUEST', '只支持 POST'));
    }
    return handleTodoParse(req, res).catch((e) => {
      console.error('[parse] 未捕获异常', e && e.message);
      if (!res.headersSent) send(res, 500, errorEnvelope('INTERNAL', '解析服务内部错误'));
    });
  }

  if (url.pathname.startsWith('/api/')) {
    return handleApi(req, res, url);
  }

  if (req.method === 'POST' && url.pathname === '/tools/get_weather') {
    return handleWeather(req, res).catch((e) => {
      console.error('[tool] 未捕获异常', e);
      send(res, 500, fail('UPSTREAM_ERROR', '网关内部错误'));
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
    { name: '超范围', body: { city: '广州', date: addDays(today, 5), need: 'daily' } },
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
  console.log(`todo parse: ${PARSE_PATH}  model=${PARSE_MODEL_NAME}@${PARSE_MODEL_BASE} timeout=${PARSE_TIMEOUT_MS}ms`);
  if (hasFlag('--selftest')) {
    try {
      await selftest();
    } finally {
      server.close(() => process.exit(0));
    }
  }
});
