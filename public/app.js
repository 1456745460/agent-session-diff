import { initReview, bindReview, matchesReview, directoryTree } from './review.js';
import { $, $$, state, localStorageGet, localStorageSet, FONT_STACKS, clampSidebarWidth, clampFontSize, DEFAULT_FONT_FAMILY } from './state.js';
import { esc } from './highlight.js';
import { renderFileBody, canExpand, mountRows } from './render.js';
import { observePanes, invalidatePaneMetrics, alignPanes, onPaneScroll, jumpHunk } from './scroll.js';
import { renderTurnSelect, renderSummary } from './history.js';
import { api, blobText } from './api.js';
import { expandToFullFile } from './full-file.js';

// 文件列表的徽章用 CSS 按 data-status 画图标（见 styles.css），这里只给屏幕阅读器留一个中文名。
const STATUS_TEXT = { A: '新增文件', M: '修改', D: '删除', R: '重命名', C: '复制', '?': '未跟踪' };

function statusName(file) {
  return STATUS_TEXT[file.status] || STATUS_TEXT.M;
}

function statusLabel(file) {
  if (file.status === 'A') return '新增文件';
  if (file.status === 'D') return '已删除';
  if (file.status === 'R') return `重命名自 ${file.oldPath || ''}`;
  if (file.status === 'C') return `复制自 ${file.oldPath || ''}`;
  return '修改';
}

function fileName(file) {
  const slash = file.path.lastIndexOf('/');
  return slash < 0 ? file.path : file.path.slice(slash + 1);
}

function applyPrefs() {
  const root = document.documentElement;
  const family = FONT_STACKS[state.fontFamily] || FONT_STACKS[DEFAULT_FONT_FAMILY];
  const size = clampFontSize(state.fontSize);
  state.fontSize = size;
  state.sidebarWidth = clampSidebarWidth(state.sidebarWidth);
  root.style.setProperty('--diff-font-family', family);
  root.style.setProperty('--diff-font-size', `${size}px`);
  root.style.setProperty('--diff-line-height', `${Math.round(size * 1.45)}px`);
  root.style.setProperty('--sidebar-width', `${state.sidebarWidth}px`);
  root.classList.toggle('hide-linenos', !state.showLineNo);
  $('#view-split').setAttribute('aria-pressed', String(state.view === 'split'));
  $('#view-unified').setAttribute('aria-pressed', String(state.view === 'unified'));
  $('#sync-scroll').checked = state.syncScroll;
  $('#sync-scroll').disabled = state.view !== 'split';
  $('#collapse-unchanged').checked = state.hideContext;
  $('#show-lineno').checked = state.showLineNo;
  $('#show-path').checked = state.showPath;
  $('#font-family').value = FONT_STACKS[state.fontFamily] ? state.fontFamily : DEFAULT_FONT_FAMILY;
  $('#font-size').value = String(size);
  // 字号、字体、行号都会改行高，缓存的行偏移随之作废。
  invalidatePaneMetrics();
}

function persistPrefs() {
  localStorageSet('sdiff.view', state.view);
  localStorageSet('sdiff.hideContext', state.hideContext ? '1' : '0');
  localStorageSet('sdiff.syncScroll', state.syncScroll ? '1' : '0');
  localStorageSet('sdiff.showLineNo', state.showLineNo ? '1' : '0');
  localStorageSet('sdiff.showPath', state.showPath ? '1' : '0');
  localStorageSet('sdiff.fontFamily', state.fontFamily);
  localStorageSet('sdiff.fontSize', String(state.fontSize));
  localStorageSet('sdiff.sidebarWidth', String(state.sidebarWidth));
}

function rootsOf(data = state.data) {
  if (data?.roots?.length) return data.roots;
  return [{
    index: 0,
    path: data?.project?.path || '',
    name: data?.project?.name || '',
    stats: data?.summary,
  }];
}

function rootOf(file) {
  const roots = rootsOf();
  return roots[file?.root || 0] || roots[0] || {};
}

function displayPath(dir) {
  const home = state.data?.home || '';
  if (home && dir && dir.startsWith(home)) return `~${dir.slice(home.length)}`;
  return dir || '';
}

