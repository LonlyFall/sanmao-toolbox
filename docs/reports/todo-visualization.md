# 待办可视化：完成率与人工分类分析（2026-12-27）

## 做了什么

- 新增 App 内「待办统计」页（`pages/todo/stats.vue`）：
  - 完成率环形图（Canvas）与总览 KPI：总待办、已完成、待完成、已超期、分类数
  - 「完成状态」堆叠条与图例
  - 「分类完成情况」按人工分类展示条数、已完成/待完成、完成率
- 待办列表页新增可点击的「待办概览」卡片（百分比 + 完成进度条），点击进入统计页。
- 待办新增字段：
  - `category`：学习 / 工作 / 生活 / 出行 / 其他，编辑页手动选择；旧数据在 `init()` 迁移为“其他”
  - `completedAt`：勾选完成写入时间戳，取消完成清空；列表与统计使用 `status` 判断完成
- 新增纯函数模块 `common/analytics/todo-stats.js`：
  - `buildTodoStats(todos, now)`：汇总完成率、超期数与分类完成率
  - `createDemoTodos(now)`：14 条示例数据（7 完成 / 7 未完成，2 条超期未完成，覆盖 5 个分类）
- 统计页空状态提供「载入示例数据」按钮；有示例时可「清除示例数据」，不会删除真实待办。
- 待办编辑页保存与一句话 `createFromDraft` 均写入分类（默认“其他”）。

## 设计说明

- 全部在 App 本地 `todo-store.state.todos` 上计算，**不需要后端**、不上传数据。
- 分类由用户手动选择；暂不做模型自动分类（后续可另做）。
- `completedAt` 只对之后新勾选完成的待办记录；旧数据的历史完成时间不可追溯，不用于趋势图。
- 目前图表用 uni-app Canvas 绘制（沿用 `density-chart.vue` 的 `uni.createCanvasContext` 模式）；未引入 ECharts / Web 大屏。

## 验证

| 项目 | 结果 |
| --- | --- |
| `test/todo-stats.test.mjs` | 26 PASS / 0 FAIL（空数据、超期口径、分类归一、完成时间、示例数据、store 迁移、示例增删） |
| App 全部测试 | 16 个 `*.test.mjs` 文件，567 PASS / 0 FAIL |
| `test/syntax-check.mjs` | checked 159 files, 0 syntax errors |
| H5 构建 + 无头 Chrome 页面验证 | 统计页可从空状态点击载入示例数据；显示 50% 完成率、7/14、超期 2、5 个分类；无 console error |
| 截图 | `packaging/verify/todo-stats.png`、`todo-overview.png`、`todo-edit-category.png`、`todo-stats-empty.png` |

示例数据验证结果：学习 3 条 / 67%、工作 3 条 / 33%、生活 3 条 / 67%、出行 3 条 / 33%、其他 2 条 / 50%；总计 14 条，完成率 50%，超期未完成 2 条。

## 已知限制

- 分类是人工标签，旧待办的 `completedAt` 缺失，无法回填历史完成时间。
- 未做“按时间趋势”图（例如每周完成数）——需要后续新增的 `completedAt` 积累数据后再做。
- 统计页只覆盖完成情况 + 分类；没有模型推理质量面板/ECharts Web 大屏。
