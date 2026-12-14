/**
 * 建议正文渲染：#13 分点不换行修复
 * ------------------------------------------------------------------
 * 模型有时把多条要点连写在同一行（如“按日期：- 第一条。 - 第二条”“1. A 2. B”）。
 * 这里先在行内分点标记前拆行，再按 **关键词** 切片段，保证每条要点单独成块。
 */

const BOUNDARY_RE = /[\s：:。；;，,！!？?）)\]】」』"”]/;

/** 把连写在同一行的分点（－ • · - – — 或 1. / 1、）拆成多行；不拆日期、时间区间和小数 */
export function splitInlineBullets(text) {
  const src = String(text === undefined || text === null ? '' : text).replace(/\r\n?/g, '\n');
  const out = [];
  for (const rawLine of src.split('\n')) {
    const line = rawLine;
    let buf = '';
    let i = 0;
    while (i < line.length) {
      const ch = line[i];
      const prev = i > 0 ? line[i - 1] : '';
      const next = i + 1 < line.length ? line[i + 1] : '';
      let isMarker = false;
      let markerLen = 1;
      if (i > 0 && BOUNDARY_RE.test(prev) && !/\d/.test(next)) {
        if (ch === '－' || ch === '•' || ch === '·' || ch === '–' || ch === '—') {
          isMarker = true;
        } else if (ch === '-' && next !== '') {
          isMarker = true;
        } else if (/\d/.test(ch)) {
          const rest = line.slice(i);
          const m = /^(\d{1,2})([.、．)）])(\s*)/.exec(rest);
          if (m && !(m[2] === '.' && /\d/.test(rest.charAt(m[0].length)))) {
            isMarker = true;
            markerLen = m[0].length;
          }
        }
      }
      if (isMarker) {
        if (buf.trim()) out.push(buf);
        buf = line.slice(i, i + markerLen);
        i += markerLen;
        continue;
      }
      buf += ch;
      i += 1;
    }
    out.push(buf);
  }
  return out;
}

/** 把 **关键词** 切成片段；模型没给标记时，自动给时间/温度/百分比加粗 */
export function parseRich(text) {
  const src = String(text === undefined || text === null ? '' : text);
  // 先分点拆行，再加粗，避免“-5℃”加粗成“-**5℃**”后被误认成行内分点
  let lines = splitInlineBullets(src);
  if (!/\*\*[^*]+\*\*/.test(src)) {
    const patterns = [
      /\d{1,2}:\d{2}(?:\s*[–\-~]\s*\d{1,2}:\d{2})?/g,
      /\d+(?:\.\d+)?\s*(?:℃|度|%|％)/g,
      /\d+\s*[-–~]\s*\d+\s*级/g
    ];
    lines = lines.map((line) => {
      let s = line;
      patterns.forEach((re) => {
        s = s.replace(re, (m) => '**' + m + '**');
      });
      return s;
    });
  }

  const seg = /\*\*([^*]+)\*\*/;
  return lines
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => {
      const out = [];
      let rest = line;
      let m = seg.exec(rest);
      while (m) {
        if (m.index > 0) out.push({ text: rest.slice(0, m.index), bold: false });
        out.push({ text: m[1], bold: true });
        rest = rest.slice(m.index + m[0].length);
        m = seg.exec(rest);
      }
      if (rest) out.push({ text: rest, bold: false });
      return out;
    });
}
