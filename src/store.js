import fs from 'node:fs';
import path from 'node:path';

import { git } from './git.js';
import { excludePathspecs, excludesFileFor, oversizeFiles } from './ignore.js';
import { normalizeProjectDir, paths, projectHash } from './paths.js';

const EMPTY_TREE = '4b825dc642cb6eb9a060e54bf8d69288fbee4904';

function ensureDir(dir) {
  fs.mkdirSync(dir, { recursive: true });
}

/** Create the shared bare object store and its bookkeeping directories. */
export function ensureStore() {
  ensureDir(paths.home);
  ensureDir(paths.indexes);
  ensureDir(paths.turns);
  ensureDir(paths.state);
  ensureDir(paths.excludes);

  const head = path.join(paths.objects, 'HEAD');
  if (!fs.existsSync(head)) {
    ensureDir(paths.objects);
    git(['init', '--bare', '--quiet', paths.objects]);
    // A bare repo refuses work-tree operations; we always pass --work-tree, so
    // flip the flag once. No hooks, no worktree of its own.
    git(['--git-dir', paths.objects, 'config', 'core.bare', 'false']);
    git(['--git-dir', paths.objects, 'config', 'gc.auto', '0']);
    git(['--git-dir', paths.objects, 'config', 'core.logAllRefUpdates', 'false']);
  }
  return paths.objects;
}

export function indexPath(projectDir) {
  return path.join(paths.indexes, `${projectHash(normalizeProjectDir(projectDir))}.index`);
}

function gitEnv(projectDir) {
  return {
    GIT_DIR: paths.objects,
    GIT_WORK_TREE: projectDir,
    GIT_INDEX_FILE: indexPath(projectDir),
    GIT_TERMINAL_PROMPT: '0',
    GIT_AUTHOR_NAME: 'sdiff',
    GIT_AUTHOR_EMAIL: 'sdiff@localhost',
    GIT_COMMITTER_NAME: 'sdiff',
    GIT_COMMITTER_EMAIL: 'sdiff@localhost',
  };
}

function withIndexLock(projectDir, fn) {
  const lock = path.join(paths.state, `${projectHash(projectDir)}.lock`);
  let fd = null;
  for (let attempt = 0; attempt < 60; attempt += 1) {
    try {
      fd = fs.openSync(lock, 'wx');
      break;
    } catch (err) {
      if (err.code !== 'EEXIST') throw err;
      const age = Date.now() - fs.statSync(lock).mtimeMs;
      if (age > 30_000) {
        // Stale lock from a killed process.
        try { fs.unlinkSync(lock); } catch {}
        continue;
      }
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50);
    }
  }
  if (fd === null) throw new Error(`另一个 sdiff 进程正在操作 ${projectDir}，稍后重试`);
  try {
    return fn();
  } finally {
    try { fs.closeSync(fd); } catch {}
    try { fs.unlinkSync(lock); } catch {}
  }
}

function gitConfigFor(excludesFile) {
  return excludesFile ? ['-c', `core.excludesFile=${excludesFile}`] : [];
}

function runAdd(env, projectDir, excludesFile, pathspecs = []) {
  const args = [...gitConfigFor(excludesFile), 'add', '-A', '--', '.', ...pathspecs];
  try {
    git(args, { env, cwd: projectDir });
  } catch (err) {
    // A corrupt or incompatible index is recoverable: drop it and rescan.
    if (/index file (corrupt|smaller)|bad index|unknown index/i.test(String(err.message))) {
      try { fs.unlinkSync(env.GIT_INDEX_FILE); } catch {}
      git(args, { env, cwd: projectDir });
      return;
    }
    throw err;
  }
}

/** Index entries the exclude rules ignore, after .gitignore's own `!` overrides. */
function ignoredButTracked(env, projectDir, excludesFile, indexPaths) {
  if (!indexPaths.length) return [];
  const out = git(
    [...gitConfigFor(excludesFile), 'check-ignore', '-z', '--no-index', '--stdin'],
    { env, cwd: projectDir, input: `${indexPaths.join('\0')}\0`, allowFailure: true },
  );
  return out ? out.split('\0').filter(Boolean) : [];
}

function dropFromIndex(env, projectDir, relPaths) {
  if (!relPaths.length) return;
  git(['update-index', '--force-remove', '-z', '--stdin'], {
    env,
    cwd: projectDir,
    input: `${relPaths.join('\0')}\0`,
  });
}

export function revParse(ref, { allowMissing = false } = {}) {
  const out = git(['rev-parse', '--verify', '--quiet', ref], {
    env: { GIT_DIR: paths.objects },
    allowFailure: allowMissing,
  });
  return out ? out.trim() : null;
}

/**
 * Write the whole work tree into the shared object store as a tree + commit.
 * Nothing in the project's own git repo is touched.
 */
