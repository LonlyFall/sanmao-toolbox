# 三猫工具箱 · MMBox

三猫工具箱是一个面向 Android 的 uni-app 工具集合（随机闹钟 + 智能待办），并配套一套本地大模型、天气工具、
用户库和知识库。**2026-12-28 起业务后端改为 Java Servlet**：账号、地点词典、知识库、待办、统计、建议生成、
一句话建单、连接设置全部由 `backend/` 的 Java 后端处理；PC Web 是轻前端；移动 App 保持在
`apps/random-alarm-toolbox` 不变。

- **随机闹钟**：在指定时间窗口内按可配置策略随机定时响铃，界面不直接显示抽中的时刻。
- **智能待办**：结合本地 OpenAI 兼容大模型与天气数据生成可执行建议；待办、建议、统计保存在后端 SQLite；模型与密钥不离开局域网。
- **用户与知识库**：SQLite 保存账号、会话、地点词典、待办和用户隔离的文档切片；知识库支持**向量检索 + 关键词回退**（embedding 模型默认 `text-embedding-nomic-embed-text-v1.5`）。
- **架构**：Java Servlet 6.1（Tomcat 11）负责全部业务数据/逻辑；Node 只保留天气/附近场所工具网关，并把移动端旧业务路径透明转发给 Java。

> 版本号与更新记录见 [CHANGELOG.md](CHANGELOG.md)。

## 架构与目录

```text
sanmao-toolbox/
├── backend/                       Java Servlet 业务后端（Maven WAR 工程）
│   ├── src/main/java/...          账号/词典/知识库/待办/统计/建议/解析/设置/工具代理
│   ├── pom.xml                    WAR 打包，静态资源源目录指向 frontend/pc-web
│   ├── run.ps1                    一键打包 + 部署 WAR + 起工具网关 + 起 Tomcat
│   ├── README.md                  后端构建/接口/配置说明
│   └── tool-gateway/              Node 纯工具服务：天气 + 附近场所（/tools/*、/health）
├── frontend/
│   └── pc-web/                    PC Web 轻前端（只调用 Java 后端 API）
├── database/
│   ├── schema.sql                 建表脚本（含 todos、app_settings）
│   └── users.db                   本地数据库（已 gitignore）
├── apps/random-alarm-toolbox/     移动 App（uni-app 源码，未迁移）
├── tools/                         模型侧 harness 验收脚手架（Mock/契约脚本，不是业务后端）
├── docs/                          接口与开发文档、验收报告
├── contract.md                    智能待办模型接入契约
└── CHANGELOG.md                   版本更新记录
```

### 数据流

```text
PC 浏览器 ──/sanmao/api/*──▶ Java Servlet（Tomcat 11）──▶ SQLite database/users.db
                                  │
                                  ├─ 建议/解析 ──▶ LM Studio（OpenAI 兼容，1234）
                                  └─ 天气/附近场所 ──▶ Node 工具网关 backend/tool-gateway（7801）
移动 App ──/api/*、/v1/todo/parse──▶ 工具网关 7801 ──透明转发──▶ Java Servlet
         └─/tools/*、/health─────▶ 工具网关 7801（本地执行）
```

## 快速开始

### 环境要求

- 后端：JDK 21、Maven 3.9+、Tomcat 11（Servlet 6.1）
- 工具网关 / 前端构建：Node.js 22+
- 本地模型：LM Studio 或其他 OpenAI `/v1/chat/completions` 兼容服务（默认 `127.0.0.1:1234`，模型 `qwen3.5-9b`）
- 移动 App：HBuilderX；APK 打包另需 Android SDK、Gradle 8.7+

### 启动后端与 PC Web

1. 启动模型服务（例如打开 LM Studio，开启本地服务器 1234，并加载对话模型 `qwen3.5-9b`、向量模型 `text-embedding-nomic-embed-text-v1.5`；向量模型未加载时知识库自动回退关键词检索）：

