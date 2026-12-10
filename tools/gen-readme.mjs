/**
 * 更新 README 里由 CI 维护的区块
 * ------------------------------------------------------------------
 * 不重写整份 README：正文（人写或 Copilot 写的）完全保留，
 * 只在文末维护一段「最近更新」，用注释标记包裹。
 *
 *   <!-- auto:begin ... -->  ...  <!-- auto:end -->
 *
 * 没有标记就追加，有标记就替换。内容全部来自仓库真实信息，不调用模型。
 *
 *   node tools/gen-readme.mjs
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const README = path.join(ROOT, 'README.md');
const BEGIN = '<!-- auto:begin';
const END = '<!-- auto:end -->';

function read(rel, limit = 20000) {
  try {
    return fs.readFileSync(path.join(ROOT, rel), 'utf-8').slice(0, limit);
  } catch (e) {
    return '';
  }
}

function json(rel) {
  try {
    return JSON.parse(read(rel) || '{}');
  } catch (e) {
    return {};
  }
}

const pkg = json('package.json');
const app = json('apps/random-alarm-toolbox/manifest.json');
const contractVersion = (/^\*\*版本\*\*：`([^`]+)`/m.exec(read('contract.md')) || [])[1] || '';

function latestChangelog() {
  const text = read('CHANGELOG.md');
  const head = /^## \[([^\]]+)\] - (\d{4}-\d{2}-\d{2})$/m.exec(text);
  if (!head) return null;
  const rest = text.slice(head.index + head[0].length);
  const next = rest.search(/^## \[/m);
  const raw = (next >= 0 ? rest.slice(0, next) : rest).trim();
  return {
    version: head[1],
    date: head[2],
    body: raw.replace(/^### /gm, '#### ')
  };
}

const meta = [];
if (app.versionName) meta.push('Android ' + app.versionName);
if (contractVersion) meta.push('契约 v' + contractVersion);

const lines = [
  BEGIN + ' 由 .github/workflows/update-readme.yml 生成，改动会在下次 push 时被覆盖 -->',
  '## 最近更新',
  '',
  '当前版本 **' + (pkg.version || '-') + '**' + (meta.length ? '（' + meta.join(' · ') + '）' : '') + '。',
  ''
];

const latest = latestChangelog();
if (latest) {
  lines.push('### ' + latest.version + '（' + latest.date + '）', '', latest.body, '');
}

lines.push('完整历史见 [CHANGELOG.md](CHANGELOG.md)。', '', END);

const block = lines.join('\n');

let text = '';
try {
  text = fs.readFileSync(README, 'utf-8');
} catch (e) {
  text = '# 三猫工具箱 · MMBox\n';
}

const re = /<!-- auto:begin[\s\S]*?<!-- auto:end -->/;
let next;
if (re.test(text)) {
  next = text.replace(re, block);
  if (next === text) {
    console.log('[readme] 区块无变化');
    process.exit(0);
  }
} else {
  next = text.replace(/\s*$/, '') + '\n\n---\n\n' + block + '\n';
}

fs.writeFileSync(README, next, 'utf-8');
console.log('[readme] 已更新「最近更新」区块（版本 ' + (pkg.version || '-') + '）');