export function snapshot(projectDir, { ref, message, parent = null } = {}) {
  projectDir = normalizeProjectDir(projectDir);
  ensureStore();
  return withIndexLock(projectDir, () => {
    const env = gitEnv(projectDir);
    const excludesFile = excludesFileFor(projectDir);
    const config = gitConfigFor(excludesFile);
    const tracked = git(['ls-files', '-z'], { env, cwd: projectDir }).split('\0').filter(Boolean);
    const untracked = git(
      [...config, 'ls-files', '-o', '--exclude-standard', '-z'],
      { env, cwd: projectDir },
    ).split('\0').filter(Boolean);

    // A file the rules exclude must leave the index even if an earlier snapshot
    // tracked it; otherwise `git add -A` keeps updating it forever. check-ignore
    // resolves the full precedence, so a project `!logo.png` is honoured.
    const ignored = ignoredButTracked(env, projectDir, excludesFile, tracked);
    // Oversized files are excluded from the add pathspec as well, so git never
    // hashes their content into the object store just for us to drop it.
    const skipped = oversizeFiles(projectDir, [...tracked, ...untracked]);
    const drop = [...new Set([...ignored, ...skipped.map((file) => file.path)])];

    runAdd(env, projectDir, excludesFile, excludePathspecs(drop));
    dropFromIndex(env, projectDir, drop);

    const tree = git(['write-tree'], { env, cwd: projectDir }).trim();

    const args = ['commit-tree', tree];
    if (parent) args.push('-p', parent);
    args.push('-m', message || 'sdiff snapshot');
    const commit = git(args, { env, cwd: projectDir }).trim();

    if (ref) {
      git(['update-ref', ref, commit], { env });
    }
    return { tree, commit, ref: ref || null, skipped };
  });
}

/** Load a tree into a path → entry map (path is the full repo-relative path). */
export function listTree(treeish) {
  if (!treeish) return new Map();
  const out = git(['ls-tree', '-r', '-l', '-z', treeish], { env: { GIT_DIR: paths.objects } });
  const map = new Map();
  for (const entry of out.split('\0')) {
    if (!entry) continue;
    // <mode> SP <type> SP <sha> SP <size> TAB <path>
    const tab = entry.indexOf('\t');
    if (tab < 0) continue;
    const [mode, type, sha, size] = entry.slice(0, tab).split(/\s+/);
    map.set(entry.slice(tab + 1), { mode, type, sha, size: Number(size) || 0 });
  }
  return map;
}

export function readBlob(treeish, filePath) {
  return git(['cat-file', 'blob', `${treeish}:${filePath}`], {
    env: { GIT_DIR: paths.objects },
    buffer: true,
    allowFailure: true,
  });
}

export function diffTrees(before, after, { context = 3 } = {}) {
  const args = [
    '--no-pager',
    'diff',
    '--no-color',
    '--no-ext-diff',
    '--no-textconv',
    '-M',
    `--unified=${context}`,
    before || EMPTY_TREE,
    after || EMPTY_TREE,
  ];
  return git(args, { env: { GIT_DIR: paths.objects } });
}

export function diffStat(before, after) {
  const out = git(['--no-pager', 'diff', '--numstat', '-M', '--no-color', before || EMPTY_TREE, after || EMPTY_TREE], {
    env: { GIT_DIR: paths.objects },
  });
  const files = [];
  for (const line of out.split('\n')) {
    if (!line.trim()) continue;
    const [a, d, ...rest] = line.split('\t');
    const file = rest.join('\t');
    // Rename entries are "old => new" in numstat; the patch carries details.
    files.push({
      path: file,
      insertions: a === '-' ? null : Number(a),
      deletions: d === '-' ? null : Number(d),
      binary: a === '-' && d === '-',
    });
  }
  return files;
}

export function lastCommitFor(prefix) {
  const out = git(['for-each-ref', '--format=%(objectname) %(refname)', prefix], {
    env: { GIT_DIR: paths.objects },
    allowFailure: true,
  });
  if (!out) return null;
  const rows = out.trim().split('\n').filter(Boolean);
  if (!rows.length) return null;
  return rows[rows.length - 1].split(' ')[0];
}

export function deleteRefs(prefix) {
  const out = git(['for-each-ref', '--format=%(refname)', prefix], { env: { GIT_DIR: paths.objects } });
  const refs = out.split('\n').filter(Boolean);
  for (const ref of refs) {
    git(['update-ref', '-d', ref], { env: { GIT_DIR: paths.objects } });
  }
  return refs.length;
}

export function gc() {
  git(['--git-dir', paths.objects, 'gc', '--prune=now', '--quiet'], { allowFailure: true });
}

export const EMPTY_TREE_SHA = EMPTY_TREE;
