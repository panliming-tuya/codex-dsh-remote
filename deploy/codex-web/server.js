'use strict';
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { connect } = require('./daemon');
const os = require('node:os');

const root = path.resolve(__dirname, '../..');
const config = require('../../scripts/config').loadConfig();
const cwd = process.env.CODEX_WEB_CWD || config.CODEX_WEB_CWD || root;
const port = Number(process.env.CODEX_WEB_PORT || config.CODEX_WEB_LOCAL_PORT);
const hosts = new Set(['localhost:' + port, '127.0.0.1:' + port, new URL(config.DSH_PUBLIC_URL).host]);
// daemon 返回的 originator 属于宿主，记录网页创建或已成功续聊的会话。
const stateDir = path.join(os.homedir(), 'Library/Application Support/dsh-webview');
const registry = path.join(stateDir, 'codex-web-threads.json');
const owned = new Set(fs.existsSync(registry) ? JSON.parse(fs.readFileSync(registry, 'utf8')) : []);
function saveRegistry(ids) {
  fs.mkdirSync(stateDir, { recursive: true, mode: 0o700 });
  fs.writeFileSync(registry + '.new', JSON.stringify(ids), { mode: 0o600 });
  fs.renameSync(registry + '.new', registry);
}
function remember(id) {
  saveRegistry([...owned, id]);
  owned.add(id);
}
const directories = new Set([cwd]);
const sessions = new Map();
const approvals = new Map();
const approvalMethods = new Set(['item/commandExecution/requestApproval', 'item/fileChange/requestApproval', 'item/permissions/requestApproval']);

const pendingLiveBytes = new WeakMap();
function broadcast(session, event) {
  const frame = 'data: ' + JSON.stringify(event) + '\n\n';
  const size = Buffer.byteLength(frame);
  for (const client of session.clients) {
    // 历史首包与轮询快照各自等待写完；只限制额外积压的实时推送。
    const pending = pendingLiveBytes.get(client) || 0;
    if (pending > 1024 * 1024) { client.destroy(); continue; }
    pendingLiveBytes.set(client, pending + size);
    client.write(frame, () => pendingLiveBytes.set(client, pendingLiveBytes.get(client) - size));
  }
}

function approvalList(session) {
  return [...approvals.values()].filter(a => a.params.threadId === session.id)
    .map(({ token, method, params, answered }) => ({ token, method, params, answered }));
}

function removed(id) {
  const s = sessions.get(id);
  if (s) {
    broadcast(s, { deleted: id });
    for (const client of s.clients) client.end();
    clearTimeout(s.timer);
    sessions.delete(id);
  }
  for (const [key, a] of approvals) if (a.params.threadId === id) approvals.delete(key);
  if (owned.delete(id)) {
    try { saveRegistry([...owned]); }
    catch (err) { console.error('更新网页会话记录失败', err.message); }
  }
}

const daemon = connect(process.env.CODEX_WEB_SOCKET || config.CODEX_WEB_SOCKET, ({ method, params, id }) => {
  if (method === 'thread/deleted') return removed(params.threadId);
  const session = sessions.get(params?.threadId || params?.thread?.id);
  if (!session) return;
  if (id !== undefined) {
    if (approvalMethods.has(method)) {
      if (!approvals.has(id)) approvals.set(id, { id, token: randomUUID(), params, method, answered: false });
      broadcast(session, { approvals: approvalList(session) });
    }
    return;
  }
  if (method === 'thread/settings/updated') {
    session.settings = settingsView(params.threadSettings);
    broadcast(session, { settings: session.settings });
  }
  if (method === 'thread/name/updated' && params.threadName) {
    session.thread.name = params.threadName;
    broadcast(session, { title: params.threadName });
  }
  if (method === 'serverRequest/resolved') {
    approvals.delete(params.requestId);
    broadcast(session, { approvals: approvalList(session) });
  }
  if (method === 'turn/started' || method === 'turn/completed') {
    session.turn = { ...params.turn, items: undefined };
    if (method === 'turn/started') session.items.clear();
    else {
      for (const [key, a] of approvals) if (a.params.threadId === session.id && a.params.turnId === params.turn.id) approvals.delete(key);
    }
    broadcast(session, { turn: session.turn, approvals: approvalList(session) });
  }
  if (method === 'item/started' || method === 'item/completed') {
    session.items.set(params.item.id, params.item);
    broadcast(session, { item: params.item, turnId: params.turnId });
  }
  if (method === 'item/agentMessage/delta' || method === 'item/commandExecution/outputDelta') {
    const item = session.items.get(params.itemId);
    if (!item) return;
    const key = method === 'item/agentMessage/delta' ? 'text' : 'aggregatedOutput';
    item[key] = (item[key] || '') + params.delta;
    broadcast(session, { itemId: item.id, key, delta: params.delta, turnId: params.turnId });
  }
  if (method === 'turn/completed') scheduleRelease(session);
}, () => {
  for (const s of sessions.values()) {
    clearTimeout(s.timer);
    for (const res of s.clients) res.end();
  }
  sessions.clear();
  approvals.clear();
});

