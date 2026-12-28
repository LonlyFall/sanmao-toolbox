# 用户、词典、知识库与待办 API

> 2026-12-28 起由 **Java Servlet 后端**（`backend/`，Tomcat 11，上下文 `/sanmao`）提供，数据只存在本地
> SQLite `database/users.db`，不上云。移动 App 仍通过工具网关 7801 访问这些路径时，工具网关会把
> `/api/*` 与 `/v1/todo/parse` 原样转发到 Java 后端。

## 启动

```powershell
# 仓库根目录：一键打包 + 部署 WAR + 启动工具网关 + Tomcat
powershell -ExecutionPolicy Bypass -File backend\run.ps1
```

手动方式、环境变量与完整接口列表见 [backend/README.md](../backend/README.md)。
数据库路径默认 `database/users.db`，可用 `MMBOX_DATABASE` 覆盖；建表脚本是 [database/schema.sql](../database/schema.sql)。

---

## 一、表结构

不是"一个用户一张表"，全部业务表都带 `user_id`（或通过外键归属用户），按账号隔离。

```sql
users          id, phone, username, pwd_salt, pwd_hash, created_at,
               last_login_at, last_login_ip, last_login_hint
sessions       token_hash, user_id, created_at, expires_at
place_alias    id, user_id, alias, meaning, created_at, updated_at     -- 旧兼容
lexicon_state  user_id, rev, updated_at
lexicon_entry  id, user_id, term, meaning, type, tags, version, ...    -- 地点词典
kb_doc         id, user_id, title, source, created_at
kb_chunk       id, doc_id, user_id, seq, text, embedding BLOB, created_at
todos          id, user_id, title, note, due_at, place, remind, mode, category,
               created_at, updated_at, completed_at, status, demo,
               suggestion_state, suggestion_content, suggestion_error_code,
               suggestion_trace, suggestion_created_at
app_settings   key, value, updated_at
```

- `place_alias` 为旧原型保留，新词典写入 `lexicon_entry`；同一用户 `term` 唯一。
- `todos` 每条待办同时保存最近一次建议的状态/内容/错误码/追踪信息。
- `app_settings` 是单例 key-value：`modelBase`、`modelName`、`gatewayBase`、`city`。

---

## 二、通用约定

- 业务错误：HTTP 200 + `{"ok":false,"error":{"code":"...","message":"...","retryable":false,"details":?}}`，客户端看 `error.code`。
- 需要登录的接口：`Authorization: Bearer <token>`；未登录返回 `UNAUTHORIZED`。
- 除 `settings`、`self-check`、`health` 外，`/api/*` 都需要登录。
- 移动端兼容的 `/v1/todo/parse` 可匿名调用；带 token 时会额外使用该账号词典辅助解析。

### 账号

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| POST | `/api/register` | 注册：`{phone, username, password}`；手机号 `1[3-9]\d{9}`，账号名 2–20 位可中文，密码 ≥ 8 位 |
| POST | `/api/login` | 登录：`{account, password}`（手机号或账号名），返回 token 与 user |
| POST | `/api/logout` | 注销当前 token |
| GET | `/api/me` | 当前用户 + 旧 `/api/aliases` 列表 |

`user.lastLoginHint` 由来源 IP 推断，只有 `本机 / 局域网 / 外部网络`。
错误码：`BAD_PHONE`、`BAD_USERNAME`、`WEAK_PASSWORD`、`PHONE_TAKEN`、`USERNAME_TAKEN`、`BAD_CREDENTIALS`、`UNAUTHORIZED`。

