/**
 * 开发期静态检查：node test/syntax-check.mjs
 * 1) 检查 common 下所有 .js 的语法
 * 2) 把每个 .vue 的 <script> 块抽出来按 ES module 解析
 * 不解析依赖，只看语法，能在不打开 HBuilderX 的情况下拦住大部分低级错误。
 */
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const tmpDir = path.join(root, '.tmp');
fs.mkdirSync(tmpDir, { recursive: true });

let files = 0;
let failed = 0;

function check(code, label, isModule = true) {
  const file = path.join(tmpDir, label.replace(/[\\/]/g, '_') + (isModule ? '.mjs' : '.cjs'));
  fs.writeFileSync(file, code, 'utf8');
  try {
    execFileSync(process.execPath, ['--check', file], { stdio: 'pipe' });
    files++;
  } catch (e) {
    failed++;
    console.log('SYNTAX FAIL: ' + label);
    console.log(String(e.stderr || e.message).split('\n').slice(0, 8).join('\n'));
  }
}

function walk(dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name === '.tmp' || entry.name.startsWith('.')) continue;
    const p = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(p, out);
    else out.push(p);
  }
  return out;
}

const all = walk(root);

for (const f of all.filter((p) => p.endsWith('.js') && !p.includes('node_modules'))) {
  check(fs.readFileSync(f, 'utf8'), path.relative(root, f));
}

for (const f of all.filter((p) => p.endsWith('.vue'))) {
  const src = fs.readFileSync(f, 'utf8');
  const m = src.match(/<script[^>]*>([\s\S]*?)<\/script>/);
  if (!m) continue;
  check(m[1], path.relative(root, f));
}

// 模板里用到的自定义组件必须真的注册过，简单核对一遍 import
for (const f of all.filter((p) => p.endsWith('.vue'))) {
  const src = fs.readFileSync(f, 'utf8');
  const tpl = (src.match(/<template>([\s\S]*)<\/template>/) || [])[1] || '';
  const used = new Set((tpl.match(/<([a-z]+-[a-z-]+)/g) || []).map((t) => t.slice(1)));
  used.forEach((tag) => {
    const pascal = tag
      .split('-')
      .map((s) => s.charAt(0).toUpperCase() + s.slice(1))
      .join('');
    const registered =
      new RegExp("['\"]" + tag + "['\"]").test(src) ||
      new RegExp('components:\\s*\\{[^}]*\\b' + pascal + '\\b').test(src) ||
      new RegExp('\\b' + pascal + '\\b').test(src);
    if (registered) return;
    if (['scroll-view', 'cover-view', 'movable-view', 'rich-text', 'web-view', 'picker-view', 'swiper-item'].indexOf(tag) >= 0) return;
    console.log('WARN unregistered component <' + tag + '> in ' + path.relative(root, f));
  });
}

console.log('\nchecked ' + files + ' files, ' + failed + ' syntax errors');
fs.rmSync(tmpDir, { recursive: true, force: true });
if (failed) process.exit(1);
