import { state } from './state.js';
import { esc, langOf, renderCode, withWordDiff } from './highlight.js';
import { invalidatePaneMetrics } from './scroll.js';

function pairLines(lines) {
  const rows = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (line.type === ' ') {
      rows.push({ left: line, right: line, type: ' ' });
      i += 1;
      continue;
    }
    const dels = [];
    const adds = [];
    while (i < lines.length && lines[i].type === '-') dels.push(lines[i++]);
    while (i < lines.length && lines[i].type === '+') adds.push(lines[i++]);
    if (!dels.length && !adds.length) {
      rows.push({ left: lines[i], right: null, type: lines[i].type });
      i += 1;
      continue;
    }
    const count = Math.max(dels.length, adds.length);
    for (let k = 0; k < count; k += 1) {
      rows.push({ left: dels[k] || null, right: adds[k] || null, type: '±' });
    }
  }
  return rows;
}

function sideHtml(cls, lineNo, code) {
  return `<div class="s-side ${cls}"><span class="no">${lineNo}</span><span class="code">${code}</span></div>`;
}

function splitRowParts(row, lang) {
  const isPair = row.left?.type === '-' && row.right?.type === '+';
  const words = isPair ? withWordDiff(row.left.text, row.right.text) : null;
  const leftClass = row.left ? (row.left.type === '+' ? 'add' : row.left.type === '-' ? 'del' : 'ctx') : 'empty';
  const rightClass = row.right ? (row.right.type === '+' ? 'add' : row.right.type === '-' ? 'del' : 'ctx') : 'empty';
  const leftCode = row.left
    ? (words && words.changed
      ? renderCode(row.left.text, lang, { kind: 'del', head: words.oldHead, mid: words.oldMid, tail: words.oldTail })
      : renderCode(row.left.text, lang))
    : '';
  const rightCode = row.right
    ? (words && words.changed
      ? renderCode(row.right.text, lang, { kind: 'add', head: words.newHead, mid: words.newMid, tail: words.newTail })
      : renderCode(row.right.text, lang))
    : '';
  return {
    ctx: row.type === ' ' ? 'ctx' : '',
    isPair,
    left: sideHtml(leftClass, row.left?.oldLine ?? '', leftCode),
    right: sideHtml(rightClass, row.right?.newLine ?? '', rightCode),
  };
}

function renderRow(row, lang, side) {
  if (row.header) return '<div class="hunk-head">' + esc(row.header) + '</div>';
  if (side) {
    const parts = splitRowParts(row, lang);
    const start = row.left?.start || row.right?.start ? ' hunk-start' : '';
    const cls = parts.ctx + (parts.isPair ? ' is-pair' : '') + start;
    return '<div class="s-row ' + cls + '">' + parts[side] + '</div>';
  }
  const sign = row.type === '-' ? '−' : row.type;
  const cls = row.type === '+' ? 'add' : row.type === '-' ? 'del' : 'ctx';
  return '<div class="u-row ' + cls + (row.start ? ' hunk-start' : '') + '">' +
    '<span class="marker" aria-hidden="true">' + sign + '</span>' +
    '<span class="no">' + (row.oldLine ?? '') + '</span><span class="no">' + (row.newLine ?? '') + '</span>' +
    '<span class="code">' + renderCode(row.text, lang) + '</span></div>';
}

let observer;
let chunks = [];
const anchor = row => row.header || row.start || row.left?.start || row.right?.start;

