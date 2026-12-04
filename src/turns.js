import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

import { diffTrees, ensureStore, lastCommitFor, snapshot, deleteRefs } from './store.js';
import { parsePatch } from './diff.js';
import { normalizeProjectDir, paths, projectHash, projectName, sessionKey, turnId } from './paths.js';

const REUSE_WINDOW_MS = 5 * 60 * 1000;

const MISSING_SESSION = '缺少会话 id。请传 --session <当前对话会话id>，或设置 SDIFF_SESSION / PI_SESSION_ID。';

function projectDirPath(projectDir) {
  return path.join(paths.turns, projectHash(projectDir));
}

function legacyStatePath(projectDir) {
  return path.join(paths.state, `${projectHash(projectDir)}.json`);
}

function sessionStatePath(projectDir, sessionId) {
  return path.join(paths.state, projectHash(projectDir), `${sessionKey(sessionId)}.json`);
}

export function requireSessionId(sessionId) {
  const id = sessionId == null ? '' : String(sessionId).trim();
  if (!id) throw new Error(MISSING_SESSION);
  return id;
}

function refBase(projectDir, id) {
  return `refs/turns/${projectHash(projectDir)}/${id}`;
}

function turnJsonPath(projectDir, id) {
  return path.join(projectDirPath(projectDir), `${id}.json`);
}

/**
 * One patch per project root. A single-root turn keeps the historical
 * `<id>.patch.gz` name so older readers still find it.
 */
function turnPatchPath(projectDir, id, { rootIndex = null, totalRoots = 1 } = {}) {
  const name = totalRoots > 1 ? `${id}.${rootIndex ?? 0}.patch.gz` : `${id}.patch.gz`;
  return path.join(projectDirPath(projectDir), name);
}

function writeJsonAtomic(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(value, null, 2));
  fs.renameSync(tmp, file);
}

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

export function readState(projectDir, sessionId) {
  projectDir = normalizeProjectDir(projectDir);
  if (sessionId) return readJson(sessionStatePath(projectDir, sessionId));
  return readJson(legacyStatePath(projectDir));
}

export function clearState(projectDir, sessionId) {
  const file = sessionId
    ? sessionStatePath(projectDir, sessionId)
    : legacyStatePath(projectDir);
  try { fs.unlinkSync(file); } catch {}
}

function saveState(state) {
  const projectDir = normalizeProjectDir(state.project);
  const file = state.sessionId
    ? sessionStatePath(projectDir, state.sessionId)
    : legacyStatePath(projectDir);
  writeJsonAtomic(file, state);
}

export function listOpenStates(projectDir) {
  projectDir = normalizeProjectDir(projectDir);
  const out = [];
  const legacy = readJson(legacyStatePath(projectDir));
  if (legacy) out.push(legacy);
  const dir = path.join(paths.state, projectHash(projectDir));
  try {
    for (const name of fs.readdirSync(dir).filter((n) => n.endsWith('.json'))) {
      const state = readJson(path.join(dir, name));
      if (state) out.push(state);
    }
  } catch {}
  return out;
}

/**
 * Open turns of one conversation across every project. A session may have
 * begun in a different directory than the one it is now working in, so the
 * lookup cannot be scoped to the current project.
 */
export function findOpenStatesForSession(sessionId) {
  sessionId = requireSessionId(sessionId);
  const out = [];
  let dirs = [];
  try {
    dirs = fs.readdirSync(paths.state, { withFileTypes: true }).filter((d) => d.isDirectory());
  } catch {
    return out;
  }
  for (const dir of dirs) {
    const file = path.join(paths.state, dir.name, `${sessionKey(sessionId)}.json`);
    const state = readJson(file);
    if (state && state.sessionId === sessionId) out.push({ state, file });
  }
  return out;
}

/**
 * The open turn of this session, merging any duplicate open states a previous
 * version may have left behind. The newest state wins; the others contribute
 * their roots and are removed so one finish closes everything.
 */
function openSession(sessionId) {
  const opens = findOpenStatesForSession(sessionId);
  if (!opens.length) return null;
  opens.sort((a, b) => String(b.state.startedAt).localeCompare(String(a.state.startedAt)));
  const main = opens[0];
  const roots = normalizeRoots(main.state);
  for (const other of opens.slice(1)) {
    for (const root of normalizeRoots(other.state)) {
      if (!roots.some((r) => r.path === root.path)) roots.push(root);
    }
    try { fs.unlinkSync(other.file); } catch {}
  }
  if (roots.length !== normalizeRoots(main.state).length) {
    main.state = { ...main.state, roots };
    saveState(main.state);
  }
  return main;
}

