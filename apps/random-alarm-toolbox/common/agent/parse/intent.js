const WEEK_MAP = { 一: 1, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6, 日: 0, 天: 0 };
const CITY_RE = /^[\u4e00-\u9fa5]{2,10}$/;

const OUTDOOR_RE = new RegExp(
  [
    '跑步', '晨跑', '夜跑', '长跑', '越野', '徒步', '爬山', '登山', '爬', '露营', '野餐',
    '钓鱼', '游泳', '海边', '沙滩', '公园', '动物园', '植物园', '拍照', '摄影',
    '洗车', '晾', '晒被子', '晒衣服', '晾晒', '郊游', '踏青', '打球', '篮球',
    '足球', '羽毛球', '网球', '高尔夫', '滑雪', '滑板', '骑行', '骑车', '单车',
    '步行', '散步', '出门', '出行', '通勤', '上班', '下班', '带伞', '雨伞',
    '穿什么', '穿啥', '穿衣', '冷热', '风大', '航班', '高铁', '火车', '自驾',
    '旅游', '旅行', '逛', '公里', '跑\\s*\\d', '天气', '下雨', '台风',
    '降温', '升温', '冷空气', '温度'
  ].join('|')
);

// 「去／到 + 地点」说明要出门，天气会影响路上（带伞、穿衣）；
// 但单纯的「看电影」不算，只有「去电影院」才算出走。
const PLACE = [
  '图书馆', '自习室', '教室', '食堂', '饭堂', '超市', '商场', '菜市场', '市场',
  '医院', '银行', '邮局', '车站', '机场', '驿站', '快递点', '便利店', '药店',
  '健身房', '操场', '体育馆', '打印店', '书店', '教室楼', '教学楼', '办公室',
  '电影院', '剧场', '音乐厅', '咖啡厅', '咖啡馆', '餐厅', '饭馆', '景点', '景区', '展会',
  '学校', '公司', '单位', '宿舍楼下'
].join('|');

const OUTING_RE = new RegExp(
  '(?:出门|出去|外出|户外|露天)' +
  '|(?:去|到|前往|赴|赶去|跑去)[^，。；！？]{0,6}(?:' + PLACE + ')'
);

const INDOOR_RE = new RegExp(
  [
    '开会', '会议', '打电话', '电话', '写代码', '编程', '写报告', '报告',
    '交作业', '作业', '背单词', '单词', '看电影', '看剧', '追剧',
    '整理房间', '打扫', '做饭', '洗碗', '睡觉', '午睡', '学习', '读书',
    '复习', '考试', '网购', '付款', '缴费', '洗衣服', '做家务', '在家'
  ].join('|')
);

const HOURLY_RE = new RegExp(
  [
    '凌晨', '清晨', '早上', '上午', '中午', '午后', '下午', '傍晚', '晚上',
    '今晚', '明早', '明晚', '夜里', '几点', '什么时候', '时段',
    '跑步', '晨跑', '夜跑', '骑车', '骑行', '通勤', '上班', '下班',
    '\\d{1,2}[:：]\\d{2}'
  ].join('|')
);

const OUT_OF_RANGE_RE = /下周|下星期|下个?月|明年|年底/;

function addDays(iso, n) {
  const d = new Date(iso + 'T12:00:00Z');
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

function weekdayOf(iso) {
  return new Date(iso + 'T12:00:00Z').getUTCDay();
}

function safeToday(today) {
  return /^\d{4}-\d{2}-\d{2}$/.test(String(today || ''))
    ? String(today)
    : new Date().toISOString().slice(0, 10);
}

function rangeCheck(date, today, source) {
  const latest = addDays(today, 6);
  if (date < today || date > latest) {
    return { date: '', source: 'out_of_range', missing: ['date_out_of_range'] };
  }
  return { date, source, missing: [] };
}

function resolveDate(text, today) {
  const s = String(text || '');

  if (OUT_OF_RANGE_RE.test(s)) {
    return { date: '', source: 'out_of_range', missing: ['date_out_of_range'] };
  }

  const md = /(\d{1,2})月(\d{1,2})[日号]/.exec(s);
  if (md) {
    const iso = today.slice(0, 4) + '-' + md[1].padStart(2, '0') + '-' + md[2].padStart(2, '0');
    return rangeCheck(iso, today, 'explicit');
  }

  if (/大后天|三天后/.test(s)) return rangeCheck(addDays(today, 3), today, 'explicit');
  if (/后天/.test(s)) return rangeCheck(addDays(today, 2), today, 'explicit');
  if (/明天|明早|明晚|明日/.test(s)) return rangeCheck(addDays(today, 1), today, 'explicit');
  if (/今天|今晚|今日/.test(s)) return rangeCheck(today, today, 'explicit');

  if (/周末/.test(s)) {
    let delta = (6 - weekdayOf(today) + 7) % 7;
    if (delta === 0) delta = 7;
    return rangeCheck(addDays(today, delta), today, 'explicit');
  }

  const weekday = /(?:周|星期|礼拜)([一二三四五六日天])/.exec(s);
  if (weekday) {
    const delta = (WEEK_MAP[weekday[1]] - weekdayOf(today) + 7) % 7;
    return rangeCheck(addDays(today, delta), today, 'explicit');
  }

  return rangeCheck(today, today, 'default');
}

function normalizeCity(city) {
  const clean = String(city || '').trim().replace(/市$/, '');
  if (CITY_RE.test(clean)) return { city: clean, cityDefaulted: false };
  return { city: '广州', cityDefaulted: true };
}

export function classifyTodo({ title, note, city, today } = {}) {
  const text = String(title || '') + ' ' + String(note || '');
  const baseToday = safeToday(today);
  const cityInfo = normalizeCity(city);

  const goingOut = OUTING_RE.test(text);
  const outdoor = OUTDOOR_RE.test(text);
  const indoor = INDOOR_RE.test(text);

  let mode = 'unknown';
  // 出门这件事优先于「学习/看书」这类室内动作词
  if (outdoor || goingOut) mode = 'outdoor';
  else if (indoor) mode = 'indoor';

  const need = mode === 'outdoor' && HOURLY_RE.test(text) ? 'hourly' : 'daily';
  const dateInfo = mode === 'outdoor'
    ? resolveDate(text, baseToday)
    : { date: '', source: 'none', missing: [] };

  return {
    mode,
    date: dateInfo.date,
    dateSource: dateInfo.source,
    city: cityInfo.city,
    cityDefaulted: cityInfo.cityDefaulted,
    need,
    missing: dateInfo.missing
  };
}