// Keep hunk anchors mounted and remember measured heights for wrapped lines.
function renderRows(hunks, lang) {
  const split = state.view === 'split';
  const rows = [];
  for (const hunk of hunks) {
    if (hunk.header) rows.push({ header: hunk.header });
    for (const row of split ? pairLines(hunk.lines) : hunk.lines) {
      if (!state.hideContext || row.type !== ' ') rows.push(row);
    }
  }
  const virtual = rows.length > 1000 && 'IntersectionObserver' in window;
  const pane = side => {
    if (!virtual) return rows.map(row => renderRow(row, lang, side)).join('');
    let html = '';
    for (let i = 0; i < rows.length;) {
      const start = i++;
      while (i < rows.length && i - start < 80 && !anchor(rows[i])) i++;
      const batch = rows.slice(start, i);
      const id = chunks.push({ batch, lang, side }) - 1;
      const cls = anchor(batch[0]) ? 'chunk-anchor' : '';
      html += '<div class="' + cls + '" data-chunk="' + id + '"></div>';
    }
    return html;
  };
  if (!split) return pane(null);
  return '<div class="split-panes">' +
    '<div class="split-col"><div class="pane-label">编码前</div><div class="diff-scroll" data-side="old">' + pane('left') + '</div></div>' +
    '<div class="split-col"><div class="pane-label">改完后</div><div class="diff-scroll" data-side="new">' + pane('right') + '</div></div></div>';
}

function mountRows(body) {
  if (!chunks.length) return;
  observer = new IntersectionObserver(entries => {
    for (const { target, isIntersecting } of entries) {
      if (!target.isConnected) continue;
      const { batch, lang, side } = chunks[target.dataset.chunk];
      if (isIntersecting && !target.firstChild) {
        target.innerHTML = batch.map(row => renderRow(row, lang, side)).join('');
        target.style.height = '';
      } else if (!isIntersecting && target.firstChild) {
        target.style.height = target.offsetHeight + 'px';
        target.replaceChildren();
      }
    }
    invalidatePaneMetrics();
  }, { rootMargin: '500px', scrollMargin: '500px' });
  for (const node of body.querySelectorAll('[data-chunk]')) {
    node.style.height = 'calc(var(--diff-line-height) * ' + chunks[node.dataset.chunk].batch.length + ')';
    observer.observe(node);
  }
}

function imageCompare(file) {
  const q = (side) =>
    `/api/raw?turn=${encodeURIComponent(state.data.turn.id)}&path=${encodeURIComponent(side === 'old' ? file.oldPath || file.path : file.path)}&side=${side}&root=${file.root || 0}`;
  const before = file.status !== 'A' ? `<figure><figcaption>编码前</figcaption><img src="${q('old')}" alt="变更前的 ${esc(file.path)}"></figure>` : '';
  const after = file.status !== 'D' ? `<figure><figcaption>改完后</figcaption><img src="${q('new')}" alt="变更后的 ${esc(file.path)}"></figure>` : '';
  return `<div class="file-note image-compare">${before}${after}</div>`;
}

function canExpand(file) {
  return Boolean(file) && !file.truncated && !state.ignore && !file.binary && !file.image && Boolean(file.hunks?.length);
}

function renderFileBody(file) {
  const lang = langOf(file.path);
  observer?.disconnect();
  chunks = [];
  const full = !state.hideContext && file.full;
  const hunks = full ? file.full.hunks : file.hunks;
  let body = '';

  if (file.binary && !file.image) {
    body = `<p class="file-note">二进制文件已变更，无法显示文本差异。</p>`;
  } else if (file.image) {
    body = imageCompare(file);
  } else if (!file.hunks.length) {
    body = `<p class="file-note">${file.status === 'A' ? '新增文件' : file.status === 'D' ? '已删除文件' : state.ignore ? '忽略空白后' : '只有文件模式或权限变更'}，没有文本差异。</p>`;
  } else {
    body = '<div class="diff">' + renderRows(hunks, lang) + '</div>';
  }
  if (file.truncated) body = '<p class="file-note">差异预览已截断，导出补丁可查看全部变更。</p>' + body;
  if (canExpand(file) && !state.hideContext) {
    if (file.fullFailed) body += `<p class="file-note">无法读取完整文件，已按差异块显示。</p>`;
    else if (!file.full) body = `<p class="file-note">正在读取完整文件…</p>${body}`;
  }
  return body;
}

export { renderFileBody, canExpand, mountRows };
