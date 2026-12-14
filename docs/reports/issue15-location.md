# #15 定位权限交付与验证报告

- 报告日期：2026-12-14
- 功能提交：`对应提交`（`feat: 前台单次定位与待办地点链路 (#15)`），本地提交，未 push、未改 GitHub issue。
- 归档提交：本报告随归档提交入库；`dist/` 在 `.gitignore` 内，安装包只落盘不入库。
- 安装包（仓库约定目录）：`apps/random-alarm-toolbox/dist/MMBox-1.2.0-debug.apk`（即 #15 最新包）
  - 大小：358,402 字节
  - SHA-256：`2AFD59308BCEA66BB1FC01337AA2D0DD3C0FD29DCD6AB87E19809CD47058EBAA`
  - 构建：`BUILD SUCCESSFUL in 14s`（H5 `DONE Build complete.`，Gradle `assembleDebug`）
  - 清单实测（aapt）：version 1.2.0 / code 17，minSdk 23，targetSdk 34；仅新增 `ACCESS_FINE_LOCATION`、`ACCESS_COARSE_LOCATION`，无后台定位权限。

## 做了什么

1. **原生前台单次取点**
   - `MainActivity.java`：用户点「使用当前位置」才请求权限（FINE+COARSE）；Android 12+ 只给 COARSE 时走网络定位并标为 `coarse`；处理拒绝授权、定位关闭、12 秒超时、无服务等失败；成功后用系统 `Geocoder` 尝试取地址，失败返回坐标。
   - `NativeBridge.java`：新增 `location` 单次调用及 `location_fine / location_coarse / location` 权限查询，回调 `window.__mmBoxLocation`。
   - `android-shell.js` / `android-plus.js` / `android.js`：统一异步接口；无原生或非 Android 返回 `UNSUPPORTED`，不抛异常。
   - `common/location/current.js`：结果归一（地址为空时用“当前位置（纬度, 经度）”兜底）、错误文案、超时兜底、常用地点合并与优先级判定。
2. **App 端入口与降级**
   - `pages/todo/edit.vue` 的「在哪里」字段新增「使用当前位置」、隐私说明、当前位置候选卡片（显示“较精确位置/大致位置”、精度）与常用地点快捷选择。
   - 拒绝/关闭/超时/无原生时仍留在表单，可直接手填或点常用地点继续，流程不中断。
   - 手填、常用地点、一句话解析/词典结果永远优先于 GPS；异步取点返回时若用户已填/已选地点，只显示候选卡片，不覆盖 `place`；只有地点为空或原本来自 GPS 候选时才自动填入。
   - 仅内存保存候选坐标用于本次展示，不写入待办、本地存储或历史轨迹。
3. **地点交给智能体链路**
   - `todo-store` 原有 `place` 字段随待办保存；`pages/todo/index.vue` 调用 `agent.suggest` 时传入 `place: todo.place`。
   - `client.js` / `prompt.js`：有地点时在用户消息追加 `地点：xxx`（无地点时消息与原来一致）；`advice.js` 允许正文出现地点里的数字/时刻，不误判为天气幻觉。

## 用户怎么用

1. 新建或编辑待办，在「在哪里」点「使用当前位置」；首次会弹系统定位权限。
2. 允许后显示当前地点候选：地点为空时自动填入，可修改；已有手填/解析/常用地点时保留原值，只展示候选，需主动点「填入地点」才替换。
3. 系统只给大致位置时仍可用，卡片会标「大致位置」；定位被拒绝、关闭或超时会给出可操作提示，可继续手填或点「常用地点」。
4. 保存后，待办地点进入生成建议请求（模型用户消息含地点）。

## 隐私文案与安卓版本口径

- 文案原文（逐字）：定位仅在你主动使用“使用当前位置”时于前台单次获取，用于补全待办地点并交给智能体生成建议；不会在后台定位，也不会保存行动轨迹。拒绝授权仍可手填地点或选择常用地点。
- 落点：`common/location/current.js` 的 `PRIVACY_TEXT` 常量；编辑页「在哪里」按钮下方 `.privacy-note` 常驻显示（`pages/todo/edit.vue`）。
- Android：`compileSdk 34 / targetSdk 34 / minSdk 23` 不变；仅声明前台 `ACCESS_FINE_LOCATION`、`ACCESS_COARSE_LOCATION`，未声明后台定位、未新增前台服务或轨迹存储。

## 改动文件（提交 对应提交）

- 新增：`common/location/current.js`、`test/location.test.mjs`
- 修改：`common/native/android.js`、`common/native/android-shell.js`、`common/native/android-plus.js`、`manifest.json`
- 修改：`pages/todo/edit.vue`、`pages/todo/index.vue`、`common/agent/client.js`、`common/agent/prompt.js`、`common/agent/advice.js`
- 修改：`packaging/android/app/src/main/java/com/sanmao/toolbox/MainActivity.java`、`NativeBridge.java`、`packaging/android/app/src/main/AndroidManifest.xml`
- 构建同步：`packaging/android/app/src/main/assets/www/**`（H5 构建产物入库，与仓库既有约定一致）

## 定向测试与构建结果

- `node test/location.test.mjs`：**36 PASS / 0 FAIL**
  - 隐私文案逐字一致；成功带地址/无地址坐标兜底；COARSE 不崩；非法坐标、拒绝、关闭、超时、无原生均有可操作降级提示。
  - 单次请求只调用一次；原生不返回时 JS 超时；H5/非 Android 返回 `UNSUPPORTED`。
  - 优先级：手填/常用/解析地点均不被 GPS 覆盖；空地点才自动填入；原为 GPS 候选可刷新。
  - 智能体链路：`buildUserMessage` 含 `地点：图书馆三楼`，`agent.suggest` 携带地点并正常返回建议。
  - 清单约束：仅 FINE+COARSE，无 `ACCESS_BACKGROUND_LOCATION`；编辑页 payload 不含坐标；原生覆盖权限/关闭/超时/大致位置/地理编码。
- `node test/syntax-check.mjs`：`checked 141 files, 0 syntax errors`
- `node test/advice.test.mjs`：`PASS 29 / FAIL 0`（改动相关回归）
- `powershell -ExecutionPolicy Bypass -File packaging/build-apk.ps1`：H5 构建成功，Gradle `BUILD SUCCESSFUL`。
- 未跑全量回归、未跑模型三轮评测。

## 未验证项（本机无 adb 真机，不报通过）

- 真机 Android 6–14 运行时权限弹窗与拒绝/再次询问流程。
- Android 12+ 仅授予大致位置（COARSE）时的实际系统定位结果与精度展示。
- 真机 GPS/网络定位首次取点耗时、定位关闭提示、12 秒超时提示、系统地理编码联网/失败坐标兜底。
- APK 内页面实际渲染截图与手点交互（仅完成代码/单测/构建与清单检查）。
- 本次未重跑 H5 冒烟截图。

## 复现命令

```powershell
cd %MMBOX_HOME%\apps\random-alarm-toolbox
node test/location.test.mjs
node test/advice.test.mjs
node test/syntax-check.mjs
powershell -ExecutionPolicy Bypass -File packaging\build-apk.ps1
```
