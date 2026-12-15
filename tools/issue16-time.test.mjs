import assert from 'node:assert/strict';
import { extractTime, referenceNowParts } from './todo-parse-time.mjs';
import { resolveTodoDate } from '../apps/random-alarm-toolbox/common/agent/parse/date-resolver.js';

const cases = [
  ['明天早八上课', '2026-12-16', '08:00'],
  ['明天早上八点上课', '2026-12-16', '08:00'],
  ['明晚八点半看书', '2026-12-16', '20:30'],
  ['今晚十一点睡觉', '2026-12-15', '23:00'],
  ['下午两点开会', null, '14:00'],
  ['十二月二十号上午十一点见面', '2026-12-20', '11:00'],
  ['十二月三十一日晚上八点', '2026-12-31', '20:00'],
  ['下周五下午三点', '2026-12-25', '15:00'],
  ['本周五九点半', '2026-12-18', '09:30'],
  ['下下周一十点', '2026-12-28', '10:00'],
  ['周三上午十点一刻', '2026-12-16', '10:15']
];
for (const [text, date, start] of cases) {
  const result = extractTime(text, '2026-12-15', '07:00');
  assert.equal(result.date, date, text);
  assert.equal(result.start, start, text);
}
assert.equal(extractTime('25点开会', '2026-12-15').start, null);
assert.equal(extractTime('八点六十分开会', '2026-12-15').start, null);
assert.equal(referenceNowParts('2026-02-30T08:00:00+08:00'), null);
assert.equal(referenceNowParts('2026-12-15T25:00:00+08:00'), null);
assert.equal(resolveTodoDate({ title: '下周再说', today: '2026-12-15', dueAt: Date.parse('2026-12-20T09:00:00+08:00') }).resolved_date, '2026-12-20');
console.log('issue16: 11 expressions + 5 boundary/parsed-date checks PASS');
