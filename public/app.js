const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

const MAX_RENDERED_LINES = 12000;

const state = {
  data: null,
  view: localStorageGet('sdiff.view') || 'split',
  hideContext: localStorageGet('sdiff.hideContext') === '1',
  theme: localStorageGet('sdiff.theme') || 'auto',
  filter: '',
  current: -1,
};

function localStorageGet(key) {
  try { return localStorage.getItem(key); } catch { return null; }
}
function localStorageSet(key, value) {
  try { localStorage.setItem(key, value); } catch {}
}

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

    // Line comments
    let matchedComment = null;
    for (const prefix of lineComments) {
      if (code.startsWith(prefix, i)) { matchedComment = prefix; break; }
    }
    if (matchedComment) {
      out += `<span class="tok-com">${esc(code.slice(i))}</span>`;
      break;
    }
    // Block comment (single line only)
    if (ch === '/' && code[i + 1] === '*') {
      const end = code.indexOf('*/', i + 2);
      const stop = end < 0 ? n : end + 2;
      out += `<span class="tok-com">${esc(code.slice(i, stop))}</span>`;
      i = stop;
      continue;
    }
    // HTML comment
    if (lang === 'html' && code.startsWith('<!--', i)) {
      out += `<span class="tok-com">${esc(code.slice(i))}</span>`;
      break;
    }
    // Strings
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
    // Numbers
    if (/[0-9]/.test(ch) && !isWordChar(code[i - 1])) {
      let j = i + 1;
      while (j < n && /[0-9a-fA-FxX._]/.test(code[j])) j += 1;
      out += `<span class="tok-num">${esc(code.slice(i, j))}</span>`;
      i = j;
      continue;
    }
    // Identifiers / keywords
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
    // HTML tags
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

/** Wrap the changed middle part of a paired line with word-level marks. */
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

function renderUnified(file, lang, budget) {
  let html = '';
  for (const hunk of file.hunks) {
    html += `<div class="hunk-head">${esc(hunk.header)}</div>`;
    for (const line of hunk.lines) {
      if (budget.left <= 0) return { html, cut: true };
      budget.left -= 1;
      const cls = line.type === '+' ? 'add' : line.type === '-' ? 'del' : 'ctx';
      html +=
        `<div class="u-row ${cls}">` +
        `<span class="marker" aria-hidden="true">${line.type === '+' ? '+' : line.type === '-' ? '−' : ' '}</span>` +
        `<span class="no">${line.type === '+' ? '' : line.oldLine ?? ''}</span>` +
        `<span class="no">${line.type === '-' ? '' : line.newLine ?? ''}</span>` +
        `<span class="code">${renderCode(line.text, lang)}</span>` +
        `</div>`;
    }
  }
  return { html, cut: false };
}

function renderSplit(file, lang, budget) {
  let html = '';
  for (const hunk of file.hunks) {
    html += `<div class="hunk-head">${esc(hunk.header)}</div>`;
    for (const row of pairLines(hunk.lines)) {
      if (budget.left <= 0) return { html, cut: true };
      budget.left -= 1;
      const ctx = row.type === ' ' ? 'ctx' : '';
      const isPair = row.left?.type === '-' && row.right?.type === '+';
      const words = isPair ? withWordDiff(row.left.text, row.right.text) : null;

      const leftClass = row.left ? (row.left.type === '+' ? 'add' : row.left.type === '-' ? 'del' : 'ctx') : 'empty';
      const rightClass = row.right ? (row.right.type === '+' ? 'add' : row.right.type === '-' ? 'del' : 'ctx') : 'empty';

      const left = row.left
        ? `<div class="s-side ${leftClass}"><span class="no">${row.left.oldLine ?? ''}</span><span class="code">${
            words && words.changed
              ? renderCode(row.left.text, lang, { kind: 'del', head: words.oldHead, mid: words.oldMid, tail: words.oldTail })
              : renderCode(row.left.text, lang)
          }</span></div>`
        : `<div class="s-side ${leftClass}"><span class="no"></span><span class="code"></span></div>`;

      const right = row.right
        ? `<div class="s-side ${rightClass}"><span class="no">${row.right.newLine ?? ''}</span><span class="code">${
            words && words.changed
              ? renderCode(row.right.text, lang, { kind: 'add', head: words.newHead, mid: words.newMid, tail: words.newTail })
              : renderCode(row.right.text, lang)
          }</span></div>`
        : `<div class="s-side ${rightClass}"><span class="no"></span><span class="code"></span></div>`;

      html += `<div class="s-row ${ctx} ${isPair ? 'is-pair' : ''}">${left}${right}</div>`;
    }
  }
  return { html, cut: false };
}

