/**
 * 用户库（本地 SQLite）
 * ------------------------------------------------------------------
 * 只存在运行网关的那台电脑上，不上云。
 *
 * 关于"每个用户一张表"：没有这么做。用户一多就是几十上百张同结构的表，
 * 查询要拼表名、加字段要逐表迁移、删用户要删表。统一用 lexicon_entry + user_id，
 * 语义相同但可索引、可统计、可迁移。
 *
 * 词典（#2 第二批）：lexicon_state 存词库级修订号，lexicon_entry 存词条，
 * 字段与快照格式对齐 #14 契约 v0.1 §6。旧 place_alias 表只做一次性导入。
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

/* ---------- 地点词典（#2 第二批，对齐 #14 契约 v0.1 §6） ---------- */

const LEXICON_TYPES = ['place', 'person', 'org', 'item', 'time_alias', 'other'];
const LEXICON_MAX_ENTRIES = 500;
const LEXICON_MAX_BYTES = 64 * 1024;
const TIME_ALIAS_RE = /^([01]\d|2[0-3]):([0-5]\d)(?:-([01]\d|2[0-3]):([0-5]\d))?$/;

function charLen(s) {
  return Array.from(String(s || '')).length;
}

/** 北京时间 ISO8601，带 +08:00 偏移 */
function isoShanghai(ms) {
  return new Date(ms + 8 * 3600 * 1000).toISOString().slice(0, 19) + '+08:00';
}

function shanghaiDay(ms) {
  return new Date(ms + 8 * 3600 * 1000).toISOString().slice(0, 10);
}

function lexiconError(code, message, details) {
  const e = fail(code, message);
  e.retryable = false;
  if (details !== undefined) e.details = details;
  return e;
}

function invalidField(field, message) {
  return lexiconError('LEXICON_INVALID', message, { field });
}

/** 校验词条字段；existing 存在时表示更新，未提供的字段沿用旧值 */
function validateLexiconEntry(input, existing) {
  const src = input && typeof input === 'object' ? input : {};
  const has = (k) => Object.prototype.hasOwnProperty.call(src, k) && src[k] !== undefined;
  const base = existing || { term: '', meaning: '', type: '', tags: [] };

  const rawTerm = has('term') ? src.term : base.term;
  if (typeof rawTerm !== 'string') throw invalidField('term', '词不能为空');
  const term = rawTerm.trim();
  const termLen = charLen(term);
  if (termLen < 1) throw invalidField('term', '词不能为空');
  if (termLen > 20) throw invalidField('term', '词最多 20 个字');

  const rawMeaning = has('meaning') ? src.meaning : base.meaning;
  if (typeof rawMeaning !== 'string') throw invalidField('meaning', '含义不能为空');
  const meaning = rawMeaning.trim();
  const meaningLen = charLen(meaning);
  if (meaningLen < 1) throw invalidField('meaning', '含义不能为空');
  if (meaningLen > 80) throw invalidField('meaning', '含义最多 80 个字');

  const rawType = has('type') ? src.type : base.type;
  if (typeof rawType !== 'string') throw invalidField('type', '要选一个词条类型');
  const type = rawType.trim();
  if (!LEXICON_TYPES.includes(type)) {
    throw invalidField('type', '类型只能是 place、person、org、item、time_alias、other 之一');
  }

  let tags;
  if (has('tags')) {
    if (!Array.isArray(src.tags)) throw invalidField('tags', '标签要写成列表，例如 ["campus"]');
    tags = [];
    for (const raw of src.tags) {
      if (typeof raw !== 'string') throw invalidField('tags', '标签必须是文字');
      const t = raw.trim();
      const l = charLen(t);
      if (l < 1 || l > 12) throw invalidField('tags', '每个标签 1–12 个字，不能留空');
      if (!tags.includes(t)) tags.push(t);
    }
    if (tags.length > 5) throw invalidField('tags', '标签最多 5 个');
  } else {
    tags = base.tags.slice();
  }

  if (type === 'time_alias') {
    const m = TIME_ALIAS_RE.exec(meaning);
    const ordered = !m || !m[3] || (m[1] + m[2]) < (m[3] + m[4]);
    if (!m || !ordered) {
      throw invalidField('meaning', '类型是「时间别名」时，含义要写成 08:00 或 08:00-09:30');
    }
  }

  return { term, meaning, type, tags };
}

