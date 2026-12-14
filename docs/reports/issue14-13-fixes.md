# #14 与 #13 真机反馈修复报告

- 日期：2026-12-14
- 范围：#14「使用智能体建立待办事件」3 项修复（P0）；#13「代办建立界面使用体验不佳」5 项修复（P1）。
- 约束：未改冻结解析契约、未改评测集或 gold、未 push、未改 GitHub issue；未跑全量回归或多轮正式评测。
- APK：`apps/random-alarm-toolbox/dist/MMBox-1.2.0-debug.apk`
  - 大小：358,495 字节
  - SHA-256：`A49E0295D266C0B8CCC294F0193AD0FB51E27E6C7208F6E88FE3A743255BC8BB`
  - 构建：`powershell -ExecutionPolicy Bypass -File packaging\build-apk.ps1` → H5 `DONE Build complete.`，Gradle `BUILD SUCCESSFUL in 14s`。

## 一、做了什么

### #14（P0）

1. **中文数字钟点与口语「早八」**
   - `tools/todo-parse-time.mjs`：确定性时间抽取新增中文数字钟点与「早八」口语。
     - 示例：早八→08:00、早上/上午八点→08:00、下午两点/下午一点→14:00/13:00、晚上八点→20:00、晚上八点半→20:30、八点半→08:30、八点十五分/八点零五分→08:15/08:05、十点/十一点/十二点/零点/二十三点→10:00/11:00/12:00/00:00/23:00。
     - 支持中文数字时间段（早上八点到九点半→08:00–09:30）与并列候选歧义（下午两点或三点仍不猜）。
     - 单独出现的裸「一点」不当作钟点，避免「快一点/早一点/一点点」误判；带时段词或分钟（下午一点、一点半、一点十五）仍正常解析。
   - `tools/todo-parse.mjs`：解析提示词补充中文数字钟点与「早八」换算示例，并明确已经说出确定钟点时直接 `status=ok`、不得再追问几点。
   - 确定性计算出的日期/钟点仍覆盖模型输出：模型即使标了 `clarify` 并反问，只要原文已抽出确定钟点，最终仍为 `create`、`need_clarification=false`、`clarification_question=null`。
2. **一句话 create 直接建单**
   - `pages/todo/edit.vue`：`overall_action=create` 时不再跳到预填表单，直接按解析出的事项/时间/地点、当前选中的提醒方式和模式落库，登记提醒（有通知权限时顺带申请），返回待办列表并自动生成建议。
   - 只有 `clarify`（保留单槽位追问与草稿预览）、`reject`、解析失败才留在或退回表单；解析失败仍保留用户原话、不猜字段。
   - 按钮文案「识别并预填」改为「识别并创建」，提示与澄清卡文案同步更新。
3. **编辑页常用地点/GPS 区域防爆格**
   - `pages/todo/edit.vue`：常用地点 chip 展示短地点名；chips 容器允许换行并设置间距，chip 限宽、单行省略；地点输入框保留完整值、单行省略不撑破布局。
   - 隐私说明、常用地点、提醒方式按正常文档流排布，截图确认不再重叠。

### #13（P1）

1. **模式标签移到建议框右下角**
   - `pages/todo/index.vue`：顶部 meta 只保留时间、短地点名、提醒方式；「日常/简洁」标签移到建议内容框底部右侧。
   - 有建议（ok/stale）时与「直接回答 · 4.8s / 查了天气 · Xs」同一行靠右；生成中、失败、尚无建议、已完成卡片也都把标签放在右下角。
2. **操作按钮靠右**
   - 编辑页：一句话主按钮「识别并创建」靠右（「直接填表单」在其左侧）；「使用当前位置」靠右；GPS 候选卡片的「忽略 / 填入地点」按钮组靠右。
   - 列表页：建议区重试/生成入口保持在右侧，与右下角模式标签同一行；返回箭头、勾选圈等标准左侧控件保持不变。
3. **新建后自动生成建议**
   - `pages/todo/index.vue`：列表展示时对未完成且还没有建议的待办自动补生成；保存表单或一句话直接创建返回列表后都会触发，无需再点「生成建议」。
   - 防并发：`pending` 状态与 `generate()` 入口双重拦截，重复进入/刷新列表不会重复请求，也不会打断进行中的生成。
   - 失败保留失败态和可点的「重试」，不自动循环重试。
