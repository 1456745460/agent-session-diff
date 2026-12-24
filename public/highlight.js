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

export { esc, langOf, renderCode, withWordDiff };
