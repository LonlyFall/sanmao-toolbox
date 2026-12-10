/** 时间与文案格式化（统一走这里，避免各页面各写一套） */

export const WEEK_LABELS = ['日', '一', '二', '三', '四', '五', '六'];
export const WEEK_FULL = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];

export function pad2(n) {
  return n < 10 ? '0' + n : '' + n;
}

/** 分钟数 → "13:05" */
export function minutesToHM(minutes) {
  const m = ((Math.round(minutes) % 1440) + 1440) % 1440;
  return pad2(Math.floor(m / 60)) + ':' + pad2(m % 60);
}

/** 时间戳 → "13:05" */
export function tsToHM(ts) {
  const d = new Date(ts);
  return pad2(d.getHours()) + ':' + pad2(d.getMinutes());
}

/** 时间戳 → "11-26" */
export function tsToMD(ts) {
  const d = new Date(ts);
  return pad2(d.getMonth() + 1) + '-' + pad2(d.getDate());
}

/** 相对今天 → "今天" / "明天" / "周三 11-26" */
export function dayLabel(ts, now = Date.now()) {
  const a = new Date(ts);
  const b = new Date(now);
  a.setHours(0, 0, 0, 0);
  b.setHours(0, 0, 0, 0);
  const diff = Math.round((a.getTime() - b.getTime()) / 86400000);
  if (diff === 0) return '今天';
  if (diff === 1) return '明天';
  if (diff === 2) return '后天';
  return WEEK_FULL[new Date(ts).getDay()] + ' ' + tsToMD(ts);
}

/** 倒计时："2 小时 13 分" / "13 分钟" / "不到 1 分钟" */
export function countdownText(ms) {
  if (!Number.isFinite(ms)) return '--';
  if (ms <= 0) return '已到时间';
  const totalMin = Math.floor(ms / 60000);
  if (totalMin < 1) return '不到 1 分钟';
  const h = Math.floor(totalMin / 60);
  const m = totalMin % 60;
  if (h <= 0) return m + ' 分钟';
  if (m === 0) return h + ' 小时';
  return h + ' 小时 ' + m + ' 分';
}

/** 区间时长："60 分钟" / "1 小时 30 分" */
export function spanText(minutes) {
  const m = Math.round(minutes);
  if (m < 60) return m + ' 分钟';
  const h = Math.floor(m / 60);
  const rest = m % 60;
  return rest ? h + ' 小时 ' + rest + ' 分' : h + ' 小时';
}

/** 重复规则摘要："每天" / "工作日" / "周一、周三" / "仅一次" */
export function repeatText(cfg) {
  if (cfg.repeatMode !== 'weekly') return '仅一次';
  const days = (cfg.repeatDays || []).slice().sort();
  if (!days.length) return '仅一次';
  if (days.length === 7) return '每天';
  if (days.join(',') === '1,2,3,4,5') return '工作日';
  if (days.join(',') === '0,6') return '周末';
  return days.map((d) => '周' + WEEK_LABELS[d]).join('、');
}

/** 秒 → "3:00" */
export function mmss(sec) {
  const s = Math.max(0, Math.round(sec));
  return Math.floor(s / 60) + ':' + pad2(s % 60);
}
