import { $, $$, state } from './state.js';

let paneMetricsCache = null;
let activePane = null;
let programmatic = null;
let programmaticTimer = 0;
let suppressSync = 0;
let frame = 0;
let resizeObserver;

function scheduleConnections() {
  if (frame) return;
  frame = requestAnimationFrame(drawConnections);
}

export function observePanes() {
  resizeObserver?.disconnect();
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
  const before = paneMetrics(left);
  const after = paneMetrics(right);
  const colors = { add: '#32e6b9', delete: '#f85149', modify: '#64a9ef' };
  const middle = width / 2;
  for (const { index, change } of before.changes) {
    const y1 = before.tops[index] - left.scrollTop;
    const y2 = after.tops[index] - right.scrollTop;
    const bottom1 = y1 + before.heights[index];
    const bottom2 = y2 + after.heights[index];
    if (bottom1 < 0 && bottom2 < 0) continue;
    if (y1 > height && y2 > height) break;
    ctx.beginPath();
    ctx.moveTo(0, y1);
    ctx.bezierCurveTo(middle, y1, middle, y2, width, y2);
    ctx.lineTo(width, bottom2);
    ctx.bezierCurveTo(middle, bottom2, middle, bottom1, 0, bottom1);
    ctx.closePath();
    ctx.fillStyle = colors[change] + '50';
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

/**
 * 每侧的行偏移按子元素顺序缓存：两侧子元素一一对应，联动时同一个索引就是
 * 「左栏这一行」到「右栏同一行」的映射，某侧长行换行也不会把后面的行带偏。
 */
function paneMetrics(el) {
  const panes = paneScrollEls();
  const fresh = paneMetricsCache
    && paneMetricsCache.panes.length === panes.length
    && paneMetricsCache.panes.every((pane, i) => pane === panes[i]);
  if (!fresh) paneMetricsCache = { panes, metrics: new Map() };

  const cached = paneMetricsCache.metrics.get(el);
  if (cached) return cached;

  const origin = el.getBoundingClientRect().top - el.scrollTop;
  const tops = [];
  const heights = [];
  const changes = [];
  for (const child of el.children) {
    const rect = child.getBoundingClientRect();
    const change = child.dataset.change;
    if (change) changes.push({ index: tops.length, change });
    tops.push(rect.top - origin);
    heights.push(rect.height);
  }
  const metrics = { tops, heights, changes };
  paneMetricsCache.metrics.set(el, metrics);
  return metrics;
}

function paneScrollTarget(from) {
  return paneScrollEls().find((pane) => pane !== from) || null;
}

function mapPaneScroll(from, to) {
  const source = paneMetrics(from);
  const target = paneMetrics(to);
  const shared = Math.min(source.tops.length, target.tops.length);
  if (!shared) return from.scrollTop;

  const y = from.scrollTop;
  let lo = 0;
  let hi = shared - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (source.tops[mid] <= y) lo = mid;
    else hi = mid - 1;
  }
  const frac = Math.max(0, Math.min(1, (y - source.tops[lo]) / (source.heights[lo] || 1)));
  return target.tops[lo] + frac * (target.heights[lo] || 1);
}

function setPaneScroll(pane, top) {
  programmatic = { pane, top };
  pane.scrollTop = top;
  // 记下被 clamp 后的真实位置，否则到顶/到底时会被当成用户滚动而反向联动。
  programmatic.top = pane.scrollTop;
  clearTimeout(programmaticTimer);
  programmaticTimer = setTimeout(() => { programmatic = null; }, 120);
}

function alignPanes() {
  const panes = paneScrollEls();
  if (panes.length < 2) return;
  const from = panes.includes(activePane) ? activePane : panes[0];
  const to = paneScrollTarget(from);
  if (to) setPaneScroll(to, mapPaneScroll(from, to));
}

function onPaneScroll(event) {
  const pane = event.target;
  if (!(pane instanceof HTMLElement) || !pane.classList.contains('diff-scroll')) return;
  activePane = pane;
  scheduleConnections();
  if (!state.syncScroll || state.view !== 'split') return;
  if (performance.now() < suppressSync) return;
  if (programmatic && programmatic.pane === pane) {
    if (Math.abs(pane.scrollTop - programmatic.top) < 2) return;
    programmatic = null;
  }

  const to = paneScrollTarget(pane);
  if (to) setPaneScroll(to, mapPaneScroll(pane, to));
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

  if (!state.syncScroll || roots.length < 2) {
    sample.scrollTo({ top: Math.max(0, positions[index] - 8), behavior: 'smooth' });
    return;
  }
  // 两栏各按自己的行位置平滑滚动；这段滚动由程序发起，期间先不联动，
  // 否则两侧会互相拽动。
  suppressSync = performance.now() + 900;
  for (const root of roots) {
    const offsets = root === sample ? positions : hunkHeadPositions(root);
    const offset = offsets[Math.min(index, offsets.length - 1)];
    if (offset === undefined) continue;
    root.scrollTo({ top: Math.max(0, offset - 8), behavior: 'smooth' });
  }
}

export { invalidatePaneMetrics, alignPanes, onPaneScroll, jumpHunk };
