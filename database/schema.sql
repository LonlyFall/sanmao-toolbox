-- 三猫工具箱 · SQLite 建表脚本（Java Servlet 后端使用）
-- 数据库文件：database/users.db
-- 说明：全部使用 IF NOT EXISTS，重复执行不会清空已有数据。
-- 原有 users / sessions / place_alias / kb_doc / kb_chunk / lexicon_state / lexicon_entry 保持兼容，
-- 新增 todos（待办与建议）和 app_settings（后端连接设置）。

PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;

-- 用户
CREATE TABLE IF NOT EXISTS users (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  phone         TEXT NOT NULL UNIQUE,
  username      TEXT NOT NULL UNIQUE,
  pwd_salt      TEXT NOT NULL,
  pwd_hash      TEXT NOT NULL,
  created_at    INTEGER NOT NULL,
  last_login_at INTEGER,
  last_login_ip TEXT,
  last_login_hint TEXT
);

-- 登录会话：只保存 token 的 SHA-256 哈希
CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY,
  user_id    INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

-- 地点别名（旧兼容表）
CREATE TABLE IF NOT EXISTS place_alias (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id    INTEGER NOT NULL,
  alias      TEXT NOT NULL,
  meaning    TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  UNIQUE (user_id, alias),
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_alias_user ON place_alias(user_id);

-- 知识库文档
CREATE TABLE IF NOT EXISTS kb_doc (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id    INTEGER NOT NULL,
  title      TEXT NOT NULL,
  source     TEXT,
  created_at INTEGER NOT NULL,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

-- 知识库片段
CREATE TABLE IF NOT EXISTS kb_chunk (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  doc_id     INTEGER NOT NULL,
  user_id    INTEGER NOT NULL,
  seq        INTEGER NOT NULL,
  text       TEXT NOT NULL,
  embedding  BLOB,
  created_at INTEGER NOT NULL,
  FOREIGN KEY (doc_id) REFERENCES kb_doc(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_chunk_user ON kb_chunk(user_id);
CREATE INDEX IF NOT EXISTS idx_chunk_doc ON kb_chunk(doc_id);

-- 词库级版本
CREATE TABLE IF NOT EXISTS lexicon_state (
  user_id    INTEGER PRIMARY KEY,
  rev        INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

-- 词条
CREATE TABLE IF NOT EXISTS lexicon_entry (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id    INTEGER NOT NULL,
  term       TEXT NOT NULL,
  meaning    TEXT NOT NULL,
  type       TEXT NOT NULL,
  tags       TEXT NOT NULL DEFAULT '[]',
  version    INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  UNIQUE (user_id, term),
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_lexicon_user ON lexicon_entry(user_id);

-- 待办（后端统一处理 CRUD / 统计 / 建议）
CREATE TABLE IF NOT EXISTS todos (
  id                    TEXT PRIMARY KEY,
  user_id               INTEGER NOT NULL,
  title                 TEXT NOT NULL,
  note                  TEXT NOT NULL DEFAULT '',
  due_at                INTEGER,
  place                 TEXT NOT NULL DEFAULT '',
  remind                TEXT NOT NULL DEFAULT 'notify',
  mode                  TEXT NOT NULL DEFAULT 'daily',
  category              TEXT NOT NULL DEFAULT 'other',
  status                TEXT NOT NULL DEFAULT 'open',
  completed_at          INTEGER,
  demo                  INTEGER NOT NULL DEFAULT 0,
  suggestion_state      TEXT,
  suggestion_content    TEXT,
  suggestion_error_code TEXT,
  suggestion_trace      TEXT,
  suggestion_created_at INTEGER,
  suggestion_updated_at INTEGER,
  created_at            INTEGER NOT NULL,
  updated_at            INTEGER NOT NULL,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_todos_user ON todos(user_id);
CREATE INDEX IF NOT EXISTS idx_todos_user_status ON todos(user_id, status);

-- 后端连接设置（模型地址 / 工具网关 / 城市等，单例 key-value）
CREATE TABLE IF NOT EXISTS app_settings (
  key        TEXT PRIMARY KEY,
  value      TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);
