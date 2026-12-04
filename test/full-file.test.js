import assert from 'node:assert/strict';
import test from 'node:test';

import { parsePatch } from '../src/diff.js';
import { expandToFullFile, fileLines } from '../public/full-file.js';

/** Parse a one-file patch and return that file. */
function fileFromPatch(patch) {
  const { files } = parsePatch(patch);
  assert.equal(files.length, 1);
  return files[0];
}

function linesPatch(path, header, body, extra = '') {
  return `diff --git a/${path} b/${path}
${extra}--- a/${path}
+++ b/${path}
${header}
${body}`;
}

test('fileLines drops the trailing newline line and keeps the rest', () => {
  assert.deepEqual(fileLines('a\nb\n'), ['a', 'b']);
  assert.deepEqual(fileLines('a\nb'), ['a', 'b']);
  assert.deepEqual(fileLines(''), []);
  assert.deepEqual(fileLines(null), null);
});

test('expands one hunk to every line of a modified file', () => {
  const file = fileFromPatch(
    linesPatch(
      'a.txt',
      '@@ -3,3 +3,4 @@',
      ' c\n-d\n+D\n e\n+f\n',
    ),
  );
  const expanded = expandToFullFile(file, {
    oldText: 'a\nb\nc\nd\ne\ng\n',
    newText: 'a\nb\nc\nD\ne\nf\ng\n',
  });

  assert.ok(expanded, 'line numbers line up, so the file expands');
  const lines = expanded.hunks.flatMap((hunk) => hunk.lines);
  assert.deepEqual(lines.map((line) => line.text), ['a', 'b', 'c', 'd', 'D', 'e', 'f', 'g']);
  assert.deepEqual(lines.map((line) => line.type), [' ', ' ', ' ', '-', '+', ' ', '+', ' ']);
  assert.deepEqual(lines.map((line) => line.oldLine), [1, 2, 3, 4, undefined, 5, undefined, 6]);
  assert.deepEqual(lines.map((line) => line.newLine), [1, 2, 3, undefined, 4, 5, 6, 7]);
  assert.equal(expanded.hunks.length, 3, 'context before, the change, context after');
  assert.equal(lines[3].start, true, 'the first changed line anchors hunk navigation');
  assert.equal(lines.filter((line) => line.start).length, 1);
});

test('expands a new file to all additions', () => {
  const file = fileFromPatch(
    linesPatch('new.txt', '@@ -0,0 +1,2 @@', '+hello\n+world\n', 'new file mode 100644\n'),
  );
  const expanded = expandToFullFile(file, { oldText: '', newText: 'hello\nworld\n' });
  const lines = expanded.hunks.flatMap((hunk) => hunk.lines);

  assert.deepEqual(lines.map((line) => line.text), ['hello', 'world']);
  assert.deepEqual(lines.map((line) => line.type), ['+', '+']);
  assert.deepEqual(lines.map((line) => line.oldLine), [undefined, undefined]);
  assert.deepEqual(lines.map((line) => line.newLine), [1, 2]);
  assert.equal(lines[0].start, true);
});

test('expands a deleted file to all deletions', () => {
  const file = fileFromPatch(
    linesPatch('gone.txt', '@@ -1,2 +0,0 @@', '-bye\n-gone\n', 'deleted file mode 100644\n'),
  );
  const expanded = expandToFullFile(file, { oldText: 'bye\ngone\n', newText: '' });
  const lines = expanded.hunks.flatMap((hunk) => hunk.lines);

  assert.deepEqual(lines.map((line) => line.text), ['bye', 'gone']);
  assert.deepEqual(lines.map((line) => line.type), ['-', '-']);
  assert.deepEqual(lines.map((line) => line.oldLine), [1, 2]);
  assert.equal(lines[0].start, true);
});

test('fills the untouched run between two hunks', () => {
  const oldText = 'l1\nl2\nl3\nl4\nl5\nl6\nl7\nl8\nl9\nl10\n';
  const newText = 'l1\nL2\nl3\nl4\nl5\nl6\nl7\nl8\nL9\nl10\n';
  const file = fileFromPatch(`diff --git a/b.txt b/b.txt
--- a/b.txt
+++ b/b.txt
@@ -1,3 +1,3 @@
 l1
-l2
+L2
 l3
@@ -8,3 +8,3 @@
 l8
-l9
+L9
 l10
`);
  const expanded = expandToFullFile(file, { oldText, newText });
  const lines = expanded.hunks.flatMap((hunk) => hunk.lines);

  assert.equal(lines.length, 12, 'every line of both sides, changed lines included twice');
  assert.deepEqual(lines.map((line) => line.text), [
    'l1', 'l2', 'L2', 'l3', 'l4', 'l5', 'l6', 'l7', 'l8', 'l9', 'L9', 'l10',
  ]);
  assert.deepEqual(
    lines.map((line) => line.type),
    [' ', '-', '+', ' ', ' ', ' ', ' ', ' ', ' ', '-', '+', ' '],
  );
  assert.deepEqual(lines.map((line) => line.newLine), [1, undefined, 2, 3, 4, 5, 6, 7, 8, undefined, 9, 10]);
  assert.equal(lines.filter((line) => line.start).length, 2, 'one anchor per hunk');
});

test('returns null when the blob does not line up with the patch', () => {
  const file = fileFromPatch(linesPatch('c.txt', '@@ -2,2 +2,2 @@', ' keep\n-old\n+new\n'));

  // Wrong line numbers: the patch points past the end of the text.
  assert.equal(expandToFullFile(file, { oldText: 'only-one-line\n', newText: 'only-one-line\n' }), null);
  // A truncated read drops the trailing context, which breaks alignment.
  assert.equal(expandToFullFile(file, { oldText: 'one\nkeep\n', newText: 'one\nkeep\nnew\ntail\n' }), null);
});
