'use strict';
const composerDrafts = new Map();
const permissionLabels = { readOnly: '只读', workspaceWrite: '工作区可写', dangerFullAccess: '完整访问' };
let effectiveSettings = null;
let voiceSession = null;

function composerDraft() {
  const key = id || directory;
  if (!composerDrafts.has(key)) composerDrafts.set(key, { images: [], model: '', permission: '', loading: false });
  return composerDrafts.get(key);
}
function renderAttachments() {
  const draft = composerDraft();
  const box = $('attachments');
  box.replaceChildren();
  box.hidden = !draft.images.length;
  for (const url of draft.images) {
    const wrap = document.createElement('div');
    wrap.className = 'attachment';
    const img = document.createElement('img');
    img.src = url;
    img.alt = '待发送图片';
    const remove = document.createElement('button');
    remove.textContent = '×';
    remove.setAttribute('aria-label', '移除图片');
    remove.onclick = () => {
      draft.images.splice(draft.images.indexOf(url), 1);
      renderAttachments(); controls();
    };
    wrap.append(img, remove); box.append(wrap);
  }
}
async function photoData(file) {
  if (!file.type.startsWith('image/') || file.size > 25 * 1024 * 1024) throw Error('请选择不超过 25 MB 的图片');
  const img = new Image();
  const url = URL.createObjectURL(file);
  try {
    img.src = url;
    await img.decode();
    const ratio = Math.min(1, 1600 / Math.max(img.width, img.height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(img.width * ratio));
    canvas.height = Math.max(1, Math.round(img.height * ratio));
    const g = canvas.getContext('2d');
    g.fillStyle = 'white'; g.fillRect(0, 0, canvas.width, canvas.height);
    g.drawImage(img, 0, 0, canvas.width, canvas.height);
    for (const quality of [0.85, 0.68, 0.45]) {
      const data = canvas.toDataURL('image/jpeg', quality);
      if (data.length <= 950000) return data;
    }
    throw Error('这张图片过大，请先裁剪后再发送');
  } finally { URL.revokeObjectURL(url); }
}
function putDictation(token, text, problem) {
  if (!voiceSession || voiceSession.token !== token) return;
  const dest = voiceSession.key;
  voiceSession = null;
  $('dictate').setAttribute('aria-pressed', 'false');
  if (problem) { error(Error(problem)); return; }
  if (!text) return;
  if (dest !== (id || directory)) {
    drafts.set(dest, [drafts.get(dest), text].filter(Boolean).join(' '));
    return;
  }
  const input = $('input');
  input.setRangeText(text, input.selectionStart, input.selectionEnd, 'end');
  input.dispatchEvent(new Event('input'));
}
function startDictation() {
  if (voiceSession) { voiceSession.recognition?.stop(); return; }
  const token = String(Date.now());
  voiceSession = { token, key: id || directory };
  $('dictate').setAttribute('aria-pressed', 'true');
  if (navigator.userAgent.includes('DSHCodex/2')) {
    location.href = 'dsh-input://dictate/' + token;
    return;
  }
  const Recognition = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (!Recognition || !window.isSecureContext || nativeHost) {
    putDictation(token, '', nativeHost ? '请使用键盘语音输入，或更新 Codex App 后使用此按钮。' : '当前浏览器无法使用语音识别，可使用系统听写。');
    return;
  }
  const rec = new Recognition();
  voiceSession.recognition = rec;
  rec.lang = document.documentElement.lang;
  rec.onresult = e => putDictation(token, e.results[0][0].transcript);
  rec.onerror = () => putDictation(token, '', '语音识别未完成，请检查麦克风或使用系统听写。');
  rec.onend = () => putDictation(token, '');
  try { rec.start(); } catch { putDictation(token, '', '无法启动语音识别'); }
}
function showChoices(title, options, value, pick) {
  const dialog = $('choice-dialog');
  $('choice-title').textContent = title;
  const list = $('choice-list');
  list.replaceChildren();
  for (const option of options) {
    const button = document.createElement('button');
    button.type = 'button';
    button.setAttribute('aria-pressed', String(option.value === value));
    const label = document.createElement('span');
    label.textContent = option.label;
    if (option.detail) {
      const detail = document.createElement('small');
      detail.textContent = option.detail;
      label.append(detail);
    }
    button.append(label);
    button.onclick = () => { dialog.close(); pick(option); };
    list.append(button);
  }
  dialog.showModal();
  list.querySelector('[aria-pressed="true"]')?.focus();
}
function settingChoice(button, title, options, value) {
  const display = option => {
    button.value = option.value;
    button.querySelector('strong').textContent = option.label;
  };
  display(options.find(o => o.value === value) || options[0]);
  button.disabled = false;
  button.onclick = () => showChoices(title, options, button.value, display);
}
let settingsRequest = 0;
async function openComposerSettings() {
  const draft = composerDraft();
  const dialog = $('settings-dialog');
  const request = ++settingsRequest;
  if (!dialog.open) dialog.showModal();
  $('settings-retry').hidden = true;
  $('current-settings').textContent = '正在读取可用设置…';
  for (const button of [$('model-choice'), $('permission-choice')]) {
    button.disabled = true;
    button.querySelector('strong').textContent = '…';
  }
  $('settings-apply').disabled = true;
  try {
    const data = await rpc('options', { directory: cwd || directory });
    if (request !== settingsRequest || !dialog.open || draft !== composerDraft()) return;
    const current = effectiveSettings;
    const fallback = id ? '沿用当前会话' : '使用 Mac 默认';
    $('current-settings').textContent = id && !writable ? '若 Mac 原客户端持有写入权，请在原端切换；排队发送时沿用原会话设置。' :
      [current?.model || (!id && data.defaultModel), permissionLabels[current?.permission]].filter(Boolean).join(' · ') || fallback;
    const inherit = { label: fallback, value: '' };
    settingChoice($('model-choice'), '选择模型', [inherit, ...data.models.map(m => ({ label: m.name, value: m.id }))], draft.model);
    const permissions = Object.entries(permissionLabels)
      .filter(([value]) => value !== 'dangerFullAccess' || data.fullAccess)
      .map(([value, label]) => ({ value, label }));
    settingChoice($('permission-choice'), '选择权限', [inherit, ...permissions], draft.permission);
    $('settings-apply').disabled = false;
  } catch (err) {
    if (!dialog.open || request !== settingsRequest) return;
    $('current-settings').textContent = '读取设置失败：' + err.message;
    $('settings-retry').hidden = false;
  }
}

function bindComposer() {
  $('choice-close').onclick = () => $('choice-dialog').close();
  for (const dialog of [$('choice-dialog'), $('settings-dialog')]) {
    dialog.addEventListener('click', e => {
      if (e.target !== dialog) return;
      const r = dialog.getBoundingClientRect();
      if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) dialog.close();
    });
  }
  $('settings-retry').onclick = $('composer-settings').onclick = openComposerSettings;
  $('settings-cancel').onclick = () => $('settings-dialog').close();
  $('settings-apply').onclick = () => {
    Object.assign(composerDraft(), { model: $('model-choice').value, permission: $('permission-choice').value });
    $('settings-dialog').close(); controls();
  };
  $('attach-image').onclick = () => {
    if (nativeHost && !navigator.userAgent.includes('DSHCodex/2')) return error(Error('请更新 Codex App 以打开系统图片选择器。'));
    $('image-picker').click();
  };
  $('image-picker').onchange = async e => {
    const draft = composerDraft(), files = Array.from(e.target.files);
    e.target.value = '';
    if (draft.images.length + files.length > 4) return error(Error('每次最多发送四张图片'));
    draft.loading = true; controls();
    try { for (const file of files) draft.images.push(await photoData(file)); }
    catch (err) { if (draft === composerDraft()) error(Error(err.name === 'EncodingError' ? '此图片格式无法解码' : err.message)); }
    finally { draft.loading = false; renderAttachments(); controls(); }
  };
  $('dictate').onclick = startDictation;
  document.addEventListener('codex:dictation', e => putDictation(e.detail.token, e.detail.text, e.detail.error));
}
