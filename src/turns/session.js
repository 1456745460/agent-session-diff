import fs from 'node:fs';
import path from 'node:path';
import { normalizeProjectDir, paths, projectHash, sessionKey } from '../paths.js';
import { normalizeRoots, readJson, writeJsonAtomic } from './repository.js';

const MISSING_SESSION = '缺少会话 id。请传 --session <当前对话会话id>，或设置 SDIFF_SESSION / PI_SESSION_ID。';

export function legacyStatePath(projectDir) {
  return path.join(paths.state, `${projectHash(projectDir)}.json`);
}

export function sessionStatePath(projectDir, sessionId) {
  return path.join(paths.state, projectHash(projectDir), `${sessionKey(sessionId)}.json`);
}

export function requireSessionId(sessionId) {
  const id = sessionId == null ? '' : String(sessionId).trim();
  if (!id) throw new Error(MISSING_SESSION);
  return id;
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
  fs.rmSync(file, { force: true });
}

export function saveState(state) {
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
  } catch (err) {
    if (err.code !== 'ENOENT') throw err;
    return out;
  }
  for (const dir of dirs) {
    const file = path.join(paths.state, dir.name, `${sessionKey(sessionId)}.json`);
    const state = readJson(file, { strict: true });
    if (state && state.sessionId === sessionId) out.push({ state, file });
  }
  return out;
}

/**
 * The open turn of this session, merging any duplicate open states a previous
 * version may have left behind. The newest state wins; the others contribute
 * their roots and are removed so one finish closes everything.
 */
export function openSession(sessionId) {
  const opens = findOpenStatesForSession(sessionId);
  if (!opens.length) return null;
  opens.sort((a, b) => String(b.state.startedAt).localeCompare(String(a.state.startedAt)));
  const main = opens[0];
  const roots = normalizeRoots(main.state);
  for (const other of opens.slice(1)) {
    for (const root of normalizeRoots(other.state)) {
      if (!roots.some((r) => r.path === root.path)) roots.push(root);
    }
  }
  if (roots.length !== normalizeRoots(main.state).length) {
    main.state = { ...main.state, roots };
    saveState(main.state);
  }
  for (const other of opens.slice(1)) unlinkStateFile(other.file);
  return main;
}

export function unlinkStateFile(file) {
  fs.rmSync(file, { force: true });
}
