# 开发手册

> 写给**接手的人或自动化代理**：照这一页就能构建、验证、发版，不依赖聊天记录。
> 最后更新：2026-12-28，对应 Java Servlet 后端重构 / Android App 1.2.3 / 契约基线 v1.8.2 / **harness v0.2（提示词 1.9.0）**。当前文档状态以根目录 `README.md`、`CHANGELOG.md`、`docs/HARNESS.md` 与 `docs/reports/todo-visualization.md` 为准；本手册保留本机开发流程说明。

---

## 〇、当前架构（2026-12-28 重构）

| 层 | 目录 | 说明 |
| --- | --- | --- |
| 业务后端 | `backend/` | Java Servlet 6.1（Tomcat 11）+ SQLite；账号/词典/知识库/待办/统计/建议/解析/设置全套业务 API，上下文 `/sanmao` |
| 工具网关 | `backend/tool-gateway/` | Node：只负责天气/附近场所工具；`/api/*`、`/v1/todo/parse` 原样转发到 Java（兼容未改动的移动 App），不读写业务库 |
| PC 前端 | `frontend/pc-web/` | 轻前端，只调用 `/sanmao/api/*`；由 Maven 打包进 WAR，不再需要独立静态服务 |
| 数据库 | `database/` | `schema.sql` 建表脚本 + `users.db`（本地文件不入库） |
| 移动 App | `apps/random-alarm-toolbox/` | 未迁移；仍用自身 JS harness 与本地待办，业务账号/词典/知识库/解析走 7801 → Java |
| 模型验收脚手架 | `tools/` | 仅保留移动 App JS harness 的契约/Mock 验收；旧 Node 业务网关、用户库、知识库、解析与旧测试已移除 |

启动：在仓库根目录运行 `powershell -ExecutionPolicy Bypass -File backend\run.ps1`（详见 [backend/README.md](../backend/README.md)）。
PC Web：<http://127.0.0.1:8080/sanmao/>；工具网关：`http://127.0.0.1:7801`；数据库：`database/users.db`。
知识库向量检索：默认用 LM Studio 的 `text-embedding-nomic-embed-text-v1.5`（768 维 Float32 BLOB，余弦排序，失败回退关键词）；
可用 PC Web「连接与账号」的向量模型地址/模型名，或环境变量 `MMBOX_EMBED_BASE` / `MMBOX_EMBED_MODEL`（兼容 `EMBED_BASE` / `EMBED_MODEL`）配置。
更完整的架构与目录说明见 [ARCHITECTURE.md](ARCHITECTURE.md)。
旧 `apps/pc-toolbox/`、`tools/tool-gateway.mjs`、`tools/user-store.mjs`、`tools/kb.mjs`、`tools/todo-parse.mjs`、`data/users.db`
均已删除/迁移，历史提交仍可在 git 中查看。

---

## 一、项目是什么

一个 Android 工具集 App（uni-app + 原生壳），两个模块：

| 模块 | 说明 | 目录 |
| --- | --- | --- |
| 随机闹钟 | 在时间窗内随机挑一个时刻响铃 | `pages/alarm/`、`common/store/alarm-store.js` |
| 智能待办 | 待办 + 本地大模型生成可执行建议（可调天气工具） | `pages/todo/`、`common/agent/` |

模型跑在本机（LM Studio，`qwen3.5-9b`），天气走本地工具网关（和风 / Open-Meteo）。

```
sanmao-toolbox/
├── apps/random-alarm-toolbox/      App 源码（uni-app）
│   ├── common/agent/llm/           提示词、客户端循环、时刻兜底、渲染切分
│   ├── common/agent/parse/         日期归一、意图分类、一句话待办接口
│   ├── common/agent/api/           用户、词库、知识库接口封装
│   ├── common/agent/               http.js 与 connectivity.js（共享底层）
│   ├── common/store/               本地存储（无后端）
│   ├── common/native/              原生桥（shell=App 内，plus=HBuilderX）
│   ├── pages/                      页面
│   ├── packaging/                  H5 工程 + Android 工程 + 构建脚本 + 截图验证
│   └── test/                       语法与算法自测
├── backend/                        Java Servlet 业务后端（pom.xml、src、tool-gateway）
├── frontend/pc-web/                PC Web 轻前端（打包进 WAR）
├── database/                       schema.sql 与本地 users.db
├── tools/                          模型侧契约验收脚手架、mock 服务（不含业务网关）
├── docs/reports/                   验收报告（每轮一份）
├── contract.md                     契约：提示词、工具 schema、判定标准
└── docs/EXPERIMENT.md              当前一轮模型侧实验要求
```

