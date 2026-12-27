/**
 * 待办统计 / 分类 / 完成时间 单测
 *   node test/todo-stats.test.mjs
 */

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

const mem = {};
globalThis.uni = {
  getStorageSync(key) {
    return mem[key] === undefined ? '' : mem[key];
  },
  setStorageSync(key, value) {
    mem[key] = value;
  }
};

const { buildTodoStats, createDemoTodos, normalizeCategory, categoryName, TODO_CATEGORIES } =
  await import('../common/analytics/todo-stats.js');
const store = await import('../common/store/todo-store.js');

const NOW = Date.UTC(2026, 11, 27, 12, 0, 0);

console.log('[1] 空数据与分类归一');
const empty = buildTodoStats([], NOW);
check('空数据 total/completionRate = 0', empty.total === 0 && empty.done === 0 && empty.completionRate === 0);
check('空数据无 activeCategories / topCategory', empty.activeCategories.length === 0 && empty.topCategory === null);
check('五个人工分类', TODO_CATEGORIES.length === 5 && TODO_CATEGORIES.map((c) => c.name).join(',') === '学习,工作,生活,出行,其他');
check('非法/缺失分类归为其他', normalizeCategory('study') === 'study' && normalizeCategory('不存在') === 'other' && normalizeCategory(undefined) === 'other');
check('categoryName 正常', categoryName('outing') === '出行' && categoryName('nope') === '其他');

console.log('[2] 统计口径');
const custom = [
  { id: 'a', title: '学习', status: 'done', category: 'study', dueAt: NOW + 86400000 },
  { id: 'b', title: '未完成已超期', status: 'open', category: 'study', dueAt: NOW - 1000 },
  { id: 'c', title: '未完成未到期', status: 'open', category: 'work', dueAt: NOW + 5000 },
  { id: 'd', title: '缺失分类', status: 'done', dueAt: NOW - 5000 },
  { id: 'e', title: '无 dueAt', status: 'open', category: 'life' }
];
const st = buildTodoStats(custom, NOW);
check('total/done/open 统计', st.total === 5 && st.done === 2 && st.open === 3, st);
check('completionRate = 2/5', Math.abs(st.completionRate - 0.4) < 1e-9);
check('超期只算未完成且 dueAt < now', st.overdue === 1, st.overdue);
check('缺失分类并入其他', st.categories.find((c) => c.id === 'other').total === 1);
check('分类完成率/数量', st.categories.find((c) => c.id === 'study').total === 2 &&
  st.categories.find((c) => c.id === 'study').done === 1 &&
  Math.abs(st.categories.find((c) => c.id === 'study').completionRate - 0.5) < 1e-9);
check('activeCategories 只含非空分类', st.activeCategories.length === 4 && st.categoryCount === 4);
check('topCategory 有值且完成率最高', st.topCategory && st.topCategory.id === 'other');

console.log('[3] 示例数据');
const demo = createDemoTodos(NOW);
const ds = buildTodoStats(demo, NOW);
check('示例 14 条，7 完成 / 7 未完成', ds.total === 14 && ds.done === 7 && ds.open === 7, ds);
check('示例完成率 50%，超期 2 条', ds.completionRate === 0.5 && ds.overdue === 2, { overdue: ds.overdue });
check('示例覆盖 5 个分类', ds.categoryCount === 5 && ds.activeCategories.every((c) => c.total > 0));
check('示例状态/完成时间字段', demo.every((t) => t.demo === true && (t.status === 'done') === (t.completedAt !== null)) && demo.every((t) => t.category));
check('示例 id 唯一', new Set(demo.map((t) => t.id)).size === demo.length);

console.log('[4] todo-store 字段 / 迁移 / 示例数据');
mem['mmbox_todos_v1'] = JSON.stringify([{ id: 'old', title: '旧待办', status: 'done', createdAt: 1 }]);
store.init();
check('旧数据 init 补齐 category=other', store.state.todos.length === 1 && store.state.todos[0].category === 'other');
const t = store.add({ title: '新待办', category: 'study' });
check('add 写入 category / completedAt=null', t.category === 'study' && t.completedAt === null && t.status === 'open');
const bad = store.add({ title: '坏分类', category: 'xxx' });
check('add 非法分类归为其他', bad.category === 'other');
store.toggleDone(t.id);
check('toggleDone 完成写 completedAt', t.status === 'done' && typeof t.completedAt === 'number' && t.completedAt > 0);
store.toggleDone(t.id);
check('取消完成清空 completedAt', t.status === 'open' && t.completedAt === null);
store.update(bad.id, { category: 'life' });
check('update 写入分类并归一', bad.category === 'life');
const beforeDemo = store.state.todos.length;
const added = store.addDemoTodos(NOW);
check('addDemoTodos 加入 14 条且不删真实待办', added === 14 && store.state.todos.length === beforeDemo + 14 && store.hasDemoTodos());
check('示例数据计入统计', buildTodoStats(store.state.todos, NOW).total === beforeDemo + 14);
const removed = store.removeDemoTodos();
check('removeDemoTodos 清除示例、保留真实待办', removed === 14 && store.state.todos.length === beforeDemo && !store.hasDemoTodos());

console.log('');
console.log('PASS ' + pass + '   FAIL ' + fail);
process.exit(fail ? 1 : 0);
