/**
 * Turn a per-file diff into a whole-file view.
 *
 * A patch only carries a few context lines around each change. Expanding it
 * needs the full old/new blob text: unchanged runs come from the blobs, changed
 * lines keep the patch's +/− marks and exact line numbers. The result has the
 * same shape as `file.hunks`, so the diff renderers run unchanged.
 *
 * Every hunk is validated against the blob line counts. When anything does not
 * line up (a truncated payload, a file the API could not read, CRLF drift), the
 * function returns null and the caller keeps the compact hunk view.
 */

/** Split blob text into lines, dropping the empty tail a trailing newline leaves. */
export function fileLines(text) {
  if (typeof text !== 'string') return null;
  const lines = text.split('\n');
  if (lines.length && lines[lines.length - 1] === '') lines.pop();
  return lines;
}

function contextRun(oldLines, newLines, oldNext, newNext, count) {
  const lines = [];
  for (let i = 0; i < count; i += 1) {
    if (oldNext + i >= oldLines.length || newNext + i >= newLines.length) return null;
    lines.push({
      type: ' ',
      text: oldLines[oldNext + i],
      oldLine: oldNext + i + 1,
      newLine: newNext + i + 1,
    });
  }
  return { header: '', lines };
}

export function expandToFullFile(file, { oldText = '', newText = '' } = {}) {
  const oldLines = fileLines(oldText);
  const newLines = fileLines(newText);
  if (!oldLines || !newLines || !Array.isArray(file?.hunks)) return null;

  const hunks = [];
  let oldNext = 0;
  let newNext = 0;

  for (const hunk of file.hunks) {
    const oldStart = Math.max(0, (hunk.oldStart || 0) - 1);
    const newStart = Math.max(0, (hunk.newStart || 0) - 1);
    if (oldStart < oldNext || newStart < newNext) return null;
    // Lines between two hunks are untouched: both sides must advance together.
    const gap = oldStart - oldNext;
    if (gap !== newStart - newNext) return null;
    if (gap > 0) {
      const context = contextRun(oldLines, newLines, oldNext, newNext, gap);
      if (!context) return null;
      hunks.push(context);
      oldNext = oldStart;
      newNext = newStart;
    }

    const lines = [];
    let oldCount = 0;
    let newCount = 0;
    let startIndex = -1;
    for (const line of hunk.lines) {
      if (line.type === '+') {
        const index = line.newLine - 1;
        if (index < 0 || index >= newLines.length) return null;
        if (startIndex < 0) startIndex = lines.length;
        lines.push({ type: '+', text: newLines[index], newLine: line.newLine });
        newCount += 1;
      } else if (line.type === '-') {
        const index = line.oldLine - 1;
        if (index < 0 || index >= oldLines.length) return null;
        if (startIndex < 0) startIndex = lines.length;
        lines.push({ type: '-', text: oldLines[index], oldLine: line.oldLine });
        oldCount += 1;
      } else {
        const oldIndex = line.oldLine - 1;
        const newIndex = line.newLine - 1;
        if (oldIndex < 0 || oldIndex >= oldLines.length) return null;
        if (newIndex < 0 || newIndex >= newLines.length) return null;
        lines.push({
          type: ' ',
          text: newLines[newIndex],
          oldLine: line.oldLine,
          newLine: line.newLine,
        });
        oldCount += 1;
        newCount += 1;
      }
    }
    if (startIndex >= 0) lines[startIndex].start = true;
    hunks.push({ header: '', lines });
    oldNext = oldStart + oldCount;
    newNext = newStart + newCount;
  }

  const rest = oldLines.length - oldNext;
  if (rest < 0 || newLines.length - newNext !== rest) return null;
  if (rest > 0) {
    const context = contextRun(oldLines, newLines, oldNext, newNext, rest);
    if (!context) return null;
    hunks.push(context);
  }

  return { hunks };
}
