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

function turnPatchPath(projectDir, id) {
  return path.join(projectDirPath(projectDir), `${id}.patch.gz`);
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

function saveState(projectDir, state) {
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

function lastTurnForSession(projectDir, sessionId) {
  return listTurns(projectDir).find((t) => t.sessionId === sessionId) || null;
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

export function readTurnPatch(projectDir, id) {
  try {
    return zlib.gunzipSync(fs.readFileSync(turnPatchPath(projectDir, id))).toString('utf8');
  } catch {
    return '';
  }
}

export function writeTurnPatch(projectDir, id, patch) {
  fs.mkdirSync(projectDirPath(projectDir), { recursive: true });
  const tmp = `${turnPatchPath(projectDir, id)}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, zlib.gzipSync(Buffer.from(patch, 'utf8'), { level: 6 }));
  fs.renameSync(tmp, turnPatchPath(projectDir, id));
}

function unlinkStateFile(file) {
  try { fs.unlinkSync(file); } catch {}
}

function persistFinishedTurn(projectDir, state, file, { label = '', auto = false, context = 3 } = {}) {
  const { tree, commit } = snapshot(projectDir, {
    ref: `${refBase(projectDir, state.id)}/end`,
    message: `sdiff end ${state.id}`,
    parent: state.beforeCommit,
  });
  const patch = diffTrees(state.beforeTree, tree, { context });
  const parsed = parsePatch(patch);
  const finishedAt = new Date().toISOString();

  const turn = {
    id: state.id,
    sessionId: state.sessionId || '',
    project: projectDir,
    projectName: projectName(projectDir),
    label: label || state.label || '',
    startedAt: state.startedAt,
    finishedAt,
    beforeTree: state.beforeTree,
    afterTree: tree,
    beforeCommit: state.beforeCommit,
    afterCommit: commit,
    stats: parsed.summary,
    files: parsed.files.map((f) => ({
      path: f.path,
      oldPath: f.oldPath,
      status: f.status,
      insertions: f.insertions,
      deletions: f.deletions,
      binary: Boolean(f.binary),
      image: Boolean(f.image),
    })),
    truncated: parsed.truncated,
    auto,
  };

  writeJsonAtomic(turnJsonPath(projectDir, turn.id), turn);
  writeTurnPatch(projectDir, turn.id, patch);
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

/**
 * Snapshot the work tree as the start of a new turn. If this session's previous
 * turn was never finished (agent forgot), close it first so history stays truthful.
 * A leftover pre-session singleton state is also closed so it cannot be claimed
 * by a later finish from another conversation.
 */
export function beginTurn(projectDir, { label = '', autoClose = true, sessionId } = {}) {
  projectDir = normalizeProjectDir(projectDir);
  sessionId = requireSessionId(sessionId);
  ensureStore();
  let autoClosed = null;
  if (autoClose) {
    const openFile = sessionStatePath(projectDir, sessionId);
    if (readJson(openFile)) {
      try {
        autoClosed = persistFinishedTurn(projectDir, readJson(openFile), openFile, { auto: true });
      } catch {
        unlinkStateFile(openFile);
      }
    }
    const closedLegacy = closeLegacyState(projectDir);
    if (!autoClosed) autoClosed = closedLegacy;
  }

  const id = turnId();
  const startedAt = new Date().toISOString();
  const parent = lastCommitFor(`refs/turns/${projectHash(projectDir)}/`);
  const { tree, commit } = snapshot(projectDir, {
    ref: `${refBase(projectDir, id)}/begin`,
    message: `sdiff begin ${id}`,
    parent,
  });
  saveState(projectDir, {
    id,
    sessionId,
    label,
    project: projectDir,
    projectName: projectName(projectDir),
    startedAt,
    beforeTree: tree,
    beforeCommit: commit,
  });
  return { id, sessionId, startedAt, beforeTree: tree, autoClosed };
}

/**
 * Snapshot the work tree as the end of this session's open turn, compute the
 * diff and persist it. Idempotent: finishing twice within the reuse window
 * returns the already-closed turn instead of failing. A leftover unscoped
 * (pre-session) state is claimed by the first finish that has no session file.
 */
export function finishTurn(projectDir, { label = '', auto = false, context = 3, sessionId } = {}) {
  projectDir = normalizeProjectDir(projectDir);
  sessionId = requireSessionId(sessionId);
  ensureStore();

  const sessionFile = sessionStatePath(projectDir, sessionId);
  let state = readJson(sessionFile);
  let file = sessionFile;
  if (!state) {
    const legacyFile = legacyStatePath(projectDir);
    const legacy = readJson(legacyFile);
    if (legacy) {
      state = { ...legacy, sessionId };
      file = legacyFile;
    }
  }
  if (!state) {
    const last = lastTurnForSession(projectDir, sessionId);
    if (last && Date.now() - new Date(last.finishedAt).getTime() < REUSE_WINDOW_MS) {
      return { ...last, reused: true };
    }
    throw new Error(`没有会话 ${sessionId} 的进行中轮次。请先在改文件之前运行 \`sdiff begin --session ${sessionId}\`。`);
  }

  return persistFinishedTurn(projectDir, { ...state, sessionId }, file, { label, auto, context });
}

/** Full file list with hunks for rendering, optionally regenerated with N context lines. */
export function turnPayload(projectDir, turn, { context } = {}) {
  projectDir = normalizeProjectDir(projectDir);
  let patch = readTurnPatch(projectDir, turn.id);
  if (context !== undefined && context !== null && Number(context) !== 3) {
    patch = diffTrees(turn.beforeTree, turn.afterTree, { context: Number(context) });
  }
  const parsed = patch ? parsePatch(patch) : { files: [], summary: turn.stats, truncated: false };
  return {
    turn,
    files: parsed.files,
    summary: parsed.summary,
    truncated: parsed.truncated,
    patchBytes: Buffer.byteLength(patch, 'utf8'),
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
      })),
    });
  }
  projects.sort((a, b) => String(b.turns[0].startedAt).localeCompare(String(a.turns[0].startedAt)));
  return projects;
}

function deleteTurn(projectDir, turn) {
  try { fs.unlinkSync(turnJsonPath(projectDir, turn.id)); } catch {}
  try { fs.unlinkSync(turnPatchPath(projectDir, turn.id)); } catch {}
  deleteRefs(`refs/turns/${projectHash(projectDir)}/${turn.id}/`);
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
