# backend · Java Servlet 业务后端

三猫工具箱的**业务后端**，基于 Jakarta Servlet 6.1（Tomcat 11）+ SQLite + Jackson + BouncyCastle SCrypt。
账号、地点词典、知识库、待办 CRUD、统计、智能建议生成、一句话建单、连接设置与自检全部在这里处理，
PC Web 只是调用接口的轻前端；移动 App 仍保留在 `apps/random-alarm-toolbox`，不迁移。

Node 仅保留 `backend/tool-gateway/`：只负责天气与附近场所工具；为兼容未改动的移动 App，
它会把 `/api/*` 和 `/v1/todo/parse` 原样转发到本 Java 后端，不处理任何业务数据。

## 目录

```text
backend/
├── pom.xml                          Maven WAR 工程（Java 21，finalName=sanmao）
├── run.ps1                          一键：打包 → 部署 WAR → 按需起工具网关 → 起 Tomcat
├── src/main/java/com/sanmao/backend/
│   ├── App* / BaseServlet / CorsFilter   启动、配置、公共响应与鉴权
│   ├── AuthServlet / AuthService         注册、登录、/api/me、/api/logout、会话
│   ├── LexiconServlet / LexiconService   地点词典快照 + 乐观锁；/api/aliases 兼容
│   ├── KbServlet / KbService             文档、切片、关键词检索（按账号隔离）
│   ├── TodoServlet / TodoService         待办 CRUD、完成、示例数据、统计
│   ├── AdviceService                     智能建议（证据 → 决策 → 校验 → 确定性渲染）
│   ├── ParseService                      一句话待办解析（模型优先，规则兜底）
│   ├── SettingsServlet / SettingsService 模型/网关/城市设置与系统自检
│   ├── ToolProxyServlet                  天气与附近场所代理、/v1/todo/parse 移动兼容
│   └── health / connectivity             健康检查与连通性探测
└── tool-gateway/                    Node 工具服务（见其 README）
```

`pom.xml` 的 `warSourceDirectory` 指向 `../frontend/pc-web`，所以 PC Web 静态文件会一起打进
`target/sanmao.war`，不需要单独的静态服务器。

## 环境要求

- JDK 21
- Maven 3.9+
- Tomcat 11（Servlet 6.1；`jakarta.servlet-api` 由容器提供）
- 本地模型：OpenAI 兼容的 `/v1/chat/completions` 与 `/v1/embeddings`，默认 LM Studio `http://127.0.0.1:1234`；
  对话模型 `qwen3.5-9b`，向量模型 `text-embedding-nomic-embed-text-v1.5`
- 工具网关：`backend/tool-gateway`，默认 `http://127.0.0.1:7801`（见其 README）

## 启动

先确认模型服务已启动（例如 LM Studio 已加载 `qwen3.5-9b` 并在 1234 监听），然后：

```powershell
lms server start --port 1234
lms load qwen3.5-9b --identifier qwen3.5-9b -y
lms load text-embedding-nomic-embed-text-v1.5 --identifier text-embedding-nomic-embed-text-v1.5 -y
```

`lms` 是 LM Studio 自带 CLI（本机位于 `A:\ai\lmstudio\bin\lms.exe`，已在 PATH）。向量模型未加载时知识库仍可上传/检索，只是自动回退关键词模式。

```powershell
powershell -ExecutionPolicy Bypass -File backend\run.ps1
```

脚本会：

1. `mvn clean package` 生成 `backend/target/sanmao.war`；
2. 复制到 `%CATALINA_HOME%\webapps\sanmao.war`；
3. 如果 7801 未监听，后台启动工具网关；
4. 设置 `MMBOX_HOME / MMBOX_MODEL_BASE / MMBOX_MODEL_NAME / MMBOX_GATEWAY_BASE` 后启动 Tomcat。

启动后打开：

- PC Web：<http://127.0.0.1:8080/sanmao/>
- 健康检查：<http://127.0.0.1:8080/sanmao/health>

常用参数：`-TomcatHome <Tomcat 安装目录>`（默认读取 `CATALINA_HOME`，否则用本机
`A:\env\toolchain\apache-tomcat-11.0.22`）、`-SkipBuild`（只部署和启动）、`-GatewayPort`、`-HttpPort`。

### 手动构建与部署

```powershell
cd backend
& "C:\Program Files\apache-maven-3.9.9\bin\mvn.cmd" clean package -DskipTests
```

注意使用 `mvn.cmd`（不要用 git-bash 的 `mvn` 包装脚本）；前端在 `frontend/pc-web`，**必须 `clean package`**
才会清掉 Maven 暂存目录里的已删除文件。

