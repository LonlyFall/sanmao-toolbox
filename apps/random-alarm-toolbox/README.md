# 三猫工具箱 · App 开发与运行说明

本文件保留随机闹钟的早期说明与 Android 权限提示；其中 APK 文件名、截图和部分页面清单属于历史内容，不保证与当前构建产物一致。**当前项目版本、模块概览和常用开发/测试命令以仓库根目录 `README.md` 与 `docs/DEVELOPMENT.md` 为准**。当前 App 版本号见 `manifest.json`；不要把本文旧版 APK 当作最新安装包。

- App 工程：`apps/random-alarm-toolbox/`
- 平台：Android（uni-app）；H5 主要用于预览和算法实验
- 当前同时包含随机闹钟与智能待办；智能待办的接入契约见仓库根目录 `contract.md`

---

## 0. 直接装 APK

`dist/MMBox-1.1.0-debug.apk`（约 180 KB，debug 签名，Android 6.0+）

这是"uni-app 编译成 H5 + 原生 WebView 壳"的产物，功能与源码一致，且额外带了开机自恢复。
重新打包执行 `packaging/build-apk.ps1`，细节见 [`docs/APK.md`](docs/APK.md)。

想走 DCloud 官方运行时，用 HBuilderX 打开本目录 → 发行 → 原生 App-云打包（需登录）。

---

## 1. 跑起来

1. HBuilderX → 文件 → 打开目录 → 选 `random-alarm-toolbox`（认 `manifest.json`）。
2. 打开 `manifest.json` → 基础配置 → 点「重新获取」拿一个自己的 `appid`（当前是占位值）。
3. 手机开 USB 调试 → 运行 → 运行到手机或模拟器 → **Android App 基座（标准基座）**。
4. 首次进入按首页提示走一遍「权限自检」。
5. 打正式包：发行 → 原生 App-云打包 → 选 Android，用默认证书即可。

> `package.json` 只是为了让 `node test/*.mjs` 能跑，HBuilderX 打包时会忽略。
> 如果 HBuilderX 对项目类型有疑问，删掉它不影响 App 运行。

命令行自测（不需要 HBuilderX）：

```bash
node test/algorithm.test.mjs   # 43 项算法与边界断言
node test/syntax-check.mjs     # 抽出 .vue 的 script 做语法解析
```

浏览器打开 `demo/algorithm-lab.html` 可以拖动参数看分布直方图。

---

## 1.5 智能待办（1.1.0 新增）

首页第二个工具。待办文本不出局域网：

- 模型跑在电脑上（LM Studio / Ollama，OpenAI 兼容），手机只是客户端
- 天气由本机工具网关查询，Key 不放进 App
- 建议异步生成，先落库再出结果；三轮工具调用上限
- 首次使用先到 待办页 → 设置，填模型地址、网关地址、城市

协议与验收标准见仓库根目录 `contract.md`；`tools/` 下有 Mock 服务和验收脚本。

## 2. 权限清单（AndroidManifest 已写入）

| 权限 | 用途 | 缺失后果 |
| --- | --- | --- |
| `POST_NOTIFICATIONS` | 通知栏 / 锁屏提醒（13+ 运行时权限） | 只能靠应用内页面响铃 |
| `SCHEDULE_EXACT_ALARM` | Android 12+ 精确闹钟开关 | 降级为 ±10 分钟模糊提醒 |
| `USE_EXACT_ALARM` | 13+ 闹钟类应用自动授予精确能力 | 同上（上架 Google Play 需删除） |
| `USE_FULL_SCREEN_INTENT` | 锁屏全屏提醒（14+ 需单独授权） | 只显示普通通知 |
| `RECEIVE_BOOT_COMPLETED` | 开机后恢复闹钟 | 重启后需手动打开一次 App |
| `REQUEST_IGNORE_BATTERY_OPTIMIZATIONS` | 申请电池优化白名单 | 长待机可能被冻结 |
| `VIBRATE` / `WAKE_LOCK` | 振动、点亮屏幕 | 静音或黑屏响铃 |

