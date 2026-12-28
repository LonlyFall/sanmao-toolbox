# 三猫工具箱 · 电脑端 Web（frontend/pc-web）

轻前端：只负责页面与交互，**不再引用 `common/store`、harness、统计或解析的 JS 业务模块**。
账号、地点词典、知识库、待办、统计、智能建议、一句话建单、连接设置全部调用
Java Servlet 后端接口（同源 `/sanmao/api/*`）。后端实现见 [backend/README.md](../../backend/README.md)。

## 功能

- 待办工作台：待办概览、新建/编辑/删除、完成勾选、建议生成/换一条/重试、一句话建单
- 待办统计：完成率、待完成/已超期、分类完成率、完成状态、示例数据
- 地点词典：同步、新增、编辑、删除、版本冲突处理
- 知识库：文档列表、上传 `.txt`/`.md` 或粘贴正文、**向量检索（余弦）+ 关键词回退**、删除；上传后提示已生成向量的段数
- 连接与账号：模型/网关/城市设置、向量模型地址/模型名（保存在后端 `app_settings`）、连通性自检、登录/注册/校验/退出
- 提醒：保存提醒方式与时间；浏览器页面打开期间可发通知/提示音

## 启动

PC Web 静态文件已经由 Maven 打进 `backend/target/sanmao.war`，不需要单独的前端服务：

```powershell
# 仓库根目录；启动 Java 后端 + 工具网关（见 backend/README.md）
powershell -ExecutionPolicy Bypass -File backend\run.ps1
```

浏览器打开：<http://127.0.0.1:8080/sanmao/>

首次使用在「连接与账号」登录（或注册）后即可使用待办/统计/词典/知识库；
模型地址、工具网关地址等设置由后端保存，默认 `http://127.0.0.1:1234` 与 `http://127.0.0.1:7801`，
启动前请确认 LM Studio 与工具网关已就绪；知识库向量检索需要 LM Studio 加载
`text-embedding-nomic-embed-text-v1.5`（向量模型地址留空表示沿用模型地址）。点「保存并自检」可检查模型与工具网关连通性。

## 数据与安全

- 业务数据（账号、token 会话、词典、知识库、待办、建议、设置）全部保存在后端 `database/users.db`。
- 浏览器 `localStorage` 只缓存登录 token 与当前用户信息（`mmbox_pc_token_v1` / `mmbox_pc_user_v1`），
  方便刷新后保持登录；不再保存待办/词典/知识库等业务数据。
- 模型与天气 API Key 只在 `backend/tool-gateway/env.local`，前端不保存密钥。
- 旧的 `localStorage` 待办数据不会自动迁移到后端；登录后端账号后读取的是该账号在数据库里的待办。

## 与移动端差异

- 手机端 Android 系统闹钟/后台提醒/桌面小组件/权限自检仍由手机 App 提供；
  电脑端提醒仅在页面打开时生效（浏览器通知 + 提示音）。
- 移动 App 仍保留在 `apps/random-alarm-toolbox`，其旧网关地址（7801）通过工具网关透明转发兼容 Java 后端。
- 电脑端首次使用需要登录一次；未登录只能查看连接设置与做连通性自检。
