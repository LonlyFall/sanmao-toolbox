# 更新日志

格式参考 [Keep a Changelog](https://keepachangelog.com/zh-CN/1.1.0/)，
版本号遵循 [语义化版本](https://semver.org/lang/zh-CN/)。

**规矩**：每次功能性提交都要在 `[Unreleased]` 里加一笔；发版时把它提升为具体版本号，并打 `vX.Y.Z` 标签。

---

## [Unreleased]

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
