/**
 * 结构化建议校验与渲染单测（#10 P1）
 *   node test/advice.test.mjs
 */

import { resolveTodoDate } from '../common/agent/parse/date-resolver.js';
import { buildUserMessage } from '../common/agent/llm/prompt.js';
import {
  SCHEMA_VERSION,
  parseAdvice,
  validateAdvice,
  renderAdvice,
  safeFallback,
  clarifyText,
  dateAnchor,
  wrongDatesIn
} from '../common/agent/llm/advice.js';

const TODAY = '2026-12-10'; // 周四，与硬门禁基准一致

let pass = 0;
let fail = 0;

function check(name, cond, detail) {
  if (cond) {
    pass += 1;
    console.log('PASS  ' + name);
  } else {
    fail += 1;
    console.log('FAIL  ' + name + (detail === undefined ? '' : '  -> ' + JSON.stringify(detail)));
  }
}

function baseJson(overrides = {}) {
  const resolver = resolveTodoDate({ title: '今晚写实验报告', today: TODAY });
  const json = {
    schema_version: SCHEMA_VERSION,
    need_weather: false,
    date: resolver.resolved_date,
    city: '',
    time_slots_used: [],
    risk_flags: [],
    advice_text: '适合在室内**写实验报告**。先列提纲，再补数据与结论。',
    confidence: 0.9,
    date_resolution: {
      raw_expression: resolver.raw_expression,
      resolved_date: resolver.resolved_date,
      resolved_period: resolver.resolved_period,
      is_relative: true,
      ambiguous: false
    }
  };
  return Object.assign(json, overrides);
}

const indoorPlan = { mode: 'indoor' };
const resolverTonight = resolveTodoDate({ title: '今晚写实验报告', today: TODAY });

/* ---------- JSON 解析 ---------- */

check('直接 JSON 解析', parseAdvice('{"a":1}').ok === true);
check('代码块包裹能解析', parseAdvice('```json\n{"a":1}\n```').ok === true);
check('前后有解释也能提取', parseAdvice('好的：\n{"a":1}\n以上。').ok === true);
check('非法 JSON 被拒', parseAdvice('这不是 JSON').ok === false);
check('空内容被拒', parseAdvice('').ok === false);

/* ---------- 校验 ---------- */

const v1 = validateAdvice({ json: baseJson(), resolver: resolverTonight, plan: indoorPlan, payloads: [], title: '今晚写实验报告' });
check('合法室内 JSON 通过', v1.ok === true && v1.degraded === '', v1);
check('正文原样保留', v1.adviceText.indexOf('写实验报告') >= 0, v1.adviceText);

const v2 = validateAdvice({
  json: baseJson({ date: '2026-12-11', date_resolution: Object.assign({}, baseJson().date_resolution, { resolved_date: '2026-12-11' }) }),
  resolver: resolverTonight,
  plan: indoorPlan,
  payloads: [],
  title: '今晚写实验报告'
});
check('日期与 resolver 不一致被降级', v2.ok === false && v2.degraded === 'date_mismatch', v2);

const v3 = validateAdvice({
  json: baseJson({ advice_text: '今晚（2026-12-11 周五）适合在室内写报告。' }),
  resolver: resolverTonight,
  plan: indoorPlan,
  payloads: [],
  title: '今晚写实验报告'
});
check('正文写次日日期被降级', v3.ok === false && v3.degraded === 'date_mismatch', v3);
check('记录错误日期', v3.dateGuard.indexOf('2026-12-11') >= 0, v3.dateGuard);

const v4 = validateAdvice({ json: baseJson({ need_weather: true }), resolver: resolverTonight, plan: indoorPlan, payloads: [], title: '今晚写实验报告' });
check('室内却声明查天气被降级', v4.ok === false && v4.degraded === 'need_weather_mismatch', v4);

const v5 = validateAdvice({
  json: baseJson({ advice_text: '今晚湿度 62%，适合在室内写报告。' }),
  resolver: resolverTonight,
  plan: indoorPlan,
  payloads: [],
  title: '今晚写实验报告'
});
check('无工具却写天气数值按幻觉拦截', v5.ok === false && v5.errorCode === 'NO_WEATHER_DATA', v5);

const v6 = validateAdvice({
  json: baseJson({
    need_weather: true,
    date: '2026-12-11',
    date_resolution: Object.assign({}, baseJson().date_resolution, { resolved_date: '2026-12-11' }),
    city: '',
    advice_text: '外面 23℃，适合跑步。'
  }),
  resolver: resolveTodoDate({ title: '明天去跑步', today: TODAY }),
  plan: { mode: 'outdoor' },
  payloads: [],
  title: '明天去跑步'
});
check('户外无数据写数值按幻觉拦截', v6.ok === false && v6.errorCode === 'NO_WEATHER_DATA', v6);

const daily = {
  ok: true,
  date: '2026-12-11',
  daily: { condition_day: '晴', condition_night: '多云', temp_min_c: 14, temp_max_c: 21, wind_scale: '3-4' },
  hourly: null,
  time_slots: [],
  missing: ['precip_prob', 'hourly']
};
const outdoorPlan = { mode: 'outdoor' };
const resolverTomorrow = resolveTodoDate({ title: '明天去跑步', today: TODAY });
const v7 = validateAdvice({
  json: baseJson({
    need_weather: true,
    date: '2026-12-11',
    date_resolution: Object.assign({}, baseJson().date_resolution, { resolved_date: '2026-12-11' }),
    city: '广州',
    advice_text: '明天 14–21℃，适合跑步。',
    time_slots_used: []
  }),
  resolver: resolverTomorrow,
  plan: outdoorPlan,
  payloads: [daily],
  title: '明天去跑步'
});
check('有数据时可引用温度', v7.ok === true, v7);

