# 三猫工具箱 · MMBox

三猫工具箱是一个面向 Android 的 uni-app 工具集合，当前包含随机闹钟与智能待办两个模块，并提供一套本地大模型接入、天气工具、用户库和知识库的配套脚手架。

- **随机闹钟**：在指定时间窗口内按可配置策略随机定时响铃，界面不直接显示抽中的时刻。
- **智能待办**：结合本地运行的 OpenAI 兼容大模型与天气数据生成可执行建议，待办文本与密钥不离开局域网。
- **用户与知识库**：使用 SQLite 保存账号、地点词典和用户隔离的文档知识，支持向量与关键词双路检索。
- **契约验收**：提供 20 条测试用例和真模型/真数据检查工具，可量化工具调用与回答质量。

> 版本号与更新记录见 [CHANGELOG.md](CHANGELOG.md)，当前版本见文末「最近更新」。

## 功能概览

### 随机闹钟

- 在「最早时间」到「最晚时间」窗口内随机选择响铃时刻
- 支持偏后钟形分布等随机策略与参数配置
- 支持贪睡、重复计划、响铃页和权限自检
- Android 支持精确闹钟、开机恢复广播和自启动引导
- H5 可用于界面预览与算法实验，无法真正唤起系统闹钟

### 智能待办

- 待办保存到本机，异步生成建议并支持失败重试
- 手机通过局域网访问电脑上的 LM Studio、Ollama 或其他 OpenAI 兼容服务
- 工具网关按需查询天气；密钥只保存在电脑的本地环境配置中
- 支持和风、Open-Meteo、高德及 fixture 固定数据来源
- 支持用户账号、Bearer 会话、地点词典和知识库文档
- 待办统计：App 内展示完成率环形图、完成状态与人工分类的完成率分析，可载入示例数据演示

## 快速开始

### 环境要求

- Android / uni-app：HBuilderX
- 本地脚手架：Node.js 22+
- APK 打包：JDK 17+、Android SDK、Gradle 8.7+
- 智能待办模型：任一 OpenAI `/v1/chat/completions`兼容服务

### 在 HBuilderX 中运行 App

1. 使用 HBuilderX 打开 `apps/random-alarm-toolbox`。
2. 在 `manifest.json` 中重新获取或配置自己的 `appid`。
3. 连接 Android 手机并运行到标准 App 基座。
4. 首次进入后按提示完成通知、闹钟和厂商后台权限自检。

不依赖第三方 UI 或路由框架；详细说明见 [应用 README](apps/random-alarm-toolbox/README.md)。

### 打包 APK

```powershell
powershell -File apps/random-alarm-toolbox/packaging/build-apk.ps1
```

打包产物默认输出到 `apps/random-alarm-toolbox/dist/`。

### 启动智能待办服务

先复制环境变量示例并填写需要的密钥：

```bash
cp tools/env.local.example tools/env.local
```

启动天气工具网关与用户/知识库接口（默认监听 `7801`）：

```bash
node tools/tool-gateway.mjs --port 7801
```

也可以直接使用固定数据完成端到端开发：

```bash
node tools/tool-gateway.mjs --fixture --port 7801
```

然后在 App 的「智能待办 → 设置」中填写：

- 模型地址：例如 `http://<电脑局域网IP>:1234/v1`
- 工具网关地址：例如 `http://<电脑局域网IP>:7801`
- 城市名称：例如 `深圳`

如果 LM Studio 只监听 `127.0.0.1`，可启动端口转发：

```bash
node tools/tcp-forward.mjs --listen 0.0.0.0 --listen-port 1235 --target-port 1234
```

Windows 可直接运行：

```bat
tools\start-services.bat
```

### 电脑端 Web 版

在电脑浏览器里使用与手机 App 相同的智能待办功能（待办、建议、统计、账号、词典、知识库）：

```powershell
node tools/serve-pc-web.mjs
```

打开 `http://127.0.0.1:5174/apps/pc-toolbox/`。连接设置中模型地址填 `http://127.0.0.1:1235`，工具网关填 `http://127.0.0.1:7801`。详见 [apps/pc-toolbox/README.md](apps/pc-toolbox/README.md)。

## 验收与测试

运行模型契约验收：

```bash
node tools/contract-test.mjs --base http://127.0.0.1:1234 --model qwen3.5-9b
```

常用本地测试：

```bash
node tools/agent-loop.test.mjs
node tools/user-api.test.mjs
node tools/kb-api.test.mjs
node tools/kb-vector.test.mjs
node tools/live-check.mjs --todo "明天记得去跑步"
```

App 算法与语法测试：

```bash
node apps/random-alarm-toolbox/test/algorithm.test.mjs
node apps/random-alarm-toolbox/test/syntax-check.mjs
```

契约验收会检查漏查率、误调率、幻觉率、空泛率、参数合法率和格式合规率，并生成报告到 `docs/reports/`。

## 用户与知识库接口

工具网关在同一个端口上提供：

- 天气工具：`POST /tools/get_weather`
- 健康检查：`GET /health`
- 用户与地点接口：`/api/*`
- 知识库接口：`/api/kb/*`

数据使用 SQLite 保存到 `data/users.db`，只包含本地运行所需的账号、会话、地点词典和文档切片。接口、表结构及安全说明见 [用户 API 文档](docs/USER-API.md)。

## 仓库结构

```text
apps/random-alarm-toolbox/   uni-app 工程与 Android 打包壳
tools/                       模型、天气、用户库、知识库与验收脚本
docs/                        接口文档与验收报告
contract.md                 智能待办模型接入契约
CHANGELOG.md                版本更新记录
智能待办_模型选型与接口要求.md  模型选型说明
```

## 相关文档

- [开发手册（构建 / 测试 / 发版）](docs/DEVELOPMENT.md)
- [应用开发与 Android 权限说明](apps/random-alarm-toolbox/README.md)
- [工具脚手架使用说明](tools/README.md)
- [智能待办接入契约](contract.md)
- [模型侧 harness v0.2（Evidence / 决策 / 校验 / 渲染）](docs/HARNESS.md)
- [用户与知识库 API](docs/USER-API.md)
- [更新日志](CHANGELOG.md)

## 安全与隐私

- 模型和天气服务可全部运行在局域网内。
- 密钥应放在 `tools/env.local`，该文件已加入 `.gitignore`。
- 数据库与用户数据位于 `data/`，默认不提交到仓库。
- 不要把真实密钥、Token、数据库或个人待办提交到公开仓库。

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