---

## 二、环境

工具链**不在项目里**，必须从环境变量或固定路径取。本机现状：

| 依赖 | 路径 / 变量 | 备注 |
| --- | --- | --- |
| Node | ≥ 22 | 构建与测试全靠它 |
| JDK | `%JAVA_HOME%` → `A:\env\toolchain\java\jdk-21` | Java 后端要求 21；Gradle 需要 17+ |
| Maven | `mvn.cmd`（本机 `C:\Program Files\apache-maven-3.9.9\bin\mvn.cmd`） | 构建 `backend` WAR；PowerShell 不要用 git-bash 的 `mvn` 包装脚本 |
| Tomcat | `%CATALINA_HOME%` → `A:\env\toolchain\apache-tomcat-11.0.22` | Java Servlet 6.1 容器，后端与 PC Web 部署在 `/sanmao` |
| Android SDK | `%ANDROID_HOME%` → `A:\env\android-sdk\sdk` | |
| Gradle | `A:\env\android-sdk\gradle-8.7\bin\gradle.bat` | 可用 `%MMBOX_GRADLE%` 覆盖 |

`packaging/build-apk.ps1` 的解析顺序：`MMBOX_GRADLE` → `A:\env\...` → `C:\Android\...`，
JDK/SDK 同理走 `JAVA_HOME` / `ANDROID_HOME`。**工具链换位置只改环境变量，不用改脚本。**

> 历史坑：脚本里曾写死 `C:\Android\...`，工具链搬到 `A:\env` 后直接构建失败。现已改成环境变量优先。

---

## 三、常用命令

### 3.1 构建 APK（最常用）

```powershell
powershell -ExecutionPolicy Bypass -File %MMBOX_HOME%\apps\random-alarm-toolbox\packaging\build-apk.ps1
```

产物：`apps/random-alarm-toolbox/dist/MMBox-<versionName>-debug.apk`（约 230 KB）。

四步：同步源码 → `npm install`（仅首次）→ `npx uni build` → `gradle assembleDebug`。
失败时抛异常并保留日志在 `%TEMP%\mmbox-gradle.log`。**脚本必须以输出 `BUILD SUCCESSFUL` 为准，退出码 0 但无标记也算失败。**

### 3.2 界面截图（不需要手机）

```powershell
cd %MMBOX_HOME%\apps\random-alarm-toolbox\packaging\verify
node shoot.cjs
```

用 puppeteer-core 起本地静态服务渲染 H5，输出 `todo.png` / `todo-edit.png` / `home-on.png` 等，并打印 `errors`。
前置：先跑过一次 3.1（需要 `h5/dist`）。

### 3.3 自测（秒级，不依赖模型）

```powershell
cd %MMBOX_HOME%\apps\random-alarm-toolbox
node test\syntax-check.mjs        # 全部 .js/.vue 语法，期望 "0 syntax errors"
node test\algorithm.test.mjs      # 随机抽样算法
node test\auth-store.test.mjs     # 登录态存储与表单校验
node test\date-resolver.test.mjs  # 日期归一 32 条 + 边界，期望 PASS 56
node test\advice.test.mjs         # 结构化校验/降级/渲染（v0.1 兼容），期望 PASS 34
node test\harness.test.mjs        # 模型侧 harness v0.2：证据/决策/校验/渲染/接线（65 项）
node test\todo-stats.test.mjs     # 待办统计/分类/完成时间/示例数据（26 项）
node test\todo-parse.test.mjs     # #14 解析客户端 36 项（假网关，不依赖模型）

cd %MMBOX_HOME%
node tools\times.test.mjs         # 时刻兜底 12 项，期望 "PASS 12  FAIL 0"
```

