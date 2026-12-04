import { expandToFullFile } from './full-file.js';

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

const MAX_RENDERED_LINES = 12000;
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

/* ------------------------------------------------------------------ */
/* Escaping + syntax highlighting                                      */
/* ------------------------------------------------------------------ */

const ESC = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ESC[c]);

const KW = {
  js: 'as async await break case catch class const continue debugger default delete do else export extends finally for from function get if implements import in instanceof interface let new of package private protected public readonly return set static super switch this throw try typeof var void while with yield true false null undefined'.split(' '),
  ts: 'abstract any as asserts async await boolean break case catch class const constructor continue declare default delete do else enum export extends false finally for from function get if implements import in infer instanceof interface is keyof let module namespace never new null number object of package private protected public readonly return satisfies set static string super switch symbol this throw true try type typeof undefined unique unknown var void while yield'.split(' '),
  py: 'and as assert async await break class continue def del elif else except False finally for from global if import in is lambda None nonlocal not or pass raise return True try while with yield match case'.split(' '),
  java: 'abstract assert boolean break byte case catch char class const continue default do double else enum extends final finally float for goto if implements import instanceof int interface long native new package private protected public return short static strictfp super switch synchronized this throw throws transient try void volatile while var record sealed permits yield true false null'.split(' '),
  go: 'break case chan const continue default defer else fallthrough for func go goto if import interface map package range return select struct switch type var true false nil iota'.split(' '),
  rs: 'as async await break const continue crate dyn else enum extern false fn for if impl in let loop match mod move mut pub ref return self Self static struct super trait true type unsafe use where while'.split(' '),
  c: 'auto break case char const continue default do double else enum extern float for goto if inline int long register restrict return short signed sizeof static struct switch typedef union unsigned void volatile while true false null NULL'.split(' '),
  css: 'important media supports keyframes import from to and not only screen print hover focus active root'.split(' '),
  sh: 'if then else elif fi for while until do done case esac function in return local export readonly declare unset set shift break continue true false'.split(' '),
  yaml: 'true false null yes no on off'.split(' '),
  sql: 'select from where and or not insert into values update set delete create table alter drop index join left right inner outer on group by order having limit offset union all distinct as is null like in exists case when then else end'.split(' '),
  json: 'true false null'.split(' '),
  md: [].concat(),
};

const LANG_BY_EXT = {
  js: 'js', mjs: 'js', cjs: 'js', jsx: 'js', ts: 'ts', tsx: 'ts', mts: 'ts', cts: 'ts',
  py: 'py', java: 'java', go: 'go', rs: 'rs', c: 'c', h: 'c', cc: 'c', cpp: 'c', hpp: 'c', m: 'c', mm: 'c',
  css: 'css', scss: 'css', less: 'css', sh: 'sh', bash: 'sh', zsh: 'sh', fish: 'sh',
  yml: 'yaml', yaml: 'yaml', toml: 'yaml', ini: 'yaml',
  json: 'json', jsonc: 'json', json5: 'json',
  sql: 'sql', md: 'md', markdown: 'md', mdx: 'md',
  html: 'html', htm: 'html', vue: 'html', svelte: 'html', xml: 'html', svg: 'html',
  php: 'js', rb: 'py', kt: 'java', scala: 'java', swift: 'java', cs: 'java', dart: 'java',
};

const LINE_COMMENT = {
  js: ['//'], ts: ['//'], py: ['#'], java: ['//'], go: ['//'], rs: ['//'], c: ['//'],
  css: [], sh: ['#'], yaml: ['#'], sql: ['--'], json: [], md: [], html: [],
};

const STRING_QUOTES = {
  js: ['"', "'", '`'], ts: ['"', "'", '`'], py: ['"', "'"], java: ['"', "'"], go: ['"', '`'],
  rs: ['"'], c: ['"', "'"], css: ['"', "'"], sh: ['"', "'"], yaml: ['"', "'"], sql: ["'", '"'],
  json: ['"'], md: [], html: [], php: ['"', "'"], rb: ['"', "'"],
};

