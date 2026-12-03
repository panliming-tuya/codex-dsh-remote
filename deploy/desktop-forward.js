#!/usr/bin/env node
'use strict';

// 桌面 host 的固定入口。
//
// DSH 桌面 App 用 `--port 0` 启动，真实端口每次都不一样；SSH 隧道需要一个固定目标，
// 所以这里监听一个常量端口，按连接去发现桌面进程当前监听的端口并原样转发。

const net = require('node:net');
const { execFile } = require('node:child_process');

const LISTEN_PORT = Number(process.env.FORWARD_PORT || 51682);
const LISTEN_HOST = process.env.FORWARD_HOST || '127.0.0.1';
const DISCOVERY_TTL_MS = 2000;
const IGNORED_PORTS = new Set([LISTEN_PORT, Number(process.env.DSH_WEB_PORT || 51690)]);

const log = (...parts) => console.log(new Date().toISOString(), ...parts);

let cachedPort;
let cachedAt = 0;

/** 桌面 host 当前的 loopback 监听端口。 */
function discoverPort() {
  return new Promise((resolve, reject) => {
    if (cachedPort !== undefined && Date.now() - cachedAt < DISCOVERY_TTL_MS) {
      resolve(cachedPort);
      return;
    }
    execFile('lsof', ['-nP', '-iTCP', '-sTCP:LISTEN', '-F', 'pcPn'], { encoding: 'utf8', timeout: 3000 },
      (error, stdout) => {
        if (error && !stdout) {
          reject(new Error(`lsof 执行失败: ${error.message}`));
          return;
        }
        let command = '';
        let name = '';
        const found = [];
        for (const line of String(stdout).split('\n')) {
          if (line.startsWith('c')) command = line.slice(1);
          else if (line.startsWith('n')) {
            const match = line.slice(1).match(/^127\.0\.0\.1:(\d+)$/);
            if (match && /DeepSeek/i.test(command) && !IGNORED_PORTS.has(Number(match[1]))) found.push(Number(match[1]));
            name = '';
          }
        }
        if (!found.length) {
          reject(new Error('没有找到桌面 host 的监听端口'));
          return;
        }
        cachedPort = found[0];
        cachedAt = Date.now();
        resolve(cachedPort);
      });
  });
}

const server = net.createServer(client => {
  client.on('error', () => {});
  discoverPort().then(port => {
    const upstream = net.connect(port, '127.0.0.1');
    upstream.on('error', error => {
      log('上游连接失败', error.message);
      client.destroy();
    });
    client.on('close', () => upstream.destroy());
    upstream.on('close', () => client.destroy());
    client.pipe(upstream).pipe(client);
  }).catch(error => {
    log('端口发现失败:', error.message);
    client.destroy();
  });
});

server.listen(LISTEN_PORT, LISTEN_HOST, () => log(`桌面转发 ${LISTEN_HOST}:${LISTEN_PORT} -> 自动发现的桌面端口`));
