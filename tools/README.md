# tools/ · 契约验收脚手架

配套文档：`../contract.md`（当前 v1.8.2；涉及「一句话待办解析」时另见 `schemas/todo-parse-v0.1.json`）。

本目录除模型契约验收外，也包含天气工具网关、用户与知识库 API、解析脚手架和离线测试；仓库根目录 `README.md`、`docs/DEVELOPMENT.md` 是当前入口，具体参数以脚本实现为准。

| 文件 | 作用 |
| --- | --- |
| `fixtures.mjs` | 20 条待办 + 两组天气 fixture（默认组 / 逐小时组） |
| `mock-model-server.mjs` | OpenAI 兼容的假模型，用于自测链路和对照返回格式 |
| `contract-test.mjs` | 打真实模型服务，算六项指标，出报告 |
| `tool-gateway.mjs` | 工具网关：校验参数、调高德/和风、规范化输出、缓存 |
| `agent-loop.test.mjs` | ReAct 循环端到端测试（Mock + 网关） |
| `live-check.mjs` | 真模型 + 真数据抽查一条待办 |

---

## 一、模型侧怎么验

模型服务跑起来（LM Studio / Ollama），确认 `GET /v1/models` 能返回模型名，然后：

```bash
node tools/contract-test.mjs --base http://192.168.1.10:1234 --model qwen3.5-9b
```

输出：

- 终端：逐条判定 + 汇总表
- 报告：`docs/reports/contract-<日期>.md`

退出码：`0` 通过，`1` 不通过，`2` 执行异常。CI 里直接用退出码即可。

报告里每条失败用例都会附带模型原文，方便定位是"没调工具"还是"编了数字"。

---

## 二、没有模型时怎么开发

```bash
node tools/mock-model-server.mjs --port 18080
node tools/contract-test.mjs --base http://127.0.0.1:18080
```

Mock 会按关键词判断是否需要天气、把"明天/后天/周六/周末"换算成绝对日期，并按 fixture 编出合规回答。

### 故意制造缺陷，验证脚手架本身

```bash
MOCK_BEHAVIOR=no-tool      node tools/mock-model-server.mjs --port 18081   # 一条都不调工具
MOCK_BEHAVIOR=hallucinate  node tools/mock-model-server.mjs --port 18082   # 编造降水概率
MOCK_BEHAVIOR=vague        node tools/mock-model-server.mjs --port 18083   # 只说"天气不错"
```

对应跑一遍，应该分别看到漏查率 100%、幻觉率 65%、空泛率 100% —— 这说明判定逻辑是活的，不是永远返回通过。

---

## 三、判定口径

| 指标 | 口径 |
| --- | --- |
| 漏查率 | 需查天气的用例中，一次工具都没调 |
| 误调率 | 不需查天气的用例中，调了工具 |
| 幻觉率 | 回答里出现 fixture 没有的天气数值（时间、待办自带的数字不计） |
| 空泛率 | 需查天气的用例中，既无 `HH:MM` 时段、也没引用任何 fixture 数值 |
| 参数合法率 | 工具调用里 city/date/need 全部合法的比例 |
| 格式合规率 | 没有代码块、没有 `[get_weather(...)]` 文本协议、不以 JSON 开头 |

单条判定优先级：`error > miss > over > tool_error > hallucination > vague > format > pass`。

`tool_error` 指调了工具但参数全被网关拒绝——不计入漏查，但单独标红，避免"调了就算对"。

---

## 四、工具网关

```bash
# 和风（国内最准，需要专属 Host）
QWEATHER_KEY=你的Key QWEATHER_HOST=xxxx.re.qweatherapi.com node tools/tool-gateway.mjs --port 7801

# 高德（只有当天概况，没有逐小时）
AMAP_KEY=你的高德Web服务Key node tools/tool-gateway.mjs --port 7801

# 没 Key：固定数据，先把 App 跑通
node tools/tool-gateway.mjs --fixture --port 7801

# 自检（起服务、打 5 次、打印、退出）
node tools/tool-gateway.mjs --fixture --selftest
```

| 环境变量 | 说明 |
| --- | --- |
| `AMAP_KEY` | 高德 Web 服务 Key（不是 JS API 的 Key） |
| `QWEATHER_KEY` | 可选。有它时优先用和风（逐小时 + 降水概率，中国 3–5 km） |
| `QWEATHER_HOST` | 和风新账号的专属 API Host，形如 `xxxxxx.re.qweatherapi.com`；不填会 403 Invalid Host |
| `WEATHER_PROVIDER` | `auto`（默认）/ `qweather` / `openmeteo` / `amap` / `fixture` |
| `OPEN_METEO=0` | 关掉 Open-Meteo 兜底 |
| `FIXTURE=1` | 强制走固定数据 |

接口：`POST /tools/get_weather`，`GET /health`。所有业务错误都返回 HTTP 200 +
`{"ok":false,"error":{...}}`，因为这份 JSON 要原样喂给模型；只有请求体不是合法 JSON 才返回 400。

**数据源与能力边界**

| 源 | Key | 逐小时 | 降水概率 | 中国分辨率 |
| --- | --- | --- | --- | --- |
| 和风 QWeather | 需要 | 24/72h | 有 | 3–5 km |
| Open-Meteo | **不需要** | 有 | 有 | 11–15 km |
| 高德 | 需要（实名） | 无 | 无 | 未公开，每天更新 3 次 |

默认 `auto`：有和风 Key 用和风，否则用 Open-Meteo（免注册），再否则高德，最后 fixture。
`coverage` / `missing` 会如实反映这次到底拿到了什么——模型只被允许引用 `coverage` 里的维度。

---

## 五、ReAct 循环测试

```bash
# 两个服务都要起着
node tools/mock-model-server.mjs --port 18080
node tools/tool-gateway.mjs --fixture --port 7801
node tools/agent-loop.test.mjs
```

覆盖 13 项：轮数、工具参数、日期换算、室内待办不调工具、网关挂掉时的错误回填、
模型不可达时的错误码。全过才算循环实现正确。

---

## 五之二、真数据抽查

```bash
# 网关和模型都起着
node tools/live-check.mjs --todo "明天记得去跑步"
```

打印工具调用参数、模型回答，以及回答里引用的温度列表，方便人工核对有没有编。
比跑满 20 条快，改完 prompt 先用它看一眼。

## 六、改契约时注意

- `fixtures.mjs` 的用例改了就同步改 `contract.md` 附录 D，否则报告和文档对不上。
- `prompt.js` 在 App 里，是唯一真源；脚手架直接 import，不要另写一份。
- 固定日期 `2026-12-10` 是场景锚点，改了要重算所有"周几"的期望日期。
