import assert from 'node:assert/strict';
import test from 'node:test';
import { parsePatch } from '../src/diff.js';
import { renderFileBody } from '../public/render.js';
import { state } from '../public/state.js';

const [file] = parsePatch('diff --git a/demo.txt b/demo.txt\n@@ -10,8 +10,9 @@\n before1\n before2\n before3\n+insert\n middle\n-old\n+new\n after1\n after2\n after3\n').files;

test('compact review keeps three context lines on both sides without expanding the whole file', () => {
  state.hideContext = true;
  const full = { hunks: [{ lines: [{ type: ' ', text: 'outside' }] }] };
  for (const view of ['split', 'unified']) {
    state.view = view;
    const html = renderFileBody({ ...file, full });
    for (const text of ['before1', 'before2', 'before3', 'middle', 'after1', 'after2', 'after3']) {
      assert.equal(html.split(text).length - 1, view === 'split' ? 2 : 1, text);
    }
    assert.doesNotMatch(html, /outside/);
  }
});

test('split review connects each contiguous edit to its counterpart, including empty edges', () => {
  state.view = 'split';
  state.hideContext = true;
  const [sample] = parsePatch('diff --git a/a b/a\n@@ -1,5 +1,5 @@\n+added\n a\n-old\n+new\n b\n-removed\n c\n').files;
  const html = renderFileBody(sample);
  assert.deepEqual([...html.matchAll(/data-change="(\w+)"/g)].map(match => match[1]),
    ['add', 'modify', 'delete', 'add', 'modify', 'delete']);
  assert.doesNotMatch(html, /s-side empty/);
  state.view = 'unified';
  assert.doesNotMatch(renderFileBody(sample), /data-change|canvas/);
});