> 原 `test/user-api.test.mjs`、`test/lexicon.test.mjs`、`test/kb.test.mjs` 会拉起旧 Node 业务网关（独立临时数据库），
> 随旧后端一起移除；Java 后端接口验证见 backend/README.md 与 docs/USER-API.md。

### 3.4 工具网关（backend/tool-gateway）

```powershell
node backend\tool-gateway\tool-gateway.mjs --port 7801              # 真实数据（key 见 backend/tool-gateway/env.local）
node backend\tool-gateway\tool-gateway.mjs --port 7801 --fixture    # 固定 fixture，调试用
```

健康检查：`GET http://127.0.0.1:7801/health` → `{"ok":true,...,"provider":"qweather"}`。
工具网关只保留天气/附近场所工具；移动 App 发来的 `/api/*` 与 `/v1/todo/parse` 原样转发到 Java 后端
（`MMBOX_BACKEND_BASE`，默认 `http://127.0.0.1:8080/sanmao`）。

手机端在「智能待办 → 设置（连接设置）」里可以看到手机当前局域网地址、模型与网关的主机端口，并点「连通性自检」。三类结果分别对应：连不上（地址旧了、端口没开、防火墙）、连上了但没模型（LM Studio 没加载模型或模型名不一致）、超时（不在同一网络、ACL 或地址失效）。换 IP 后按提示改地址，或改用 Tailscale 100.x 固定地址。

同一页的「账号」卡负责登录/注册/退出：登录走 `/api/register`、`/api/login`、`/api/me`、`/api/logout`（移动 App 经工具网关转发，PC Web 直连 Java），token 只存在客户端本地，密码不落盘。启动时自动用 `/api/me` 校验，服务端明确返回 `UNAUTHORIZED` 才清 token 并引导重新登录；网络不通只标记离线，保留登录态。登录页与注册页在 `pages/auth/`。

「账号」卡下方的「地点词典」进入 `pages/lexicon/index`：登录后可按账号增删改查词条（词、含义、类型、标签），词库保存在电脑上的 `database/users.db`，多台设备以服务端快照版本为准。字段与快照对齐 #14 契约 v0.1 §6：

| 操作 | 请求 | 说明 |
| --- | --- | --- |
| 读整包快照 | `GET /api/lexicon` | 返回 `{version, source:"user", updated_at, entries}` |
| 新增词条 | `POST /api/lexicon/entries` | 带 `base_version`；`term` 唯一（去空格后 1–20 字），`meaning` 1–80 字，`type` 六选一，`tags` 0–5 个 |
| 修改词条 | `POST /api/lexicon/entries/lx_<id>` | 带 `base_version`；实际有改动才把词条 `version` +1 |
| 删除词条 | `DELETE /api/lexicon/entries/lx_<id>?base_version=...` | 删除后其他设备同步时消失 |

每次增删改把词库版本 `lex-YYYY-MM-DD-NN` 递增；写入都带 `base_version` 做乐观锁，版本过期返回 `LEXICON_CONFLICT` 并附最新快照。词典上限 500 条或 64KB，超了返回 `LEXICON_TOO_LARGE`。旧 `/api/aliases` 保留为兼容层，读写同一份词典表。手机端封装在 `common/agent/api/lexicon-api.js` 与 `common/store/lexicon-store.js`。

「地点词典」下方是「知识库」入口（`pages/kb/index`）：登录后可查看自己的文档列表、上传纯文本文档、用一句话检索并查看出处（文档标题 + 段号 + 原文片段）。封装在 `common/agent/api/kb-api.js` 与 `common/store/kb-store.js`；服务端沿用现有接口，未改动：

| 操作 | 请求 | 说明 |
| --- | --- | --- |
| 文档列表 | `GET /api/kb/documents` | 返回 `{documents:[{id,title,chunks,created_at,...}], embed}` |
| 上传文档 | `POST /api/kb/documents` | `{title, text}`；标题留空用「未命名」，超过 100 字 App 提前拦下（服务端会截断） |
| 检索 | `POST /api/kb/search` | `{query}`；返回 `{mode, hits:[{title, docId, seq, text, score, mode}]}`，默认最多 3 条 |
| 删除文档 | `DELETE /api/kb/documents/<id>` | 删除后这份文档的片段不再被检索到 |