function langOf(filePath) {
  const base = String(filePath || '').split('/').pop() || '';
  if (base === 'Dockerfile' || base === 'Makefile') return 'sh';
  const dot = base.lastIndexOf('.');
  if (dot < 0) return null;
  return LANG_BY_EXT[base.slice(dot + 1).toLowerCase()] || null;
}

function isWordChar(ch) {
  return /[A-Za-z0-9_$]/.test(ch || '');
}

/** Tokenize a single line and return safe HTML. */
function highlight(code, lang) {
  if (!lang) return esc(code);
  const kw = new Set(KW[lang] || []);
  const lineComments = LINE_COMMENT[lang] || [];
  const quotes = STRING_QUOTES[lang] || [];
  let out = '';
  let i = 0;
  const n = code.length;

  while (i < n) {
    const ch = code[i];

    let matchedComment = null;
    for (const prefix of lineComments) {
      if (code.startsWith(prefix, i)) { matchedComment = prefix; break; }
    }
    if (matchedComment) {
      out += `<span class="tok-com">${esc(code.slice(i))}</span>`;
      break;
    }
    if (ch === '/' && code[i + 1] === '*') {
      const end = code.indexOf('*/', i + 2);
      const stop = end < 0 ? n : end + 2;
      out += `<span class="tok-com">${esc(code.slice(i, stop))}</span>`;
      i = stop;
      continue;
    }
    if (lang === 'html' && code.startsWith('<!--', i)) {
      out += `<span class="tok-com">${esc(code.slice(i))}</span>`;
      break;
    }
    if (quotes.includes(ch)) {
      let j = i + 1;
      while (j < n) {
        if (code[j] === '\\') { j += 2; continue; }
        if (code[j] === ch) { j += 1; break; }
        j += 1;
      }
      out += `<span class="tok-str">${esc(code.slice(i, j))}</span>`;
      i = j;
      continue;
    }
    if (/[0-9]/.test(ch) && !isWordChar(code[i - 1])) {
      let j = i + 1;
      while (j < n && /[0-9a-fA-FxX._]/.test(code[j])) j += 1;
      out += `<span class="tok-num">${esc(code.slice(i, j))}</span>`;
      i = j;
      continue;
    }
    if (/[A-Za-z_$]/.test(ch)) {
      let j = i + 1;
      while (j < n && isWordChar(code[j])) j += 1;
      const word = code.slice(i, j);
      if (kw.has(word)) {
        out += `<span class="tok-kw">${esc(word)}</span>`;
      } else if (code[j] === '(') {
        out += `<span class="tok-fn">${esc(word)}</span>`;
      } else if (/^[A-Z][A-Za-z0-9_$]*$/.test(word)) {
        out += `<span class="tok-type">${esc(word)}</span>`;
      } else {
        out += esc(word);
      }
      i = j;
      continue;
    }
    if (lang === 'html' && ch === '<') {
      const m = /^<\/?[A-Za-z][\w:-]*/.exec(code.slice(i));
      if (m) {
        out += `<span class="tok-tag">${esc(m[0])}</span>`;
        i += m[0].length;
        continue;
      }
    }
    out += esc(ch);
    i += 1;
  }
  return out;
}

function withWordDiff(oldText, newText) {
  const max = Math.min(oldText.length, newText.length);
  let start = 0;
  while (start < max && oldText[start] === newText[start]) start += 1;
  let endOld = oldText.length;
  let endNew = newText.length;
  while (endOld > start && endNew > start && oldText[endOld - 1] === newText[endNew - 1]) {
    endOld -= 1;
    endNew -= 1;
  }
  return {
    oldHead: oldText.slice(0, start),
    oldMid: oldText.slice(start, endOld),
    oldTail: oldText.slice(endOld),
    newHead: newText.slice(0, start),
    newMid: newText.slice(start, endNew),
    newTail: newText.slice(endNew),
    changed: oldText.slice(start, endOld) !== newText.slice(start, endNew),
  };
}

