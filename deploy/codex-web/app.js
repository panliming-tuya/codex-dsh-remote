'use strict';
const $ = id => document.getElementById(id);
let id = '', events, turn, writable = true, connected = true, submitting = false, cwd = '';
let rows = new Map();
let pendingMessage = null;
let notice = '', connectionProblem = '', listProblem = '';
let queued = new Map();
let delivered = new Set();
let lastReplyTurn = null;
const nativeHost = navigator.userAgent.includes('DSHCodex/');
document.documentElement.classList.toggle('native-host', nativeHost);


async function rpc(method, params = {}, signal) {
  const res = await fetch('rpc', { method: 'POST', signal, headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ...params, method }) });
  const data = await res.json();
  if (!res.ok) throw Object.assign(new Error(data.error || 'HTTP ' + res.status), { code: data.code });
  return data;
}
function error(err) { notice = err.message; controls(); }
function controls() {
  const running = turn?.status === 'inProgress';
  const stopping = writable && running;
  const echo = pendingMessage && pendingMessage.thread === id && (id || pendingMessage.directory === directory);
  const draft = composerDraft();
  $('composer-settings').disabled = submitting || !connected;
  $('composer-settings').toggleAttribute('data-changed', !!(draft.model || draft.permission));
  $('composer-settings').title = [draft.model || effectiveSettings?.model, permissionLabels[draft.permission || effectiveSettings?.permission]].filter(Boolean).join(' · ') || '模型和权限';
  $('attach-image').disabled = draft.loading || submitting || draft.images.length >= 4;
  $('outbox').hidden = !echo;
  if (echo) $('outbox').firstElementChild.textContent = pendingMessage.label;
  $('empty').hidden = !!id || !!echo;
  $('send').disabled = !connected || (!id && !directory) || submitting || stopping || !!echo || draft.loading || (!draft.images.length && !$('input').value.trim());
  $('send').hidden = stopping;
  $('stop').hidden = !stopping;
  $('stop').disabled = !connected || submitting;
  const folder = folderName(cwd || directory) || '选择工作目录';
  $('directory-name').textContent = folder;
  $('directory').disabled = !!id || !directory;
  $('directory').title = cwd || directory;
  const title = $('title').textContent;
  if (document.title !== title) document.title = title;
  const replied = turn && lastReplyTurn === turn.id;
  $('waiting').hidden = !((echo || (running && writable && !replied)) && !$('requests').childElementCount && (!id || connected || echo));
  const hint = connectionProblem || listProblem || notice || (!id && !directory ? '正在载入工作目录…' :
    !connected ? (id && !historyReady && !echo ? '正在加载会话…' : '') :
    turn?.status === 'failed' ? (turn.error?.message || '回复未完成，请重试。') :
    !writable && running ? '原会话正在运行' : turn?.status === 'interrupted' ? '已停止回复' : '');
  $('hint').textContent = hint;
  $('status-line').hidden = !hint;
  $('retry').hidden = !(connectionProblem || listProblem || notice || turn?.status === 'failed');
  $('retry').textContent = connectionProblem || listProblem ? '重新连接' : '刷新状态';
}
const threads = new Map();
let directory = '', defaultDirectory = '', nextCursor = null, listRequest = 0;
const expanded = new Set();
const drafts = new Map();
const shortPath = dir => dir.replace(/^\/Users\/[^/]+(?=\/|$)/, '~');
const folderName = dir => dir.split('/').filter(Boolean).pop() || dir;
const markdown = window.markdownit({ html: false, breaks: true }).disable(['image']);
// Mac 本地文件链接和消息中的网址在手机阅读视图显示为文字。
markdown.renderer.rules.link_open = markdown.renderer.rules.link_close = () => '';