4. **分点不换行**
   - `common/agent/rich.js`（新增）：`splitInlineBullets()` 在行内分点标记前拆行，兼容「－」「•」「·」「-」「–」「—」及「1. / 1、 / 1）」；不误拆日期、时间区间、负温度、小数和风力等级。`parseRich()` 先拆行再加粗，每条要点单独成块。
   - `common/agent/prompt.js`：简洁模式输出要求明确每条独占一行（换行分隔），`PROMPT_VERSION` 升至 `1.8.1`。
5. **地点描述太长**
   - `common/location/current.js`：新增 `shortPlaceName(place, maxLen=16)`，最多保留前两个短句，超长按字符截断加省略号。例如「42栋，信息技术学院最大教学楼，多数老师或导员的办公室」→「42栋，信息技术学院最大教学楼」。
   - 列表 meta 与编辑页常用地点 chip 使用短名；待办存储的 `place`、常用地点数据和传给智能体的用户消息仍是完整释义。

## 二、改动文件

- 服务端解析：`tools/todo-parse-time.mjs`、`tools/todo-parse.mjs`、`tools/todo-parse.test.mjs`
- App 公共层：`common/agent/rich.js`（新增）、`common/agent/prompt.js`、`common/location/current.js`
- App 页面：`pages/todo/edit.vue`、`pages/todo/index.vue`
- 测试：`test/rich.test.mjs`（新增）、`test/place-name.test.mjs`（新增）
- H5 冒烟与截图：`packaging/verify/shoot.cjs`、`todo.png`、`todo-auto.png`、`todo-auto-failed.png`、`todo-edit-common.png`、`todo-quick.png`、`todo-quick-clarify.png`、`todo-quick-reject.png`、`todo-quick-fallback.png`、`todo-edit.png` 等；删除已过时的旧截图 `todo-quick-prefill.png`
- 构建同步：`packaging/android/app/src/main/assets/www/**`（H5 构建产物入库，与仓库既有约定一致）
- 本报告：`docs/reports/issue14-13-fixes.md`

## 三、验证结果

### 1. 定向单测

| 测试 | 结果 |
| --- | --- |
| `node tools/todo-parse.test.mjs` | PASS 170 / FAIL 0（含新增中文钟点、早八、确定钟点不再反问、响应 schema 校验） |
| `node test/rich.test.mjs` | PASS 13 / FAIL 0（行内分点拆行、不误拆日期/区间/温度、加粗） |
| `node test/place-name.test.mjs` | PASS 11 / FAIL 0（短地点名规则、完整释义仍传给智能体） |
| `node test/location.test.mjs` | PASS 36 / FAIL 0（#15 定位定向回归） |
| `node test/advice.test.mjs` | PASS 29 / FAIL 0（建议校验/渲染定向回归） |
| `node test/syntax-check.mjs` | checked 143 files, 0 syntax errors |

### 2. 真实 qwen3.5-9b 解析接口定向实跑

临时网关 `127.0.0.1:7819`（`qwen3.5-9b`，基准 `2026-12-14T12:00:00+08:00`，A 组无词典）；测完只按自身 PID 停止，未动 7801。

| 样本 | 结果 |
| --- | --- |
| 明天要早起，早八 | PASS：`create`，`2026-12-15 08:00`，`need_clarification=false`，问题 `null`，地点 `missing` |
| 明天要早起，早上八点 | PASS：`create`，`2026-12-15 08:00`，`need_clarification=false`，问题 `null`，地点 `missing` |
| 明天下午两点去图书馆 | PASS：`create`，`2026-12-15 14:00`，地点 `图书馆` |
| 明天晚上八点半跑步 | PASS：`create`，`2026-12-15 20:30` |
| 明天十一点开会 | PASS：`create`，`2026-12-15 11:00` |
| 明天八点半去食堂 | PASS：`create`，`2026-12-15 08:30`，地点 `食堂` |
| 整理桌面文件（D09 回归） | PASS：`create`，地点 `missing/null` |
| 去老地方拿书（E04 回归） | PASS：`clarify`，`need_clarification=true`，问题「具体是哪里？」，地点 `ambiguous/老地方` |
| 明儿上午9点去图书管还书（I01 回归） | PASS：`create`，`2026-12-15 09:00`，地点 `ok/图书馆` |