function renderSidebar() {
  const list = $('#file-list');
  const files = state.files || [];
  const filter = state.filter.trim().toLowerCase();
  const roots = rootsOf();
  $('#review-count').textContent = state.reviewed.size + '/' + files.length + ' 已审查';
  const visible = files
    .map((file, index) => ({ file, index }))
    .filter(({ file }) => matchesReview(file) && (!filter || file.path.toLowerCase().includes(filter)));

  const groups = new Map();
  for (const item of visible) {
    const key = item.file.root || 0;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(item);
  }

  const multiRoot = roots.length > 1;
  const parts = [];
  for (const [rootIndex, items] of groups) {
    const root = roots[rootIndex] || { name: '', path: '', stats: {} };
    if (multiRoot) {
      const stats = items.reduce(
        (acc, { file }) => {
          acc.insertions += file.insertions || 0;
          acc.deletions += file.deletions || 0;
          return acc;
        },
        { insertions: 0, deletions: 0 },
      );
      const scope = root.missing ? ' · 已不可用' : '';
      parts.push(
        `<li class="file-group" role="presentation">` +
        `<div class="file-group-head" title="${esc(root.path)}">` +
        `<span class="file-group-line">` +
        `<span class="file-group-name">${esc(root.name || displayPath(root.path) || '项目')}</span>` +
        `<span class="file-group-stats">${items.length} 文件 <span class="add">+${stats.insertions}</span> <span class="del">−${stats.deletions}</span></span>` +
        `</span>` +
        `<span class="file-group-path">${esc(displayPath(root.path))}${scope}</span>` +
        `</div></li>`,
      );
    }
    function renderItem({ file, index }) {
      const checked = state.reviewed.has(file.ordinal) ? ' checked' : '';
      const name = fileName(file);
      const nums = file.binary
        ? '二进制'
        : `<span class="add">+${file.insertions ?? 0}</span> <span class="del">−${file.deletions ?? 0}</span>`;
      const current = index === state.current ? ' aria-current="true"' : '';
      const title = multiRoot ? `${root.name || ''} · ${absolutePath(file)}` : absolutePath(file);
      return '<div class="review-row"><input type="checkbox" aria-label="已审查 ' + esc(name) + '" data-reviewed="' + file.ordinal + '"' + checked + '>' +
        `<button type="button" class="file-item" data-index="${index}"${current}>` +
        `<span class="badge" data-status="${esc(file.status)}" role="img" aria-label="${esc(statusName(file))}"></span>` +
        `<span class="name" title="${esc(title)}">${esc(name)}</span>` +
        `<span class="nums">${nums}</span>` +
        `</button></div>`;
    }
    const html = state.tree ? directoryTree(items, renderItem) : items.map(renderItem).join('');
    parts.push('<li>' + html + '</li>');
  }
  list.innerHTML = parts.join('');

  const summary = state.data?.summary || { files: 0, insertions: 0, deletions: 0 };
  $('#file-count').textContent = visible.length !== files.length
    ? `${visible.length} / ${files.length} 个文件`
    : `${files.length} 文件 +${summary.insertions} −${summary.deletions}` +
      (multiRoot ? ` · ${roots.length} 个项目` : '');

  state.visible = visible.map(({ index }) => index);

  for (const button of $$('.file-item', list)) {
    button.addEventListener('click', () => {
      selectFile(Number(button.dataset.index));
    });
  }
}

function absolutePath(file) {
  const root = rootOf(file).path || state.data?.project?.path || '';
  if (!root) return file.path;
  return root.endsWith('/') ? `${root}${file.path}` : `${root}/${file.path}`;
}

function renderFileHeader(file) {
  const header = $('#file-header');
  if (!file) {
    header.hidden = true;
    return;
  }
  header.hidden = false;
  const badge = $('#file-status');
  badge.textContent = statusLabel(file);
  badge.dataset.status = file.status;
  const path = absolutePath(file);
  const ide = $('#open-ide');
  ide.hidden = file.status === 'D';
  const first = file.hunks?.[0]?.lines.find(line => line.type === '+');
  const line = first?.newLine || file.hunks?.[0]?.newStart || 1;
  ide.href = 'vscode://file' + path.split('/').map(encodeURIComponent).join('/') + ':' + line;
  $('#fold-file').textContent = file.folded ? '展开' : '折叠';
  $('#fold-file').setAttribute('aria-expanded', String(!file.folded));
  const link = $('#file-path');
  $('.file-path-text', link).textContent = path;
  link.dataset.path = path;
  link.title = `点击复制完整路径：${path}`;
  link.hidden = !state.showPath;
  $('#file-stats').innerHTML = file.binary
    ? '二进制'
    : `<span class="add">+${file.insertions ?? 0}</span> <span class="del">−${file.deletions ?? 0}</span>`;
}

