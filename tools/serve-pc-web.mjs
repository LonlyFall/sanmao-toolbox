/**
 * 电脑端 Web 的本地静态服务
 * ------------------------------------------------------------------
 * 用法：
 *   node tools/serve-pc-web.mjs
 *   node tools/serve-pc-web.mjs --port 5174
 *   node tools/serve-pc-web.mjs --host 127.0.0.1
 *
 * 只暴露电脑端页面与共享业务模块，不暴露 tools/env.local、data/ 等目录。
 * 默认只监听本机 127.0.0.1：
 *   http://127.0.0.1:5174/apps/pc-toolbox/
 */

import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
function argOf(name, fallback) {
  const i = args.indexOf(name);
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
}

const host = argOf('--host', '127.0.0.1');
const port = Number(argOf('--port', process.env.PORT || 5174));
const allowedPrefixes = ['/apps/pc-toolbox/', '/apps/random-alarm-toolbox/common/'];
const mime = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.md': 'text/markdown; charset=utf-8'
};

const server = http.createServer((req, res) => {
  try {
    const url = new URL(req.url, 'http://localhost');
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('method not allowed');
      return;
    }
    if (url.pathname === '/' || url.pathname === '/apps/pc-toolbox') {
      res.writeHead(302, { Location: '/apps/pc-toolbox/' });
      res.end();
      return;
    }
    const pathname = decodeURIComponent(url.pathname);
    if (!allowedPrefixes.some((p) => pathname.startsWith(p))) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('not found');
      return;
    }
    let file = path.resolve(root, '.' + pathname);
    if (!file.startsWith(root + path.sep)) {
      res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('forbidden');
      return;
    }
    if (fs.existsSync(file) && fs.statSync(file).isDirectory()) file = path.join(file, 'index.html');
    if (!fs.existsSync(file) || !fs.statSync(file).isFile()) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('not found');
      return;
    }
    const ext = path.extname(file).toLowerCase();
    const stat = fs.statSync(file);
    res.writeHead(200, {
      'Content-Type': mime[ext] || 'application/octet-stream',
      'Content-Length': stat.size,
      'Cache-Control': 'no-store'
    });
    if (req.method === 'HEAD') {
      res.end();
      return;
    }
    fs.createReadStream(file).pipe(res);
  } catch (e) {
    res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('server error');
  }
});

server.listen(port, host, () => {
  console.log(`PC Web: http://${host}:${port}/apps/pc-toolbox/`);
  console.log('默认只监听本机；手机 App 请继续使用原有网关和 H5/APK。');
});
