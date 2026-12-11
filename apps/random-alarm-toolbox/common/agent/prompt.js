/**
 * 智能待办的提示词与工具定义（契约 v1.6.1）
 * ------------------------------------------------------------------
 * 这份文本是"冻结"的：改了就要升契约版本，并重跑验收。
 * 模型侧与客户端侧都用这里的原文，避免两处漂移。
 *
 * v1.6.1 相对 v1.6.0 只动了三处措辞（结构未变），分别针对 r12 的漏查、
 * r13 的误调、以及缺失降水概率时的定性编造；v1.6.2 的激进改法已在
 * docs/reports/contract-qwen-summary.md 中记录为未采纳。
 */

export const PROMPT_VERSION = '1.6.1';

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
"明天""后天""周六"等说法先按这张表换成具体日期，再调用 get_weather；表外的日期才直接说查不到。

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
   - 没有调用过 get_weather 时，回答里不得出现任何带单位的气温、湿度或降水表述。
4. 给建议的详细程度取决于手里的数据：
   - 有 hourly：给出具体时段（如 16:00–18:00），并引用该时段数组里的数值；
   - 没有 hourly：只给"上午/午后/傍晚"这类半天级建议，引用当天最高/最低温，
     不要出现"某个时刻多少度"。
5. 输出里必须把关键词用 ** 包起来，方便前端加粗。关键词指：具体时段、温度、
   降水概率、风力等级、以及"适合/不适合/建议取消"这类结论词。
6. 格式按用户消息里的「格式」执行：
   - 日常：2–4 句连贯的话，80–200 字；
   - 简洁：每条一行、以「- 」开头，2–4 条，每条不超过 30 字。
   两种格式都不要 JSON、不要 Markdown 标题或表格。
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

export function buildUserMessage({ title, note, mode }) {
  let text = '待办：' + String(title || '').trim();
  if (note && String(note).trim()) text += '\n补充：' + String(note).trim();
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
