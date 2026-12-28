# 智能待办 · 模型侧 harness（v0.2）

> 对应 GitHub issue [#18](https://github.com/LonlyFall/sanmao-toolbox/issues/18)。
> 目标不是做一个通用 agent 框架，而是把「信息获取 → 模型判断 → 措辞」拆开：
> **代码负责事实与渲染，模型只做受控决策。**

## 1. 为什么要有这层

旧版（`todo-advice-v0.1`，prompt 1.8.2）已经做到「代码预查天气 + JSON schema + 数字/日期/钟点校验」，
但最终给人看的 `advice_text` 仍是模型自由文本。`validateAdvice` 只能校验数字、日期、钟点，
**校验不了「早上降雨风险更低」这类没有数字的定性断言**；越界钟点还会被 `timeGuard` 悄悄改写为
「上午」，指标上看不到问题。

2026-12-26 基线抽查（详见 `docs/reports/harness-v0.2.md`）：

- 「明天出门要不要带伞」（当天数据没有降水概率）→ 旧输出「无法判断该时段是否有雨，因此不建议带伞」
- 「明天洗车」（没有 hourly）→ 旧输出「建议选在午后至傍晚，此时段气温更适宜」「洗车后不易积水」
- 「明天去图书馆学习」→ 旧输出「适合在午后进行，避开早晚温差较大的时段」

这些都不是加一条 prompt 能稳定解决的。harness 的做法是：**让模型没有地方写下这类句子**。

## 2. 分层

| 层 | 文件 | 职责 |
| --- | --- | --- |
| 证据 | `common/agent/harness/evidence.js` | `buildEvidence` 把日期/地点/天气归一成 `facts + gaps + required_unknowns` |
| 契约 | `common/agent/harness/contract.js` | `todo-advice-v0.2` JSON schema 与枚举 |
| 校验 | `common/agent/harness/validate.js` | `validateDecision`：引用合法性、时段白名单、结论一致性、风险/行动支撑 |
| 渲染 | `common/agent/harness/render.js` | `renderDecision` / `fallbackDecision`：决策 + fact → 中文正文 |
| 接线 | `common/agent/llm/client.js` | 预查天气 → Evidence → 模型决策 → 校验 → 渲染 / 兜底 |
| 提示词 | `common/agent/llm/prompt.js` | `PROMPT_VERSION = '1.9.0'`，描述决策规则，不再描述 `advice_text` |

旧的 `common/agent/llm/advice.js` 保留为 v0.1 兼容/单测资产（`advice.test.mjs` 仍覆盖），
client 不再走 `validateAdvice`。日期澄清仍复用 `clarifyText`，日期锚点仍复用 `renderAdvice`。

## 3. Evidence（信息层）

```js
{
  date, today, period, periodLabel, mode, need, city, place,
  facts: [
    { id: 'date.resolved', value: '2026-12-11', source: 'date-resolver', validFor: '2026-12-11' },
    { id: 'weather.2026-12-11.daily.temp_max_c', value: 21, unit: '℃', source: 'weather', validFor: '2026-12-11' },
    { id: 'weather.2026-12-11.hourly.16:00.temp_c', value: 21, unit: '℃', source: 'weather', validFor: '2026-12-11' }
  ],
  gaps: [
    { id: 'weather.2026-12-11.precip_prob', reason: 'missing' },
    { id: 'weather.precip_prob', reason: 'no_precip_prob' }
  ],
  allowedSlots: ['16:00', '18:00'],          // 工具真实返回的 time_slots
  focusSlotsAllowed: ['16:00'],              // 按诉求时段（period）过滤后允许模型选的
  requiredUnknowns: ['no_precip_prob'],      // 模型必须原样写进 unknowns
  verdictMustBeUnknown: false,               // 是否有阻断性数据缺口
  dataStatus: 'ok'                           // ok | missing | out_of_range | tool_error
}
```

- 所有事实由代码从 resolver / 天气工具返回构造；模型不进工具、不读原始 payload、不能补字段。
- **时段过滤**：`resolved_period` 是 `08:00` 时只认 `08:00`；`morning` 只认 05:00–11:59；
  `noon` 11:00–13:59；`afternoon` 12:00–17:59；`evening` 18:00–23:59；
  `unspecified` 才认全部 `time_slots`。
- 阻断性缺口：`no_hourly` / `no_slot_for_period` / `out_of_range` / `tool_error`。
  出现任一个时 client **不调用模型**，直接按确定性 unknown 渲染（同时把缺口告诉用户）。
- 非阻断缺口：`no_precip_prob`（没有降水概率时不能谈降雨/带伞，但当天温度、天气仍可用）。
- **天气必显（prompt 1.10.0 起）**：室内、室外都由代码预查天气并在正文展示；
  室内只查 `daily` 当天概况、`focus_slots` 必须为 `[]`，天气缺失时 `verdictMustBeUnknown`
  仍只对户外生效（室内照常给出安排，并如实说明天气暂不可查）。

## 4. Decision（模型输出 `todo-advice-v0.2`）

```json
{
  "schema_version": "todo-advice-v0.2",
  "verdict": "suitable",
  "focus_slots": ["16:00"],
  "evidence_ids": ["weather.2026-12-11.hourly.16:00.temp_c"],
  "risks": [],
  "actions": ["go_as_planned"],
  "unknowns": ["no_precip_prob"],
  "confidence": 0.8
}
```

- **没有 `advice_text`**（schema `additionalProperties: false`，validation 也拒绝额外字段）。
- `verdict`：`suitable | caution | unsuitable | unknown`
- `focus_slots`：只能从 `focus_slots_allowed` 里选，最多 2 个；daily / 室内必须 `[]`
- `evidence_ids`：只能逐字引用 `facts` 的 id；非 unknown 且 Evidence 里有 `weather.*` 事实时（室内外一致）至少引一条
- `risks`：`rain | heat | cold | wind | sun`
- `actions`：`go_as_planned | bring_umbrella | wear_more | change_time | avoid_outdoor | prepare_indoors`
- `unknowns`：必须原样等于 `required_unknowns`（`no_hourly | no_slot_for_period | no_precip_prob | out_of_range | tool_error`）
- 规则与提示词（`prompt.js` 规则 1–10）一一对应；`mock-model-server.mjs` 也实现了 v0.2 决策生成，供离线联调。

### 校验门禁（`validateDecision`）

| degraded 码 | 触发条件 |
| --- | --- |
| `schema_invalid` | 缺字段/多字段（如 `advice_text`）、枚举不合法、类型/长度/confidence 非法 |
| `evidence_invalid` | `evidence_ids` 引用了不存在的 fact id |
| `slot_not_allowed` | `focus_slots` 不在 `focus_slots_allowed` |
| `unknown_mismatch` | `unknowns` 与 `required_unknowns` 不完全一致 |
| `verdict_inconsistent` | `verdictMustBeUnknown` 却不是 unknown；unknown 时仍在 `risks`/`focus_slots` 给了内容 |
| `evidence_missing` | 非 unknown、Evidence 中有天气事实却没引用任何 `weather.*` fact |
| `slot_required` | need=hourly、有可选时段却没选 `focus_slots` |
| `risk_unsupported` | 声明了数据不支撑的风险 |
| `action_unsupported` | 声明了数据不支撑的行动 |

**支撑阈值（`decisionSupport`，测试直接覆盖）**

- `rain`：所选时段/当天的降水概率 ≥ 30%
- `heat`：最高温 ≥ 30℃；`cold`：最低温 ≤ 10℃
- `wind`：风力 ≥ 5 级；`sun`：白天天气含「晴」
- `bring_umbrella` 需要 `rain` 的支撑；`wear_more` 需要最低温 ≤ 18℃；
  `change_time` 需要至少两个可查时段；`avoid_outdoor` / `prepare_indoors` 需要存在天气事实。

校验失败 → 记 `trace.degraded` + 使用 `fallbackDecision(evidence)` 再渲染；
**不会再悄悄改写越界钟点**（旧 `timeGuard` 不再由 client 触发）。

## 5. Render（确定性正文）

- 有 `focus_slots`：`**16:00** 21℃、降水概率 5%`，值只从对应 fact 取。
- 否则用当天概况：天气、温度区间、风力、当天降水概率（有才写）；室内/一般事项同样输出当天概况，
  并按决策附加风险与行动提醒；天气缺失时写明「暂时拿不到天气数据」或「超出可查范围」。
- 结论句来自 verdict 枚举；风险/行动来自枚举；没有数字来自模型。
- 缺口显式写出：如「缺少降水概率数据，无法判断降雨情况。」
  时段无 hourly 时写出可查时段，并说「无法判断该时段是否适合」，再复述当天事实。
- 简洁模式输出 `- ` 分行短句（沿用旧版 UI 的排版约定）；日常模式是短句段落。
- 日期锚点仍由 `renderAdvice` 生成，前端 `rich.js` 可照常解析 `**加粗**`。
- `renderDecision` 返回 `{ content, dataStatus, notes, verdict }`；
  client 的 trace 新增：`verdict / risks / actions / unknowns / evidenceIds / dataStatus /
  harnessNotes / fallback / harness(facts,gaps,…)`。`content` 形状向后兼容，前端无需改动即可显示。

> 与前端的关系：前端继续只消费 `content`（`rich.js` 拆分加粗/换行）；
> `dataStatus`、`unknowns` 已在 trace 中，可用于后续提示条/状态显示。
> 旧版「时段已校正」依赖 `trace.timeGuard`，现在恒为 `[]`。

## 6. 评测与测试

### 6.1 单测

```powershell
cd apps/random-alarm-toolbox
node test\harness.test.mjs        # 73 项：证据/契约/校验/渲染/client 接线（含室内天气）
node test\syntax-check.mjs
node test\advice.test.mjs         # 旧 v0.1 兼容测试仍全绿
```

- `harness.test.mjs` 覆盖：Evidence 构造、时段过滤、#9 场景必须 unknown、
  9 类校验错误、渲染只用事实、兜底决策可过校验、client 不叫模型/正常决策/降级。
- 离线整链：`tools/contract-gate.mjs` 打 mock model + fixture → 严格口径 20/20 通过。

### 6.2 严格验收标准（2026-12-26 起）

`tools/contract-gate.mjs` 不再只卡「漏查 / 参数非法 / 格式」三项；以下任一 > 0 即该轮失败：

- 文本层：异常(!ok)、漏查、误调、参数非法、幻觉（天气与全部）、空泛、格式失败、分类不符、
  时段改写（timeGuard）、schema 失败、降级、日期改写
- 决策层：每条 advice 必须记录 `harness.version = todo-advice-v0.2`、合法 `verdict`、
  `unknowns` 与 `required_unknowns` 完全一致、阻断性缺口必须 `verdict=unknown`、
  unknown 必须有原因、非 unknown 且 Evidence 有天气事实时至少引用一条 `weather.*`、`fallback !== true`
- 披露层：`no_precip_prob` 的文案必须出现「缺少降水概率数据 / 无法判断降雨」；
  `no_hourly` / `no_slot_for_period` 必须出现「逐小时数据」；`verdictMustBeUnknown` 必须出现「无法判断」
- 澄清只允许固定歧义用例 #8「周末去露营」；其他用例被澄清即决策失败

`tools/date-gate.mjs` 同样按严格口径：32 条日期映射 + 语义全部通过之外，还必须 schemaOk、
degraded 为空、ok=true、无 fallback、harness 版本正确、verdict/unknowns/evidence 一致；
任一条不满足即该轮失败。

模型解码从 2026-12-26 起固定 `temperature: 0`（贪心）：结构化决策需要可复现，避免同一输入
在严格门禁下随机冒出新错误。

### 6.3 已跑结果

- 离线单测：App 15 files 共 **541 PASS / 0 FAIL**（含 harness 65 项）；syntax 156 files / 0 error；
  tools 其余测试全绿；`agent-loop` 19 PASS。
- 严格 20 条 × 3 轮真模型（qwen3.5-9b）：见 `docs/reports/contract-gate-harness-v0.2-r1-r3.md`
- 严格 32 条 × 3 轮日期专项：见 `docs/reports/date-gate-harness-v0.2-r1-r3.md`
- 基线、实现过程与真模型抽查见 `docs/reports/harness-v0.2.md`

## 7. 边界与后续

- schema 只保证形状，不保证判断全对；判断错误会被校验拦下并降级，decision 级指标（未支持风险次数）才可观测。
- 阈值（30%、30℃、10℃、5 级）是当前启发式，可按真实场景调整；调阈值要同步 prompt 与测试。
- 句式由模板生成，自然度有限；后续可在不改事实/schema 的前提下加模板变体。
- 旧 `advice.js` v0.1 的 `validateAdvice` 与 `timeGuard` 仅保留给历史单测，不再在建议主链路使用。
- 前端消费 `blocks` 的窄接口（issue #18 讨论中的）尚未落地；当前仍走 `content → rich.js`。