function imageCompare(file, index) {
  const q = (side) =>
    `/api/raw?turn=${encodeURIComponent(state.data.turn.id)}&path=${encodeURIComponent(file.path)}&side=${side}`;
  const before = file.status !== 'A' ? `<figure><figcaption>变更前</figcaption><img src="${q('old')}" alt="变更前的 ${esc(file.path)}"></figure>` : '';
  const after = file.status !== 'D' ? `<figure><figcaption>变更后</figcaption><img src="${q('new')}" alt="变更后的 ${esc(file.path)}"></figure>` : '';
  return `<div class="file-note image-compare">${before}${after}</div>`;
}

function renderFile(file, index) {
  const lang = langOf(file.path);
  const budget = { left: MAX_RENDERED_LINES };
  let body = '';
  let cut = false;

  if (file.binary && !file.image) {
    body = `<p class="file-note">二进制文件已变更，无法显示文本差异。</p>`;
  } else if (file.image) {
    body = imageCompare(file, index);
  } else if (!file.hunks.length) {
    body = `<p class="file-note">${file.status === 'A' ? '新增文件' : file.status === 'D' ? '已删除文件' : '只有文件模式或权限变更'}，没有文本差异。</p>`;
  } else {
    const rendered = state.view === 'split' ? renderSplit(file, lang, budget) : renderUnified(file, lang, budget);
    body = `<div class="diff ${state.hideContext ? 'hide-context' : ''}">${rendered.html}</div>`;
    cut = rendered.cut;
    if (cut) {
      body += `<p class="file-note">文件过大，只显示前 ${MAX_RENDERED_LINES} 行差异。</p>`;
    }
  }

  const stat = file.binary
    ? '<span class="stat">二进制</span>'
    : `<span class="stat"><span class="add">+${file.insertions ?? 0}</span> <span class="del">−${file.deletions ?? 0}</span></span>`;

  return (
    `<article class="file" id="f-${index}">` +
    `<header class="file-head">` +
    `<span class="badge" data-status="${esc(file.status)}" aria-hidden="true">${esc(file.status)}</span>` +
    `<span class="visually-hidden">${esc(statusLabel(file))}：</span>` +
    `<span class="path" title="${esc(file.path)}">${esc(file.path)}</span>` +
    stat +
    `</header>` +
    `<div class="file-body">${body}</div>` +
    `</article>`
  );
}

function fileLabel(file) {
  const slash = file.path.lastIndexOf('/');
  return slash < 0
    ? { name: file.path, dir: '' }
    : { name: file.path.slice(slash + 1), dir: file.path.slice(0, slash) };
}

function renderSidebar() {
  const list = $('#file-list');
  const files = state.files || [];
  const filter = state.filter.trim().toLowerCase();
  const visible = files
    .map((file, index) => ({ file, index }))
    .filter(({ file }) => !filter || file.path.toLowerCase().includes(filter));

  list.innerHTML = visible
    .map(({ file, index }) => {
      const { name, dir } = fileLabel(file);
      const nums = file.binary
        ? '二进制'
        : `<span class="add">+${file.insertions ?? 0}</span> <span class="del">−${file.deletions ?? 0}</span>`;
      return (
        `<li><button type="button" class="file-item" data-index="${index}">` +
        `<span class="badge" data-status="${esc(file.status)}" aria-hidden="true">${esc(file.status)}</span>` +
        `<span><span class="name" title="${esc(file.path)}">${esc(name)}</span><br><span class="dir">${esc(dir)}</span></span>` +
        `<span class="nums">${nums}</span>` +
        `</button></li>`
      );
    })
    .join('');

  $('#file-count').textContent = filter
    ? `${visible.length} / ${files.length} 个文件`
    : `${files.length} 个文件`;

  state.visible = visible.map(({ index }) => index);

  for (const button of $$('.file-item', list)) {
    button.addEventListener('click', () => {
      const index = Number(button.dataset.index);
      selectFile(index, true);
    });
  }
}

