<!-- AUTO-GENERATED: 由 .github/workflows/update-readme.yml 生成，手改会被覆盖 -->

# 三猫工具箱 · MMBox

> 在 Android 手机上自用的一组小工具。闹钟只管响，待办只管问——
> 待办建议由**跑在电脑上的本地大模型**生成，手机只是客户端，文本不出局域网。

**版本** 1.2.0 · **Android** 1.1.2 · **契约** v1.5.0

---

## 功能

### 随机闹钟

- 在设定的时间窗口内随机挑一个时刻响铃，适合午睡
- 界面上不显示抽中的时刻，避免盯着倒计时睡不踏实
- 原生起铃 + 自动停止，到点由广播接收器唤醒，不依赖应用是否在前台

### 智能待办

- 记一条待办，模型结合当天天气给出可执行建议
- ReAct 循环在客户端：模型输出 `tool_calls`，应用执行并回填结果
- 天气由本机工具网关查询，Key 不放进手机
- 建议异步生成：先落库，生成完再显示，不阻塞录入

---

## 快速开始

**打包 APK**（需要 JDK 17+、Android SDK、Gradle 8.7、Node 22）

```bash
powershell -File apps/random-alarm-toolbox/packaging/build-apk.ps1
```

**跑待办服务**（电脑上先起模型服务，再起工具网关）

```bash
# 和风天气（中国 3–5 km，需要专属 API Host）
QWEATHER_KEY=xxx QWEATHER_HOST=xxxx.re.qweatherapi.com node tools/tool-gateway.mjs --port 7801

# 没有 Key 也能跑，用 Open-Meteo
node tools/tool-gateway.mjs --port 7801
```

手机端在「智能待办 → 设置」里填模型地址、工具网关地址、城市。

---

## 目录结构

```
apps/
apps/random-alarm-toolbox/
docs/
docs/reports/
docs/USER-API.md
tools/
tools/agent-loop.test.mjs
tools/contract-test.mjs
tools/env.local.example
tools/fixtures.mjs
tools/gen-readme.mjs
tools/kb-api.test.mjs
tools/kb-vector.test.mjs
tools/kb.mjs
tools/live-check.mjs
tools/mock-model-server.mjs
tools/README.md
tools/start-services.bat
tools/tcp-forward.mjs
tools/tool-gateway.mjs
tools/user-api.test.mjs
tools/user-store.mjs
CHANGELOG.md
contract.md
package.json
README.md
智能待办_模型选型与接口要求.md
```

---

## 工具与服务

- `agent-loop.test.mjs` — ReAct 循环端到端测试
- `contract-test.mjs` — 20 条用例的契约验收，输出报告
- `fixtures.mjs` — 验收用例与天气数据
- `gen-readme.mjs` — 本文件的生成脚本
- `kb-api.test.mjs` — 知识库接口测试（15 项）
- `kb-vector.test.mjs` — 向量检索链路测试（6 项）
- `kb.mjs` — 文档切片与检索（向量 / 关键词双路）
- `live-check.mjs` — 真模型 + 真数据的单条抽查
- `mock-model-server.mjs` — OpenAI 兼容的假模型，用于离线开发
- `start-services.bat` — 一键启动网关 + 端口转发
- `tcp-forward.mjs` — LM Studio 只绑回环时的端口转发
- `tool-gateway.mjs` — 天气工具网关 + 用户/知识库接口（7801）
- `user-api.test.mjs` — 用户接口测试（19 项）
- `user-store.mjs` — 用户库（SQLite）：账号、会话、地点词典

---

## 文档

- [docs/USER-API.md](docs/USER-API.md)
- [contract.md](contract.md) — 模型接入契约（接口、提示词、验收标准）
- [CHANGELOG.md](CHANGELOG.md) — 版本历史

---

## 版本与更新

当前版本 **1.2.0**。

### 1.2.0（2026-12-10）

#### 新增

- **用户库**：SQLite 存储账号，`scrypt` 派生密码 + 每用户随机盐，Bearer 会话 30 天过期
- **地点词典（L1）**：`alias` / `meaning`，同一用户的同名地点是更新而非新增
- **知识库（L2）**：文档切片（300 字 / 50 重叠）、向量与关键词双路检索、按 `user_id` 隔离
- `docs/USER-API.md`：接口、表结构、安全说明
- 测试：`user-api.test.mjs`（19 项）、`kb-api.test.mjs`（15 项）、`kb-vector.test.mjs`（6 项）

#### 变更

- 工具网关新增 `/api/*` 用户接口，与天气工具共用 7801 端口
- 数据落盘到 `data/users.db`（已加入 .gitignore）

#### 说明

- 原设想"每个用户建一张地点表"改为单表 + `user_id`，避免表数量随用户数增长

完整的版本历史见 [CHANGELOG.md](CHANGELOG.md)。每次 push 到 `main`，
本文件会由 GitHub Actions 依据仓库实际内容重新生成。

---

## 说明

- `.workbuddy/` 是个人工作笔记，不随仓库发布
- 密钥只放在本机 `tools/env.local`（已被 .gitignore 排除），不进仓库
- 天气数据源可切换：和风 → Open-Meteo → 高德 → 内置 fixture；
  `coverage` / `missing` 会如实告诉模型这次拿到了什么
