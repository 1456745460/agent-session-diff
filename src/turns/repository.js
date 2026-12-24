import fs from 'node:fs';
import path from 'node:path';
import { normalizeProjectDir, paths, projectHash, projectName } from '../paths.js';

export function projectDirPath(projectDir) {
  return path.join(paths.turns, projectHash(projectDir));
}

export function refBase(projectDir, id) {
  return `refs/turns/${projectHash(projectDir)}/${id}`;
}

export function turnJsonPath(projectDir, id) {
  return path.join(projectDirPath(projectDir), `${id}.json`);
}

export function writeJsonAtomic(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(value, null, 2));
  fs.renameSync(tmp, file);
}

export function readJson(file, { strict = false } = {}) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (err) {
    if (err.code !== 'ENOENT' && (strict || !(err instanceof SyntaxError))) throw err;
    return null;
  }
}

export function listTurns(projectDir) {
  projectDir = normalizeProjectDir(projectDir);
  const dir = projectDirPath(projectDir);
  let names = [];
  try {
    names = fs.readdirSync(dir).filter((n) => n.endsWith('.json'));
  } catch (err) {
    if (err.code !== 'ENOENT') throw err;
    return [];
  }
  return names
    .map(name => readJson(path.join(dir, name)))
    .filter((turn, index) => turn?.id && names[index] === turn.id + '.json')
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
