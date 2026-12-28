/**
 * 日期归一回溯测试（#10 P1）
 * 基准：2026-12-14（周一），Asia/Shanghai。
 * 期望值来自 Shared 日期专项集 v0.1（32 条）的 resolved_date / resolved_period / ambiguous。
 *   node test/date-resolver.test.mjs
 */

import { resolveTodoDate, extractExpression, weekdayCn, dateTable } from '../common/agent/parse/date-resolver.js';

const TODAY = '2026-12-14';

// [id, 原文, resolved_date, resolved_period, ambiguous]
const CASES = [
  ['D01', '今晚背单词', '2026-12-14', 'evening', false],
  ['D02', '今晚写实验报告', '2026-12-14', 'evening', false],
  ['D03', '今晚在家整理房间', '2026-12-14', 'evening', false],
  ['D04', '今天给妈妈打电话', '2026-12-14', 'daytime_unspecified', false],
  ['D05', '今天晚上看电影', '2026-12-14', 'evening', false],
  ['D06', '今儿早点睡', '2026-12-14', 'unspecified', false],
  ['D07', '明天去银行办卡', '2026-12-15', 'unspecified', false],
  ['D08', '明天早上跑步', '2026-12-15', 'morning', false],
  ['D09', '明晚去看电影', '2026-12-15', 'evening', false],
  ['D10', '明天下午去打印资料', '2026-12-15', 'afternoon', false],
  ['D11', '明儿上午9点去图书馆还书', '2026-12-15', '09:00', false],
  ['D12', '明早8点去取快递', '2026-12-15', '08:00', false],
  ['D13', '后天去体检', '2026-12-16', 'unspecified', false],
  ['D14', '后天晚上在宿舍洗衣服', '2026-12-16', 'evening', false],
  ['D15', '大后天去车站取票', '2026-12-17', 'unspecified', false],
  ['D16', '后儿个去超市买东西', '2026-12-17', 'unspecified', false],
  ['D17', '周三去超市买牛奶', '2026-12-16', 'unspecified', false],
  ['D18', '这周五把报告发给老师', '2026-12-18', 'unspecified', false],
  ['D19', '下周一去体检', '2026-12-21', 'unspecified', false],
  ['D20', '下周三上午去图书馆借书', '2026-12-23', 'morning', false],
  ['D21', '周日去公园跑步', '2026-12-20', 'unspecified', false],
  ['D22', '礼拜五下午去看电影', '2026-12-18', 'afternoon', false],
  ['D23', '周末去爬山', null, 'unspecified', true],
  ['D24', '这周末去打球', null, 'unspecified', true],
  ['D25', '下周末回家', null, 'unspecified', true],
  ['D26', '过两天去银行', null, 'unspecified', true],
  ['D27', '2026-12-20 14:30 去医院取报告', '2026-12-20', '14:30', false],
  // #14 评论回归：中文数字与口语「早八」
  ['D40', '明天要早起，早八', '2026-12-15', '08:00', false],
  ['D41', '明天早上八点跑步', '2026-12-15', '08:00', false],
  ['D42', '下午三点开会', '2026-12-14', '15:00', false],
  ['D43', '明天下午两点半去打印', '2026-12-15', '14:30', false],
  ['D44', '明早十点出发', '2026-12-15', '10:00', false],
  ['D45', '后天晚上七点半看电影', '2026-12-16', '19:30', false],
  ['D46', '周六上午九点去图书馆', '2026-12-19', '09:00', false],
  ['D47', '中午十二点吃饭', '2026-12-14', '12:00', false],
  ['D48', '晚上十一点前睡觉', '2026-12-14', '23:00', false],
  ['D28', '12月18号早上8点半到健身房锻炼', '2026-12-18', '08:30', false],
  ['D29', '2026-12-14 20:00 在宿舍整理行李', '2026-12-14', '20:00', false],
  ['D30', '1月2号上午10点去银行', '2027-01-02', '10:00', false],
  ['D31', '去图书馆还书', '2026-12-14', 'unspecified', false],
  ['D32', '买牙膏', '2026-12-14', 'unspecified', false]
];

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