把 `target\sanmao.war` 复制到 `<Tomcat>\webapps\sanmao.war`（必要时先删掉旧的 `webapps\sanmao` 目录），然后设置环境变量启动：

```powershell
$env:CATALINA_HOME = "A:\env\toolchain\apache-tomcat-11.0.22"
$env:CATALINA_BASE = $env:CATALINA_HOME
$env:MMBOX_HOME = "A:\projects\Development\sanmao-toolbox"
$env:MMBOX_MODEL_BASE = "http://127.0.0.1:1234"
$env:MMBOX_MODEL_NAME = "qwen3.5-9b"
$env:MMBOX_GATEWAY_BASE = "http://127.0.0.1:7801"
& "$env:CATALINA_HOME\bin\catalina.bat" run
```

## 配置

| 环境变量 | 默认值 | 说明 |
| --- | --- | --- |
| `MMBOX_HOME` | JVM 工作目录 | 仓库根目录；用于找 `database/schema.sql` 与默认数据库 |
| `MMBOX_DATABASE` | `<MMBOX_HOME>/database/users.db` | SQLite 文件路径 |
| `MMBOX_MODEL_BASE` | `http://127.0.0.1:1234` | 模型地址默认值 |
| `MMBOX_MODEL_NAME` | `qwen3.5-9b` | 模型名默认值 |
| `MMBOX_GATEWAY_BASE` | `http://127.0.0.1:7801` | 工具网关地址默认值 |
| `MMBOX_CITY` | `广州` | 默认城市 |
| `MMBOX_EMBED_BASE`（兼容 `EMBED_BASE`） | 空（沿用 `modelBase`） | 向量服务地址，调用其 `/v1/embeddings` |
| `MMBOX_EMBED_MODEL`（兼容 `EMBED_MODEL`） | `text-embedding-nomic-embed-text-v1.5` | 向量模型名；留空则关闭向量检索、只走关键词 |

默认值只在首次初始化时写入 `app_settings` 表；之后以 PC Web「连接与账号」保存的设置为准（模型地址、模型名、工具网关地址、城市、向量模型地址、向量模型名）。

数据库与建表脚本：`database/schema.sql`、`database/users.db`（`*.db*` 已 gitignore）。表：
`users`、`sessions`、`place_alias`、`kb_doc`、`kb_chunk`、`lexicon_state`、`lexicon_entry`、`todos`、`app_settings`。
密码哈希与旧 Node 版 scrypt 参数完全兼容（N=16384, r=8, p=1，64 字节）；会话只保存 token 的 SHA-256。

## 接口

所有 `/api/*` 接口在 WAR 上下文 `/sanmao` 下，例如 `http://127.0.0.1:8080/sanmao/api/login`。
业务错误统一为 HTTP 200 + `{"ok":false,"error":{"code","message","retryable","details?"}}`；
只有未预期的服务端异常返回 500。除公开的 `settings`、`self-check`、`health` 外，其余 `/api/*` 需要
`Authorization: Bearer <token>`。

| 模块 | 方法与路径 | 说明 |
| --- | --- | --- |
| 账号 | `POST /api/register`、`POST /api/login`、`POST /api/logout`、`GET /api/me` | 注册、登录、退出、当前用户（附带 aliases） |
| 地点词典 | `GET /api/lexicon`、`POST /api/lexicon/entries`、`PUT|POST /api/lexicon/entries/{id}`、`DELETE /api/lexicon/entries/{id}?base_version=` | 整包快照 + 乐观并发；上限 500 条 / 64KB |
| 地点别名（旧兼容） | `GET/POST /api/aliases`、`DELETE /api/aliases/{id}` | 读写同一份词典数据 |
| 知识库 | `GET /api/kb/documents`、`POST /api/kb/documents`、`POST /api/kb/search`、`DELETE /api/kb/documents/{id}` | 上传纯文本、切片、批量 embedding、Float32 向量存储、余弦检索（失败回退关键词）、删除 |
| 待办 | `GET/POST /api/todos`、`GET/PUT/DELETE /api/todos/{id}`、`POST /api/todos/{id}/toggle` | CRUD 与完成状态 |
| 智能建议 | `POST /api/todos/{id}/advice` | 模型 + 天气工具生成建议，写回该待办 |
| 示例数据 | `POST/DELETE /api/todos/demo` | 添加 / 清除 14 条演示待办 |
| 统计 | `GET /api/stats` | 完成率、超期、分类完成情况（按账号） |
| 一句话建单 | `POST /api/parse`（body `{inputText}`）、`POST /v1/todo/parse`（移动兼容，`{input_text, lexicon?}`） | 返回 `todo-parse-v0.1` 结构；`/api/parse` 还包一层 `data`。模糊时段自动给默认时间并直接建单；知识库不参与解析/建议 |
| 设置与自检 | `GET/PUT /api/settings`、`POST /api/self-check` | 后端连接设置（含 `embedBase`/`embedModel`）、模型/网关连通性检查 |
| 工具代理 | `POST /tools/get_weather`、`GET /api/location/nearby` | 代理到 Node 工具网关；附近场所需要登录 |
| 健康检查 | `GET /health`、`GET /api/health` | 返回角色、context、数据库路径、日期 |