function scheduleRelease(s) {
  clearTimeout(s.timer);
  s.timer = setTimeout(() => {
    if (s.clients.size || s.sending || s.managing || s.turn?.status === 'inProgress' || sessions.get(s.id) !== s) return;
    if (s.attached) daemon.call('thread/unsubscribe', { threadId: s.id }).catch(() => {});
    sessions.delete(s.id);
  }, 60000);
  s.timer.unref();
}

function register(thread) {
  let session = sessions.get(thread.id);
  if (!session) {
    session = { id: thread.id, thread, clients: new Set(), items: new Map(), turn: null, attached: null };
    sessions.set(thread.id, session);
    scheduleRelease(session);
  }
  return session;
}
function fail(status, message) { throw Object.assign(new Error(message), { status }); }

async function sessionFor(id) {
  if (typeof id !== 'string' || !/^[0-9a-f-]{36}$/i.test(id)) fail(400, '会话 ID 无效');
  if (sessions.has(id)) return sessions.get(id);
  return register((await daemon.call('thread/read', { threadId: id })).thread);
}

async function attach(s) {
  if (!s.attached) {
    s.attached = daemon.call('thread/resume', { threadId: s.id, excludeTurns: true }).then(result => {
      s.settings = settingsView(result);
    }).catch(error => {
      s.attached = null;
      throw error;
    });
  }
  return s.attached;
}

async function accountThread(id) {
  let cursor;
  do {
    const page = await daemon.call('thread/list', { currentAccountOnly: true, useStateDbOnly: true, limit: 100, cursor });
    const thread = page.data.find(t => t.id === id);
    if (thread) return thread;
    cursor = page.nextCursor;
  } while (cursor);
  fail(403, '此对话不在当前账号的会话列表中。');
}

// 历史阅读不占用写入者，只在用户实际发送时确认账号归属并恢复。
async function resumeForSend(s) {
  if (!owned.has(s.id) && (await accountThread(s.id)).status.type === 'active') {
    return false;
  }
  try { await attach(s); }
  catch (err) {
    if (/active writer/i.test(err.message)) {
      if (owned.has(s.id)) await accountThread(s.id);
      return false;
    }
    throw err;
  }
  if (!owned.has(s.id) && (await daemon.call('thread/read', { threadId: s.id })).thread.status.type === 'active') {
    return false;
  }
  return true;
}

const recentTurnCount = 2;
function turnPage(threadId, cursor, limit) {
  return daemon.call('thread/turns/list', { threadId, cursor, limit, sortDirection: 'desc', itemsView: 'full' });
}

// 外部写入者的实时事件不在这个连接上，观察它已落盘的轮次和待接收消息。
function observeExternal(s, res, initialTurns, limit) {
  let previousTurns = JSON.stringify(initialTurns), previousQueue, timer;
  const finished = () => res.destroyed || res.writableEnded || (s.attached && owned.has(s.id));
  async function poll() {
    if (finished()) return;
    try {
      const [history, queue] = await Promise.all([
        turnPage(s.id, null, limit),
        daemon.call('thread/queue/list', { threadId: s.id, limit: 100 }),
      ]);
      if (finished()) return;
      const queued = queue.data.map(q => ({ id: q.clientUserMessageId, text: q.input.map(i => i.type === 'image' ? '〔图片〕' : i.text || '').join('') }));
      const turns = history.data.reverse();
      const turnsJson = JSON.stringify(turns), queueJson = JSON.stringify(queued);
      const schedule = () => {
        if (!finished()) timer = setTimeout(poll, queued.length || turns.at(-1)?.status === 'inProgress' ? 1500 : 3500);
      };
      if (turnsJson === previousTurns && queueJson === previousQueue) { schedule(); return; }
      const external = { turns: turnsJson === previousTurns ? [] : turns, queued };
      previousTurns = turnsJson;
      previousQueue = queueJson;
      res.write('data: ' + JSON.stringify({ external }) + '\n\n', schedule);
    } catch { res.end(); }
  }
  res.once('close', () => clearTimeout(timer));
  poll();
}

