# 架构与目录说明

> 更新：2026-12-28。对应 Java Servlet 后端重构 + 知识库向量检索补齐。
> 本文是当前仓库架构与目录的单一说明；历史验收报告见 `docs/reports/`（不回改历史）。

## 一、总览

```text
                          ┌─────────────────────────────────────────────┐
                          │  PC 浏览器 (frontend/pc-web)                 │
                          │  只做页面/交互；不持有业务 store/harness      │
                          └──────────────────┬──────────────────────────┘
                                             │ 同源 /sanmao/api/*  (/sanmao/ 静态文件)
                                             ▼
┌──────────────────────────────────────────────────────────────────────────────┐
│ Tomcat 11  http://127.0.0.1:8080/sanmao           Java Servlet 6.1 业务后端   │
│ backend/src/main/java/com/sanmao/backend/                                     │
│  账号 / 词典 / 知识库(向量+关键词) / 待办 / 统计 / 建议 / 解析 / 设置 / 自检   │
│  工具代理：/tools/get_weather、/api/location/nearby                           │
└───────┬───────────────────────────────┬──────────────────────────────────────┘
        │ SQLite JDBC (WAL, FK ON)      │ HTTP
        ▼                               ├──▶ LM Studio 1234  /v1/chat/completions（建议/解析）
 database/users.db                      ├──▶ LM Studio 1234  /v1/embeddings（知识库向量）
 database/schema.sql                    └──▶ Node 工具网关 7801  /tools/get_weather、/tools/location/nearby
                                                │
┌───────────────────────────────────────────────▼──────────────────────────────┐
│ backend/tool-gateway/  Node 22 只做工具与透明转发                              │
│  - 本地执行：POST /tools/get_weather、GET /tools/location/nearby、GET /health  │
│  - 透明转发：/api/* 与 /v1/todo/parse → Java 后端（兼容未改动的移动 App）       │
│  - 不读写任何业务数据库，不含业务逻辑                                          │
└───────────────────────────────────────────────▲──────────────────────────────┘
                                                │ 旧配置 gatewayBase=:7801
┌───────────────────────────────────────────────┴──────────────────────────────┐
│ 移动 App  apps/random-alarm-toolbox（未迁移，运行源码未改）                    │
│  - 账号/词典/知识库/一句话解析：经 7801 → Java 后端                            │
│  - 天气/附近场所/连通性探测：7801 本地工具                                       │
│  - 待办列表/建议：仍用 App 自身本地 store + common/agent JS harness（本次范围） │
│  - 模型：直连电脑 1234                                                        │
└──────────────────────────────────────────────────────────────────────────────┘
```

## 二、目录详情

### 根目录

```text
sanmao-toolbox/
├── backend/                    Java Servlet 业务后端 + Node 工具网关
├── frontend/
│   └── pc-web/                  PC Web 轻前端（打进 WAR）
├── database/
│   ├── schema.sql              建表脚本（9 张表）
│   └── users.db                本地 SQLite（gitignore，不入库）
├── apps/
│   └── random-alarm-toolbox/    移动 App（uni-app，保留未迁移）
├── tools/                      仅模型侧 harness 验收脚手架（非业务后端）
├── docs/
│   ├── ARCHITECTURE.md         本文
│   ├── DEVELOPMENT.md          开发/构建手册
│   ├── USER-API.md             用户/词典/知识库/待办 API 文档
│   ├── HARNESS.md              模型侧 harness 说明
│   ├── EXPERIMENT.md           模型侧实验要求
│   └── reports/                历史验收报告（只读归档）
├── contract.md                 模型接入契约
├── CHANGELOG.md
├── README.md
├── package.json                仅 readme 生成脚本；不是 Node 服务依赖
└── .github/workflows/          README 自动更新工作流
```

### backend/

