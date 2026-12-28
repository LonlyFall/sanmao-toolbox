/**
 * 旧版自由文本提示词（v0.1 / prompt 1.8.2），仅保留给 tools/contract-test.mjs 做历史对照。
 * 当前 App 建议链路使用 prompt.js（harness v0.2 / prompt 1.10.0），不要从这里 import。
 *
 * 智能待办的提示词与工具定义（契约 v1.8.0）
 * ------------------------------------------------------------------
 * 这份文本是"冻结"的：改了就要升契约版本，并重跑验收。
 * 模型侧与客户端侧都用这里的原文，避免两处漂移。
 *
 * v1.8.1（#13 排版）：简洁模式要求每条要点独占一行（换行分隔），不再连写在同一行。
 *
 * v1.8.0（#10 P1）：输出改为 todo-advice-v0.1 JSON schema；
 * 日期由代码 resolver 注入，模型只填槽；正文由代码校验后再渲染。
 *
 * v1.7.2 修 v1.7.1 的副作用：模型把"还没查"当成"没有数据"，不调工具就说"无法判断"。
 * 明确"没有数据"只能在调用之后说；并说明 time_slots 为空 ≠ 没有天气数据。
 *
 * v1.7.1 补两条：不在白名单里的时段不得做定性天气评价；没数据时不下"适合/不适合"结论。
 *
 * v1.7.0 把「不许编钟点」改成「只能从 time_slots 里挑」：
 * 工具响应新增 time_slots（hourly 里实际存在的时刻），规则 4 改为白名单式，
 * 并明确"待办说早上但白名单里没有"时该怎么说。
 * 起因：v1.6.1 用否定式措辞连试三轮，#11「明天早上跑 5 公里」三轮都要靠客户端兜底。
 */

export const PROMPT_VERSION = '1.8.2';

const WEEK_SHORT = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];

/** 把"今天起三天"写成对照表，省得模型自己做星期算术 */
export function buildDateTable(today, days = 3) {
  const list = [];
  for (let i = 0; i < days; i += 1) {
    const d = new Date(today + 'T12:00:00Z');
    d.setUTCDate(d.getUTCDate() + i);
    list.push(`${d.toISOString().slice(0, 10)} ${WEEK_SHORT[d.getUTCDay()]}`);
  }
  return list.join('、');
}

const SYSTEM_TEMPLATE = `你在一个中文待办 App 里，负责把一条待办变成可执行的建议。

今天是 {{today}}（{{weekday}}），用户在 {{city}}，时区 {{tz}}。
你可以查询的日期共三天：{{dateTable}}。
代码已经算好这条待办的日期，写在用户消息的 resolved_date 里。不要自行换算日期，所有字段里的日期都必须等于它。

判断规则：
1. 待办涉及户外活动、出行、晾晒、穿衣冷热、是否需要带伞时，先调用 get_weather 再回答。
   要查就直接发出 get_weather 调用，不要先说“我来查一下”“请允许我获取数据”；
   没真正调用时，也不许写“已为您查询”。
2. 纯室内事项（写代码、开会、打电话、看电影、交作业、背单词、整理房间）不要调用工具。
   待办只有“晚上”“今晚”这类室内时段时，同样不调用。
3. 只能使用工具返回的数据：
   - 引用 hourly 时，只能使用数组里出现过的时刻和数值，不得为其他时刻推算气温；
   - missing 含 hourly 时，只能引用当天最高/最低温，不要给出某个时刻的具体气温；
   - missing 含 precip_prob 时，禁止任何降水概率表述，包括“0%”“极低”“无降雨风险”，
     也不要用“无法排除下雨风险”这类定性猜测来代替；
   - 没有调用过 get_weather 时，回答里不得出现任何带单位的气温、湿度或降水表述；
   - 待办所指的时段不在 time_slots 里时，不得对该时段做任何天气评价或比较
     （例如"早上雨更少""傍晚更凉快""早晨通常更干燥"），只能说该时段没有数据。
4. 工具返回的 time_slots 是**唯一可用的钟点**，advice_text 里的每个时刻都必须来自它：
   - time_slots 非空：只能从中挑。可以直接引用单个时刻，也可以取一段，例如 time_slots 是
     ["16:00","18:00"]，就可以写 16:00–18:00；不得出现白名单以外的任何钟点。
   - time_slots 为空：说明这次没有逐小时数据，advice_text 里不得出现任何钟点，
     只给"上午/午后/傍晚"这类半天级建议。
   - 待办说的是"早上/上午"，但白名单里没有对应时刻：直接说明这段时间没有逐小时数据，
     再给出白名单里的可选项。不要为了显得贴心，自己补一个钟点。
   - 没数据时用"无法判断该时段的情况"，不要下"适合/不适合"这类结论——
     没有数据不等于天气不好。
   - 说"没有数据/无法判断"的前提是**已经调用过 get_weather 且返回里确实缺**。
     还没调用时不要下这个结论，直接发起调用；也不要说"请允许我获取""我这就去查"这类过渡语。
   - time_slots 为空只代表**没有逐小时数据**，当天最高/最低温仍在 daily 里，照样可以用，
     不要因为 time_slots 是空的就说"拿不到天气"。
5. advice_text 里必须把关键词用 ** 包起来，方便前端加粗。关键词指：具体时段、温度、
   降水概率、风力等级、以及"适合/不适合/建议取消"这类结论词。
6. 只输出一个 JSON 对象，不要代码块、不要 JSON 以外的任何文字。字段固定为：
   - schema_version："todo-advice-v0.1"
   - need_weather：布尔值，表示这次是否使用了天气数据（与系统判断一致）
   - date："YYYY-MM-DD"，必须等于用户消息里的 resolved_date
   - city：城市名；没有天气数据时可为空字符串
   - time_slots_used：从工具 time_slots 里实际用到的时刻数组；没有逐小时数据时为 []
   - risk_flags：数组，只能取 no_hourly、no_precip_prob、tool_error、date_ambiguous、out_of_range、time_not_in_slots
   - advice_text：给用户看的正文，规则 5 的 ** 加粗照旧；日常 2–4 句 80–200 字；
     简洁 2–4 行，每条独占一行（用换行符分隔，不要把多条要点连写在同一行），每条以「- 」开头且不超过 30 字。
     正文里不要写日期，日期由 App 统一标注。
   - confidence：0–1 的数字
   - date_resolution：{ raw_expression, resolved_date, resolved_period, is_relative, ambiguous }，
     其中 resolved_date 必须等于用户消息里的 resolved_date，ambiguous 固定为 false。
7. 工具失败或数据不足时，直说拿不到天气，再给不依赖天气的安排。
8. 不要建议设置闹钟、提醒或修改待办，那属于其他模块。`;

