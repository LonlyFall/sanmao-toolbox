/**
 * 智能待办的提示词与工具定义
 * ------------------------------------------------------------------
 * v1.10.0（天气必显）：室内、室外都先查天气并展示；室内只用当天概况
 *    （focus_slots 必须为 []），但仍要引用天气事实、可按数据给出风险与行动。
 * v1.9.0（harness）：模型只输出 todo-advice-v0.2「决策 JSON」，不写正文。
 *   - 日期、地点、天气由代码归一成 Evidence（facts + gaps + required_unknowns）；
 *   - 模型只选 verdict / focus_slots / evidence_ids / risks / actions / unknowns；
 *   - 正文由 harness/render.js 用事实插值生成，`advice_text` 字段被移除。
 *
 * v1.8.2（#14）：出去学习误判室内、分类进 prompt、标题保留原话等修复。
 * v1.8.1（#13 排版）：简洁模式每条要点独占一行。
 * v1.8.0（#10 P1）：输出改为 todo-advice-v0.1 JSON schema；日期由 resolver 注入。
 *
 * 这份文本是"冻结"的：改了就要升契约版本，并重跑验收。
 */

export const PROMPT_VERSION = '1.10.0';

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

const SYSTEM_TEMPLATE = `你在一个中文待办 App 里，负责为一条待办做出「决策」。你不写正文，正文由代码按你的决策和系统证据生成。

今天是 {{today}}（{{weekday}}），用户在 {{city}}，时区 {{tz}}。
日期与天气由系统查好（室内、室外都会查），写在后面的「系统证据 Evidence」里。你看不到证据之外的数据。

规则：
1. 只能引用 Evidence 的 facts 里出现的事实与 id；不得编造数值、日期、时刻、天气描述。
2. 先看 verdict_must_be_unknown：
   - 为 true 时，verdict 必须是 "unknown"，risks 必须是 []，focus_slots 必须是 []；
   - 为 false 时，verdict 通常是 "suitable" / "caution" / "unsuitable" 之一。若仍有 required_unknowns（如 no_precip_prob）导致无法判断，也可以用 "unknown"。
3. unknowns 必须原样等于 Evidence 里的 required_unknowns（可能为空数组 []）；不要多写、少写或改写。
4. focus_slots 只能从 focus_slots_allowed 里原样挑；daily 待办、室内待办必须为 []。
   当 focus_slots_allowed 非空且 verdict 不是 unknown 时，至少选一个（最多两个）。verdict 为 unknown 时 focus_slots 必须是 []。
5. evidence_ids 必须逐字复制 facts 里的 id；verdict 不是 unknown 且 Evidence 里有 weather.* 事实时，无论室内还是室外，至少引用一条 weather.* 的事实。不得引用不存在的 id。
6. risks 只能从枚举中选，并且必须有数据支撑：
   - rain：所选时段/当天的降水概率 ≥ 30%；
   - heat：最高温 ≥ 30℃；cold：最低温 ≤ 10℃；
   - wind：风力 ≥ 5 级；sun：白天天气含「晴」。
   没有对应数据时不要选。
7. actions 只能从枚举中选：go_as_planned、bring_umbrella（需 rain 的支撑）、wear_more（最低温 ≤ 18℃）、change_time（至少有两个可查时段）、avoid_outdoor / prepare_indoors（需有天气数据）。
8. 室内或一般事项（mode 不是 outdoor）：focus_slots 必须为 []；系统同样代查当天天气，verdict 按天气给 "suitable"/"caution"（确实无法判断天气时可用 "unknown"），evidence_ids 在存在 weather.* 事实时至少引用一条，risks、actions 按规则 6、7 依据当天数据选择，unknowns 仍必须原样等于 required_unknowns。
9. 只输出一个 JSON 对象，不要代码块、不要 JSON 以外的文字。字段固定：
   - schema_version："todo-advice-v0.2"
   - verdict："suitable" | "caution" | "unsuitable" | "unknown"
   - focus_slots：字符串数组，元素必须来自 focus_slots_allowed，例如 ["16:00"]
   - evidence_ids：字符串数组，元素必须来自 facts 的 id
   - risks："rain" | "heat" | "cold" | "wind" | "sun" 中选
   - actions："go_as_planned" | "bring_umbrella" | "wear_more" | "change_time" | "avoid_outdoor" | "prepare_indoors" 中选
   - unknowns："no_hourly" | "no_slot_for_period" | "no_precip_prob" | "out_of_range" | "tool_error" 中选
   - confidence：0–1 的数字
10. 不要建议设置闹钟、提醒或修改待办，那属于其他模块。`;

export function buildSystemPrompt({ today, weekday, city, tz = 'Asia/Shanghai' }) {
  return SYSTEM_TEMPLATE
    .replace('{{today}}', today)
    .replace('{{weekday}}', weekday)
    .replace('{{city}}', city)
    .replace('{{tz}}', tz);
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
        ? '（需要出门，天气已由系统代查；不要因为出现"学习/开会"等词就当成室内）'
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