```text
backend/
├── pom.xml                     Maven WAR（Java 21 / finalName=sanmao）/ warSourceDirectory=../frontend/pc-web
├── run.ps1                     一键：mvn clean package → 部署 sanmao.war → 按需起工具网关 → 起 Tomcat
├── README.md                   构建、配置、接口、移动兼容、验证说明
├── tool-gateway/               Node 22 工具服务（不是业务后端）
│   ├── tool-gateway.mjs         天气/附近场所/health + /api/*、/v1/todo/parse 透明转发
│   ├── fixtures.mjs             工具 fixture 数据
│   ├── README.md
│   ├── env.local.example        密钥/转发目标示例
│   └── env.local                本地密钥（gitignore）
├── target/                     Maven 构建产物（gitignore）
└── src/main/java/com/sanmao/backend/  25 个 Java 源文件
    ├── 启动与公共层：App.java、AppConfig.java、AppContextListener.java、Db.java、
    │                 Json.java、HttpJson.java、ApiException.java、SecurityUtil.java、
    │                 BaseServlet.java、CorsFilter.java、HealthServlet.java
    ├── 账号：AuthService.java、AuthServlet.java（scrypt 兼容旧库、Bearer 会话）
    ├── 词典：LexiconService.java、LexiconServlet.java（快照版本/乐观锁、aliases 兼容）
    ├── 知识库：KbService.java、KbServlet.java（切片、embedding、Float32 BLOB、余弦+关键词）
    ├── 待办：TodoService.java、TodoServlet.java（CRUD/toggle/demo/stats/parse 路由）
    ├── 建议：AdviceService.java（证据→模型决策→校验→确定性渲染；天气来自工具网关）
    ├── 解析：ParseService.java（模型优先 + 规则兜底，todo-parse-v0.1）
    ├── 设置/自检：SettingsService.java、SettingsServlet.java、ConnectivityService.java
    └── 工具代理：ToolProxyServlet.java（/tools/get_weather、/api/location/nearby、/v1/todo/parse）
```

### frontend/pc-web/

```text
frontend/pc-web/
├── app.js       1611 行，API 客户端 + 页面渲染：fetch('/sanmao/api/...')
├── index.html   页面骨架（只引 app.js + styles.css）
├── styles.css   样式
└── README.md    启动与数据说明
```

约束：不 import `common/store`、`common/agent`、harness、统计、解析等 JS 业务模块；业务数据只从 Java API 读取/写入。
`localStorage` 只保存登录态（`mmbox_pc_token_v1` / `mmbox_pc_user_v1`）。

### database/

```text
database/
├── schema.sql   建表（IF NOT EXISTS）：
│                 users、sessions、place_alias、kb_doc、kb_chunk、lexicon_state、
│                 lexicon_entry、todos、app_settings；PRAGMA WAL + foreign_keys=ON
└── users.db     运行时 SQLite（已 gitignore；由 Tomcat 使用 WAL）
```

`kb_chunk.embedding` 存 Float32 小端 BLOB（当前 embedding 模型 768 维 → 每条 3072 字节）；
无向量时为 NULL，检索回退关键词。

### tools/（只保留模型侧验收，不是业务后端）

```text
tools/
├── README.md              说明这里只保留移动 App JS harness / 模型契约验收
├── contract-test.mjs      旧版自由文本契约验收（真模型）
├── contract-gate.mjs      20 条硬门禁（harness v0.2）
├── date-gate.mjs          日期专项 32 条
├── mock-model-server.mjs  OpenAI 兼容假模型（离线自测）
├── fixtures.mjs           验收 fixture
├── agent-loop.test.mjs    ReAct 循环测试（Mock + 7801 工具网关）
├── live-check.mjs         真模型 + 真数据抽查
├── times.test.mjs         时刻兜底 12 项
├── gen-readme.mjs         CI 更新 README 的「最近更新」区块
└── schemas/todo-parse-v0.1.json   解析响应 schema 副本
```

旧的 `tools/tool-gateway.mjs`、`user-store.mjs`、`kb.mjs`、`todo-parse*.mjs`、旧测试、旧 `schema.sql`、
`init-db.mjs`、`serve-pc-web.mjs`、`tcp-forward.mjs`、`start-services.bat` 均已移除。

### apps/random-alarm-toolbox/