function renderStats() {
  const summary = state.data?.summary || { files: 0, insertions: 0, deletions: 0 };
  const turn = state.data?.turn;
  const when = turn ? new Date(turn.startedAt).toLocaleString('zh-CN', { hour12: false }) : '';
  const label = turn?.label ? `<span class="pill">${esc(turn.label)}</span>` : '';
  $('#stats').innerHTML =
    label +
    `<span class="pill">${summary.files} 个文件</span>` +
    `<span class="pill add">+${summary.insertions}</span>` +
    `<span class="pill del">−${summary.deletions}</span>` +
    (when ? `<span class="pill">开始于 ${esc(when)}</span>` : '') +
    (state.data?.truncated ? `<span class="pill">差异过大，已截断</span>` : '');
}

function renderTurnSelect() {
  const select = $('#turn-select');
  const data = state.data;
  if (!data) return;
  const groups = data.projects || [];
  const options = [];
  for (const group of groups) {
    const opts = group.turns
      .map((turn) => {
        const when = new Date(turn.startedAt).toLocaleString('zh-CN', { hour12: false });
        const label = turn.label ? ` · ${turn.label}` : '';
        const stat = ` · ${turn.stats?.files || 0} 文件 +${turn.stats?.insertions || 0} −${turn.stats?.deletions || 0}`;
        const selected = turn.id === data.turn?.id ? ' selected' : '';
        return `<option value="${esc(turn.id)}"${selected}>${esc(when + label + stat)}</option>`;
      })
      .join('');
    options.push(`<optgroup label="${esc(group.name)}">${opts}</optgroup>`);
  }
  select.innerHTML = options.join('');
  select.value = data.turn?.id || '';
}

function renderAll() {
  const data = state.data;
  const empty = $('#empty');
  const body = $('#diff-body');
  const projectName = $('#project-name');

  if (!data || !data.turn) {
    projectName.textContent = '';
    $('#stats').innerHTML = '';
    $('#file-list').innerHTML = '';
    $('#file-count').textContent = '';
    $('#turn-select').innerHTML = '';
    body.innerHTML = '';
    empty.hidden = false;
    $('#empty-title').textContent = '还没有轮次';
    $('#empty-hint').textContent = '在编码前运行 sdiff begin，收尾运行 sdiff finish。';
    return;
  }

  projectName.textContent = data.project?.name || '';
  document.title = `${data.project?.name || 'Session Diff'} · 本回合变更`;

  const files = [...(data.files || [])].sort((a, b) =>
    a.path.localeCompare(b.path, 'en', { numeric: true, sensitivity: 'base' }),
  );
  state.files = files;

  renderTurnSelect();
  renderStats();
  renderSidebar();

  if (!files.length) {
    body.innerHTML = '';
    empty.hidden = false;
    $('#empty-title').textContent = '本轮没有文件变更';
    $('#empty-hint').textContent = '这一轮没有改动任何受跟踪的文件（被 .gitignore 忽略的文件不计入）。';
    return;
  }

  empty.hidden = true;
  body.innerHTML = files.map((file, index) => renderFile(file, index)).join('');
  state.current = -1;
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
  if (data.turn && pushUrl) {
    const url = new URL(location.href);
    url.searchParams.set('turn', data.turn.id);
    history.replaceState(null, '', url);
  }
  renderAll();
}

/* ------------------------------------------------------------------ */
/* Interactions                                                        */
/* ------------------------------------------------------------------ */

