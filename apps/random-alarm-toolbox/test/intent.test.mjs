import { classifyTodo } from '../common/agent/parse/intent.js';
import { CASES, TODAY, CITY } from '../../../tools/fixtures.mjs';

let pass = 0;
let fail = 0;

function check(name, cond, detail) {
  if (cond) {
    pass += 1;
    console.log(`PASS  ${name}`);
  } else {
    fail += 1;
    console.log(`FAIL  ${name}${detail === undefined ? '' : '  -> ' + JSON.stringify(detail)}`);
  }
}

function run(title, note = '', city = CITY) {
  return classifyTodo({ title, note, city, today: TODAY });
}

for (const c of CASES) {
  const r = run(c.title);
  const expected = c.needsWeather ? 'outdoor' : 'indoor';
  check(`#${c.id} ${c.title} 分类为 ${expected}`, r.mode === expected, r);
  if (c.needsWeather) {
    check(`#${c.id} 日期为 ${c.expectDate}`, r.date === c.expectDate, r);
  }
}

// #14 反馈回归：出门学习被判成室内
const OUTING = [
  ['出门学习', 'outdoor'],
  ['明天出门学习', 'outdoor'],
  ['去图书馆学习', 'outdoor'],
  ['去自习室学习', 'outdoor'],
  ['明天去食堂吃饭', 'outdoor'],
  ['去电影院看电影', 'outdoor'],
  // 没说要出门的，仍按室内处理
  ['在家学习', 'indoor'],
  ['在家背单词', 'indoor'],
  ['在看电影', 'indoor'],
  ['去睡觉', 'indoor']
];
for (const [t, want] of OUTING) {
  const r = run(t);
  check(`出门判定：${t} → ${want}`, r.mode === want, r.mode);
}

const hourly = run('明天早上跑 5 公里');
check('早上跑步需要 hourly', hourly.need === 'hourly', hourly);
const daily = run('周六去广州塔拍照');
check('拍照默认 daily', daily.need === 'daily', daily);
const defaultDate = run('去跑步');
check('无日期默认今天', defaultDate.date === TODAY && defaultDate.dateSource === 'default', defaultDate);
const nextWeek = run('下周一去爬山');
check('下周超出可查范围', nextWeek.mode === 'outdoor' && !nextWeek.date && nextWeek.missing.includes('date_out_of_range'), nextWeek);
const monthDay = run('12月11日洗车');
check('12月11日可查', monthDay.date === '2026-12-11', monthDay);
const monthDayFar = run('12月20日洗车');
check('12月20日不可查', !monthDayFar.date && monthDayFar.missing.includes('date_out_of_range'), monthDayFar);
const dayAfter3 = run('大后天去爬山');
check('大后天在七天内可查', dayAfter3.date === '2026-12-13', dayAfter3);
const threeDaysAfter = run('三天后去爬山');
check('三天后在七天内可查', threeDaysAfter.date === '2026-12-13', threeDaysAfter);
const day7 = run('12月16日洗车');
check('今天起第七天可查', day7.date === '2026-12-16', day7);
const day8 = run('12月17日洗车');
check('今天起第八天不可查', !day8.date && day8.missing.includes('date_out_of_range'), day8);
const emptyCity = classifyTodo({ title: '明天洗车', city: '', today: TODAY });
check('空城市回退广州', emptyCity.city === '广州' && emptyCity.cityDefaulted === true, emptyCity);
const suffixCity = classifyTodo({ title: '明天洗车', city: '深圳市', today: TODAY });
check('城市去掉市字', suffixCity.city === '深圳' && suffixCity.cityDefaulted === false, suffixCity);
const noteOutdoor = run('整理资料', '下午出门跑步');
check('补充说明也能识别户外', noteOutdoor.mode === 'outdoor', noteOutdoor);
const empty = run('');
check('空待办不误判', empty.mode === 'unknown', empty);

console.log('');
console.log(`PASS ${pass}   FAIL ${fail}`);
process.exit(fail ? 1 : 0);