移动 App 保留原位：`pages/`（alarm、todo、auth、lexicon、kb、permissions 等）、
`common/`（`agent/` JS harness、`store/` 本地存储、`analytics/`、`core/`、`native/`、`location/`）、
`packaging/`（H5/Android 打包壳）、`test/`（纯 JS 算法/语法测试）。运行源码未改。
本次仅移除了 3 个会拉起已删除旧 Node 网关的联调测试（`test/user-api.test.mjs`、`kb.test.mjs`、`lexicon.test.mjs`）。

## 三、职责边界（架构复核）

| 检查项 | 结论 |
| --- | --- |
| Node 是否处理业务数据 | 否。`tool-gateway.mjs` 不 import SQLite/user-store/kb/todo-parse，不打开 `users.db`；只做天气/附近场所 + HTTP 透明转发 |
| Java 是否覆盖全部业务接口 | 是。账号、词典、知识库、待办 CRUD/完成/示例/统计、建议、解析、设置/自检、工具代理、健康检查 |
| 数据库是否统一 | 是。唯一运行时数据库 `database/users.db`；建表脚本 `database/schema.sql`；旧 `data/users.db` 已迁移/移除 |
| 旧 Node 业务代码是否残留 | 否。已从运行路径和仓库移除（历史提交仍在 git 历史） |
| PC Web 是否仍含业务逻辑 | 否。`frontend/pc-web/app.js` 只调用 `/sanmao/api/*` 并渲染；不再引用前端 store/harness/统计/解析 |
| PC Web 如何部署 | Maven WAR 直接打包 `../frontend/pc-web`；无独立静态服务器；`README.md` 不随 WAR 暴露 |
| 移动 App 兼容 | 是。旧 `gatewayBase=http://<电脑>:7801` 仍工作：`/api/*`、`/v1/todo/parse` 由工具网关透明转给 Java；`/tools/*`、`/health` 本地处理 |
| 移动 App 业务数据是否全部走了 Java | 部分：账号/词典/知识库/解析走 Java；待办列表与建议仍由 App 自身本地 store + JS harness 处理（因为移动 App 按要求未迁移，仅 PC Web 迁到新架构） |
| 向量检索 | 已实现：上传时按批（32 段/批）调用 `/v1/embeddings`，存 Float32 BLOB；检索用余弦相似度；模型不可用/片段无向量时按片段回退关键词 |
| 向量配置 | `app_settings` 的 `embedBase`（留空沿用 `modelBase`）、`embedModel`（默认 `text-embedding-nomic-embed-text-v1.5`；留空关闭向量）；可用 `MMBOX_EMBED_BASE` / `MMBOX_EMBED_MODEL`（兼容旧 `EMBED_BASE` / `EMBED_MODEL`）作为初始默认值 |
| 一句话解析稳定性 | `ParseService` 主解析（模型优先、规则兜底、词典辅助）；模糊时段自动取默认提醒时间（中午=12:00、上午=09:00、晚上=20:00 等）并直接 `create`；只有日期默认 09:00，只有钟点取最近未来日期；`stabilizeTime` 在模型/规则两条路径后统一兜底，不反复追问；动作短语不再误判为地点 |
| 一句话解析/建议与知识库 | 明确隔离：知识库向量检索只服务 `/api/kb/*` 知识库页面，待办解析与建议不读取知识库、不追加“知识库推荐”文案（低精度候选不进入主流程） |
| 外部依赖失败时 | 建议生成：模型/天气失败按契约降级并写错误码；解析：模型失败规则兜底；知识库向量：失败回退关键词且上传不失败 |

**运行中的端口（本机）**

| 端口 | 服务 |
| --- | --- |
| 1234 | LM Studio（需加载 `qwen3.5-9b` 与 `text-embedding-nomic-embed-text-v1.5`） |
| 7801 | Node 工具网关（天气/附近场所 + 移动端业务路径转发） |
| 8080 | Tomcat 11 / Java 后端 / PC Web（`/sanmao`） |

## 四、接口地图（Java 后端，上下文 `/sanmao`）