限制沿用网关现有口径：只收纯文本（标题 + 正文，`.txt` / `.md` 内容），PDF / Word / 图片等二进制文件不支持（H5 预览可从 `.txt` / `.md` 文件读取，Android 端粘贴文本）；单次 JSON 请求体不超过 64KB（65536 字符，含标题与格式），超了本地拦下并提示拆成两份。文档列表按账号缓存到本地（`mmbox_kb_v1`），检索结果不落盘；退出、换账号或 token 失效时立即清空缓存。

### 3.5 契约验收（打真模型）

```powershell
# 20 条硬门禁（结构化输出 + 天气/幻觉/参数/格式）
node tools\contract-gate.mjs --rounds 3 --out docs\reports\contract-gate-p1-r1-r3.md

# 日期专项 32 条（v0.1.1：日期映射 + clarify/默认当天语义）
node tools\date-gate.mjs --rounds 3 --out docs\reports\date-gate-p1-r1-r3.md

# 旧版自由文本契约脚本（保留兼容）
node tools\contract-test.mjs --base http://127.0.0.1:1234 --model qwen3.5-9b `
  --out docs\reports\contract-qwen-rNN.md
```

参数：`--base` 模型地址、`--model` 模型名、`--rounds` 轮数、`--timeout` 单条超时；日期专项可用 `--set` 指向自定义评测集。
退出码：`0` 通过 / `1` 不通过 / `2` 执行异常。

**验收流程见 `docs/EXPERIMENT.md`**。已归档的基线报告版本并不完全相同：P0 `r32–r34` 使用提示词 `1.7.2`；P1 结构化门禁与日期专项使用 `1.8.0`。提示词现为 `1.8.2`；截至 2026-12-15，本仓库尚未发现该版本的真模型验收报告。改动提示词、schema 或 resolver 后不能沿用旧结论。

### 3.6 一句话待办解析（#14 联调）

契约见 `contract.md` / `tools/schemas/todo-parse-v0.1.json`。Java 版解析服务在
`backend/src/main/java/com/sanmao/backend/ParseService.java`，移动 App 通过 7801 的 `/v1/todo/parse`（转发到 Java）调用，
PC Web 调用 Java 的 `/sanmao/api/parse`。

**端点**：`POST http://<电脑地址>:8080/sanmao/v1/todo/parse`（经工具网关 `http://<电脑地址>:7801/v1/todo/parse` 同样可用）。
成功返回 `todo-parse-v0.1` 对象（顶层 `schema_version`、`input_text`、`reference_now`、`timezone`、`parse`）；
失败是 `{ok:false,error:{code,message,retryable,details?}}`。服务端优先调用模型，失败或输出不合法时退化为规则解析；
带 token 时用该账号词典辅助，也支持请求里的 `lexicon` 快照。

启动（默认模型 `qwen3.5-9b@127.0.0.1:1234`，可覆盖）：

```powershell
powershell -ExecutionPolicy Bypass -File backend\run.ps1
# 环境变量（启动 Tomcat 前设置）：
$env:MMBOX_MODEL_BASE='http://127.0.0.1:1234'
$env:MMBOX_MODEL_NAME='qwen3.5-9b'
```

请求示例：

```powershell
curl.exe -s -X POST http://127.0.0.1:8080/sanmao/v1/todo/parse `
  -H "Content-Type: application/json" `
  -d "{\"input_text\":\"明天上午9点去图书馆还书\"}"
```

实现要点：

- 模型负责事项/地点与结构化输出，日期/时间在 Java 端归一（`date`、`time_start` 等）；
- `overall_action` 取值 `create` / `clarify` / `reject`；clarify 带 `clarification_question`；
- PC Web 的 `POST /sanmao/api/parse` 接收 `{inputText}`，返回 `{ok:true, data:<schema>}`；
- 2026-12-28 重构后实测：“明天上午9点去图书馆还书”解析为 `create`，日期 `2026-12-29`、时间 `09:00`、地点 `图书馆`。

