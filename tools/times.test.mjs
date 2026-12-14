/**
 * times.js 自测（不调用模型）
 *   node tools/times.test.mjs
 */

import { sanitizeTimes, timesIn, halfDay } from '../apps/random-alarm-toolbox/common/agent/llm/times.js';

let pass = 0;
let fail = 0;

function eq(name, actual, expected) {
  if (actual === expected) {
    pass += 1;
    console.log('PASS  ' + name);
  } else {
    fail += 1;
    console.log('FAIL  ' + name + '\n      期望: ' + expected + '\n      实际: ' + actual);
  }
}

const ALLOW = ['16:00', '18:00'];

// 区间越界：前文有半天词 → 整个区间删掉
eq(
  '区间越界且前文有半天词',
  sanitizeTimes('明天适合在上午 9:00–11:00 洗车', ALLOW).content,
  '明天适合在上午洗车'
);

// 12 小时制：下午 3:00 应识别出前文的"下午"
eq(
  '12 小时制不补错的半天词',
  sanitizeTimes('或下午 3:00–5:00 洗车', ALLOW).content,
  '或下午洗车'
);

// 无半天词 → 补一个
eq(
  '无前文时补半天词',
  sanitizeTimes('建议 7:00–9:00 出发', ALLOW).content,
  '建议上午出发'
);

// 合法时刻不动
eq(
  '合法时刻不改',
  sanitizeTimes('建议 16:00–18:00 去跑，18:00 气温 19℃', ALLOW).content,
  '建议 16:00–18:00 去跑，18:00 气温 19℃'
);

// 空加粗（r21 #3 的实际形态）
eq(
  '空加粗被清理',
  sanitizeTimes('建议在光线好的午后（比如 **12:00–15:00**）拍摄', ALLOW).content,
  '建议在光线好的午后拍摄'
);

// 加粗内侧空格（r20 #11 的实际形态：替换后残留 "**上午 **"）
eq(
  '加粗内侧空格被收紧',
  sanitizeTimes('建议 **上午 ** 出门，**7:00–9:00** 最凉快', ALLOW).content,
  '建议**上午**出门，**上午**最凉快'
);

// 方位词残留
eq(
  '方位词残留被收掉',
  sanitizeTimes('上午 9:00 前出门，下午 5:00 后回家', ALLOW).content,
  '上午出门，下午回家'
);

// 无 hourly 时全部降级
eq(
  '无 hourly 时全部降级',
  sanitizeTimes('晾到下午 15:00 后收回', []).content,
  '晾到下午收回'
);

// 边界函数
eq('halfDay(7)', halfDay(7), '上午');
eq('halfDay(14)', halfDay(14), '午后');
eq('halfDay(20)', halfDay(20), '傍晚');

// 抽取
eq('timesIn 抽两个', [...timesIn('7:00–9:00 和 18:00')].join(','), '07:00,09:00,18:00');

console.log('');
console.log(`PASS ${pass}   FAIL ${fail}`);
process.exit(fail ? 1 : 0);