function scrollSnapshot() {
  return {
    body: $('#diff-body').scrollTop,
    panes: $$('.diff-scroll').map((pane) => pane.scrollTop),
  };
}

function restoreScroll(snapshot) {
  $('#diff-body').scrollTop = snapshot.body;
  $$('.diff-scroll').forEach((pane, i) => {
    pane.scrollTop = snapshot.panes[i] ?? pane.scrollTop;
  });
}

function renderDiff({ keepScroll = false } = {}) {
  const empty = $('#empty');
  const body = $('#diff-body');
  const files = state.files || [];
  const file = files[state.current];

  if (!file) {
    body.innerHTML = '';
    body.classList.remove('is-split');
    renderFileHeader(null);
    return;
  }

  const snapshot = keepScroll ? scrollSnapshot() : null;
  empty.hidden = true;
  renderFileHeader(file);
  body.hidden = Boolean(file.folded);
  if (file.folded) return;
  if (!file.hunks && !file.binary && !file.image) {
    body.classList.remove('is-split');
    body.textContent = '正在读取差异…';
    loadFile(file);
    return;
  }
  body.innerHTML = renderFileBody(file);
  mountRows(body);
  observePanes();
  body.classList.toggle('is-split', Boolean(body.querySelector('.split-panes')));
  invalidatePaneMetrics();
  if (snapshot) restoreScroll(snapshot);
  else body.scrollTop = 0;
  if (!state.hideContext && !file.fullFailed) ensureFullFile(state.current);
}

async function loadFile(file) {
  if (file.request) return;
  const params = new URLSearchParams({ turn: state.data.turn.id, path: file.path,
    root: file.root || 0, ignore: state.ignore ? 1 : 0 });
  const request = api('/api/diff?' + params);
  file.request = request;
  try {
    const data = await request;
    if (file.request !== request || state.files[state.current] !== file) return;
    Object.assign(file, data);
    renderDiff();
  } catch (err) {
    if (file.request === request && state.files[state.current] === file) {
      $('#diff-body').textContent = '加载失败，重新选择文件以重试。' + err.message;
    }
  } finally {
    if (file.request === request) delete file.request;
  }
}

function renderAll() {
  const data = state.data;
  const empty = $('#empty');
  const body = $('#diff-body');
  const projectName = $('#project-name');

  if (!data || !data.turn) {
    projectName.textContent = '';
    $('#file-list').innerHTML = '';
    $('#file-count').textContent = '';
    $('#review-count').textContent = '';
    $('#turn-face-text').textContent = '';
    $('#turn-select').innerHTML = '';
    $('#session-summary').textContent = '';
    body.innerHTML = '';
    body.classList.remove('is-split');
    renderFileHeader(null);
    empty.hidden = false;
    $('#empty-title').textContent = '还没有轮次';
    $('#empty-hint').textContent = '在编码前运行 sdiff begin，收尾运行 sdiff finish。';
    return;
  }

  projectName.textContent = rootsOf(data).length > 1
    ? `${data.project?.name || ''} 等 ${rootsOf(data).length} 个项目 · 本回合编码前 vs 改完后`
    : `${data.project?.name || ''} · 本回合编码前 vs 改完后`;
  document.title = rootsOf(data).length > 1
    ? `${data.project?.name || 'Session Diff'} 等 ${rootsOf(data).length} 个项目 · 本回合变更`
    : `${data.project?.name || 'Session Diff'} · 本回合变更`;

  const files = (data.files || []).map((file, ordinal) => ({ ...file, ordinal })).sort((a, b) =>
    (a.root || 0) - (b.root || 0) ||
    a.path.localeCompare(b.path, 'en', { numeric: true, sensitivity: 'base' }),
  );
  state.files = files;

  renderTurnSelect();
  renderSummary();

  if (!files.length) {
    renderSidebar();
    body.innerHTML = '';
    body.classList.remove('is-split');
    renderFileHeader(null);
    empty.hidden = false;
    $('#empty-title').textContent = '本轮没有文件变更';
    $('#empty-hint').textContent = '这一轮没有改动任何受跟踪的文件（被 .gitignore 忽略的文件不计入）。';
    state.current = -1;
    return;
  }

  empty.hidden = true;
  if (state.current < 0 || state.current >= files.length) state.current = 0;
  renderSidebar();
  renderDiff();
}