App 端入口在 `pages/todo/edit.vue`：新建时默认「一句话」，识别后按 create 预填表单（一次确认保存）、clarify 只展示一个问题且不建单、reject 不建单、失败/超时退回表单并保留原话；编辑已有待办仍直接进表单，小组件 `todo-edit` 路由不变。

---

## 四、发版要改的 5 个地方

版本号散落在多处，漏一处就会出现"关于页显示旧版本"：

| 文件 | 字段 |
| --- | --- |
| `packaging/android/app/build.gradle` | `versionCode`（+1）、`versionName` |
| `manifest.json` | `versionName`、`versionCode` |
| `pages/index/index.vue` | `getVersion() || 'x.y.z'` 里的兜底串 |
| `package.json`（仓库根） | `version`（仓库契约版本，和 App 版本不是一回事） |
| `CHANGELOG.md` | 新增段落 |

---

### 4.1 agent 目录分层（2026-12-14 重构）

原先 `common/agent/` 平铺 14 个文件，职责混在一起；已按调用方向拆成三组 + 两个共享底层：

| 目录 | 文件 | 职责 |
| --- | --- | --- |
| `agent/llm/` | prompt, client, advice, times, rich | 提示词、ReAct 循环、时刻兜底、加粗切分 |
| `agent/parse/` | date-resolver, intent, todo-parse-api | 中文日期/时刻归一、意图分类、一句话接口 |
| `agent/api/` | auth, user-api, lexicon-api, kb-api | 后端接口封装（Bearer 会话） |
| `agent/` | http.js, connectivity.js | 请求底座与连通性自检（被上面三组共用） |

**依赖方向**：`llm → parse`（生成前先归一日期）、`api → http`；`parse` 不依赖 `llm`，避免循环。
改名不影响构建：`packaging/build-apk.ps1` 整目录同步 `common/`，不写死文件名。

## 4.2 隐私与敏感信息（2026-12-14 审计）

仓库当前为 **private**。审计结论与约定：

| 项 | 状态 |
| --- | --- |
| 手机号 / 真实姓名 / 个人邮箱（文件内容） | 未出现 |
| API Key（和风、高德、模型） | 未提交；`backend/tool-gateway/env.local` 在 `.gitignore` |
| 用户数据库 `database/users.db` | 未追踪，`database/*.db*` 已忽略 |
| 课程资料 `model-side/` | 已忽略 |
| 本机用户名路径 `C://Users//<name>` | 已改为环境变量（`OPENBOT_SHARED`、`PUPPETEER_CORE`） |
| 真实 Tailscale 地址 | 已替换为示例段 `100.64.0.10` |

**提交身份**：本仓库 `user.email` 设为 GitHub noreply
（`<id>+<login>@users.noreply.github.com`），避免邮箱写进提交历史。

> 历史遗留：2026-12-14 之前的 55 条提交仍带真实邮箱。仓库保持 private 即无暴露面；
> 若要转 public，需先重写历史（`git filter-repo --mail-map`）或接受邮箱可见。
> 同时在 GitHub 设置里开启 *Block command line pushes that expose my email*。

**新增代码时**：不要提交 `env.local`、`database/*.db*`、`model-side/`、`.workbuddy/`；
不要把本机绝对路径写进代码，用环境变量 + 仓库内回落。

## 五、约定与禁忌

**必须遵守**

1. **`.ps1` 只写 ASCII**。PowerShell 5.1 按 GBK 解码无 BOM 文件，中文注释会吞掉下一行——曾经因此把窗口宽度参数吃掉。
2. **不要并发跑契约验收**。两个进程抢 GPU，p50 会翻倍，指标作废。串行跑。
3. **模型服务只开一个实例**（`1234`）。网关也只有一个 `7801`。
4. **临时文件放工作区**（`<repo>/.workbuddy/tmp/` 或 `%TEMP%`），不要写到桌面。
5. **`model-side/` 已 gitignore**，里面是课程资料（pptx/docx），不要提交。

**端口表**