function json(res, code, value) {
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(value));
}

async function stream(id, res, paged) {
  const s = await sessionFor(id);
  let writable = owned.has(s.id);
  if (writable) {
    try { await attach(s); }
    catch (err) {
      if (!/active writer/i.test(err.message)) throw err;
      writable = false;
    }
  }
  if (!writable) await accountThread(id);
  let data, nextCursor = null;
  try {
    ({ data, nextCursor } = await turnPage(id, null, paged ? recentTurnCount : 30));
  } catch (err) {
    // 新轮次已运行时，历史文件可能还没落盘，首屏仍可使用本连接上的实时条目。
    if (!s.fresh || !s.turn || !/no rollout|not found|not materialized|not persisted/i.test(err.message)) throw err;
    data = [];
  }
  if (res.destroyed) return;
  const history = data.reverse();
  const last = history.at(-1);
  if (writable && !s.turn && last?.status === 'inProgress') s.turn = { id: last.id, status: last.status };
  res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', 'X-Accel-Buffering': 'no' });
  const init = { history, nextCursor, writable, settings: writable ? s.settings : null, thread: { id, title: s.thread.name || s.thread.preview, cwd: s.thread.cwd },
    turn: s.turn, items: [...s.items.values()], approvals: approvalList(s) };
  const observeCount = paged ? recentTurnCount : 3;
  const recent = writable ? [] : history.slice(-observeCount);
  s.clients.add(res);
  res.write('data: ' + JSON.stringify({ init }) + '\n\n', err => {
    if (!err && !writable && !res.destroyed && !res.writableEnded) observeExternal(s, res, recent, observeCount);
  });
  const heartbeat = setInterval(() => res.write(': keepalive\n\n'), 20000);
  res.on('close', () => { clearInterval(heartbeat); s.clients.delete(res); scheduleRelease(s); });
}

function settingsView(value) {
  return { model: value.model, permission: (value.sandboxPolicy || value.sandbox)?.type, approval: value.approvalPolicy };
}

async function composerOptions(directory) {
  const models = [];
  let cursor;
  do {
    const page = await daemon.call('model/list', { cursor, limit: 100 });
    models.push(...page.data.filter(m => !m.hidden).map(m => ({ id: m.model, name: m.displayName, image: m.inputModalities.includes('image') })));
    cursor = page.nextCursor;
  } while (cursor);
  const { config } = await daemon.call('config/read', { cwd: directory });
  return { models, defaultModel: config.model, fullAccess: config.sandbox_mode === 'danger-full-access' && config.approval_policy === 'never' };
}

function messageInput(text, images) {
  if (typeof text !== 'string' || text.length > 64000 || !Array.isArray(images) || images.length > 4 || (!text.trim() && !images.length)) fail(400, '请填写消息或添加图片（最多四张）');
  const input = text.trim() ? [{ type: 'text', text, text_elements: [] }] : [];
  for (const url of images) {
    if (typeof url !== 'string' || url.length > 950000 || !/^data:image\/jpeg;base64,\/9j\/[A-Za-z0-9+/]+=*$/.test(url)) fail(400, '图片格式或大小无效');
    input.push({ type: 'image', url });
  }
  return input;
}

