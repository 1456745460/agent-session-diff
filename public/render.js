import { state } from './state.js';
import { esc, langOf, renderCode, withWordDiff } from './highlight.js';
import { invalidatePaneMetrics } from './scroll.js';

// Each edit has one connector spanning the code and padding on both sides.
function splitBlocks(lines) {
  const blocks = [];
  let i = 0;
  while (i < lines.length) {
    const start = i;
    const context = lines[i].type === ' ';
    while (i < lines.length && (lines[i].type === ' ') === context) i++;
    const run = lines.slice(start, i);
    if (context) {
      blocks.push({ left: run, right: run });
      continue;
    }
    const left = run.filter(line => line.type === '-');
    const right = run.filter(line => line.type === '+');
    const change = !left.length ? 'add' : !right.length ? 'delete' : 'modify';
    blocks.push({ left, right, change, start: run.some(line => line.start) });
  }
  return blocks;
}

function renderRow(row, lang, side, virtual = false) {
  if (!row) return '<div class="s-row"></div>';
  if (row.header) return '<div class="hunk-head">' + esc(row.header) + '</div>';
  if (side) {
    const { line, other } = row;
    const old = side === 'left';
    const number = old ? line.oldLine : line.newLine;
    const cls = line.type === ' ' ? 'ctx' : old ? 'del' : 'add';
    let wordPart;
    if (other) {
      const words = old ? withWordDiff(line.text, other.text) : withWordDiff(other.text, line.text);
      if (words.changed) {
        const key = old ? 'old' : 'new';
        wordPart = { kind: cls, head: words[key + 'Head'], mid: words[key + 'Mid'], tail: words[key + 'Tail'] };
      }
    }
    return '<div class="s-row"><div class="s-side ' + cls + '"><span class="no">' + number +
      '</span><span class="code">' + renderCode(line.text, lang, wordPart) + '</span></div></div>';
  }
  const sign = row.type === '-' ? '−' : row.type;
  const cls = row.type === '+' ? 'add' : row.type === '-' ? 'del' : 'ctx';
  return '<div class="u-row ' + cls + (row.start && !virtual ? ' hunk-start' : '') + '">' +
    '<span class="marker" aria-hidden="true">' + sign + '</span>' +
    '<span class="no">' + (row.oldLine ?? '') + '</span><span class="no">' + (row.newLine ?? '') + '</span>' +
    '<span class="code">' + renderCode(row.text, lang) + '</span></div>';
}

let observer;
let chunks = [];
function renderRows(hunks, lang) {
  const split = state.view === 'split';
  const virtual = hunks.reduce((n, h) => n + h.lines.length, 0) > 1000 && 'IntersectionObserver' in globalThis;
  function renderBatch(rows, side) {
    if (!virtual) return rows.map(row => renderRow(row, lang, side)).join('');
    let html = '';
    for (let i = 0; i < rows.length; i += 80) {
      const batch = rows.slice(i, i + 80);
      const id = chunks.push({ batch, lang, side }) - 1;
      html += '<div data-chunk="' + id + '"></div>';
    }
    return html;
  }

  if (!split) {
    return hunks.map(hunk => {
      const header = hunk.header ? renderRow(hunk, lang) : '';
      const start = hunk.lines.findIndex(line => line.start);
      if (!virtual || start < 0) return header + renderBatch(hunk.lines);
      return header + renderBatch(hunk.lines.slice(0, start)) + '<div class="chunk-anchor"></div>' +
        renderBatch(hunk.lines.slice(start));
    }).join('');
  }

  const blocks = [];
  for (const hunk of hunks) {
    if (hunk.header) blocks.push({ header: hunk.header });
    for (const block of splitBlocks(hunk.lines)) blocks.push(block);
  }
  function pane(side) {
    const opposite = side === 'left' ? 'right' : 'left';
    return blocks.map(block => {
      if (block.header) return '<div class="s-row">' + renderRow(block, lang) + '</div>';
      const rows = block[side].map((line, i) => ({ line, other: block.change && block[opposite][i] }));
      if (!block.change) return renderBatch(rows, side);
      // Split both panes at the same boundary, even across virtual chunks.
      const paired = Math.min(block.left.length, block.right.length);
      let html = renderBatch(rows.slice(0, paired), side) + renderBatch(rows.slice(paired), side);
      const missing = block[opposite].length - rows.length;
      if (missing > 0) {
        html += '<div class="s-gap" aria-hidden="true">' +
          renderBatch(Array(missing).fill(null), side) + '</div>';
      }
      const anchor = block.start ? ' class="hunk-start"' : '';
      return '<div data-change="' + block.change + '"' + anchor + '>' + html + '</div>';
    }).join('');
  }
  return '<div class="split-panes">' +
    '<div class="split-col"><div class="pane-label">编码前</div><div class="diff-scroll" data-side="old">' + pane('left') + '</div></div>' +
    '<div class="change-gutter" aria-hidden="true"><canvas></canvas></div>' +
    '<div class="split-col"><div class="pane-label">改完后</div><div class="diff-scroll" data-side="new">' + pane('right') + '</div></div></div>';
}

function mountRows(body) {
  if (!chunks.length) return;
  // With sync disabled either pane can bring a pair of chunks into view.
  const panes = [...body.querySelectorAll('.diff-scroll')];
  const columns = (panes.length ? panes : [body]).map(pane => pane.querySelectorAll('[data-chunk]'));
  const groups = new Map();
  observer = new IntersectionObserver(entries => {
    const changed = new Set();
    for (const { target, isIntersecting } of entries) {
      if (!target.isConnected) continue;
      const group = groups.get(target);
      if (isIntersecting) group.visible.add(target);
      else group.visible.delete(target);
      changed.add(group);
    }
    for (const { nodes, visible } of changed) {
      if (visible.size && !nodes[0].firstChild) {
        for (const node of nodes) {
          const { batch, lang, side } = chunks[node.dataset.chunk];
          node.innerHTML = batch.map(row => renderRow(row, lang, side, true)).join('');
          node.style.height = '';
        }
      } else if (!visible.size && nodes[0].firstChild) {
        const height = Math.max(...nodes.map(node => node.offsetHeight));
        for (const node of nodes) {
          node.style.height = height + 'px';
          node.replaceChildren();
        }
      }
    }
    invalidatePaneMetrics();
  }, { rootMargin: '500px', scrollMargin: '500px' });
  columns[0].forEach((_, index) => {
    const group = { nodes: columns.map(column => column[index]), visible: new Set() };
    for (const node of group.nodes) {
      groups.set(node, group);
      node.style.height = 'calc(var(--diff-line-height) * ' + chunks[node.dataset.chunk].batch.length + ')';
      observer.observe(node);
    }
  });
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
