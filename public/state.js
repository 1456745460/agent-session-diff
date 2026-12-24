const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];


const FONT_SIZE_MIN = 10;
const FONT_SIZE_MAX = 20;
const DEFAULT_FONT_FAMILY = '.AppleSystemUIFont';
const DEFAULT_FONT_SIZE = 14;
const SIDEBAR_MIN = 200;
const SIDEBAR_MAX = 640;

const FONT_STACKS = {
  '.AppleSystemUIFont': '.AppleSystemUIFont, -apple-system, BlinkMacSystemFont, system-ui, sans-serif',
  'system-ui': 'system-ui, -apple-system, BlinkMacSystemFont, sans-serif',
  '-apple-system': '-apple-system, BlinkMacSystemFont, system-ui, sans-serif',
  'SF Mono': '"SF Mono", Menlo, Monaco, monospace',
  'Menlo': 'Menlo, Monaco, monospace',
  'Monaco': 'Monaco, Menlo, monospace',
  'JetBrains Mono': '"JetBrains Mono", Menlo, monospace',
  'Fira Code': '"Fira Code", Menlo, monospace',
  'Source Code Pro': '"Source Code Pro", Menlo, monospace',
  'Cascadia Code': '"Cascadia Code", Menlo, monospace',
  'Courier New': '"Courier New", Courier, monospace',
  'PingFang SC': '"PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif',
  'Hiragino Sans GB': '"Hiragino Sans GB", "PingFang SC", "Microsoft YaHei", sans-serif',
  'Microsoft YaHei': '"Microsoft YaHei", "PingFang SC", sans-serif',
  'monospace': 'monospace',
};

function localStorageGet(key) {
  try { return localStorage.getItem(key); } catch { return null; }
}
function localStorageSet(key, value) {
  try { localStorage.setItem(key, value); } catch {}
}

function clampFontSize(value) {
  const n = Number.parseInt(value, 10);
  if (!Number.isFinite(n)) return DEFAULT_FONT_SIZE;
  return Math.min(FONT_SIZE_MAX, Math.max(FONT_SIZE_MIN, n));
}

function clampSidebarWidth(value) {
  const n = Number.parseInt(value, 10);
  if (!Number.isFinite(n)) return 300;
  return Math.min(SIDEBAR_MAX, Math.max(SIDEBAR_MIN, n));
}

const state = {
  data: null,
  files: [],
  reviewed: new Set(),
  ignore: false,
  tree: false,
  view: localStorageGet('sdiff.view') || 'split',
  hideContext: localStorageGet('sdiff.hideContext') === '1',
  syncScroll: localStorageGet('sdiff.syncScroll') !== '0',
  showLineNo: localStorageGet('sdiff.showLineNo') !== '0',
  showPath: localStorageGet('sdiff.showPath') !== '0',
  fontFamily: localStorageGet('sdiff.fontFamily') || DEFAULT_FONT_FAMILY,
  fontSize: clampFontSize(localStorageGet('sdiff.fontSize') || String(DEFAULT_FONT_SIZE)),
  sidebarWidth: clampSidebarWidth(localStorageGet('sdiff.sidebarWidth') || '300'),
  filter: '',
  current: -1,
  cleaning: false,
};

export { $, $$, state, localStorageGet, localStorageSet, FONT_STACKS, clampSidebarWidth, clampFontSize, DEFAULT_FONT_FAMILY };
