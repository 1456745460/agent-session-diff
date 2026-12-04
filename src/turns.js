import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

import { diffTrees, ensureStore, lastCommitFor, snapshot, deleteRefs } from './store.js';
import { parsePatch } from './diff.js';
import { normalizeProjectDir, paths, projectHash, projectName, turnId } from './paths.js';

const REUSE_WINDOW_MS = 5 * 60 * 1000;

function projectDirPath(projectDir) {
  return path.join(paths.turns, projectHash(projectDir));
}

function statePath(projectDir) {
  return path.join(paths.state, `${projectHash(projectDir)}.json`);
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

export function readState(projectDir) {
  projectDir = normalizeProjectDir(projectDir);
  return readJson(statePath(projectDir));
}

export function clearState(projectDir) {
  try { fs.unlinkSync(statePath(projectDir)); } catch {}
}

function saveState(projectDir, state) {
  writeJsonAtomic(statePath(projectDir), state);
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

/**
 * Snapshot the work tree as the start of a new turn. If the previous turn was
 * never finished (agent forgot), close it first so history stays truthful.
 */
export function beginTurn(projectDir, { label = '', autoClose = true } = {}) {
  projectDir = normalizeProjectDir(projectDir);
  ensureStore();
  let autoClosed = null;
  if (readState(projectDir) && autoClose) {
    try {
      autoClosed = finishTurn(projectDir, { auto: true });
    } catch {
      clearState(projectDir);
    }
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
    label,
    project: projectDir,
    projectName: projectName(projectDir),
    startedAt,
    beforeTree: tree,
    beforeCommit: commit,
  });
  return { id, startedAt, beforeTree: tree, autoClosed };
}

/**
 * Snapshot the work tree as the end of the open turn, compute the diff and
 * persist the turn. Idempotent: finishing twice within the reuse window
 * returns the already-closed turn instead of failing.
 */
export function finishTurn(projectDir, { label = '', auto = false, context = 3 } = {}) {
  projectDir = normalizeProjectDir(projectDir);
  ensureStore();
  const state = readState(projectDir);
  if (!state) {
    const last = lastTurn(projectDir);
    if (last && Date.now() - new Date(last.finishedAt).getTime() < REUSE_WINDOW_MS) {
      return { ...last, reused: true };
    }
    throw new Error('没有进行中的轮次。请先在改文件之前运行 `sdiff begin`。');
  }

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
  clearState(projectDir);
  return turn;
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

/** Delete all but the newest `keep` turns of a project. Returns the count removed. */
export function cleanTurns(projectDir, keep = 20) {
  projectDir = normalizeProjectDir(projectDir);
  const turns = listTurns(projectDir);
  const doomed = turns.slice(keep);
  for (const turn of doomed) {
    try { fs.unlinkSync(turnJsonPath(projectDir, turn.id)); } catch {}
    try { fs.unlinkSync(turnPatchPath(projectDir, turn.id)); } catch {}
    deleteRefs(`refs/turns/${projectHash(projectDir)}/${turn.id}/`);
  }
  return doomed.length;
}