function newIn(dir) {
  directory = dir || defaultDirectory;
  expanded.add(directory);
  select('');
  drawList();
  if (!matchMedia('(pointer:coarse)').matches) $('input').focus();
}
const narrow = matchMedia('(max-width:720px)');
function drawer(open) {
  $('side').classList.toggle('open', open);
  $('side').classList.toggle('collapsed', !open && !narrow.matches);
  $('shade').hidden = !open || !narrow.matches;
  $('menu').setAttribute('aria-expanded', String(open));
  $('menu').setAttribute('aria-label', open ? '收起侧边栏' : '打开侧边栏');
}
let listView = localStorage.getItem('codex-sidebar-view') === 'folders' ? 'folders' : 'recent';
function threadRow(t, recent = false) {
  const line = document.createElement('div');
  line.className = 'thread-row' + (t.id === id ? ' sel' : '');
  const el = document.createElement('button');
  el.className = 'thread';
  el.dataset.id = t.id;
  if (t.id === id) el.setAttribute('aria-current', 'page');
  const title = document.createElement('span');
  title.className = 't';
  title.textContent = t.title;
  const meta = document.createElement('time');
  meta.className = 'm';
  const updated = new Date(t.updatedAt * 1000);
  const today = new Date();
  meta.dateTime = updated.toISOString();
  meta.textContent = t.status === 'active' ? '进行中' : updated.toDateString() === today.toDateString()
    ? updated.toLocaleTimeString('zh-CN', { hour:'2-digit', minute:'2-digit' })
    : updated.toLocaleDateString('zh-CN', { month:'numeric', day:'numeric' });
  if (recent && t.cwd) {
    const project = document.createElement('small');
    project.className = 'thread-directory';
    project.textContent = folderName(t.cwd);
    project.title = shortPath(t.cwd);
    title.append(project);
  }
  el.append(title, meta);
  el.onclick = () => { directory = t.cwd; select(t.id); drawList(); };
  const options = document.createElement('button');
  options.className = 'overflow';
  options.textContent = '⋯';
  options.setAttribute('aria-label', '管理对话：' + t.title);
  options.setAttribute('aria-haspopup', 'dialog');
  options.onclick = () => openActions(t);
  line.append(el, options);
  return line;
}
function drawList() {
  const list = $('threads');
  const folders = new Map();
  for (const dir of [directory, defaultDirectory]) if (dir) folders.set(dir, []);
  for (const t of threads.values()) {
    if (!folders.has(t.cwd)) folders.set(t.cwd, []);
    folders.get(t.cwd).push(t);
  }
  const search = $('search').value.trim().toLocaleLowerCase();
  list.replaceChildren();
  const recent = listView === 'recent';
  $('recent-view').setAttribute('aria-pressed', String(recent));
  $('folders-view').setAttribute('aria-pressed', String(!recent));
  list.classList.toggle('recent-list', recent);
  list.setAttribute('aria-label', recent ? '最近会话' : '按目录浏览会话');
  if (recent) {
    const ordered = [...threads.values()].sort((a, b) => b.updatedAt - a.updatedAt);
    for (const t of ordered) {
      if (!search || t.cwd.toLocaleLowerCase().includes(search) || t.title.toLocaleLowerCase().includes(search)) {
        list.append(threadRow(t, true));
      }
    }
  } else {
    for (const [dir, all] of folders) {
      const hits = !search || dir.toLocaleLowerCase().includes(search) ? all :
        all.filter(t => t.title.toLocaleLowerCase().includes(search));
      if (search && !hits.length && !dir.toLocaleLowerCase().includes(search)) continue;
      const open = expanded.has(dir) || !!search;
      const group = document.createElement('section');
      const row = document.createElement('div');
      row.className = 'folder-row';
      const toggle = document.createElement('button');
      toggle.className = 'folder';
      toggle.title = dir;
      toggle.setAttribute('aria-expanded', String(open));
      const name = document.createElement('span');
      name.className = 'name';
      name.textContent = folderName(dir) || '未记录目录';
      const count = document.createElement('span');
      count.className = 'count';
      count.textContent = String(hits.length);
      toggle.append(name, count);
      toggle.onclick = () => { if (expanded.has(dir)) expanded.delete(dir); else expanded.add(dir); drawList(); };
      row.append(toggle);
      if (dir) {
        const add = document.createElement('button');
        add.className = 'folder-new';
        add.textContent = '＋';
        add.setAttribute('aria-label', '在 ' + shortPath(dir) + ' 新建会话');
        add.onclick = () => newIn(dir);
        row.append(add);
      }
      group.append(row);
      if (open) {
        const ambiguous = [...folders.keys()].some(other => other !== dir && folderName(other) === folderName(dir));
        if (ambiguous) {
          const path = document.createElement('div');
          path.className = 'path';
          path.textContent = shortPath(dir);
          group.append(path);
        }
        for (const t of hits) {
          group.append(threadRow(t));
        }
      }
      list.append(group);
    }
  }
  if (!list.childElementCount) {
    const blank = document.createElement('div');
    blank.className = 'placeholder';
    blank.textContent = search ? '没有匹配的目录或会话' : '还没有会话';
    list.append(blank);
  }
  $('more').hidden = !nextCursor;
}
async function loadList(more = false) {
  const sequence = ++listRequest;
  let page;
  try { page = await rpc('list', { cursor: more ? nextCursor : null }); }
  catch (err) {
    if (sequence !== listRequest) return;
    listProblem = '会话列表加载失败：' + err.message;
    controls();
    return false;
  }
  if (sequence !== listRequest) return;
  listProblem = '';
  if (!more) threads.clear();
  for (const t of page.data) threads.set(t.id, { ...t, cwd: t.cwd || '' });
  nextCursor = page.nextCursor;
  defaultDirectory = page.cwd;
  if (!directory) { directory = page.cwd; expanded.add(directory); }
  if (!id) cwd = directory;
  drawList();
  controls();
  return true;
}
const actions = $('chat-actions');
let actionTarget, actionMode, actionBusy = false;
function setActionMode(mode) {
  actionMode = mode;
  const rename = mode === 'rename';
  const deleting = mode === 'delete';
  $('action-heading').textContent = rename ? '重命名对话' : deleting ? '删除这条对话？' : '管理对话';
  $('action-info').textContent = deleting
    ? '「' + actionTarget.title + '」及其派生的子会话将被永久删除，无法恢复。' : actionTarget.title;
  $('action-info').hidden = rename;
  $('action-options').hidden = !!mode;
  $('action-name').hidden = !rename;
  $('action-confirm').hidden = !mode;
  $('action-confirm').textContent = rename ? '保存' : '永久删除';
  $('action-confirm').classList.toggle('destructive', deleting);
  $('action-error').hidden = true;
  if (rename) { $('action-name').value = actionTarget.title; $('action-name').select(); }
  if (deleting) $('action-cancel').focus();
}
function openActions(thread) {
  actionTarget = thread;
  setActionMode('');
  actions.showModal();
}
function forgetThread(threadId) {
  if (id === threadId) select('');
  if (pendingMessage?.thread === threadId) pendingMessage = null;
  threads.delete(threadId);
  conversationCache.delete(threadId);
  drafts.delete(threadId);
  drawList();
}
function updateTitle(threadId, name) {
  if (threads.has(threadId)) threads.get(threadId).title = name;
  if (id === threadId) $('title').textContent = name;
  drawList();
  controls();
}
$('choose-rename').onclick = () => setActionMode('rename');
$('choose-delete').onclick = () => setActionMode('delete');
$('action-cancel').onclick = () => actions.close();
actions.oncancel = e => { if (actionBusy) e.preventDefault(); };
$('action-name').onkeydown = e => {
  if (e.key === 'Enter' && !e.isComposing) $('action-confirm').click();
};
$('action-confirm').onclick = async () => {
  if (actionBusy || !actionMode) return;
  const target = actionTarget.id;
  const name = $('action-name').value.trim();
  if (actionMode === 'rename' && !name) { $('action-name').focus(); return; }
  actionBusy = true;
  $('action-confirm').disabled = $('action-cancel').disabled = true;
  try {
    await rpc(actionMode, { threadId: target, ...(actionMode === 'rename' ? { text: name } : {}) });
    if (actionMode === 'rename') updateTitle(target, name);
    else { forgetThread(target); loadList(); }
    actions.close();
  } catch (err) {
    $('action-error').textContent = err.message;
    $('action-error').hidden = false;
  } finally {
    actionBusy = false;
    $('action-confirm').disabled = $('action-cancel').disabled = false;
  }
};
function display(item) {
  switch (item.type) {
    case 'agentMessage': return ['Codex', 'agent', item.text || ''];
    case 'userMessage': return ['我', 'user', (item.content || []).map(c => c.text || ({ image: '〔图片〕', localImage: '〔图片〕', audio: '〔语音〕' }[c.type] || '')).join('')];
    case 'commandExecution': return ['命令', 'tool', '$ ' + (item.command || '') + '\n' + (item.aggregatedOutput || '')];
    case 'reasoning': return null;
    case 'fileChange': return ['文件变更', 'tool', JSON.stringify(item.changes, null, 2)];
    case 'plan': return ['计划', 'tool', item.text || ''];
    case 'mcpToolCall': case 'dynamicToolCall':
      return [item.tool || '工具调用', 'tool', JSON.stringify(item.result || item.error || item.arguments || {}, null, 2)];
    default: return ['任务详情', 'tool', JSON.stringify(item, null, 2)];
  }
}
async function copyReply(button, text) {
  try {
    if (window.isSecureContext && navigator.clipboard) await navigator.clipboard.writeText(text);
    else {
      const field = document.createElement('textarea');
      field.className = 'clipboard-field';
      field.value = text;
      document.body.append(field);
      try {
        field.select();
        if (!document.execCommand('copy')) throw new Error('copy');
      } finally { field.remove(); button.focus({ preventScroll:true }); }
    }
    button.dataset.copied = 'true';
    button.setAttribute('aria-label', '已复制');
    setTimeout(() => { delete button.dataset.copied; button.setAttribute('aria-label', '复制回复'); }, 1600);
  } catch { error(new Error('请长按回复文字复制。')); }
}
function drawQueue() {
  const list = $('queued');
  list.replaceChildren();
  for (const [key, text] of queued) {
    if (delivered.has(key)) continue;
    const row = document.createElement('div');
    row.className = 'msg user';
    const body = document.createElement('div');
    body.className = 'body';
    const status = document.createElement('small');
    status.className = 'queue-state';
    status.textContent = '已排队，等待原客户端接收';
    body.append(text, status);
    row.append(body);
    list.append(row);
  }
}
const conversation = $('conversation');
function nearEnd(box, height = box.clientHeight) {
  return box.scrollHeight - height - box.scrollTop < 60;
}
let previousHeight = conversation.clientHeight;
new ResizeObserver(() => {
  const height = conversation.clientHeight;
  if (height < previousHeight && nearEnd(conversation, previousHeight)) conversation.scrollTop = conversation.scrollHeight;
  previousHeight = height;
}).observe(conversation);

