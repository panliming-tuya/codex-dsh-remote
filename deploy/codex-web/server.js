'use strict';
// Codex Web UI：把 codex app-server 的 JSON-RPC 暴露成 HTTP + SSE，供手机浏览器使用。
// 只用 Node 内置模块，不依赖 npm。

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');

const PORT = Number(process.env.CODEX_WEB_PORT || 7682);
const HOST = process.env.CODEX_WEB_HOST || '127.0.0.1';
const BIN = process.env.CODEX_BIN ||
  '/Applications/ChatGPT.app/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex';

// 只放行 UI 需要的几个方法，避免这个端口变成本机任意 RPC 入口
const ALLOWED = new Set([
  'thread/list', 'thread/read', 'thread/resume', 'thread/start',
  'thread/name/set', 'thread/archive',
  'thread/turns/list', 'thread/items/list',
  'turn/start', 'turn/interrupt',
  'account/read',
]);

let child = null;
let seq = 0;
const pending = new Map();
const sseClients = new Set();
let booted = null;

function startServerProcess() {
  child = spawn(BIN, ['app-server'], { stdio: ['pipe', 'pipe', 'pipe'] });
  let buf = '';

  child.stdout.on('data', (chunk) => {
    buf += chunk.toString('utf8');
    let idx;
    while ((idx = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, idx);
      buf = buf.slice(idx + 1);
      if (!line.trim()) continue;
      let msg;
      try { msg = JSON.parse(line); } catch { continue; }
      if (msg.id !== undefined && pending.has(msg.id)) {
        const { resolve } = pending.get(msg.id);
        pending.delete(msg.id);
        resolve(msg);
      } else if (msg.method) {
        broadcast(msg);
      }
    }
  });

  child.stderr.on('data', (d) => process.stderr.write('[app-server] ' + d));
  child.on('exit', (code) => {
    child = null;
    booted = null;
    broadcast({ method: 'bridge/serverExited', params: { code } });
    setTimeout(() => { if (!child) boot().catch(() => {}); }, 2000);
  });
}

function broadcast(msg) {
  const payload = 'data: ' + JSON.stringify(msg) + '\n\n';
  for (const res of sseClients) {
    try { res.write(payload); } catch { sseClients.delete(res); }
  }
}

function rpc(method, params, timeoutMs = 60000) {
  return new Promise((resolve, reject) => {
    if (!child) return reject(new Error('app-server 未运行'));
    const id = ++seq;
    const timer = setTimeout(() => {
      pending.delete(id);
      reject(new Error('timeout: ' + method));
    }, timeoutMs);
    pending.set(id, {
      resolve: (msg) => { clearTimeout(timer); resolve(msg); },
    });
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
  });
}

async function boot() {
  if (booted) return booted;
  startServerProcess();
  await new Promise((r) => setTimeout(r, 400));
  const init = await rpc('initialize', {
    clientInfo: { name: 'dsh-codex-web', title: null, version: '0.1.0' },
    capabilities: null,
  }, 15000);
  booted = init;
  return init;
}

function send(res, code, body, type = 'application/json; charset=utf-8') {
  res.writeHead(code, { 'content-type': type, 'cache-control': 'no-store' });
  res.end(typeof body === 'string' ? body : JSON.stringify(body));
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');

  if (req.method === 'GET' && (url.pathname === '/' || url.pathname === '/index.html')) {
    return send(res, 200, fs.readFileSync(path.join(__dirname, 'index.html')), 'text/html; charset=utf-8');
  }

  if (req.method === 'GET' && url.pathname === '/health') {
    return send(res, 200, { ok: true, running: Boolean(child) });
  }

  if (req.method === 'GET' && url.pathname === '/events') {
    res.writeHead(200, {
      'content-type': 'text/event-stream',
      'cache-control': 'no-store',
      connection: 'keep-alive',
      'x-accel-buffering': 'no',
    });
    res.write(': connected\n\n');
    sseClients.add(res);
    req.on('close', () => sseClients.delete(res));
    return;
  }

  if (req.method === 'POST' && url.pathname === '/rpc') {
    let body = '';
    req.on('data', (c) => { body += c; if (body.length > 1e6) req.destroy(); });
    req.on('end', async () => {
      let payload;
      try { payload = JSON.parse(body || '{}'); } catch { return send(res, 400, { error: 'bad json' }); }
      const { method, params } = payload;
      if (!ALLOWED.has(method)) return send(res, 403, { error: 'method not allowed: ' + method });
      try {
        await boot();
        const out = await rpc(method, params || {});
        if (out.error) return send(res, 502, { error: out.error });
        return send(res, 200, { result: out.result });
      } catch (e) {
        return send(res, 500, { error: String(e.message || e) });
      }
    });
    return;
  }

  send(res, 404, { error: 'not found' });
});

server.listen(PORT, HOST, () => {
  console.log(`codex-web listening on http://${HOST}:${PORT}`);
  boot().catch((e) => console.error('boot failed:', e.message));
});