/** Newest finished turn of this session that includes this directory. */
function recentTurnForSession(sessionId, { projectDir } = {}) {
  let best = null;
  let dirs = [];
  try {
    dirs = fs.readdirSync(paths.turns, { withFileTypes: true }).filter((d) => d.isDirectory());
  } catch {
    return null;
  }
  for (const dir of dirs) {
    const full = path.join(paths.turns, dir.name);
    let names = [];
    try { names = fs.readdirSync(full).filter((n) => n.endsWith('.json')); } catch { continue; }
    for (const name of names) {
      const turn = readJson(path.join(full, name));
      if (!turn || turn.sessionId !== sessionId) continue;
      // A repeated finish comes from a root of the same turn, never from a new
      // project that happens to share the conversation id.
      if (projectDir && !normalizeRoots(turn).some((root) => root.path === projectDir)) continue;
      if (!best || String(turn.finishedAt) > String(best.finishedAt)) best = turn;
    }
  }
  return best;
}

export function listTurns(projectDir) {
  projectDir = normalizeProjectDir(projectDir);
  const dir = projectDirPath(projectDir);
  let names = [];
  try {
    names = fs.readdirSync(dir).filter((n) => n.endsWith('.json'));
  } catch {
    return [];
  }
  return names
    .map((n) => readJson(path.join(dir, n)))
    .filter(Boolean)
    .sort((a, b) => String(b.startedAt).localeCompare(String(a.startedAt)));
}

export function lastTurn(projectDir) {
  projectDir = normalizeProjectDir(projectDir);
  return listTurns(projectDir)[0] || null;
}

export function getTurn(projectDir, id) {
  projectDir = normalizeProjectDir(projectDir);
  if (!id) return lastTurn(projectDir);
  return readJson(turnJsonPath(projectDir, id));
}

export function readTurnPatch(projectDir, id, options = {}) {
  try {
    return zlib.gunzipSync(fs.readFileSync(turnPatchPath(projectDir, id, options))).toString('utf8');
  } catch {
    return '';
  }
}

export function writeTurnPatch(projectDir, id, patch, options = {}) {
  const file = turnPatchPath(projectDir, id, options);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, zlib.gzipSync(Buffer.from(patch, 'utf8'), { level: 6 }));
  fs.renameSync(tmp, file);
}

/**
 * Roots of a turn or an in-progress state. Turns written before multi-root
 * support carry a single project/tree pair instead of a `roots` array.
 */
export function normalizeRoots(turn) {
  if (!turn) return [];
  if (Array.isArray(turn.roots) && turn.roots.length) return turn.roots.map((root) => ({ ...root }));
  if (!turn.project) return [];
  return [{
    path: turn.project,
    name: turn.projectName || projectName(turn.project),
    beforeTree: turn.beforeTree,
    afterTree: turn.afterTree,
    beforeCommit: turn.beforeCommit,
    afterCommit: turn.afterCommit,
    startedAt: turn.startedAt,
    stats: turn.stats,
    missing: Boolean(turn.missing),
  }];
}

/** Turn files with a root index, defaulting old single-root data to root 0. */
export function normalizeTurnFiles(turn) {
  const roots = normalizeRoots(turn);
  return (turn?.files || []).map((file) => {
    const root = Number.isInteger(file.root) ? file.root : 0;
    return {
      ...file,
      root,
      rootPath: file.rootPath || roots[root]?.path || turn?.project || '',
    };
  });
}

function unlinkStateFile(file) {
  try { fs.unlinkSync(file); } catch {}
}