function renderCode(text, lang, wordPart) {
  if (!wordPart) return highlight(text, lang);
  const parts = [];
  if (wordPart.head) parts.push(highlight(wordPart.head, lang));
  if (wordPart.mid) parts.push(`<span class="wd-${wordPart.kind}">${esc(wordPart.mid)}</span>`);
  if (wordPart.tail) parts.push(highlight(wordPart.tail, lang));
  return parts.join('');
}

/* ------------------------------------------------------------------ */
/* Rendering                                                           */
/* ------------------------------------------------------------------ */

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

function renderUnified(hunks, lang, budget) {
  let html = '';
  for (const hunk of hunks) {
    if (hunk.header) html += `<div class="hunk-head">${esc(hunk.header)}</div>`;
    for (const line of hunk.lines) {
      if (budget.left <= 0) return { html, cut: true };
      budget.left -= 1;
      const cls = line.type === '+' ? 'add' : line.type === '-' ? 'del' : 'ctx';
      html +=
        `<div class="u-row ${cls}${line.start ? ' hunk-start' : ''}">` +
        `<span class="marker" aria-hidden="true">${line.type === '+' ? '+' : line.type === '-' ? '−' : ' '}</span>` +
        `<span class="no">${line.type === '+' ? '' : line.oldLine ?? ''}</span>` +
        `<span class="no">${line.type === '-' ? '' : line.newLine ?? ''}</span>` +
        `<span class="code">${renderCode(line.text, lang)}</span>` +
        `</div>`;
    }
  }
  return { html, cut: false };
}

/**
 * 并排视图的两栏始终是两个独立滚动区，各有自己的滚动条；「同步滚动」只决定
 * 滚动时两栏是否联动，不改布局。两侧子元素一一对应（每个 hunk head 和每个配对
 * 行左右各出一份），联动时按子元素索引做锚点对齐，长行换行不会累积错位。
 */
function renderSplitPanes(hunks, lang, budget) {
  let left = '';
  let right = '';
  let cut = false;
  for (const hunk of hunks) {
    const head = hunk.header ? `<div class="hunk-head">${esc(hunk.header)}</div>` : '';
    left += head;
    right += head;
    for (const row of pairLines(hunk.lines)) {
      if (budget.left <= 0) {
        cut = true;
        break;
      }
      budget.left -= 1;
      const parts = splitRowParts(row, lang);
      const start = row.left?.start || row.right?.start ? ' hunk-start' : '';
      left += `<div class="s-row ${parts.ctx}${parts.isPair ? ' is-pair' : ''}${start}">${parts.left}</div>`;
      right += `<div class="s-row ${parts.ctx}${parts.isPair ? ' is-pair' : ''}${start}">${parts.right}</div>`;
    }
    if (cut) break;
  }
  return {
    html:
      `<div class="split-panes">` +
      `<div class="split-col"><div class="pane-label">编码前</div><div class="diff-scroll" data-side="old">${left}</div></div>` +
      `<div class="split-col"><div class="pane-label">改完后</div><div class="diff-scroll" data-side="new">${right}</div></div>` +
      `</div>`,
    cut,
  };
}

function imageCompare(file) {
  const q = (side) =>
    `/api/raw?turn=${encodeURIComponent(state.data.turn.id)}&path=${encodeURIComponent(file.path)}&side=${side}&root=${file.root || 0}`;
  const before = file.status !== 'A' ? `<figure><figcaption>编码前</figcaption><img src="${q('old')}" alt="变更前的 ${esc(file.path)}"></figure>` : '';
  const after = file.status !== 'D' ? `<figure><figcaption>改完后</figcaption><img src="${q('new')}" alt="变更后的 ${esc(file.path)}"></figure>` : '';
  return `<div class="file-note image-compare">${before}${after}</div>`;
}

function canExpand(file) {
  return Boolean(file) && !file.binary && !file.image && Boolean(file.hunks?.length);
}

