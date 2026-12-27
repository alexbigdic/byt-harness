import { readFileSync } from "node:fs";

/** Package version shown in the header; resolved at import time. */
const VERSION = (() => {
  try {
    const raw = readFileSync(new URL("../../package.json", import.meta.url), "utf8");
    return (JSON.parse(raw) as { version?: string }).version ?? "dev";
  } catch {
    return "dev";
  }
})();

export const WEB_UI = `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>byt harness</title>
<style>
:root{color-scheme:dark;--bg:#111318;--panel:#171a21;--line:#2a2f3a;--text:#e6e8ee;--muted:#9aa3b2;--accent:#7aa2ff}
*{box-sizing:border-box}html,body{height:100%}body{margin:0;background:var(--bg);color:var(--text);font:14px/1.5 ui-sans-serif,system-ui,sans-serif;display:flex;flex-direction:column;overflow:hidden}
header{flex:0 0 auto;display:flex;align-items:center;gap:12px;padding:12px 18px;border-bottom:1px solid var(--line)}
header b{font-size:16px}header span{color:var(--muted)}
main{flex:1;min-height:0;display:grid;grid-template-columns:240px 1fr;overflow:hidden}
aside{border-right:1px solid var(--line);padding:12px;display:flex;flex-direction:column;min-height:0;overflow:hidden}
aside button{width:100%;margin-bottom:10px;flex:0 0 auto}#sessions{flex:1;min-height:0;overflow:auto}ul{list-style:none;padding:0;margin:0}li{padding:8px;border-radius:6px;cursor:pointer;color:var(--muted);font-size:12px;overflow:hidden}
li:hover,li.active{background:var(--panel);color:var(--text)}
li{display:flex;align-items:center;gap:4px}li .label{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
#sessions li{display:flex;flex-direction:column;align-items:stretch;gap:4px}
#sessions .session-row{display:flex;align-items:center;gap:4px;min-width:0}
li.empty{cursor:default}li .snippet{display:block;width:100%;color:var(--muted);font-size:11px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#session-search{width:100%;margin-bottom:8px;flex:0 0 auto;background:var(--panel);color:var(--text);border:1px solid var(--line);border-radius:7px;padding:7px 8px;font:12px inherit}
#session-search:focus{outline:none;border-color:var(--accent)}
button.mini{width:auto;margin:0;flex:0 0 auto;padding:1px 5px;font-size:11px;line-height:16px;border-radius:4px;opacity:.55}
button.mini.pinned{color:#f0c86a;opacity:1}
li:hover button.mini{opacity:1}button.mini.danger:hover{border-color:#e5484d;color:#e5484d}
section.chat{display:flex;flex-direction:column;min-width:0;min-height:0;padding:16px;gap:10px;overflow:hidden}
#output{flex:1;min-height:0;white-space:pre-wrap;overflow:auto;background:var(--panel);border:1px solid var(--line);border-radius:8px;padding:12px;margin:0;font:13px/1.6 ui-monospace,SFMono-Regular,Menlo,monospace}
#prompt{width:100%;height:96px;resize:vertical;background:var(--panel);color:var(--text);border:1px solid var(--line);border-radius:8px;padding:10px;font:13px/1.5 inherit}
.row{display:flex;gap:8px;align-items:center}button{background:#242a36;color:var(--text);border:1px solid var(--line);border-radius:7px;padding:8px 12px;cursor:pointer}
button.primary{background:var(--accent);color:#07101f;border-color:var(--accent);font-weight:600}button:disabled{opacity:.5;cursor:not-allowed}
.edit-banner{display:flex;align-items:center;gap:8px;padding:6px 8px;border:1px solid #d4a72c;border-radius:6px;background:#241f12;color:#f0c86a;font-size:12px}
.edit-banner.hidden{display:none}
.edit-banner button{margin-left:auto;padding:2px 8px;font-size:11px;line-height:16px}
.suggestions{display:flex;flex-direction:column;gap:2px;max-height:170px;overflow:auto;background:var(--panel);border:1px solid var(--line);border-radius:7px;padding:4px}
.suggestions.hidden{display:none}
.suggestions .suggestion{display:flex;align-items:center;width:100%;margin:0;padding:5px 8px;border:0;border-radius:5px;background:transparent;text-align:left;font:12px ui-monospace,SFMono-Regular,Menlo,monospace;color:var(--text)}
.suggestions .suggestion:hover,.suggestions .suggestion.active{background:#242a36}
.suggestions .sname{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.suggestions .sdesc{color:var(--muted);margin-left:8px;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
#previews{display:flex;flex-wrap:wrap;gap:8px}#previews:empty{display:none}
#previews .thumb{position:relative}
#previews img{height:64px;border:1px solid var(--line);border-radius:6px;display:block}
#previews button{position:absolute;top:-6px;right:-6px;padding:0 5px;border-radius:50%;font-size:11px;line-height:16px;height:18px;min-width:18px}
#output img.thumb{max-height:140px;max-width:220px;border:1px solid var(--line);border-radius:6px;margin:4px 6px 4px 0;vertical-align:top}
.composer.drop textarea{border-color:var(--accent)}
.md{white-space:pre-wrap}
.md h1,.md h2,.md h3,.md h4{margin:.4em 0 .2em;font-size:1.05em;line-height:1.3}
.md p{margin:.25em 0}
.md pre.code{position:relative;background:#0d1015;border:1px solid var(--line);border-radius:6px;padding:8px;overflow:auto;white-space:pre}
.md pre.code .copy-code{position:absolute;top:6px;right:6px;padding:2px 7px;font-size:11px;line-height:16px;border:1px solid var(--line);border-radius:5px;background:#171a21;color:var(--muted);opacity:.75}
.md pre.code .copy-code:hover{opacity:1;color:var(--text)}
.msg-actions{display:flex;gap:6px;margin:2px 0 10px}
.msg-actions .msg-btn{padding:1px 7px;font-size:11px;line-height:17px;border-radius:5px;background:#242a36;color:var(--muted)}
.msg-actions .msg-btn:hover{color:var(--text);border-color:var(--accent)}
.md code{background:#0d1015;border-radius:4px;padding:0 3px;font-family:ui-monospace,Menlo,monospace}
.md pre.code code{background:none;padding:0}
.md ul,.md ol{margin:.25em 0;padding-left:20px}
.md blockquote{border-left:3px solid var(--line);margin:.25em 0;padding-left:8px;color:var(--muted)}
.md a{color:var(--accent)}
.md hr{border:0;border-top:1px solid var(--line);margin:.5em 0}
.tool{margin:8px 0;border:1px solid var(--line);border-radius:6px;overflow:hidden;background:#0d1015;font:12px/1.5 ui-monospace,SFMono-Regular,Menlo,monospace}
.tool-head{padding:5px 8px;background:#141821;color:var(--muted)}.tool-head span{color:var(--text)}
pre.diff{margin:0;padding:6px 0;font:inherit;white-space:pre;overflow:auto;max-height:360px;color:var(--muted)}
pre.diff .dline{display:block;padding:0 8px;min-height:1.5em}
pre.diff .dline.add{color:#8ee6b0;background:rgba(46,160,67,.14)}
pre.diff .dline.del{color:#ff9b9f;background:rgba(229,72,77,.14)}
pre.diff .dline.hunk{color:#8ab4ff}
pre.diff .dline.meta{color:#b8c0cf}
.approval-title{font-weight:600;color:#f0c86a}
.approval-body{max-height:280px;overflow:auto;background:#0d1015;border:1px solid var(--line);border-radius:6px;padding:6px;font:12px/1.5 ui-monospace,Menlo,monospace;white-space:pre-wrap}
.approval-body pre.diff{padding:0;border:0;background:none}
#status{color:var(--muted);font-size:12px;min-height:18px}.hint{color:var(--muted);font-size:11px}.composer{display:flex;flex-direction:column;gap:6px;flex:0 0 auto}.approval{border:1px solid #d4a72c;border-radius:8px;padding:8px;background:#241f12;display:flex;flex-direction:column;gap:6px;font-size:12px}
.approval.hidden{display:none}
.approval .row{gap:6px}
.approval button.danger{border-color:#e5484d;color:#ff8b8f}
.menu{display:none}
#model{cursor:pointer;text-decoration:underline dotted}
#model:hover{color:var(--text)}
.side-title{flex:0 0 auto;margin:10px 0 4px;font-size:11px;text-transform:uppercase;letter-spacing:.06em;color:var(--muted)}
#skills{flex:0 1 auto;max-height:38%;min-height:0;overflow:auto}
#skills li{display:flex;align-items:center;gap:4px;cursor:default}
#skills li .label{flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;cursor:pointer}
#skills li.draft .label{color:var(--text)}
#skills li.active .label{color:var(--muted);cursor:default}
#skills pre.draft{flex:1 0 100%;margin:4px 0 0;padding:6px;background:#0d1015;border:1px solid var(--line);border-radius:6px;font-size:11px;white-space:pre-wrap;max-height:160px;overflow:auto}
@media(max-width:700px){
  main{grid-template-columns:1fr}
  aside{position:fixed;top:0;bottom:0;left:0;width:78%;max-width:320px;background:var(--bg);z-index:6;transform:translateX(-101%);transition:transform .15s ease;box-shadow:none}
  aside.open{transform:none;box-shadow:0 0 0 100vmax rgba(0,0,0,.55)}
  .menu{display:inline-block}
  header{padding:10px 12px;gap:8px;flex-wrap:wrap}
  section.chat{padding:10px}
  #prompt{height:76px}
}
</style>
</head>
<body>
<header><button id="menu" class="menu" title="Sessions">☰</button><b>byt</b><span id="model">loading…</span><span id="mode"></span><span id="ver">web v${VERSION}</span><button id="export" title="Download this session as Markdown">Export</button><span id="tokens"></span><span id="session-label"></span></header>
<main>
<aside><button id="new">New session</button><input id="session-search" type="search" placeholder="Search sessions…" autocomplete="off" aria-label="Search sessions"><ul id="sessions"></ul>
<div class="side-title" id="skills-title">Skills</div>
<ul id="skills"></ul></aside>
<section class="chat">
<pre id="output"></pre>
<div class="composer" id="composer">
<div id="approval" class="approval hidden"></div>
<div id="previews"></div>
<div id="edit-banner" class="edit-banner hidden"><span id="edit-label">Editing an earlier message · sending creates a branch</span><button id="edit-cancel" type="button">Cancel</button></div>
<div id="suggestions" class="suggestions hidden" role="listbox" aria-label="Suggestions"></div>
<textarea id="prompt" placeholder="Ask byt to inspect or change the workspace… (@ files, / commands)"></textarea>
<div class="hint">Enter 发送 · Shift+Enter 换行 · @ 文件 · / 命令 · 可粘贴或拖拽图片</div>
<div class="row"><button id="attach" title="Attach images">📎</button><input id="files" type="file" accept="image/png,image/jpeg,image/webp,image/gif" multiple hidden><button class="primary" id="send">Send</button><button id="stop" disabled>Stop</button><span id="status"></span></div>
</div>
</section>
</main>
<script>
const $ = (id) => document.getElementById(id);
let session = new URLSearchParams(location.search).get('session') || null, controller = null, tokens = {in:0,out:0,cost:0};
let modelOverride = sessionStorage.getItem('byt_model') || '';
let defaultModel = '';
let token = sessionStorage.getItem('byt_token') || '';
const out = $('output');
const MAX_IMAGES = 4, MAX_IMAGE_BYTES = 2 * 1024 * 1024;
let pendingImages = [];
let searchQuery = '', searchTimer = null, searchSeq = 0;
let availableCommands = [];
let suggestionItems = [], suggestionKind = null, suggestionIndex = 0;
let suggestionStart = 0, suggestionEnd = 0, suggestionSeq = 0, suggestionTimer = null;
let editing = null;
function addFiles(files) {
  for (const file of files) {
    if (pendingImages.length >= MAX_IMAGES) { setStatus('at most ' + MAX_IMAGES + ' images'); break; }
    if (!/^image\\/(png|jpeg|webp|gif)$/.test(file.type)) { setStatus('unsupported image: ' + (file.type || file.name)); continue; }
    if (file.size > MAX_IMAGE_BYTES) { setStatus('image too large: ' + file.name); continue; }
    const reader = new FileReader();
    reader.onload = () => { pendingImages.push({name: file.name, dataUrl: String(reader.result)}); renderPreviews(); };
    reader.onerror = () => setStatus('could not read ' + file.name);
    reader.readAsDataURL(file);
  }
}
function renderPreviews() {
  const box = $('previews'); box.textContent = '';
  pendingImages.forEach((image, index) => {
    const wrap = document.createElement('span'); wrap.className = 'thumb';
    const img = document.createElement('img'); img.src = image.dataUrl; img.alt = image.name; img.title = image.name;
    const remove = document.createElement('button'); remove.textContent = '×'; remove.title = 'Remove';
    remove.onclick = () => { pendingImages.splice(index, 1); renderPreviews(); };
    wrap.append(img, remove); box.appendChild(wrap);
  });
}
function withAuth(extra) {
  const headers = new Headers(extra || {});
  if (token) headers.set('authorization', 'Bearer ' + token);
  return headers;
}
async function apiFetch(url, options = {}) {
  let response = await fetch(url, {...options, headers: withAuth(options.headers)});
  if (response.status === 401) {
    const entered = prompt('Access token required');
    if (entered && entered.trim()) {
      token = entered.trim();
      sessionStorage.setItem('byt_token', token);
      response = await fetch(url, {...options, headers: withAuth(options.headers)});
    }
  }
  return response;
}
function escapeHtml(value) {
  return String(value).split('&').join('&amp;').split('<').join('&lt;').split('>').join('&gt;').split('"').join('&quot;');
}
function detectSuggestionContext(value, cursor) {
  const text = String(value == null ? '' : value);
  const position = Math.max(0, Math.min(Number(cursor) || 0, text.length));
  let start = position;
  while (start > 0 && !/\\s/.test(text[start - 1])) start -= 1;
  if (text[start] === '@') {
    const query = text.slice(start + 1, position);
    if (!/\\s/.test(query)) return {kind: 'file', start, end: position, query};
  }
  if (text.startsWith('/')) {
    const prefix = text.slice(0, position);
    if (/^\\/[^\\s]*$/.test(prefix)) return {kind: 'command', start: 0, end: position, query: prefix.slice(1)};
  }
  return null;
}
function rankCommands(commands, query) {
  const needle = String(query == null ? '' : query).toLowerCase();
  return (Array.isArray(commands) ? commands : [])
    .filter((command) => command && typeof command.name === 'string' && command.name.toLowerCase().startsWith(needle))
    .sort((a, b) => a.name.localeCompare(b.name))
    .slice(0, 8);
}
function suggestionReplacement(value, start, end, insert) {
  const text = String(value == null ? '' : value);
  const from = Math.max(0, Math.min(Number(start) || 0, text.length));
  const to = Math.max(from, Math.min(Number(end) || from, text.length));
  const after = text.slice(to);
  const suffix = /^\\s/.test(after) ? '' : ' ';
  const next = text.slice(0, from) + insert + suffix + after;
  return {value: next, cursor: from + insert.length + suffix.length};
}
function toolSummary(name, input) {
  const r = input && typeof input === 'object' ? input : {};
  const path = typeof r.path === 'string' ? r.path : '';
  if (name === 'run_command') return '$ ' + String(r.command == null ? '' : r.command);
  if (name === 'read_file') return path + (r.offset ? ':' + r.offset : '') + (r.limit ? '+' + r.limit : '');
  if (name === 'write_file' || name === 'edit_file') return path;
  if (name === 'list_dir') return path || '.';
  if (name === 'glob') return String(r.pattern == null ? '' : r.pattern);
  if (name === 'grep') return String(r.pattern == null ? '' : r.pattern) + ' ' + (path || '.');
  if (name === 'todo_write') return '';
  if (name === 'subagent') return String(r.description == null ? '' : r.description);
  let text = '';
  try { text = JSON.stringify(input == null ? {} : input); } catch { text = String(input); }
  return text.length > 160 ? text.slice(0, 159) + '…' : text;
}
function diffFromInput(name, input) {
  const r = input && typeof input === 'object' ? input : {};
  if (name === 'write_file') {
    const content = String(r.content == null ? '' : r.content).split('\\r\\n').join('\\n');
    return content.split('\\n').map((text) => ({kind: 'add', text: '+' + text}));
  }
  if (name !== 'edit_file') return null;
  let edits = r.edits;
  if (typeof edits === 'string') { try { edits = JSON.parse(edits); } catch { edits = []; } }
  if (!Array.isArray(edits)) {
    edits = typeof r.old_string === 'string' && typeof r.new_string === 'string'
      ? [{old_string: r.old_string, new_string: r.new_string}]
      : [];
  }
  if (!edits.length) return null;
  const lines = [];
  edits.forEach((edit, index) => {
    if (index) lines.push({kind: 'meta', text: '@@ edit ' + (index + 1) + ' @@'});
    const oldText = String(edit && edit.old_string != null ? edit.old_string : '').split('\\r\\n').join('\\n');
    const newText = String(edit && edit.new_string != null ? edit.new_string : '').split('\\r\\n').join('\\n');
    const oldLines = oldText.split('\\n');
    const newLines = newText.split('\\n');
    let start = 0;
    while (start < oldLines.length && start < newLines.length && oldLines[start] === newLines[start]) start += 1;
    let oldEnd = oldLines.length;
    let newEnd = newLines.length;
    while (oldEnd > start && newEnd > start && oldLines[oldEnd - 1] === newLines[newEnd - 1]) {
      oldEnd -= 1;
      newEnd -= 1;
    }
    for (let i = 0; i < start; i += 1) lines.push({kind: 'context', text: ' ' + oldLines[i]});
    for (let i = start; i < oldEnd; i += 1) lines.push({kind: 'del', text: '-' + oldLines[i]});
    for (let i = start; i < newEnd; i += 1) lines.push({kind: 'add', text: '+' + newLines[i]});
    for (let i = oldEnd; i < oldLines.length; i += 1) lines.push({kind: 'context', text: ' ' + oldLines[i]});
  });
  return lines;
}
function renderDiffLines(lines, max) {
  const limit = max || 80;
  let html = '<pre class="diff">';
  for (const item of lines.slice(0, limit)) {
    const cls = item.kind === 'add' ? ' add' : item.kind === 'del' ? ' del' : item.kind === 'hunk' ? ' hunk' : item.kind === 'meta' ? ' meta' : '';
    html += '<span class="dline' + cls + '">' + escapeHtml(item.text) + '</span>';
  }
  if (lines.length > limit) {
    html += '<span class="dline meta">… +' + (lines.length - limit) + ' more lines</span>';
  }
  return html + '</pre>';
}
function summaryDiffLines(summary) {
  const raw = String(summary || '').split('\\r\\n').join('\\n').split('\\n');
  if (!raw.some((line) => line.startsWith('+') || line.startsWith('-'))) return null;
  return raw.map((text, index) => {
    if (index === 0) return {kind: 'meta', text};
    if (text.startsWith('+++ ') || text.startsWith('--- ')) return {kind: 'meta', text};
    if (text.startsWith('@@')) return {kind: 'hunk', text};
    if (text.startsWith('+')) return {kind: 'add', text};
    if (text.startsWith('-')) return {kind: 'del', text};
    return {kind: 'context', text};
  });
}
function toolCallHtml(name, input) {
  const head = '<div class="tool-head">→ ' + escapeHtml(name) + ' <span>' + escapeHtml(toolSummary(name, input)) + '</span></div>';
  const lines = diffFromInput(name, input);
  if (lines && lines.length) return '<div class="tool">' + head + renderDiffLines(lines) + '</div>';
  return '<div class="tool">' + head + '</div>';
}
function appendToolCall(name, input) {
  const stick = nearBottom();
  const wrap = document.createElement('div');
  wrap.innerHTML = toolCallHtml(name, input);
  if (wrap.firstElementChild) out.appendChild(wrap.firstElementChild);
  if (stick) out.scrollTop = out.scrollHeight;
}
function parseArgs(raw) {
  try {
    const value = JSON.parse(raw || '{}');
    return value && typeof value === 'object' ? value : {};
  } catch {
    return {};
  }
}
function decorateCodeBlocks(root) {
  if (!root) return;
  root.querySelectorAll('pre.code').forEach((pre) => {
    if (pre.querySelector('button.copy-code')) return;
    const button = document.createElement('button');
    button.type = 'button'; button.className = 'copy-code'; button.textContent = 'Copy'; button.title = 'Copy code';
    pre.appendChild(button);
  });
}
async function copyText(text) {
  if (navigator.clipboard && navigator.clipboard.writeText) {
    try { await navigator.clipboard.writeText(text); return true; } catch (error) {}
  }
  const area = document.createElement('textarea');
  area.value = text; area.style.position = 'fixed'; area.style.opacity = '0';
  document.body.appendChild(area); area.select();
  let ok = false;
  try { ok = document.execCommand('copy'); } catch (error) {}
  area.remove();
  return ok;
}
function appendMessageActions(actions) {
  const row = document.createElement('div'); row.className = 'msg-actions';
  for (const action of actions) {
    const button = document.createElement('button');
    button.type = 'button'; button.className = 'msg-btn';
    button.textContent = action.label; button.title = action.title || action.label;
    button.disabled = Boolean(controller);
    button.onclick = () => { if (!controller) action.onClick(); };
    row.appendChild(button);
  }
  out.appendChild(row);
}
function clearEdit() {
  editing = null;
  const banner = $('edit-banner');
  if (banner) banner.classList.add('hidden');
}
function cancelEdit() {
  clearEdit();
  $('prompt').value = '';
  pendingImages = [];
  renderPreviews();
  hideSuggestions();
}
function beginEdit(sessionId, atMessage, message) {
  if (controller) return;
  editing = {sessionId, atMessage};
  const promptBox = $('prompt');
  promptBox.value = String(message.content || '');
  promptBox.setSelectionRange(promptBox.value.length, promptBox.value.length);
  pendingImages = (message.images || []).map((image, index) => ({name: 'image-' + (index + 1), dataUrl: image.url}));
  renderPreviews(); hideSuggestions();
  $('edit-label').textContent = 'Editing message #' + (atMessage + 1) + ' · sending creates a branch';
  $('edit-banner').classList.remove('hidden');
  promptBox.focus();
  setStatus('editing message · sending creates a branch');
}
async function forkSessionAt(sourceId, atMessage) {
  const r = await apiFetch('/api/sessions/' + encodeURIComponent(sourceId) + '/fork', {
    method: 'POST',
    headers: {'content-type': 'application/json'},
    body: JSON.stringify({atMessage}),
  });
  if (!r.ok) { setStatus('fork failed: HTTP ' + r.status); return null; }
  return r.json();
}
async function branchAndRun(sourceId, atMessage, promptText, images) {
  if (controller) return;
  setStatus('creating branch…');
  const meta = await forkSessionAt(sourceId, atMessage);
  if (!meta) return;
  await openSession(meta.id);
  $('prompt').value = String(promptText || '');
  pendingImages = (images || []).map((image, index) => ({
    name: 'image-' + (index + 1),
    dataUrl: typeof image === 'string' ? image : image.url,
  }));
  renderPreviews();
  await send();
}
function linkify(escaped) {
  let out = ''; let rest = escaped;
  for (;;) {
    const open = rest.indexOf('[');
    if (open < 0) break;
    const close = rest.indexOf('](', open);
    if (close < 0) break;
    const end = rest.indexOf(')', close + 2);
    if (end < 0) break;
    const label = rest.slice(open + 1, close);
    const href = rest.slice(close + 2, end);
    out += rest.slice(0, open);
    out += href.startsWith('http://') || href.startsWith('https://')
      ? '<a href="' + href + '" target="_blank" rel="noreferrer">' + label + '</a>'
      : label + ' (' + href + ')';
    rest = rest.slice(end + 1);
  }
  return out + rest;
}
function inline(raw) {
  return String(raw).split('\`').map((part, index) => {
    if (index % 2 === 1) return '<code>' + escapeHtml(part) + '</code>';
    return part.split('**').map((chunk, bold) => {
      const html = linkify(escapeHtml(chunk));
      return bold % 2 === 1 ? '<strong>' + html + '</strong>' : html;
    }).join('');
  }).join('');
}
function renderMarkdown(text) {
  const blocks = String(text).split('\\n\\n');
  const html = [];
  for (const block of blocks) {
    const lines = block.split('\\n').filter((line) => line !== '');
    if (lines.length === 0) continue;
    if (lines[0].startsWith('\`\`\`')) {
      const body = lines.slice(1);
      const closed = body.length > 0 && body[body.length - 1].startsWith('\`\`\`');
      html.push('<pre class="code"><code>' + escapeHtml((closed ? body.slice(0, -1) : body).join('\\n')) + '</code></pre>');
      continue;
    }
    const isTableRow = (line) => line.trim().startsWith('|') && line.trim().endsWith('|');
    if (lines.length >= 2 && lines.every(isTableRow) && /^[|: -]+$/.test(lines[1].trim()) && lines[1].includes('-')) {
      const cells = (line) => line.trim().slice(1, -1).split('|').map((cell) => inline(cell.trim()));
      const header = cells(lines[0]);
      const rows = lines.slice(2).map(cells);
      html.push('<table><thead><tr>' + header.map((cell) => '<th>' + cell + '</th>').join('') + '</tr></thead><tbody>' + rows.map((row) => '<tr>' + row.map((cell) => '<td>' + cell + '</td>').join('') + '</tr>').join('') + '</tbody></table>');
      continue;
    }
    if (lines.every((line) => line.startsWith('- ') || line.startsWith('* '))) {
      html.push('<ul>' + lines.map((line) => '<li>' + inline(line.slice(2)) + '</li>').join('') + '</ul>');
      continue;
    }
    if (lines.every((line) => { const dot = line.indexOf('. '); return dot > 0 && /^[0-9]+$/.test(line.slice(0, dot)); })) {
      html.push('<ol>' + lines.map((line) => '<li>' + inline(line.slice(line.indexOf('. ') + 2)) + '</li>').join('') + '</ol>');
      continue;
    }
    if (lines.every((line) => line.startsWith('> '))) {
      html.push('<blockquote>' + inline(lines.map((line) => line.slice(2)).join(' ')) + '</blockquote>');
      continue;
    }
    if (lines.length === 1 && (lines[0] === '---' || lines[0] === '***')) { html.push('<hr>'); continue; }
    let level = 0;
    while (lines[0][level] === '#') level += 1;
    if (level >= 1 && level <= 6 && lines[0][level] === ' ') {
      const rest = lines.slice(1).join('\\n');
      html.push('<h' + level + '>' + inline(lines[0].slice(level + 1)) + '</h' + level + '>');
      if (rest !== '') html.push(renderMarkdown(rest));
      continue;
    }
    html.push('<p>' + inline(lines.join(' ')) + '</p>');
  }
  return html.join('');
}
let assistantBlock = null, assistantText = '', renderTimer = null;
function appendAssistant(text) {
  if (!text) return;
  if (!assistantBlock) {
    assistantBlock = document.createElement('div');
    assistantBlock.className = 'md';
    out.appendChild(assistantBlock);
  }
  assistantText += text;
  if (renderTimer) return;
  renderTimer = setTimeout(() => {
    renderTimer = null;
    if (assistantBlock) { assistantBlock.innerHTML = renderMarkdown(assistantText); decorateCodeBlocks(assistantBlock); }
    if (nearBottom()) out.scrollTop = out.scrollHeight;
  }, 80);
}
function finishAssistant() {
  if (renderTimer) { clearTimeout(renderTimer); renderTimer = null; }
  if (assistantBlock) { assistantBlock.innerHTML = renderMarkdown(assistantText); decorateCodeBlocks(assistantBlock); }
  assistantBlock = null; assistantText = '';
}
function nearBottom() { return out.scrollHeight - out.scrollTop - out.clientHeight < 80; }
function line(text) { const stick = nearBottom(); out.appendChild(document.createTextNode(text)); if (stick) out.scrollTop = out.scrollHeight; }
function imageThumb(src, alt) {
  const stick = nearBottom();
  const img = document.createElement('img'); img.className = 'thumb'; img.src = src; img.alt = alt || '';
  out.appendChild(img); out.appendChild(document.createTextNode('\\n'));
  if (stick) out.scrollTop = out.scrollHeight;
}
function setStatus(text) { $('status').textContent = text || ''; }
function money(value) {
  if (!value) return '';
  if (value < 0.0001) return '<$0.0001';
  return value < 1 ? '$' + value.toFixed(4).replace(/0+$/, '').replace(/\.$/, '') : '$' + value.toFixed(2);
}
function setTokens() {
  const cost = money(tokens.cost);
  $('tokens').textContent = tokens.in || tokens.out
    ? '· ' + tokens.in + ' in / ' + tokens.out + ' out' + (cost ? ' · ' + cost : '')
    : '';
}
function showModel(name) { $('model').textContent = name + (modelOverride && modelOverride !== name ? ' (override)' : ''); }
function resetTokens() { tokens = {in:0,out:0,cost:0}; setTokens(); }
function shortTitle(t) { t = String(t || 'untitled'); return t.length > 42 ? t.slice(0, 41) + '…' : t; }
function when(ts) { if (!ts) return ''; const d = new Date(ts); if (isNaN(d)) return ''; const diff = Date.now() - d.getTime(); if (diff < 60000) return 'now'; if (diff < 3600000) return Math.floor(diff/60000) + 'm'; if (diff < 86400000) return Math.floor(diff/3600000) + 'h'; return Math.floor(diff/86400000) + 'd'; }
function shortId(id) { const i = id.indexOf('-'); return i === -1 ? id : id.slice(i + 1); }
function rememberSession(id) {
  session = id;
  try { history.replaceState(null, '', '?session=' + encodeURIComponent(id)); } catch {}
  $('session-label').textContent = id ? '· ' + shortId(id) : '· new session';
}
async function health() {
  const r = await apiFetch('/api/health'); const h = await r.json();
  defaultModel = h.model;
  showModel(modelOverride || h.model);
  $('mode').textContent = h.mode + (h.sessions ? ' · sessions' : ' · no sessions');
}
async function skills() {
  const r = await apiFetch('/api/skills'); if (!r.ok) return;
  const data = await r.json();
  const list = $('skills'); list.textContent = '';
  $('skills-title').textContent = 'Skills (' + (data.skills.length + data.drafts.length) + ')';
  for (const draft of data.drafts) {
    const li = document.createElement('li'); li.className = 'draft';
    const label = document.createElement('span'); label.className = 'label';
    label.textContent = draft.name + ' · ' + draft.confidence; label.title = draft.description;
    label.onclick = () => { void toggleDraft(li, draft.name); };
    const approve = document.createElement('button'); approve.className = 'mini'; approve.textContent = '✓'; approve.title = 'Approve';
    approve.onclick = () => { void skillAction(draft.name, 'approve'); };
    const reject = document.createElement('button'); reject.className = 'mini danger'; reject.textContent = '×'; reject.title = 'Reject';
    reject.onclick = () => { void skillAction(draft.name, 'reject'); };
    li.append(label, approve, reject); list.appendChild(li);
  }
  for (const skill of data.skills) {
    const li = document.createElement('li'); li.className = 'active';
    const label = document.createElement('span'); label.className = 'label';
    label.textContent = skill.name; label.title = skill.description + ' (' + skill.source + ')';
    li.append(label); list.appendChild(li);
  }
}
async function toggleDraft(li, name) {
  const existing = li.querySelector('pre.draft');
  if (existing) { existing.remove(); return; }
  const r = await apiFetch('/api/skills/' + encodeURIComponent(name));
  if (!r.ok) { setStatus('cannot load draft'); return; }
  const data = await r.json();
  const pre = document.createElement('pre'); pre.className = 'draft'; pre.textContent = data.content;
  li.appendChild(pre);
}
async function skillAction(name, action) {
  const r = await apiFetch('/api/skills/' + encodeURIComponent(name) + '/' + action, {method:'POST'});
  setStatus(r.ok ? action + 'd ' + name : action + ' failed: HTTP ' + r.status);
  await skills();
}
function sessionItem(s, snippet) {
  const li = document.createElement('li');
  li.title = s.id; li.dataset.id = s.id; if (s.id === session) li.className = 'active';
  const label = document.createElement('span'); label.className = 'label';
  label.textContent = shortTitle(s.title) + ' · ' + shortId(s.id) + (s.updatedAt ? ' · ' + when(s.updatedAt) : '');
  const rename = document.createElement('button'); rename.className = 'mini'; rename.textContent = '✎'; rename.title = 'Rename session';
  rename.onclick = (e) => { e.stopPropagation(); void renameSession(s); };
  const fork = document.createElement('button'); fork.className = 'mini'; fork.textContent = '⑂'; fork.title = 'Fork session';
  fork.onclick = (e) => { e.stopPropagation(); void forkSession(s); };
  const remove = document.createElement('button'); remove.className = 'mini danger'; remove.textContent = '×'; remove.title = 'Delete session';
  remove.onclick = (e) => { e.stopPropagation(); void deleteSession(s); };
  const pin = document.createElement('button');
  pin.className = 'mini' + (s.pinned ? ' pinned' : '');
  pin.textContent = s.pinned ? '★' : '☆';
  pin.title = s.pinned ? 'Unpin session' : 'Pin session';
  pin.onclick = (e) => { e.stopPropagation(); void togglePin(s); };
  const row = document.createElement('div'); row.className = 'session-row';
  row.append(label, pin, rename, fork, remove);
  li.appendChild(row);
  if (snippet) {
    const excerpt = document.createElement('span'); excerpt.className = 'snippet'; excerpt.textContent = String(snippet);
    li.appendChild(excerpt);
  }
  li.onclick = () => {
    document.querySelector('aside').classList.remove('open');
    void openSession(s.id);
  };
  return li;
}
async function searchSessions() {
  const query = searchQuery;
  const seq = ++searchSeq;
  const r = await apiFetch('/api/sessions/search?q=' + encodeURIComponent(query) + '&limit=30');
  if (seq !== searchSeq || query !== searchQuery) return [];
  if (!r.ok) { setStatus('search failed: HTTP ' + r.status); return []; }
  const data = await r.json();
  if (seq !== searchSeq || query !== searchQuery) return [];
  const list = $('sessions'); list.textContent = '';
  const hits = data.hits || [];
  if (hits.length === 0) {
    const empty = document.createElement('li'); empty.className = 'empty'; empty.textContent = 'No matching sessions';
    list.appendChild(empty);
    return [];
  }
  for (const hit of hits) list.appendChild(sessionItem(hit.meta, hit.snippet));
  return hits.map((hit) => hit.meta);
}
async function sessions() {
  if (searchQuery) return searchSessions();
  const r = await apiFetch('/api/sessions'); if (!r.ok) return [];
  const data = await r.json();
  const list = $('sessions'); list.textContent = '';
  for (const s of data.sessions) list.appendChild(sessionItem(s));
  return data.sessions;
}
function clearSearch() {
  if (searchTimer) { clearTimeout(searchTimer); searchTimer = null; }
  searchQuery = '';
  searchSeq += 1;
  $('session-search').value = '';
}
function onSessionSearch(event) {
  const value = String(event.target.value || '').trim();
  searchQuery = value;
  if (searchTimer) { clearTimeout(searchTimer); searchTimer = null; }
  if (!value) { searchSeq += 1; void sessions(); return; }
  searchTimer = setTimeout(() => { searchTimer = null; void sessions(); }, 180);
}
function hideSuggestions() {
  if (suggestionTimer) { clearTimeout(suggestionTimer); suggestionTimer = null; }
  suggestionSeq += 1;
  suggestionKind = null; suggestionItems = []; suggestionIndex = 0;
  const box = $('suggestions');
  if (box) { box.classList.add('hidden'); box.textContent = ''; }
}
function renderSuggestions() {
  const box = $('suggestions');
  box.textContent = '';
  if (!suggestionKind || suggestionItems.length === 0) { box.classList.add('hidden'); return; }
  box.classList.remove('hidden');
  suggestionItems.forEach((item, index) => {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'suggestion' + (index === suggestionIndex ? ' active' : '');
    button.setAttribute('role', 'option');
    button.setAttribute('aria-selected', index === suggestionIndex ? 'true' : 'false');
    const name = document.createElement('span'); name.className = 'sname';
    name.textContent = suggestionKind === 'file' ? '@' + item.path : '/' + item.name;
    button.appendChild(name);
    if (suggestionKind === 'command' && item.description) {
      const desc = document.createElement('span'); desc.className = 'sdesc'; desc.textContent = item.description;
      button.appendChild(desc);
    }
    button.title = suggestionKind === 'file' ? item.path : '/' + item.name + (item.description ? ' — ' + item.description : '');
    button.onmouseenter = () => {
      if (suggestionIndex === index) return;
      suggestionIndex = index;
      highlightSuggestion();
    };
    button.onmousedown = (event) => { event.preventDefault(); applySuggestion(index); };
    button.onclick = (event) => { event.preventDefault(); applySuggestion(index); };
    box.appendChild(button);
  });
}
function highlightSuggestion() {
  const buttons = $('suggestions').querySelectorAll('.suggestion');
  buttons.forEach((button, index) => {
    const active = index === suggestionIndex;
    button.classList.toggle('active', active);
    button.setAttribute('aria-selected', active ? 'true' : 'false');
    if (active && button.scrollIntoView) button.scrollIntoView({ block: 'nearest' });
  });
}
function applySuggestion(index) {
  const item = suggestionItems[index == null ? suggestionIndex : index];
  if (!item) return;
  const promptBox = $('prompt');
  const insert = suggestionKind === 'file' ? '@' + item.path : '/' + item.name;
  const next = suggestionReplacement(promptBox.value, suggestionStart, suggestionEnd, insert);
  promptBox.value = next.value;
  promptBox.setSelectionRange(next.cursor, next.cursor);
  promptBox.focus();
  hideSuggestions();
}
async function loadMentionSuggestions(context, seq) {
  try {
    const r = await apiFetch('/api/mentions?q=' + encodeURIComponent(context.query) + '&limit=8');
    if (seq !== suggestionSeq) return;
    if (!r.ok) { hideSuggestions(); return; }
    const data = await r.json();
    if (seq !== suggestionSeq) return;
    const promptBox = $('prompt');
    const current = detectSuggestionContext(promptBox.value, promptBox.selectionStart == null ? promptBox.value.length : promptBox.selectionStart);
    if (!current || current.kind !== 'file' || current.start !== context.start || current.end !== context.end || current.query !== context.query) {
      hideSuggestions();
      return;
    }
    if (!Array.isArray(data.files) || data.files.length === 0) { hideSuggestions(); return; }
    suggestionKind = 'file';
    suggestionItems = data.files.map((path) => ({path: String(path)}));
    suggestionIndex = 0; suggestionStart = context.start; suggestionEnd = context.end;
    renderSuggestions();
  } catch (error) {
    if (seq === suggestionSeq) hideSuggestions();
  }
}
function updateSuggestions() {
  const promptBox = $('prompt');
  const cursor = promptBox.selectionStart == null ? promptBox.value.length : promptBox.selectionStart;
  const context = detectSuggestionContext(promptBox.value, cursor);
  if (!context || controller) { hideSuggestions(); return; }
  if (context.kind === 'command') {
    const matches = rankCommands(availableCommands, context.query);
    if (matches.length === 0) { hideSuggestions(); return; }
    if (suggestionTimer) { clearTimeout(suggestionTimer); suggestionTimer = null; }
    suggestionSeq += 1;
    suggestionKind = 'command'; suggestionItems = matches; suggestionIndex = 0;
    suggestionStart = context.start; suggestionEnd = context.end;
    renderSuggestions();
    return;
  }
  if (suggestionTimer) { clearTimeout(suggestionTimer); suggestionTimer = null; }
  const seq = ++suggestionSeq;
  suggestionKind = null; suggestionItems = []; suggestionIndex = 0;
  const box = $('suggestions'); box.classList.add('hidden'); box.textContent = '';
  suggestionTimer = setTimeout(() => { suggestionTimer = null; void loadMentionSuggestions(context, seq); }, 120);
}
async function loadCommands() {
  try {
    const r = await apiFetch('/api/commands');
    if (!r.ok) return;
    const data = await r.json();
    availableCommands = Array.isArray(data.commands)
      ? data.commands.filter((command) => command && typeof command.name === 'string')
      : [];
  } catch (error) {
    availableCommands = [];
  }
}
async function togglePin(s) {
  const r = await apiFetch('/api/sessions/' + encodeURIComponent(s.id), {
    method: 'PATCH',
    headers: {'content-type': 'application/json'},
    body: JSON.stringify({pinned: !s.pinned}),
  });
  if (!r.ok) { setStatus('pin failed: HTTP ' + r.status); return; }
  setStatus((s.pinned ? 'unpinned ' : 'pinned ') + shortId(s.id));
  await sessions();
}
async function renameSession(s) {
  const title = prompt('New title', s.title);
  if (title === null) return;
  const r = await apiFetch('/api/sessions/' + encodeURIComponent(s.id), {method:'PATCH',headers:{'content-type':'application/json'},body:JSON.stringify({title})});
  if (!r.ok) { setStatus('rename failed: HTTP ' + r.status); return; }
  setStatus('renamed ' + shortId(s.id));
  await sessions();
}
async function forkSession(s) {
  const r = await apiFetch('/api/sessions/' + encodeURIComponent(s.id) + '/fork', {method:'POST'});
  if (!r.ok) { setStatus('fork failed: HTTP ' + r.status); return; }
  const meta = await r.json();
  setStatus('forked ' + shortId(s.id) + ' → ' + shortId(meta.id));
  await openSession(meta.id);
}
async function deleteSession(s) {
  if (!confirm('Delete session ' + shortId(s.id) + '?')) return;
  const r = await apiFetch('/api/sessions/' + encodeURIComponent(s.id), {method:'DELETE'});
  if (!r.ok && r.status !== 204) { setStatus('delete failed: HTTP ' + r.status); return; }
  if (s.id === session) {
    session = null;
    try { history.replaceState(null, '', location.pathname); } catch {}
    $('session-label').textContent = '· new session';
    finishAssistant(); out.textContent = '';
  }
  setStatus('deleted ' + shortId(s.id));
  await sessions();
}
async function openSession(id) {
  clearEdit();
  rememberSession(id);
  finishAssistant();
  out.textContent = '';
  resetTokens();
  setStatus('loading session…');
  try {
    const r = await apiFetch('/api/sessions/' + encodeURIComponent(id));
    if (!r.ok) { setStatus('cannot load session'); return; }
    const data = await r.json();
    const messages = data.messages || [];
    let lastAssistant = -1;
    for (let index = 0; index < messages.length; index += 1) {
      if (messages[index].role === 'assistant') lastAssistant = index;
    }
    let lastUserBefore = -1;
    if (lastAssistant !== -1) {
      for (let index = lastAssistant - 1; index >= 0; index -= 1) {
        if (messages[index].role === 'user') { lastUserBefore = index; break; }
      }
    }
    for (let index = 0; index < messages.length; index += 1) {
      const m = messages[index];
      if (m.role === 'user') {
        line('You:\\n');
        for (const image of m.images || []) imageThumb(image.url, 'attached image');
        line(String(m.content || '') + '\\n');
        appendMessageActions([{label: 'Edit', title: 'Edit this message and resend as a branch', onClick: () => beginEdit(id, index, m)}]);
      } else if (m.role === 'assistant') {
        if (m.content) {
          const block = document.createElement('div'); block.className = 'md';
          block.innerHTML = renderMarkdown(String(m.content));
          decorateCodeBlocks(block);
          out.appendChild(block); out.appendChild(document.createTextNode('\\n'));
        }
        for (const call of m.tool_calls || []) {
          appendToolCall(call.function.name, parseArgs(call.function.arguments));
        }
        if (index === lastAssistant && lastUserBefore !== -1) {
          const target = messages[lastUserBefore];
          appendMessageActions([{
            label: 'Regenerate',
            title: 'Re-run this prompt in a new branch',
            onClick: () => { void branchAndRun(id, lastUserBefore, target.content || '', target.images || []); },
          }]);
        }
      } else if (m.role === 'tool' && m.content) {
        line((m.name ? '✓ ' + m.name : '✓ tool') + ': ' + String(m.content).slice(0, 1000) + '\\n\\n');
      }
    }
    setStatus('session ' + id);
    sessions();
  } catch (e) { setStatus(String(e)); }
}
async function createSession() {
  const r = await apiFetch('/api/sessions', {method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({title:'web session'})});
  if (!r.ok) { setStatus('cannot create session'); return; }
  clearSearch(); clearEdit();
  const meta = await r.json(); rememberSession(meta.id); out.textContent = ''; resetTokens(); setStatus('session ' + session); sessions();
}
function showApproval(value) {
  const box = $('approval');
  box.textContent = '';
  box.classList.remove('hidden');
  const title = document.createElement('div');
  title.className = 'approval-title';
  title.textContent = 'Approval needed · ' + (value.tool || 'tool');
  box.appendChild(title);
  const body = document.createElement('div');
  body.className = 'approval-body';
  const diff = summaryDiffLines(value.summary || '');
  if (diff && diff.length) body.innerHTML = renderDiffLines(diff, 120);
  else body.textContent = value.summary || '';
  box.appendChild(body);
  const row = document.createElement('div');
  row.className = 'row';
  for (const [label, decision] of [['Allow', 'allow'], ['Always', 'always'], ['Deny', 'deny']]) {
    const button = document.createElement('button');
    button.textContent = label;
    if (decision === 'deny') button.className = 'danger';
    button.onclick = () => { void decideApproval(value.id, decision); };
    row.appendChild(button);
  }
  box.appendChild(row);
}
function hideApproval() { const box = $('approval'); box.classList.add('hidden'); box.textContent = ''; }
async function decideApproval(id, decision) {
  hideApproval();
  await apiFetch('/api/approvals/' + encodeURIComponent(id), {
    method: 'POST',
    headers: {'content-type': 'application/json'},
    body: JSON.stringify({decision}),
  });
}
function handleChunk(chunk) {
  const lines = chunk.split('\\n'); let event = 'message'; let data = '';
  for (const l of lines) { if (l.startsWith('event:')) event = l.slice(6).trim(); else if (l.startsWith('data:')) data += l.slice(5).trim(); }
  if (!data) return;
  let value; try { value = JSON.parse(data); } catch { return; }
  if (event === 'text_delta') appendAssistant(value.text || '');
  else if (event !== 'ping') finishAssistant();
  if (event === 'text_delta') { /* streamed into the markdown block */ }
  else if (event === 'tool_start') appendToolCall(value.name, value.input || {});
  else if (event === 'tool_result') line((value.ok ? '✓ ' : '✗ ') + value.name + ': ' + String(value.content || '').slice(0, 800) + '\\n');
  else if (event === 'tool_decision' && value.decision && !value.decision.allowed) line('\\n✗ ' + value.name + ': ' + (value.decision.reason || 'denied') + '\\n');
  else if (event === 'usage') { tokens.in += value.usage?.promptTokens || 0; tokens.out += value.usage?.completionTokens || 0; tokens.cost += value.cost || 0; setTokens(); }
  else if (event === 'approval') showApproval(value);
  else if (event === 'context_compact') line('\\n[context compacted ' + value.beforeTokens + ' → ' + value.afterTokens + ' tokens]\\n');
  else if (event === 'meta') { if (value.session) rememberSession(value.session); if (value.model) showModel(value.model); sessions(); }
  else if (event === 'error') line('\\nError: ' + (value.message || 'unknown') + '\\n');
  else if (event === 'done') { line('\\n'); setStatus('done'); sessions(); }
}
async function send() {
  const prompt = $('prompt').value.trim(); if (!prompt || controller) return;
  if (editing) {
    const target = editing;
    setStatus('creating branch…');
    const meta = await forkSessionAt(target.sessionId, target.atMessage);
    if (!meta) return;
    clearEdit();
    await openSession(meta.id);
  }
  const activeId = session || document.querySelector('#sessions li.active')?.dataset.id || null;
  if (activeId) rememberSession(activeId);
  finishAssistant();
  const images = pendingImages.map((image) => image.dataUrl);
  $('prompt').value = '';
  hideSuggestions();
  line((out.textContent ? '\\n\\n' : '') + 'You:' + (images.length ? ' [' + images.length + ' image(s)]' : '') + '\\n' + prompt + '\\n\\n');
  pendingImages = []; renderPreviews();
  if (!activeId) resetTokens();
  setStatus(activeId ? 'continuing ' + shortId(activeId) : 'new session…'); $('send').disabled = true; $('stop').disabled = false;
  controller = new AbortController();
  try {
    const r = await apiFetch('/api/run', {method:'POST',headers:{'content-type':'application/json'},signal:controller.signal,body:JSON.stringify({prompt,sessionId:activeId,...(images.length?{images}:{}),...(modelOverride?{model:modelOverride}:{})})});
    if (!r.ok) { setStatus('HTTP ' + r.status + ': ' + await r.text()); return; }
    const reader = r.body.getReader(); const decoder = new TextDecoder(); let buffer = '';
    while (true) {
      const {done,value} = await reader.read(); if (done) break;
      buffer += decoder.decode(value,{stream:true});
      let i; while ((i = buffer.indexOf('\\n\\n')) >= 0) { handleChunk(buffer.slice(0,i)); buffer = buffer.slice(i+2); }
    }
  } catch (e) { if (e.name !== 'AbortError') setStatus(String(e)); else setStatus('stopped by you'); }
  finally { controller = null; $('send').disabled = false; $('stop').disabled = true; }
}
$('send').onclick = send;
$('edit-cancel').onclick = cancelEdit;
out.addEventListener('click', (event) => {
  const target = event.target && event.target.closest ? event.target.closest('button.copy-code') : null;
  if (!target) return;
  const code = target.parentElement ? target.parentElement.querySelector('code') : null;
  const text = code ? code.textContent : '';
  void copyText(text).then((ok) => {
    target.textContent = ok ? 'Copied' : 'Copy failed';
    setStatus(ok ? 'copied code' : 'copy failed');
    setTimeout(() => { target.textContent = 'Copy'; }, 1200);
  });
});
$('attach').onclick = () => $('files').click();
$('files').onchange = (e) => { addFiles(e.target.files); e.target.value = ''; };
$('prompt').addEventListener('paste', (e) => {
  const files = [...((e.clipboardData && e.clipboardData.files) || [])].filter((file) => file.type.startsWith('image/'));
  if (files.length) { e.preventDefault(); addFiles(files); }
});
const composer = $('composer');
composer.addEventListener('dragover', (e) => { e.preventDefault(); composer.classList.add('drop'); });
composer.addEventListener('dragleave', () => composer.classList.remove('drop'));
composer.addEventListener('drop', (e) => {
  e.preventDefault(); composer.classList.remove('drop');
  addFiles([...((e.dataTransfer && e.dataTransfer.files) || [])]);
});
$('stop').onclick = () => { if (controller) controller.abort(); };
$('new').onclick = createSession;
$('session-search').addEventListener('input', onSessionSearch);
$('prompt').addEventListener('input', updateSuggestions);
$('prompt').addEventListener('click', updateSuggestions);
$('prompt').addEventListener('keyup', (e) => {
  if (e.key === 'ArrowLeft' || e.key === 'ArrowRight' || e.key === 'Home' || e.key === 'End') updateSuggestions();
});
$('prompt').addEventListener('blur', () => { setTimeout(hideSuggestions, 120); });
$('menu').onclick = () => document.querySelector('aside').classList.toggle('open');
$('model').onclick = () => {
  const entered = prompt('Model name (empty = server default ' + defaultModel + ')', modelOverride);
  if (entered === null) return;
  modelOverride = entered.trim();
  if (modelOverride) sessionStorage.setItem('byt_model', modelOverride);
  else sessionStorage.removeItem('byt_model');
  showModel(modelOverride || defaultModel);
};
$('export').onclick = () => {
  if (!session) { setStatus('no session to export'); return; }
  const url = '/api/sessions/' + encodeURIComponent(session) + '/export';
  apiFetch(url, { headers: withAuth() }).then(async (r) => {
    if (!r.ok) { setStatus('export failed: HTTP ' + r.status); return; }
    const blob = await r.blob();
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = session + '.md';
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    setStatus('exported ' + shortId(session));
  }).catch((e) => setStatus('export failed: ' + e));
};
$('prompt').addEventListener('keydown', (e) => {
  if (e.isComposing) return;
  if (suggestionKind && suggestionItems.length > 0) {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      const count = suggestionItems.length;
      suggestionIndex = (suggestionIndex + (e.key === 'ArrowDown' ? 1 : -1) + count) % count;
      highlightSuggestion();
      return;
    }
    if (e.key === 'Tab' || (e.key === 'Enter' && !e.shiftKey)) {
      e.preventDefault();
      applySuggestion(suggestionIndex);
      return;
    }
    if (e.key === 'Escape') { e.preventDefault(); hideSuggestions(); return; }
  }
  if (e.key !== 'Enter' || e.shiftKey) return;
  e.preventDefault();
  void send();
});
async function boot() {
  await health();
  await loadCommands();
  await skills();
  const list = await sessions();
  const target = session || list[0]?.id;
  if (target) await openSession(target);
}
boot();
</script>
</body>
</html>`;