### 地点词典（/api/lexicon）

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/api/lexicon` | 整包快照 `{version, source:"user", updated_at, entries}` |
| POST | `/api/lexicon/entries` | 新增，body 带 `base_version`；`term` 1–20 字且唯一，`meaning` 1–80 字，`type` 六选一，`tags` 0–5 个（每个 1–12 字） |
| PUT（或 POST） | `/api/lexicon/entries/{id}` | 修改，带 `base_version`；实际有改动才使词条 `version` +1 |
| DELETE | `/api/lexicon/entries/{id}?base_version=...` | 删除 |
| GET/POST | `/api/aliases` | 旧接口兼容（读写同一份数据） |
| DELETE | `/api/aliases/{id}` | 旧接口兼容 |

- `type` 取值：`place`、`person`、`org`、`item`、`time_alias`、`other`；`time_alias` 的含义形如 `09:00` 或 `09:00-10:30`。
- 每次增删改把词库版本 `lex-YYYY-MM-DD-NN` 递增；版本过期返回 `LEXICON_CONFLICT` 并附最新快照（`details.current`）。
- 上限 500 条或 64KB，超出返回 `LEXICON_TOO_LARGE`。
- 其他错误：`LEXICON_INVALID`（`details.field` 指明字段）、`LEXICON_DUPLICATE_TERM`、`LEXICON_NOT_FOUND`。

### 知识库（/api/kb）

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/api/kb/documents` | 文档列表 `{documents:[{id,title,source,created_at,chunks}], embed:true/false}`；`embed` 表示当前是否启用向量模型 |
| POST | `/api/kb/documents` | `{title, text, source?}`；自动按 300 字/50 字重叠切片，按批（32 段/批）生成 embedding；返回 `{doc:{id,chunks,embedded}}` |
| POST | `/api/kb/search` | `{query, topK?}`，返回 `{mode:"vector"|"keyword", hits:[{id,docId,title,seq,text,score,mode}]}` |
| DELETE | `/api/kb/documents/{id}` | 删除文档及其片段 |

- 只接受纯文本（`.txt`/`.md` 内容）；单次正文上限 64KB，标题上限 100 字。
- **向量检索**：配置了 `embedModel` 时，上传的每段文本调用 `POST {embedBase}/v1/embeddings` 生成向量，以 Float32 小端 BLOB 存入 `kb_chunk.embedding`（当前模型 768 维，每条约 3072 字节）；检索时把 query 也向量化，按余弦相似度排序并返回 `mode:"vector"`。
- **关键词回退**：当 `embedModel` 为空、embedding 服务未加载/超时/返回异常，或某片段没有向量（旧数据、向量关闭时上传的文档）时，自动回退中文二元词 + 英文/数字词重合度检索（`mode:"keyword"`）。上传仍会成功，`embedded` 为实际生成向量的段数。
- 切片、检索都先按 `user_id` 过滤，查询永远只在自己的文档里；跨用户向量不参与排序。
- 目前的 embedding 模型是 `text-embedding-nomic-embed-text-v1.5`（LM Studio 本地加载）；中文短查询的语义区分度受模型本身限制，可替换为 `bge-m3` 等更强的模型（改 PC Web「连接与账号」或环境变量即可）。