| 端口 | 用途 |
| --- | --- |
| 1234 | LM Studio（模型） |
| 8080 | Tomcat 11 + Java Servlet 后端（`/sanmao`，PC Web 也由它提供） |
| 7801 | Node 工具网关（天气/附近场所；兼做移动 App 旧业务路径到 Java 的透明转发） |
| 18080 | mock 模型（无模型时自测） |

**Git**

- 仓库只保留 `main`，提交信息用 `feat/fix/test/docs/chore` 前缀。
- 机器人会自动提交 README，推送被拒时先 `git pull` 再推，不要强推。
- 提交前跑 3.3 的自测，0 错误再提交。

---

## 六、常见故障

| 症状 | 原因 | 处理 |
| --- | --- | --- |
| `Gradle not found` | 工具链换位置 | 设 `MMBOX_GRADLE` / `JAVA_HOME` / `ANDROID_HOME` |
| `local.properties` 指向旧 SDK | 搬家后未重建 | 删掉后重跑构建脚本，会自动按 `ANDROID_HOME` 生成 |
| 模型返回空内容、耗时暴涨 | 思考模式被重置 | 客户端已固定 `reasoning_effort: "none"`；若仍出现，查 LM Studio 是否加载了别的模型 |
| 设置页显示“连不上” | 电脑地址旧了、端口没开、服务没启动 | 设置页点「连通性自检」；电脑运行 `ipconfig` 或 `tailscale ip -4` 核对地址；启动 LM Studio 与 tool-gateway |
| 设置页显示“连上了，但没模型” | LM Studio 没加载模型或模型名不一致 | 在 LM Studio 加载 `qwen3.5-9b`，确认 `/v1/models` 的 id 与设置页一致 |
| 设置页显示“超时” | 手机和电脑不在同一网络、防火墙或 ACL 拦截 | 先连同一 Wi-Fi；电脑换 IP 后用 Tailscale `100.x` 固定地址；放行 1234 和 7801 |
| 设置页账号显示“登录已过期” | token 失效（30 天到期或服务端已登出） | 点「登录」重新登录，token 会自动保存 |
| 词典页保存提示“其他设备刚更新了词典” | 多台设备同时改同一账号的词库，旧版本提交被乐观锁拦下 | 列表已刷新为最新，确认内容后再点一次保存；删除同理 |
| 词典页提示“已经有这个词了” | 同一词库内词条 `term` 唯一（去首尾空格后比较） | 直接编辑已有那一条，不要重复新增 |
| 词典页离线 / 超时 | 局域网网关不可达，显示的是上次同步缓存 | 写入不会被假装成功；按提示检查网关地址或重试，恢复后「刷新」即可 |
| 知识库提示「文档太长了」 | 单次正文超过后端 64KB 上限 | 按提示拆成两份再上传；App 本地也会先拦下，不会发出请求，填的内容还在 |
| 知识库提示「只支持纯文本文件」 | 选了 PDF / Word / 图片等二进制文件 | 打开文件把文字复制后粘贴到正文框；H5 预览可直接读取 `.txt` / `.md` |
| 知识库列表离线 / 上传或检索失败 | 后端不可达，列表显示上次缓存 | 列表保留供查看，上传/检索/删除不会假装成功；按提示检查后端/网关地址或重试 |
| 登录提示“连不上工具网关” | 网关地址为空、服务没启动或不在同一网络 | 点提示旁的「去连接设置」，先做连通性自检 |
| 手机连不上模型 | 电脑 IP 变了（校园网 DHCP）或防火墙拦截 | 设置页先做「连通性自检」；长期方案用 Tailscale `100.x` 地址，别用 `10.x` 直连 |
| 一句话解析提示「模型服务连不上」 | 后端可访问但 LM Studio 没启动，或模型地址指错 | 检查 1234 的 `/v1/models`；在 PC Web「连接与账号」确认模型地址与模型名，或检查 `MMBOX_MODEL_BASE` |
| 一句话解析提示「模型还没加载好」 | 模型正在加载或模型名不一致 | 等加载完成；核对 `MMBOX_MODEL_NAME` 与 `/v1/models` 的 id |
| 一句话解析总退回手动表单 / 识别不准 | 模型未加载、超时，或输出不合法后规则兜底仍无法确定 | 先确认模型可用；Java 版解析会规则兜底，查看 Tomcat 日志与 PC Web 连接自检 |
| 一句话解析提示词库错误 | 请求快照超过 500 条/64KB、term 重复或 time_alias 含义不合法 | 到「地点词典」修正；`LEXICON_*` 错误不会重试，不会建单 |
| `EADDRINUSE` | 端口被占 | 换端口：mock 用 `--port 18081`，网关用 `--port 7802` |
| `syntax-check` 报 `.tmp` 文件错 | 临时编译缓存过期 | 删 `apps/random-alarm-toolbox/.tmp` 再跑 |
| 契约报告"明细红、汇总绿" | 汇总口径与单条判定不同源 | 已修（#7），汇总一律由 `verdict` 统计 |

