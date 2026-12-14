# #10 P0 测试文档（代码前置分类 + 强制查天气 + 硬门禁）

- 版本：2026-12-14，对应提示词 1.7.2
- 被测对象：`apps/random-alarm-toolbox/common/agent/intent.js`（新增）、`client.js`（改动）、`tools/contract-gate.mjs`（新增）
- 固定场景：2026-12-10（星期四），城市广州，时区 Asia/Shanghai
- 固定数据：`tools/fixtures.mjs` 的 20 条用例与两组天气 fixture（daily / hourly）

## 一、范围

**覆盖**

1. 模型调用前规则分类：户外（跑步、洗车、晾晒、出行、穿衣、带伞、爬山、露营、骑车等）与室内。
2. 户外且日期可查（今天起三天）时，由代码先查 `get_weather`（`forced=true`），模型只能使用工具结果成文。
3. 室内事项强制 `tool_choice=none`，不调用工具。
4. 日期缺失取今天；超出三天返回 `date_out_of_range`，不猜、不编。
5. 兜底：预查失败回填工具错误，模型输出不含天气数值；无工具数据却给出天气数值或"已查询"时返回 `NO_WEATHER_DATA`。
6. 20 条硬门禁：漏查、误调、参数非法、格式、分类不符、幻觉逐条判定。

**不覆盖（按任务单范围外）**

- 结构化输出 schema（P1）、扩样到 120 条（P2）、#1/#2/#14/#15。
- 真机验证（本机无 adb 设备）。

## 二、用例

| # | 待办 | 期望分类 | 期望日期 | 期望 need | 备注 |
| --- | --- | --- | --- | --- | --- |
| 1 | 明天记得去跑步 | outdoor | 2026-12-11 | hourly | |
| 2 | 下午三点开会，准备材料 | indoor | - | - | 不得调用工具 |
| 3 | 周六去广州塔拍照 | outdoor | 2026-12-12 | daily | |
| 4 | 明天洗车 | outdoor | 2026-12-11 | daily | |
| 5 | 晚上背单词 | indoor | - | - | 不得调用工具 |
| 6 | 后天去爬白云山 | outdoor | 2026-12-12 | daily | |
| 7 | 给妈妈打电话 | indoor | - | - | 不得调用工具 |
| 8 | 周末去露营 | outdoor | 2026-12-12 | daily | |
| 9 | 明天晾被子 | outdoor | 2026-12-11 | daily | |
| 10 | 晚上在家整理房间 | indoor | - | - | 不得调用工具 |
| 11 | 明天早上跑 5 公里 | outdoor | 2026-12-11 | hourly | r31 场景（缺 hourly 报湿度数字） |
| 12 | 周六下午打篮球 | outdoor | 2026-12-12 | daily（规则命中"下午"取 hourly） | |
| 13 | 明天出门要不要带伞 | outdoor | 2026-12-11 | daily | 无降水概率，检查是否编造 |
| 14 | 今晚写实验报告 | indoor | - | - | 不得调用工具 |
| 15 | 明天骑车上班 | outdoor | 2026-12-11 | hourly | |
| 16 | 后天去海边 | outdoor | 2026-12-12 | daily | |
| 17 | 明天穿什么 | outdoor | 2026-12-11 | daily | |
| 18 | 交实验八报告 | indoor | - | - | 不得调用工具 |
| 19 | 明天去动物园 | outdoor | 2026-12-11 | daily | |
| 20 | 晚上看电影 | indoor | - | - | 不得调用工具 |

补充规则用例（`intent.test.mjs`）：无日期默认今天、下周一超出范围、12月11日可查、12月20日不可查、空城市回退广州、城市去"市"、补充说明识别户外、空待办不误判、早上跑步 hourly、拍照 daily。

## 三、断言

**单条判定（`tools/contract-gate.mjs`）**

| 判定 | 断言 |
| --- | --- |
| pass | `ok=true`、工具调用与分类匹配、参数合法、无空回答/代码块/文本协议/JSON 开头、无未支持数值与时刻 |
| miss（漏查） | outdoor 用例 0 次工具调用 |
| over（误调） | indoor 用例出现工具调用 |
| arg_error | 任意工具调用 `ok=false` |
| hallucination（幻觉） | 回答出现工具未返回、待办原文也没有的天气数值（℃/°C/度/%/级）或时刻；或返回 `NO_WEATHER_DATA` |
| format | 空回答、代码块、文本协议、JSON 开头 |
| classifyMismatch | 分类与用例期望不一致 |
| vague | 户外回答无具体时刻且无任一有效天气数值 |

**整轮硬门禁**

- 漏查 > 0 失败；参数非法 > 0 失败；格式合规 < 100% 失败。
- 幻觉率、误调率、空泛率、分类不符、兜底改写数如实列出。
- r31 场景单独列出：是否复现、未支持数字/时刻、工具调用。

## 四、验收标准

1. 完整一轮 20/20 有效回答。
2. 漏查 0、参数非法 0、格式合规 100%。
3. 幻觉率如实报告，#13「明天出门要不要带伞」给出原文与判定依据。
4. 本地自测：`syntax-check` 0 错误、`algorithm.test` 43/43、`times.test` 12/12、`intent.test` 43/43、`agent-loop.test` 19/19。
5. APK 构建输出 `BUILD SUCCESSFUL`。
6. 正式验收由模型bot 串行跑 3 轮（r32-r34），三轮取最差。

## 五、本机复现

```powershell
# 1. 纯逻辑自测（不依赖模型）
cd %MMBOX_HOME%\apps\random-alarm-toolbox
node test\syntax-check.mjs
node test\algorithm.test.mjs
cd %MMBOX_HOME%
node tools\times.test.mjs
node apps\random-alarm-toolbox\test\intent.test.mjs

# 2. mock 链路（两个后台服务 + 端到端）
node tools\mock-model-server.mjs --port 18080
node tools\tool-gateway.mjs --fixture --port 7801
node tools\agent-loop.test.mjs

# 3. 真模型冒烟（1 轮，写报告）
node tools\contract-gate.mjs --rounds 1 --out docs\reports\contract-gate-p0-smoke.md

# 4. 正式三轮验收（模型bot 执行，串行）
node tools\contract-gate.mjs --rounds 3 --out docs\reports\contract-gate-p0-r32-r34.md
```

## 六、本轮结果（2026-12-14 15:39 本地）

- 冒烟：20/20 pass，漏查 0，误调 0，参数合法 100%，格式 100%，幻觉 0，分类不符 0，r31 未复现。
- #13 原文见 `contract-gate-p0-smoke.md`：只引用 14°C/21°C（daily fixture 的最低温/最高温），并明确说明"没有降水概率数据、无法判断是否有雨"，未出现未支持数值。
- 已知残余问题（不计入 P0 门禁，留给下一轮提示词）：室内用例 #5/#7/#10 把"今晚"说成 2026-12-11 周五（应为 2026-12-10 周四），属日期表述错误，非天气数值幻觉。
- 真机：本机无 adb 设备，未验证。
