/**
 * 用户库（本地 SQLite）
 * ------------------------------------------------------------------
 * 只存在运行网关的那台电脑上，不上云。
 *
 * 关于"每个用户一张表"：没有这么做。用户一多就是几十上百张同结构的表，
 * 查询要拼表名、加字段要逐表迁移、删用户要删表。统一用 place_alias + user_id，
 * 语义相同但可索引、可统计、可迁移。
 *
 * 密码只存 scrypt 派生值 + 每用户随机盐，不存明文，也不存可逆加密。
 */

import { DatabaseSync } from 'node:sqlite';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const SESSION_TTL = 30 * 24 * 3600 * 1000;
const SCRYPT_KEYLEN = 64;

function fail(code, message) {
  const e = new Error(message || code);
  e.code = code;
  return e;
}

function hashPassword(password, salt) {
  return crypto.scryptSync(password, salt, SCRYPT_KEYLEN).toString('hex');
}

function tokenHash(token) {
  return crypto.createHash('sha256').update(token).digest('hex');
}

/** 局域网 IP 没有地理位置可言，能判断的只有"是不是内网" */
function ipHint(ip) {
  const s = String(ip || '').replace(/^::ffff:/, '');
  if (!s) return '未知';
  if (/^127\./.test(s) || s === '::1') return '本机';
  if (/^10\./.test(s) || /^192\.168\./.test(s) || /^172\.(1[6-9]|2\d|3[01])\./.test(s)) {
    return '局域网';
  }
  return '外部网络';
}

