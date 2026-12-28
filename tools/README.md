# tools/ · 模型侧验收脚手架

> **2026-12-28 架构调整**：业务后端（账号、词典、知识库、待办、统计、建议、一句话解析）已迁移到
> `backend/` 的 Java Servlet 实现，数据库与建表脚本在 `database/`，天气/附近场所工具网关在
> `backend/tool-gateway/`。本目录**不再包含** Node 业务网关、用户库、知识库、解析服务、旧测试或建表脚本。

本目录保留的是**模型侧 harness 验收脚本**（针对未迁移的移动 App `common/agent/` JS harness 与
模型输出契约）。移动 App 仍使用自己的 JS harness；PC Web 与 Java 后端使用 Java 版建议/解析实现。
脚本需要的天气工具由 `backend/tool-gateway/` 提供（`/tools/get_weather`）。

| 文件 | 作用 |
| --- | --- |
| `fixtures.mjs` | 待办/天气 fixture 数据 |
| `mock-model-server.mjs` | OpenAI 兼容的假模型，用于离线自测 |
| `contract-test.mjs` | 打真实模型服务，算六项指标，出报告（旧版自由文本契约） |
| `contract-gate.mjs` | 20 条硬门禁（模型侧 harness v0.2） |
| `date-gate.mjs` | 日期专项 32 条 |
| `agent-loop.test.mjs` | ReAct 循环端到端测试（Mock + 工具网关） |
| `live-check.mjs` | 真模型 + 真数据抽查一条待办 |
| `times.test.mjs` | 时刻兜底 12 项 |
| `schemas/todo-parse-v0.1.json` | 一句话待办解析响应 schema（契约副本） |
| `gen-readme.mjs` | CI 用：更新根 README 的「最近更新」区块（不重写正文） |

## 前置服务

```powershell
# 天气/附近场所工具网关（fixture 模式便于离线验收）
node backend/tool-gateway/tool-gateway.mjs --port 7801 --fixture

# 真实模型（LM Studio）按需启动
# 假模型（无模型时）
node tools/mock-model-server.mjs --port 18080
```

## 常用命令

```powershell
# 真模型验收（需要 1234 上的模型与 7801 工具网关）
node tools/contract-test.mjs --base http://127.0.0.1:1234 --model qwen3.5-9b
node tools/contract-gate.mjs --rounds 3 --out docs/reports/contract-gate-java-next.md
node tools/date-gate.mjs --rounds 3 --out docs/reports/date-gate-java-next.md
node tools/live-check.mjs --todo "明天记得去跑步"

# 离线链路
node tools/agent-loop.test.mjs
node tools/times.test.mjs
```

这些脚本验证的是**移动 App 的 JS harness 与模型契约**；Java 后端的建议/解析实现验证请直接调用
`/sanmao/api/todos/{id}/advice` 与 `/sanmao/api/parse`，说明见 [backend/README.md](../backend/README.md)。
