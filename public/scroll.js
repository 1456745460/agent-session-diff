import { $, $$, state } from './state.js';

let paneMetricsCache = null;
let activePane = null;
let programmatic = null;
let programmaticTimer = 0;
let suppressSync = 0;

function invalidatePaneMetrics() {
  paneMetricsCache = null;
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
  for (const child of el.children) {
    const rect = child.getBoundingClientRect();
    // 「收起未更改」用 display:none 藏行，这些行不占高度、rect 全为 0；
    // 两栏隐藏的是同一批行，跳过它们后两侧的行索引仍然一一对应。
    if (rect.width === 0 && rect.height === 0) continue;
    tops.push(rect.top - origin);
    heights.push(rect.height);
  }
  const metrics = { tops, heights };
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
  const heads = root.querySelector('[data-chunk]') ? $$('.chunk-anchor', root) : $$('.hunk-head, .hunk-start', root);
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
