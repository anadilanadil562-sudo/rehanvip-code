/* REHANVIP CODE — frontend. Zero dependencies, talks to the local Python API. */
(() => {
  'use strict';

  const $ = (id) => document.getElementById(id);
  const apiBase = location.origin;
  const LS = {
    model: 'rv_code_model',
    mode: 'rv_code_mode',
    chat: 'rv_code_chat',
    files: 'rv_code_files',
    active: 'rv_code_active',
    tab: 'rv_code_tab',
    keySeen: 'rv_code_key_seen',
    autoFix: 'rv_code_autofix',
    deploy: 'rv_code_deploy',
  };

  const state = {
    models: [],
    settings: null,
    model: localStorage.getItem(LS.model) || 'gemini-4-hydrogen',
    mode: localStorage.getItem(LS.mode) === 'build' ? 'build' : 'chat',
    messages: [],
    files: {},
    activePath: null,
    streaming: false,
    controller: null,
    attachActive: false,
    mobileTab: localStorage.getItem(LS.tab) === 'work' ? 'work' : 'chat',
    previewDoc: '',
    previewPath: null,
    previewToken: 0,
    autoFixEnabled: localStorage.getItem(LS.autoFix) !== '0',
    account: null,
    defaultModel: 'gemini-3.5-flash-lite',
    planRanks: { free: 0, starter: 1, pro: 2, max: 3, annual: 4 },
  };

  const els = {
    messages: $('messages'), prompt: $('prompt'), composer: $('composer'), sendBtn: $('sendBtn'),
    sendIcon: $('sendIcon'), modelSelect: $('modelSelect'), modelDot: $('modelDot'),
    keyBtn: $('keyBtn'), keyDot: $('keyDot'), keyLabel: $('keyLabel'),
    fileList: $('fileList'), editor: $('editor'), gutter: $('gutter'),
    activePath: $('activePath'), editorFoot: $('editorFoot'), saveState: $('saveState'),
    workspace: $('workspace'), previewFrame: $('previewFrame'), previewEmpty: $('previewEmpty'),
    filesGrid: $('filesGrid'), filesEmpty: $('filesEmpty'), toasts: $('toasts'),
    settingsModal: $('settingsModal'), apiKeyInput: $('apiKeyInput'), settingsModel: $('settingsModel'),
    keyStatus: $('keyStatus'), contextChip: $('contextChip'), testKeyBtn: $('testKeyBtn'), openPreviewBtn: $('openPreviewBtn'),
    previewPageSelect: $('previewPageSelect'), previewError: $('previewError'), previewErrorText: $('previewErrorText'), retryPreviewBtn: $('retryPreviewBtn'),
    previewFixing: $('previewFixing'), previewFixingText: $('previewFixingText'), autoFixToggle: $('autoFixToggle'),
    deployModal: $('deployModal'), deployToken: $('deployToken'), deployTokenLabel: $('deployTokenLabel'),
    deployTokenHelp: $('deployTokenHelp'), deployRepoField: $('deployRepoField'), deployRepo: $('deployRepo'),
    deployRemember: $('deployRemember'), deployStatus: $('deployStatus'), deployResult: $('deployResult'),
    deployNowBtn: $('deployNowBtn'), verifyDeployBtn: $('verifyDeployBtn'), uploadInput: $('projectUploadInput'),
    userBox: $('userBox'), coinChip: $('coinChip'), coinCount: $('coinCount'),
  };

  /* ------------------------------------------------------------------ */
  /* utilities                                                          */
  /* ------------------------------------------------------------------ */

  function esc(text) {
    return String(text).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }

  function toast(message, kind = '') {
    const el = document.createElement('div');
    el.className = 'toast ' + kind;
    el.textContent = message;
    els.toasts.appendChild(el);
    setTimeout(() => el.remove(), 3800);
  }

  function save(key, value) {
    try { localStorage.setItem(key, value); } catch (_) { /* quota */ }
  }

  function loadJSON(key, fallback) {
    try { const raw = localStorage.getItem(key); return raw ? JSON.parse(raw) : fallback; } catch (_) { return fallback; }
  }

  function debounce(fn, ms) {
    let timer;
    return (...args) => { clearTimeout(timer); timer = setTimeout(() => fn(...args), ms); };
  }

  async function api(path, options = {}) {
    const res = await fetch(apiBase + path, {
      headers: { 'Content-Type': 'application/json' },
      ...options,
      body: options.body ? JSON.stringify(options.body) : undefined,
    });
    let data = {};
    try { data = await res.json(); } catch (_) { /* ignore */ }
    if (!res.ok) throw new Error(data.error || data.detail || `HTTP ${res.status}`);
    return data;
  }

  /* ------------------------------------------------------------------ */
  /* markdown                                                           */
  /* ------------------------------------------------------------------ */

  function inlineFormat(text) {
    return text
      .replace(/!\[([^\]]*)\]\((https?:[^)\s]+)\)/g, '<a href="$2" target="_blank" rel="noreferrer">🖼 $1</a>')
      .replace(/\[([^\]]+)\]\((https?:[^)\s]+)\)/g, '<a href="$2" target="_blank" rel="noreferrer">$1</a>')
      .replace(/`([^`\n]+)`/g, '<code class="inline">$1</code>')
      .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
      .replace(/(^|[^*])\*([^*\n]+)\*/g, '$1<em>$2</em>')
      .replace(/~~([^~]+)~~/g, '<del>$1</del>');
  }

  function codeCard(lang, code, file) {
    const label = (lang || 'code').toLowerCase();
    return '<div class="code-card">'
      + '<div class="code-head">'
      + '<span class="lang">' + esc(label) + '</span>'
      + (file ? '<span class="fname">' + esc(file) + '</span>' : '')
      + '<button type="button" data-copy="' + encodeURIComponent(code) + '">Copy</button>'
      + '</div><pre><code>' + esc(code) + '</code></pre></div>';
  }

  // Models sometimes wrap ===FILE:=== contents in fences and sometimes don't.
  // This finds both variants and returns exact source ranges.
  function nextFileMarker(text, from) {
    const re = /===\s*FILE\s*:/gi;
    re.lastIndex = from;
    const m = re.exec(text);
    return m ? m.index : -1;
  }

  function findFileBlocks(source) {
    const text = String(source || '');
    const markerRe = /===\s*FILE\s*:\s*([^\n=]+?)\s*===/gi;
    const blocks = [];
    let match;
    while ((match = markerRe.exec(text))) {
      const path = cleanPath(match[1]);
      if (!path) continue;
      let cursor = match.index + match[0].length;
      while (cursor < text.length && (text[cursor] === ' ' || text[cursor] === '\t' || text[cursor] === '\r')) cursor += 1;
      if (text[cursor] === '\n') cursor += 1;

      const rest = text.slice(cursor);
      const fenceOpen = rest.match(/^```([^\n`]*)\n/);
      let lang = '';
      let contentStart = cursor;
      let contentEnd = text.length;
      let spanEnd = text.length;

      if (fenceOpen) {
        lang = (fenceOpen[1] || '').trim().split(/\s+/)[0] || '';
        contentStart = cursor + fenceOpen[0].length;
        const after = text.slice(contentStart);
        const close = after.match(/\n```[ \t]*(?:\r?\n|$)/);
        if (close) {
          contentEnd = contentStart + close.index;
          spanEnd = contentStart + close.index + close[0].length;
        } else {
          const next = nextFileMarker(text, contentStart);
          contentEnd = next >= 0 ? next : text.length;
          const segment = text.slice(contentStart, contentEnd);
          const endMarker = segment.match(/\n={3,}[ \t]*(?:END[ \t]*)?={0,3}[ \t]*(?:\r?\n|$)/i);
          if (endMarker) contentEnd = contentStart + endMarker.index;
          spanEnd = contentEnd;
        }
      } else {
        const next = nextFileMarker(text, cursor);
        contentEnd = next >= 0 ? next : text.length;
        const segment = text.slice(cursor, contentEnd);
        const endMarker = segment.match(/\n={3,}[ \t]*(?:END[ \t]*)?={0,3}[ \t]*(?:\r?\n|$)/i);
        if (endMarker) contentEnd = cursor + endMarker.index;
        spanEnd = contentEnd;
      }

      let content = text.slice(contentStart, contentEnd);
      const endTag = content.search(/^[ \t]*={3,}[ \t]*(?:END[ \t]*)?={0,3}[ \t]*$/im);
      if (endTag >= 0) content = content.slice(0, endTag);
      content = content.replace(/^\n+/, '').replace(/\n+$/, '');
      blocks.push({ path, content, lang, start: match.index, end: spanEnd });
      markerRe.lastIndex = spanEnd;
    }
    return blocks;
  }

  function findFencedFiles(source) {
    const text = String(source || '');
    const results = new Map();
    const fenceRe = /```[^\n`]*\n([\s\S]*?)\n```/g;
    const nameRe = /^[\s>*#`_\-]*(?:(?:file|path|filename)\s*:?\s*)?[`"']?([A-Za-z0-9_][A-Za-z0-9_./-]*\.(?:html?|css|m?jsx?|tsx?|json|svg|md|txt|py|sh|xml|ya?ml))[`"']?\s*[:*_\-]*\s*$/i;
    let match;
    while ((match = fenceRe.exec(text))) {
      const before = text.slice(Math.max(0, match.index - 220), match.index);
      const lines = before.split('\n');
      let label = '';
      for (let i = lines.length - 1; i >= 0 && i >= lines.length - 3; i -= 1) {
        const line = lines[i].trim();
        if (!line) continue;
        label = line;
        break;
      }
      const nameMatch = label.match(nameRe);
      if (!nameMatch) continue;
      const path = cleanPath(nameMatch[1]);
      if (!path) continue;
      const content = match[1].replace(/^\n+/, '').replace(/\n+$/, '');
      if (content.length < 3) continue;
      results.set(path, { path, content });
    }
    return Array.from(results.values());
  }

  function mdToHtml(source) {
    const blocks = [];
    let text = String(source || '');

    // File blocks: ===FILE: path=== with or without a code fence.
    const fileBlocks = findFileBlocks(text);
    for (let i = fileBlocks.length - 1; i >= 0; i -= 1) {
      const file = fileBlocks[i];
      blocks.push(codeCard(file.lang, file.content, file.path));
      text = text.slice(0, file.start) + '\n\u0000' + (blocks.length - 1) + '\u0000\n' + text.slice(file.end);
    }

    // Normal fences
    text = text.replace(/```([^\n`]*)\n([\s\S]*?)```/g, (_m, info, code) => {
      const meta = info.trim();
      let lang = meta.split(/\s+/)[0] || '';
      let file = '';
      const title = meta.match(/(?:title|file)=["']?([^"'\s]+)/i);
      if (title) { file = title[1]; lang = meta.replace(title[0], '').trim(); }
      blocks.push(codeCard(lang, code.replace(/\n$/, ''), file));
      return '\n\u0000' + (blocks.length - 1) + '\u0000\n';
    });

    const lines = esc(text).split(/\r?\n/);
    const out = [];
    let list = null;
    let para = [];
    let quote = [];

    const flushPara = () => {
      if (para.length) { out.push('<p>' + inlineFormat(para.join(' ')) + '</p>'); para = []; }
    };
    const flushList = () => {
      if (list) { out.push('<' + list.tag + '>' + list.items.map((i) => '<li>' + inlineFormat(i) + '</li>').join('') + '</' + list.tag + '>'); list = null; }
    };
    const flushQuote = () => {
      if (quote.length) { out.push('<blockquote>' + inlineFormat(quote.join(' ')) + '</blockquote>'); quote = []; }
    };

    for (const rawLine of lines) {
      const line = rawLine.trim();
      const ph = line.match(/^\u0000(\d+)\u0000$/);
      if (ph) {
        flushPara(); flushList(); flushQuote();
        out.push(blocks[Number(ph[1])] || '');
        continue;
      }
      if (!line) { flushPara(); flushList(); flushQuote(); continue; }
      const heading = line.match(/^(#{1,4})\s+(.*)$/);
      if (heading) {
        flushPara(); flushList(); flushQuote();
        const level = Math.min(4, heading[1].length + 1);
        out.push('<h' + level + '>' + inlineFormat(heading[2]) + '</h' + level + '>');
        continue;
      }
      if (/^&gt;\s?/.test(line)) { flushPara(); flushList(); quote.push(line.replace(/^&gt;\s?/, '')); continue; }
      flushQuote();
      const ol = line.match(/^\d+\.\s+(.*)$/);
      if (ol) { flushPara(); if (!list || list.tag !== 'ol') { flushList(); list = { tag: 'ol', items: [] }; } list.items.push(ol[1]); continue; }
      const ul = line.match(/^[-*+]\s+(.*)$/);
      if (ul) { flushPara(); if (!list || list.tag !== 'ul') { flushList(); list = { tag: 'ul', items: [] }; } list.items.push(ul[1]); continue; }
      if (/^([-*_])\1{2,}$/.test(line)) { flushPara(); flushList(); out.push('<hr>'); continue; }
      flushList();
      para.push(line);
    }
    flushPara(); flushList(); flushQuote();

    const html = out.join('\n').replace(/\u0000(\d+)\u0000/g, (_m, i) => blocks[Number(i)] || '');
    return html || '<p></p>';
  }

  function extractFiles(text) {
    const found = new Map();
    for (const block of findFileBlocks(text)) {
      found.set(block.path, { path: block.path, content: block.content });
    }
    if (!found.size) {
      for (const block of findFencedFiles(text)) {
        if (!found.has(block.path)) found.set(block.path, block);
      }
    }
    return Array.from(found.values());
  }

  function cleanPath(raw) {
    let path = String(raw || '').trim().replace(/^["'`]+|["'`]+$/g, '').replace(/\\/g, '/').replace(/^\.?\//, '');
    path = path.replace(/\/{2,}/g, '/').replace(/[?#].*$/, '');
    if (!path || path.includes('..') || path.length > 160) return '';
    return path;
  }

  /* ------------------------------------------------------------------ */
  /* chat rendering                                                     */
  /* ------------------------------------------------------------------ */

  function emptyChat() {
    if (state.messages.length) return;
    const suggestions = [
      ['Landing page', 'Ek modern SaaS landing page banao: hero, features, pricing aur footer. Dark theme.'],
      ['Fix my bug', 'Mera JavaScript code ka bug dhundo. Main code aur error message paste karunga.'],
      ['React app', 'React + Vite todo app banao with localStorage, filters aur clean CSS.'],
      ['Explain code', 'Yeh code line-by-line samjhao aur improvements suggest karo.'],
    ];
    els.messages.innerHTML = '<div class="empty-chat"><div class="empty-logo">⌘</div>'
      + '<h2>Kya build karna hai?</h2>'
      + '<p>Tumhara AI coding partner — poora project generate karta hai, bugs fix karta hai aur code samjhata hai. Google AI Studio se powered.</p>'
      + '<div class="suggestions">' + suggestions.map(([title, text]) =>
        '<button type="button" class="suggestion" data-prompt="' + esc(text) + '"><b>' + esc(title) + '</b>' + esc(text.slice(0, 74)) + '…</button>'
      ).join('') + '</div></div>';
  }

  function messageNode(msg, index) {
    const wrap = document.createElement('div');
    wrap.className = 'msg ' + (msg.role === 'user' ? 'user' : 'assistant');
    const avatar = document.createElement('div');
    avatar.className = 'avatar';
    avatar.textContent = msg.role === 'user' ? 'YOU' : 'R';
    const bubble = document.createElement('div');
    bubble.className = 'bubble' + (msg.error ? ' error' : '');
    bubble.dataset.index = String(index);
    bubble.innerHTML = msg.role === 'user' ? '<p>' + esc(msg.content).replace(/\n/g, '<br>') + '</p>' : mdToHtml(msg.content);

    if (msg.role === 'assistant' && msg.files && msg.files.length && !msg.error) {
      const actions = document.createElement('div');
      actions.className = 'msg-actions';
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.textContent = '＋ Add ' + msg.files.length + ' file' + (msg.files.length > 1 ? 's' : '') + ' to project';
      btn.addEventListener('click', () => { applyFiles(msg.files); btn.disabled = true; btn.textContent = '✓ Added to project'; });
      actions.appendChild(btn);
      bubble.appendChild(actions);
    }
    wrap.append(avatar, bubble);
    return wrap;
  }

  function renderChat() {
    els.messages.innerHTML = '';
    if (!state.messages.length) { emptyChat(); return; }
    state.messages.forEach((msg, i) => els.messages.appendChild(messageNode(msg, i)));
    els.messages.scrollTop = els.messages.scrollHeight;
  }

  function persistChat() {
    // File contents already live in the project store; keep chat history lean.
    const trimmed = state.messages.slice(-40).map((m) => ({ role: m.role, content: m.content, error: !!m.error }));
    save(LS.chat, JSON.stringify(trimmed));
  }

  function scrollChat() { els.messages.scrollTop = els.messages.scrollHeight; }

  /* ------------------------------------------------------------------ */
  /* project files                                                      */
  /* ------------------------------------------------------------------ */

  const persistFiles = debounce(() => {
    try { save(LS.files, JSON.stringify(state.files)); save(LS.active, state.activePath || ''); } catch (_) { toast('Storage full — kuch files remove karein.', 'err'); }
  }, 250);

  const refreshPreview = debounce(() => {
    if (els.workspace.dataset.view === 'preview') buildPreview();
  }, 400);

  function extLabel(path) {
    const ext = (path.split('.').pop() || '').toLowerCase();
    return ({ html: 'H', css: 'C', js: 'JS', ts: 'TS', jsx: 'JX', tsx: 'TX', json: '{}', md: 'M', py: 'PY', svg: 'SV', sql: 'DB' }[ext] || ext.slice(0, 2).toUpperCase()) || '·';
  }

  function renderFileList() {
    const paths = Object.keys(state.files).sort((a, b) => a.localeCompare(b));
    els.fileList.innerHTML = '';
    if (!paths.length) {
      els.fileList.innerHTML = '<div style="padding:12px 8px;color:#667699;font-size:11px;line-height:1.6">Koi file nahi.<br>Build mode me project maango.</div>';
    }
    for (const path of paths) {
      const item = document.createElement('button');
      item.type = 'button';
      item.className = 'file-item' + (path === state.activePath ? ' active' : '');
      item.innerHTML = '<span class="ext">' + esc(extLabel(path)) + '</span><span>' + esc(path) + '</span>';
      const del = document.createElement('button');
      del.type = 'button';
      del.className = 'del';
      del.textContent = '✕';
      del.title = 'Delete ' + path;
      del.addEventListener('click', (e) => { e.stopPropagation(); removeFile(path); });
      item.appendChild(del);
      item.addEventListener('click', () => openFile(path));
      els.fileList.appendChild(item);
    }
  }

  function renderFileCards() {
    const paths = Object.keys(state.files).sort((a, b) => a.localeCompare(b));
    els.filesGrid.innerHTML = '';
    els.filesEmpty.classList.toggle('hidden', paths.length > 0);
    for (const path of paths) {
      const card = document.createElement('div');
      card.className = 'file-card';
      const lines = (state.files[path] || '').split('\n').length;
      card.innerHTML = '<b>' + esc(path) + '</b><small>' + lines + ' lines · ' + ((state.files[path] || '').length) + ' chars</small>';
      card.addEventListener('click', () => { openFile(path); setView('code'); });
      if (/\.html?$/i.test(path)) {
        const previewBtn = document.createElement('button');
        previewBtn.type = 'button';
        previewBtn.className = 'btn ghost small file-preview-btn';
        previewBtn.textContent = '▶ Preview';
        previewBtn.addEventListener('click', (e) => {
          e.stopPropagation();
          openFile(path);
          setView('preview');
        });
        card.appendChild(previewBtn);
      }
      els.filesGrid.appendChild(card);
    }
  }

  function openFile(path) {
    if (!(path in state.files)) return;
    state.activePath = path;
    const previewVisible = els.workspace.dataset.view === 'preview';
    if (/\.html?$/i.test(path)) {
      state.previewPath = path;
      populatePreviewPages(path);
      if (previewVisible) buildPreview(path);
    }
    els.activePath.textContent = path;
    els.editor.value = state.files[path];
    els.editor.disabled = false;
    updateGutter();
    updateEditorFoot();
    renderFileList();
    els.saveState.textContent = 'saved locally';
    persistFiles();
  }

  function updateGutter() {
    const count = els.editor.value.split('\n').length;
    let out = '';
    for (let i = 1; i <= count; i += 1) out += i + '\n';
    els.gutter.textContent = out;
    els.gutter.scrollTop = els.editor.scrollTop;
  }

  function updateEditorFoot() {
    const value = els.editor.value;
    const lines = value ? value.split('\n').length : 0;
    const words = value.trim() ? value.trim().split(/\s+/).length : 0;
    els.editorFoot.textContent = lines + ' lines · ' + value.length + ' chars · ' + words + ' words';
  }

  function applyFiles(files) {
    if (!files || !files.length) return;
    for (const file of files) {
      if (file && file.path) state.files[file.path] = file.content;
    }
    persistFiles();
    renderFileList();
    renderFileCards();
    populatePreviewPages(state.previewPath);
    resetAutoFix();
    openFile(files[files.length - 1].path);
    setView('code');
    toast(files.length + ' file project me add hui.', 'ok');
  }

  function wantsFreshProject(text) {
    const t = ' ' + String(text || '').toLowerCase() + ' ';
    const clearOld = /(purana|old|pehle\s+wala|previous)\b[^.]{0,50}\b(hata|hat|remove|delete|clear|replace|band)/.test(t)
      || /(sab\s*kuch\s*(naya|new)|bilkul\s*naya|fresh\s+start|from\s+scratch|zero\s+se|scratch\s+se)/.test(t);
    if (clearOld) return true;
    const build = /\b(banao|bana\s*do|banaao|bana\s*dena|create|generate|make|build|design|code)\b/.test(t);
    if (!build) return false;
    const project = /\b(project|website|web\s*site|site|app|application|game|landing|portfolio|dashboard|clone|blog|store|shop|restaurant|todo)\b/.test(t);
    if (!project) return false;
    const modify = /\b(add|jod|jodo|fix|update|change|badl|badlo|modify|edit|improve|remove|delete|hata|hatao)\b/.test(t);
    return !modify;
  }

  function replaceFiles(files) {
    if (!files || !files.length) return;
    state.files = {};
    for (const file of files) {
      if (file && file.path) state.files[file.path] = file.content;
    }
    state.activePath = null;
    state.previewPath = null;
    state.previewDoc = '';
    state.previewToken += 1;
    persistFiles();
    renderFileList();
    renderFileCards();
    resetAutoFix();
    const html = files.find((f) => /(^|\/)index\.html$/i.test(f.path))
      || files.find((f) => /\.html?$/i.test(f.path));
    const target = html || files[files.length - 1];
    openFile(target.path);
    setView(html ? 'preview' : 'code');
    toast('🆕 Naya project ban gaya — purani files hat gayi.', 'ok');
  }

  function mergeFiles(files) {
    if (!files || !files.length) return;
    let activeChanged = false;
    for (const file of files) {
      if (!file || !file.path) continue;
      if (state.activePath === file.path) activeChanged = true;
      state.files[file.path] = file.content;
    }
    persistFiles();
    renderFileList();
    renderFileCards();
    populatePreviewPages(state.previewPath);
    if (activeChanged && state.activePath) {
      els.editor.value = state.files[state.activePath] || '';
      updateGutter();
      updateEditorFoot();
    }
  }

  function removeFile(path) {
    if (!confirm('Delete ' + path + '?')) return;
    delete state.files[path];
    if (state.activePath === path) {
      state.activePath = Object.keys(state.files)[0] || null;
      if (state.activePath) openFile(state.activePath);
      else { els.editor.value = ''; els.activePath.textContent = 'No file'; updateGutter(); updateEditorFoot(); }
    }
    persistFiles(); renderFileList(); renderFileCards(); refreshPreview();
  }

  /* ------------------------------------------------------------------ */
  /* upload + code check                                                */
  /* ------------------------------------------------------------------ */

  const TEXT_UPLOAD_RE = /\.(html?|css|m?js|jsx|tsx?|json|svg|md|txt|py|sh|xml|ya?ml|php|rb|java|c|cc|cpp|h|hpp|cs|go|rs|sql|env|gitignore|toml|ini|conf)$/i;

  function fileToText(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result || ''));
      reader.onerror = () => reject(reader.error || new Error('File padhi nahi ja saki.'));
      reader.readAsText(file);
    });
  }

  function fileToBase64(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => {
        const result = String(reader.result || '');
        const comma = result.indexOf(',');
        resolve(comma >= 0 ? result.slice(comma + 1) : '');
      };
      reader.onerror = () => reject(reader.error || new Error('File padhi nahi ja saki.'));
      reader.readAsDataURL(file);
    });
  }

  function normalizeRel(path) {
    const out = [];
    for (const part of String(path || '').split('/')) {
      if (!part || part === '.') continue;
      if (part === '..') out.pop();
      else out.push(part);
    }
    return out.join('/');
  }

  function resolveLocalRef(ref, fromPath) {
    const rel = String(ref || '').replace(/\\/g, '/').replace(/^\.?\//, '');
    if (!rel) return null;
    const base = fromPath.includes('/') ? fromPath.slice(0, fromPath.lastIndexOf('/') + 1) : '';
    for (const candidate of [base + rel, rel]) {
      const norm = normalizeRel(candidate);
      if (norm && state.files[norm] != null) return norm;
    }
    return null;
  }

  function findStaticIssues() {
    const issues = [];
    const seen = new Set();
    const add = (path, message) => {
      if (seen.has(message)) return;
      seen.add(message);
      issues.push({ path, message });
    };
    for (const [path, content] of Object.entries(state.files)) {
      if (!content) continue;
      if (/\.m?js$/i.test(path) && content.length < 500000) {
        let problem = null;
        try { new Function(content); } catch (err) { problem = err; }
        if (problem) {
          const stripped = content
            .replace(/^\s*import\s[^\n]*$/gm, '')
            .replace(/^\s*export\s+(default\s+)?(async\s+)?(function|class|const|let|var)\s+/gm, '$2$3 ')
            .replace(/^\s*export\s*\{[^}]*\}\s*;?\s*$/gm, '')
            .replace(/^\s*export\s+default\s+/gm, '');
          let still = null;
          try { new Function(stripped); } catch (err) { still = err; }
          if (still) add(path, 'JS syntax error in ' + path + ': ' + still.message);
        }
      }
      if (/\.json$/i.test(path) && content.length < 500000) {
        try { JSON.parse(content); } catch (err) { add(path, 'JSON error in ' + path + ': ' + err.message); }
      }
      if (/\.html?$/i.test(path)) {
        const re = /<(script|link|img|source|iframe|video|audio|a)\b[^>]*?\b(src|href)\s*=\s*["']([^"']+)["']/gi;
        let match;
        while ((match = re.exec(content))) {
          const tag = match[1].toLowerCase();
          const ref = match[3].trim();
          if (!ref || /^(https?:|mailto:|tel:|data:|javascript:|blob:|\/\/|#)/i.test(ref) || /[{}<>]/.test(ref)) continue;
          const clean = ref.split('#')[0].split('?')[0];
          if (!clean || !/\.[a-z0-9]{1,8}$/i.test(clean)) continue;
          if (tag === 'a' && !/\.html?$/i.test(clean)) continue;
          if (!resolveLocalRef(clean, path)) add(path, 'Missing file "' + ref + '" referenced by ' + path);
        }
      }
    }
    return issues;
  }

  function runCodeCheck(options = {}) {
    if (!Object.keys(state.files).length) {
      return toast('Project khali hai — pehle files upload karo ya generate karo.', 'err');
    }
    const issues = findStaticIssues();
    if (!issues.length) {
      if (!options.quiet) toast('✅ Code check pass — koi syntax ya missing file error nahi mila.', 'ok');
      return [];
    }
    const list = issues.map((item) => '• ' + item.message).join('\n');
    if (state.autoFixEnabled && !state.streaming) {
      showPreviewError(list);
      setView('preview');
      toast('🔍 ' + issues.length + ' code issue mile — auto-fix shuru…', 'err');
      handlePreviewError(issues[0].message);
    } else {
      showPreviewError(list);
      setView('preview');
      toast(issues.length + ' code issue mile — Settings me auto-fix ON karo.', 'err');
    }
    return issues;
  }

  async function uploadProject(fileList) {
    const list = Array.from(fileList || []);
    if (!list.length) return;
    if (state.streaming) return toast('Reply aa raha hai — thoda wait karo.', 'err');
    const map = new Map();
    let skipped = 0;
    let zips = 0;
    toast('📤 Upload ho raha hai…');
    try {
      for (const file of list.slice(0, 20)) {
        if (/\.zip$/i.test(file.name)) {
          const encoded = await fileToBase64(file);
          const res = await fetch(apiBase + '/api/upload', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ filename: file.name, dataBase64: encoded }),
          });
          const data = await res.json().catch(() => ({}));
          if (!res.ok) throw new Error(data.error || 'ZIP read fail');
          zips += 1;
          skipped += Number(data.skipped || 0);
          for (const item of data.files || []) {
            const path = cleanPath(item.path);
            if (path) map.set(path, { path, content: String(item.content || '') });
          }
        } else {
          if (!TEXT_UPLOAD_RE.test(file.name)) { skipped += 1; continue; }
          const path = cleanPath(file.name);
          if (!path) { skipped += 1; continue; }
          map.set(path, { path, content: await fileToText(file) });
        }
      }
    } catch (err) {
      toast('Upload fail: ' + err.message, 'err');
      return;
    }
    if (!map.size) return toast('Koi readable code file nahi mili (sirf text files support hain).', 'err');
    const files = Array.from(map.values());
    replaceFiles(files);
    toast('📤 ' + files.length + ' file' + (files.length > 1 ? 's' : '') + ' load hui'
      + (zips ? ' (ZIP)' : '') + (skipped ? ' · ' + skipped + ' skip' : '') + '.', 'ok');
    if (files.some((file) => /\.html?$/i.test(file.path))) {
      setTimeout(() => runCodeCheck({ quiet: true }), 900);
    }
  }

  /* ------------------------------------------------------------------ */
  /* deploy                                                             */
  /* ------------------------------------------------------------------ */

  const DEPLOY_INFO = {
    netlify: {
      name: 'Netlify',
      label: 'Netlify personal access token',
      placeholder: 'nfp_… ya long token',
      help: 'account → Applications → Personal access tokens se banao. Free plan chalega.',
      link: 'https://app.netlify.com/user/applications#personal-access-tokens',
    },
    vercel: {
      name: 'Vercel',
      label: 'Vercel access token',
      placeholder: 'Vercel token',
      help: 'Account Settings → Tokens se naya token banao.',
      link: 'https://vercel.com/account/tokens',
    },
    github: {
      name: 'GitHub Pages',
      label: 'GitHub personal access token',
      placeholder: 'ghp_…',
      help: 'repo scope ke saath classic token banao. Free hosting.',
      link: 'https://github.com/settings/tokens/new?scopes=repo&description=REHANVIP%20CODE',
    },
  };

  let deployProvider = 'netlify';

  function deployCache(provider) {
    const all = loadJSON(LS.deploy, {}) || {};
    return all[provider] || {};
  }

  function saveDeployCache(provider, patch) {
    const all = loadJSON(LS.deploy, {}) || {};
    all[provider] = Object.assign({}, all[provider] || {}, patch);
    save(LS.deploy, JSON.stringify(all));
  }

  function setDeployStatus(text, kind = '') {
    els.deployStatus.textContent = text;
    els.deployStatus.className = 'deploy-status ' + kind;
  }

  function setDeployProvider(provider) {
    deployProvider = DEPLOY_INFO[provider] ? provider : 'netlify';
    document.querySelectorAll('.deploy-tabs button').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.provider === deployProvider);
    });
    const info = DEPLOY_INFO[deployProvider];
    els.deployTokenLabel.textContent = info.label;
    els.deployTokenHelp.innerHTML = '<a href="' + info.link + '" target="_blank" rel="noreferrer">Token yahan se banayein</a> — ' + esc(info.help);
    els.deployToken.placeholder = info.placeholder;
    els.deployRepoField.classList.toggle('hidden', deployProvider !== 'github');
    const cached = deployCache(deployProvider);
    els.deployToken.value = cached.token || '';
    els.deployRepo.value = cached.repo || '';
    els.deployRemember.checked = true;
    els.deployResult.classList.add('hidden');
    els.deployResult.innerHTML = '';
    setDeployStatus(cached.siteId ? 'Pichhli Netlify site yaad hai — redeploy usi site par hoga.'
      : cached.repo ? 'Pichhla repo: ' + cached.repo + ' — wahi update hoga.' : '');
  }

  function openDeploy() {
    if (!Object.keys(state.files).length) return toast('Deploy ke liye pehle project banao ya upload karo.', 'err');
    if (!htmlPaths().length) return toast('Deploy ke liye kam se kam ek HTML page chahiye.', 'err');
    setDeployProvider(deployProvider);
    els.deployModal.classList.remove('hidden');
    els.deployToken.focus();
  }

  function closeDeploy() {
    els.deployModal.classList.add('hidden');
  }

  async function verifyDeploy() {
    const token = els.deployToken.value.trim();
    if (!token) return setDeployStatus('Pehle hosting token daalein.', 'err');
    setDeployStatus('Verify ho raha hai…');
    els.verifyDeployBtn.disabled = true;
    try {
      const data = await api('/api/deploy/verify', { method: 'POST', body: { provider: deployProvider, token } });
      setDeployStatus('✅ Login OK: ' + (data.account || 'account mil gaya'), 'ok');
      if (deployProvider === 'github' && !els.deployRepo.value.trim()) {
        els.deployRepo.value = 'rehanvip-site';
      }
    } catch (err) {
      setDeployStatus('❌ ' + err.message, 'err');
    } finally {
      els.verifyDeployBtn.disabled = false;
    }
  }

  async function runDeploy() {
    const token = els.deployToken.value.trim();
    if (!token) return setDeployStatus('Pehle hosting token daalein.', 'err');
    const files = Object.keys(state.files).map((path) => ({ path, content: state.files[path] }));
    if (!files.length) return setDeployStatus('Project khali hai.', 'err');
    const repo = els.deployRepo.value.trim() || 'rehanvip-site';
    const remember = els.deployRemember.checked;
    els.deployNowBtn.disabled = true;
    setDeployStatus('🚀 Deploy ho raha hai… thoda time lag sakta hai.');
    try {
      const payload = { provider: deployProvider, token, files, entry: state.previewPath || '', project: repo };
      if (deployProvider === 'netlify') payload.siteId = deployCache('netlify').siteId || '';
      if (deployProvider === 'github') payload.repo = repo;
      const data = await api('/api/deploy', { method: 'POST', body: payload });
      const patch = { token: remember ? token : '' };
      if (data.siteId) patch.siteId = data.siteId;
      if (data.repo) patch.repo = String(data.repo).split('/').pop();
      saveDeployCache(deployProvider, patch);
      setDeployStatus('✅ ' + (data.note || 'Deploy ho gaya.'), 'ok');
      els.deployResult.classList.remove('hidden');
      els.deployResult.innerHTML = '<b>' + esc(DEPLOY_INFO[deployProvider].name) + ' live:</b><br>'
        + '<a href="' + esc(data.url || '#') + '" target="_blank" rel="noreferrer">' + esc(data.url || '') + '</a>'
        + '<small>' + esc((data.files || files.length) + ' files upload hui.') + '</small>';
      toast('✅ Project live ho gaya!', 'ok');
    } catch (err) {
      setDeployStatus('❌ ' + err.message, 'err');
    } finally {
      els.deployNowBtn.disabled = false;
    }
  }

  /* ------------------------------------------------------------------ */
  /* preview                                                            */
  /* ------------------------------------------------------------------ */

  function htmlPaths() {
    return Object.keys(state.files)
      .filter((p) => /\.html?$/i.test(p))
      .sort((a, b) => {
        const ai = /(^|\/)index\.html$/i.test(a) ? 0 : 1;
        const bi = /(^|\/)index\.html$/i.test(b) ? 0 : 1;
        return ai - bi || a.localeCompare(b);
      });
  }

  function bestLocalFile(extPattern, wanted) {
    const matcher = new RegExp(extPattern, 'i');
    const files = Object.keys(state.files).filter((p) => matcher.test(p));
    if (!files.length) return null;
    const wantBase = String(wanted || '').split(/[?#]/)[0].split('/').pop().toLowerCase();
    const wantStem = wantBase.replace(/\.[^.]+$/, '');
    const score = (path) => {
      const base = path.split('/').pop().toLowerCase();
      if (base === wantBase) return 0;
      const stem = base.replace(/\.[^.]+$/, '');
      if (stem && (stem.includes(wantStem) || wantStem.includes(stem))) return 1;
      return 2;
    };
    files.sort((a, b) => score(a) - score(b) || a.length - b.length);
    return state.files[files[0]];
  }

  function populatePreviewPages(current) {
    const pages = htmlPaths();
    els.previewPageSelect.classList.toggle('hidden', pages.length === 0);
    els.previewPageSelect.innerHTML = pages.map((p) => '<option value="' + esc(p) + '">' + esc(p) + '</option>').join('');
    if (current && pages.includes(current)) els.previewPageSelect.value = current;
    else if (pages.length) els.previewPageSelect.value = pages[0];
  }

  function showPreviewError(message) {
    const text = String(message || '').trim();
    if (!text) return;
    els.previewErrorText.textContent = text;
    els.previewError.classList.remove('hidden');
  }

  function buildPreview(pagePath) {
    const paths = Object.keys(state.files);
    const pages = htmlPaths();
    if (!pages.length) {
      state.previewDoc = '';
      state.previewPath = null;
      els.previewFrame.srcdoc = '';
      els.previewEmpty.classList.remove('hidden');
      els.previewError.classList.add('hidden');
      els.openPreviewBtn.classList.add('hidden');
      els.previewPageSelect.classList.add('hidden');
      els.previewEmpty.querySelector('p').innerHTML = paths.length
        ? 'Preview ke liye project me <b>index.html</b> chahiye.<br>Abhi ye files hain: <b>' + esc(paths.slice(0, 4).join(', ')) + (paths.length > 4 ? '…' : '') + '</b><br>Build mode me HTML project maango.'
        : 'Preview ke liye project me <b>index.html</b> generate karein.';
      return null;
    }

    let htmlPath = null;
    if (pagePath && state.files[pagePath] != null) htmlPath = pagePath;
    if (!htmlPath && state.activePath && /\.html?$/i.test(state.activePath) && state.files[state.activePath] != null) htmlPath = state.activePath;
    if (!htmlPath && state.previewPath && state.files[state.previewPath] != null) htmlPath = state.previewPath;
    if (!htmlPath) htmlPath = pages[0];

    state.previewPath = htmlPath;
    state.previewToken += 1;
    const token = state.previewToken;
    populatePreviewPages(htmlPath);
    els.previewEmpty.classList.add('hidden');
    els.previewError.classList.add('hidden');
    let doc = state.files[htmlPath];
    const baseDir = htmlPath.includes('/') ? htmlPath.slice(0, htmlPath.lastIndexOf('/') + 1) : '';
    const missing = [];

    doc = doc.replace(/<link\b[^>]*href=["']([^"']+)["'][^>]*>/gi, (tag, href) => {
      if (!/stylesheet/i.test(tag)) return tag;
      const local = !/^https?:|^data:|^\/\//i.test(href) && /\.css(?:[?#]|$)/i.test(href);
      const target = resolvePath(baseDir, href);
      if (target && /\.css$/i.test(target) && state.files[target] != null) {
        return '<style>\n' + state.files[target] + '\n</style>';
      }
      if (local) {
        // Filename mismatch: the project has CSS, just under another name.
        const fallbackCss = bestLocalFile('\\.css$', href);
        if (fallbackCss) return '<style>\n' + fallbackCss + '\n</style>';
        missing.push(href.split(/[?#]/)[0]);
        return '<style>/* missing: ' + href.replace(/\*\//g, '') + ' */</style>';
      }
      return tag;
    });
    doc = doc.replace(/<script\b([^>]*)\bsrc=["']([^"']+)["']([^>]*)><\/script>/gi, (tag, before, src) => {
      const local = !/^https?:|^data:|^\/\//i.test(src) && /\.m?js(?:x)?(?:[?#]|$)/i.test(src);
      const target = resolvePath(baseDir, src);
      if (target && /\.m?jsx?$/i.test(target) && state.files[target] != null) {
        return '<script type="module">\n' + state.files[target].replace(/<\/script>/gi, '<\\/script>') + '\n</script>';
      }
      if (local) {
        const fallbackJs = bestLocalFile('\\.m?jsx?$', src);
        if (fallbackJs) return '<script type="module">\n' + fallbackJs.replace(/<\/script>/gi, '<\\/script>') + '\n</script>';
        missing.push(src.split(/[?#]/)[0]);
        return '<script>/* missing: ' + src.replace(/<\/script>/gi, '') + ' */</script>';
      }
      return tag;
    });
    doc = doc.replace(/<img\b([^>]*)\bsrc=["']([^"']+)["']([^>]*)>/gi, (tag, before, src, after) => {
      const target = resolvePath(baseDir, src);
      if (target && /\.svg$/i.test(target) && state.files[target] != null) {
        return '<img' + before + 'src="data:image/svg+xml;charset=utf-8,' + encodeURIComponent(state.files[target]) + '"' + after + '>';
      }
      return tag;
    });

    const helper = [
      '<script>',
      '(function(){',
      'var T=' + token + ';',
      'function rvErr(m){if(!m)return;try{parent.postMessage({rvPreviewError:String(m),rvPreviewToken:T},"*")}catch(_){}}',
      'window.addEventListener("error",function(e){rvErr(e.message||(e.error&&e.error.message))});',
      'window.addEventListener("unhandledrejection",function(e){var r=e.reason;rvErr((r&&r.message)||r)});',
      'document.addEventListener("click",function(e){',
      'var a=e.target&&e.target.closest?e.target.closest("a[href]"):null;',
      'if(!a)return;',
      'var h=a.getAttribute("href");',
      'if(!h||/^(https?:|mailto:|tel:|data:|javascript:|#|\\/\\/)/i.test(h))return;',
      'if(a.target==="_blank"||e.metaKey||e.ctrlKey||e.shiftKey||e.altKey)return;',
      'e.preventDefault();',
      'try{parent.postMessage({rvNavigate:h,rvPreviewToken:T},"*")}catch(_){ }',
      '},true);',
      '})();',
      '</script>',
    ].join('\n');
    doc = /<head[^>]*>/i.test(doc)
      ? doc.replace(/<head[^>]*>/i, (tag) => tag + '\n' + helper)
      : (doc.includes('</body>') ? doc.replace('</body>', helper + '</body>') : helper + doc);

    state.previewDoc = doc;
    els.openPreviewBtn.classList.remove('hidden');
    els.previewFrame.srcdoc = doc;

    const uniqueMissing = [...new Set(missing)].filter(Boolean);
    if (uniqueMissing.length) {
      setTimeout(() => {
        if (state.previewToken === token) {
          handlePreviewError(htmlPath + ' references missing file(s): ' + uniqueMissing.join(', '));
        }
      }, 600);
    }
    return doc;
  }

  function resolvePath(baseDir, href) {
    if (!href || /^(https?:|data:|#|\/\/)/i.test(href)) return null;
    const clean = href.split(/[?#]/)[0].replace(/^\.\//, '');
    const joined = (baseDir + clean).replace(/\/{2,}/g, '/');
    if (state.files[joined] != null) return joined;
    return clean;
  }

  function resolvePreviewTarget(href, fromPath) {
    if (!href) return null;
    let raw = String(href).trim();
    if (/^(https?:|mailto:|tel:|data:|javascript:|\/\/)/i.test(raw)) return null;
    raw = raw.split('#')[0].split('?')[0];
    if (!raw) return null;
    let target = raw.replace(/\\/g, '/').replace(/^\.\//, '');
    if (target.startsWith('/')) target = target.slice(1);
    if (target.endsWith('/')) target += 'index.html';
    const cwd = fromPath && fromPath.includes('/') ? fromPath.slice(0, fromPath.lastIndexOf('/') + 1) : '';
    const candidates = [target, cwd + target];
    if (!/\.[a-z0-9]+$/i.test(target)) candidates.push(target + '.html', cwd + target + '.html');
    for (const cand of candidates) {
      const norm = cand.replace(/\/{2,}/g, '/').replace(/^\.?\//, '');
      if (state.files[norm] != null) return norm;
    }
    return null;
  }

  const autoFix = {
    attempts: 0,
    max: 6,
    busy: false,
    controller: null,
    timer: null,
    checkTimer: null,
    errorAfterBuild: false,
    lastError: '',
    lastHandle: null,
    counts: {},
  };

  function resetAutoFix() {
    clearTimeout(autoFix.timer);
    clearTimeout(autoFix.checkTimer);
    autoFix.attempts = 0;
    autoFix.counts = {};
    autoFix.errorAfterBuild = false;
    autoFix.lastError = '';
    autoFix.lastHandle = null;
  }

  function isFixableError(text) {
    const value = String(text || '').trim();
    if (!value) return false;
    // Browser/sandbox problems the AI cannot fix — never loop on these.
    if (/^Script error\.?$/i.test(value)) return false;
    if (/^ResizeObserver loop/i.test(value)) return false;
    if (/favicon|net::ERR_|Failed to load resource/i.test(value)) return false;
    if (/NotAllowedError|autoplay|play\(\)|AudioContext|DOMException|SecurityError|QuotaExceeded/i.test(value)) return false;
    if (/user gesture|permission denied|sandbox/i.test(value)) return false;
    return true;
  }

  function showFixing(show, attempt, message) {
    els.previewFixing.classList.toggle('hidden', !show);
    if (!show) return;
    els.previewFixingText.textContent = 'Error analyze ho raha hai… (try ' + attempt + '/' + autoFix.max + ')'
      + (message ? '\n' + message : '');
  }

  function handlePreviewError(message) {
    const text = String(message || '').trim();
    if (!text) return;
    autoFix.lastError = text;
    autoFix.errorAfterBuild = true;
    const signature = text.replace(/\s+/g, ' ').slice(0, 160);
    autoFix.counts[signature] = (autoFix.counts[signature] || 0) + 1;
    showPreviewError(text);
    if (!state.autoFixEnabled || autoFix.busy || state.streaming) return;
    if (!isFixableError(text)) return;
    if (autoFix.counts[signature] > 3 || autoFix.attempts >= autoFix.max) {
      els.previewErrorText.textContent = text + '\n\nAuto-fix ne ' + autoFix.attempts
        + ' baar try kiya par yahi error aa raha hai. "Retry fix" dabao ya error manually check karo.';
      return;
    }
    clearTimeout(autoFix.timer);
    autoFix.timer = setTimeout(() => runAutoFix(text), 450);
  }

  function addAutoFixBubble(message, attempt) {
    const node = document.createElement('div');
    node.className = 'msg assistant';
    const avatar = document.createElement('div');
    avatar.className = 'avatar';
    avatar.textContent = '🔧';
    const bubble = document.createElement('div');
    bubble.className = 'bubble';
    bubble.innerHTML = '<div class="autofix-head">Auto-fix · try ' + attempt + '/' + autoFix.max + '</div>'
      + '<div class="autofix-error">' + esc(message) + '</div>'
      + '<div class="autofix-status">Fix likh raha hai…</div>';
    node.append(avatar, bubble);
    els.messages.appendChild(node);
    scrollChat();
    return { bubble, status: bubble.querySelector('.autofix-status') };
  }

  function finishAutoFixBubble(handle, status, isError) {
    handle.status.textContent = status;
    handle.status.className = 'autofix-status ' + (isError ? 'err' : 'ok');
    state.messages.push({ role: 'assistant', content: 'Auto-fix: ' + status, error: !!isError });
    persistChat();
  }

  async function runAutoFix(message) {
    if (autoFix.busy || !state.autoFixEnabled || state.streaming) return;
    const files = Object.keys(state.files).slice(0, 24).map((path) => ({ path, content: state.files[path] }));
    if (!files.length) return;

    autoFix.busy = true;
    autoFix.attempts += 1;
    autoFix.errorAfterBuild = false;
    clearTimeout(autoFix.checkTimer);
    const attempt = autoFix.attempts;
    showFixing(true, attempt, message);
    els.previewError.classList.add('hidden');
    const handle = addAutoFixBubble(message, attempt);

    const prompt = [
      'Project ke code check me error mila hai. Project ka code fix karo taaki preview bina error ke chale.',
      '',
      'ERROR:',
      message,
      '',
      'PROJECT FILES:',
      files.map((f) => '- ' + f.path).join('\n'),
      '',
      'Rules:',
      '- Sirf woh files do jo fix ke liye badalni hain, poore content ke saath.',
      '- Har file ===FILE: relative/path.ext=== block me do (exact path, koi extra text nahi).',
      '- Koi diff ya partial code nahi, poora file content do.',
      '- Agar HTML kisi missing CSS/JS ko reference kar raha hai to usi exact naam se file banao, ya HTML ka reference sahi file se jodo.',
      '- Fix ke baad code runnable hona chahiye; index.html valid rahe.',
      '- Agar error ki wajah pata na chale to safe minimal fix karo.',
    ].join('\n');

    try {
      const content = await streamChatRequest(
        { message: prompt, model: state.model, mode: 'build', history: [], files },
        (full) => { handle.status.textContent = 'Fix likh raha hai… ' + full.length + ' chars'; },
      );
      const fixed = extractFiles(content);
      autoFix.busy = false;
      autoFix.controller = null;
      if (!fixed.length) {
        showFixing(false);
        finishAutoFixBubble(handle, '⚠ Jawab me koi file block nahi mila, fix apply nahi hua.', true);
        toast('Auto-fix se koi file nahi mili.', 'err');
        return;
      }
      const changed = fixed.filter((file) => state.files[file.path] !== file.content);
      if (!changed.length) {
        showFixing(false);
        autoFix.attempts = autoFix.max;
        finishAutoFixBubble(handle, '⚠ AI ne same code wapas bheja — is error ko AI fix nahi kar pa raha.', true);
        els.previewErrorText.textContent = message + '\n\nAI ka fix koi change nahi laaya. Yeh error aksar browser/sandbox limitation hota hai (audio autoplay, external file, etc.).';
        els.previewError.classList.remove('hidden');
        toast('Auto-fix ne koi change nahi kiya — error browser limitation ho sakta hai.', 'err');
        return;
      }
      mergeFiles(fixed);
      showFixing(false);
      els.previewError.classList.add('hidden');
      finishAutoFixBubble(handle, '⏳ ' + changed.length + ' file apply kiye (' + changed.map((f) => f.path).join(', ') + ') — preview verify ho raha hai…', false);
      autoFix.lastHandle = handle;
      autoFix.errorAfterBuild = false;
      buildPreview(state.previewPath);
      autoFix.checkTimer = setTimeout(() => {
        if (autoFix.errorAfterBuild) {
          handle.status.textContent = '⚠ Fix apply hua par error phir aaya — dobara try kar raha hoon.';
          handle.status.className = 'autofix-status err';
          return;
        }
        const remaining = findStaticIssues();
        if (remaining.length) {
          handle.status.textContent = '⚠ ' + remaining.length + ' code issue baaki — dobara fix kar raha hoon.';
          handle.status.className = 'autofix-status err';
          handlePreviewError(remaining[0].message);
          return;
        }
        handle.status.textContent = '✅ Fix successful — preview chal gaya.';
        handle.status.className = 'autofix-status ok';
        autoFix.attempts = 0;
        toast('✅ Fix successful — preview chal gaya.', 'ok');
      }, 2600);
    } catch (err) {
      autoFix.busy = false;
      autoFix.controller = null;
      showFixing(false);
      if (err.name === 'AbortError') {
        finishAutoFixBubble(handle, '(cancelled by user)', true);
        return;
      }
      finishAutoFixBubble(handle, '⚠ ' + err.message, true);
      els.previewErrorText.textContent = message;
      els.previewError.classList.remove('hidden');
      toast('Auto-fix fail: ' + err.message, 'err');
    }
  }

  window.addEventListener('message', (event) => {
    const data = event.data;
    if (!data) return;
    if (data.rvPreviewToken != null && data.rvPreviewToken !== state.previewToken) return;
    if (data.rvPreviewError) handlePreviewError(data.rvPreviewError);
    if (data.rvNavigate) {
      const target = resolvePreviewTarget(data.rvNavigate, state.previewPath);
      if (target && /\.html?$/i.test(target)) buildPreview(target);
      else if (target) toast('Preview sirf HTML pages ke liye hai.', 'err');
      else toast('Preview: page nahi mila — ' + data.rvNavigate, 'err');
    }
  });

  /* ------------------------------------------------------------------ */
  /* views                                                              */
  /* ------------------------------------------------------------------ */

  function setView(view) {
    els.workspace.dataset.view = view;
    document.querySelectorAll('.ws-tabs button').forEach((b) => b.classList.toggle('active', b.dataset.view === view));
    if (view === 'preview') buildPreview();
    if (view === 'files') renderFileCards();
  }

  async function openPreviewTab() {
    const pages = htmlPaths();
    if (!pages.length) return toast('Pehle index.html generate karo.', 'err');
    let entry = state.previewPath;
    if (!entry || !/\.html?$/i.test(entry) || state.files[entry] == null) {
      entry = state.activePath && /\.html?$/i.test(state.activePath) && state.files[state.activePath] != null
        ? state.activePath
        : pages[0];
    }
    const files = Object.keys(state.files).map((path) => ({ path, content: state.files[path] }));
    let url = '';
    try {
      const res = await fetch(apiBase + '/api/preview', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ files, entry }),
      });
      if (res.ok) {
        const data = await res.json();
        if (data && data.url) url = apiBase + data.url;
      }
    } catch (_) { /* fall back to blob below */ }

    if (!url) {
      const doc = state.previewDoc || buildPreview(entry);
      if (!doc) return;
      url = URL.createObjectURL(new Blob([doc], { type: 'text/html' }));
      setTimeout(() => URL.revokeObjectURL(url), 60000);
    }
    const link = document.createElement('a');
    link.href = url;
    link.target = '_blank';
    link.rel = 'noopener';
    document.body.appendChild(link);
    link.click();
    link.remove();
  }

  function setMobileTab(tab) {
    state.mobileTab = tab;
    save(LS.tab, tab);
    document.body.dataset.tab = tab;
    document.querySelectorAll('.mobile-nav button').forEach((b) => b.classList.toggle('active', b.dataset.go === tab));
  }

  /* ------------------------------------------------------------------ */
  /* settings                                                            */
  /* ------------------------------------------------------------------ */

  function renderKeyState() {
    const configured = !!(state.settings && state.settings.configured);
    els.keyDot.className = 'key-dot' + (configured ? ' ok' : '');
    els.modelDot.className = 'dot' + (configured ? ' ok' : '');
    els.keyLabel.textContent = configured ? 'Key ready' : 'API Key';
    els.keyBtn.title = configured ? 'Google AI Studio key connected' : 'Add Google AI Studio API key';
    if (state.settings) {
      els.keyStatus.className = 'key-status ' + (configured ? 'ok' : '');
      els.keyStatus.textContent = configured
        ? 'Connected · ' + (state.settings.managedByEnv ? 'key env variable se aa rahi hai' : 'saved key ' + state.settings.maskedKey)
        : 'Abhi koi key nahi. Google AI Studio se free key banakar neeche paste karein.';
    }
  }

  function accountRank() {
    const plan = (state.account && state.account.plan) || 'free';
    const ranks = state.planRanks || {};
    const rank = ranks[plan] != null ? ranks[plan] : 0;
    return Number(rank) || 0;
  }

  function isPremiumUser() {
    return accountRank() >= 1;
  }

  function planNameForRank(rank) {
    const ranks = state.planRanks || {};
    const names = { free: 'Free', starter: 'Starter', pro: 'Pro', max: 'Max', annual: 'Annual' };
    const id = Object.keys(ranks).find((key) => Number(ranks[key]) === Number(rank));
    return (id && names[id]) || 'Premium';
  }

  function bestModelId() {
    const rank = accountRank();
    const allowed = state.models.filter((m) => Number(m.minRank || 0) <= rank);
    const model = allowed[allowed.length - 1];
    return (model && model.id) || state.defaultModel || 'gemini-3.5-flash-lite';
  }

  function modelIsLocked(model) {
    if (!model) return false;
    const minRank = model.minRank != null ? Number(model.minRank) : (model.free ? 0 : 1);
    return accountRank() < minRank;
  }

  function modelLockLabel(model) {
    const minRank = model && model.minRank != null ? Number(model.minRank) : 1;
    return planNameForRank(minRank) + '+';
  }

  function populateModels() {
    const rank = accountRank();
    const options = state.models.map((m) => {
      const locked = rank < Number(m.minRank || 0);
      return '<option value="' + esc(m.id) + '"' + (locked ? ' disabled' : '') + '>' +
        esc(m.label) + ' · ' + esc(m.tag) + (locked ? ' · 🔒 ' + esc(modelLockLabel(m)) : '') + '</option>';
    }).join('');
    els.modelSelect.innerHTML = options;
    els.settingsModel.innerHTML = options;
    const usable = state.models.filter((m) => !modelIsLocked(m));
    if (!usable.some((m) => m.id === state.model)) state.model = bestModelId();
    els.modelSelect.value = state.model;
    els.settingsModel.value = state.model;
    const hint = $('modelLockHint');
    if (hint) {
      const allUnlocked = state.models.length > 0 && state.models.every((m) => !modelIsLocked(m));
      hint.hidden = allUnlocked;
    }
  }

  function applyPlanUi() {
    const premium = isPremiumUser();
    if (!premium && state.mode === 'build') {
      state.mode = 'chat';
      save(LS.mode, state.mode);
    }
    const current = state.models.find((m) => m.id === state.model);
    if (current && modelIsLocked(current)) {
      state.model = bestModelId();
      save(LS.model, state.model);
    }
    const buildBtn = document.querySelector('.mode-toggle button[data-mode="build"]');
    if (buildBtn) {
      buildBtn.innerHTML = premium ? 'Build' : 'Build <span class="mode-lock">🔒</span>';
      buildBtn.title = premium ? 'Build / Agent mode' : 'Build / Agent mode — premium plan';
    }
    document.querySelectorAll('.mode-toggle button').forEach((b) => b.classList.toggle('active', b.dataset.mode === state.mode));
    const sub = $('chatSub');
    if (sub) sub.textContent = state.mode === 'build'
      ? 'Build / Agent mode: poora project files generate hoga.'
      : 'Poochho kuch bhi — code likho, fix karo, samjho.';
    populateModels();
  }

  function openSettings() {
    els.apiKeyInput.value = '';
    els.settingsModel.value = state.model;
    els.autoFixToggle.checked = state.autoFixEnabled;
    renderKeyState();
    els.settingsModal.classList.remove('hidden');
    setTimeout(() => (state.settings?.configured ? els.settingsModel : els.apiKeyInput).focus(), 60);
  }

  function closeSettings() { els.settingsModal.classList.add('hidden'); }

  async function refreshSettings() {
    try {
      state.settings = await api('/api/settings');
      if (state.settings.model) state.model = state.settings.model;
      populateModels();
      renderKeyState();
      return state.settings;
    } catch (err) {
      toast('Server se connect nahi hua: ' + err.message, 'err');
      return null;
    }
  }

  /* ------------------------------------------------------------------ */
  /* account chip (login is optional)                                    */
  /* ------------------------------------------------------------------ */

  function updateCoins(value) {
    const coins = Number(value);
    if (!Number.isFinite(coins)) return;
    if (els.coinCount) els.coinCount.textContent = String(Math.max(0, Math.floor(coins)));
    if (els.coinChip) els.coinChip.hidden = false;
  }

  async function initUserBox() {
    const box = els.userBox;
    if (!box) return;

    function showGuest() {
      state.account = null;
      if (els.coinChip) els.coinChip.hidden = true;
      box.innerHTML = '<a class="user-chip guest" href="/login" title="Login ya free account">Login</a>';
      applyPlanUi();
    }

    try {
      const res = await fetch(apiBase + '/api/auth/me', { headers: { 'Content-Type': 'application/json' } });
      const data = res.ok ? await res.json() : {};
      const user = data && data.user;
      if (!user) return showGuest();

      state.account = user;
      applyPlanUi();
      updateCoins(user.coins);

      const daily = user.daily || {};
      if (els.coinChip && daily.days) {
        els.coinChip.title = 'AI coins · daily login ' + daily.reward +
          ' coins for ' + daily.days + ' days' +
          (daily.day ? ' (Day ' + daily.day + '/' + daily.days + ')' : '');
      }
      if (daily.justClaimed) {
        toast('🎁 Daily login bonus +' + daily.reward + ' coins (Day ' + daily.day + '/' + daily.days + ')', '');
      }

      const name = user.name || user.email || 'User';
      const initial = name.trim().charAt(0).toUpperCase() || 'U';
      box.innerHTML =
        '<span class="user-chip" title="' + esc((user.planName || 'Free') + ' plan · ' + (user.email || name)) + '">' +
          '<span class="user-avatar">' + esc(initial) + '</span>' +
          '<span class="user-name">' + esc(name) + '</span>' +
        '</span>' +
        '<button class="user-out" type="button" title="Logout" aria-label="Logout">⏻</button>';

      const out = box.querySelector('.user-out');
      if (out) {
        out.addEventListener('click', async () => {
          out.disabled = true;
          try {
            await fetch(apiBase + '/api/auth/logout', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: '{}',
            });
          } catch (_) { /* ignore */ }
          location.href = '/';
        });
      }
    } catch (_) {
      showGuest();
    }
  }

  async function saveSettings() {
    const key = els.apiKeyInput.value.trim();
    const model = els.settingsModel.value;
    try {
      state.settings = await api('/api/settings', { method: 'PUT', body: { ...(key ? { apiKey: key } : {}), model } });
      state.model = state.settings.model;
      save(LS.model, state.model);
      els.modelSelect.value = state.model;
      els.apiKeyInput.value = '';
      renderKeyState();
      save(LS.keySeen, '1');
      toast(key ? 'API key save ho gayi.' : 'Settings save ho gaye.', 'ok');
      closeSettings();
    } catch (err) {
      els.keyStatus.className = 'key-status err';
      els.keyStatus.textContent = err.message;
    }
  }

  async function testConnection() {
    const key = els.apiKeyInput.value.trim();
    els.testKeyBtn.disabled = true;
    els.testKeyBtn.textContent = 'Testing…';
    try {
      if (key) {
        state.settings = await api('/api/settings', { method: 'PUT', body: { apiKey: key, model: els.settingsModel.value } });
        els.apiKeyInput.value = '';
        renderKeyState();
      }
      const result = await api('/api/settings/test', { method: 'POST', body: { model: els.settingsModel.value } });
      els.keyStatus.className = 'key-status ok';
      els.keyStatus.textContent = '✓ Connection OK · ' + result.model + ' · ' + result.latencyMs + 'ms';
    } catch (err) {
      els.keyStatus.className = 'key-status err';
      els.keyStatus.textContent = '✕ ' + err.message;
    } finally {
      els.testKeyBtn.disabled = false;
      els.testKeyBtn.textContent = 'Test connection';
    }
  }

  async function clearKey() {
    if (!confirm('API key remove karein?')) return;
    try {
      state.settings = await api('/api/settings', { method: 'PUT', body: { clearKey: true } });
      renderKeyState();
      toast('Key remove ho gayi.', 'ok');
    } catch (err) { toast(err.message, 'err'); }
  }

  /* ------------------------------------------------------------------ */
  /* streaming chat                                                     */
  /* ------------------------------------------------------------------ */

  function parseSSEChunk(buffer) {
    const events = [];
    let index;
    while ((index = buffer.indexOf('\n\n')) >= 0) {
      const raw = buffer.slice(0, index);
      buffer = buffer.slice(index + 2);
      let event = 'message';
      let data = '';
      for (const line of raw.split('\n')) {
        if (line.startsWith('event:')) event = line.slice(6).trim();
        else if (line.startsWith('data:')) data += line.slice(5).trim();
      }
      if (data) {
        try { events.push({ event, data: JSON.parse(data) }); } catch (_) { /* skip */ }
      }
    }
    return { events, rest: buffer };
  }

  async function streamChatRequest(payload, onToken) {
    const controller = new AbortController();
    autoFix.controller = controller;
    const response = await fetch(apiBase + '/api/chat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(Object.assign({ autoFix: true }, payload)),
      signal: controller.signal,
    });
    if (!response.ok) {
      const data = await response.json().catch(() => ({}));
      if (data.coins != null) updateCoins(data.coins);
      const err = new Error(data.error || 'Server error ' + response.status);
      err.needAuth = !!data.needAuth;
      err.needCoins = !!data.needCoins;
      throw err;
    }
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    let content = '';
    let finished = false;
    while (!finished) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const parsed = parseSSEChunk(buffer);
      buffer = parsed.rest;
      for (const item of parsed.events) {
        if (item.event === 'token') {
          const piece = typeof item.data === 'string' ? item.data : item.data.text;
          if (piece) {
            content += piece;
            if (onToken) onToken(content, piece);
          }
        } else if (item.event === 'meta') {
          if (item.data && item.data.coins != null) updateCoins(item.data.coins);
        } else if (item.event === 'coins') {
          if (item.data && item.data.coins != null) updateCoins(item.data.coins);
        } else if (item.event === 'error') {
          throw new Error((item.data && item.data.message) || 'Gemini error');
        } else if (item.event === 'done') {
          finished = true;
        }
      }
    }
    return content;
  }

  async function sendMessage() {
    if (autoFix.busy) { toast('Auto-fix chal raha hai — thoda wait karo.', ''); return; }
    if (state.streaming) { stopStreaming(); return; }
    const text = els.prompt.value.trim();
    if (!text) return;
    if (!state.settings || !state.settings.configured) {
      toast('Pehle Google AI Studio API key add karein.', 'err');
      openSettings();
      return;
    }
    if (!state.account) {
      toast('AI chat ke liye free account banao — 20 coins milenge.', 'err');
      try { window.open('/login', '_blank', 'noopener'); } catch (_) { /* popup blocked */ }
      return;
    }
    if (!isPremiumUser() && state.mode === 'build') {
      toast('Build / Agent mode premium plan me hai.', 'err');
      try { window.open('/#pricing', '_blank', 'noopener'); } catch (_) { /* popup blocked */ }
      return;
    }
    const selectedModel = state.models.find((m) => m.id === state.model);
    if (modelIsLocked(selectedModel)) {
      toast('Ye model ' + modelLockLabel(selectedModel) + ' plan me hai — upgrade karo.', 'err');
      state.model = bestModelId();
      save(LS.model, state.model);
      applyPlanUi();
      try { window.open('/#pricing', '_blank', 'noopener'); } catch (_) { /* popup blocked */ }
      return;
    }
    const needCoins = state.mode === 'build'
      ? Number(state.account.buildCost || 2)
      : Number(state.account.chatCost || 1);
    if (Number(state.account.coins || 0) < needCoins) {
      toast('Coins khatam — plan renew karke coins add karo.', 'err');
      try { window.open('/#pricing', '_blank', 'noopener'); } catch (_) { /* popup blocked */ }
      return;
    }

    resetAutoFix();
    const freshProject = wantsFreshProject(text);
    if (freshProject) {
      clearFilesOnly();
      state.messages = [];
      persistChat();
      renderChat();
      toast('🆕 Purana project hata diya — naya ban raha hai…', '');
    }

    const history = freshProject
      ? []
      : state.messages.filter((m) => !m.error).slice(-16).map((m) => ({ role: m.role, content: m.content }));
    state.messages.push({ role: 'user', content: text });
    persistChat();
    renderChat();
    els.prompt.value = '';
    autosize();

    const assistant = { role: 'assistant', content: '', files: [] };
    state.messages.push(assistant);
    const node = messageNode(assistant, state.messages.length - 1);
    els.messages.appendChild(node);
    const bubble = node.querySelector('.bubble');
    bubble.innerHTML = '<span class="typing"><i></i><i></i><i></i></span>';
    scrollChat();

    const startedAt = Date.now();
    const ticker = setInterval(() => {
      if (assistant.content || !state.streaming) return;
      const secs = Math.max(1, Math.round((Date.now() - startedAt) / 1000));
      bubble.innerHTML = '<span class="typing"><i></i><i></i><i></i></span> <span class="wait">' + secs + 's</span>'
        + (secs >= 12 ? '<div class="wait-hint">Model slow lag raha hai. Top bar se <b>Gemini 3.5 Flash-Lite</b> select karo.</div>' : '');
      scrollChat();
    }, 1000);

    const files = freshProject
      ? []
      : (state.attachActive && state.activePath && state.files[state.activePath] != null
        ? [{ path: state.activePath, content: state.files[state.activePath] }]
        : Object.keys(state.files).slice(0, 12).map((path) => ({ path, content: state.files[path] })));

    state.streaming = true;
    state.controller = new AbortController();
    els.sendBtn.classList.add('stop');
    els.sendIcon.textContent = '■';
    let buffer = '';
    let raf = 0;
    let aborted = false;

    const paint = () => {
      raf = 0;
      if (!state.streaming) return;
      bubble.innerHTML = mdToHtml(assistant.content) + '<span class="cursor"></span>';
      scrollChat();
    };

    try {
      const response = await fetch(apiBase + '/api/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ message: text, model: state.model, mode: state.mode, history, files }),
        signal: state.controller.signal,
      });
      if (!response.ok) {
        const data = await response.json().catch(() => ({}));
        if (data.coins != null) updateCoins(data.coins);
        const err = new Error(data.error || 'Server error ' + response.status);
        err.needAuth = !!data.needAuth;
        err.needCoins = !!data.needCoins;
        err.needPremium = !!data.needPremium;
        throw err;
      }
      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let finished = false;
      while (!finished) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const parsed = parseSSEChunk(buffer);
        buffer = parsed.rest;
        for (const item of parsed.events) {
          if (item.event === 'token' && item.data) {
            const piece = typeof item.data === 'string' ? item.data : item.data.text;
            if (piece) {
              assistant.content += piece;
              if (!raf) raf = requestAnimationFrame(paint);
            }
          } else if (item.event === 'meta') {
            if (item.data && item.data.coins != null) updateCoins(item.data.coins);
          } else if (item.event === 'coins') {
            if (item.data && item.data.coins != null) updateCoins(item.data.coins);
          } else if (item.event === 'error') {
            assistant.error = true;
            assistant.content += (assistant.content ? '\n\n' : '') + '⚠ ' + (item.data.message || 'Unknown error');
            finished = true;
          } else if (item.event === 'done') {
            finished = true;
          }
        }
      }
    } catch (err) {
      if (err.name === 'AbortError') {
        aborted = true;
        assistant.content += '\n\n_(stopped)_';
      } else {
        assistant.error = true;
        assistant.content += (assistant.content ? '\n\n' : '') + '⚠ ' + err.message;
        if (err.needAuth) toast('Login karo — 20 free coins milenge.', 'err');
        if (err.needCoins) toast('Coins khatam — plan renew karo.', 'err');
        if (err.needPremium) {
          toast('Premium plan chahiye — 7 models + Build/Agent unlock karo.', 'err');
          try { window.open('/#pricing', '_blank', 'noopener'); } catch (_) { /* popup blocked */ }
        }
      }
    } finally {
      clearInterval(ticker);
      if (raf) cancelAnimationFrame(raf);
      state.streaming = false;
      state.controller = null;
      els.sendBtn.classList.remove('stop');
      els.sendIcon.textContent = '➤';
      const found = aborted ? [] : extractFiles(assistant.content);
      if (found.length) {
        assistant.files = found;
        if (freshProject) {
          replaceFiles(found);
        } else {
          applyFiles(found);
        }
      }
      bubble.innerHTML = mdToHtml(assistant.content);
      if (assistant.files.length) {
        const actions = document.createElement('div');
        actions.className = 'msg-actions';
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.textContent = '＋ Add ' + assistant.files.length + ' file' + (assistant.files.length > 1 ? 's' : '') + ' again';
        btn.addEventListener('click', () => applyFiles(assistant.files));
        actions.appendChild(btn);
        bubble.appendChild(actions);
      }
      if (!assistant.content) { state.messages.pop(); bubble.closest('.msg')?.remove(); }
      persistChat();
      scrollChat();
      els.prompt.focus();
    }
  }

  function stopStreaming() {
    if (state.controller) state.controller.abort();
  }

  function autosize() {
    els.prompt.style.height = 'auto';
    els.prompt.style.height = Math.min(180, els.prompt.scrollHeight) + 'px';
  }

  /* ------------------------------------------------------------------ */
  /* actions                                                            */
  /* ------------------------------------------------------------------ */

  async function copyText(text) {
    try {
      await navigator.clipboard.writeText(text);
      toast('Copy ho gaya.', 'ok');
    } catch (_) {
      const area = document.createElement('textarea');
      area.value = text;
      document.body.appendChild(area);
      area.select();
      document.execCommand('copy');
      area.remove();
      toast('Copy ho gaya.', 'ok');
    }
  }

  async function downloadZip() {
    const files = Object.keys(state.files).map((path) => ({ path, content: state.files[path] }));
    if (!files.length) return toast('Project khali hai.', 'err');
    try {
      toast('ZIP ban rahi hai…');
      const res = await fetch(apiBase + '/api/download', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ files, name: 'rehanvip-project' }),
      });
      if (!res.ok) throw new Error('ZIP failed');
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = 'rehanvip-project.zip';
      document.body.appendChild(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 4000);
      toast('ZIP download ho gayi.', 'ok');
    } catch (err) { toast(err.message, 'err'); }
  }

  function newChat() {
    if (state.messages.length && !confirm('Naya chat shuru karein? Purani chat hat jayegi.')) return;
    state.messages = [];
    persistChat();
    renderChat();
    setMobileTab('chat');
    els.prompt.focus();
  }

  function clearFilesOnly() {
    state.files = {};
    state.activePath = null;
    state.previewPath = null;
    state.previewDoc = '';
    state.previewToken += 1;
    resetAutoFix();
    persistFiles();
    renderFileList();
    renderFileCards();
    populatePreviewPages(null);
    els.editor.value = '';
    els.activePath.textContent = 'No file';
    els.saveState.textContent = '';
    updateGutter();
    updateEditorFoot();
    buildPreview();
  }

  function doClearProject() {
    clearFilesOnly();
    state.messages = [];
    persistChat();
    renderChat();
    setMobileTab('chat');
    els.prompt.focus();
    toast('🆕 Sab clear — ab naya project banao.', 'ok');
  }

  function bindNewProjectButton(btn) {
    if (!btn) return;
    let armed = 0;
    let timer = 0;
    btn.addEventListener('click', () => {
      if (!Object.keys(state.files).length && !state.messages.length && !state.previewDoc) {
        toast('Pehle se sab khali hai — seedha naya project maango.', '');
        return;
      }
      const now = Date.now();
      if (now - armed < 4000) {
        clearTimeout(timer);
        armed = 0;
        btn.classList.remove('armed');
        doClearProject();
        return;
      }
      armed = now;
      btn.classList.add('armed');
      toast('Dobara dabao — purani files + chat hat jayengi.', '');
      clearTimeout(timer);
      timer = setTimeout(() => {
        armed = 0;
        btn.classList.remove('armed');
      }, 4000);
    });
  }

  function newFile() {
    const path = prompt('File path (e.g. src/app.js):');
    const clean = cleanPath(path);
    if (!clean) return;
    if (state.files[clean] != null) { openFile(clean); return; }
    state.files[clean] = '';
    persistFiles();
    renderFileList();
    renderFileCards();
    openFile(clean);
    setView('code');
  }

  /* ------------------------------------------------------------------ */
  /* events                                                             */
  /* ------------------------------------------------------------------ */

  function bindEvents() {
    els.composer.addEventListener('submit', (e) => { e.preventDefault(); sendMessage(); });
    els.prompt.addEventListener('input', autosize);
    els.prompt.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); sendMessage(); }
    });

    els.messages.addEventListener('click', (e) => {
      const copy = e.target.closest('[data-copy]');
      if (copy) { copyText(decodeURIComponent(copy.dataset.copy)); return; }
      const suggestion = e.target.closest('.suggestion');
      if (suggestion) { els.prompt.value = suggestion.dataset.prompt || ''; autosize(); els.prompt.focus(); }
    });

    els.modelSelect.addEventListener('change', async () => {
      const chosen = state.models.find((m) => m.id === els.modelSelect.value);
      if (modelIsLocked(chosen)) {
        els.modelSelect.value = state.model;
        toast('Ye model ' + modelLockLabel(chosen) + ' plan me hai — upgrade karo.', 'err');
        try { window.open('/#pricing', '_blank', 'noopener'); } catch (_) { /* popup blocked */ }
        return;
      }
      state.model = els.modelSelect.value;
      save(LS.model, state.model);
      try {
        state.settings = await api('/api/settings', { method: 'PUT', body: { model: state.model } });
        toast('Model: ' + els.modelSelect.options[els.modelSelect.selectedIndex].text, 'ok');
      } catch (err) { toast(err.message, 'err'); }
    });

    document.querySelectorAll('.mode-toggle button').forEach((btn) => btn.addEventListener('click', () => {
      if (btn.dataset.mode === 'build' && !isPremiumUser()) {
        toast('Build / Agent mode premium plan me hai.', 'err');
        try { window.open('/#pricing', '_blank', 'noopener'); } catch (_) { /* popup blocked */ }
        return;
      }
      state.mode = btn.dataset.mode;
      save(LS.mode, state.mode);
      document.querySelectorAll('.mode-toggle button').forEach((b) => b.classList.toggle('active', b === btn));
      $('chatSub').textContent = state.mode === 'build'
        ? 'Build / Agent mode: poora project files generate hoga.'
        : 'Poochho kuch bhi — code likho, fix karo, samjho.';
    }));

    els.keyBtn.addEventListener('click', openSettings);
    $('closeSettings').addEventListener('click', closeSettings);
    els.settingsModal.addEventListener('click', (e) => { if (e.target === els.settingsModal) closeSettings(); });
    $('saveSettingsBtn').addEventListener('click', saveSettings);
    $('testKeyBtn').addEventListener('click', testConnection);
    $('clearKeyBtn').addEventListener('click', clearKey);

    $('newChatBtn').addEventListener('click', newChat);
    $('downloadBtn').addEventListener('click', downloadZip);
    $('uploadBtn').addEventListener('click', () => els.uploadInput.click());
    els.uploadInput.addEventListener('change', () => uploadProject(els.uploadInput.files));
    $('checkBtn').addEventListener('click', () => runCodeCheck());
    $('deployBtn').addEventListener('click', openDeploy);
    $('closeDeploy').addEventListener('click', closeDeploy);
    els.deployModal.addEventListener('click', (e) => { if (e.target === els.deployModal) closeDeploy(); });
    document.querySelectorAll('.deploy-tabs button').forEach((btn) => {
      btn.addEventListener('click', () => setDeployProvider(btn.dataset.provider));
    });
    els.verifyDeployBtn.addEventListener('click', verifyDeploy);
    els.deployNowBtn.addEventListener('click', runDeploy);
    els.deployRemember.addEventListener('change', () => {
      if (!els.deployRemember.checked) saveDeployCache(deployProvider, { token: '' });
    });

    ['dragenter', 'dragover'].forEach((type) => {
      els.workspace.addEventListener(type, (e) => {
        if (!e.dataTransfer || !Array.from(e.dataTransfer.types || []).includes('Files')) return;
        e.preventDefault();
        els.workspace.classList.add('upload-drag');
      });
    });
    ['dragleave', 'drop'].forEach((type) => {
      els.workspace.addEventListener(type, (e) => {
        e.preventDefault();
        els.workspace.classList.remove('upload-drag');
      });
    });
    els.workspace.addEventListener('drop', (e) => {
      if (e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files.length) uploadProject(e.dataTransfer.files);
    });

    els.openPreviewBtn.addEventListener('click', openPreviewTab);
    els.previewPageSelect.addEventListener('change', () => {
      state.previewPath = els.previewPageSelect.value;
      buildPreview(state.previewPath);
    });
    els.retryPreviewBtn.addEventListener('click', () => {
      if (autoFix.controller) autoFix.controller.abort();
      autoFix.busy = false;
      showFixing(false);
      resetAutoFix();
      buildPreview(state.previewPath);
    });
    $('dismissPreviewErrorBtn').addEventListener('click', () => els.previewError.classList.add('hidden'));
    $('cancelAutoFixBtn').addEventListener('click', () => {
      if (autoFix.controller) autoFix.controller.abort();
      autoFix.busy = false;
      showFixing(false);
      toast('Auto-fix cancel ho gaya.', '');
    });
    els.autoFixToggle.addEventListener('change', () => {
      state.autoFixEnabled = els.autoFixToggle.checked;
      save(LS.autoFix, state.autoFixEnabled ? '1' : '0');
      if (!state.autoFixEnabled) {
        if (autoFix.controller) autoFix.controller.abort();
        autoFix.busy = false;
        showFixing(false);
      }
      toast(state.autoFixEnabled ? 'Auto-fix ON — errors khud fix honge.' : 'Auto-fix OFF.', 'ok');
    });
    $('newFileBtn').addEventListener('click', newFile);
    $('copyFileBtn').addEventListener('click', () => {
      if (state.activePath) copyText(state.files[state.activePath] || '');
    });
    $('saveFileBtn').addEventListener('click', () => { persistFiles(); els.saveState.textContent = 'saved locally'; toast('File save ho gayi.', 'ok'); });
    $('attachBtn').addEventListener('click', () => {
      if (!state.activePath) return toast('Pehle koi file kholo.', 'err');
      state.attachActive = !state.attachActive;
      els.contextChip.classList.toggle('hidden', !state.attachActive);
      if (state.attachActive) els.contextChip.textContent = 'context: ' + state.activePath;
      toast(state.attachActive ? 'Sirf active file bhejenge.' : 'Poora project context bhejenge.', 'ok');
    });
    bindNewProjectButton($('newProjectBtn'));
    bindNewProjectButton($('clearProjectBtn'));

    els.editor.addEventListener('input', () => {
      if (!state.activePath) return;
      state.files[state.activePath] = els.editor.value;
      els.saveState.textContent = 'unsaved…';
      updateGutter(); updateEditorFoot(); persistFiles(); refreshPreview();
    });
    els.editor.addEventListener('scroll', () => { els.gutter.scrollTop = els.editor.scrollTop; });
    els.editor.addEventListener('keydown', (e) => {
      if (e.key === 'Tab') {
        e.preventDefault();
        const start = els.editor.selectionStart, end = els.editor.selectionEnd;
        els.editor.value = els.editor.value.slice(0, start) + '  ' + els.editor.value.slice(end);
        els.editor.selectionStart = els.editor.selectionEnd = start + 2;
        els.editor.dispatchEvent(new Event('input'));
      }
    });

    document.querySelectorAll('.ws-tabs button').forEach((b) => b.addEventListener('click', () => setView(b.dataset.view)));
    document.querySelectorAll('.mobile-nav button').forEach((b) => b.addEventListener('click', () => {
      const go = b.dataset.go;
      if (go === 'chat') setMobileTab('chat');
      else { setMobileTab('work'); setView(go); }
    }));

    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') { closeSettings(); closeDeploy(); }
      if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') { e.preventDefault(); sendMessage(); }
    });
  }

  /* ------------------------------------------------------------------ */
  /* boot                                                               */
  /* ------------------------------------------------------------------ */

  async function boot() {
    state.files = loadJSON(LS.files, {}) || {};
    state.activePath = localStorage.getItem(LS.active) || Object.keys(state.files)[0] || null;
    state.messages = loadJSON(LS.chat, []) || [];

    // Older builds stored file names on messages; the project store owns content now.
    state.messages = state.messages.map((m) => ({ role: m.role, content: m.content, error: !!m.error }));

    // Recover project files from a previous build answer when no HTML page exists yet.
    const hasHtml = Object.keys(state.files).some((p) => /\.html?$/i.test(p));
    if (!hasHtml) {
      for (let i = state.messages.length - 1; i >= 0; i -= 1) {
        const msg = state.messages[i];
        if (msg.role !== 'assistant' || msg.error) continue;
        const recovered = extractFiles(msg.content);
        if (!recovered.length) continue;
        let added = 0;
        recovered.forEach((file) => {
          if (file.path in state.files) return;
          state.files[file.path] = file.content;
          added += 1;
        });
        if (!added) continue;
        if (!state.activePath || !(state.activePath in state.files)) state.activePath = recovered[0].path;
        try { save(LS.files, JSON.stringify(state.files)); save(LS.active, state.activePath); } catch (_) { /* ignore */ }
        toast('Pichhle jawab se ' + added + ' file recover ho gayi.', 'ok');
        break;
      }
    }

    if (state.messages.length) {
      renderChat();
    } else {
      emptyChat();
    }
    if (state.activePath && state.files[state.activePath] != null) openFile(state.activePath);
    else { els.activePath.textContent = 'No file'; updateGutter(); updateEditorFoot(); }
    renderFileList(); renderFileCards();

    document.querySelectorAll('.mode-toggle button').forEach((b) => b.classList.toggle('active', b.dataset.mode === state.mode));
    document.body.dataset.tab = state.mobileTab;
    document.querySelectorAll('.mobile-nav button').forEach((b) => b.classList.toggle('active', b.dataset.go === state.mobileTab));

    bindEvents();
    autosize();

    try {
      const data = await api('/api/models');
      state.models = data.models || [];
      state.defaultModel = data.default || state.defaultModel;
      state.planRanks = data.planRanks || state.planRanks;
    } catch (err) {
      toast('Server offline? ' + err.message, 'err');
      state.models = [];
    }
    await refreshSettings();
    await initUserBox();
    applyPlanUi();
    els.modelSelect.value = state.model;

    if (state.settings && !state.settings.configured && !localStorage.getItem(LS.keySeen)) {
      openSettings();
    }
  }

  boot();
})();
