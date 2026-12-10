/**
 * 生成 README（确定性，不调用任何模型）
 * ------------------------------------------------------------------
 * 内容全部来自仓库里的真实信息：package.json 的版本、目录结构、
 * CHANGELOG 顶部的条目、docs/ 与 tools/ 的文件列表。
 *
 *   node tools/gen-readme.mjs
 *
 * 由 .github/workflows/update-readme.yml 在 push 后自动执行。
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const MARK = '<!-- AUTO-GENERATED: 由 .github/workflows/update-readme.yml 生成，手改会被覆盖 -->';

function read(rel, limit = 100000) {
  try {
    return fs.readFileSync(path.join(ROOT, rel), 'utf-8').slice(0, limit);
  } catch (e) {
    return '';
  }
}

function exists(rel) {
  return fs.existsSync(path.join(ROOT, rel));
}

const pkg = (() => {
  try {
    return JSON.parse(read('package.json') || '{}');
  } catch (e) {
    return {};
  }
})();

const appManifest = (() => {
  try {
    return JSON.parse(read('apps/random-alarm-toolbox/manifest.json') || '{}');
  } catch (e) {
    return {};
  }
})();

const contractVersion = (/^\*\*版本\*\*：`([^`]+)`/m.exec(read('contract.md')) || [])[1] || '';

/** 取 CHANGELOG 里第一条已发布的版本 */
function latestChangelog() {
  const text = read('CHANGELOG.md');
  const head = /^## \[([^\]]+)\] - (\d{4}-\d{2}-\d{2})$/m.exec(text);
  if (!head) return null;
  const rest = text.slice(head.index + head[0].length);
  const next = rest.search(/^## \[/m);
  const raw = (next >= 0 ? rest.slice(0, next) : rest).trim();
  // CHANGELOG 里的 ### 小标题降一级，避免和本文件的结构打架
  const body = raw.replace(/^### /gm, '#### ');
  return { version: head[1], date: head[2], body };
}

function listDir(rel) {
  try {
    return fs.readdirSync(path.join(ROOT, rel), { withFileTypes: true })
      .filter((d) => !d.name.startsWith('.'))
      .map((d) => (d.isDirectory() ? d.name + '/' : d.name))
      .sort();
  } catch (e) {
    return [];
  }
}

const SKIP = new Set(['node_modules', 'dist', 'build', 'data', 'archive', 'unpackage', '.git']);

function treeLines(dir = '', depth = 0, prefix = '', out = []) {
  if (depth > 1) return out;
  let items = [];
  try {
    items = fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true });
  } catch (e) {
    return out;
  }
  items.sort((a, b) => Number(b.isDirectory()) - Number(a.isDirectory()) || a.name.localeCompare(b.name));
  for (const it of items) {
    if (it.name.startsWith('.') || SKIP.has(it.name)) continue;
    const rel = dir ? dir + '/' + it.name : it.name;
    out.push({ rel, name: it.name, dir: it.isDirectory(), depth });
    if (it.isDirectory() && depth < 1) treeLines(rel, depth + 1, prefix, out);
  }
  return out;
}