function persistFinishedTurn(projectDir, state, file, { label = '', auto = false, context = 3 } = {}) {
  projectDir = normalizeProjectDir(projectDir);
  ensureStore();
  const roots = normalizeRoots(state);
  const afterRoots = [];
  const files = [];
  const summary = { files: 0, insertions: 0, deletions: 0 };
  const skipped = [];
  let truncated = false;

  roots.forEach((root, index) => {
    if (!root.path || !fs.existsSync(root.path)) {
      afterRoots.push({
        ...root,
        afterTree: null,
        afterCommit: null,
        missing: true,
        stats: { files: 0, insertions: 0, deletions: 0 },
        patchBytes: 0,
      });
      return;
    }
    const snap = snapshot(root.path, {
      ref: `${refBase(projectDir, state.id)}/end-${index}`,
      message: `sdiff end ${state.id} ${root.name || index}`,
      parent: root.beforeCommit || null,
    });
    const { tree, commit } = snap;
    for (const file of snap.skipped) skipped.push({ ...file, root: index });
    const patch = diffTrees(root.beforeTree, tree, { context });
    const parsed = parsePatch(patch);
    writeTurnPatch(projectDir, state.id, patch, { rootIndex: index, totalRoots: roots.length });
    afterRoots.push({
      ...root,
      afterTree: tree,
      afterCommit: commit,
      missing: false,
      stats: parsed.summary,
      truncated: parsed.truncated,
      patchBytes: Buffer.byteLength(patch, 'utf8'),
    });
    for (const changed of parsed.files) {
      files.push({
        path: changed.path,
        oldPath: changed.oldPath,
        status: changed.status,
        insertions: changed.insertions,
        deletions: changed.deletions,
        binary: Boolean(changed.binary),
        image: Boolean(changed.image),
        root: index,
      });
    }
    summary.files += parsed.summary.files;
    summary.insertions += parsed.summary.insertions;
    summary.deletions += parsed.summary.deletions;
    truncated = truncated || parsed.truncated;
  });

  const primary = afterRoots[0] || {
    path: projectDir,
    name: projectName(projectDir),
    beforeTree: state.beforeTree,
    afterTree: null,
    beforeCommit: state.beforeCommit,
    afterCommit: null,
  };
  const finishedAt = new Date().toISOString();

  const turn = {
    id: state.id,
    sessionId: state.sessionId || '',
    project: projectDir,
    projectName: projectName(projectDir),
    label: label || state.label || '',
    startedAt: state.startedAt,
    finishedAt,
    roots: afterRoots,
    // Kept for readers that predate multi-root turns: the primary root.
    beforeTree: primary.beforeTree,
    afterTree: primary.afterTree,
    beforeCommit: primary.beforeCommit,
    afterCommit: primary.afterCommit,
    stats: summary,
    files,
    skipped,
    truncated,
    auto,
  };

  writeJsonAtomic(turnJsonPath(projectDir, turn.id), turn);
  unlinkStateFile(file);
  return turn;
}

function closeLegacyState(projectDir) {
  const file = legacyStatePath(projectDir);
  const state = readJson(file);
  if (!state) return null;
  try {
    return persistFinishedTurn(projectDir, state, file, { auto: true });
  } catch {
    unlinkStateFile(file);
    return null;
  }
}

function rootSnapshot(projectDir, state, root) {
  const { tree, commit } = snapshot(root.path, {
    ref: `${refBase(projectDir, state.id)}/begin-${root.index}`,
    message: `sdiff begin ${state.id} ${root.name || root.index}`,
    parent: root.parent || null,
  });
  return { tree, commit };
}

/**
 * Start a turn, or fold the current directory into the open turn of this
 * session. A conversation that edits several projects gets one turn: each
 * project is snapshotted before it is touched and the roots are diffed at
 * finish time.
 *
 * Re-beginning the primary root (the first one) still closes the previous
 * turn and starts a new one — the historical guard against a forgotten
 * finish. Re-beginning a secondary root is idempotent so a half-done edit is
 * never swallowed by a new baseline.
 */