const conversationCache = new Map();
const cachedConversationLimit = 5;
const messages = $('msgs');
const olderButton = $('older-turns');
let olderCursor = null, olderRequest = null;
let turnBlocks = new Map(), historyReady = false;

function cancelHistoryRequest() {
  if (!olderRequest) return;
  const { button, controller } = olderRequest;
  olderRequest = null;
  controller.abort();
  updateOlderButton(button);
}
function saveConversation() {
  cancelHistoryRequest();
  if (!id || !historyReady) return;
  const content = document.createDocumentFragment();
  const scrollTop = conversation.scrollTop;
  while (messages.firstChild) content.append(messages.firstChild);
  conversationCache.set(id, {
    content, scrollTop, rows, turnBlocks, olderCursor, turn, queued, delivered, cwd,
    title: $('title').textContent,
  });
}
function resetHistory() {
  cancelHistoryRequest();
  olderCursor = null;
  historyReady = false;
  turnBlocks = new Map();
  rows = new Map();
  messages.replaceChildren();
  updateOlderButton();
}
function updateOlderButton(button = olderButton, retry = false) {
  if (button === olderButton) button.hidden = !olderCursor;
  button.disabled = olderRequest?.button === button;
  const label = button === olderButton ? '加载更早的消息' : '补载这段消息';
  button.textContent = button.disabled ? '正在加载…' : retry ? '加载失败，点此重试' : label;
}
function turnBlock(tid, parent = $('msgs')) {
  if (!turnBlocks.has(tid)) {
    const block = document.createElement('div');
    turnBlocks.set(tid, block);
    parent.append(block);
  }
  return turnBlocks.get(tid);
}
async function loadOlderTurns(button = olderButton) {
  const cursor = button === olderButton ? olderCursor : button.dataset.cursor;
  if (!cursor || olderRequest || !connected) return;
  const controller = new AbortController();
  const request = olderRequest = { button, controller };
  updateOlderButton(button);
  let failed = false;
  try {
    const page = await rpc('history', { threadId: id, cursor }, controller.signal);
    if (request !== olderRequest) return;
    const fragment = document.createDocumentFragment();
    const anchor = button === olderButton ? messages.firstElementChild : button.nextElementSibling;
    let reachedLoadedTurns = false;
    for (const t of page.history) {
      if (turnBlocks.has(t.id)) {
        reachedLoadedTurns = true;
        continue;
      }
      turnBlock(t.id, fragment);
      for (const item of t.items || []) setItem(t.id, item, false, true);
    }
    const top = anchor?.getBoundingClientRect().top;
    const preserveAnchor = top <= conversation.getBoundingClientRect().bottom;
    messages.insertBefore(fragment, anchor);
    if (button === olderButton) {
      olderCursor = page.nextCursor;
      olderButton.hidden = !olderCursor;
    } else if (page.nextCursor && !reachedLoadedTurns) {
      button.dataset.cursor = page.nextCursor;
    } else {
      button.remove();
    }
    if (anchor && preserveAnchor) conversation.scrollTop += anchor.getBoundingClientRect().top - top;
  } catch { failed = true; }
  finally {
    if (request === olderRequest) {
      olderRequest = null;
      updateOlderButton(button, failed);
    }
  }
}
olderButton.onclick = () => loadOlderTurns();
let lastScrollTop = 0;
conversation.addEventListener('scroll', () => {
  const top = conversation.scrollTop;
  if (top < lastScrollTop && top <= 80) loadOlderTurns();
  lastScrollTop = top;
}, { passive: true });
// 首屏不足一屏时不会触发 scroll，仍响应在顶部继续向前翻的手势。
let touchY;
conversation.addEventListener('touchstart', e => { touchY = e.touches[0].clientY; }, { passive: true });
conversation.addEventListener('touchmove', e => {
  if (conversation.scrollTop <= 1 && e.touches[0].clientY - touchY > 35) {
    touchY = Infinity;
    loadOlderTurns();
  }
}, { passive: true });
conversation.addEventListener('wheel', e => {
  if (conversation.scrollTop <= 1 && e.deltaY < 0) loadOlderTurns();
}, { passive: true });