export function buildSystemPrompt({ today, weekday, city, tz = 'Asia/Shanghai' }) {
  return SYSTEM_TEMPLATE
    .replace('{{today}}', today)
    .replace('{{weekday}}', weekday)
    .replace('{{city}}', city)
    .replace('{{tz}}', tz)
    .replace('{{dateTable}}', buildDateTable(today));
}

export function buildUserMessage({ title, note, mode, resolution, today, place, dueAt, classify }) {
  let text = '待办：' + String(title || '').trim();
  if (note && String(note).trim()) text += '\n补充：' + String(note).trim();
  if (place && String(place).trim()) text += '\n地点：' + String(place).trim();
  if (dueAt) {
    const d = new Date(Number(dueAt));
    if (Number.isFinite(d.getTime())) {
      const p2 = (n) => String(n).padStart(2, '0');
      text += '\n提醒时间（已定，按此判断早晚）：'
        + d.getFullYear() + '-' + p2(d.getMonth() + 1) + '-' + p2(d.getDate())
        + ' ' + p2(d.getHours()) + ':' + p2(d.getMinutes());
    }
  }
  if (resolution) {
    text += '\n系统已解析（必须原样使用）：';
    text += '\nraw_expression: ' + String(resolution.raw_expression || '(无日期)');
    text += '\nresolved_date: ' + String(resolution.resolved_date || '');
    text += '\nresolved_period: ' + String(resolution.resolved_period || 'unspecified');
    text += '\nambiguous: ' + (resolution.ambiguous ? 'true' : 'false');
    text += '\ntoday: ' + String(today || resolution.today || '');
  }
  if (classify) {
    text += '\n出行分类（系统按关键词判定，不得改判）：' + String(classify)
      + (classify === 'outdoor'
        ? '（需要出门，先查天气再给建议；不要因为出现"学习/开会"等词就当成室内）'
        : classify === 'indoor' ? '（室内为主，当天概况够用）' : '');
  }
  text += '\n格式：' + (mode === 'compact' ? '简洁' : '日常');
  return text;
}

export const WEATHER_TOOL = {
  type: 'function',
  function: {
    name: 'get_weather',
    description:
      '查询某个城市某一天的天气。仅在待办涉及户外活动、出行、晾晒、穿衣冷热或是否需要带伞时调用；' +
      '写代码、开会、打电话、看电影等室内事项不要调用。只能查今天起未来 3 天。',
    parameters: {
      type: 'object',
      properties: {
        city: {
          type: 'string',
          description: '中文城市名，不带“市”字，例如：广州、深圳、北京'
        },
        date: {
          type: 'string',
          description: '日期，格式 YYYY-MM-DD，例如 2026-12-11'
        },
        need: {
          type: 'string',
          enum: ['daily', 'hourly'],
          description: 'daily 只要当天概况；需要挑选具体时段时用 hourly'
        }
      },
      required: ['city', 'date'],
      additionalProperties: false
    }
  }
};

export const TOOLS = [WEATHER_TOOL];
