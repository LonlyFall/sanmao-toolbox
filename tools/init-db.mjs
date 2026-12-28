/**
 * 初始化三猫工具箱 SQLite 数据库
 * ------------------------------------------------------------------
 * 用法：
 *   node tools/init-db.mjs
 *   node tools/init-db.mjs --db data/users.db
 *   node tools/init-db.mjs --db .workbuddy/tmp/test.db
 *
 * 依赖 Node.js 22+ 自带的 node:sqlite（与 user-store.mjs 一致），
 * 不需要安装 sqlite3 命令行。建表脚本见 tools/schema.sql。
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
function argOf(name, fallback) {
  const i = args.indexOf(name);
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
}

const dbFile = path.resolve(root, argOf('--db', 'data/users.db'));
const schemaFile = path.join(root, 'tools', 'schema.sql');
const schema = fs.readFileSync(schemaFile, 'utf8');

fs.mkdirSync(path.dirname(dbFile), { recursive: true });
const db = new DatabaseSync(dbFile);
try {
  db.exec(schema);
  const tables = db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name")
    .all()
    .map((row) => row.name);
  const indexes = db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND name LIKE 'idx_%' ORDER BY name")
    .all()
    .map((row) => row.name);
  console.log('数据库：' + dbFile);
  console.log('业务表（' + tables.length + '）：' + tables.join('、'));
  console.log('索引（' + indexes.length + '）：' + indexes.join('、'));
  console.log('建表完成（IF NOT EXISTS，不会清空已有数据）');
} finally {
  db.close();
}