function renderFileBody(file) {
  const lang = langOf(file.path);
  const budget = { left: MAX_RENDERED_LINES };
  const full = !state.hideContext && file.full;
  const hunks = full ? file.full.hunks : file.hunks;
  let body = '';
  let cut = false;

  if (file.binary && !file.image) {
    body = `<p class="file-note">二进制文件已变更，无法显示文本差异。</p>`;
  } else if (file.image) {
    body = imageCompare(file);
  } else if (!file.hunks.length) {
    body = `<p class="file-note">${file.status === 'A' ? '新增文件' : file.status === 'D' ? '已删除文件' : '只有文件模式或权限变更'}，没有文本差异。</p>`;
  } else if (state.view === 'unified') {
    const rendered = renderUnified(hunks, lang, budget);
    body = `<div class="diff ${state.hideContext ? 'hide-context' : ''}">${rendered.html}</div>`;
    cut = rendered.cut;
  } else {
    const rendered = renderSplitPanes(hunks, lang, budget);
    body = `<div class="diff ${state.hideContext ? 'hide-context' : ''}">${rendered.html}</div>`;
    cut = rendered.cut;
  }

  if (cut) {
    body += `<p class="file-note">文件过大，只显示前 ${MAX_RENDERED_LINES} 行。</p>`;
  }
  if (canExpand(file) && !state.hideContext) {
    if (file.fullFailed) body += `<p class="file-note">无法读取完整文件，已按差异块显示。</p>`;
    else if (!file.full) body = `<p class="file-note">正在读取完整文件…</p>${body}`;
  }
  return body;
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
  const visible = files
    .map((file, index) => ({ file, index }))
    .filter(({ file }) => !filter || file.path.toLowerCase().includes(filter));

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
    for (const { file, index } of items) {
      // The sidebar never shows a directory: the full path lives in the title
      // and above the code, so same-named files stay distinguishable there.
      const name = fileName(file);
      const nums = file.binary
        ? '二进制'
        : `<span class="add">+${file.insertions ?? 0}</span> <span class="del">−${file.deletions ?? 0}</span>`;
      const current = index === state.current ? ' aria-current="true"' : '';
      const title = multiRoot ? `${root.name || ''} · ${absolutePath(file)}` : absolutePath(file);
      parts.push(
        `<li><button type="button" class="file-item" data-index="${index}"${current}>` +
        `<span class="badge" data-status="${esc(file.status)}" role="img" aria-label="${esc(statusName(file))}"></span>` +
        `<span class="name" title="${esc(title)}">${esc(name)}</span>` +
        `<span class="nums">${nums}</span>` +
        `</button></li>`,
      );
    }
  }
  list.innerHTML = parts.join('');

  const summary = state.data?.summary || { files: 0, insertions: 0, deletions: 0 };
  $('#file-count').textContent = filter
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

function renderTurnSelect() {
  const select = $('#turn-select');
  const data = state.data;
  if (!data) return;
  const groups = data.projects || [];
  const options = [];
  let selectedParts = null;
  for (const group of groups) {
    const opts = group.turns
      .map((turn) => {
        const when = new Date(turn.startedAt).toLocaleString('zh-CN', { hour12: false, hour: '2-digit', minute: '2-digit' });
        const stats = `${turn.stats?.files || 0} 文件 +${turn.stats?.insertions || 0} −${turn.stats?.deletions || 0}`;
        const label = (turn.label || '').trim();
        const projects = (turn.roots || 1) > 1 ? `${turn.roots} 个项目` : '';
        const text = [when, group.name, projects, stats, label].filter(Boolean).join(' · ');
        if (turn.id === data.turn?.id) selectedParts = { when, project: group.name || '', projects, stats, label };
        const selected = turn.id === data.turn?.id ? ' selected' : '';
        return `<option value="${esc(turn.id)}"${selected}>${esc(text)}</option>`;
      })
      .join('');
    options.push(`<optgroup label="${esc(group.name)}">${opts}</optgroup>`);
  }
  select.innerHTML = options.join('');
  select.value = data.turn?.id || '';
  renderTurnFace(selectedParts || { label: select.selectedOptions?.[0]?.textContent?.trim() || '' });
}