const verified = [
  '# 三猫工具箱 · MMBox',
  '',
  '> 在 Android 手机上自用的一组小工具。闹钟只管响，待办只管问——',
  '> 待办建议由**跑在电脑上的本地大模型**生成，手机只是客户端，文本不出局域网。',
  '',
  `**版本** ${pkg.version || '-'} · **Android** ${appManifest.versionName || '-'} · **契约** v${contractVersion || '-'}`,
  '',
  '---',
  '',
  '## 功能',
  '',
  '### 随机闹钟',
  '',
  '- 在设定的时间窗口内随机挑一个时刻响铃，适合午睡',
  '- 界面上不显示抽中的时刻，避免盯着倒计时睡不踏实',
  '- 原生起铃 + 自动停止，到点由广播接收器唤醒，不依赖应用是否在前台',
  '',
  '### 智能待办',
  '',
  '- 记一条待办，模型结合当天天气给出可执行建议',
  '- ReAct 循环在客户端：模型输出 `tool_calls`，应用执行并回填结果',
  '- 天气由本机工具网关查询，Key 不放进手机',
  '- 建议异步生成：先落库，生成完再显示，不阻塞录入',
  '',
  '---',
  '',
  '## 快速开始',
  '',
  '**打包 APK**（需要 JDK 17+、Android SDK、Gradle 8.7、Node 22）',
  '',
  '```bash',
  'powershell -File apps/random-alarm-toolbox/packaging/build-apk.ps1',
  '```',
  '',
  '**跑待办服务**（电脑上先起模型服务，再起工具网关）',
  '',
  '```bash',
  '# 和风天气（中国 3–5 km，需要专属 API Host）',
  'QWEATHER_KEY=xxx QWEATHER_HOST=xxxx.re.qweatherapi.com node tools/tool-gateway.mjs --port 7801',
  '',
  '# 没有 Key 也能跑，用 Open-Meteo',
  'node tools/tool-gateway.mjs --port 7801',
  '```',
  '',
  '手机端在「智能待办 → 设置」里填模型地址、工具网关地址、城市。',
  '',
  '---',
  '',
  '## 目录结构',
  '',
  '```',
  ...treeLines().map((n) => n.rel + (n.dir ? '/' : '')),
  '```',
  '',
  '---',
  '',
  '## 工具与服务',
  '',
  ...listDir('tools')
    .filter((f) => f.endsWith('.mjs') || f.endsWith('.bat'))
    .map((f) => {
      const map = {
        'tool-gateway.mjs': '天气工具网关 + 用户/知识库接口（7801）',
        'mock-model-server.mjs': 'OpenAI 兼容的假模型，用于离线开发',
        'contract-test.mjs': '20 条用例的契约验收，输出报告',
        'agent-loop.test.mjs': 'ReAct 循环端到端测试',
        'live-check.mjs': '真模型 + 真数据的单条抽查',
        'tcp-forward.mjs': 'LM Studio 只绑回环时的端口转发',
        'user-store.mjs': '用户库（SQLite）：账号、会话、地点词典',
        'kb.mjs': '文档切片与检索（向量 / 关键词双路）',
        'user-api.test.mjs': '用户接口测试（19 项）',
        'kb-api.test.mjs': '知识库接口测试（15 项）',
        'kb-vector.test.mjs': '向量检索链路测试（6 项）',
        'fixtures.mjs': '验收用例与天气数据',
        'gen-readme.mjs': '本文件的生成脚本',
        'start-services.bat': '一键启动网关 + 端口转发'
      };
      return `- \`${f}\` — ${map[f] || ''}`.replace(/ — $/, '');
    }),
  '',
  '---',
  '',
  '## 文档',
  '',
  ...listDir('docs')
    .filter((f) => f.endsWith('.md'))
    .map((f) => `- [docs/${f}](docs/${f})`),
  '- [contract.md](contract.md) — 模型接入契约（接口、提示词、验收标准）',
  '- [CHANGELOG.md](CHANGELOG.md) — 版本历史',
  '',
  '---',
  '',
  '## 版本与更新',
  '',
  `当前版本 **${pkg.version || '-'}**。`
];

const latest = latestChangelog();
if (latest) {
  verified.push('', `### ${latest.version}（${latest.date}）`, '', latest.body);
}

verified.push(
  '',
  '完整的版本历史见 [CHANGELOG.md](CHANGELOG.md)。每次 push 到 `main`，',
  '本文件会由 GitHub Actions 依据仓库实际内容重新生成。',
  '',
  '---',
  '',
  '## 说明',
  '',
  '- `.workbuddy/` 是个人工作笔记，不随仓库发布',
  '- 密钥只放在本机 `tools/env.local`（已被 .gitignore 排除），不进仓库',
  '- 天气数据源可切换：和风 → Open-Meteo → 高德 → 内置 fixture；',
  '  `coverage` / `missing` 会如实告诉模型这次拿到了什么'
);

const body = MARK + '\n\n' + verified.join('\n') + '\n';
fs.writeFileSync(path.join(ROOT, 'README.md'), body, 'utf-8');

console.log(`README.md 已生成（${body.split('\n').length} 行，版本 ${pkg.version || '-'}）`);
