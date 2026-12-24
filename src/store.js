import fs from 'node:fs';
import path from 'node:path';

import { withLock, withWriter, withMaintenance } from './locks.js';
import { git } from './git.js';
import { excludePathspecs, excludesFileFor, oversizeFiles } from './ignore.js';
import { normalizeProjectDir, paths, projectHash } from './paths.js';

const EMPTY_TREE = '4b825dc642cb6eb9a060e54bf8d69288fbee4904';

function ensureDir(dir) {
  fs.mkdirSync(dir, { recursive: true });
}

/**
 * Object-store commands (diff / ls-tree / cat-file / numstat) never touch a
 * work tree. Pin them to the data dir so their cwd does not depend on where
 * the process was started — a server launched from a since-deleted directory
 * must still be able to read history.
 */
function objectsCwd() {
  ensureDir(paths.home);
  return paths.home;
}

/** Create the shared bare object store and its bookkeeping directories. */
export function ensureStore() {
  ensureDir(paths.home);
  ensureDir(paths.indexes);
  ensureDir(paths.turns);
  ensureDir(paths.state);
  ensureDir(paths.excludes);

  const head = path.join(paths.objects, 'HEAD');
  if (fs.existsSync(head)) return paths.objects;
  withLock('init', () => {
    if (fs.existsSync(head)) return;
    ensureDir(paths.objects);
    git(['init', '--bare', '--quiet', paths.objects], { cwd: paths.home });
    // A bare repo refuses work-tree operations; we always pass --work-tree, so
    // flip the flag once. No hooks, no worktree of its own.
    git(['--git-dir', paths.objects, 'config', 'core.bare', 'false'], { cwd: paths.home });
    git(['--git-dir', paths.objects, 'config', 'gc.auto', '0'], { cwd: paths.home });
    git(['--git-dir', paths.objects, 'config', 'core.logAllRefUpdates', 'false'], { cwd: paths.home });
  });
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
    cwd: objectsCwd(),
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
  return withWriter(() => withLock('index-' + projectHash(projectDir), () => {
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

    let tree;
    try {
      tree = git(['write-tree'], { env, cwd: projectDir }).trim();
    } catch (err) {
      if (!/invalid object|error building trees/i.test(String(err.message))) throw err;
      // `gc --prune=now` can remove blobs only the persistent index referenced.
      // Their stat data still matches, so `git add -A` skips them and
      // write-tree fails forever; drop the cache and hash the tree once more.
      try { fs.unlinkSync(env.GIT_INDEX_FILE); } catch {}
      runAdd(env, projectDir, excludesFile, excludePathspecs(skipped.map((file) => file.path)));
      tree = git(['write-tree'], { env, cwd: projectDir }).trim();
    }

    const args = ['commit-tree', tree];
    if (parent) args.push('-p', parent);
    args.push('-m', message || 'sdiff snapshot');
    const commit = git(args, { env, cwd: projectDir }).trim();

    if (ref) {
      git(['update-ref', ref, commit], { env, cwd: projectDir });
    }
    return { tree, commit, ref: ref || null, skipped };
  }));
}

/** Load a tree into a path → entry map (path is the full repo-relative path). */
export function listTree(treeish) {
  if (!treeish) return new Map();
  const out = git(['ls-tree', '-r', '-l', '-z', treeish], { env: { GIT_DIR: paths.objects }, cwd: objectsCwd() });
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
    cwd: objectsCwd(),
    buffer: true,
    allowFailure: true,
  });
}

export function diffTrees(before, after, { context = 3, files = [], ignore = false, binary = false } = {}) {
  const args = [
    '--no-pager',
    'diff',
    '--no-color',
    '--no-ext-diff',
    '--no-textconv',
    '-M',
    ...(ignore ? ['-w'] : []),
    ...(binary ? ['--binary'] : []),
    `--unified=${context}`,
    before || EMPTY_TREE,
    after || EMPTY_TREE,
    '--', ...files.map(name => ':(literal)' + name),
  ];
  return git(args, { env: { GIT_DIR: paths.objects }, cwd: objectsCwd() });
}

export function diffStat(before, after) {
  const raw = git(['diff', '--numstat', '-z', '-M', '--no-ext-diff', '--no-textconv', before, after], {
    env: { GIT_DIR: paths.objects }, cwd: objectsCwd(),
  });
  const fields = raw.split('\0');
  const files = [];
  for (let i = 0; i < fields.length - 1; i++) {
    const [added, deleted, ...parts] = fields[i].split('\t');
    let name = parts.join('\t');
    let oldPath;
    if (!name) {
      oldPath = fields[++i];
      name = fields[++i];
    }
    files.push({ path: name, oldPath, insertions: Number(added) || 0,
      deletions: Number(deleted) || 0, binary: added === '-' });
  }
  return files;
}

export function deleteRefs(prefix, turnIds) {
  const options = { env: { GIT_DIR: paths.objects }, cwd: objectsCwd() };
  const out = git(['for-each-ref', '--format=%(refname)', prefix], options);
  const commands = [];
  for (const ref of out.split('\n')) {
    if (!ref) continue;
    const id = ref.slice(prefix.length).split('/')[0];
    if (!turnIds || turnIds.has(id)) commands.push('delete ' + ref);
  }
  if (commands.length) {
    git(['update-ref', '--stdin'], { ...options, input: commands.join('\n') + '\n' });
  }
  return commands.length;
}

export function gc() {
  return withMaintenance(() => git(['--git-dir', paths.objects, 'gc', '--prune=now', '--quiet'], {
    cwd: objectsCwd(),
  }));
}

export const EMPTY_TREE_SHA = EMPTY_TREE;
