# APK 说明

成品：`dist/MMBox-1.1.0-debug.apk`（约 180 KB，debug 签名，可直接安装）

---

## 1. 这个 APK 是怎么来的

它**不是** DCloud 运行时打的包，而是：

```
uni-app 源码  ──uni build──►  H5 静态产物  ──►  assets/www
                                                    │
                                     MainActivity（WebView + 资源拦截）
                                                    │
                                     window.MMBoxNative（JSON 桥）
                                                    │
                        AlarmScheduler / AlarmReceiver / BootReceiver
```

原因很实际：HBuilderX 云打包必须登录 DCloud 账号，无法由脚本代劳；而这条链路完全本地可复现，
还顺带补上了云打包没有的 `BOOT_COMPLETED` 接收器（重启后闹钟自恢复）。

**功能上是同一套代码**：随机算法、五个页面、权限流程、贪睡、通知全都在这份 H5 里跑，
原生只负责"闹钟、通知、振动、权限、开机恢复"。

### 与 HBuilderX 云打包的差别

| | 本 APK（WebView 壳） | HBuilderX 云打包 |
| --- | --- | --- |
| 运行时 | WebView + 自写桥 | DCloud 原生运行时 |
| 包体积 | 190 KB | 约 6~10 MB |
| 重启自恢复 | ✅ 有 BootReceiver | ❌ 默认没有 |
| 后续改代码 | 需重新执行打包脚本 | HBuilderX 里重新发行 |
| 上架应用市场 | ❌ debug 签名 | ✅ 可配正式签名 |
| 登录要求 | 无 | 必须登录 DCloud |

---

## 2. 安装

```bash
adb install -r dist/MMBox-1.1.0-debug.apk
```

或把 APK 传到手机点击安装（需允许"安装未知来源应用"）。

首次打开后按首页提示进「权限自检」，iQOO 还需要手动开自启动（系统没有查询接口）。

---

## 3. 重新打包

```powershell
powershell -ExecutionPolicy Bypass -File packaging\build-apk.ps1
```

脚本做四件事：同步 uni-app 源码 → `uni build` 出 H5 → 拷进 `assets/www` → Gradle 打包。

产物名取自 `app/build.gradle` 的 `versionName`（`MMBox-<版本>-debug.apk`）；
首页底部的版本号由 `PackageManager` 读取实际安装版本，不会和包里的对不上。
发布新版本只需要改 `app/build.gradle` 与 `manifest.json` 两处版本号。

依赖（脚本顶部可改）：

| 项 | 路径 |
| --- | --- |
| JDK | `C:\environment\java\jdk-21` |
| Gradle 8.7 | `C:\Android\gradle-8.7` |
| Android SDK | `C:\Android\sdk`（写在 `local.properties`） |
| H5 工程 | `packaging/h5`（首次会自动 npm install） |
| 原生工程 | `packaging/android` |

> **项目路径必须是纯英文。** AGP 会直接拒绝含中文的路径
> （`Your project path contains non-ASCII characters`）。
> 脚本启动时会先做一次检查，路径不合法就直接报错，不会让你等一分半才失败。

---

## 4. 装到手机后建议这样验

1. 首页顶部应显示 `vivo V2309A` 之类的机型，而不是"预览模式"——说明桥通了。
2. 设一个 3 分钟后的窗口（比如现在 15:10，就设 15:10–15:15），锁屏等它响。
3. 响铃页应能点亮屏幕、播放系统闹铃、振动；点"我起来了"停止。
4. **重启手机，不要打开 App**，等到点看是否响——这一条验证 `BootReceiver`。
5. 权限页最下方的诊断信息里，"调度方式"应显示"系统闹钟（最可靠）"。

任一条不对，把现象告诉我，我按对应环节查。

---

## 5. 已知限制

- **debug 签名**：不能上架，也不能覆盖安装别的签名的同包名应用。要正式签名得自己生成 keystore 并在 `app/build.gradle` 里配置。
- **锁屏会显示"下一个闹钟"**：这是 `setAlarmClock` 的系统行为，屏蔽它会导致 vivo 不投递（实测）。
  App 内不显示抽中时间，但系统层无法隐藏。
- **铃声**：默认跟随系统闹铃；如果铃声是本地下载的音频，用 设置 → 响铃 → 铃声 → 选择，
  通过系统文件选择器授权（SAF 持久读权限），不需要申请媒体库权限。
  存在 `SharedPreferences` 的 `tone_uri` 里，响铃时优先使用。
- **首屏约 300ms 白屏**：WebView 初始化开销，已用浅色 `windowBackground` 过渡。
- **页面是 H5**：滚动和动画不如原生，但这个 App 只有五个静态页面，实测无感。
- **免打扰**：仍然绕不过，系统限制，和云打包版本一样。

---

## 6. 源码位置

- uni-app 源码：仓库根目录（`pages/`、`common/`、`components/`）
- 原生壳：`packaging/android/`（`MainActivity`、`NativeBridge`、`AlarmScheduler`、两个 Receiver）
- H5 构建脚手架：`packaging/h5/`（`package.json`、`vite.config.js`，`src/` 与 `dist/` 由脚本生成）
- 成品：`dist/MMBox-1.1.0-debug.apk`

整个打包链路都在仓库里，`packaging/h5/src`、`packaging/android/app/build` 这些生成目录已写进 `.gitignore`。
