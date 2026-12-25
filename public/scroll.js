import { $, $$, state } from './state.js';

let paneMetricsCache = null;
let activePane = null;
let programmatic = null;
let frame = 0;
let resizeObserver;

function scheduleConnections() {
  if (frame) return;
  frame = requestAnimationFrame(drawConnections);
}

export function observePanes() {
  resizeObserver?.disconnect();
  activePane = null;
  programmatic = null;
  const panes = paneScrollEls();
  if (panes.length !== 2) return;
  resizeObserver = new ResizeObserver(invalidatePaneMetrics);
  for (const pane of panes) resizeObserver.observe(pane);
}

// Measure only on layout changes. Scrolling just translates the cached
// boundaries by the independent scroll offsets of the two panes.
function drawConnections() {
  frame = 0;
  const canvas = $('.change-gutter canvas');
  if (!canvas) return;
  const [left, right] = paneScrollEls();
  const width = canvas.clientWidth;
  const height = left.clientHeight;
  if (!width || !height) return;
  const scale = window.devicePixelRatio || 1;
  const pixelsX = Math.round(width * scale);
  const pixelsY = Math.round(height * scale);
  if (canvas.width !== pixelsX || canvas.height !== pixelsY) {
    canvas.width = pixelsX;
    canvas.height = pixelsY;
    canvas.style.height = height + 'px';
  }
  const ctx = canvas.getContext('2d');
  ctx.setTransform(scale, 0, 0, scale, 0, 0);
  ctx.clearRect(0, 0, width, height);
  if (!paneMetricsCache) {
    alignRows(left, right);
    // Both sides now share the same boundaries, including empty rows.
    paneMetricsCache = changeEdges(left);
  }
  const colors = { add: '#32e6b9', delete: '#f85149', modify: '#64a9ef' };
  const middle = width / 2;
  const leftOffset = left.scrollTop;
  const rightOffset = right.scrollTop;
  for (const { top, bottom, change } of paneMetricsCache) {
    const y1 = top - leftOffset;
    const y2 = top - rightOffset;
    const bottom1 = bottom - leftOffset;
    const bottom2 = bottom - rightOffset;
    if (bottom1 < 0 && bottom2 < 0) continue;
    if (y1 > height && y2 > height) break;
    ctx.beginPath();
    ctx.moveTo(0, y1);
    ctx.bezierCurveTo(middle, y1, middle, y2, width, y2);
    ctx.lineTo(width, bottom2);
    ctx.bezierCurveTo(middle, bottom2, middle, bottom1, 0, bottom1);
    ctx.closePath();
    ctx.fillStyle = colors[change] + '36';
    ctx.strokeStyle = colors[change] + '99';
    ctx.fill();
    ctx.stroke();
  }
}

function invalidatePaneMetrics() {
  paneMetricsCache = null;
  scheduleConnections();
}

function paneScrollEls() {
  return $$('.diff-scroll');
}

// Measure the natural content, never the padded row. Read all heights before
// writing so a resize can shrink earlier padding without repeated reflows.
function alignRows(left, right) {
  const before = $$('.s-row', left);
  const after = $$('.s-row', right);
  const heights = rows => rows.map(row => row.firstElementChild?.getBoundingClientRect().height ?? 0);
  const oldHeights = heights(before);
  const newHeights = heights(after);
  for (let i = 0; i < before.length; i++) {
    before[i].style.minHeight = oldHeights[i] < newHeights[i] ? newHeights[i] + 'px' : '';
    after[i].style.minHeight = newHeights[i] < oldHeights[i] ? oldHeights[i] + 'px' : '';
  }
}

function changeEdges(pane) {
  const origin = pane.getBoundingClientRect().top - pane.scrollTop;
  return $$('[data-change]', pane).map(edit => {
    const rect = edit.getBoundingClientRect();
    return { change: edit.dataset.change, top: rect.top - origin, bottom: rect.bottom - origin };
  });
}

function alignPanes() {
  const panes = paneScrollEls();
  if (panes.length < 2) return;
  const from = panes.includes(activePane) ? activePane : panes[0];
  const to = panes.find(pane => pane !== from);
  if (to.scrollTop === from.scrollTop) return;
  to.scrollTop = from.scrollTop;
  programmatic = { pane: to, top: to.scrollTop };
}

function onPaneScroll(event) {
  const pane = event.target;
  if (!(pane instanceof HTMLElement) || !pane.classList.contains('diff-scroll')) return;
  scheduleConnections();
  if (programmatic?.pane === pane && programmatic.top === pane.scrollTop) {
    programmatic = null;
    return;
  }
  activePane = pane;
  if (state.syncScroll && state.view === 'split') alignPanes();
}

function scrollRoots() {
  const panes = paneScrollEls();
  if (panes.length) return panes;
  return [$('#diff-body')];
}

function hunkHeadPositions(root) {
  const heads = $$('.hunk-head, .hunk-start, .chunk-anchor', root);
  if (!heads.length) return [];
  // Measure inside the scroll container: offsetTop would add the header height
  // whenever the rows' offset parent is the page rather than the container.
  const base = root.getBoundingClientRect().top - root.scrollTop;
  return heads.map((head) => head.getBoundingClientRect().top - base);
}

function jumpHunk(delta) {
  const roots = scrollRoots();
  if (!roots.length) return;
  const sample = roots.includes(activePane) ? activePane : roots[0];
  const positions = hunkHeadPositions(sample);
  if (!positions.length) return;
  const target = delta > 0
    ? positions.findIndex((p) => p > sample.scrollTop + 8)
    : positions.findLastIndex((p) => p < sample.scrollTop - 8);
  const index = target < 0 ? (delta > 0 ? positions.length - 1 : 0) : target;

  // The scroll handler follows the active pane throughout the animation.
  sample.scrollTo({ top: Math.max(0, positions[index] - 8), behavior: 'smooth' });
}

export { invalidatePaneMetrics, alignPanes, onPaneScroll, jumpHunk };