---

## 七、给自动化代理的接入建议

- **幂等**：3.1、3.2、3.3 均可重复执行，不依赖前一次状态（除首次 `npm install`）。
- **判据用退出码**：构建抛异常、`syntax-check` 打印 `0 syntax errors`、`times.test` 退出码非 0 即失败、`contract-test` 退出码 0/1/2。
- **串行**：构建与验收不要并行；验收三条腿（三轮）也必须串行。
- **超时**：构建 ~30–60 s（首次含 npm install 约 2 min）；截图 ~20 s；契约验收单轮约 90 s。
- **失败重试一次即可**：多数问题是端口占用或模型未就绪，第二次多半成功；连续两次失败请贴日志，不要循环重试。
- **产物路径固定**：APK 在 `dist/MMBox-<ver>-debug.apk`，报告在 `docs/reports/contract-qwen-r<NN>.md`。

---

## 八、模型侧现状（避免重复劳动）

**P1 起改为代码主导的结构化输出，不要退回“加禁令”路线。** 日期由 `date-resolver.js` 算，`client.js` 负责代码预查天气；自 harness v0.2 起，模型只填 `todo-advice-v0.2` 决策（`verdict / focus_slots / evidence_ids / risks / actions / unknowns`，**没有 `advice_text`**），`harness/evidence.js` 把信息归一成 facts+gaps，`validateDecision` 校验引用与支撑，`renderDecision` 用事实插值成正文，失败走确定性兜底。完整口径见 `docs/HARNESS.md`（旧 `advice.js` v0.1 仅保留兼容单测）。

已经用三轮数据证明“加禁令”无效：

| 改动类型 | 结果 |
| --- | --- |
| 否定式禁令（"不许写 X"） | 模型换个说法继续写 |
| 改数据形状（给 `time_slots` 白名单） | 兜底次数 5/60 → 0/60，一次成功 |
| 补语义边界 | 有效但不稳，容易引出新问题 |

P1 验收结果（2026-12-14）：20 条硬门禁 3 轮全绿（漏查/幻觉/参数/格式 0 问题），32 条日期专项（v0.1.1）3 轮映射与语义 100%；室内“今晚=次日”由日期锚点 + 日期校验兜住。报告见 `docs/reports/contract-gate-p1-r1-r3.md` 与 `docs/reports/date-gate-p1-r1-r3.md`。
剩余不确定项见 issue #10「困境」与 #9（定性表述）。

**harness v0.2 严格验收（2026-12-26）**：`contract-gate.mjs` 与 `date-gate.mjs` 已改为零容忍——漏查、误调、参数、幻觉、空泛、格式、分类、时段改写、schema 失败、降级、日期改写、决策校验失败、缺口未披露任一 > 0 即失败；决策级检查 `verdict / unknowns / evidenceIds / fallback` 与数据缺口披露见 `docs/HARNESS.md` §6.2。决策调用固定 `temperature:0`。真模型 qwen3.5-9b 的 20 条 × 3 轮与 32 条 × 3 轮均通过：`docs/reports/contract-gate-harness-v0.2-r1-r3.md`、`docs/reports/date-gate-harness-v0.2-r1-r3.md`。

#14 沿用同一条路线：Java 后端 `ParseService` 负责日期/时间归一、词典注入与规则兜底，模型只负责事项/地点与结构化输出；不要把日期算术或词库查询重新交给模型。