完整用户/词典/知识库 API 说明见 [docs/USER-API.md](../docs/USER-API.md)，智能建议与解析的契约见
[contract.md](../contract.md) 与 `tools/schemas/todo-parse-v0.1.json`。

## 知识库向量检索

- 上传文档时按 300 字切片（50 字重叠），每 32 段为一批调用 `POST {embedBase}/v1/embeddings`，把每段向量按
  **Float32 小端 BLOB** 写入 `kb_chunk.embedding`；返回 `{doc:{id, chunks, embedded}}`。
- 检索时先把 query 向量化，对当前账号所有片段计算余弦相似度并按分数降序返回（`mode:"vector"`）；
  排序/过滤始终带 `user_id`。
- 自动降级：向量模型未加载、请求超时/非 2xx、响应格式不对、片段没有向量（例如旧数据或在关闭向量时上传的文档）时，
  该片段或整次检索回退中文二元词关键词检索（`mode:"keyword"`），上传不会失败（`embedded:0`）。
- 列表接口的 `embed` 字段表示当前是否启用向量模型；可在 PC Web「连接与账号」配置向量模型地址/模型名，
  或使用上表环境变量作为初始默认值。当前本机模型维度为 768（每条 BLOB 3072 字节）。

### 一句话解析的时间稳定性

- 主解析（`ParseService`）按原话提取事项、日期/时间、地点；地点词典 `lexicon` 始终参与理解。
- 模糊时段自动取默认提醒时间并直接建单（不再追问具体几点）：
  凌晨=05:00；清晨/早上/早晨/明早/今早=08:00；上午=09:00；中午=12:00；午后/下午=14:00；傍晚=18:00；晚上/今晚/明晚/夜里/夜晚/晚间=20:00。
- 只有日期没有时段（如“明天去银行”）默认 09:00；只有钟点没有日期（如“9点去开会”）取最近未来日期（今天已过则明天）；只有“周末”等无法确定具体哪一天时才 clarify。
- 逻辑在模型提示词和 Java `stabilizeTime` 两处兜底：即使模型回退规则解析，也会按上述规则补齐时间；不会再把“吃米线”这类动作短语误当地点。
- **知识库不参与待办解析和建议**：向量检索仅用于知识库页面独立检索；待办解析/建议不再携带知识库片段，也不追加“知识库推荐”文案，避免低精度候选影响主流程。

## 移动 App 兼容

未改动的移动 App 仍把「工具网关地址」指向 `http://<电脑>:7801`。新工具网关会自动把
`/api/*` 和 `/v1/todo/parse` 透明转发到本后端，因此 App 端无需改代码或改配置即可继续登录、同步词典/知识库、
使用一句话建单和天气工具。Java 后端也直接提供 `/v1/todo/parse`、`/api/location/nearby`、`/tools/get_weather`，
如果愿意，把移动 App 的网关地址改成 `http://<电脑>:8080/sanmao` 也同样可用。

## 验证

实现完成后已做三层验证（脚本位于本地临时目录，不提交）：

- Java HTTP 接口测试：设置、注册/登录、待办 CRUD/建议/统计/示例、一句话解析、词典 CRUD、知识库上传/检索/删除。
- 向量专项：1/3/40 段文档向量化（40 段走 32+8 两批）、语义命中与余弦排序、关闭向量模型与 embedding 地址不可达时回退关键词、
  跨用户隔离、7801 代理向量检索、数据库 BLOB 长度 3072 字节（768 维）。
- Puppeteer 真实浏览器 E2E（PC Web）：加载、设置保存与自检、登录、待办新建/建议/换一条/完成/删除、一句话建单、
  统计、刷新持久化、词典 CRUD、知识库上传/检索/删除、退出登录；控制台错误 0、异常 HTTP 响应 0。
- 稳定版解析专项：`明天中午我要去吃米线` 返回 `create`、事项「吃米线」、`time_start=12:00`、日期明天、无追问、地点缺失；`明天上午`→09:00、`周四晚上`→20:00、`今晚九点`→21:00、`明天去银行`→默认 09:00、`9点去开会`→最近未来日期；上传知识库后地点仍保持缺失，建议中不出现“知识库推荐”。
- 移动端兼容测试：经 7801 网关代理完成登录、/api/me、词典、知识库、解析、天气、附近场所鉴权。