export function beginTurn(projectDir, { label = '', autoClose = true, sessionId, forceNew = false } = {}) {
  projectDir = normalizeProjectDir(projectDir);
  sessionId = requireSessionId(sessionId);
  ensureStore();
  let autoClosed = null;

  if (!forceNew) {
    const open = openSession(sessionId);
    if (open) {
      const state = open.state;
      const roots = normalizeRoots(state);
      const existing = roots.find((root) => root.path === projectDir);
      if (existing) {
        if (projectDir === normalizeProjectDir(state.project) && autoClose) {
          try {
            autoClosed = persistFinishedTurn(state.project, state, open.file, { auto: true });
          } catch {
            unlinkStateFile(open.file);
          }
          // Fall through and start a fresh turn below.
        } else {
          return {
            id: state.id,
            sessionId,
            startedAt: state.startedAt,
            beforeTree: existing.beforeTree,
            roots,
            joined: true,
            unchanged: true,
            autoClosed: null,
          };
        }
      } else {
        const parent = lastCommitFor(`refs/turns/${projectHash(state.project)}/`);
        const startedAt = new Date().toISOString();
        const { tree, commit } = rootSnapshot(state.project, state, {
          path: projectDir,
          name: projectName(projectDir),
          index: roots.length,
          parent,
        });
        const root = {
          path: projectDir,
          name: projectName(projectDir),
          beforeTree: tree,
          beforeCommit: commit,
          startedAt,
        };
        const nextRoots = [...roots, root];
        state.roots = nextRoots;
        saveState(state);
        return {
          id: state.id,
          sessionId,
          startedAt: state.startedAt,
          beforeTree: tree,
          roots: nextRoots,
          joined: true,
          root,
          autoClosed: null,
        };
      }
    }
  } else {
    const open = openSession(sessionId);
    if (open) {
      try {
        autoClosed = persistFinishedTurn(open.state.project, open.state, open.file, { auto: true });
      } catch {
        unlinkStateFile(open.file);
      }
    }
  }

  if (autoClose) {
    const closedLegacy = closeLegacyState(projectDir);
    if (!autoClosed) autoClosed = closedLegacy;
  }

  const id = turnId();
  const startedAt = new Date().toISOString();
  const parent = lastCommitFor(`refs/turns/${projectHash(projectDir)}/`);
  const { tree, commit } = rootSnapshot(projectDir, { id }, {
    path: projectDir,
    name: projectName(projectDir),
    index: 0,
    parent,
  });
  const roots = [{
    path: projectDir,
    name: projectName(projectDir),
    beforeTree: tree,
    beforeCommit: commit,
    startedAt,
  }];
  saveState({
    id,
    sessionId,
    label,
    project: projectDir,
    projectName: projectName(projectDir),
    startedAt,
    beforeTree: tree,
    beforeCommit: commit,
    roots,
  });
  return { id, sessionId, startedAt, beforeTree: tree, roots, autoClosed };
}

/**
 * Snapshot every root of this session's open turn and persist the diff.
 * Works from any registered root (not only the primary one). Idempotent within
 * the reuse window; a missing root is marked instead of aborting the turn.
 */
export function finishTurn(projectDir, { label = '', auto = false, context = 3, sessionId } = {}) {
  projectDir = normalizeProjectDir(projectDir);
  sessionId = requireSessionId(sessionId);
  ensureStore();

  const open = openSession(sessionId);
  let state = open?.state || null;
  let file = open?.file || null;
  if (!state) {
    const legacyFile = legacyStatePath(projectDir);
    const legacy = readJson(legacyFile);
    if (legacy) {
      state = { ...legacy, sessionId };
      file = legacyFile;
    }
  }
  if (!state) {
    const recent = recentTurnForSession(sessionId, { projectDir });
    if (recent && Date.now() - new Date(recent.finishedAt).getTime() < REUSE_WINDOW_MS) {
      return { ...recent, reused: true };
    }
    throw new Error(`没有会话 ${sessionId} 的进行中轮次。请先在改文件之前运行 \`sdiff begin --session ${sessionId}\`。`);
  }

  return persistFinishedTurn(state.project, { ...state, sessionId }, file, { label, auto, context });
}

/**
 * Full file list with hunks for rendering, regenerated with N context lines
 * when asked. Files carry the index of the root they were changed in.
 */
