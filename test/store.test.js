import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'sdiff-store-'));
process.env.SDIFF_HOME = HOME;
// Keep the developer's real global git ignore out of these assertions.
process.env.GIT_CONFIG_GLOBAL = path.join(HOME, 'gitconfig');
process.env.GIT_CONFIG_NOSYSTEM = '1';
process.env.XDG_CONFIG_HOME = HOME;

const { snapshot, diffTrees, listTree, readBlob } = await import('../src/store.js');
const { paths } = await import('../src/paths.js');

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

test('default rules keep VCS metadata and build output out of the snapshot', () => {
  const dir = project({
    '.svn/pristine/x.dat': 'svn copy',
    'node_modules/pkg/index.js': 'dep',
    'target/app.jar': 'jar',
    'build/classes/Main.class': 'bytecode',
    'logo.png': 'png',
    'src/a.js': 'const a = 1;\n',
  });
  const snap = snapshot(dir, { ref: 'refs/turns/test/5/begin', message: 'begin' });
  const tree = listTree(snap.tree);
  assert.deepEqual([...tree.keys()].sort(), ['src/a.js']);
});

test('svg stays in the snapshot because it is text', () => {
  const dir = project({ 'icon.svg': '<svg/>\n', 'logo.png': 'png' });
  const snap = snapshot(dir, { ref: 'refs/turns/test/6/begin', message: 'begin' });
  const tree = listTree(snap.tree);
  assert.equal(tree.has('icon.svg'), true);
  assert.equal(tree.has('logo.png'), false);
});

test('.sdiffignore adds rules without writing anything into the project', () => {
  const dir = project({
    '.sdiffignore': 'secret.txt\n',
    'secret.txt': 'token',
    'keep.txt': 'keep',
  });
  const snap = snapshot(dir, { ref: 'refs/turns/test/7/begin', message: 'begin' });
  const tree = listTree(snap.tree);
  assert.equal(tree.has('secret.txt'), false);
  assert.equal(tree.has('keep.txt'), true);
  assert.equal(fs.existsSync(path.join(dir, '.gitignore')), false);
});

test('a project .gitignore !rule wins over a default rule', () => {
  const dir = project({ '.gitignore': '!logo.png\n', 'logo.png': 'png', 'a.txt': 'a' });
  const snap = snapshot(dir, { ref: 'refs/turns/test/8/begin', message: 'begin' });
  assert.equal(listTree(snap.tree).has('logo.png'), true);
});

test('a tracked file the default rules exclude leaves the index', () => {
  const dir = project({ '.gitignore': '!logo.png\n', 'logo.png': 'png', 'a.txt': 'a' });
  const first = snapshot(dir, { ref: 'refs/turns/test/9/begin', message: 'begin' });
  assert.equal(listTree(first.tree).has('logo.png'), true);

  fs.unlinkSync(path.join(dir, '.gitignore'));
  const second = snapshot(dir, { ref: 'refs/turns/test/9/end', message: 'end' });
  assert.equal(listTree(second.tree).has('logo.png'), false);
});

test('oversized files are skipped, reported and never written to the object store', () => {
  const big = 3 * 1024 * 1024;
  const dir = project({ 'data.bin': 'small', 'keep.txt': 'keep' });
  snapshot(dir, { ref: 'refs/turns/test/10/begin', message: 'begin' });

  fs.writeFileSync(path.join(dir, 'data.bin'), crypto.randomBytes(big));
  const snap = snapshot(dir, { ref: 'refs/turns/test/10/end', message: 'end' });

  assert.equal(listTree(snap.tree).has('data.bin'), false);
  assert.deepEqual(snap.skipped.map((file) => file.path), ['data.bin']);
  const sizes = execFileSync(
    'git',
    ['--git-dir', path.join(HOME, 'objects.git'), 'cat-file', '--batch-all-objects', '--batch-check'],
    { encoding: 'utf8' },
  )
    .trim()
    .split('\n')
    .filter(Boolean)
    .map((line) => Number(line.split(' ')[2]));
  assert.equal(sizes.includes(big), false, 'the large blob must never be hashed');
});

test('object-store commands survive a deleted process cwd', () => {
  const before = snapshot(project({ 'cwd.txt': 'one\n' }), { ref: 'refs/turns/test/cwd/begin', message: 'begin' });
  const after = snapshot(project({ 'cwd.txt': 'two\n' }), { ref: 'refs/turns/test/cwd/end', message: 'end' });

  const saved = process.cwd();
  const doomed = fs.mkdtempSync(path.join(os.tmpdir(), 'sdiff-doomed-cwd-'));
  process.chdir(doomed);
  try {
    fs.rmdirSync(doomed);
    // A server started from a since-deleted directory inherits that cwd; git
    // must not need it just to read the object store.
    const patch = diffTrees(before.tree, after.tree);
    assert.match(patch, /\+two/);
    assert.match(patch, /-one/);
  } finally {
    process.chdir(saved);
  }
});

test('recovers the persistent index when gc pruned its objects', () => {
  const dir = project({ 'heal.txt': 'one\n' });
  snapshot(dir, { ref: 'refs/turns/test/heal/begin', message: 'begin' });

  // `gc --prune=now` after cleaning turns removes blobs the persistent index
  // still references. Stat data matches, so `git add -A` skips them and
  // `write-tree` would fail forever without a rebuild.
  const loose = path.join(paths.objects, 'objects');
  for (const fanout of fs.readdirSync(loose)) {
    if (!/^[0-9a-f]{2}$/.test(fanout)) continue;
    const dir2 = path.join(loose, fanout);
    for (const file of fs.readdirSync(dir2)) fs.rmSync(path.join(dir2, file), { force: true });
  }

  const healed = snapshot(dir, { ref: 'refs/turns/test/heal/end', message: 'end' });
  assert.equal(listTree(healed.tree).size, 1);
  assert.equal(readBlob(healed.tree, 'heal.txt').toString(), 'one\n');
});