function setItem(tid, item, live = false, older = false) {
  if (!older && item.type === 'userMessage' && item.clientId) {
    delivered.add(item.clientId);
    if (queued.delete(item.clientId)) drawQueue();
  }
  if (!older && item.type === 'userMessage' && pendingMessage?.thread === id &&
      (pendingMessage.turn ? tid === pendingMessage.turn : (tid === turn?.id && tid !== pendingMessage.previous)) &&
      (item.content || []).map(c => c.text || '').join('') === pendingMessage.text) pendingMessage = null;
  const key = tid + '/' + item.id;
  let row = rows.get(key);
  if (row && !live && JSON.stringify(row.item) === JSON.stringify(item)) {
    if (!older && ((item.type === 'agentMessage' && item.text) || item.type === 'commandExecution')) lastReplyTurn = tid;
    return;
  }
  const msg = display(item);
  if (!msg) return;
  const box = $('conversation');
  const atEnd = live && nearEnd(box);
  if (!row) {
    const el = document.createElement(msg[1] === 'tool' ? 'details' : 'div');
    el.className = 'msg ' + msg[1];
    const who = document.createElement(msg[1] === 'tool' ? 'summary' : 'div');
    who.className = 'who';
    if (msg[1] === 'agent') {
      const mark = document.createElement('span');
      mark.className = 'mark';
      mark.setAttribute('aria-hidden', 'true');
      who.append(mark, msg[0]);
    } else who.textContent = msg[0];
    const body = document.createElement('div');
    body.className = 'body';
    if (msg[1] !== 'user') el.append(who);
    el.append(body);
    turnBlock(tid).append(el);
    row = { body, item, who };
    if (msg[1] === 'agent') {
      const time = document.createElement('time');
      who.append(time);
      row.time = time;
      const copy = document.createElement('button');
      copy.className = 'copy';
      copy.title = '复制回复';
      copy.setAttribute('aria-label', copy.title);
      copy.onclick = () => copyReply(copy, row.item.text);
      row.copy = copy;
      el.append(copy);
    }
    rows.set(key, row);
  }
  row.item = item;
  if (!older && ((msg[1] === 'agent' && msg[2]) || item.type === 'commandExecution')) lastReplyTurn = tid;
  if (row.copy) row.copy.hidden = item.phase === 'commentary';
  if (row.time && !row.time.textContent && item.startedAtMs) {
    row.time.textContent = new Date(item.startedAtMs).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  }
  row.body.parentElement.hidden = msg[1] === 'agent' && !msg[2];
  if (msg[1] === 'agent') {
    if (live && !row.body.textContent && msg[2]) row.body.parentElement.classList.add('arrived');
    row.body.innerHTML = markdown.render(msg[2]);
  }
  else if (item.type === 'userMessage') {
    row.body.replaceChildren();
    for (const part of item.content || []) {
      if (part.type === 'image' && /^data:image\/(?:jpeg|png|webp);base64,/.test(part.url || '')) {
        const photo = document.createElement('img');
        photo.src = part.url;
        photo.alt = '消息图片';
        row.body.append(photo);
      } else row.body.append(part.text || (part.type === 'audio' ? '〔语音〕' : '〔附件〕'));
    }
  } else row.body.textContent = msg[2];
  if (item.type === 'commandExecution') {
    const status = item.exitCode != null ? ' · 退出码 ' + item.exitCode : '';
    row.who.textContent = '命令' + status + ' · ' + (item.command || '').slice(0, 80);
  }
  if (atEnd) box.scrollTop = box.scrollHeight;
}
function showApprovals(list) {
  const box = $('requests');
  box.replaceChildren();
  for (const a of list) {
    const section = document.createElement('section');
    section.className = 'approval';
    const p = a.params;
    const detail = document.createElement('pre');
    const changes = rows.get(p.turnId + '/' + p.itemId)?.item?.changes;
    detail.textContent = [p.command || (a.method.includes('fileChange') ? '文件变更' : '权限请求'),
      p.cwd, p.reason, p.grantRoot, p.permissions && JSON.stringify(p.permissions),
      p.networkApprovalContext && JSON.stringify(p.networkApprovalContext), changes && JSON.stringify(changes)].filter(Boolean).join('\n');
    section.append('等待审批', detail);
    for (const [decision, label] of [['accept', '本次允许'], ['decline', '拒绝']]) {
      const btn = document.createElement('button');
      btn.textContent = label;
      btn.disabled = a.answered || !connected;
      btn.onclick = async () => {
        section.querySelectorAll('button').forEach(b => b.disabled = true);
        try { await rpc('decide', { threadId: id, turnId: p.turnId, token: a.token, decision }); }
        catch (err) { if (id === p.threadId) { select(id); error(err); } }
      };
      section.append(btn);
    }
    box.append(section);
  }
}
function select(next) {
  drafts.set(id || cwd, $('input').value);
  saveConversation();
  events?.close();
  events = null;
  notice = connectionProblem = '';
  id = next;
  const cached = conversationCache.get(id);
  conversationCache.delete(id);
  if (conversationCache.size > cachedConversationLimit) {
    conversationCache.delete(conversationCache.keys().next().value);
  }
  effectiveSettings = null;
  if ($('choice-dialog').open) $('choice-dialog').close();
  if ($('settings-dialog').open) $('settings-dialog').close();
  renderAttachments();
  queued = cached?.queued || new Map();
  delivered = cached?.delivered || new Set();
  drawQueue();
  cwd = cached?.cwd || threads.get(id)?.cwd || directory;
  $('empty').hidden = !!id;
  $('input').value = drafts.get(id || directory) || '';
  $('input').style.height = '';
  history.replaceState(null, '', next ? '#' + next : location.pathname);
  resetHistory();
  if (cached) {
    messages.append(cached.content);
    ({ rows, turnBlocks, olderCursor } = cached);
    historyReady = true;
    updateOlderButton();
  }
  lastReplyTurn = null;
  turn = cached?.turn || null;
  connected = writable = !id;
  $('requests').replaceChildren();
  $('title').textContent = (id && (threads.get(id)?.title || cached?.title || pendingMessage?.text)) || 'Codex';
  if (narrow.matches) drawer(false);
  controls();
  conversation.scrollTop = cached?.scrollTop || 0;
  lastScrollTop = conversation.scrollTop;
  if (id) connectThread(id);
}

