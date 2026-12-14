/**
 * #13 建议正文分点与加粗渲染单测
 * node test/rich.test.mjs
 */
import { parseRich, splitInlineBullets } from '../common/agent/llm/rich.js';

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

const lineText = (blocks) => blocks.map((segs) => segs.map((s) => s.text).join(''));

console.log('[1] 行内分点拆行');
const shot = '按待办日期（2026-12-15 周二）：－ 前往信息技术学院最大教学楼找老师或导员。 － 利用室内环境专注完成学习任务。';
const shotLines = lineText(parseRich(shot));
check('截图场景：冒号后的「－」与后续「－」各起一行', shotLines.length === 3 &&
  shotLines[0] === '按待办日期（2026-12-15 周二）：' &&
  shotLines[1].indexOf('－ 前往信息技术学院') === 0 &&
  shotLines[2].indexOf('－ 利用室内环境') === 0, shotLines);

const dash = lineText(parseRich('- 第一条建议\n- 第二条建议'));
check('正常换行的「- 」保持两行', dash.length === 2 && dash[0] === '- 第一条建议' && dash[1] === '- 第二条建议', dash);

const inlineDash = lineText(parseRich('- 第一条建议 - 第二条建议 - 第三条建议'));
check('ASCII「-」连写在同一行 → 拆成三条', inlineDash.length === 3 && inlineDash[0] === '- 第一条建议' && inlineDash[1] === '- 第二条建议' && inlineDash[2] === '- 第三条建议', inlineDash);

const inlineMinus = lineText(parseRich('- 第一条 － 第二条'));
check('全角「－」连写在同一行 → 拆成两条', inlineMinus.length === 2 && inlineMinus[1].indexOf('－ 第二条') === 0, inlineMinus);

const bulletDot = lineText(parseRich('• 第一条 • 第二条'));
check('「•」连写在同一行 → 拆成两条', bulletDot.length === 2 && bulletDot[0] === '• 第一条' && bulletDot[1] === '• 第二条', bulletDot);

const middleDot = lineText(parseRich('· 第一条 · 第二条'));
check('「·」连写在同一行 → 拆成两条', middleDot.length === 2 && middleDot[0] === '· 第一条' && middleDot[1] === '· 第二条', middleDot);

const numbered = lineText(parseRich('1. 第一条 2. 第二条 3. 第三条'));
check('「1.」编号连写在同一行 → 拆成三条', numbered.length === 3 && numbered[0] === '1. 第一条' && numbered[1] === '2. 第二条' && numbered[2] === '3. 第三条', numbered);

const numberedCn = lineText(parseRich('1、第一条；2、第二条'));
check('「1、」编号连写 → 拆成两条', numberedCn.length === 2 && numberedCn[0] === '1、第一条；' && numberedCn[1] === '2、第二条', numberedCn);

console.log('\n[2] 不误拆日期、时间区间、温度与小数');
const keep = '明天 2026-12-15 16:00-18:00，气温 -5℃ 到 3.5℃，风力 3-4 级。';
const keepLines = lineText(parseRich(keep));
check('日期/时间区间/负温度/小数/风力不拆行', keepLines.length === 1, keepLines);
const one = splitInlineBullets('内容：-5℃ 也算冷');
check('行内单独的负温度不当作分点', one.length === 1, one);

console.log('\n[3] 加粗与自动加粗');
const bold = parseRich('- **14:00** 前把材料打印好');
check('**关键词** 切成 bold 片段', bold.length === 1 && bold[0].some((s) => s.bold && s.text === '14:00') && bold[0].some((s) => !s.bold && s.text.indexOf('前把材料打印好') >= 0), bold);
const auto = parseRich('直接回答：气温 12℃，建议 16:00 前出发');
const autoSegs = auto[0] || [];
check('没有 ** 时自动给时间/温度加粗', autoSegs.some((s) => s.bold && s.text === '12℃') && autoSegs.some((s) => s.bold && s.text === '16:00'), autoSegs);
check('渲染文本拼接后不丢字', autoSegs.map((s) => s.text).join('') === '直接回答：气温 12℃，建议 16:00 前出发');

console.log('\n===== PASS ' + pass + '  FAIL ' + fail + ' =====');
process.exit(fail ? 1 : 0);