function parseEntryId(id) {
  const m = /^(?:lx_)?(\d+)$/.exec(String(id === undefined || id === null ? '' : id).trim());
  if (!m) return null;
  const n = Number(m[1]);
  return Number.isSafeInteger(n) && n > 0 ? n : null;
}

function parseStoredTags(raw) {
  try {
    const v = JSON.parse(raw || '[]');
    return Array.isArray(v) ? v : [];
  } catch (e) {
    return [];
  }
}

function lexiconVersion(rev, updatedAt) {
  return 'lex-' + shanghaiDay(updatedAt) + '-' + String(rev).padStart(2, '0');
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
    setChunkEmbedding: db.prepare('UPDATE kb_chunk SET embedding = ? WHERE id = ? AND user_id = ?'),
    lexState: db.prepare('SELECT rev, updated_at FROM lexicon_state WHERE user_id = ?'),
    lexStateUpsert: db.prepare(
      `INSERT INTO lexicon_state (user_id, rev, updated_at) VALUES (?, ?, ?)
       ON CONFLICT(user_id) DO UPDATE SET rev = excluded.rev, updated_at = excluded.updated_at`
    ),
    lexEntries: db.prepare('SELECT * FROM lexicon_entry WHERE user_id = ? ORDER BY id'),
    lexEntryById: db.prepare('SELECT * FROM lexicon_entry WHERE user_id = ? AND id = ?'),
    lexEntryByTerm: db.prepare('SELECT * FROM lexicon_entry WHERE user_id = ? AND term = ?'),
    insertLexEntry: db.prepare(
      `INSERT INTO lexicon_entry (user_id, term, meaning, type, tags, version, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, 1, ?, ?)`
    ),
    updateLexEntry: db.prepare(
      `UPDATE lexicon_entry SET term = ?, meaning = ?, type = ?, tags = ?, version = ?, updated_at = ?
        WHERE user_id = ? AND id = ?`
    ),
    deleteLexEntry: db.prepare('DELETE FROM lexicon_entry WHERE user_id = ? AND id = ?'),
    legacyAliases: db.prepare('SELECT rowid AS rid, user_id, alias, meaning, created_at, updated_at FROM place_alias ORDER BY id'),
    deleteLegacyAliasRow: db.prepare('DELETE FROM place_alias WHERE rowid = ?')
  };

  function withTx(fn) {
    db.exec('BEGIN IMMEDIATE');
    try {
      const out = fn();
      db.exec('COMMIT');
      return out;
    } catch (e) {
      try {
        db.exec('ROLLBACK');
      } catch (ignored) {
        /* 事务已结束 */
      }
      throw e;
    }
  }

  function rowToEntry(row) {
    return {
      id: 'lx_' + row.id,
      term: row.term,
      meaning: row.meaning,
      type: row.type,
      tags: parseStoredTags(row.tags),
      version: row.version
    };
  }

  function ensureLexState(userId, now) {
    const s = q.lexState.get(userId);
    if (s) return { rev: s.rev, updatedAt: s.updated_at };
    q.lexStateUpsert.run(userId, 0, now);
    return { rev: 0, updatedAt: now };
  }

  /**
   * 把旧 place_alias 原型数据并入词典（只导入符合新约束的行，导入后删旧行，
   * 避免用户在词典里删掉后重启又被旧表复活）。旧表本身不再写入。
   */
  function migrateLegacyAliases() {
    const rows = q.legacyAliases.all();
    if (!rows.length) return;
    withTx(() => {
      const now = Date.now();
      const touched = new Set();
      for (const r of rows) {
        const term = String(r.alias || '').trim();
        const meaning = String(r.meaning || '').trim();
        const tl = charLen(term);
        const ml = charLen(meaning);
        if (tl < 1 || tl > 20 || ml < 1 || ml > 80) continue;
        if (q.lexEntryByTerm.get(r.user_id, term)) {
          q.deleteLegacyAliasRow.run(r.rid);
          continue;
        }
        q.insertLexEntry.run(r.user_id, term, meaning, 'place', '[]', r.created_at || now, r.updated_at || now);
        q.deleteLegacyAliasRow.run(r.rid);
        touched.add(r.user_id);
      }
      touched.forEach((userId) => {
        const s = q.lexState.get(userId);
        q.lexStateUpsert.run(userId, (s ? s.rev : 0) + 1, now);
      });
    });
  }

  function snapshotLexicon(userId) {
    const s = q.lexState.get(userId);
    const rows = q.lexEntries.all(userId);
    const rev = s ? s.rev : 0;
    const updatedAt = s ? s.updated_at : Date.now();
    return {
      version: lexiconVersion(rev, updatedAt),
      source: 'user',
      updated_at: isoShanghai(updatedAt),
      entries: rows.map(rowToEntry)
    };
  }

  function assertSnapshotFits(lexicon) {
    if (lexicon.entries.length > LEXICON_MAX_ENTRIES) {
      throw lexiconError('LEXICON_TOO_LARGE', `词典最多 ${LEXICON_MAX_ENTRIES} 条，删掉一些再加`, {
        count: lexicon.entries.length,
        limit: LEXICON_MAX_ENTRIES
      });
    }
    const bytes = Buffer.byteLength(JSON.stringify(lexicon), 'utf8');
    if (bytes > LEXICON_MAX_BYTES) {
      throw lexiconError('LEXICON_TOO_LARGE', '词典内容超过 64KB，精简或删掉一些词条', {
        bytes,
        limit: LEXICON_MAX_BYTES
      });
    }
  }

  function conflictError(userId, cur) {
    const current = snapshotLexicon(userId);
    return lexiconError('LEXICON_CONFLICT', '其他设备刚更新了词典，请按最新内容再改一次', {
      current_version: lexiconVersion(cur.rev, cur.updatedAt),
      current
    });
  }

  function baseVersionMismatch(baseVersion, cur) {
    if (baseVersion === undefined || baseVersion === null || baseVersion === '') return false;
    return String(baseVersion) !== lexiconVersion(cur.rev, cur.updatedAt);
  }

  function duplicateTermError(term) {
    return lexiconError('LEXICON_DUPLICATE_TERM', `词典里已经有「${term}」了，直接编辑那一条`, { term });
  }

  function getLexicon(userId) {
    ensureLexState(userId, Date.now());
    return snapshotLexicon(userId);
  }

  function createLexiconEntry(userId, input) {
    return withTx(() => {
      const now = Date.now();
      const cur = ensureLexState(userId, now);
      const baseVersion = input && typeof input === 'object' ? input.base_version : undefined;
      if (baseVersionMismatch(baseVersion, cur)) throw conflictError(userId, cur);

      const fields = validateLexiconEntry(input, null);
      if (q.lexEntryByTerm.get(userId, fields.term)) throw duplicateTermError(fields.term);

      const r = q.insertLexEntry.run(
        userId, fields.term, fields.meaning, fields.type, JSON.stringify(fields.tags), now, now
      );
      const id = Number(r.lastInsertRowid);
      q.lexStateUpsert.run(userId, cur.rev + 1, now);

      const lexicon = snapshotLexicon(userId);
      assertSnapshotFits(lexicon);
      const entry = lexicon.entries.find((e) => e.id === 'lx_' + id);
      return { entry, lexicon };
    });
  }

  function updateLexiconEntry(userId, id, patch) {
    const numeric = parseEntryId(id);
    return withTx(() => {
      const now = Date.now();
      const cur = ensureLexState(userId, now);
      const baseVersion = patch && typeof patch === 'object' ? patch.base_version : undefined;
      if (baseVersionMismatch(baseVersion, cur)) throw conflictError(userId, cur);

      const row = numeric ? q.lexEntryById.get(userId, numeric) : null;
      if (!row) throw lexiconError('NOT_FOUND', '没有这个词条，可能已被其他设备删除', { id: String(id) });

      const existing = { term: row.term, meaning: row.meaning, type: row.type, tags: parseStoredTags(row.tags) };
      const fields = validateLexiconEntry(patch, existing);

      if (fields.term !== row.term && q.lexEntryByTerm.get(userId, fields.term)) {
        throw duplicateTermError(fields.term);
      }

      const changed =
        fields.term !== row.term ||
        fields.meaning !== row.meaning ||
        fields.type !== row.type ||
        JSON.stringify(fields.tags) !== JSON.stringify(existing.tags);

      if (!changed) {
        return { entry: rowToEntry(row), lexicon: snapshotLexicon(userId), changed: false };
      }

      q.updateLexEntry.run(
        fields.term, fields.meaning, fields.type, JSON.stringify(fields.tags),
        row.version + 1, now, userId, numeric
      );
      q.lexStateUpsert.run(userId, cur.rev + 1, now);

      const lexicon = snapshotLexicon(userId);
      assertSnapshotFits(lexicon);
      const entry = lexicon.entries.find((e) => e.id === 'lx_' + numeric);
      return { entry, lexicon, changed: true };
    });
  }

  function deleteLexiconEntry(userId, id, baseVersion) {
    const numeric = parseEntryId(id);
    return withTx(() => {
      const now = Date.now();
      const cur = ensureLexState(userId, now);
      if (baseVersionMismatch(baseVersion, cur)) throw conflictError(userId, cur);

      const row = numeric ? q.lexEntryById.get(userId, numeric) : null;
      if (!row) throw lexiconError('NOT_FOUND', '没有这个词条，可能已被其他设备删除', { id: String(id) });

      q.deleteLexEntry.run(userId, numeric);
      q.lexStateUpsert.run(userId, cur.rev + 1, now);
      return { removed: 'lx_' + numeric, lexicon: snapshotLexicon(userId) };
    });
  }

  migrateLegacyAliases();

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
    aliases: listAliases(row.id)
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

  /**
   * 旧 /api/aliases 兼容层：读写同一份词典表，旧字段 alias 对应 term。
   * App 已改走 /api/lexicon，这里只保证旧客户端与旧脚本不回归。
   */
  function listAliases(userId) {
    return q.lexEntries.all(userId).map((row) => ({
      id: row.id,
      alias: row.term,
      meaning: row.meaning,
      created_at: row.created_at,
      updated_at: row.updated_at
    }));
  }

  function upsertAlias(userId, alias, meaning) {
    const a = String(alias || '').trim();
    const m = String(meaning || '').trim();
    if (!a) throw fail('BAD_ALIAS', '地点叫法不能为空');
    if (charLen(a) > 20) throw fail('BAD_ALIAS', '地点叫法最多 20 字');
    if (!m) throw fail('BAD_ALIAS', '含义不能为空');
    if (charLen(m) > 80) throw fail('BAD_ALIAS', '含义最多 80 字');

    const existing = q.lexEntryByTerm.get(userId, a);
    if (existing) {
      if (existing.meaning !== m) updateLexiconEntry(userId, existing.id, { meaning: m });
      return { id: existing.id, alias: a, meaning: m, updated: true };
    }
    const r = createLexiconEntry(userId, { term: a, meaning: m, type: 'place', tags: [] });
    return { id: parseEntryId(r.entry.id), alias: a, meaning: m, updated: false };
  }

  function removeAlias(userId, id) {
    const numeric = parseEntryId(id);
    if (!numeric || !q.lexEntryById.get(userId, numeric)) return false;
    deleteLexiconEntry(userId, numeric);
    return true;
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
    getLexicon, createLexiconEntry, updateLexiconEntry, deleteLexiconEntry,
    listAliases, upsertAlias, removeAlias,
    createDoc, addChunks, listDocs, removeDoc, chunksForUser, saveEmbedding,
    close
  };
}
