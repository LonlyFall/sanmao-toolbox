-- 三猫工具箱 · SQLite 建表脚本
-- 与 tools/user-store.mjs 中 createUserStore() 的建表语句保持一致。
-- 用法：
--   node tools/init-db.mjs
--   node tools/init-db.mjs --db data/users.db
-- 或使用 sqlite3 命令行：
--   sqlite3 data/users.db < tools/schema.sql
--
-- 说明：全部使用 IF NOT EXISTS，重复执行不会清空已有数据。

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

-- 地点别名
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

-- 词库级版本：每次增删改词条 rev + 1，version = lex-YYYY-MM-DD-NN
CREATE TABLE IF NOT EXISTS lexicon_state (
  user_id    INTEGER PRIMARY KEY,
  rev        INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

-- 词条：同一用户 term 唯一；version 从 1 开始，每次修改 + 1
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
