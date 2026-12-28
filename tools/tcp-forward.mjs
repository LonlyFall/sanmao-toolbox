/**
 * 最小 HTTP 反向代理
 * ------------------------------------------------------------------
 * 用途：LM Studio 默认只监听 127.0.0.1，手机连不进来。
 * 如果找不到"局域网访问"的开关，用这个把 0.0.0.0:1235 转发到 127.0.0.1:1234。
 * 同时为响应补上 CORS 头并处理 OPTIONS 预检，电脑浏览器 H5 也能直接调用模型。
 *
 *   node tools/tcp-forward.mjs --listen 0.0.0.0:1235 --target 127.0.0.1:1234
 *
 * 手机端把模型地址填 http://<电脑IP>:1235
 */

import http from 'node:http';

const args = process.argv.slice(2);
const argOf = (n, d) => {
  const i = args.indexOf(n);
  return i >= 0 && args[i + 1] ? args[i + 1] : d;
};

function parseAddr(s) {
  const i = s.lastIndexOf(':');
  return { host: s.slice(0, i), port: Number(s.slice(i + 1)) };
}

const listen = parseAddr(argOf('--listen', '0.0.0.0:1235'));
const target = parseAddr(argOf('--target', '127.0.0.1:1234'));

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization, Accept, Origin, X-Requested-With',
  'Access-Control-Max-Age': '86400'
};

const server = http.createServer((req, res) => {
  if (req.method === 'OPTIONS') {
    res.writeHead(204, CORS_HEADERS);
    res.end();
    return;
  }

  const headers = Object.assign({}, req.headers);
  delete headers['proxy-connection'];
  headers.host = target.host + ':' + target.port;

  const upstream = http.request({
    hostname: target.host,
    port: target.port,
    path: req.url,
    method: req.method,
    headers
  }, (up) => {
    const outHeaders = Object.assign({}, up.headers, CORS_HEADERS);
    res.writeHead(up.statusCode || 502, outHeaders);
    up.pipe(res);
  });

  upstream.on('error', (e) => {
    if (res.headersSent) {
      res.destroy();
      return;
    }
    const body = JSON.stringify({ error: 'model upstream unavailable: ' + (e && e.message ? e.message : 'unknown') });
    res.writeHead(502, Object.assign({
      'Content-Type': 'application/json; charset=utf-8',
      'Content-Length': Buffer.byteLength(body)
    }, CORS_HEADERS));
    res.end(body);
  });

  req.on('error', () => upstream.destroy());
  req.pipe(upstream);
});

server.listen(listen.port, listen.host, () => {
  console.log(`forward ${listen.host}:${listen.port} -> ${target.host}:${target.port}`);
});
