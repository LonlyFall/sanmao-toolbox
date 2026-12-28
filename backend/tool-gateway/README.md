# backend/tool-gateway · 天气与附近场所工具服务

从旧 `tools/tool-gateway.mjs` 裁剪出来的**纯工具服务**（Node.js 22+）：

- `POST /tools/get_weather`：城市 + 日期 + `daily`/`hourly`，调用和风 / Open-Meteo / 高德并规范化输出
- `GET /tools/location/nearby`：GPS 坐标 + 半径，调用高德坐标转换与周边搜索
- `GET /health`：健康检查（移动 App 的「连通性自检」会打这里）
- 固定的 fixture 数据开发模式（`--fixture` 或 `FIXTURE=1`）

**不读写业务数据库，不处理账号、词典、知识库、待办、统计、建议或解析。**
数据库与全部业务接口在 Java Servlet 后端（`backend/`）。

为了兼容未改动的移动 App（它把 7801 当业务网关），本服务会把以下路径**原样转发**给 Java 后端：

- `/api/*`（账号、词典、知识库、待办、统计、附近场所 `GET /api/location/nearby` 等）
- `/v1/todo/parse`

转发目标由 `MMBOX_BACKEND_BASE` 指定，默认 `http://127.0.0.1:8080/sanmao`。转发只搬运 HTTP 请求/响应，
不解析业务 JSON、不落库；业务错误、鉴权、数据库都在 Java 后端。

## 启动

```powershell
# 在仓库根目录；也可以用 backend/run.ps1 一并启动
node backend/tool-gateway/tool-gateway.mjs --port 7801
```

其他参数：

```powershell
node backend/tool-gateway/tool-gateway.mjs --port 7801 --fixture       # 固定天气数据，调试用
node backend/tool-gateway/tool-gateway.mjs --port 7801 --host 127.0.0.1  # 只监听本机
node backend/tool-gateway/tool-gateway.mjs --selftest                   # 起临时端口打 5 次后退出
```

默认监听 `0.0.0.0`（手机需要局域网访问）；只想本机调试时加 `--host 127.0.0.1`。

## 密钥与配置

同目录的 `env.local` 会在启动时自动读取（已 gitignore；可复制 `env.local.example`），已存在的环境变量优先。

| 变量 | 说明 |
| --- | --- |
| `QWEATHER_KEY` | 和风天气 Key（可选；有则优先，逐小时 + 降水概率） |
| `QWEATHER_HOST` | 和风新账号的专属 API Host（形如 `xxxxxx.re.qweatherapi.com`） |
| `AMAP_KEY` / `AMAP_WEB_SERVICE_KEY` | 高德 Web 服务 Key（附近场所需要；天气可选） |
| `WEATHER_PROVIDER` | `auto`（默认）/ `qweather` / `openmeteo` / `amap` / `fixture` |
| `OPEN_METEO=0` | 关闭免 Key 的 Open-Meteo 兜底 |
| `FIXTURE=1` | 强制 fixture |
| `MMBOX_BACKEND_BASE` | 业务接口转发目标，默认 `http://127.0.0.1:8080/sanmao` |
| `PORT` / `HOST_BIND` | 默认端口 7801 / 监听 0.0.0.0 |

无任何 Key 时默认用 Open-Meteo（免注册，带逐小时和降水概率）；高德只用于附近场所与可选天气兜底。

## 与旧网关的差异

| 旧 `tools/tool-gateway.mjs` | 新 `backend/tool-gateway/tool-gateway.mjs` |
| --- | --- |
| 同进程处理 `/api/*` 用户/词典/知识库、解析、天气 | 业务接口由 Java Servlet 处理，本服务仅透明转发 |
| 直接打开 `data/users.db` | 不打开任何数据库 |
| `/health` 带 `todoParse` 等字段 | `/health` 只报告工具服务状态（`role: tool-gateway`） |
| `/v1/todo/parse` 由 Node 解析 | 转发到 Java 的 `/v1/todo/parse` |
