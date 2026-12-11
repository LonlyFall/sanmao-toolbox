/**
 * 时刻兜底
 * ------------------------------------------------------------------
 * 模型会给「早上/上午」配一个具体钟点，而 hourly 里根本没有那个时刻
 * （实测：hourly 只有 16:00 / 18:00，回答写「7:00–9:00 出发」）。
 *
 * 提示词已写明"没有 hourly 只给半天级建议"，但管不住。这里用确定性代码兜底：
 * 越界的钟点就地删掉——前面已有「上午/下午」这类词就保留原词，没有就补一个半天级表述。
 *
 * 只在真正查过天气时启用；纯室内待办里的时刻来自用户自己的描述，不该动。
 */

const RANGE_RE = /(\d{1,2})[:：](\d{2})\s*[–\-~－至到]\s*(\d{1,2})[:：](\d{2})/g;
const TIME_RE = /(\d{1,2})[:：](\d{2})/g;
const CTX_WORDS = ['凌晨', '清晨', '早上', '上午', '中午', '午后', '下午', '傍晚', '晚上', '夜里'];

export function timesIn(text) {
  const out = new Set();
  const s = String(text || '');
  const re = new RegExp(TIME_RE.source, 'g');
  let m;
  while ((m = re.exec(s))) {
    const h = Number(m[1]);
    const mi = Number(m[2]);
    if (h < 24 && mi < 60) out.add(String(h).padStart(2, '0') + ':' + m[2]);
  }
  return out;
}

export function halfDay(hour) {
  if (hour < 11) return '上午';
  if (hour < 17) return '午后';
  return '傍晚';
}

/** 取匹配位置之前 8 个字里最靠近的半天词（模型常用「下午 3:00」这种 12 小时写法） */
function contextBefore(text, index) {
  const seg = text.slice(Math.max(0, index - 8), index);
  let found = '';
  for (const w of CTX_WORDS) {
    const i = seg.lastIndexOf(w);
    if (i >= 0) {
      const pos = i + w.length;
      if (!found || pos > found.pos) found = { pos, word: w };
    }
  }
  return found ? found.word : '';
}

/**
 * @param {string} content 模型回答
 * @param {Iterable<string>} allowed hourly[].time
 * @returns {{content: string, replaced: string[]}}
 */
export function sanitizeTimes(content, allowed) {
  const allow = new Set(Array.from(allowed || []).map((t) => String(t)));
  const replaced = [];
  const src = String(content || '');

  const ok = (hh, mm) => allow.has(String(Number(hh)).padStart(2, '0') + ':' + mm);

  // 先区间：任一端越界，整段处理
  let text = src.replace(RANGE_RE, (whole, h1, m1, h2, m2, offset) => {
    if (ok(h1, m1) && ok(h2, m2)) return whole;
    replaced.push(whole.trim());
    return contextBefore(src, offset) ? '' : halfDay(Number(h1));
  });

  // 再单个钟点
  text = text.replace(TIME_RE, (whole, h, m, offset) => {
    if (ok(h, m)) return whole;
    replaced.push(whole);
    return contextBefore(text, offset) ? '' : halfDay(Number(h));
  });

  if (replaced.length) {
    // 「上午前」「下午后」这类残留：时间删掉后把方位词也收掉
    text = text.replace(/(上午|午后|下午|傍晚|早上|晚上)\s*(的前|的后|之前|之后|以前|以后|前|后|左右)/g, '$1');
    text = text.replace(/(上午|午后|傍晚)([\s、，]*)\1/g, '$1');
    text = text.replace(/\s*或\s*/g, '或');
    text = text.replace(/在(?=或)/g, '');
  }

  // 排版清理：与是否发生替换无关，模型自己也可能写出 "** **" 或多余空格
  text = text.replace(/\*\*\s*\*\*/g, '');
  text = text.replace(/(\*\*)\s+|\s+(\*\*)/g, '$1$2');

  if (replaced.length) {
    // 中文之间不该留空格（时间被删后会剩一个）
    text = text.replace(/[ \t]{2,}/g, ' ');
    text = text.replace(/\s+(?=[\u4e00-\u9fa5])/g, '');
    text = text.replace(/\s*([，。、；：？！）)])\s*/g, '$1');
    // 「在午后…（约午后）」这类括号重复：前面已经说过就整块删掉
    text = text.replace(/（\s*(?:约|大约)?\s*(上午|午后|傍晚)\s*(?:左右)?\s*）/g, (whole, word, offset) => {
      const before = text.slice(Math.max(0, offset - 16), offset);
      return before.includes(word) ? '' : word;
    });
    // 空壳括号：内容只剩「比如/约/左右」这类连接词，或已成空
    text = text.replace(/（\s*(?:比如|例如|约|大约|大概|左右|前后)?\s*[，。、；：]*\s*）/g, '');
  }

  return { content: text, replaced };
}