export function turnPayload(projectDir, turn, { context } = {}) {
  projectDir = normalizeProjectDir(projectDir);
  const roots = normalizeRoots(turn);
  const rootCount = roots.length || 1;
  const requested = context === undefined || context === null ? 3 : Number(context);
  const files = [];
  const summary = { files: 0, insertions: 0, deletions: 0 };
  let truncated = false;
  let patchBytes = 0;

  roots.forEach((root, index) => {
    let patch = readTurnPatch(projectDir, turn.id, { rootIndex: index, totalRoots: rootCount });
    if (!patch && root.beforeTree && root.afterTree) {
      // Patch file missing or written by an older version: recompute.
      patch = diffTrees(root.beforeTree, root.afterTree, { context: requested });
    } else if (requested !== 3 && root.beforeTree && root.afterTree) {
      patch = diffTrees(root.beforeTree, root.afterTree, { context: requested });
    }
    const parsed = patch
      ? parsePatch(patch)
      : { files: [], summary: { files: 0, insertions: 0, deletions: 0 }, truncated: false };
    for (const file of parsed.files) {
      files.push({ ...file, root: index, rootPath: root.path });
    }
    summary.files += parsed.summary.files;
    summary.insertions += parsed.summary.insertions;
    summary.deletions += parsed.summary.deletions;
    truncated = truncated || parsed.truncated || Boolean(root.truncated);
    patchBytes += Buffer.byteLength(patch, 'utf8');
  });

  return {
    turn: { ...turn, roots },
    roots: roots.map((root, index) => ({
      index,
      path: root.path,
      name: root.name || projectName(root.path || ''),
      stats: root.stats || { files: 0, insertions: 0, deletions: 0 },
      missing: Boolean(root.missing),
    })),
    files,
    summary,
    truncated,
    patchBytes,
  };
}

export function listProjects() {
  let dirs = [];
  try {
    dirs = fs.readdirSync(paths.turns, { withFileTypes: true }).filter((d) => d.isDirectory());
  } catch {
    return [];
  }
  const projects = [];
  for (const dir of dirs) {
    const files = fs
      .readdirSync(path.join(paths.turns, dir.name))
      .filter((n) => n.endsWith('.json'));
    if (!files.length) continue;
    const turns = files
      .map((n) => readJson(path.join(paths.turns, dir.name, n)))
      .filter(Boolean)
      .sort((a, b) => String(b.startedAt).localeCompare(String(a.startedAt)));
    if (!turns.length) continue;
    projects.push({
      hash: dir.name,
      project: turns[0].project,
      name: turns[0].projectName,
      turns: turns.map((t) => ({
        id: t.id,
        label: t.label,
        startedAt: t.startedAt,
        finishedAt: t.finishedAt,
        stats: t.stats,
        roots: normalizeRoots(t).length || 1,
      })),
    });
  }
  projects.sort((a, b) => String(b.turns[0].startedAt).localeCompare(String(a.turns[0].startedAt)));
  return projects;
}

function deleteTurn(projectDir, turn) {
  const dir = projectDirPath(projectDir);
  let names = [];
  try { names = fs.readdirSync(dir); } catch {}
  for (const name of names) {
    if (name === `${turn.id}.json`) {
      try { fs.unlinkSync(path.join(dir, name)); } catch {}
    } else if (name.startsWith(`${turn.id}.`) && name.endsWith('.patch.gz')) {
      try { fs.unlinkSync(path.join(dir, name)); } catch {}
    }
  }
  deleteRefs(`${refBase(projectDir, turn.id)}/`);
}

/** Delete all but the newest `keep` turns of a project. Returns the count removed. */
export function cleanTurns(projectDir, keep = 20) {
  projectDir = normalizeProjectDir(projectDir);
  const doomed = listTurns(projectDir).slice(keep);
  for (const turn of doomed) deleteTurn(projectDir, turn);
  return doomed.length;
}

function isSameLocalDay(iso, now) {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return false;
  return (
    date.getFullYear() === now.getFullYear() &&
    date.getMonth() === now.getMonth() &&
    date.getDate() === now.getDate()
  );
}

/**
 * Turns started before today (local time). Without `projectDir` this spans every
 * project, which is what the review page's "clean history" button removes.
 */
export function listTurnsBeforeToday(projectDir, { now = new Date() } = {}) {
  const dirs = projectDir
    ? [normalizeProjectDir(projectDir)]
    : listProjects().map((project) => project.project);
  const out = [];
  for (const dir of dirs) {
    for (const turn of listTurns(dir)) {
      if (!isSameLocalDay(turn.startedAt, now)) out.push({ projectDir: dir, turn });
    }
  }
  return out;
}

/** Delete every turn that did not start today. Returns the count removed. */
export function cleanTurnsBeforeToday(projectDir, options = {}) {
  const doomed = listTurnsBeforeToday(projectDir, options);
  for (const { projectDir: dir, turn } of doomed) deleteTurn(dir, turn);
  return doomed.length;
}
