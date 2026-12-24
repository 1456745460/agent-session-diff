import assert from 'node:assert/strict';
import test from 'node:test';

import { parsePatch, pairHunkLines, isImagePath, inlineChange } from '../src/diff.js';

const PATCH = `diff --git a/src/a.js b/src/a.js
index 1111111..2222222 100644
--- a/src/a.js
+++ b/src/a.js
@@ -1,4 +1,5 @@ function demo()
 const a = 1;
-const b = 2;
+const b = 3;
+const c = 4;
 // trailing
diff --git a/new.txt b/new.txt
new file mode 100644
index 0000000..3333333
--- /dev/null
+++ b/new.txt
@@ -0,0 +1,2 @@
+hello
+world
diff --git a/gone.txt b/gone.txt
deleted file mode 100644
index 4444444..0000000
--- a/gone.txt
+++ /dev/null
@@ -1,1 +0,0 @@
-bye
diff --git a/old/name.txt b/old/new-name.txt
similarity index 90%
rename from old/name.txt
rename to old/new-name.txt
`;

test('parses modified, added, deleted and renamed files', () => {
  const { files, summary } = parsePatch(PATCH);
  assert.equal(files.length, 4);

  const [mod, added, deleted, renamed] = files;
  assert.equal(mod.path, 'src/a.js');
  assert.equal(mod.status, 'M');
  assert.equal(mod.hunks.length, 1);
  assert.deepEqual(
    mod.hunks[0].lines.map((l) => l.type),
    [' ', '-', '+', '+', ' '],
  );
  assert.equal(mod.hunks[0].lines[1].oldLine, 2);
  assert.equal(mod.hunks[0].lines[2].newLine, 2);
  assert.equal(mod.insertions, 2);
  assert.equal(mod.deletions, 1);

  assert.equal(added.path, 'new.txt');
  assert.equal(added.status, 'A');
  assert.equal(added.oldPath, undefined);
  assert.equal(added.insertions, 2);

  assert.equal(deleted.path, 'gone.txt');
  assert.equal(deleted.status, 'D');
  assert.equal(deleted.deletions, 1);

  assert.equal(renamed.status, 'R');
  assert.equal(renamed.oldPath, 'old/name.txt');
  assert.equal(renamed.path, 'old/new-name.txt');

  assert.deepEqual(summary, { files: 4, insertions: 4, deletions: 2 });
});

test('handles empty patch and binary marker', () => {
  assert.deepEqual(parsePatch(''), {
    files: [],
    summary: { files: 0, insertions: 0, deletions: 0 },
    truncated: false,
  });

  const binary = parsePatch(`diff --git a/logo.png b/logo.png
index 1..2 100644
Binary files a/logo.png and b/logo.png differ
`);
  assert.equal(binary.files[0].binary, true);
  assert.equal(binary.files[0].image, true);
});

test('decodes quoted paths', () => {
  const { files } = parsePatch(`diff --git "a/space name.txt" "b/space name.txt"
--- "a/space name.txt"
+++ "b/space name.txt"
@@ -1 +1 @@
-a
+b
`);
  assert.equal(files[0].path, 'space name.txt');
});

test('pairs delete/add runs for side-by-side rows', () => {
  const lines = [
    { type: ' ', text: 'ctx', oldLine: 1, newLine: 1 },
    { type: '-', text: 'old1', oldLine: 2 },
    { type: '-', text: 'old2', oldLine: 3 },
    { type: '+', text: 'new1', newLine: 2 },
  ];
  const rows = pairHunkLines(lines);
  assert.equal(rows.length, 3);
  assert.equal(rows[1].left.text, 'old1');
  assert.equal(rows[1].right.text, 'new1');
  assert.equal(rows[2].left.text, 'old2');
  assert.equal(rows[2].right, null);
});

test('detects image extensions', () => {
  assert.equal(isImagePath('assets/logo.PNG'), true);
  assert.equal(isImagePath('src/app.js'), false);
});

test('inlineChange finds the changed middle', () => {
  const d = inlineChange('const value = 1;', 'const value = 2;');
  assert.equal(d.oldMid, '1');
  assert.equal(d.newMid, '2');
  assert.equal(d.changed, true);
  assert.equal(d.oldHead, 'const value = ');
});

test('file-like body lines stay in their hunk and the budget spans hunks', () => {
  const result = parsePatch('diff --git a/demo b/demo\n@@ -1 +1 @@\n--- old\n+++ new\n@@ -7 +7 @@\n-a\n+b\n', { maxLinesPerFile: 2 });
  assert.equal(result.files[0].path, 'demo');
  assert.equal(result.files[0].hunks.length, 1);
  assert.equal(result.truncated, true);
  assert.deepEqual(result.summary, { files: 1, insertions: 2, deletions: 2 });
});

test('quoted binary paths and tab terminated headers survive parsing', () => {
  const patch = 'diff --git "a/图.png" "b/图.png"\nBinary files differ\ndiff --git a/a b b/a b\n--- a/a b\t\n+++ b/a b\t\n';
  assert.deepEqual(parsePatch(patch).files.map(f => f.path), ['图.png', 'a b']);
});
