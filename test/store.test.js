import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'sdiff-store-'));
process.env.SDIFF_HOME = HOME;

const { snapshot, diffTrees, listTree, readBlob } = await import('../src/store.js');

function project(files) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sdiff-proj-'));
  for (const [name, content] of Object.entries(files)) {
    const full = path.join(dir, name);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, content);
  }
  return dir;
}

test('snapshot writes a tree without touching the project', () => {
  const dir = project({ 'a.txt': 'one\n', 'src/b.js': 'const b = 1;\n' });
  const first = snapshot(dir, { ref: 'refs/turns/test/1/begin', message: 'begin' });
  assert.match(first.tree, /^[0-9a-f]{40}$/);

  const tree = listTree(first.tree);
  assert.equal(tree.size, 2);
  assert.equal(readBlob(first.tree, 'a.txt').toString(), 'one\n');
  assert.equal(fs.existsSync(path.join(dir, '.git')), false, 'project git untouched');
});

test('second snapshot only records changes and diff has correct stats', () => {
  const dir = project({ 'a.txt': 'one\n', 'keep.txt': 'same\n' });
  const one = snapshot(dir, { ref: 'refs/turns/test/2/begin', message: 'begin' });

  fs.writeFileSync(path.join(dir, 'a.txt'), 'one\ntwo\n');
  fs.writeFileSync(path.join(dir, 'new.txt'), 'brand new\n');
  fs.unlinkSync(path.join(dir, 'keep.txt'));
  fs.mkdirSync(path.join(dir, 'nested'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'nested/deep.txt'), 'deep\n');

  const two = snapshot(dir, { ref: 'refs/turns/test/2/end', message: 'end' });
  const patch = diffTrees(one.tree, two.tree);

  assert.match(patch, /\+two/);
  assert.match(patch, /\+brand new/);
  assert.match(patch, /-same/);
  assert.match(patch, /nested\/deep\.txt/);

  const after = listTree(two.tree);
  assert.equal(after.has('keep.txt'), false);
  assert.equal(after.has('nested/deep.txt'), true);
});

test('ignored files are not captured', () => {
  const dir = project({ '.gitignore': 'ignored.txt\n', 'a.txt': 'a\n' });
  const snap = snapshot(dir, { ref: 'refs/turns/test/3/begin', message: 'begin' });
  fs.writeFileSync(path.join(dir, 'ignored.txt'), 'nope\n');
  fs.writeFileSync(path.join(dir, 'a.txt'), 'changed\n');
  const after = snapshot(dir, { ref: 'refs/turns/test/3/end', message: 'end' });
  const tree = listTree(after.tree);
  assert.equal(tree.has('ignored.txt'), false);
  assert.equal(readBlob(after.tree, 'a.txt').toString(), 'changed\n');
});

test('empty directories produce the empty tree and an empty diff', () => {
  const dir = project({});
  const a = snapshot(dir, { ref: 'refs/turns/test/4/begin', message: 'begin' });
  const b = snapshot(dir, { ref: 'refs/turns/test/4/end', message: 'end' });
  assert.equal(a.tree, b.tree);
  assert.equal(diffTrees(a.tree, b.tree), '');
});