合计 9/9 PASS。

### 3. H5 定向冒烟与截图

`node packaging/verify/shoot.cjs`（mock 网关与 mock 模型，指向刚构建的 H5 产物）：全部定向断言为 `true`，`errors: []`（仅预期内的 502 解析失败与 500 模型生成失败资源日志）。

- **列表排版（`todoLayout`）**：
  - 顶部 `.meta` 不含 `.tag`，meta 文本只有时间/短地点/提醒方式，长地点显示为「42栋，信息技术学院最大教学楼」。
  - 三张卡片的模式标签都在 `.sug` 内：右下留白均为 13px；有建议的日常/简洁卡片标签与「直接回答 · 4.8s」同一行且在元信息右侧；已完成卡片标签同样在右下角。
  - 连写分点拆成 3 个独立 `.sug-line`（冒号说明 + 「－ 前往…」+「－ 利用…」），行高各 23px，不再挤在同一段。
- **编辑页（`editLayout`）**：8 个常用地点 chip 全部单行（高度均 33px）、未超出表单宽度、与隐私说明无重叠；长地点 chip 文本为短名；「使用当前位置」右边距 0（靠右）。
- **一句话入口（`quickLayout`）**：按钮文案「识别并创建」，按钮右边距 0，直接填表单位于按钮左侧。
- **流程（`quickPages`）**：
  - `entryRendered`、`directCreated`、`autoGeneratedAfterCreate`、`autoGeneratedOnlyOnce`、`clarifyShown`、`clarifyNoCreate`、`clarifyPrefilledForm`、`rejectNoCreate`、`fallbackToForm`、`fallbackNoGuessedFields`、`formSaveAutoGenerated`、`failKeepsRetry`、`retrySucceeds`、`rawTextRetained` 全部 `true`。
  - 从列表点「+」进入编辑页，一句话识别后 hash 自动回到 `#/pages/todo/index`，待办落库为「去图书馆还书 / 2026-12-15 09:00 / 图书馆 / 通知」，列表自动生成建议并显示，模型调用次数从 0 到 1；再次刷新列表仍为 1，不重复并发。
  - 表单保存「手写整理资料」后返回列表同样自动生成；「模拟生成失败」首次失败后保留失败文案与重试按钮，点重试后成功。
  - 既有登录、词典、知识库、一句话 clarify/reject/fallback 冒烟断言保持为 `true`。
- 关键截图：`packaging/verify/todo.png`（标签右下 + 长地点短名 + 内联分点分行）、`todo-auto.png`（一句话直接创建后列表自动生成）、`todo-auto-failed.png`（失败保留重试）、`todo-edit-common.png`（常用地点 chip 不爆格 + 定位按钮靠右）、`todo-quick.png`（识别并创建按钮靠右）。

## 四、未验证项（本机无 adb 真机，不报通过）

- 真机 Android WebView 实际渲染、软键盘输入、日期/时间 picker 与真机点击热区。
- 真机上的提醒登记、通知权限弹窗与到点提醒（本次未在真机执行）。
- 真机接入真实模型后自动生成建议的耗时与交互（H5 冒烟使用 mock 模型；真实 qwen 只实跑了 `/v1/todo/parse` 定向样本）。
- GPS 候选卡片中「忽略 / 填入地点」按钮的右对齐只做了模板与样式调整，H5 无原生定位未实际渲染截图，需真机复核。
- 未跑全量回归、未跑模型正式多轮评测；未改冻结契约与评测集。

## 五、复现命令

```powershell
cd %MMBOX_HOME%
node tools/todo-parse.test.mjs

cd apps\random-alarm-toolbox
node test\rich.test.mjs
node test\place-name.test.mjs
node test\location.test.mjs
node test\advice.test.mjs
node test\syntax-check.mjs
powershell -ExecutionPolicy Bypass -File packaging\build-apk.ps1
node packaging\verify\shoot.cjs
```