const v8 = validateAdvice({
  json: baseJson({
    need_weather: true,
    date: '2026-12-11',
    date_resolution: Object.assign({}, baseJson().date_resolution, { resolved_date: '2026-12-11' }),
    city: '广州',
    advice_text: '明天降水概率 92%，带上伞。',
    time_slots_used: []
  }),
  resolver: resolverTomorrow,
  plan: outdoorPlan,
  payloads: [daily],
  title: '明天去跑步'
});
check('编造降水概率按幻觉拦截', v8.ok === false && v8.errorCode === 'NO_WEATHER_DATA', v8);

const hourly = {
  ok: true,
  date: '2026-12-11',
  daily: daily.daily,
  hourly: [{ time: '16:00' }, { time: '18:00' }],
  time_slots: ['16:00', '18:00'],
  missing: []
};
const v9 = validateAdvice({
  json: baseJson({
    need_weather: true,
    date: '2026-12-11',
    date_resolution: Object.assign({}, baseJson().date_resolution, { resolved_date: '2026-12-11' }),
    city: '广州',
    advice_text: '建议 7:00–9:00 出门，16:00–18:00 也可以。',
    time_slots_used: ['16:00', '18:00']
  }),
  resolver: resolverTomorrow,
  plan: outdoorPlan,
  payloads: [hourly],
  title: '明天早上跑步'
});
check('越界钟点被兜底改写', v9.ok === true && v9.timeGuard.length > 0, v9);
check('改写后不保留 7:00', v9.adviceText.indexOf('7:00') < 0, v9.adviceText);

const v10 = validateAdvice({
  json: baseJson({
    need_weather: true,
    date: '2026-12-11',
    date_resolution: Object.assign({}, baseJson().date_resolution, { resolved_date: '2026-12-11' }),
    city: '广州',
    advice_text: '下午出门跑步。',
    time_slots_used: ['15:00']
  }),
  resolver: resolverTomorrow,
  plan: outdoorPlan,
  payloads: [hourly],
  title: '明天下午跑步'
});
check('time_slots_used 越界被标记', v10.riskFlags.indexOf('time_not_in_slots') >= 0, v10);

/* ---------- 渲染与降级 ---------- */

check('日期锚点用 resolver 日期', dateAnchor(resolverTonight) === '**今晚（2026-12-10 周四）**', dateAnchor(resolverTonight));
check('A 档用冒号连接', renderAdvice({ tone: 'A', resolver: resolverTonight, adviceText: '正文。' }).indexOf('**：') >= 0);
check('B 档用逗号连接', renderAdvice({ tone: 'B', resolver: resolverTonight, adviceText: '正文。' }).indexOf('**，') >= 0);

const defaultResolver = resolveTodoDate({ title: '给妈妈打电话', today: TODAY });
check('缺日期锚点写“按今天”', dateAnchor(defaultResolver) === '**按今天（2026-12-10 周四）**', dateAnchor(defaultResolver));

const fallback1 = safeFallback({ resolver: defaultResolver, plan: indoorPlan, payloads: [], title: '给妈妈打电话' });
const fallback2 = safeFallback({ resolver: defaultResolver, plan: indoorPlan, payloads: [], title: '给妈妈打电话' });
check('降级模板可复现', fallback1 === fallback2 && fallback1.length > 0, fallback1);
check('室内降级不含天气数值', !/(℃|°C|%|％)/.test(fallback1), fallback1);

const outdoorFallback = safeFallback({ resolver: resolverTomorrow, plan: outdoorPlan, payloads: [daily], title: '明天去跑步' });
check('户外降级引用工具数据', outdoorFallback.indexOf('14–21℃') >= 0, outdoorFallback);

const weekend = resolveTodoDate({ title: '周末去爬山', today: TODAY });
const weekendClarify = clarifyText({ resolver: weekend, payloads: [Object.assign({}, daily, { date: '2026-12-12' })], tone: 'A' });
check('歧义澄清含两个候选日', weekendClarify.indexOf('2026-12-12') >= 0 && weekendClarify.indexOf('2026-12-13') >= 0, weekendClarify);
check('歧义澄清带可查日天气', weekendClarify.indexOf('14–21℃') >= 0, weekendClarify);

check('wrongDatesIn 能抓 12月11日', wrongDatesIn('今晚（12月11日）写报告', '2026-12-10').length === 1);
check('wrongDatesIn 放过正确日期', wrongDatesIn('2026-12-10 写报告', '2026-12-10').length === 0);

// 「早上八点吃肠粉」：模型会把时间从事项里摘掉，靠 dueAt 把时段传回给模型
const DUE = new Date(2026, 11, 15, 8, 0, 0).getTime();
const msgWithDue = buildUserMessage({ title: '早上八点吃肠粉', dueAt: DUE });
check('用户消息带提醒时间', /提醒时间（已定/.test(msgWithDue) && /08:00/.test(msgWithDue), msgWithDue);
check('提醒时间落在正确的日子', /2026-12-15 08:00/.test(msgWithDue), msgWithDue);
check('没设时间时不出现该行', !/提醒时间（已定/.test(buildUserMessage({ title: '吃肠粉' })));
const msgClass = buildUserMessage({ title: '去图书馆学习', classify: 'outdoor' });
check('室内/户外交给模型', /出行分类（系统按关键词判定，不得改判）：outdoor/.test(msgClass), msgClass);
check('没分类时不出现该行', !/出行分类/.test(buildUserMessage({ title: '吃肠粉' })));

console.log('');
console.log(`PASS ${pass}   FAIL ${fail}`);
process.exit(fail ? 1 : 0);