function connectThread(next) {
  events?.close();
  $('requests').replaceChildren();
  connected = false;
  controls();
  const source = events = new EventSource('events?history=paged&thread=' + encodeURIComponent(id));
  source.onerror = () => {
    if (source !== events) return;
    connected = false;
    connectionProblem = '连接中断，正在重连…';
    if (source.readyState === EventSource.CLOSED) {
      setTimeout(() => { if (source === events && id === next) connectThread(next); }, 1500);
    }
    $('requests').replaceChildren();
    controls();
  };
  source.onmessage = ({ data }) => {
    if (source !== events || id !== next) return;
    const m = JSON.parse(data);
    if (m.deleted) { forgetThread(m.deleted); loadList(); return; }
    if (m.title) updateTitle(next, m.title);
    if (m.error) {
      source.close();
      resetHistory();
      turn = null;
      queued.clear();
      drawQueue();
      connected = false;
      $('requests').replaceChildren();
      connectionProblem = m.error;
      controls();
      return;
    }
    if (m.init) {
      connectionProblem = '';
      const box = $('conversation');
      const previousTop = box.scrollTop;
      const following = !historyReady;
      const s = m.init;
      if (!historyReady) {
        olderCursor = s.nextCursor;
        updateOlderButton();
      } else if (turnBlocks.size && s.nextCursor && s.history.length &&
                 !s.history.some(t => turnBlocks.has(t.id))) {
        // 新轮次超过首屏大小时，缺的几轮在两段之间补载。
        const gap = document.createElement('button');
        gap.className = 'load-history';
        gap.dataset.cursor = s.nextCursor;
        gap.onclick = () => loadOlderTurns(gap);
        updateOlderButton(gap);
        messages.append(gap);
      }
      historyReady = true;
      lastReplyTurn = null;
      for (const t of s.history) {
        turnBlock(t.id);
        for (const item of t.items || []) setItem(t.id, item);
      }
      turn = s.turn || s.history.at(-1) || null;
      if (s.turn) for (const item of s.items) setItem(s.turn.id, item);
      connected = true;
      writable = s.writable;
      effectiveSettings = s.settings;
      cwd = s.thread.cwd;
      directory = cwd;
      if (!expanded.has(directory)) { expanded.add(directory); drawList(); }
      $('title').textContent = s.thread.title || 'Codex';
      showApprovals(s.approvals);
      controls();
      box.scrollTop = following ? box.scrollHeight : previousTop;
    } else {
      if (m.external && !writable) {
        const following = nearEnd(conversation);
        for (const t of m.external.turns) {
          turn = t;
          for (const item of t.items || []) setItem(t.id, item);
        }
        queued = new Map(m.external.queued.map(q => [q.id, q.text]));
        drawQueue();
        if (following) conversation.scrollTop = conversation.scrollHeight;
      }
      if (m.writable) writable = true;
      if (m.settings) effectiveSettings = m.settings;
      if (m.turn) turn = m.turn;
      if (m.item) setItem(m.turnId, m.item, true);
      if (m.delta && turn?.id === m.turnId) {
        const row = rows.get(m.turnId + '/' + m.itemId);
        if (row) setItem(m.turnId, { ...row.item, [m.key]: (row.item[m.key] || '') + m.delta }, true);
      }
      if (m.approvals) showApprovals(m.approvals);
    }
    controls();
  };
}