/**
 * The round picker keeps the native <select> for free keyboard and screen
 * reader support; this face only paints it. Time, project and stats never
 * shrink, the turn label takes the rest and ends in an ellipsis.
 */
function renderTurnFace(parts) {
  const face = $('#turn-face-text');
  const picker = $('#turn-picker');
  if (!parts || !(parts.when || parts.label)) {
    face.textContent = parts?.label || '';
    picker.title = parts?.label || '';
    return;
  }
  const segments = [];
  const add = (cls, text) => {
    if (text) segments.push(`<span class="${cls}">${esc(text)}</span>`);
  };
  add('turn-face-when', parts.when);
  if (parts.project) segments.push('<span class="turn-face-sep">·</span>');
  add('turn-face-project', parts.project);
  if (parts.projects) segments.push('<span class="turn-face-sep">·</span>');
  add('turn-face-project', parts.projects);
  if (parts.stats) segments.push('<span class="turn-face-sep">·</span>');
  add('turn-face-stats', parts.stats);
  if (parts.label) segments.push('<span class="turn-face-sep">·</span>');
  add('turn-face-label', parts.label);
  face.innerHTML = segments.join('');
  picker.title = [parts.when, parts.project, parts.projects, parts.stats, parts.label].filter(Boolean).join(' · ');
}

function renderSummary() {
  const turn = state.data?.turn;
  const text = (turn?.label || '').trim() || '暂无改动概括';
  $('#session-summary').textContent = text;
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
  body.innerHTML = renderFileBody(file);
  body.classList.toggle('is-split', Boolean(body.querySelector('.split-panes')));
  invalidatePaneMetrics();
  if (snapshot) restoreScroll(snapshot);
  else body.scrollTop = 0;
  if (!state.hideContext) ensureFullFile(state.current);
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

  const files = [...(data.files || [])].sort((a, b) =>
    (a.root || 0) - (b.root || 0) ||
    a.path.localeCompare(b.path, 'en', { numeric: true, sensitivity: 'base' }),
  );
  state.files = files;

  renderTurnSelect();
  renderSummary();
  renderSidebar();

  if (!files.length) {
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

async function api(pathname) {
  const res = await fetch(pathname, { headers: { accept: 'application/json' } });
  if (!res.ok) throw new Error(`${res.status} ${res.statusText}`);
  return res.json();
}

async function load(turnId, { pushUrl = true } = {}) {
  const query = new URLSearchParams();
  if (turnId) query.set('turn', turnId);
  const data = await api(`/api/bootstrap?${query}`);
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

const blobTextCache = new Map();

function blobText(turnId, filePath, side, root = 0) {
  const key = `${turnId}\u0000${filePath}\u0000${side}\u0000${root}`;
  if (!blobTextCache.has(key)) {
    const query = new URLSearchParams({ turn: turnId, path: filePath, side, root: String(root) });
    blobTextCache.set(key, api(`/api/file?${query}`).then((data) => data.text ?? '').catch(() => null));
  }
  return blobTextCache.get(key);
}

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
  if (!turn || !canExpand(file) || file.full || file.fullFailed || file.fullLoading) return;
  file.fullLoading = true;
  const [oldText, newText] = await Promise.all([
    file.status === 'A' ? '' : blobText(turn.id, file.oldPath || file.path, 'old', file.root || 0),
    file.status === 'D' ? '' : blobText(turn.id, file.path, 'new', file.root || 0),
  ]);
  file.fullLoading = false;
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
  state.current = index;
  renderSidebar();
  renderDiff();
  setLive(files[index].path);
}

function moveFile(delta) {
  const files = state.files || [];
  if (!files.length) return;
  const list = state.visible?.length ? state.visible : files.map((_, i) => i);
  const pos = list.indexOf(state.current);
  const nextPos = Math.min(list.length - 1, Math.max(0, (pos < 0 ? 0 : pos) + delta));
  selectFile(list[nextPos]);
}

/* 并排两栏的滚动：两个独立滚动条，同步开关只决定是否联动。 */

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
  const heads = $$('.hunk-head, .hunk-start', root);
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
