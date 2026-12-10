/**
 * 最小 TCP 转发器
 * ------------------------------------------------------------------
 * 用途：LM Studio 默认只监听 127.0.0.1，手机连不进来。
 * 如果找不到"局域网访问"的开关，用这个把 0.0.0.0:1235 转发到 127.0.0.1:1234。
 *
 *   node tools/tcp-forward.mjs --listen 0.0.0.0:1235 --target 127.0.0.1:1234
 *
 * 手机端把模型地址填 http://<电脑IP>:1235
 */

import net from 'node:net';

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

const server = net.createServer((client) => {
  const upstream = net.connect(target.port, target.host);
  client.pipe(upstream);
  upstream.pipe(client);
  const close = () => {
    client.destroy();
    upstream.destroy();
  };
  client.on('error', close);
  upstream.on('error', close);
});

server.listen(listen.port, listen.host, () => {
  console.log(`forward ${listen.host}:${listen.port} -> ${target.host}:${target.port}`);
});