/* ------------------------------------------------------------------ */
/* Data loading                                                        */
/* ------------------------------------------------------------------ */

let loadNumber = 0;
async function load(turnId, { pushUrl = true } = {}) {
  const number = ++loadNumber;
  const query = new URLSearchParams({ lazy: '1' });
  if (turnId) query.set('turn', turnId);
  let data;
  try {
    data = await api('/api/bootstrap?' + query);
  } catch (error) {
    if (number !== loadNumber) return;
    throw error;
  }
  if (number !== loadNumber) return;
  initReview(data);
  state.files = [];
  state.data = data;
  state.current = -1;
  if (data.turn && pushUrl) {
    const url = new URL(location.href);
    url.searchParams.set('turn', data.turn.id);
    history.replaceState(null, '', url);
  }
  renderAll();
}

/* ------------------------------------------------------------------ */
/* Whole-file text                                                     */
/* ------------------------------------------------------------------ */

function legacyCopy(text) {
  const previous = document.activeElement;
  const field = document.createElement('textarea');
  field.value = text;
  field.setAttribute('readonly', '');
  field.style.cssText = 'position:fixed;inset-block-start:0;opacity:0';
  document.body.append(field);
  field.select();
  try {
    return document.execCommand('copy');
  } catch {
    return false;
  } finally {
    field.remove();
    if (previous instanceof HTMLElement) previous.focus({ preventScroll: true });
  }
}

async function copyToClipboard(text) {
  if (!text) return false;
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return legacyCopy(text);
  }
}

let copyHintTimer = null;
function flashCopyHint(label) {
  const hint = $('#file-path .file-path-copy');
  hint.textContent = label;
  clearTimeout(copyHintTimer);
  copyHintTimer = setTimeout(() => { hint.textContent = '复制'; }, 2200);
}

async function copyCurrentPath(button) {
  const text = button.dataset.path || '';
  if (!text) return;
  const ok = await copyToClipboard(text);
  const message = ok ? '已复制完整路径' : '复制失败，请手动选中路径';
  flashCopyHint(ok ? '已复制' : '复制失败');
  setLive(message);
  showToast(message);
}

/**
 * Read the whole old/new blob for one file, turn it into whole-file hunks and
 * repaint. Reading or line numbers failing only costs this file its full view.
 */
async function ensureFullFile(index = state.current) {
  const file = state.files?.[index];
  const turn = state.data?.turn;
  if (!turn || !canExpand(file) || file.full || file.fullLoading) return;
  file.fullLoading = true;
  const [oldText, newText] = await Promise.all([
    file.status === 'A' ? '' : blobText(turn.id, file.oldPath || file.path, 'old', file.root || 0),
    file.status === 'D' ? '' : blobText(turn.id, file.path, 'new', file.root || 0),
  ]);
  file.fullLoading = false;
  if (state.files[state.current] !== file || !canExpand(file)) return;
  if (oldText === null || newText === null) {
    file.fullFailed = true;
  } else {
    const expanded = expandToFullFile(file, { oldText, newText });
    if (expanded) file.full = expanded;
    else file.fullFailed = true;
  }
  if (state.current === index && !state.hideContext && state.files?.[index] === file) {
    renderDiff({ keepScroll: true });
  }
}

/* ------------------------------------------------------------------ */
/* Interactions                                                        */
/* ------------------------------------------------------------------ */

