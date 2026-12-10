# 三猫工具箱 · MMBox

一个自用的 Android 工具箱（uni-app + 原生壳），目前有两个模块：

- **随机闹钟** — 在设定窗口里随机挑一个时刻响铃，用于午睡，界面不剧透时间
- **智能待办** — 记录待办后，由**跑在电脑上的本地大模型**结合天气给出可执行建议

模型不上手机：手机通过局域网调电脑上的 OpenAI 兼容服务，待办文本不出局域网。

---

## 结构

```
apps/random-alarm-toolbox/      uni-app 工程 + Android 打包壳
  common/agent/                 提示词、ReAct 循环、传输层
  common/store/                 待办与配置的本地存储
  pages/alarm/                  闹钟页、设置、响铃页
  pages/todo/                   待办列表、连接设置
  packaging/                    构建脚本、Android 工程、H5 冒烟测试

tools/                          模型侧的接入与验收工具
  mock-model-server.mjs          假的 OpenAI 兼容服务
  tool-gateway.mjs               天气工具网关（和风 / Open-Meteo / 高德）
  contract-test.mjs              20 条用例的契约验收
  agent-loop.test.mjs            ReAct 循环端到端测试
  live-check.mjs                 真模型 + 真数据的单条抽查
  tcp-forward.mjs                LM Studio 默认只绑回环时的转发器
  user-store.mjs                 用户库（SQLite）：账号、会话、地点词典
  user-api.test.mjs              用户接口测试
  kb.mjs                         文档切片与检索（向量 / 关键词双路）
  kb-api.test.mjs                知识库接口测试
  kb-vector.test.mjs             向量检索链路测试

contract.md                     模型接入契约（接口、提示词、验收标准）
docs/USER-API.md                用户与地点词典接口说明
docs/reports/                   验收报告
```

---

## 打包 APK

需要 JDK 17+、Android SDK、Gradle 8.7、Node 22。

```bash
powershell -File apps/random-alarm-toolbox/packaging/build-apk.ps1
```

产物输出到 `apps/random-alarm-toolbox/dist/`。

## 跑智能待办

电脑上先起模型服务（LM Studio / Ollama，OpenAI 兼容），再起工具网关：

```bash
# 和风（中国 3–5 km，需要专属 API Host）
QWEATHER_KEY=xxx QWEATHER_HOST=xxxx.re.qweatherapi.com node tools/tool-gateway.mjs --port 7801

# 没有 Key 也能跑，用 Open-Meteo
node tools/tool-gateway.mjs --port 7801
```

App 里：智能待办 → 设置，填模型地址、工具网关地址、城市。

密钥只放在本机 `tools/env.local`（已被 .gitignore 排除），不进仓库。

## 验收

```bash
node tools/contract-test.mjs --base http://127.0.0.1:1234 --model qwen3.5-9b
```

六项指标：漏查率、误调率、幻觉率、空泛率、参数合法率、格式合规率。详见 `contract.md`。

---

## 说明

- `.workbuddy/` 是个人工作笔记，不随仓库发布
- 天气数据源可切换：和风 → Open-Meteo → 高德 → 内置 fixture，`coverage`/`missing` 会如实告诉模型这次拿到了什么
