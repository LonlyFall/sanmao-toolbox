# 模型侧 harness v0.2：基线摸底、实现与验证（2026-12-26）

- 对应 issue：[#18 讨论：为模型侧搭建 harness](https://github.com/LonlyFall/sanmao-toolbox/issues/18)
- 范围：`todo-advice-v0.2` 决策输出、Evidence 归一、校验门禁、确定性渲染、client 接线、mock 模型适配
- 设计说明：`docs/HARNESS.md`

## 一、先摸底：本地跑一轮现有测试

### 1.1 离线测试（改动前，2026-12-26）

| 套件 | 结果 |
| --- | --- |
| App `test/*.test.mjs` 14 个文件 | **476 PASS / 0 FAIL** |
| App `test/syntax-check.mjs` | checked 147 files, 0 syntax errors |
| `tools/*.test.mjs` 7 个（不含 agent-loop） | 全部通过（issue16 / kb-api / kb-vector / lexicon-api / times / todo-parse 170 / user-api） |
| `tools/agent-loop.test.mjs` | 先起 mock 模型 18080 + fixture 网关 7801 后 **19 PASS / 0 FAIL**；不起服务直接跑会 14 PASS / 5 FAIL（测试头注释写明前置条件，不是代码回归） |

所有既有测试都是绿的，说明**测试没有覆盖到真正出问题的「定性断言」**。

### 1.2 定向探针：现有校验拦不住什么

用 `validateAdvice` + 只有 daily、没有 hourly 的 payload 直接探：

| 模型输出 | 旧校验结果 |
| --- | --- |
| `早上通常更干燥，傍晚更凉爽，适合跑步。` | `ok:true, degraded:''` —— **完全放行** |
| `早上降雨风险更低，适合跑步。` | `ok:true, degraded:''` —— **完全放行** |
| `09:00–12:00 适合跑步。` | `ok:true, degraded:time_slot_oob`，正文被改写成「上午适合跑步。」 |
| `15:00 后适合跑步。` | `ok:true, degraded:time_slot_oob`，正文被改写成「午后适合跑步。」 |

结论：数字/日期/钟点校验管不到语义；而 `timeGuard` 把越界改写掉，让问题在指标里消失。

### 1.3 真模型抽查（改动前，qwen3.5-9b + fixture 网关）

5 条各跑一次（`node tools/live-check.mjs ...`）：

| 待办 | 现象 |
| --- | --- |
| 明天早上八点去跑步 | 说「早上无逐小时数据、无法判断具体气温」，保留 daily 温度 —— 可接受 |
| 明天出门要不要带伞（无降水概率数据） | **「无法判断该时段是否有雨，因此不建议带伞」** —— 无数据却给结论 |
| 明天洗车（无 hourly） | **「建议选在午后至傍晚」「洗车后不易积水」** —— 编时段、无降水数据却下结论 |
| 明天去图书馆学习（无 hourly） | **「图书馆学习适合在午后进行，避开早晚温差较大的时段」** —— 编时段、编定性理由 |
| 明天早上跑 5 公里（无早晨 hourly） | 说没有逐小时数据，给 daily 温度 —— 基本可接受（有「今日」措辞小瑕疵） |

即：**同一轮抽查里 3/5 出现无数据支撑的内容**，且现有单测不会失败。

## 二、实现

### 2.1 新增文件

| 文件 | 内容 |
| --- | --- |
| `common/agent/harness/contract.js` | `todo-advice-v0.2` schema + 枚举（无 `advice_text`） |
| `common/agent/harness/evidence.js` | `buildEvidence` / `buildEvidencePrompt` / `slotsForPeriod` |
| `common/agent/harness/validate.js` | `validateDecision` / `decisionSupport`（引用、白名单、结论一致性、阈值支撑） |
| `common/agent/harness/render.js` | `renderDecision` / `fallbackDecision` / `dailySummary` / `slotSummary` |
| `test/harness.test.mjs` | 65 项 harness 单测 |
| `docs/HARNESS.md` | 设计与口径说明 |

### 2.2 修改文件

- `common/agent/llm/client.js`：先建 Evidence → 阻断性缺口直接确定性 unknown（不叫模型）→ 模型输出 v0.2 决策 → `validateDecision` → `renderDecision` / 兜底；trace 增 `verdict/risks/actions/unknowns/evidenceIds/dataStatus/harnessNotes/fallback/harness`。
- `common/agent/llm/prompt.js`：`PROMPT_VERSION` 1.8.2 → **1.9.0**；prompt 改为描述 v0.2 决策规则（规则 1–10，与 validator 对齐），不再要求 `advice_text`。
- `common/agent/llm/prompt-legacy.js`：从旧 prompt.js 原样保留 1.8.2 自由文本提示词；`tools/contract-test.mjs` 改读它以保留历史脚本兼容。
- `tools/mock-model-server.mjs`：识别 `todo_advice_decision` schema，按 Evidence 生成 v0.2 决策；旧 v0.1 分支保留。
- `test/location.test.mjs`：假模型响应从 v0.1 改为 v0.2（地点仍由渲染层带出）。
- `packaging/verify/shoot.cjs`：假网关新增 `/tools/get_weather` fixture，假模型改为输出 v0.2 决策；自动生成断言从旧版「最关键的一步」兼容为「适合按原计划进行 / 最关键的一步」。
- `docs/HARNESS.md`、本报告、`CHANGELOG.md`、`docs/DEVELOPMENT.md`、`README.md`、`contract.md` 的入口说明。

### 2.3 关键行为

1. **无数据时段**：`明天早上八点去跑步` → `period=08:00`，`time_slots` 只有 16:00/18:00
   → `required_unknowns=['no_slot_for_period']` → **0 次模型调用**，正文：
   `08:00 没有可用的逐小时数据（可查时段：16:00、18:00），无法判断该时段是否适合。当天晴转多云，14–21℃，北风 3-4 级，降水概率 8%。先按原计划准备，出门前再看一眼实时天气。`
2. **缺降水概率**：`required_unknowns=['no_precip_prob']` 必须原样列进 `unknowns`；渲染固定写
   「缺少降水概率数据，无法判断降雨情况。」。模型选 `rain` / `bring_umbrella` 会被 `risk_unsupported` / `action_unsupported` 拦下。
3. **不存在自由文本**：模型只交决策 JSON；夹带 `advice_text` → `schema_invalid`，旧版 v0.1 响应也会被兜底，不进正文。
4. **兜底仍用事实**：校验失败后用 `fallbackDecision(evidence)`，仍从 facts 取数、只给安全判断；不编造。

### 2.4 未改

- `common/agent/llm/advice.js`（v0.1 校验/渲染）保留，旧 `advice.test.mjs` 仍全绿；建议主链路已不再使用 `validateAdvice` / `timeGuard`。
- `pages/` 前端未改：仍消费 `content`（`rich.js` 拆加粗/换行）；新状态只写进 trace。
- 未构建 APK；只为截图验证临时重建了 H5（`packaging/h5/src`、`dist` 均被 gitignore，不入提交；`packaging/android/app/src/main/assets/www` 未同步）。

## 三、验证（改动后，2026-12-26）

| 检查 | 结果 |
| --- | --- |
| App 15 个测试文件（含 harness 65 项） | **541 PASS / 0 FAIL** |
| `syntax-check.mjs` | checked 156 files, 0 syntax errors |
| `tools/*.test.mjs` 7 个 | 全部通过 |
| `agent-loop.test.mjs`（起 mock + fixture 网关） | **19 PASS / 0 FAIL** |
| `contract-gate.mjs --rounds 1` + mock model 18080（严格口径） | **20/20 通过**：决策失败 0、缺口未披露 0、降级 0、schema 失败 0、澄清 1 |
| 真模型 qwen3.5-9b + fixture 网关抽查 | 见下 |
| H5 构建 + `packaging/verify/shoot.cjs` | H5 `uni build` 成功；`errors` 只剩预期的 500/502，截图确认 harness 文案正常渲染（见下） |

### 真模型抽查（harness 之后，5 条）

| 待办 | 结果 |
| --- | --- |
| 明天早上八点去跑步 | 0 轮模型，确定性 unknown 文案；明确写 08:00 无逐小时数据 + 可查时段 + 当天事实 |
| 明天记得去跑步 | 模型 v0.2 决策合法（degraded 空、fallback false），选 16:00，正文含 21℃、降水 5%、适合按原计划进行 |
| 明天洗车 | 合法决策；只写当天概况，并明确「缺少降水概率数据」；不再出现「午后至傍晚」 |
| 明天去图书馆学习 | 合法决策；只写当天概况 + 缺降水数据；不再编「午后」 |
| 明天出门要不要带伞 | 一次运行中模型给了无 rain 支撑的 `bring_umbrella` → 被门禁拦下（`degraded=action_unsupported`），兜底文案明确「无法判断降雨情况」；另一次模型直接给合法 unknown，也正常 |

> 以上是接入后的初步抽查；1.9.0 的正式严格全量验收见第四节。

## 四、验收标准严格化与全量结果（2026-12-26）

### 4.1 新标准

`tools/contract-gate.mjs` 旧口径只卡「漏查 > 0、参数非法 > 0、格式 < 100%」，幻觉、空泛、
降级只计数不失败。现改为**以下任一 > 0 即该轮失败**：

- 文本层：异常(!ok)、漏查、误调、参数非法、幻觉（天气与全部）、空泛、格式失败、分类不符、
  时段改写（timeGuard）、schema 失败、降级、日期改写
- 决策层：每条 advice 必须记录 `harness.version=todo-advice-v0.2`、合法 verdict、
  `unknowns` 与 `required_unknowns` 完全一致、阻断性缺口必须 `verdict=unknown`、
  unknown 必须有原因、户外非 unknown 至少引一条 `weather.*`、`fallback !== true`
- 披露层：`no_precip_prob` 必须出现「缺少降水概率数据 / 无法判断降雨」；
  `no_hourly` / `no_slot_for_period` 必须出现「逐小时数据」；`verdictMustBeUnknown` 必须出现「无法判断」
- 澄清只允许固定歧义用例 #8「周末去露营」；其他用例被澄清即失败
- `tools/date-gate.mjs` 同样严格：32 条映射 + 语义全通过之外，必须 schemaOk、无 degraded、
  无 fallback、ok=true、harness 版本正确、verdict/unknowns/evidence 一致；任一不满足即失败

模型决策调用固定 `temperature: 0`（贪心），让结构化决策同一输入可复现。

### 4.2 严格门禁确实抓到了旧口径看不见的问题

按新标准、尚未改贪心解码（temperature 0.5）时：

- 1 轮：`#6 后天去爬白云山` → `unknown_mismatch`；`#16 后天去海边` → `risk_unsupported`
- 3 轮：第 2 / 第 3 轮各有 1 条 `#13 明天出门要不要带伞` → `evidence_invalid`

这些轮次的漏查 / 参数 / 格式 / 幻觉都是 0，旧口径仍会判「通过」——新标准把它们暴露了出来。
把决策调用改为 `temperature: 0` 后，同样的输入稳定，正式 3 轮全部通过。

### 4.3 正式全量结果

| 门禁 | 报告 | 结果 |
| --- | --- | --- |
| 严格 20 条 × 3 轮（contract-gate） | `docs/reports/contract-gate-harness-v0.2-r1-r3.md` | 3 轮全部**通过**；每轮漏查/误调/参数/幻觉/空泛/格式/分类/时段改写/schema/降级/决策失败/缺口未披露/日期改写均为 0；仅 #8 澄清 1 次/轮 |
| 严格 32 条 × 3 轮（date-gate） | `docs/reports/date-gate-harness-v0.2-r1-r3.md` | 3 轮全部**通过**；每轮映射 32/32、语义 32/32；schema 失败/降级/决策失败/严格失败/异常均为 0 |

日期数据集说明：原始 `docs/reports/date-evalset-v0.1.1.jsonl` 不在仓库和本机共享目录；
本轮从归档 `docs/reports/date-gate-p1-r1-r3.md` 的 32 条原文与 gold 重建为
`docs/reports/date-evalset-v0.1.1.jsonl`，并用当前 `resolveTodoDate` 逐条核对
日期/时段/歧义 32/32 一致。这是按历史报告重建的副本，不是找回的原始共享文件。

### 4.4 已知缺口

- H5 截图烟测（临时构建 + 新 mock）：页面无未预期 console error，`todo-auto.png` 能看到 harness 文案
  （例如「09:00 没有可用的逐小时数据（可查时段：16:00、18:00）……地点：图书馆」）。
  但 `quickPages` 仍有旧断言为 false：脚本期望标题 `去图书馆还书` / 日期 `2026-12-15`，
  当前实现保留原话 `明天上午9点去图书馆还书`，且日期随运行日变化——这些不是 harness 输出异常，本轮未改这些历史断言。
- 严格门禁依赖 `temperature: 0`；0.5 下仍有偶发降级（见 4.2），说明 9B 决策稳定性还有余量但非零。
- `tools/contract-test.mjs` 是旧自由文本契约脚本，已改为读取 `prompt-legacy.js`（保留 prompt 1.8.2 原文，不影响新链路）；本轮未重跑它。
