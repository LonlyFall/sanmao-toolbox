# 用户与地点词典 API

跑在**电脑上**（和工具网关同进程、同端口），数据只存在本地 SQLite，不上云。

```bash
node tools/tool-gateway.mjs --port 7801
# 数据库默认在 data/users.db，可用 MMBOX_DATA 指向别的目录
```

---

## 一、表结构

三张表，不是一个用户一张表。

```sql
users        id, phone, username, pwd_salt, pwd_hash, created_at,
             last_login_at, last_login_ip, last_login_hint
sessions     token_hash, user_id, created_at, expires_at
place_alias  id, user_id, alias, meaning, created_at, updated_at
```

### 为什么不为每个用户建一张地点表

"一个用户一张表"看起来直观，但代价是：

- 用户多了就是几十上百张同结构的表，查"所有用户的某个地点"要拼表名
- 加一个字段（比如 `category`）要给每张表都改一遍
- 删用户要删表，事务和外键都不好处理

`place_alias` 加 `user_id` 一行搞定，还自带 `(user_id, alias)` 唯一约束，
同一用户的同名地点是**更新**而不是新增。真实项目里没人按用户分表。

---

## 二、接口

业务错误一律 HTTP 200 + `{"ok":false,"error":{"code":"...","message":"..."}}`，
客户端只看 `error.code`。

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| POST | `/api/register` | 注册 |
| POST | `/api/login` | 登录，返回 token |
| POST | `/api/logout` | 注销当前 token |
| GET | `/api/me` | 当前用户 + 地点词典 |
| GET | `/api/aliases` | 地点列表 |
| POST | `/api/aliases` | 新增或更新地点 |
| DELETE | `/api/aliases/{id}` | 删除地点 |

需要登录的接口带 `Authorization: Bearer <token>`。

### 注册

```json
POST /api/register
{"phone":"13800138000","username":"小猫","password":"至少八位"}
```

规则：手机号 `1[3-9]xxxxxxxxx`；账号名 2–20 位，可中文；密码 ≥ 8 位。

### 登录

```json
POST /api/login
{"account":"13800138000 或 账号名","password":"..."}
→ {"ok":true,"token":"64 位十六进制","user":{...},"aliases":[...]}
```

`user.lastLoginHint` 由来源 IP 推断，只有 `本机 / 局域网 / 外部网络` 三种。
**局域网 IP 没有地理位置**，想要"广州·番禺"这类信息必须接 IP 库或定位，那是另一件事。

### 地点词典

```json
POST /api/aliases
{"alias":"42栋","meaning":"番禺校区教学楼 42 栋，从宿舍步行约 8 分钟"}
```

同名再提交就是更新，返回里 `updated: true`。

---

## 三、安全

| 项 | 做法 |
| --- | --- |
| 密码 | `scrypt` 派生（64 字节）+ 每用户 16 字节随机盐，**不存明文也不存可逆密文** |
| 密码比较 | `timingSafeEqual`，避免时序侧信道 |
| 会话 | 32 字节随机 token，库里只存它的 SHA-256，30 天过期 |
| 返回体 | 永远不含 `pwd_hash` / `pwd_salt` |
| 网络 | 只监听局域网，不做公网暴露 |

**已知缺口**：没有登录失败次数限制、没有验证码、没有密码重置。
个人局域网工具够用，一旦要放到公网必须补。

---

## 四、测试

```bash
node tools/user-api.test.mjs
```

自己拉起一个临时网关（独立数据目录，跑完删除），覆盖 19 项：注册/重复手机号/
弱密码/登录/错密码/未登录拦截/地点增改删/登出失效。

---

## 五、知识库（L2 文档层）

地点别名是 L1（精确匹配），文档是 L2（语义检索）。两者都按 `user_id` 隔离。

### 表

```sql
kb_doc    id, user_id, title, source, created_at
kb_chunk  id, doc_id, user_id, seq, text, embedding BLOB, created_at
```

`embedding` 存 Float32 的二进制，不存 JSON——体积小一半，取出来直接算余弦。

### 接口

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| POST | `/api/kb/documents` | `{title, text}`，自动切片并生成向量 |
| GET | `/api/kb/documents` | 文档列表（含片段数） |
| DELETE | `/api/kb/documents/{id}` | 删除文档及其片段 |
| POST | `/api/kb/search` | `{query, topK}`，返回片段与得分 |

### 切片

默认 300 字一片、50 字重叠，按段落优先，超长段落按 `。！？` 句子边界切。

### 两种检索模式

| 条件 | 模式 | 说明 |
| --- | --- | --- |
| 配了 `EMBED_BASE` 且取到向量 | `vector` | 余弦相似度 |
| 没配 / 取不到 | `keyword` | 中文二元词重合度，零依赖 |

```bash
# 用 LM Studio 的 embedding 模型（另加载一个小的，别和 9B 抢显存）
EMBED_BASE=http://127.0.0.1:1234 EMBED_MODEL=text-embedding-bge-m3 \
  node tools/tool-gateway.mjs --port 7801
```

不配也能用，关键词模式对"42栋""编译原理"这类具体名词足够；只有语义模糊的查询（"上次那家好吃的店"）才必须上向量。

### 隔离

检索时先 `WHERE user_id = ?` 取片段，再算相似度。**不能先全库搜再过滤**——
那样既慢，又会出现"前十条全是别人的"。

### 测试

```bash
node tools/kb-api.test.mjs      # 15 项：切片、检索、跨用户隔离、跨用户删除
node tools/kb-vector.test.mjs   # 6 项：向量链路（用假 embedding 服务）
```

---

## 六、还没做

1. **App 端的登录界面**——现在只有接口，手机上还进不去
2. **地点词典注入模型**——需要改 prompt（v1.6.0）并重跑验收。
   建议做成确定性的中文对照块塞进 system prompt，而不是让模型自己推断"42栋"是什么
3. 多设备登录管理、密码修改、注销账号
4. PDF / 网页入库（现在只收纯文本）