function selectFile(index) {
  const files = state.files || [];
  if (!files[index]) return;
  const previous = files[state.current];
  if (previous && previous !== files[index]) {
    delete previous.full;
    delete previous.hunks;
  }
  delete files[index].fullFailed;
  state.current = index;
  renderSidebar();
  renderDiff();
  setLive(files[index].path);
}

function moveFile(delta) {
  const files = state.files || [];
  if (!files.length) return;
  const list = state.visible || [];
  if (!list.length) return;
  const pos = list.indexOf(state.current);
  const nextPos = Math.min(list.length - 1, Math.max(0, (pos < 0 ? 0 : pos) + delta));
  selectFile(list[nextPos]);
}

/* 并排两栏的滚动：两个独立滚动条，同步开关只决定是否联动。 */

function setView(view) {
  state.view = view;
  persistPrefs();
  applyPrefs();
  renderDiff();
}

function setHideContext(hide) {
  state.hideContext = Boolean(hide);
  persistPrefs();
  applyPrefs();
  renderDiff({ keepScroll: true });
}

function setLive(text) {
  $('#live').textContent = text;
}

let toastTimer = null;
function showToast(text, action) {
  const toast = $('#toast');
  $('#toast-text').textContent = text;
  const button = $('#toast-action');
  button.hidden = !action;
  button.onclick = action || null;
  toast.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { toast.hidden = true; }, 6000);
}

function connectSSE() {
  let source;
  try {
    source = new EventSource('/api/events');
  } catch {
    return;
  }
  source.addEventListener('message', (event) => {
    let message;
    try { message = JSON.parse(event.data); } catch { return; }
    if (message.type === 'turns-cleaned') {
      // The page that ran the cleanup reloads itself once the request returns.
      if (state.cleaning) return;
      load(state.data?.turn?.id).catch(() => {});
      return;
    }
    if (message.type !== 'turn') return;
    if (message.select) {
      load(message.select).catch(() => {});
      return;
    }
    if (!state.data?.turn) {
      load(message.turn || undefined).catch(() => {});
      return;
    }
    const atLatest = state.data.turns?.[0]?.id === state.data.turn.id;
    if (atLatest) {
      load(message.turn || undefined).catch(() => {});
      setLive('已切换到新轮次');
    } else {
      showToast('有新轮次生成', () => load(message.turn || undefined).catch(() => {}));
    }
  });
}

function bindSidebarResize() {
  const handle = $('#sidebar-resizer');
  let startX = 0;
  let startW = 0;
  handle.addEventListener('pointerdown', (event) => {
    if (event.button !== 0) return;
    startX = event.clientX;
    startW = state.sidebarWidth;
    document.body.classList.add('is-resizing-sidebar');
    handle.setPointerCapture(event.pointerId);
  });
  handle.addEventListener('pointermove', (event) => {
    if (!handle.hasPointerCapture(event.pointerId)) return;
    state.sidebarWidth = clampSidebarWidth(startW + (event.clientX - startX));
    document.documentElement.style.setProperty('--sidebar-width', `${state.sidebarWidth}px`);
  });
  const stop = (event) => {
    if (!handle.hasPointerCapture(event.pointerId)) return;
    handle.releasePointerCapture(event.pointerId);
    document.body.classList.remove('is-resizing-sidebar');
    persistPrefs();
  };
  handle.addEventListener('pointerup', stop);
  handle.addEventListener('pointercancel', stop);
}

async function postCleanTurns(body) {
  const res = await fetch('/api/clean-turns', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body || {}),
  });
  if (!res.ok) throw new Error(`${res.status} ${res.statusText}`);
  return res.json();
}

/** Ask the server how many turns the cleanup would remove, then open the confirm dialog. */
async function openCleanDialog() {
  const button = $('#clean-turns');
  button.disabled = true;
  try {
    const { removed } = await postCleanTurns({ dryRun: true });
    if (!removed) {
      showToast('今天以前没有轮次记录');
      return;
    }
    $('#clean-dialog-count').textContent = String(removed);
    $('#clean-dialog').showModal();
  } catch (err) {
    showToast(`读取待清理轮次失败：${err.message}`);
  } finally {
    button.disabled = false;
  }
}

