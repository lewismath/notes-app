/* Notes — a small Markdown notes app that syncs to a GitHub repository.
   Each note is one .md file. Everything is stored locally first, so it works offline,
   and changes are pushed/pulled through the GitHub REST API. */
(() => {
  'use strict';

  const LS_NOTES = 'notes.v1';
  const LS_SETTINGS = 'notes.settings.v1';
  const LS_META = 'notes.meta.v1';
  const SYNC_DELAY_MS = 4000;
  const SYNC_INTERVAL_MS = 2 * 60 * 1000;

  // ---------- Storage ----------
  const load = (key, fallback) => {
    try { const v = JSON.parse(localStorage.getItem(key)); return v ?? fallback; } catch { return fallback; }
  };
  const save = (key, value) => {
    try { localStorage.setItem(key, JSON.stringify(value)); } catch (e) { setStatus('Could not save locally: ' + e.message, true); }
  };

  // notes: { [path]: { path, content, created, updated, fm, sha, dirty, deleted } }
  // content is the note text without front matter; created/updated are ms timestamps; fm holds any other front matter lines.
  let notes = load(LS_NOTES, {});
  let settings = load(LS_SETTINGS, { owner: '', repo: '', branch: 'main', folder: '', token: '' });
  let meta = load(LS_META, { lastSync: null, repoKey: null });

  let persistTimer = null;
  const persist = () => {
    clearTimeout(persistTimer);
    persistTimer = setTimeout(() => save(LS_NOTES, notes), 250);
  };
  const persistNow = () => { clearTimeout(persistTimer); save(LS_NOTES, notes); };
  window.addEventListener('pagehide', persistNow);

  // ---------- UI state ----------
  let selected = null;     // path of the open note
  let mode = 'view';       // 'edit' | 'view'
  let filterTag = null;    // normalised tag
  let query = '';

  const $ = (id) => document.getElementById(id);
  const el = {
    noteList: $('noteList'), tagList: $('tagList'), search: $('search'), activeTag: $('activeTag'),
    empty: $('empty'), editor: $('editor'), title: $('title'), body: $('body'), preview: $('preview'),
    linked: $('linked'), meta: $('meta'), toolbar: $('toolbar'), editMode: $('editMode'), viewMode: $('viewMode'),
    syncStatus: $('syncStatus'), syncBtn: $('syncBtn'), settings: $('settings'), settingsForm: $('settingsForm'),
  };

  // ---------- Helpers ----------
  const titleOf = (path) => path.split('/').pop().replace(/\.md$/i, '');
  const dirOf = (path) => { const i = path.lastIndexOf('/'); return i >= 0 ? path.slice(0, i + 1) : ''; };
  const folderPrefix = () => { const f = (settings.folder || '').trim().replace(/^\/+|\/+$/g, ''); return f ? f + '/' : ''; };
  const cleanTitle = (t) => t.replace(/[\/\\:*?"<>|#\u0000-\u001f]/g, '-').replace(/\s+/g, ' ').trim().slice(0, 120);
  const normTag = (t) => t.toLowerCase().replace(/[\s_\-]+/g, '-');
  const liveNotes = () => Object.values(notes).filter((n) => !n.deleted);

  const uniquePath = (dir, title, except) => {
    let p = `${dir}${title}.md`, i = 2;
    const taken = (x) => x !== except && notes[x] && !notes[x].deleted;
    while (taken(p)) p = `${dir}${title} ${i++}.md`;
    return p;
  };

  // ---------- Dates ----------
  // Each file starts with front matter holding its dates, e.g.
  //   ---
  //   created: 2026-11-28T09:15:00+00:00
  //   updated: 2026-11-28T10:02:00+00:00
  //   ---
  const pad = (x) => String(x).padStart(2, '0');
  function isoLocal(ms) {
    const d = new Date(ms), off = -d.getTimezoneOffset(), a = Math.abs(off);
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`
      + `${off >= 0 ? '+' : '-'}${pad(Math.floor(a / 60))}:${pad(a % 60)}`;
  }
  const parseDate = (v) => Date.parse(/^\d{4}-\d\d-\d\d \d/.test(v) ? v.replace(' ', 'T') : v);

  function parseFile(text) {
    const none = { body: text, created: null, updated: null, fm: '' };
    const m = text.match(/^---\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/);
    if (!m) return none;
    const lines = m[1].split(/\r?\n/);
    if (!lines.every((l) => !l.trim() || /^[\w-]+\s*:/.test(l) || /^\s/.test(l))) return none; // not front matter
    let created = null, updated = null;
    const extra = [];
    for (const l of lines) {
      const kv = l.match(/^(created|updated)\s*:\s*['"]?(.+?)['"]?\s*$/i);
      const t = kv ? parseDate(kv[2]) : NaN;
      if (!isNaN(t)) { if (kv[1].toLowerCase() === 'created') created = t; else updated = t; }
      else if (l.trim()) extra.push(l);
    }
    return { body: text.slice(m[0].length), created, updated, fm: extra.join('\n') };
  }

  function serialize(n) {
    const created = n.created || n.updated || Date.now();
    return `---\ncreated: ${isoLocal(created)}\nupdated: ${isoLocal(n.updated || created)}\n${n.fm ? n.fm + '\n' : ''}---\n${n.content}`;
  }

  function applyFile(n, text) {
    const f = parseFile(text);
    n.content = f.body;
    n.fm = f.fm;
    n.created = f.created;
    n.updated = f.updated || f.created || n.updated || Date.now();
  }

  function fmtLong(ms) {
    const d = new Date(ms), now = new Date(), yest = new Date();
    yest.setDate(now.getDate() - 1);
    const time = d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    if (d.toDateString() === now.toDateString()) return `today ${time}`;
    if (d.toDateString() === yest.toDateString()) return `yesterday ${time}`;
    const date = d.toLocaleDateString([], d.getFullYear() === now.getFullYear() ? { day: 'numeric', month: 'short' } : { day: 'numeric', month: 'short', year: 'numeric' });
    return `${date}, ${time}`;
  }
  function fmtShort(ms) {
    const d = new Date(ms), now = new Date(), yest = new Date();
    yest.setDate(now.getDate() - 1);
    if (d.toDateString() === now.toDateString()) return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    if (d.toDateString() === yest.toDateString()) return 'Yesterday';
    return d.toLocaleDateString([], d.getFullYear() === now.getFullYear() ? { day: 'numeric', month: 'short' } : { day: 'numeric', month: 'short', year: 'numeric' });
  }

  const escapeHtml = (s) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  // ---------- Hashtags ----------
  // A tag is # followed by letters/numbers/_-/ and must contain at least one letter (so "#1" is not a tag).
  const TAG_RE = /(^|[^\p{L}\p{N}_&\/(\[#])#([\p{L}\p{N}_\-\/]*[\p{L}_][\p{L}\p{N}_\-\/]*)/gu;

  function stripCode(md) {
    let fence = null;
    return md.split('\n').filter((line) => {
      const f = line.match(/^\s*(```|~~~)/);
      if (f) { if (!fence) fence = f[1]; else if (f[1] === fence) fence = null; return false; }
      return !fence;
    }).join('\n').replace(/`[^`\n]*`/g, '').replace(/https?:\/\/\S+/g, '');
  }

  const tagCache = new Map(); // content -> tags
  function tagsOf(content) {
    if (tagCache.has(content)) return tagCache.get(content);
    const out = new Map();
    for (const m of stripCode(content).matchAll(TAG_RE)) {
      const raw = m[2].replace(/[\/\-]+$/, '');
      if (raw) { const k = normTag(raw); if (!out.has(k)) out.set(k, raw); }
    }
    if (tagCache.size > 500) tagCache.clear();
    tagCache.set(content, out);
    return out;
  }

  function allTags() {
    const counts = new Map();
    for (const n of liveNotes()) for (const [k, raw] of tagsOf(n.content)) {
      const c = counts.get(k) || { raw, count: 0 };
      c.count++; counts.set(k, c);
    }
    return [...counts.entries()].sort((a, b) => b[1].count - a[1].count || a[0].localeCompare(b[0]));
  }

  // A note "matches" a tag if it contains the tag, or if the note's title is the tag (e.g. #Shopping-List ↔ "Shopping List").
  const noteMatchesTag = (n, tag) => tagsOf(n.content).has(tag) || normTag(titleOf(n.path)) === tag;

  // ---------- Sidebar ----------
  function snippet(content, title) {
    const t = title.toLowerCase();
    const line = content.split('\n').map((l) => l.trim())
      .find((l) => l && !/^(```|~~~|---)/.test(l) && l.replace(/^#+\s+/, '').toLowerCase() !== t) || '';
    return line.replace(/^#+\s+/, '').replace(/^[-*+]\s+(\[[ xX]\]\s+)?/, '').replace(/[*_`>]/g, '').slice(0, 120);
  }

  function renderList() {
    const q = query.toLowerCase();
    let list = liveNotes();
    if (filterTag) list = list.filter((n) => noteMatchesTag(n, filterTag));
    if (q) list = list.filter((n) => titleOf(n.path).toLowerCase().includes(q) || n.content.toLowerCase().includes(q));
    list.sort((a, b) => {
      // When filtering by tag, put the note named after that tag first.
      if (filterTag) {
        const ah = normTag(titleOf(a.path)) === filterTag, bh = normTag(titleOf(b.path)) === filterTag;
        if (ah !== bh) return ah ? -1 : 1;
      }
      return (b.updated || 0) - (a.updated || 0) || titleOf(a.path).localeCompare(titleOf(b.path));
    });

    el.noteList.innerHTML = '';
    if (!list.length) {
      const li = document.createElement('li');
      li.className = 'none';
      li.textContent = Object.keys(notes).length ? 'No matching notes' : 'No notes yet. Tap + to create one.';
      el.noteList.append(li);
    }
    for (const n of list) {
      const li = document.createElement('li');
      if (n.path === selected) li.className = 'selected';
      li.innerHTML = `<div class="n-title">${escapeHtml(titleOf(n.path))}${n.dirty ? '<span class="n-dot" title="Not yet synced"></span>' : ''}</div>`
        + `<div class="n-snippet"><span class="n-date">${n.updated ? fmtShort(n.updated) : ''}</span>${escapeHtml(snippet(n.content, titleOf(n.path)))}</div>`;
      li.addEventListener('click', () => openNote(n.path));
      el.noteList.append(li);
    }

    // Tag chips
    el.tagList.innerHTML = '';
    for (const [k, { raw, count }] of allTags()) {
      const b = document.createElement('button');
      b.className = 'chip' + (k === filterTag ? ' active' : '');
      b.innerHTML = `#${escapeHtml(raw)}<span class="count">${count}</span>`;
      b.addEventListener('click', () => setFilterTag(k === filterTag ? null : k));
      el.tagList.append(b);
    }

    // Active tag banner
    if (filterTag) {
      const raw = allTags().find(([k]) => k === filterTag)?.[1].raw || filterTag;
      el.activeTag.hidden = false;
      el.activeTag.innerHTML = `<span>Notes tagged <b>#${escapeHtml(raw)}</b></span><button aria-label="Clear tag filter">✕ Clear</button>`;
      el.activeTag.querySelector('button').onclick = () => setFilterTag(null);
    } else {
      el.activeTag.hidden = true;
    }
  }

  function setFilterTag(tag) {
    filterTag = tag;
    renderList();
    if (tag) document.body.classList.remove('show-note'); // on phones, jump back to the list
  }

  // ---------- Markdown rendering ----------
  marked.setOptions({ gfm: true, breaks: true });

  function linkifyTags(root) {
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
      acceptNode: (node) => node.parentElement.closest('code, pre, a') ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT,
    });
    const nodes = [];
    while (walker.nextNode()) if (walker.currentNode.nodeValue.includes('#')) nodes.push(walker.currentNode);
    for (const node of nodes) {
      const text = node.nodeValue;
      const frag = document.createDocumentFragment();
      let last = 0;
      for (const m of text.matchAll(TAG_RE)) {
        const raw = m[2].replace(/[\/\-]+$/, '');
        if (!raw) continue;
        const start = m.index + m[1].length;
        frag.append(text.slice(last, start));
        const a = document.createElement('a');
        a.href = '#';
        a.className = 'tag';
        a.dataset.tag = normTag(raw);
        a.textContent = '#' + raw;
        frag.append(a);
        last = start + 1 + raw.length;
      }
      if (last === 0) continue;
      frag.append(text.slice(last));
      node.replaceWith(frag);
    }
  }

  // Index of each task-list checkbox line in the source, in document order (skipping code blocks).
  const TASK_LINE_RE = /^((?:\s*>)*\s*(?:[-*+]|\d+[.)])\s+)\[([ xX])\]/;
  function taskLines(md) {
    const lines = md.split('\n'), out = [];
    let fence = null;
    lines.forEach((line, i) => {
      const f = line.match(/^\s*(```|~~~)/);
      if (f) { if (!fence) fence = f[1]; else if (f[1] === fence) fence = null; return; }
      if (!fence && TASK_LINE_RE.test(line)) out.push(i);
    });
    return out;
  }

  function toggleTask(index, checked) {
    const n = notes[selected];
    if (!n) return;
    const lines = n.content.split('\n');
    const li = taskLines(n.content)[index];
    if (li === undefined) return;
    lines[li] = lines[li].replace(TASK_LINE_RE, (_, pre) => `${pre}[${checked ? 'x' : ' '}]`);
    updateContent(lines.join('\n'));
    el.body.value = n.content;
  }

  function renderPreview() {
    const n = notes[selected];
    if (!n) return;
    const html = DOMPurify.sanitize(marked.parse(n.content || ''), { ADD_ATTR: ['target'] });
    el.preview.innerHTML = html || '<p style="color:var(--muted)">Empty note. Switch to Edit to start writing.</p>';
    linkifyTags(el.preview);

    el.preview.querySelectorAll('input[type=checkbox]').forEach((cb, i) => {
      cb.disabled = false;
      const li = cb.closest('li');
      if (li) { li.classList.add('task'); li.classList.toggle('done', cb.checked); }
      cb.addEventListener('change', () => { li?.classList.toggle('done', cb.checked); toggleTask(i, cb.checked); });
    });
    el.preview.querySelectorAll('a[href]').forEach((a) => {
      if (/^https?:/i.test(a.getAttribute('href'))) { a.target = '_blank'; a.rel = 'noopener'; }
    });
    renderLinked();
  }

  // Notes connected to this one through hashtags.
  function renderLinked() {
    const n = notes[selected];
    if (!n) return;
    const myTitleTag = normTag(titleOf(n.path));
    const myTags = tagsOf(n.content);
    const linked = [];
    for (const o of liveNotes()) {
      if (o.path === n.path) continue;
      const reasons = [];
      const oTitleTag = normTag(titleOf(o.path));
      if (myTags.has(oTitleTag)) reasons.push('linked from here');
      if (tagsOf(o.content).has(myTitleTag)) reasons.push('links here');
      const shared = [...tagsOf(o.content).keys()].filter((t) => myTags.has(t) && t !== oTitleTag);
      if (shared.length) reasons.push(shared.map((t) => '#' + myTags.get(t)).join(' '));
      if (reasons.length) linked.push({ o, reasons });
    }
    if (!linked.length) { el.linked.hidden = true; return; }
    el.linked.hidden = false;
    el.linked.innerHTML = '<h4>Linked notes</h4>';
    for (const { o, reasons } of linked.slice(0, 50)) {
      const a = document.createElement('a');
      a.href = '#';
      a.innerHTML = `${escapeHtml(titleOf(o.path))} <span class="via">${escapeHtml(reasons.join(' · '))}</span>`;
      a.addEventListener('click', (e) => { e.preventDefault(); openNote(o.path); });
      el.linked.append(a);
    }
  }

  el.preview.addEventListener('click', (e) => {
    const a = e.target.closest('a.tag');
    if (a) { e.preventDefault(); setFilterTag(a.dataset.tag); }
  });

  // ---------- Editor ----------
  function setMode(m) {
    mode = m;
    el.editMode.classList.toggle('on', m === 'edit');
    el.viewMode.classList.toggle('on', m === 'view');
    el.body.hidden = m !== 'edit';
    el.toolbar.hidden = m !== 'edit';
    el.preview.hidden = m !== 'view';
    if (m === 'view') renderPreview(); else el.linked.hidden = true;
  }

  function renderMeta() {
    const n = notes[selected];
    if (!n) return;
    const parts = [];
    if (n.created) parts.push(`Created ${fmtLong(n.created)}`);
    if (n.updated && (!n.created || n.updated - n.created >= 60000)) parts.push(`Edited ${fmtLong(n.updated)}`);
    el.meta.textContent = parts.join('  ·  ');
  }

  function openNote(path, opts = {}) {
    const n = notes[path];
    if (!n) return;
    commitTitle();
    selected = path;
    el.empty.hidden = true;
    el.editor.hidden = false;
    el.title.value = titleOf(path);
    el.body.value = n.content;
    renderMeta();
    setMode(opts.mode || (n.content.trim() ? 'view' : 'edit'));
    document.body.classList.add('show-note');
    renderList();
    if (opts.focusTitle) { el.title.focus(); el.title.select(); }
  }

  function closeNote() {
    commitTitle();
    selected = null;
    el.editor.hidden = true;
    el.empty.hidden = false;
    document.body.classList.remove('show-note');
    renderList();
  }

  function updateContent(content) {
    const n = notes[selected];
    if (!n || n.content === content) return;
    n.content = content;
    n.dirty = true;
    n.updated = Date.now();
    persist();
    renderMeta();
    renderList();
    scheduleSync();
  }

  function newNote() {
    const path = uniquePath(folderPrefix(), 'Untitled');
    const content = filterTag ? `\n\n#${allTags().find(([k]) => k === filterTag)?.[1].raw || filterTag}` : '';
    const now = Date.now();
    notes[path] = { path, content, created: now, updated: now, fm: '', sha: notes[path]?.sha ?? null, dirty: true, deleted: false };
    persist();
    query = ''; el.search.value = '';
    openNote(path, { mode: 'edit', focusTitle: true });
    scheduleSync();
  }

  // Renaming a note = moving its file.
  function commitTitle() {
    const n = notes[selected];
    if (!n) return;
    const wanted = cleanTitle(el.title.value);
    if (!wanted || wanted === titleOf(n.path)) { el.title.value = titleOf(n.path); return; }
    const newPath = uniquePath(dirOf(n.path), wanted, n.path);
    notes[newPath] = { path: newPath, content: n.content, created: n.created, updated: n.updated, fm: n.fm, sha: notes[newPath]?.sha ?? null, dirty: true, deleted: false };
    if (n.sha) { n.deleted = true; n.dirty = true; } else delete notes[n.path];
    selected = newPath;
    el.title.value = titleOf(newPath);
    persist();
    renderList();
    scheduleSync();
  }

  function deleteNote() {
    const n = notes[selected];
    if (!n || !confirm(`Delete “${titleOf(n.path)}”?`)) return;
    if (n.sha) { n.deleted = true; n.dirty = true; } else delete notes[n.path];
    persist();
    closeNote();
    scheduleSync();
  }

  // Insert/replace text in the textarea while keeping undo history where the browser supports it.
  function replaceRange(start, end, text, selStart, selEnd) {
    const ta = el.body;
    const before = ta.value;
    const expected = before.slice(0, start) + text + before.slice(end);
    ta.focus();
    ta.setSelectionRange(start, end);
    // execCommand keeps the browser's undo history working; check it really did what we asked,
    // because Safari treats some edits (like deleting a range) differently.
    try { document.execCommand(text ? 'insertText' : 'delete', false, text); } catch { /* fall through */ }
    if (ta.value !== expected) ta.value = expected;
    updateContent(ta.value);
    const a = selStart ?? start + text.length;
    ta.setSelectionRange(a, selEnd ?? a);
  }

  function lineBounds(pos) {
    const v = el.body.value;
    const start = v.lastIndexOf('\n', pos - 1) + 1;
    let end = v.indexOf('\n', pos); if (end < 0) end = v.length;
    return [start, end];
  }

  function applyToolbar(kind) {
    const ta = el.body;
    const { selectionStart: s, selectionEnd: e, value: v } = ta;
    if (kind === 'bold' || kind === 'italic') {
      const mark = kind === 'bold' ? '**' : '*';
      const inner = v.slice(s, e) || (kind === 'bold' ? 'bold' : 'italic');
      replaceRange(s, e, mark + inner + mark, s + mark.length, s + mark.length + inner.length);
      return;
    }
    if (kind === 'tag') { replaceRange(s, e, '#', s + 1); return; }
    const [ls, le] = lineBounds(s);
    const line = v.slice(ls, le);
    const prefixes = { task: '- [ ] ', list: '- ', heading: '# ' };
    const p = prefixes[kind];
    let next;
    if (kind === 'heading') {
      next = /^#{1,5}\s/.test(line) ? line.replace(/^(#+)\s/, '$1# ') : /^#{6}\s/.test(line) ? line.replace(/^#+\s/, '') : p + line;
    } else if (kind === 'task') {
      next = /^\s*[-*+]\s+\[[ xX]\]\s/.test(line) ? line.replace(/^(\s*)[-*+]\s+\[[ xX]\]\s/, '$1')
        : /^\s*[-*+]\s/.test(line) ? line.replace(/^(\s*[-*+]\s)/, '$1[ ] ') : p + line;
    } else {
      next = /^\s*[-*+]\s/.test(line) ? line.replace(/^(\s*)[-*+]\s+(\[[ xX]\]\s+)?/, '$1') : p + line;
    }
    const caret = ls + next.length - (line.length - (s - ls));
    replaceRange(ls, le, next, Math.max(ls, caret));
  }

  // Pressing Enter on a list or checkbox line continues it; Enter on an empty item ends the list.
  function handleEnter() {
    const ta = el.body;
    if (ta.selectionStart !== ta.selectionEnd) return false;
    const pos = ta.selectionStart;
    const [ls, le] = lineBounds(pos);
    const before = ta.value.slice(ls, pos);
    const m = before.match(/^(\s*)([-*+]|(\d+)([.)]))(\s+)(\[[ xX]\]\s+)?/);
    if (!m) return false;
    if (before.trim() === m[0].trim() && ta.value.slice(pos, le).trim() === '') {
      replaceRange(ls, le, '', ls); // empty item: remove the marker and end the list
      return true;
    }
    const marker = m[3] ? `${Number(m[3]) + 1}${m[4]}` : m[2];
    const insert = `\n${m[1]}${marker}${m[5]}${m[6] ? '[ ] ' : ''}`;
    replaceRange(pos, pos, insert, pos + insert.length);
    return true;
  }
  el.body.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' || e.shiftKey || e.isComposing || e.keyCode === 229) return;
    if (handleEnter()) e.preventDefault();
  });
  // iPhone keyboards don't always send a usable Enter key event (e.g. while predictive text is active),
  // so also catch the new-line input itself.
  el.body.addEventListener('beforeinput', (e) => {
    if ((e.inputType === 'insertLineBreak' || e.inputType === 'insertParagraph') && handleEnter()) e.preventDefault();
  });

  el.body.addEventListener('input', () => updateContent(el.body.value));
  el.title.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); el.body.hidden ? el.title.blur() : el.body.focus(); } });
  el.title.addEventListener('blur', commitTitle);
  el.editMode.addEventListener('click', () => setMode('edit'));
  el.viewMode.addEventListener('click', () => setMode('view'));
  $('backBtn').addEventListener('click', closeNote);
  $('deleteBtn').addEventListener('click', deleteNote);
  $('newBtn').addEventListener('click', newNote);
  el.search.addEventListener('input', () => { query = el.search.value; renderList(); });
  el.toolbar.querySelectorAll('button').forEach((b) => {
    b.addEventListener('pointerdown', (e) => e.preventDefault()); // keep keyboard open on iPhone
    b.addEventListener('click', () => applyToolbar(b.dataset.insert));
  });
  document.addEventListener('keydown', (e) => {
    const mod = e.metaKey || e.ctrlKey;
    if (mod && e.key.toLowerCase() === 'e' && selected) { e.preventDefault(); setMode(mode === 'edit' ? 'view' : 'edit'); if (mode === 'edit') el.body.focus(); }
    if (mod && e.altKey && e.key.toLowerCase() === 'n') { e.preventDefault(); newNote(); }
  });

  // ---------- GitHub sync ----------
  const configured = () => settings.owner && settings.repo && settings.token;
  const repoKey = () => `${settings.owner}/${settings.repo}@${settings.branch || 'main'}:${folderPrefix()}`.toLowerCase();
  const encPath = (p) => p.split('/').map(encodeURIComponent).join('/');

  function b64encode(str) {
    const bytes = new TextEncoder().encode(str);
    let bin = '';
    for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    return btoa(bin);
  }
  function b64decode(b64) {
    const bin = atob(b64.replace(/\s/g, ''));
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return new TextDecoder().decode(bytes);
  }

  async function gh(method, url, body) {
    const res = await fetch('https://api.github.com' + url, {
      method,
      cache: 'no-store',
      headers: {
        Authorization: `Bearer ${settings.token}`,
        Accept: 'application/vnd.github+json',
        ...(body ? { 'Content-Type': 'application/json' } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    });
    if (!res.ok) {
      const err = new Error(`GitHub ${res.status}`);
      err.status = res.status;
      try { err.data = await res.json(); err.message += ': ' + (err.data.message || ''); } catch { /* ignore */ }
      throw err;
    }
    return res.status === 204 ? null : res.json();
  }

  const repoUrl = () => `/repos/${encodeURIComponent(settings.owner)}/${encodeURIComponent(settings.repo)}`;
  const branch = () => settings.branch || 'main';

  async function fetchRemoteTree() {
    try {
      const tree = await gh('GET', `${repoUrl()}/git/trees/${encodeURIComponent(branch())}?recursive=1`);
      const prefix = folderPrefix();
      const map = new Map();
      for (const t of tree.tree) {
        if (t.type === 'blob' && /\.md$/i.test(t.path) && t.path.startsWith(prefix)) map.set(t.path, t.sha);
      }
      return map;
    } catch (e) {
      if (e.status === 409) return new Map(); // empty repository
      if (e.status === 404) {
        await gh('GET', repoUrl()).catch((e2) => {
          throw new Error(e2.status === 404 || e2.status === 403
            ? `Can't find ${settings.owner}/${settings.repo}. Check the name and that the token can access it.`
            : e2.message);
        });
        return new Map(); // repository exists but the branch doesn't yet
      }
      if (e.status === 401) throw new Error('GitHub rejected the token. Check it in Settings.');
      throw e;
    }
  }

  const fetchBlob = async (sha) => b64decode((await gh('GET', `${repoUrl()}/git/blobs/${sha}`)).content);

  async function putFile(path, content, sha) {
    const res = await gh('PUT', `${repoUrl()}/contents/${encPath(path)}`, {
      message: `${sha ? 'Update' : 'Add'} ${titleOf(path)}`,
      content: b64encode(content),
      branch: branch(),
      ...(sha ? { sha } : {}),
    });
    return res.content.sha;
  }

  const deleteFile = (path, sha) => gh('DELETE', `${repoUrl()}/contents/${encPath(path)}`, {
    message: `Delete ${titleOf(path)}`, sha, branch: branch(),
  });

  function conflictPath(path) {
    const d = new Date();
    const stamp = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')} ${String(d.getHours()).padStart(2, '0')}${String(d.getMinutes()).padStart(2, '0')}`;
    return uniquePath(dirOf(path), `${titleOf(path)} (conflict ${stamp})`);
  }

  async function pushNote(n, remote) {
    const sent = n.content;
    const sha = await putFile(n.path, serialize(n), remote.has(n.path) ? remote.get(n.path) : undefined);
    const cur = notes[n.path];
    if (cur) { cur.sha = sha; cur.dirty = cur.content !== sent || cur.deleted; }
    remote.set(n.path, sha);
  }

  let syncing = false, syncAgain = false, syncTimer = null;

  function scheduleSync(delay = SYNC_DELAY_MS) {
    if (!configured()) { updateStatus(); return; }
    clearTimeout(syncTimer);
    syncTimer = setTimeout(sync, delay);
    updateStatus();
  }

  async function sync() {
    if (!configured()) { updateStatus(); return; }
    if (syncing) { syncAgain = true; return; }
    if (!navigator.onLine) { setStatus('Offline — changes saved on this device'); return; }
    syncing = true;
    clearTimeout(syncTimer);
    el.syncBtn.classList.add('spinning');
    setStatus('Syncing…');
    try {
      // If the repository settings changed, re-check every note against the new location.
      if (meta.repoKey !== repoKey()) {
        for (const [p, n] of Object.entries(notes)) {
          if (n.deleted) delete notes[p]; else if (!n.welcome) { n.sha = null; n.dirty = true; }
        }
        meta.repoKey = repoKey();
        save(LS_META, meta);
      }

      const remote = await fetchRemoteTree();

      for (const n of Object.values(notes)) {
        if (!notes[n.path]) continue;
        const rsha = remote.get(n.path);

        if (n.deleted) {
          if (rsha && rsha === n.sha) { await deleteFile(n.path, rsha); remote.delete(n.path); delete notes[n.path]; }
          else if (rsha) { n.deleted = false; n.dirty = false; applyFile(n, await fetchBlob(rsha)); n.sha = rsha; } // changed elsewhere: keep it
          else delete notes[n.path];
          continue;
        }

        if (n.dirty) {
          if (!rsha || rsha === n.sha) { await pushNote(n, remote); continue; }
          // Changed both here and elsewhere.
          const theirs = await fetchBlob(rsha);
          const cur = notes[n.path];
          if (!cur) continue;
          if (parseFile(theirs).body !== cur.content) {
            const cp = conflictPath(cur.path);
            notes[cp] = { path: cp, content: cur.content, created: Date.now(), updated: cur.updated, fm: cur.fm, sha: null, dirty: true, deleted: false };
            await pushNote(notes[cp], remote);
          }
          applyFile(cur, theirs);
          if (selected === cur.path) { el.body.value = cur.content; renderMeta(); if (mode === 'view') renderPreview(); }
          cur.sha = rsha; cur.dirty = false;
          continue;
        }

        // Clean locally.
        if (!rsha) { if (n.sha) delete notes[n.path]; else if (!n.welcome) n.dirty = true; continue; }
        if (rsha !== n.sha) {
          const file = await fetchBlob(rsha);
          const cur = notes[n.path];
          if (cur && !cur.dirty) {
            applyFile(cur, file); cur.sha = rsha;
            const content = cur.content;
            if (selected === cur.path) {
              renderMeta();
              const { selectionStart: a, selectionEnd: b } = el.body;
              el.body.value = content;
              el.body.setSelectionRange(Math.min(a, content.length), Math.min(b, content.length));
              if (mode === 'view') renderPreview();
            }
          }
        }
      }

      // Notes created on other devices.
      for (const [path, sha] of remote) {
        if (notes[path]) continue;
        const file = await fetchBlob(sha);
        if (notes[path]) continue;
        notes[path] = { path, sha, dirty: false, deleted: false };
        applyFile(notes[path], file);
      }

      // Notes saved before dates were added: take their dates from the file's GitHub history, once.
      const undated = Object.values(notes).filter((n) => !n.deleted && !n.dirty && !n.created && n.sha).slice(0, 20);
      for (const n of undated) {
        let created = null, updated = null;
        try {
          const commits = await gh('GET', `${repoUrl()}/commits?path=${encodeURIComponent(n.path)}&sha=${encodeURIComponent(branch())}&per_page=100`);
          if (commits.length) {
            updated = Date.parse(commits[0].commit.committer.date);
            created = Date.parse(commits[commits.length - 1].commit.author.date);
          }
        } catch { /* fall back to what we know */ }
        const cur = notes[n.path];
        if (!cur || cur.dirty || cur.created) continue;
        cur.created = created || cur.updated || Date.now();
        cur.updated = updated || cur.updated || cur.created;
        cur.dirty = true;
        await pushNote(cur, remote);
      }

      meta.lastSync = Date.now();
      save(LS_META, meta);
      persistNow();
      if (selected && !notes[selected]) closeNote();
      renderMeta();
      renderList();
      if (selected && mode === 'view') renderPreview();
      updateStatus();
    } catch (e) {
      persistNow();
      renderList();
      setStatus(e.message || String(e), true);
    } finally {
      syncing = false;
      el.syncBtn.classList.remove('spinning');
      if (syncAgain) { syncAgain = false; scheduleSync(500); }
    }
  }

  function setStatus(text, isError = false) {
    el.syncStatus.textContent = text;
    el.syncStatus.classList.toggle('error', isError);
  }
  function updateStatus() {
    if (!configured()) { setStatus('Sync not set up. Open Settings ⚙ to connect GitHub.'); return; }
    const pending = Object.values(notes).filter((n) => n.dirty).length;
    if (pending) { setStatus(`${pending} change${pending > 1 ? 's' : ''} waiting to sync`); return; }
    if (meta.lastSync) {
      const d = new Date(meta.lastSync);
      setStatus(`Synced ${d.toLocaleDateString() === new Date().toLocaleDateString() ? '' : d.toLocaleDateString() + ' '}${d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`);
    } else setStatus('Not synced yet');
  }

  el.syncBtn.addEventListener('click', () => { if (configured()) sync(); else openSettings(); });
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') scheduleSync(300);
    else persistNow();
  });
  window.addEventListener('online', () => scheduleSync(300));
  setInterval(() => { if (document.visibilityState === 'visible') sync(); }, SYNC_INTERVAL_MS);

  // ---------- Settings ----------
  function openSettings() {
    const f = el.settingsForm.elements;
    for (const k of ['owner', 'repo', 'branch', 'folder', 'token']) f[k].value = settings[k] || '';
    el.settings.showModal();
  }
  $('settingsBtn').addEventListener('click', openSettings);
  $('settingsCancel').addEventListener('click', () => el.settings.close());
  el.settingsForm.addEventListener('submit', () => {
    const f = el.settingsForm.elements;
    settings = {
      owner: f.owner.value.trim(),
      repo: f.repo.value.trim().replace(/\.git$/, ''),
      branch: f.branch.value.trim() || 'main',
      folder: f.folder.value.trim().replace(/^\/+|\/+$/g, ''),
      token: f.token.value.trim(),
    };
    save(LS_SETTINGS, settings);
    sync();
  });

  // ---------- Start ----------
  if (!Object.keys(notes).length && !configured()) {
    const path = 'Welcome.md';
    notes[path] = {
      path, sha: null, dirty: false, deleted: false, welcome: true, created: Date.now(), updated: Date.now(), fm: '',
      content: `# Welcome\n\nThis is a **Markdown** note. Tap **Edit** to change it.\n\n## Checkboxes\n\n- [x] Open the app\n- [ ] Connect GitHub in Settings ⚙\n- [ ] Write a note\n\nTap a checkbox to tick it off.\n\n## Linking with hashtags\n\nAdd a tag like #ideas to any note. Tapping it shows every note with that tag.\n\nA tag that matches a note's title links to that note: #Welcome links here, and #Shopping-List would link to a note called “Shopping List”.\n`,
    };
    persistNow();
  }

  // Notes made on this device before dates were added, and never synced: date them from their last local edit.
  for (const n of Object.values(notes)) if (!n.created && !n.sha && n.updated) n.created = n.updated;

  renderList();
  updateStatus();
  if (configured()) sync();

  if ('serviceWorker' in navigator && location.protocol === 'https:') {
    navigator.serviceWorker.register('sw.js').catch(() => {});
  }
})();