export function createUserStore(dbFile) {
  fs.mkdirSync(path.dirname(dbFile), { recursive: true });
  const db = new DatabaseSync(dbFile);

  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA foreign_keys = ON;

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

    CREATE TABLE IF NOT EXISTS sessions (
      token_hash TEXT PRIMARY KEY,
      user_id    INTEGER NOT NULL,
      created_at INTEGER NOT NULL,
      expires_at INTEGER NOT NULL,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );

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

    CREATE TABLE IF NOT EXISTS kb_doc (
      id         INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id    INTEGER NOT NULL,
      title      TEXT NOT NULL,
      source     TEXT,
      created_at INTEGER NOT NULL,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );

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
  `);

  const q = {
    userByPhone: db.prepare('SELECT * FROM users WHERE phone = ?'),
    userByName: db.prepare('SELECT * FROM users WHERE username = ?'),
    userById: db.prepare('SELECT * FROM users WHERE id = ?'),
    insertUser: db.prepare(
      `INSERT INTO users (phone, username, pwd_salt, pwd_hash, created_at)
       VALUES (?, ?, ?, ?, ?)`
    ),
    touchLogin: db.prepare(
      'UPDATE users SET last_login_at = ?, last_login_ip = ?, last_login_hint = ? WHERE id = ?'
    ),
    insertSession: db.prepare(
      'INSERT INTO sessions (token_hash, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)'
    ),
    sessionByHash: db.prepare('SELECT * FROM sessions WHERE token_hash = ?'),
    deleteSession: db.prepare('DELETE FROM sessions WHERE token_hash = ?'),
    purgeSessions: db.prepare('DELETE FROM sessions WHERE expires_at < ?'),
    aliases: db.prepare(
      'SELECT id, alias, meaning, created_at, updated_at FROM place_alias WHERE user_id = ? ORDER BY id'
    ),
    aliasByName: db.prepare('SELECT id FROM place_alias WHERE user_id = ? AND alias = ?'),
    insertAlias: db.prepare(
      'INSERT INTO place_alias (user_id, alias, meaning, created_at, updated_at) VALUES (?, ?, ?, ?, ?)'
    ),
    updateAlias: db.prepare(
      'UPDATE place_alias SET meaning = ?, updated_at = ? WHERE user_id = ? AND id = ?'
    ),
    deleteAlias: db.prepare('DELETE FROM place_alias WHERE user_id = ? AND id = ?'),
    insertDoc: db.prepare(
      'INSERT INTO kb_doc (user_id, title, source, created_at) VALUES (?, ?, ?, ?)'
    ),
    docById: db.prepare('SELECT * FROM kb_doc WHERE id = ?'),
    docs: db.prepare(
      `SELECT d.id, d.title, d.source, d.created_at,
              (SELECT COUNT(*) FROM kb_chunk c WHERE c.doc_id = d.id) AS chunks
         FROM kb_doc d WHERE d.user_id = ? ORDER BY d.id DESC`
    ),
    deleteDoc: db.prepare('DELETE FROM kb_doc WHERE user_id = ? AND id = ?'),
    insertChunk: db.prepare(
      'INSERT INTO kb_chunk (doc_id, user_id, seq, text, embedding, created_at) VALUES (?, ?, ?, ?, ?, ?)'
    ),
    chunksOfUser: db.prepare(
      `SELECT c.id, c.doc_id, c.seq, c.text, c.embedding, d.title
         FROM kb_chunk c JOIN kb_doc d ON d.id = c.doc_id
        WHERE c.user_id = ?`
    ),
    setChunkEmbedding: db.prepare('UPDATE kb_chunk SET embedding = ? WHERE id = ? AND user_id = ?')
  };

  function publicUser(row) {
    return {
      id: row.id,
      phone: row.phone,
      username: row.username,
      createdAt: row.created_at,
      lastLoginAt: row.last_login_at || null,
      lastLoginIp: row.last_login_ip || null,
      lastLoginHint: row.last_login_hint || null
    };
  }

  function register({ phone, username, password }) {
    const p = String(phone || '').trim();
    const u = String(username || '').trim();
    const pw = String(password || '');

    if (!/^1[3-9]\d{9}$/.test(p)) throw fail('BAD_PHONE', '手机号格式不对');
    if (!/^[\w\u4e00-\u9fa5-]{2,20}$/.test(u)) throw fail('BAD_USERNAME', '账号名 2–20 位，可用中文');
    if (pw.length < 8) throw fail('WEAK_PASSWORD', '密码至少 8 位');
    if (q.userByPhone.get(p)) throw fail('PHONE_TAKEN', '这个手机号已经注册过');
    if (q.userByName.get(u)) throw fail('USERNAME_TAKEN', '账号名已被占用');

    const salt = crypto.randomBytes(16).toString('hex');
    const hash = hashPassword(pw, salt);
    const now = Date.now();
    q.insertUser.run(p, u, salt, hash, now);

    const row = q.userByPhone.get(p);
    return { user: publicUser(row) };
  }

  function login({ account, password, ip, ua }) {
    const acc = String(account || '').trim();
    const pw = String(password || '');
    const row = /^1[3-9]\d{9}$/.test(acc) ? q.userByPhone.get(acc) : q.userByName.get(acc);
    if (!row) throw fail('BAD_CREDENTIALS', '账号或密码不对');

    const hash = hashPassword(pw, row.pwd_salt);
    if (!crypto.timingSafeEqual(Buffer.from(hash, 'hex'), Buffer.from(row.pwd_hash, 'hex'))) {
      throw fail('BAD_CREDENTIALS', '账号或密码不对');
    }

    const now = Date.now();
    q.touchLogin.run(now, ip || '', ipHint(ip), row.id);

    const token = crypto.randomBytes(32).toString('hex');
    q.insertSession.run(tokenHash(token), row.id, now, now + SESSION_TTL);
    q.purgeSessions.run(now - SESSION_TTL);

    return {
      token,
      user: publicUser(q.userById.get(row.id)),
      aliases: q.aliases.all(row.id)
    };
  }

  function userByToken(token) {
    if (!token) return null;
    const s = q.sessionByHash.get(tokenHash(token));
    if (!s) return null;
    if (s.expires_at < Date.now()) {
      q.deleteSession.run(s.token_hash);
      return null;
    }
    const row = q.userById.get(s.user_id);
    return row ? publicUser(row) : null;
  }

  function logout(token) {
    if (token) q.deleteSession.run(tokenHash(token));
  }

  function listAliases(userId) {
    return q.aliases.all(userId);
  }

  function upsertAlias(userId, alias, meaning) {
    const a = String(alias || '').trim();
    const m = String(meaning || '').trim();
    if (!a) throw fail('BAD_ALIAS', '地点叫法不能为空');
    if (a.length > 30) throw fail('BAD_ALIAS', '地点叫法最多 30 字');
    if (!m) throw fail('BAD_ALIAS', '含义不能为空');
    if (m.length > 200) throw fail('BAD_ALIAS', '含义最多 200 字');

    const now = Date.now();
    const existing = q.aliasByName.get(userId, a);
    if (existing) {
      q.updateAlias.run(m, now, userId, existing.id);
      return { id: existing.id, alias: a, meaning: m, updated: true };
    }
    q.insertAlias.run(userId, a, m, now, now);
    return { id: q.aliasByName.get(userId, a).id, alias: a, meaning: m, updated: false };
  }

  function removeAlias(userId, id) {
    const r = q.deleteAlias.run(userId, Number(id));
    return r.changes > 0;
  }

  function createDoc(userId, title, source) {
    const now = Date.now();
    const r = q.insertDoc.run(userId, String(title || '未命名').slice(0, 100), source || '', now);
    return Number(r.lastInsertRowid);
  }

  function addChunks(userId, docId, chunks) {
    const now = Date.now();
    const ids = [];
    chunks.forEach((text, i) => {
      const r = q.insertChunk.run(docId, userId, i, text, null, now);
      ids.push(Number(r.lastInsertRowid));
    });
    return ids;
  }

  function listDocs(userId) {
    return q.docs.all(userId);
  }

  function removeDoc(userId, docId) {
    return q.deleteDoc.run(userId, Number(docId)).changes > 0;
  }

  /** 只返回该用户的片段——检索必须在 SQL 层就隔离开 */
  function chunksForUser(userId) {
    return q.chunksOfUser.all(userId);
  }

  function saveEmbedding(userId, chunkId, buf) {
    q.setChunkEmbedding.run(buf, chunkId, userId);
  }

  function close() {
    try {
      db.close();
    } catch (e) {
      /* ignore */
    }
  }

  return {
    register, login, userByToken, logout,
    listAliases, upsertAlias, removeAlias,
    createDoc, addChunks, listDocs, removeDoc, chunksForUser, saveEmbedding,
    close
  };
}