async function turnOptions(model, permission, directory, creating, hasImages) {
  const opts = {};
  if (!model && !permission) return opts;
  const catalog = await composerOptions(directory);
  if (model) {
    const choice = catalog.models.find(m => m.id === model);
    if (!choice || (hasImages && !choice.image)) fail(400, '所选模型不可用或不支持图片');
    opts.model = model;
  }
  if (permission) {
    const modes = {
      readOnly: ['read-only', { type: 'readOnly', networkAccess: false }, 'on-request'],
      workspaceWrite: ['workspace-write', { type: 'workspaceWrite', writableRoots: [], networkAccess: false, excludeTmpdirEnvVar: false, excludeSlashTmp: false }, 'on-request'],
    };
    if (catalog.fullAccess) modes.dangerFullAccess = ['danger-full-access', { type: 'dangerFullAccess' }, 'never'];
    if (!Object.hasOwn(modes, permission)) fail(400, '当前 Mac 配置未提供此权限');
    const [sandbox, sandboxPolicy, approvalPolicy] = modes[permission];
    Object.assign(opts, creating ? { sandbox, approvalPolicy } : { sandboxPolicy, approvalPolicy });
  }
  return opts;
}

async function action({ method, threadId, text, turnId, token, decision, directory = cwd, cursor, images = [], model, permission }) {
  if (method === 'list') {
    if (cursor != null && typeof cursor !== 'string') fail(400, '分页参数无效');
    const page = await daemon.call('thread/list', { limit: 60, cursor, currentAccountOnly: true, useStateDbOnly: true, sortKey: 'updated_at' });
    const data = page.data.map(t => {
      if (t.cwd) directories.add(t.cwd);
      return { id: t.id, title: t.name || t.preview || t.id, updatedAt: t.updatedAt, web: owned.has(t.id),
        cwd: t.cwd, status: t.status.type };
    });
    return { data, cwd, nextCursor: page.nextCursor };
  }
  if (method === 'history') {
    if (typeof cursor !== 'string' || !cursor) fail(400, '历史分页参数无效');
    await accountThread(threadId);
    const page = await turnPage(threadId, cursor, 5);
    return { history: page.data.reverse(), nextCursor: page.nextCursor };
  }
  if (method === 'options') {
    if (!directories.has(directory)) fail(400, '未知的工作目录');
    return composerOptions(directory);
  }
  let input;
  if (method === 'start' || method === 'send') {
    input = messageInput(text, images);
  }
  let s;
  if (method === 'start') {
    if (!directories.has(directory)) fail(400, '请选择会话列表中的目录');
    if (!fs.statSync(directory, { throwIfNoEntry: false })?.isDirectory()) fail(400, '此目录在 Mac 上已不存在');
    const opts = await turnOptions(model, permission, directory, true, images.length > 0);
    const started = await daemon.call('thread/start', { cwd: directory, ...opts });
    const { thread } = started;
    remember(thread.id);
    s = register({ ...thread, preview: text.trim().slice(0, 120) || '图片' });
    s.settings = settingsView(started);
    s.fresh = true;
    s.attached = Promise.resolve();
  } else s = await sessionFor(threadId);
  if (s.managing) fail(409, '正在更新这条对话，请稍后再试。');
  if (method === 'rename' || method === 'delete') {
    if (s.sending) fail(409, '消息正在发送，请稍后再试。');
    s.managing = true;
    try {
      const listed = await accountThread(s.id);
      if (method === 'rename') {
        if (typeof text !== 'string' || !text.trim() || text.trim().length > 120) fail(400, '名称需要 1 至 120 个字符。');
        const name = text.trim();
        await daemon.call('thread/name/set', { threadId, name });
        s.thread.name = name;
        broadcast(s, { title: name });
      } else {
        const last = await daemon.call('thread/turns/list', { threadId, limit: 1, sortDirection: 'desc', itemsView: 'notLoaded' });
        if (listed.status.type === 'active' || s.turn?.status === 'inProgress' || last.data[0]?.status === 'inProgress') {
          fail(409, '这条对话仍在运行，结束或停止回复后可删除。');
        }
        await daemon.call('thread/delete', { threadId });
        removed(threadId);
      }
      return {};
    } finally { s.managing = false; }
  }
  if (method === 'start' || method === 'send') {
    if (s.sending || (owned.has(s.id) && s.turn?.status === 'inProgress')) fail(409, '上一轮仍在运行');
    s.sending = true;
    try {
      if (!await resumeForSend(s)) {
        if (model || permission) fail(409, '此会话由 Mac 原客户端控制。请选择沿用当前设置后发送。');
        const { queuedSubmission } = await daemon.call('thread/queue/add', { threadId: s.id,
          clientUserMessageId: randomUUID(), input });
        return { threadId: s.id, queuedId: queuedSubmission.clientUserMessageId };
      }
      const opts = method === 'send' ? await turnOptions(model, permission, s.thread.cwd, false, images.length > 0) : {};
      const { turn } = await daemon.call('turn/start', { threadId: s.id, input, ...opts });
      if (model || permission) {
        s.settings = { ...s.settings, ...(model && { model }), ...(permission && { permission }) };
        broadcast(s, { settings: s.settings });
      }
      if (!owned.has(s.id)) {
        remember(s.id);
        broadcast(s, { writable: true });
      }
      if (s.turn?.id !== turn.id) s.turn = { id: turn.id, status: turn.status };
      return { threadId: s.id, turnId: turn.id };
    } finally { s.sending = false; }
  }
  if (!owned.has(s.id)) fail(403, '只能操作已由网页接续的轮次');
  if (!s.turn || s.turn.id !== turnId || s.turn.status !== 'inProgress') fail(409, '该轮次已结束或已变更');
  if (method === 'stop') return daemon.call('turn/interrupt', { threadId, turnId });
  if (method === 'decide') {
    const a = [...approvals.values()].find(a => a.token === token && a.params.threadId === threadId && a.params.turnId === turnId);
    if (!a || a.answered) fail(409, '此审批已处理');
    if (!['accept', 'decline'].includes(decision)) fail(400, '无效审批决定');
    const result = a.method === 'item/permissions/requestApproval'
      ? { permissions: decision === 'accept' ? a.params.permissions : {}, scope: 'turn' } : { decision };
    daemon.answer(a.id, result);
    a.answered = true;
    broadcast(s, { approvals: approvalList(s) });
    return {};
  }
  fail(404, '未知操作');
}

