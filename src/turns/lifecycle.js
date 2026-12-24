import fs from 'node:fs';
import { withLock, withWriter } from '../locks.js';
import { diffTrees, ensureStore, diffStat, snapshot } from '../store.js';
import { parsePatch } from '../diff.js';
import { normalizeProjectDir, projectName, sessionKey, turnId } from '../paths.js';
import { writeTurnPatch } from './patch.js';
import { requireSessionId, openSession, legacyStatePath, saveState, unlinkStateFile } from './session.js';
import { recentTurnForSession } from './catalog.js';
import { normalizeRoots, readJson, refBase, turnJsonPath, writeJsonAtomic } from './repository.js';

const REUSE_WINDOW_MS = 5 * 60 * 1000;

function persistFinishedTurn(projectDir, state, file, { label = '', auto = false, context = 3 } = {}) {
  projectDir = normalizeProjectDir(projectDir);
  ensureStore();
  // JSON publication is the commit point. A crash before unlink must not
  // let a later finish include edits that happened after this turn ended.
  const published = readJson(turnJsonPath(projectDir, state.id), { strict: true });
  if (published) {
    unlinkStateFile(file);
    return { ...published, reused: true };
  }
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
    const parsed = parsePatch(patch, { maxFiles: Infinity, metadataOnly: true });
    const stats = diffStat(root.beforeTree, tree);
    const totals = { files: stats.length, insertions: 0, deletions: 0 };
    for (const item of stats) {
      totals.insertions += item.insertions;
      totals.deletions += item.deletions;
    }
    writeTurnPatch(projectDir, state.id, patch, { rootIndex: index, totalRoots: roots.length });
    afterRoots.push({
      ...root,
      afterTree: tree,
      afterCommit: commit,
      missing: false,
      stats: totals,
      truncated: parsed.truncated,
      patchBytes: Buffer.byteLength(patch, 'utf8'),
    });
    for (const [position, item] of stats.entries()) {
      const changed = parsed.files[position];
      files.push({
        path: item.path,
        oldPath: item.oldPath || (changed.status === 'A' ? undefined : item.path),
        status: changed.status,
        insertions: item.insertions,
        deletions: item.deletions,
        truncated: Boolean(changed.truncated),
        binary: Boolean(changed.binary),
        image: Boolean(changed.image),
        root: index,
      });
    }
    summary.files += totals.files;
    summary.insertions += totals.insertions;
    summary.deletions += totals.deletions;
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
    formatVersion: 2,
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
  const state = readJson(file, { strict: true });
  if (!state) return null;
  return persistFinishedTurn(projectDir, state, file, { auto: true });
}

function rootSnapshot(projectDir, state, root) {
  const { tree, commit } = snapshot(root.path, {
    ref: `${refBase(projectDir, state.id)}/begin-${root.index}`,
    message: `sdiff begin ${state.id} ${root.name || root.index}`,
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
export function beginTurn(projectDir, options = {}) {
  const key = sessionKey(requireSessionId(options.sessionId));
  return withLock('session-' + key, () => withWriter(() => beginTurnLocked(projectDir, options)));
}

function beginTurnLocked(projectDir, { label = '', autoClose = true, sessionId, forceNew = false } = {}) {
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
          autoClosed = persistFinishedTurn(state.project, state, open.file, { auto: true });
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
        const startedAt = new Date().toISOString();
        const { tree, commit } = rootSnapshot(state.project, state, {
          path: projectDir,
          name: projectName(projectDir),
          index: roots.length,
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
      autoClosed = persistFinishedTurn(open.state.project, open.state, open.file, { auto: true });
    }
  }

  if (autoClose) {
    const closedLegacy = closeLegacyState(projectDir);
    if (!autoClosed) autoClosed = closedLegacy;
  }

  const id = turnId();
  const startedAt = new Date().toISOString();
  const { tree, commit } = rootSnapshot(projectDir, { id }, {
    path: projectDir,
    name: projectName(projectDir),
    index: 0,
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
export function finishTurn(projectDir, options = {}) {
  const key = sessionKey(requireSessionId(options.sessionId));
  return withLock('session-' + key, () => withWriter(() => finishTurnLocked(projectDir, options)));
}

function finishTurnLocked(projectDir, { label = '', auto = false, context = 3, sessionId } = {}) {
  projectDir = normalizeProjectDir(projectDir);
  sessionId = requireSessionId(sessionId);
  ensureStore();

  const open = openSession(sessionId);
  let state = open?.state || null;
  let file = open?.file || null;
  if (!state) {
    const legacyFile = legacyStatePath(projectDir);
    const legacy = readJson(legacyFile, { strict: true });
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
