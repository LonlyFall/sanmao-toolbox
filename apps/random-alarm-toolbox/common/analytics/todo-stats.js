/**
 * 待办统计（纯函数）
 * ------------------------------------------------------------------
 * 只负责把本地待办数组汇总成统计页要用的结构，不依赖 uni / DOM。
 * 分类目前由用户在编辑页手动选择；旧数据或非法值统一归为“其他”。
 */

export const TODO_CATEGORIES = [
  { id: 'study', name: '学习', color: '#157a52' },
  { id: 'work', name: '工作', color: '#3f6fa3' },
  { id: 'life', name: '生活', color: '#c07a32' },
  { id: 'outing', name: '出行', color: '#8b6db3' },
  { id: 'other', name: '其他', color: '#9b9891' }
];

const BY_ID = {};
TODO_CATEGORIES.forEach((c) => { BY_ID[c.id] = c; });

export function normalizeCategory(value) {
  const id = String(value === undefined || value === null ? '' : value).trim();
  return BY_ID[id] ? id : 'other';
}

export function categoryMeta(value) {
  return BY_ID[normalizeCategory(value)];
}

export function categoryName(value) {
  return categoryMeta(value).name;
}

function rate(done, total) {
  return total > 0 ? done / total : 0;
}

/**
 * @param {Array} todos 待办数组
 * @param {number} [now] 判定超期用的当前时间
 * @returns {{
 *   total:number, done:number, open:number, overdue:number,
 *   completionRate:number, categories:Array, activeCategories:Array,
 *   topCategory:object|null, categoryCount:number
 * }}
 */
export function buildTodoStats(todos, now = Date.now()) {
  const list = Array.isArray(todos) ? todos.filter((t) => t && typeof t === 'object') : [];
  const base = {};
  TODO_CATEGORIES.forEach((c) => { base[c.id] = { total: 0, done: 0, open: 0 }; });

  let done = 0;
  let open = 0;
  let overdue = 0;
  const nowMs = Number(now) || Date.now();

  list.forEach((t) => {
    const isDone = t.status === 'done';
    const cid = normalizeCategory(t.category);
    if (isDone) done += 1;
    else open += 1;
    base[cid].total += 1;
    if (isDone) base[cid].done += 1;
    else base[cid].open += 1;

    const dueAt = Number(t.dueAt);
    if (!isDone && Number.isFinite(dueAt) && dueAt > 0 && dueAt < nowMs) overdue += 1;
  });

  const total = list.length;
  const categories = TODO_CATEGORIES.map((c) => {
    const b = base[c.id];
    return {
      id: c.id,
      name: c.name,
      color: c.color,
      total: b.total,
      done: b.done,
      open: b.open,
      completionRate: rate(b.done, b.total)
    };
  });
  const activeCategories = categories.filter((c) => c.total > 0);
  const ranked = activeCategories.slice().sort((a, b) =>
    b.completionRate - a.completionRate || b.total - a.total || a.name.localeCompare(b.name));
  const topCategory = ranked.length ? ranked[0] : null;

  return {
    total,
    done,
    open,
    overdue,
    completionRate: rate(done, total),
    categories,
    activeCategories,
    topCategory,
    categoryCount: activeCategories.length
  };
}

/**
 * 统计页空状态用的一组示例待办。调用方负责把它们加入 store。
 * 结果固定为 14 条：7 未完成 / 7 已完成，其中 2 条超期未完成。
 */
export function createDemoTodos(now = Date.now()) {
  const DAY = 24 * 3600 * 1000;
  const base = Number(now) || Date.now();
  const seed = [
    { title: '完成数据库课程报告', category: 'study', done: true, createdDaysAgo: 6, doneDaysAgo: 2, dueDays: -2 },
    { title: '复习概率论第三章', category: 'study', done: false, createdDaysAgo: 1, doneDaysAgo: 0, dueDays: 1 },
    { title: '背 50 个英语单词', category: 'study', done: true, createdDaysAgo: 3, doneDaysAgo: 1, dueDays: -1 },
    { title: '给导师发阶段汇报', category: 'work', done: true, createdDaysAgo: 5, doneDaysAgo: 3, dueDays: -3 },
    { title: '准备周一组会 PPT', category: 'work', done: false, createdDaysAgo: 1, doneDaysAgo: 0, dueDays: 2 },
    { title: '整理本周实验记录', category: 'work', done: false, createdDaysAgo: 2, doneDaysAgo: 0, dueDays: -1 },
    { title: '采购洗衣液和纸巾', category: 'life', done: true, createdDaysAgo: 4, doneDaysAgo: 2, dueDays: -2 },
    { title: '预约校医院体检', category: 'life', done: false, createdDaysAgo: 1, doneDaysAgo: 0, dueDays: 3 },
    { title: '给家里打电话', category: 'life', done: true, createdDaysAgo: 2, doneDaysAgo: 1, dueDays: -1 },
    { title: '去图书馆还书', category: 'outing', done: true, createdDaysAgo: 3, doneDaysAgo: 2, dueDays: -2 },
    { title: '周末去操场跑步', category: 'outing', done: false, createdDaysAgo: 1, doneDaysAgo: 0, dueDays: 2 },
    { title: '取快递', category: 'outing', done: false, createdDaysAgo: 1, doneDaysAgo: 0, dueDays: -1 },
    { title: '整理这周照片', category: 'other', done: false, createdDaysAgo: 1, doneDaysAgo: 0, dueDays: 4 },
    { title: '修一下台灯', category: 'other', done: true, createdDaysAgo: 4, doneDaysAgo: 3, dueDays: -3 }
  ];

  return seed.map((s, i) => {
    const createdAt = base - s.createdDaysAgo * DAY;
    const dueAt = base + s.dueDays * DAY;
    const completedAt = s.done ? base - s.doneDaysAgo * DAY : null;
    return {
      id: 'demo_' + (i + 1) + '_' + base.toString(36),
      title: s.title,
      note: '',
      dueAt,
      place: '',
      remind: 'notify',
      mode: 'daily',
      category: normalizeCategory(s.category),
      createdAt,
      updatedAt: completedAt || createdAt,
      completedAt,
      status: s.done ? 'done' : 'open',
      suggestion: null,
      demo: true
    };
  });
}