const assets = new Map([
  ['/', ['index.html', 'text/html']], ['/index.html', ['index.html', 'text/html']],
  ['/composer.js', ['composer.js', 'text/javascript']],
  ['/app.js', ['app.js', 'text/javascript']], ['/style.css', ['style.css', 'text/css']],
  ['/markdown-it.js', ['node_modules/markdown-it/dist/browser/markdown-it.umd.min.js', 'text/javascript']],
]);

http.createServer(async (req, res) => {
  try {
    if (!hosts.has(req.headers.host)) fail(403, '无效主机');
    const url = new URL(req.url, 'http://localhost');
    if (req.method === 'GET' && assets.has(url.pathname)) {
      const [file, type] = assets.get(url.pathname);
      const data = fs.readFileSync(path.join(__dirname, file));
      res.writeHead(200, { 'Content-Type': type + '; charset=utf-8',
        'Content-Security-Policy': "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; object-src 'none'; frame-ancestors 'none'; base-uri 'none'",
        'Cache-Control': 'no-store', 'X-Frame-Options': 'DENY', 'X-Content-Type-Options': 'nosniff' });
      return res.end(data);
    }
    if (req.method === 'GET' && url.pathname === '/health') {
      await daemon.open();
      return json(res, 200, { ok: true, backend: 'shared-daemon' });
    }
    if (req.method === 'GET' && url.pathname === '/events') {
      try { await stream(url.searchParams.get('thread'), res, url.searchParams.get('history') === 'paged'); }
      catch (err) {
        if (res.destroyed || res.headersSent) return res.end();
        if (!/thread not found|invalid thread|会话 ID 无效/i.test(err.message)) throw err;
        res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store' });
        res.end('data: ' + JSON.stringify({ error: '找不到这个会话，请从目录重新选择。' }) + '\n\n');
      }
      return;
    }
    if (req.method !== 'POST' || url.pathname !== '/rpc') fail(404, '未知路径');
    if (req.headers.origin && new URL(req.headers.origin).host !== req.headers.host) fail(403, '来源无效');
    if (req.headers['content-type']?.split(';')[0] !== 'application/json') fail(415, '需要 JSON');
    const parts = [];
    let size = 0;
    for await (const chunk of req) {
      size += chunk.length;
      if (size > 4 * 1024 * 1024) fail(413, '请求过大');
      parts.push(chunk);
    }
    let body;
    try { body = JSON.parse(Buffer.concat(parts).toString()); } catch { fail(400, 'JSON 无效'); }
    json(res, 200, await action(body));
  } catch (err) {
    if (!res.headersSent && !res.destroyed) json(res, err.status || 502, { error: err.message });
    else res.end();
  }
}).listen(port, '127.0.0.1');