**iQOO / vivo 还需要手动两步**（系统没有公开查询接口，App 只能跳转 + 让用户确认）：

1. 设置 → 应用与权限 → 权限管理 → **自启动** → 允许「三猫工具箱」
2. 设置 → 电池 → **后台耗电管理** → 允许「后台高耗电」

跳转入口在「权限自检」页，点「去开启」会依次尝试
`com.vivo.permissionmanager`、`com.iqoo.secure` 等厂商页面，失败则退回应用详情页。

---

## 3. 目录结构

```
random-alarm-toolbox/
├─ pages.json / manifest.json / App.vue / main.js
├─ pages/
│  ├─ index/index.vue          工具箱首页（状态卡 + 工具网格 + 权限横幅）
│  ├─ alarm/index.vue          随机闹钟：时间窗、分布图、开关、重复、下一次
│  ├─ alarm/settings.vue       策略与参数（滑块 + 实时预览）
│  ├─ alarm/ring.vue           全屏响铃页（贪睡 / 停铃 / 自动超时）
│  └─ permissions/index.vue    权限自检 + iQOO 指引 + 诊断信息
├─ components/density-chart.vue   canvas 概率密度图（带落点标注）
├─ common/
│  ├─ core/                    纯 JS，可被 Node 直接测试
│  │  ├─ sampler.js            通用逆变换采样器
│  │  ├─ strategies.js         四种随机策略 + 参数校验 + 缓存
│  │  ├─ planner.js            时间窗、跨零点、顺延、贪睡、防重复
│  │  └─ format.js             时间/文案格式化
│  ├─ store/                   配置模型、持久化、全局状态机
│  └─ native/                  plus.android 封装 + 权限编排
├─ test/                       算法自测与语法检查
├─ demo/algorithm-lab.html     浏览器算法实验室（不参与打包）
├─ packaging/                  APK 打包：h5 脚手架 + android 原生壳 + build-apk.ps1
├─ dist/MMBox-1.1.0-debug.apk  可直接安装的包
└─ extras/native-alarm/        可选原生增强的落地规格（默认不启用，见 DESIGN §8）
```

设计细节见 [`docs/DESIGN.md`](docs/DESIGN.md)。

---

## 4. 已知限制

1. **进程被杀后仍能响**：靠 `AlarmManager.setAlarmClock` 的 PendingIntent 拉起应用，
   这条路径系统会放行；但**没有常驻前台服务**，响铃页依赖应用启动。
2. **重启手机后**：AlarmManager 里的闹钟会清空。当前做法是「下次打开 App 时重新登记」，
   所以在没打开 App 之前不会响。要彻底解决需要 `BOOT_COMPLETED` 广播接收器（见 `extras/`）。
3. **强省电策略**：OriginOS 的「后台高耗电」如果设成限制，任何第三方闹钟都可能延迟。
   重要场合建议同时设一个系统闹钟兜底。
4. **免打扰**：闹钟通道无法绕过 DND（需要通知策略访问权限，普通应用拿不到）。
5. **H5 / iOS**：只能预览抽签与界面，不会真正响铃。

---

## 5. 加一个新工具

1. 在 `pages/` 下新建页面，`pages.json` 注册（`navigationStyle: custom`）。
2. 首页 `tools` 数组加一项（`ready: true` + `url`），图标用单个汉字 + 底色即可。
3. 需要持久化就在 `common/store/` 里加一个独立 key，**不要复用闹钟的配置对象**。
4. 需要原生能力时在 `common/native/` 下新增模块，页面只调封装后的函数。

工具箱本身不引入路由框架、不引入 UI 库——页面数量少时，原生 `navigateTo` 足够，
每多一个依赖都会让「低资源占用」这个定位变得可疑。