for (const c of CASES) {
  const r = resolveTodoDate({ title: c[1], today: TODAY });
  const ok = r.resolved_date === c[2] && r.resolved_period === c[3] && r.ambiguous === c[4];
  check(c[0] + ' ' + c[1], ok, {
    got: { date: r.resolved_date, period: r.resolved_period, ambiguous: r.ambiguous },
    want: { date: c[2], period: c[3], ambiguous: c[4] }
  });
}

// 待办日期优先：标题写“今晚”，但待办日期是 12-15
const dueAt = Date.UTC(2026, 11, 15, 4, 0, 0); // 2026-12-15 12:00 +08:00
const due = resolveTodoDate({ title: '今晚背单词', today: TODAY, dueAt });
check('待办日期优先于原文', due.resolved_date === '2026-12-15' && due.dateSource === 'todo', due);
check('待办日期仍保留原文时段', due.resolved_period === 'evening', due);

// 待办日期在午夜前后也要按上海时区切日
const lateDue = Date.UTC(2026, 11, 14, 17, 30, 0); // 2026-12-15 01:30 +08:00
const late = resolveTodoDate({ title: '写报告', today: TODAY, dueAt: lateDue });
check('待办时间戳按上海时区取日', late.resolved_date === '2026-12-15', late);

// 缺日期：默认今天并标记 default（渲染层要写明“按今天”）
const noDate = resolveTodoDate({ title: '给妈妈打电话', today: TODAY });
check('缺日期默认今天', noDate.resolved_date === TODAY && noDate.dateSource === 'default', noDate);
check('缺日期 raw 标记', noDate.raw_expression === '(无日期)', noDate);

// 只给时段（无日期）：按今天，但保留原文时段
const periodOnly = resolveTodoDate({ title: '晚上背单词', today: TODAY });
check('只有时段按今天', periodOnly.resolved_date === TODAY && periodOnly.resolved_period === 'evening', periodOnly);

// 周末候选日与星期标签
const weekend = resolveTodoDate({ title: '周末去露营', today: TODAY });
check('周末给两个候选日', weekend.ambiguous && weekend.candidates.length === 2, weekend);
check('候选日是周六周日', weekdayCn(weekend.candidates[0]) === '周六' && weekdayCn(weekend.candidates[1]) === '周日', weekend.candidates);

// 日期表
const table = dateTable(TODAY);
check('日期表含七天', table.indexOf('2026-12-14 周一') >= 0 && table.indexOf('2026-12-20 周日') >= 0 && table.indexOf('2026-12-21 周一') < 0, table);
check('三天后解析为 +3 天', extractExpression('三天后去银行', TODAY).date === '2026-12-17');

// v0.1.1 语义：明确日期 create，歧义 clarify，缺日期默认今天且 create
const tonight = resolveTodoDate({ title: '今晚背单词', today: TODAY });
check('明确日期 action=create 且不澄清', tonight.overall_action === 'create' && tonight.need_clarification === false, tonight);
check('歧义 action=clarify', weekend.overall_action === 'clarify' && weekend.need_clarification === true, weekend);
check('缺日期 action=create 且不澄清', noDate.overall_action === 'create' && noDate.need_clarification === false, noDate);

// 跨年/月末边界
check('跨年 1 月 2 日推下一年', extractExpression('1月2号去银行', '2026-12-14').date === '2027-01-02');
check('12 月 31 日仍为今年', extractExpression('12月31号跨年', '2026-12-14').date === '2026-12-31');
check('2 月 29 日跨年', extractExpression('2月29号复查', '2026-12-14').date === '2028-02-29');

console.log('');
console.log(`PASS ${pass}   FAIL ${fail}`);
process.exit(fail ? 1 : 0);