async function send() {
  if ($('send').disabled) return;
  const text = $('input').value.trim();
  const target = id;
  const targetDir = directory;
  const draftKey = id || directory;
  const draft = composerDraft();
  const images = draft.images.splice(0);
  const label = [text, ...images.map(() => '〔图片〕')].filter(Boolean).join(' ');
  const echo = { thread: id, directory, previous: turn?.id, text, label };
  renderAttachments();
  pendingMessage = echo;
  notice = '';
  submitting = true;
  $('input').value = '';
  $('input').style.height = '';
  controls();
  $('conversation').scrollTop = $('conversation').scrollHeight;
  try {
    const result = await rpc(target ? 'send' : 'start', { threadId: target, text, images, model: draft.model, permission: draft.permission, directory: targetDir });
    draft.model = draft.permission = '';
    echo.thread = result.threadId;
    echo.turn = result.turnId;
    if (id !== target || (!target && directory !== targetDir)) {
      if (pendingMessage === echo) pendingMessage = null;
      return;
    }
    if (result.queuedId) {
      if (pendingMessage === echo) pendingMessage = null;
      if (writable) select(target);
      writable = false;
      if (!delivered.has(result.queuedId)) queued.set(result.queuedId, label);
      drawQueue();
      $('conversation').scrollTop = $('conversation').scrollHeight;
    } else if (!id) {
      const nextDraft = $('input').value;
      select(result.threadId);
      $('input').value = nextDraft;
      drafts.delete(draftKey);
    } else {
      writable = true;
      if (turn?.id !== result.turnId) turn = { id: result.turnId, status: 'inProgress' };
    }
    loadList();
  } catch (err) {
    draft.images.unshift(...images);
    renderAttachments();
    if (pendingMessage === echo) pendingMessage = null;
    if (id === target && (target || directory === targetDir)) {
      $('input').value = [text, $('input').value].filter(Boolean).join('\n');
      notice = err.code === 'writer_held'
        ? 'Mac 网页服务尚未载入同会话转发功能，草稿已保留。'
        : err.message;
    } else drafts.set(draftKey, [text, drafts.get(draftKey)].filter(Boolean).join('\n'));
  } finally {
    submitting = false;
    controls();
  }
}
$('send').onclick = send;
$('stop').onclick = async () => {
  if (!turn || $('stop').disabled) return;
  $('stop').disabled = true;
  try { await rpc('stop', { threadId: id, turnId: turn.id }); }
  catch (err) { controls(); error(err); }
};
$('input').oninput = () => {
  $('input').style.height = 'auto';
  $('input').style.height = Math.min(140, $('input').scrollHeight) + 'px';
  controls();
};
$('input').onkeydown = e => {
  if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && !matchMedia('(pointer:coarse)').matches) { e.preventDefault(); send(); }
};
$('compose-new').onclick = $('new').onclick = () => newIn(directory);
$('directory').onclick = () => {
  const dirs = new Set([directory, defaultDirectory, ...Array.from(threads.values(), t => t.cwd)]);
  const options = [...dirs].filter(Boolean).map(value => ({ value, label: folderName(value), detail: shortPath(value) }));
  showChoices('选择工作目录', options, directory, option => newIn(option.value));
};
for (const [button, view] of [['recent-view', 'recent'], ['folders-view', 'folders']]) {
  $(button).onclick = () => {
    listView = view;
    localStorage.setItem('codex-sidebar-view', view);
    drawList();
    $('threads').scrollTop = 0;
  };
}
$('search').oninput = drawList;
$('more').onclick = () => loadList(true);
$('close').onclick = $('shade').onclick = () => drawer(false);
function handleAppBack() {
  for (const dialog of [$('choice-dialog'), $('settings-dialog'), actions]) {
    if (!dialog.open) continue;
    if (dialog !== actions || !actionBusy) dialog.close();
    return true;
  }
  if ($('side').classList.contains('open') && narrow.matches) {
    drawer(false);
    return true;
  }
  if (id) {
    select('');
    drawer(true);
    drawList();
    return true;
  }
  return false;
}
document.addEventListener('keydown', e => {
  if (e.key === 'Escape' && handleAppBack()) e.preventDefault();
});
async function refreshConnection() {
  notice = '';
  if (id) connectThread(id);
  $('retry').disabled = true;
  try { await loadList(); }
  finally { $('retry').disabled = false; }
}
$('retry').onclick = refreshConnection;
$('refresh').onclick = refreshConnection;
function toggleSidebar() {
  if (document.querySelector('dialog[open]')) return;
  const open = $('menu').getAttribute('aria-expanded') !== 'true';
  drawer(open);
  if (open) loadList();
}
$('menu').onclick = toggleSidebar;
document.addEventListener('codex:toggle-sidebar', toggleSidebar);
// 兼容仍发送旧事件名的已安装 WebView。
document.addEventListener('codex:open-sidebar', toggleSidebar);
narrow.addEventListener('change', () => drawer(!narrow.matches));
bindComposer();
drawer(!narrow.matches);
select(/^#[a-f0-9-]{36}$/.test(location.hash) ? location.hash.slice(1) : '');
let initialListPending = false;
async function loadInitialList() {
  if (initialListPending || defaultDirectory) return;
  initialListPending = true;
  try {
    if (await loadList() === false && !defaultDirectory) {
      setTimeout(() => { if (!document.hidden) loadInitialList(); }, 4000);
    }
  } finally { initialListPending = false; }
}
window.addEventListener('online', loadInitialList);
document.addEventListener('visibilitychange', () => { if (!document.hidden) loadInitialList(); });
loadInitialList();
