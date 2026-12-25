import assert from 'node:assert/strict';
import test from 'node:test';
import { parsePatch } from '../src/diff.js';
import { mountRows, renderFileBody } from '../public/render.js';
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

test('split connectors include the entire placeholder for additions and deletions', () => {
  state.view = 'split';
  state.hideContext = true;
  const [sample] = parsePatch('diff --git a/a b/a\n@@ -1,5 +1,5 @@\n+added\n a\n-old\n+new\n b\n-removed\n c\n').files;
  const html = renderFileBody(sample);
  assert.deepEqual([...html.matchAll(/data-change="(\w+)"/g)].map(match => match[1]),
    ['add', 'modify', 'delete', 'add', 'modify', 'delete']);
  assert.match(html, /data-change="add"><div class="s-gap" aria-hidden="true">/);
  assert.match(html, /data-change="delete"><div class="s-gap" aria-hidden="true">/);
  assert.match(html, /class="change-gutter"[^>]*><canvas>/);
  state.view = 'unified';
  assert.doesNotMatch(renderFileBody(sample), /data-change|canvas/);
});

test('uneven replacements pad the shorter side after the edit without consuming line numbers', () => {
  state.view = 'split';
  state.hideContext = true;
  const [sample] = parsePatch('diff --git a/a b/a\n@@ -1,2 +1,4 @@\n-old\n+new\n+extra\n+\n common\n').files;
  const [left, right] = renderFileBody(sample).split('class="change-gutter"');
  assert.match(left, /class="s-gap" aria-hidden="true"><div class="s-row"><\/div><div class="s-row"><\/div><\/div>/);
  assert.doesNotMatch(right, /s-gap/);
  assert.match(left, /class="no">2<\/span><span class="code">common/);
  assert.match(right, /class="no">4<\/span><span class="code">common/);
});

test('virtual split pairs chunks across an uneven edit even when only one pane is in view', t => {
  state.view = 'split';
  state.hideContext = true;
  let intersect;
  const { IntersectionObserver, requestAnimationFrame } = globalThis;
  globalThis.requestAnimationFrame = () => 0;
  globalThis.IntersectionObserver = class {
    constructor(callback) { intersect = callback; }
    observe() {}
    disconnect() {}
  };
  t.after(() => {
    if (requestAnimationFrame) globalThis.requestAnimationFrame = requestAnimationFrame;
    else delete globalThis.requestAnimationFrame;
    if (IntersectionObserver) globalThis.IntersectionObserver = IntersectionObserver;
    else delete globalThis.IntersectionObserver;
  });
  const [sample] = parsePatch('diff --git a/a b/a\n@@ -1,1 +1,1001 @@\n-old\n' + '+new\n'.repeat(1001)).files;
  const panes = renderFileBody(sample).split('class="change-gutter"').map(html => {
    const nodes = [...html.matchAll(/data-chunk="(\d+)"/g)].map(([, chunk]) => ({
      dataset: { chunk }, style: {}, isConnected: true,
    }));
    return { nodes, querySelectorAll: () => nodes };
  });
  mountRows({ querySelectorAll: () => panes });
  const [left, right] = panes.map(pane => pane.nodes);
  assert.deepEqual(left.map(node => node.style.height), right.map(node => node.style.height));
  intersect([{ target: left[1], isIntersecting: true }]);
  assert.equal(left[1].innerHTML, '<div class="s-row"></div>'.repeat(80));
  assert.equal(right[1].innerHTML.match(/class="no"/g).length, 80);
});