async function cleanOldTurns() {
  const button = $('#clean-turns');
  button.disabled = true;
  state.cleaning = true;
  try {
    const { removed } = await postCleanTurns({});
    await load(state.data?.turn?.id);
    showToast(removed ? `已删除 ${removed} 轮今天以前的记录` : '今天以前没有轮次记录');
  } catch (err) {
    showToast(`清理失败：${err.message}`);
  } finally {
    state.cleaning = false;
    button.disabled = false;
  }
}

function bindEvents() {
  bindReview({ renderSidebar, renderDiff, showToast });
  // scroll 不冒泡，用捕获统一盯住两栏各自的滚动。
  $('#diff-body').addEventListener('scroll', onPaneScroll, { capture: true, passive: true });
  window.addEventListener('resize', invalidatePaneMetrics);
  $('#turn-select').addEventListener('change', (event) => {
    load(event.target.value).catch((err) => showToast(`加载失败：${err.message}`));
  });
  $('#view-split').addEventListener('click', () => setView('split'));
  $('#view-unified').addEventListener('click', () => setView('unified'));
  $('#sync-scroll').addEventListener('change', (event) => {
    state.syncScroll = event.target.checked;
    persistPrefs();
    applyPrefs();
    // 布局和两栏各自的位置都不动：开启时把两栏对到同一行，关闭时各滚各的。
    if (state.syncScroll) alignPanes();
  });
  $('#collapse-unchanged').addEventListener('change', (event) => {
    setHideContext(event.target.checked);
  });
  $('#show-lineno').addEventListener('change', (event) => {
    state.showLineNo = event.target.checked;
    persistPrefs();
    applyPrefs();
  });
  $('#show-path').addEventListener('change', (event) => {
    state.showPath = event.target.checked;
    persistPrefs();
    const file = state.files?.[state.current];
    if (file) renderFileHeader(file);
  });
  $('#file-path').addEventListener('click', (event) => {
    copyCurrentPath(event.currentTarget);
  });
  $('#font-family').addEventListener('change', (event) => {
    state.fontFamily = event.target.value || DEFAULT_FONT_FAMILY;
    persistPrefs();
    applyPrefs();
  });
  $('#font-size').addEventListener('change', (event) => {
    state.fontSize = clampFontSize(event.target.value);
    persistPrefs();
    applyPrefs();
  });
  $('#prev-hunk').addEventListener('click', () => jumpHunk(-1));
  $('#next-hunk').addEventListener('click', () => jumpHunk(1));
  $('#clean-turns').addEventListener('click', () => {
    openCleanDialog();
  });
  $('#clean-dialog').addEventListener('close', (event) => {
    const dialog = event.currentTarget;
    const confirmed = dialog.returnValue === 'confirm';
    // Browsers differ on clearing returnValue; treat any stale value as a dismiss.
    dialog.returnValue = '';
    if (confirmed) cleanOldTurns();
  });
  $('#file-filter').addEventListener('input', (event) => {
    state.filter = event.target.value;
    renderSidebar();
  });
  bindSidebarResize();

  document.addEventListener('keydown', (event) => {
    if (event.metaKey || event.ctrlKey || event.altKey) return;
    if (event.target.closest('input, select, textarea')) return;
    if (event.key === 'F7') {
      event.preventDefault();
      jumpHunk(event.shiftKey ? -1 : 1);
      return;
    }
    switch (event.key) {
      case 'j': case 'ArrowDown': event.preventDefault(); moveFile(1); break;
      case 'k': case 'ArrowUp': event.preventDefault(); moveFile(-1); break;
      case ']': event.preventDefault(); jumpHunk(1); break;
      case '[': event.preventDefault(); jumpHunk(-1); break;
      case 'v': event.preventDefault(); setView(state.view === 'split' ? 'unified' : 'split'); break;
      case 'h': event.preventDefault(); setHideContext(!state.hideContext); break;
      case '/': event.preventDefault(); $('#file-filter').focus(); break;
      default: break;
    }
  });
}

function init() {
  applyPrefs();
  bindEvents();

  const turnParam = new URL(location.href).searchParams.get('turn');
  load(turnParam || undefined).catch((err) => {
    $('#empty').hidden = false;
    $('#empty-title').textContent = '无法加载数据';
    $('#empty-hint').textContent = err.message;
  });
  connectSSE();
}

init();
