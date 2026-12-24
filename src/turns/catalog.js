import fs from 'node:fs';
import path from 'node:path';
import { paths } from '../paths.js';
import { getTurn, normalizeRoots, readJson, writeJsonAtomic } from './repository.js';

const cache = new Map();
const locations = new Map();

// Finished JSON files are immutable. Atomic publication and deletion both
// change the directory timestamp. Only read new records on a cache miss.
function projectIndex(hash) {
  const dir = path.join(paths.turns, hash);
  const stamp = String(fs.statSync(dir, { bigint: true }).mtimeNs);
  const file = path.join(paths.home, 'catalog', hash + '.json');
  const cached = cache.get(hash);
  if (cached?.stamp === stamp) return cached;
  const saved = cached || readJson(file);
  const valid = Array.isArray(saved?.rows) && saved.rows.every(row =>
    row?.id && row.project && Array.isArray(row.roots));
  const previous = valid ? saved : null;
  if (previous?.stamp === stamp) return previous;
  const known = new Map((previous?.rows || []).map(row => [row.id, row]));
  const rows = [];
  for (const name of fs.readdirSync(dir)) {
    if (!name.endsWith('.json')) continue;
    const id = name.slice(0, -5);
    if (known.has(id)) {
      rows.push(known.get(id));
      continue;
    }
    const turn = readJson(path.join(dir, name));
    if (!turn?.project || turn.id !== id) continue;
    const { project, projectName, label, startedAt, finishedAt, stats, sessionId } = turn;
    const roots = normalizeRoots(turn).map(root => root.path);
    rows.push({ id, project, projectName, label, startedAt, finishedAt, stats, sessionId, roots });
  }
  rows.sort((a, b) => String(b.startedAt).localeCompare(String(a.startedAt)));
  const index = { stamp, rows };
  try { writeJsonAtomic(file, index); } catch { /* A read-only history still works. */ }
  return index;
}

function refresh() {
  if (!fs.existsSync(paths.turns)) return;
  const dirs = fs.readdirSync(paths.turns, { withFileTypes: true });
  for (const dir of dirs) {
    if (!dir.isDirectory()) continue;
    const index = projectIndex(dir.name);
    const previous = cache.get(dir.name);
    if (index === previous) continue;
    for (const row of previous?.rows || []) locations.delete(row.id);
    for (const row of index.rows) locations.set(row.id, row.project);
    cache.set(dir.name, index);
  }
}

export function findTurn(id) {
  if (!id) return null;
  if (!locations.has(id)) refresh();
  const project = locations.get(id);
  return project ? getTurn(project, id) : null;
}

export function listProjects(limit = Infinity) {
  refresh();
  const projects = [];
  for (const [hash, { rows }] of cache) {
    if (!rows.length) continue;
    const { project, projectName: name } = rows[0];
    const turns = rows.slice(0, limit).map(({ id, label, startedAt, finishedAt, stats, roots }) =>
      ({ id, label, startedAt, finishedAt, stats, roots: roots.length || 1 }));
    projects.push({ hash, project, name, turns });
  }
  return projects.sort((a, b) => String(b.turns[0].startedAt).localeCompare(String(a.turns[0].startedAt)));
}

export function recentTurnForSession(sessionId, { projectDir }) {
  refresh();
  let best;
  for (const { rows } of cache.values()) {
    for (const row of rows) {
      if (row.sessionId !== sessionId || !row.roots.includes(projectDir)) continue;
      if (!best || row.finishedAt > best.finishedAt) best = row;
    }
  }
  return best ? getTurn(best.project, best.id) : null;
}
