# 更新日志

格式参考 [Keep a Changelog](https://keepachangelog.com/zh-CN/1.1.0/)，
版本号遵循 [语义化版本](https://semver.org/lang/zh-CN/)。

**规矩**：每次功能性提交都要在 `[Unreleased]` 里加一笔；发版时把它提升为具体版本号，并打 `vX.Y.Z` 标签。

---

## [Unreleased]

### 重构（2026-12-28 Java Servlet 后端）

- 业务后端迁移到 Java Servlet 6.1（Tomcat 11）+ SQLite：`backend/` 接管账号、地点词典、知识库、待办 CRUD、统计、智能建议生成、一句话建单、连接设置与自检；数据库与建表脚本在 `database/`（新增 `todos`、`app_settings`），账号密码 scrypt 与旧库兼容
- 目录重组：`apps/pc-toolbox` → `frontend/pc-web`；PC Web 改为轻前端（只调用 `/sanmao/api/*`），由 Maven 打进 WAR，不再使用前端 store/harness/统计/解析 JS 业务模块，也不再需要 `serve-pc-web.mjs`
- 工具网关移到 `backend/tool-gateway/` 并裁剪为纯天气/附近场所服务（`/tools/get_weather`、`/tools/location/nearby`、`/health`），不读写业务数据库；为兼容未改动的移动 App，将 `/api/*` 与 `/v1/todo/parse` 透明转发到 Java 后端
- 移动 App 保留 `apps/random-alarm-toolbox` 不动（运行源码未改）；移除旧 `tools/` 下的 Node 业务网关、用户库、知识库、解析、旧建表与旧测试脚手架，以及 `apps/pc-toolbox`、`data/users.db`、1235 TCP 转发
- 新增 `backend/run.ps1` 一键打包/部署/启动；`backend/README.md`、`frontend/pc-web/README.md`、`backend/tool-gateway/README.md` 更新架构与启动说明
- 验证：Java HTTP 联调全通过；Puppeteer 真浏览器 E2E 全通过（0 控制台错误 / 0 异常 HTTP 响应）；移动端经 7801 转发的登录/词典/知识库/解析/天气/附近场所兼容测试全通过
- 知识库向量检索补齐：上传按 32 段/批调用 `/v1/embeddings`，Float32 小端 BLOB 存 `kb_chunk.embedding`，检索用余弦相似度（`mode:"vector"`）；向量模型不可用/片段无向量时按片段回退关键词；知识库列表返回 `embed` 标记；支持 768 维本地 `text-embedding-nomic-embed-text-v1.5`
- 修复长段落切片末尾反复产生递减碎片的问题（现在到达段落末尾立即停止）；设置页与 `app_settings` 新增 `embedBase`/`embedModel`，环境变量 `MMBOX_EMBED_BASE`/`MMBOX_EMBED_MODEL`（兼容旧 `EMBED_BASE`/`EMBED_MODEL`）；WAR 不再打包 `README.md`
- 修复一句话解析在模型返回“无地点”时因 `location.source=null` 触发 NPE、静默回退规则解析并把“去吃米线”误当地点的问题；地点不再误填“吃米线”
- 一句话解析补齐契约语义：只有模糊时段（如“明天中午”）时 `time.status=ambiguous`、保留已识别日期、`overall_action=clarify` 并追问“具体几点？”；规则兜底同步修复，且不再把动作短语当地点
- 一句话解析接入当前账号知识库向量检索：地点缺失时做知识库地点消歧，模型只从检索片段中找候选并返回片段编号，由程序回填真实 `evidence`（`《标题》第N段`）；无候选保持 `missing`，不编造
- 智能建议接入知识库：待办地点出现在当前账号知识库检索片段中时，建议末尾追加“**知识库推荐**：推荐去最近的「XX」。（来源：《标题》第N段）”

### 新增

- 电脑端 Web 版（`frontend/pc-web`）：桌面布局的待办与建议、一句话建单、统计、账号、地点词典、知识库、连接设置与连通性自检；现为调用 Java 后端的轻前端，静态文件打进 `sanmao.war`
- 模型侧 harness v0.2（#18）：Evidence 归一（facts / gaps / required_unknowns）、`todo-advice-v0.2` 决策 schema（无 `advice_text`）、`validateDecision` 语义校验、`renderDecision` 确定性渲染；client 接入后无数据/无时段时不再让模型写结论
- `common/agent/harness/`：`evidence.js`、`contract.js`、`validate.js`、`render.js`；设计与阈值见 `docs/HARNESS.md`
- `test/harness.test.mjs` 65 项；真模型严格全量：`contract-gate` 20 条 × 3 轮、`date-gate` 32 条 × 3 轮全部通过，见 `docs/reports/contract-gate-harness-v0.2-r1-r3.md`、`docs/reports/date-gate-harness-v0.2-r1-r3.md`
- 待办统计（App 前端）：新增 `pages/todo/stats.vue`（完成率环形图、完成状态条、人工分类完成率条形图）与列表页「待办概览」卡片；新增 `common/analytics/todo-stats.js` 纯函数；`todo-stats.test.mjs` 26 项；可载入 14 条示例数据，截图见 `packaging/verify/todo-stats.png`

### 变更

- 提示词 1.8.2 → **1.9.0**：模型只输出决策（verdict / focus_slots / evidence_ids / risks / actions / unknowns），正文由代码按事实插值
- `tools/mock-model-server.mjs` 支持返回 `todo-advice-v0.2` 决策；`test/location.test.mjs` 的假模型响应改为 v0.2
- 验收标准严格化（`contract-gate.mjs` / `date-gate.mjs`）：异常、漏查、误调、参数非法、幻觉、空泛、格式、分类、时段改写、schema 失败、降级、日期改写、决策校验失败、缺口未披露任一 > 0 即失败；新增决策级检查（verdict/unknowns/evidence/fallback）与数据缺口披露检查
- 决策调用 `temperature` 0.5 → **0**（贪心解码），保证结构化决策在严格门禁下可复现；严格口径首跑曾暴露 4 次偶发降级（unknown_mismatch / risk_unsupported / evidence_invalid ×2）
- 从归档报告重建 `docs/reports/date-evalset-v0.1.1.jsonl`（32 条，当前 resolver 逐条核对 32/32 一致）；`date-gate.mjs` 适配 harness v0.2 决策检查
- 待办新增人工 `category`（学习/工作/生活/出行/其他，旧数据迁移为“其他”）与 `completedAt`（勾选完成写入、取消清空）；编辑页提供分类 chips，统计仅从本机待办计算

### 修复

- 「出门学习」被判成室内（#14）：新增「去/到/前往 + 地点」「出门/出去/外出」判定，优先于"学习/开会"等室内动作词
- 分类结果此前只写 trace、没传给模型：用户消息新增「出行分类（系统判定，不得改判）」，prompt 1.8.2 / 契约 1.8.2
- 附录 B 的 user message 模板与实际实现对齐（dueAt、place、classify 三行）
- 一句话建单丢上下文（#14）：标题改为保留用户原话，不再被模型摘掉时间词
- 生成建议时把已定的提醒时间传给模型（用户消息新增「提醒时间（已定）」），避免只按「吃肠粉」推测
- 一句话页的模式切换移出操作行：与字数统计同一行，显示「● 日常格式 · 点此切换」，主按钮独占一行撑满

## [1.2.2] - 2026-12-14

### 变更（无行为变化）

- `common/agent/` 按职责拆分：`llm/`（提示词、循环、兜底）、`parse/`（日期、意图、一句话接口）、`api/`（用户、词库、知识库）
- `http.js` / `connectivity.js` 留在 `agent/` 作为共享底层；依赖方向 `llm → parse`、`api → http`
- 同步更新 App、`tools/`、文档中的导入路径；历史验收报告保持原样（不回改）

## [1.2.1] - 2026-12-14

### 修复

- **中文数字时间解析**（#14）：`早八`、`下午三点`、`七点半`、`十一点` 等此前一律识别不出
  - 新增 `cn2num`（八/十/十一/二十三），时钟正则接受中文数字
  - 日期词与时间词被逗号隔开时（"明天要早起，早八"），继续在同句找一次时段
  - 补充 9 条回归用例，date-resolver 测试 47 → 56 项

- 一句话建单页不能选日常/简洁（#14）：底部加模式切换，建单沿用所选模式
- 去掉「直接填表单」小字（#14）
- 建议卡片右侧增加「换一条」重新生成（#14）
- 权限自检补「定位权限」条目（#15）

## [1.7.0] - 2026-12-14

### 新增

- **待办编辑页**（`pages/todo/edit`）：标题、补充说明、时间、地点、提醒方式、建议模式都在这一页（#13）
- **待办提醒**：按待办时间用 AlarmManager 登记，支持三种方式——通知 / 提示音 / 闹钟（#11）
- 列表卡片显示时间、地点、模式标签与提醒方式（#13）
- 顶层右侧加「+」入口，设置移到其左侧（#13）

### 变更

- 顶部添加条与模式滑块从列表页移除，迁入编辑页
- 小组件点击直接进入新建待办页（#12）
- 勾选完成自动撤销提醒，重新打开则按原时间补登记
- 重启/更新后自动重排待办提醒

### 修复

- 构建脚本改为跟随 `JAVA_HOME` / `ANDROID_HOME`，工具链搬到 `A://env` 后仍可用

## [1.6.2] - 2026-12-12

### 修复

- 提示词 v1.7.2：v1.7.1 的「无法判断」话术成了漏查的借口，#6「后天去爬白云山」三轮都没调用工具
  - 明确"没有数据"只能在调用之后说
  - 说明 `time_slots` 为空 ≠ 没有天气数据，daily 的最高/最低温仍可用
- 契约升至 v1.7.2，App 1.1.11

## [1.6.1] - 2026-12-12

### 变更

- 契约与提示词升至 **v1.7.1**：补两条定性约束
  - 待办时段不在 `time_slots` 里时，不得做任何天气评价或比较
  - 没数据时用"无法判断该时段"，不下"适合/不适合"结论

### 记录

- v1.7.0 复测（r23–r25）三轮全过，**兜底次数 5/60 → 0/60**，模型层过关
- 残留问题：r23 #11 在无早晨数据时断言"早上降雨风险更低"，指标抓不到
- App 1.1.10

## [1.6.0] - 2026-12-12

### 变更

- 契约与提示词升至 **v1.7.0**：规则 4 由"不许编钟点"改为**白名单式**
- `get_weather` 响应新增 `time_slots`（hourly 里实际存在的时刻，无逐小时时为空数组）
- 起因：#11「明天早上跑 5 公里」在 v1.6.1 三轮里三轮都要客户端兜底，否定式措辞无效

### 新增

- `docs/EXPERIMENT.md` 改为本轮（r23–r25）的实验要求

### 修复

- 兜底后残留 `****` 空加粗，用户会直接看到星号（r21 #3）
- 空壳括号与加粗内侧空格一并收紧
- 模型没查天气却写出 `℃`/`%` 或「已为您查询」时，不再展示，改为提示重试（r21 #4）
- `docs/EXPERIMENT.md` 报告编号顺延为 r23–r25、第十一节

### 新增

- 客户端时刻兜底：回答里的 `HH:MM` 不在 `hourly[].time` 时，降级为上午/午后/傍晚（预计 fs，见 issue #6）
- 建议脚注在兜底触发时显示「时段已校正」

### 变更

- 判定器幻觉率改由单条 `verdict` 统计，避免与单条判定分叉（issue #7）

### 修复

- 判定器汇总口径：幻觉率只统计了数值、漏了时刻，导致「明细红、汇总绿」。改为与单条判定同源

## [1.5.0] - 2026-12-11

### 变更

- 提示词合并 v1.6.1：要求真的发出 tool_call、室内清单补全、「无法排除下雨风险」类定性猜测也禁止
- 契约升至 v1.6.1
- 判定器新增**时刻校验**：回答里的 `HH:MM` 必须在 `hourly[].time` 中，否则计幻觉

### 修复

- 旧判定器只校验带单位的数值，导致编造时段（如 `06:00-08:00`）仍判 pass

## [1.4.1] - 2026-12-11

### 变更

- 模式切换由两个按钮改为**滑块**：点击任一侧或左右滑动切换，默认日常

### 修复

- 客户端固定发送 `reasoning_effort: "none"` 强制关闭思考。模型重载后 LM Studio 的开关会失效，
  表现为「正文为空 + 耗时从 9s 涨到 56s」（实测 300 token 里 293 个是推理）

## [1.4.0] - 2026-12-11

### 新增

- 待办建议支持**关键词加粗**：提示词要求用 `**` 包住时段、温度、降水概率、结论词
- **简洁 / 日常**两种输出模式，可在待办页切换并记忆
  - 简洁：按「- 」分条，每条不超过 30 字
  - 日常：连贯叙述，关键词加粗
- 客户端解析 `**`；模型没给标记时，自动给时间、温度、百分比加粗兜底

### 变更

- 契约与提示词升至 v1.6.0

## [1.3.0] - 2026-12-10

### 新增

- **待办速览桌面小组件**：显示未完成数量与首条待办，点击进入应用
- 自适应图标（`mipmap-anydpi-v26`），避免在 OriginOS 等系统上被二次裁切

### 变更

- 应用图标由深底橙条改为白绿配色（`#E8F6EF` / `#157A52`）

## [1.2.0] - 2026-12-10

### 新增

- **用户库**：SQLite 存储账号，`scrypt` 派生密码 + 每用户随机盐，Bearer 会话 30 天过期
- **地点词典（L1）**：`alias` / `meaning`，同一用户的同名地点是更新而非新增
- **知识库（L2）**：文档切片（300 字 / 50 重叠）、向量与关键词双路检索、按 `user_id` 隔离
- `docs/USER-API.md`：接口、表结构、安全说明
- 测试：`user-api.test.mjs`（19 项）、`kb-api.test.mjs`（15 项）、`kb-vector.test.mjs`（6 项）

### 变更

- 工具网关新增 `/api/*` 用户接口，与天气工具共用 7801 端口
- 数据落盘到 `data/users.db`（已加入 .gitignore）

### 说明

- 原设想"每个用户建一张地点表"改为单表 + `user_id`，避免表数量随用户数增长

## [1.1.2] - 2026-12-10

### 修复

- 清单缺少 `INTERNET` 权限，原生 HTTP 请求直接报 `socket failed: EPERM`
- 补 `ACCESS_NETWORK_STATE`

## [1.1.1] - 2026-12-10

### 修复

- Android 9+ 默认禁止明文 HTTP，未声明 `usesCleartextTraffic` 导致局域网请求被拒
- 工具网关监听地址由 `127.0.0.1` 改为 `0.0.0.0`，否则手机连不上

### 新增

- `tools/tcp-forward.mjs`：LM Studio 只绑回环时的端口转发器

## [1.1.0] - 2026-12-10

### 新增

- 智能待办模块：列表、建议三态（生成中 / 正文 / 失败重试）、连接设置
- 原生异步 HTTP 桥，绕开 WebView 的 CORS 与明文混载限制
- 首页工具网格增加待办入口

## [1.0.0] - 2026-12-10

### 新增

- 随机闹钟：设定窗口内随机响铃，界面不显示抽中时刻
- 原生起铃 + 自动停止，广播接收器唤醒
- 响铃页、权限页、设置页
- 模型接入契约 v1.0.0，配套 Mock 服务与 20 条用例的验收脚本
