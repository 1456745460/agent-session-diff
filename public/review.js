import { $, state, localStorageGet, localStorageSet } from './state.js';
import { api } from './api.js';
import { esc } from './highlight.js';
import { renderTurnSelect } from './history.js';

const closed = new Set();
let searchNumber = 0;
let historyNumber = 0;

export function initReview(data) {
  searchNumber++;
  historyNumber++;
  closed.clear();
  state.matches = null;
  state.history = null;
  state.reviewed = new Set();
  state.reviewKey = 'sdiff.reviewed.' + data.turn?.id;
  try {
    state.reviewed = new Set(JSON.parse(localStorageGet(state.reviewKey) || '[]'));
  } catch { /* Discard malformed preferences. */ }
  $('#history-search').value = '';
  $('#content-filter').value = '';
  $('#status-filter').value = '';
  $('#file-filter').value = state.filter = '';
  $('#exports').replaceChildren();
  if (!data.turn) return;
  for (const root of data.roots) {
    if (root.missing) continue;
    const link = document.createElement('a');
    link.href = '/api/export?' + new URLSearchParams({ turn: data.turn.id, root: root.index });
    link.download = data.turn.id + '-' + root.index + '.patch';
    link.textContent = '导出补丁' + (data.roots.length > 1 ? ' · ' + root.name : '');
    $('#exports').append(link);
  }
}

export function matchesReview(file) {
  const status = $('#status-filter').value;
  if (state.matches && !state.matches.has(file.ordinal)) return false;
  if (status === 'pending') return !state.reviewed.has(file.ordinal);
  return !status || file.status === status;
}

export function directoryTree(items, render) {
  const tree = { files: [], children: new Map() };
  for (const item of items) {
    let node = tree;
    for (const name of item.file.path.split('/').slice(0, -1)) {
      if (!node.children.has(name)) node.children.set(name, { files: [], children: new Map() });
      node = node.children.get(name);
    }
    node.files.push(item);
  }
  function branch(node, prefix) {
    let html = '';
    for (const [name, child] of node.children) {
      const key = prefix + '/' + name;
      const open = closed.has(key) ? '' : ' open';
      html += '<details data-dir="' + esc(key) + '"' + open + '><summary>' + esc(name) + '</summary>' + branch(child, key) + '</details>';
    }
    return html + node.files.map(render).join('');
  }
  return branch(tree, String(items[0].file.root));
}

export function bindReview({ renderSidebar, renderDiff, showToast }) {
  $('#file-list').addEventListener('toggle', ({ target }) => {
    if (!target.isConnected || !target.dataset.dir) return;
    if (target.open) closed.delete(target.dataset.dir);
    else closed.add(target.dataset.dir);
  }, true);
  $('#file-list').addEventListener('change', ({ target }) => {
    if (!target.hasAttribute('data-reviewed')) return;
    const id = Number(target.dataset.reviewed);
    if (target.checked) state.reviewed.add(id);
    else state.reviewed.delete(id);
    localStorageSet(state.reviewKey, JSON.stringify([...state.reviewed]));
    renderSidebar();
  });
  $('#tree-view').onclick = event => {
    state.tree = !state.tree;
    event.currentTarget.setAttribute('aria-pressed', String(state.tree));
    renderSidebar();
  };
  $('#status-filter').onchange = renderSidebar;
  $('#fold-file').onclick = () => {
    const file = state.files[state.current];
    file.folded = !file.folded;
    renderDiff();
  };
  $('#ignore-space').onchange = event => {
    state.ignore = event.target.checked;
    for (const file of state.files || []) {
      delete file.hunks;
      delete file.full;
      delete file.request;
    }
    renderDiff();
    search();
  };
  let timer;
  function search() {
    const number = ++searchNumber;
    clearTimeout(timer);
    const q = $('#content-filter').value.trim();
    if (!q || !state.data?.turn) {
      state.matches = null;
      renderSidebar();
      return;
    }
    timer = setTimeout(async () => {
      if (number !== searchNumber) return;
      const params = new URLSearchParams({ turn: state.data.turn.id, q, ignore: state.ignore ? 1 : 0 });
      try {
        const result = await api('/api/search?' + params);
        if (number !== searchNumber) return;
        state.matches = new Set(result.matches);
        renderSidebar();
      } catch (err) { showToast(err.message); }
    }, 250);
  }
  $('#content-filter').oninput = search;
  $('#history-search').oninput = async event => {
    const number = ++historyNumber;
    const q = event.target.value.trim().toLowerCase();
    try {
      if (q && !state.history) {
        const result = await api('/api/projects');
        if (number !== historyNumber) return;
        state.history = result.projects;
      }
      renderTurnSelect(q);
    } catch (err) { showToast(err.message); }
  };
}