```powershell
lms server start --port 1234
lms load qwen3.5-9b --identifier qwen3.5-9b -y
lms load text-embedding-nomic-embed-text-v1.5 --identifier text-embedding-nomic-embed-text-v1.5 -y
```
2. 按需配置工具网关密钥：复制 `backend/tool-gateway/env.local.example` 为 `env.local` 并填入
   `QWEATHER_KEY` / `AMAP_KEY` 等（可选；无 Key 时天气走免注册的 Open-Meteo）。
3. 在仓库根目录运行：

```powershell
powershell -ExecutionPolicy Bypass -File backend\run.ps1
```

脚本会 `mvn clean package`、把 `backend/target/sanmao.war` 复制到 Tomcat `webapps/`、在 7801 尚未监听时启动工具网关，
再设置后端环境变量并启动 Tomcat（详见 [backend/README.md](backend/README.md)）。
4. 打开 PC Web：<http://127.0.0.1:8080/sanmao/>，到「连接与账号」登录或注册，点「保存并自检」检查模型与工具网关。
5. 健康检查：<http://127.0.0.1:8080/sanmao/health>。

也可以手动启动工具网关：

```powershell
node backend/tool-gateway/tool-gateway.mjs --port 7801
node backend/tool-gateway/tool-gateway.mjs --port 7801 --fixture   # 固定数据调试
```

### 移动 App

1. 使用 HBuilderX 打开 `apps/random-alarm-toolbox`，按需重新获取 `appid`，运行到标准 App 基座。
2. 在 App 的「智能待办 → 设置」中填写：
   - 模型地址：例如 `http://<电脑局域网IP>:1234`（若只监听本机，需要自行做端口转发，见下）
   - 工具网关地址：例如 `http://<电脑局域网IP>:7801`（登录/词典/知识库/解析会经 7801 透明转发到 Java 后端）
   - 城市：例如 `广州`
3. 也可把网关地址指向 `http://<电脑局域网IP>:8080/sanmao`（Java 后端本身提供 `/api/*`、`/v1/todo/parse`、`/tools/get_weather`）。

打包 APK：

```powershell
powershell -File apps/random-alarm-toolbox/packaging/build-apk.ps1
```

产物默认输出到 `apps/random-alarm-toolbox/dist/`。详细说明见 [应用 README](apps/random-alarm-toolbox/README.md)。

## 数据与安全

- 数据库：`database/users.db`（`database/*.db*` 已 gitignore），建表脚本：[database/schema.sql](database/schema.sql)。
- 后端中的业务数据按 `user_id` 隔离；密码为 scrypt（与旧 Node 账号兼容），会话只保存 token 的 SHA-256。
- 密钥只在 `backend/tool-gateway/env.local`（已 gitignore）；前端不保存任何 API Key。
- PC Web 的 `localStorage` 只缓存登录 token 与用户信息；移动 App 仍保留其本地待办与缓存（本次未迁移移动端）。
- 历史 Node 网关、用户库、知识库、解析服务及旧建表脚本已移除；旧 PC 静态服务与 1235 转发也不再需要。

## 后端接口概览

Java 后端上下文为 `/sanmao`，例如 `POST http://127.0.0.1:8080/sanmao/api/login`：

| 模块 | 接口 |
| --- | --- |
| 账号 | `POST /api/register`、`POST /api/login`、`POST /api/logout`、`GET /api/me` |
| 地点词典 | `GET /api/lexicon`、`POST /api/lexicon/entries`、`PUT /api/lexicon/entries/{id}`、`DELETE /api/lexicon/entries/{id}`；旧 `/api/aliases` 兼容 |
| 知识库 | `GET/POST /api/kb/documents`、`POST /api/kb/search`、`DELETE /api/kb/documents/{id}`；上传生成向量、检索用余弦，失败回退关键词 |
| 待办 | `GET/POST /api/todos`、`GET/PUT/DELETE /api/todos/{id}`、`POST /api/todos/{id}/toggle`、`POST /api/todos/{id}/advice`、`POST/DELETE /api/todos/demo` |
| 统计 | `GET /api/stats` |
| 一句话建单 | `POST /api/parse`；移动兼容 `POST /v1/todo/parse` |
| 设置/自检 | `GET/PUT /api/settings`、`POST /api/self-check` |
| 工具代理 | `POST /tools/get_weather`、`GET /api/location/nearby` |
| 健康检查 | `GET /health`、`GET /api/health` |