### 待办与统计（/api/todos、/api/stats）

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/api/todos` | 当前账号全部待办（含 suggestion 字段） |
| POST | `/api/todos` | 新建：`{title, note?, dueAt?, place?, remind?, mode?, category?}` |
| GET | `/api/todos/{id}` | 单条待办 |
| PUT | `/api/todos/{id}` | 修改待办 |
| DELETE | `/api/todos/{id}` | 删除待办 |
| POST | `/api/todos/{id}/toggle` | 切换完成状态，返回更新后的待办 |
| POST | `/api/todos/{id}/advice` | 生成/重新生成建议并写回待办 |
| POST | `/api/todos/demo` | 添加 14 条示例待办（7 完成 / 7 未完成，含 2 条超期） |
| DELETE | `/api/todos/demo` | 清除当前账号的示例待办 |
| GET | `/api/stats` | `{total, done, open, overdue, completionRate, categories, activeCategories, topCategory, categoryCount, hasDemo}` |

- `remind` 取值 `notify` / `sound` / `alarm`；`mode` 取值 `daily` / `compact`；`category` 取值 `study` / `work` / `life` / `outing` / `other`。
- 建议生成流程：分类/日期/天气证据 → 请求模型返回结构化决策 → 校验 → 确定性渲染；模型或天气不可用时按契约降级并给出错误码，待办仍保留。
- 建议状态 `suggestion.state`：`pending` / `ok` / `stale`（待办修改后旧建议）/ `failed`。

### 一句话待办解析

- PC Web：`POST /api/parse`，body `{inputText}`，登录后调用；返回 `{ok:true, data: <todo-parse-v0.1>}`。
- 移动兼容：`POST /v1/todo/parse`，body `{input_text, lexicon?, ...}`，响应是 `todo-parse-v0.1` 顶层对象：
- 时间语义：只有模糊时段（如“明天中午”）而没有具体钟点时，返回 `time.status="ambiguous"`、`date` 保留、`time_start=null`、`overall_action="clarify"` 并追问“具体几点？”，不会把“中午”直接当成 12:00 或丢掉日期；只有日期没有时段（如“明天去银行”）才是 `time.status="ok"`、`time_start=null`。
- 知识库参与：解析前会检索当前账号知识库（向量/关键词）；主解析地点缺失时，再做一次知识库地点消歧，只有检索片段中出现相关候选店名/地点才填入 `location.value`，此时 `location.source="unknown"`，`location.evidence` 为程序回填的 `《标题》第N段`。知识库没有候选时保持 `location.status="missing"`，不编造；用户原话或词典中的地点优先。
- 建议引用：`AdviceService` 生成建议后，会用待办标题 + 地点检索当前账号知识库；地点出现在片段中时追加“**知识库推荐**：推荐去最近的「XX」。（来源：《标题》第N段）”。

```json
{
  "schema_version": "todo-parse-v0.1",
  "input_text": "明天上午9点去图书馆还书",
  "reference_now": "2026-12-28T18:25:13+08:00",
  "timezone": "Asia/Shanghai",
  "parse": {
    "overall_action": "create",
    "confidence": 0.95,
    "item": {"status": "ok", "value": "去图书馆还书"},
    "time": {"status": "ok", "expression": "明天上午9点", "date": "2026-12-29", "time_start": "09:00", "time_end": null, "is_relative": true, "need_clarification": false, "clarification_question": null},
    "location": {"status": "ok", "value": "图书馆", "source": "user_text", "evidence": "去图书馆"}
  }
}
```

模型调用失败或输出不合法时自动退化为规则解析；规则解析同样遵循“模糊时段先追问”的语义，并且不会把“吃米线”这类动作短语误当地点。契约副本见 `tools/schemas/todo-parse-v0.1.json`，Agent 侧使用说明见 `apps/random-alarm-toolbox`。

### 设置与自检

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/api/settings` | 返回 `{modelBase, modelName, gatewayBase, city, embedBase, embedModel}` |
| PUT | `/api/settings` | 保存上述设置到 `app_settings`（无需登录）；`embedBase` 留空沿用 `modelBase`，`embedModel` 留空关闭向量检索 |
| POST | `/api/self-check` | 探测模型 `/v1/models` 与工具网关 `/health`，返回 `{ok, model, gateway, advice, headline}` |

---

## 三、安全

| 项 | 做法 |
| --- | --- |
| 密码 | scrypt 派生（N=16384, r=8, p=1，64 字节）+ 每用户 16 字节随机盐，不存明文；与旧 Node 库兼容 |
| 密码比较 | `MessageDigest.isEqual`（等价于旧版 timingSafeEqual） |
| 会话 | 32 字节随机 token，库里只存 SHA-256，30 天过期；退出即删会话 |
| 返回体 | 不含 `pwd_hash` / `pwd_salt` |
| 数据隔离 | 词典、知识库、待办、统计全部按 `user_id` 查询/写入 |
| 网络 | 默认本地/局域网使用，不做公网暴露 |

已知缺口：没有登录失败次数限制、验证码、密码重置、多设备会话管理。

---

## 四、验证

重构时已执行的 HTTP 联调（临时脚本不提交）覆盖：

- 设置读写、自检（模型 + 工具网关）
- 注册、登录、`/api/me`、退出
- 待办创建、建议生成（真实模型 + 天气）、换一条、完成、统计、删除、示例数据添加/清除
- 一句话解析（真实模型）
- 词典新增/修改/删除（含版本）
- 知识库上传/列表/检索/删除
- 向量专项：1/3/40 段文档 embedding（40 段分两批）、语义查询 `mode:"vector"` 与余弦排序、`embedModel=""` 和 embedding 地址不可达时回退关键词、跨用户隔离、数据库 BLOB 长度 3072 字节、7801 代理向量检索
- 移动端旧配置经 7801 转发：登录、`/api/me`、词典、知识库、解析、天气、附近场所鉴权

重复验证请按 [backend/README.md](../backend/README.md) 启动后自行调用接口；
旧 `tools/user-api.test.mjs`、`tools/lexicon-api.test.mjs`、`tools/kb-api.test.mjs` 等 Node 网关测试已随旧后端移除。