| 模块 | 接口 |
| --- | --- |
| 账号 | `POST /api/register`、`POST /api/login`、`POST /api/logout`、`GET /api/me` |
| 地点词典 | `GET /api/lexicon`、`POST /api/lexicon/entries`、`PUT|POST /api/lexicon/entries/{id}`、`DELETE /api/lexicon/entries/{id}?base_version=`；旧 `/api/aliases` 兼容 |
| 知识库 | `GET/POST /api/kb/documents`、`POST /api/kb/search`、`DELETE /api/kb/documents/{id}` |
| 待办 | `GET/POST /api/todos`、`GET/PUT/DELETE /api/todos/{id}`、`POST /api/todos/{id}/toggle`、`POST /api/todos/{id}/advice`、`POST/DELETE /api/todos/demo` |
| 统计 | `GET /api/stats` |
| 解析 | `POST /api/parse`（PC，body `{inputText}`）；`POST /v1/todo/parse`（移动兼容） |
| 设置/自检 | `GET/PUT /api/settings`、`POST /api/self-check` |
| 工具代理 | `POST /tools/get_weather`、`GET /api/location/nearby` |
| 健康检查 | `GET /health`、`GET /api/health` |

移动端旧路径：`http://<电脑>:7801` 的 `/api/*` 与 `/v1/todo/parse` 由 Node 工具网关原样转发到
`http://127.0.0.1:8080/sanmao`（可用 `MMBOX_BACKEND_BASE` 改目标）。

## 五、启动与配置摘要

```powershell
# 1) 模型：LM Studio 加载对话模型与向量模型（本机 CLI 示例）
lms server start --port 1234
lms load qwen3.5-9b --identifier qwen3.5-9b -y
lms load text-embedding-nomic-embed-text-v1.5 --identifier text-embedding-nomic-embed-text-v1.5 -y

# 2) 业务后端 + 工具网关 + PC Web
powershell -ExecutionPolicy Bypass -File backend\run.ps1
```

- PC Web：<http://127.0.0.1:8080/sanmao/>
- 健康检查：<http://127.0.0.1:8080/sanmao/health>
- 工具网关健康：<http://127.0.0.1:7801/health>
- 配置项：PC Web「连接与账号」保存到 `app_settings`（模型地址/模型名/工具网关/城市/向量模型地址/向量模型名）；
  后端环境变量默认值见 `backend/README.md`。

## 六、验证记录（2026-12-28）

- Java HTTP：账号、词典、知识库（含向量）、待办、建议、统计、解析、设置自检、工具代理全部通过。
- 向量专项：真实 `text-embedding-nomic-embed-text-v1.5`（768 维）；上传 1 段/3 段/40 段文档分别 `embedded=chunks`；
  查询与文档无关键词重合时返回 `mode=vector` 并按余弦排序；`embedModel=""` 与 embedding 地址不可达时回退 `mode=keyword`；
  用户 A 无法检索到用户 B 的文档；库中向量长度 3072 字节；经 7801 代理同样返回 `mode=vector`。
- PC Web Puppeteer E2E：设置（含向量模型字段）、自检、登录、待办/建议/换一条/完成/删除、一句话建单、统计、
  刷新持久化、词典 CRUD、知识库上传/向量检索/删除、退出登录；0 控制台错误、0 异常 HTTP 响应。
- 移动端经 7801 转发：登录、`/api/me`、词典、知识库、解析、天气、附近场所鉴权通过。
- 稳定版解析专项：`明天中午我要去吃米线` 返回 `create`、事项「吃米线」、`time_start=12:00`、日期明天、无追问、地点缺失（不再误填“吃米线”）；上传知识库后地点仍保持缺失、建议中无“知识库推荐”；`明天上午`→09:00、`周四晚上`→20:00、`今晚九点`→21:00、`明天去银行`→09:00、`9点去开会`→最近未来日期；PC 浏览器确认输入后直接建单、无抽屉追问。
- 剩余 JS 测试：App 语法 164 文件 0 错误，算法/校验/统计等全部 PASS。