完整接口、字段与错误码见 [backend/README.md](backend/README.md) 与 [docs/USER-API.md](docs/USER-API.md)。

## 验收与测试

- Java 后端 HTTP 联调（账号、待办、建议、统计、解析、词典、知识库、设置、示例数据）已通过。
- 知识库向量检索专项已通过（真实 embedding 模型 768 维）：1/3/40 段文档向量化、语义命中、`embedModel` 关闭与 embedding 服务不可达时回退关键词、跨用户隔离、7801 代理向量检索。
- Puppeteer 真实浏览器 E2E（PC Web）已通过：加载、设置自检、登录、待办新建/建议/换一条/完成/删除、一句话建单、
  统计、刷新持久化、词典 CRUD、知识库上传/检索/删除、退出登录；控制台错误与异常 HTTP 响应均为 0。
- 移动端旧配置（7801 网关）兼容测试已通过：登录、`/api/me`、词典、知识库、解析、天气、附近场所鉴权。
- 移动 App 自身的 JS harness 与模型契约验收脚本仍在 `tools/`：

```bash
node tools/times.test.mjs
node tools/agent-loop.test.mjs                # 需要 18080 Mock 模型 + 7801 fixture 工具网关
node tools/contract-test.mjs --base http://127.0.0.1:1234 --model qwen3.5-9b
node tools/contract-gate.mjs --rounds 3       # 20 条硬门禁（harness v0.2）
node tools/date-gate.mjs --rounds 3           # 日期专项 32 条
```

App 算法与语法测试（App 目录内，纯 JS/算法，不依赖后端）：

```bash
node apps/random-alarm-toolbox/test/algorithm.test.mjs
node apps/random-alarm-toolbox/test/syntax-check.mjs
```

## 相关文档

- [后端说明（构建 / 接口 / 配置 / 兼容）](backend/README.md)
- [架构与目录详情](docs/ARCHITECTURE.md)
- [PC Web 说明](frontend/pc-web/README.md)
- [工具网关说明](backend/tool-gateway/README.md)
- [开发手册（构建 / 测试 / 发版）](docs/DEVELOPMENT.md)
- [用户与知识库 API](docs/USER-API.md)
- [应用开发与 Android 权限说明](apps/random-alarm-toolbox/README.md)
- [模型侧 harness v0.2（Evidence / 决策 / 校验 / 渲染）](docs/HARNESS.md)
- [智能待办接入契约](contract.md)
- [tools 验收脚手架](tools/README.md)
- [更新日志](CHANGELOG.md)

---

<!-- auto:begin 由 .github/workflows/update-readme.yml 生成，改动会在下次 push 时被覆盖 -->
## 最近更新

当前版本 **1.6.2**（Android 1.2.5 · 契约 v1.8.2）。

### 1.2.2（2026-12-14）

#### 变更（无行为变化）

- `common/agent/` 按职责拆分：`llm/`（提示词、循环、兜底）、`parse/`（日期、意图、一句话接口）、`api/`（用户、词库、知识库）
- `http.js` / `connectivity.js` 留在 `agent/` 作为共享底层；依赖方向 `llm → parse`、`api → http`
- 同步更新 App、`tools/`、文档中的导入路径；历史验收报告保持原样（不回改）

完整历史见 [CHANGELOG.md](CHANGELOG.md)。

<!-- auto:end -->
