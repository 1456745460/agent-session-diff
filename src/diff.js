const IMAGE_EXT = new Set([
  '.png', '.jpg', '.jpeg', '.gif', '.webp', '.avif', '.bmp', '.ico', '.svg',
]);

export function isImagePath(filePath) {
  const dot = filePath.lastIndexOf('.');
  return dot >= 0 && IMAGE_EXT.has(filePath.slice(dot).toLowerCase());
}

/** Decode git's C-style quoted path (only when it starts with a quote). */
function unquoteGitPath(raw) {
  if (!raw || !raw.startsWith('"')) return raw;
  const body = raw.slice(1, -1);
  const bytes = [];
  for (let i = 0; i < body.length; i += 1) {
    const ch = body[i];
    if (ch !== '\\') {
      bytes.push(...Buffer.from(ch, 'utf8'));
      continue;
    }
    const next = body[++i];
    if (next === undefined) break;
    if (next >= '0' && next <= '7') {
      let oct = next;
      while (oct.length < 3 && body[i + 1] >= '0' && body[i + 1] <= '7') oct += body[++i];
      bytes.push(parseInt(oct, 8));
    } else {
      const map = { n: 10, t: 9, r: 13, b: 8, f: 12, v: 11, '\\': 92, '"': 34 };
      bytes.push(map[next] ?? next.charCodeAt(0));
    }
  }
  return Buffer.from(bytes).toString('utf8');
}