function selectFile(index, scroll) {
  const article = document.getElementById(`f-${index}`);
  if (!article) return;
  state.current = index;
  for (const button of $$('.file-item')) {
    const active = Number(button.dataset.index) === index;
    button.setAttribute('aria-current', active ? 'true' : 'false');
  }
  if (scroll) article.scrollIntoView({ block: 'start' });
  setLive(`${state.files?.[index]?.path || ''}`);
}

function moveFile(delta) {
  const files = state.files || [];
  if (!files.length) return;
  const list = state.visible?.length ? state.visible : files.map((_, i) => i);
  const pos = list.indexOf(state.current);
  const nextPos = Math.min(list.length - 1, Math.max(0, pos + delta));
  selectFile(list[nextPos], true);
}

function jumpHunk(delta) {
  const heads = $$('.hunk-head');
  if (!heads.length) return;
  const top = $('#diff').scrollTop;
  const positions = heads.map((h) => h.offsetTop);
  let target = -1;
  if (delta > 0) target = positions.findIndex((p) => p > top + 8);
  else target = positions.findLastIndex((p) => p < top - 8);
  if (target < 0) target = delta > 0 ? positions.length - 1 : 0;
  $('#diff').scrollTo({ top: positions[target] - 8, behavior: 'smooth' });
}

function setView(view) {
  state.view = view;
  localStorageSet('sdiff.view', view);
  $('#view-split').setAttribute('aria-pressed', String(view === 'split'));
  $('#view-unified').setAttribute('aria-pressed', String(view === 'unified'));
  renderAll();
}

function toggleContext() {
  state.hideContext = !state.hideContext;
  localStorageSet('sdiff.hideContext', state.hideContext ? '1' : '0');
  $('#toggle-context').setAttribute('aria-pressed', String(state.hideContext));
  for (const diff of $$('.diff')) diff.classList.toggle('hide-context', state.hideContext);
}

function applyTheme() {
  if (state.theme === 'auto') delete document.documentElement.dataset.theme;
  else document.documentElement.dataset.theme = state.theme;
  localStorageSet('sdiff.theme', state.theme);
  const labels = { auto: '主题：自动', light: '主题：浅色', dark: '主题：深色' };
  $('#toggle-theme').textContent = labels[state.theme];
  $('#toggle-theme').setAttribute('aria-pressed', String(state.theme !== 'auto'));
}

function cycleTheme() {
  state.theme = state.theme === 'auto' ? 'dark' : state.theme === 'dark' ? 'light' : 'auto';
  applyTheme();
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

function bindEvents() {
  $('#turn-select').addEventListener('change', (event) => {
    load(event.target.value).catch((err) => showToast(`加载失败：${err.message}`));
  });
  $('#view-split').addEventListener('click', () => setView('split'));
  $('#view-unified').addEventListener('click', () => setView('unified'));
  $('#toggle-context').addEventListener('click', toggleContext);
  $('#toggle-theme').addEventListener('click', cycleTheme);
  $('#file-filter').addEventListener('input', (event) => {
    state.filter = event.target.value;
    renderSidebar();
  });

  document.addEventListener('keydown', (event) => {
    if (event.metaKey || event.ctrlKey || event.altKey) return;
    if (event.target.closest('input, select, textarea')) return;
    switch (event.key) {
      case 'j': case 'ArrowDown': event.preventDefault(); moveFile(1); break;
      case 'k': case 'ArrowUp': event.preventDefault(); moveFile(-1); break;
      case ']': event.preventDefault(); jumpHunk(1); break;
      case '[': event.preventDefault(); jumpHunk(-1); break;
      case 'v': event.preventDefault(); setView(state.view === 'split' ? 'unified' : 'split'); break;
      case 'h': event.preventDefault(); toggleContext(); break;
      case 't': event.preventDefault(); cycleTheme(); break;
      case '/': event.preventDefault(); $('#file-filter').focus(); break;
      default: break;
    }
  });
}

function init() {
  applyTheme();
  $('#view-split').setAttribute('aria-pressed', String(state.view === 'split'));
  $('#view-unified').setAttribute('aria-pressed', String(state.view === 'unified'));
  $('#toggle-context').setAttribute('aria-pressed', String(state.hideContext));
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