function stripPrefix(p) {
  const clean = unquoteGitPath(p);
  return clean.replace(/^[ab]\//, '');
}

function parseHunkHeader(line) {
  // @@ -12,5 +12,7 @@ optional section heading
  const m = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@ ?(.*)$/.exec(line);
  if (!m) return null;
  return {
    header: line,
    oldStart: Number(m[1]),
    oldLines: m[2] === undefined ? 1 : Number(m[2]),
    newStart: Number(m[3]),
    newLines: m[4] === undefined ? 1 : Number(m[4]),
    section: m[5] || '',
    lines: [],
  };
}

/**
 * Parse a `git diff` patch into a file list with hunks and line numbers.
 * Never throws on unknown lines — unknown metadata is kept as `meta`.
 */
export function parsePatch(patch, { maxFiles = 4000, maxLinesPerFile = 20000, metadataOnly = false } = {}) {
  const files = [];
  let file = null;
  let hunk = null;
  let oldLine = 0;
  let newLine = 0;
  let truncated = false;
  let displayed = 0;

  const finishFile = () => {
    if (!file) return;
    if (!file.path) file.path = file.newPath || file.oldPath || '';
    if (!file.oldPath) file.oldPath = file.path;
    file.image = isImagePath(file.path);
    if (file.status === 'A') delete file.oldPath;
    file.hunks = file.hunks.filter((h) => h.lines.length > 0);
    delete file.newPath;
    files.push(file);
    file = null;
    hunk = null;
  };

  const lines = patch.split('\n');
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    // A trailing newline in the patch must not become an extra context line.
    if (i === lines.length - 1 && line === '') break;

    if (line.startsWith('diff --git ')) {
      finishFile();
      if (files.length >= maxFiles) {
        truncated = true;
        break;
      }
      displayed = 0;
      file = { insertions: 0, deletions: 0, path: '', oldPath: '', newPath: '', status: 'M', binary: false, hunks: [], meta: [] };
      const paths = /^diff --git (.+?) ("?b\/.*)$/.exec(line);
      if (paths) {
        file.oldPath = stripPrefix(paths[1]);
        file.newPath = stripPrefix(paths[2]);
      }
      hunk = null;
      continue;
    }
    if (!file) continue;

    if (line.startsWith('new file mode ')) { file.status = 'A'; continue; }
    if (line.startsWith('deleted file mode ')) { file.status = 'D'; continue; }
    if (line.startsWith('similarity index ')) continue;
    if (line.startsWith('rename from ')) { file.oldPath = unquoteGitPath(line.slice(12)); file.status = 'R'; continue; }
    if (line.startsWith('rename to ')) { file.newPath = unquoteGitPath(line.slice(10)); file.status = 'R'; continue; }
    if (line.startsWith('copy from ')) { file.oldPath = unquoteGitPath(line.slice(10)); file.status = 'C'; continue; }
    if (line.startsWith('copy to ')) { file.newPath = unquoteGitPath(line.slice(8)); file.status = 'C'; continue; }
    if (line.startsWith('index ')) continue;
    if (!hunk && line.startsWith('--- ')) {
      const p = line.slice(4).replace(/\t$/, '');
      if (p !== '/dev/null') file.oldPath = stripPrefix(p);
      continue;
    }
    if (!hunk && line.startsWith('+++ ')) {
      const p = line.slice(4).replace(/\t$/, '');
      if (p !== '/dev/null') file.newPath = stripPrefix(p);
      continue;
    }
    if (line.startsWith('Binary files ')) { file.binary = true; continue; }
    if (line.startsWith('GIT binary patch')) { file.binary = true; continue; }
    if (line.startsWith('@@')) {
      hunk = parseHunkHeader(line);
      if (hunk) {
        oldLine = hunk.oldStart;
        newLine = hunk.newStart;
        if (!metadataOnly) file.hunks.push(hunk);
      }
      continue;
    }

    if (!hunk) {
      // Metadata we don't model (mode changes, etc.) — keep for debugging.
      if (line.startsWith('old mode') || line.startsWith('new mode')) file.meta.push(line);
      continue;
    }

    if (line.startsWith('\\')) {
      const last = hunk.lines[hunk.lines.length - 1];
      if (last) last.noNewline = true;
      continue;
    }

    if (line[0] === '+') file.insertions++;
    if (line[0] === '-') file.deletions++;
    if (displayed++ >= maxLinesPerFile) {
      file.truncated = true;
      truncated = true;
      continue;
    }

    if (metadataOnly) continue;
    const marker = line[0] || ' ';
    const text = line.slice(1);
    if (marker === '+') {
      hunk.lines.push({ type: '+', text, newLine });
      newLine += 1;
    } else if (marker === '-') {
      hunk.lines.push({ type: '-', text, oldLine });
      oldLine += 1;
    } else if (marker === ' ' || line === '') {
      hunk.lines.push({ type: ' ', text, oldLine, newLine });
      oldLine += 1;
      newLine += 1;
    }
  }
  finishFile();

  const summary = files.reduce(
    (acc, f) => {
      acc.files += 1;
      acc.insertions += f.insertions || 0;
      acc.deletions += f.deletions || 0;
      return acc;
    },
    { files: 0, insertions: 0, deletions: 0 },
  );

  return { files, summary, truncated };
}

/**
 * Pair deletions with additions inside a hunk so a side-by-side view can show
 * them on the same row. Unbalanced runs leave empty cells on one side.
 */
export function pairHunkLines(hunkLines) {
  const rows = [];
  let i = 0;
  while (i < hunkLines.length) {
    const line = hunkLines[i];
    if (line.type === ' ') {
      rows.push({ left: line, right: line, type: ' ' });
      i += 1;
      continue;
    }
    const dels = [];
    const adds = [];
    while (i < hunkLines.length && hunkLines[i].type === '-') dels.push(hunkLines[i++]);
    while (i < hunkLines.length && hunkLines[i].type === '+') adds.push(hunkLines[i++]);
    if (!dels.length && !adds.length) {
      // Defensive: an unexpected marker should never loop forever.
      rows.push({ left: hunkLines[i], right: null, type: hunkLines[i].type });
      i += 1;
      continue;
    }
    const n = Math.max(dels.length, adds.length);
    for (let k = 0; k < n; k += 1) {
      rows.push({ left: dels[k] || null, right: adds[k] || null, type: '±' });
    }
  }
  return rows;
}

/** Trim the common prefix/suffix of two changed lines (cheap word-level diff). */
export function inlineChange(oldText, newText) {
  let start = 0;
  const max = Math.min(oldText.length, newText.length);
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
