import { parentPort } from 'node:worker_threads';
import os from 'node:os';
import { diffTrees, readBlob, gc } from './store.js';
import { parsePatch } from './diff.js';
import {
  findTurn as lookup, listProjects, normalizeRoots, normalizeTurnFiles, turnPayload,
  cleanTurnsBeforeToday, listTurnsBeforeToday,
} from './turns.js';

// Older metadata may have mistaken hunk lines for paths or counted only
// preview rows. Recover from the archived patch once per recently viewed turn.
const repaired = new Map();
function findTurn(id) {
  const turn = lookup(id);
  if (!turn || turn.formatVersion >= 2) return turn;
  if (repaired.has(id)) return repaired.get(id);
  const { files, summary } = turnPayload(turn.project, turn);
  turn.files = files.map(({ hunks, meta, ...file }) => file);
  turn.stats = summary;
  if (repaired.size >= 8) repaired.delete(repaired.keys().next().value);
  repaired.set(id, turn);
  return turn;
}

function bootstrap(params) {
  const projects = listProjects(60);
  const project = projects.find(p => p.project === params.get('project')) || projects[0];
  const turn = findTurn(params.get('turn')) || findTurn(project?.turns[0].id);
  if (!turn) return { projects, project: null, turns: [], turn: null, files: [], summary: { files: 0, insertions: 0, deletions: 0 } };
  const turns = projects.find(p => p.project === turn.project)?.turns || [];
  if (!turns.some(item => item.id === turn.id)) {
    const { id, label, startedAt, finishedAt, stats } = turn;
    turns.push({ id, label, startedAt, finishedAt, stats, roots: normalizeRoots(turn).length });
  }
  const roots = normalizeRoots(turn).map((root, index) => ({ ...root, index }));
  const lazy = params.get('lazy') === '1' && Array.isArray(turn.files);
  const payload = lazy ? {
    turn: { ...turn, roots, files: undefined }, roots, files: normalizeTurnFiles(turn),
    summary: turn.stats, truncated: turn.truncated, patchBytes: roots.reduce((n, root) => n + (root.patchBytes || 0), 0),
  } : turnPayload(turn.project, turn);
  return { ...payload, projects, turns, home: os.homedir(), open: Boolean(turn.open),
    project: { path: turn.project, name: turn.projectName } };
}

function search(turn, params) {
  const query = (params.get('q') || '').toLowerCase();
  const changed = new Set();
  for (const [index, root] of normalizeRoots(turn).entries()) {
    if (!root.afterTree) continue;
    const patch = diffTrees(root.beforeTree, root.afterTree, { context: 0, ignore: params.get('ignore') === '1' });
    for (const section of patch.split(/^diff --git /m).slice(1)) {
      const file = parsePatch('diff --git ' + section, { maxLinesPerFile: Infinity }).files[0];
      if (file.hunks.some(h => h.lines.some(line => line.type !== ' ' && line.text.toLowerCase().includes(query)))) {
        changed.add(index + ':' + file.path);
      }
    }
  }
  const matches = [];
  normalizeTurnFiles(turn).forEach((file, index) => {
    if (changed.has(file.root + ':' + file.path)) matches.push(index);
  });
  return { matches };
}

function review(url, dryRun) {
  const { pathname, searchParams: params } = new URL(url);
  if (pathname === '/api/bootstrap') return bootstrap(params);
  if (pathname === '/api/projects') return { projects: listProjects() };
  if (pathname === '/api/clean-turns') {
    if (dryRun) return { dryRun, removed: listTurnsBeforeToday().length };
    const removed = cleanTurnsBeforeToday();
    if (removed) gc();
    return { dryRun, removed };
  }
  const turn = findTurn(params.get('turn'));
  if (!turn) return null;
  if (pathname === '/api/turn') return turnPayload(turn.project, turn, { context: params.get('context') });
  if (pathname === '/api/search') return search(turn, params);
  const index = Number(params.get('root') || 0);
  const root = normalizeRoots(turn)[index];
  if (!root?.afterTree) return null;
  const { beforeTree, afterTree } = root;
  if (pathname === '/api/export') return diffTrees(beforeTree, afterTree, { binary: true });
  const name = params.get('path');
  const file = normalizeTurnFiles(turn).find(f => f.root === index && (f.path === name || f.oldPath === name));
  if (!name || !file) return null;
  if (pathname === '/api/diff') {
    const files = [...new Set([file.path, file.oldPath].filter(Boolean))];
    const patch = diffTrees(beforeTree, afterTree, { files, ignore: params.get('ignore') === '1' });
    const parsed = parsePatch(patch).files.find(item => item.path === file.path);
    return { hunks: parsed?.hunks || [], truncated: Boolean(parsed?.truncated) };
  }
  const blob = readBlob(params.get('side') === 'old' ? beforeTree : afterTree, name);
  if (blob === null) return null;
  return pathname === '/api/raw' ? blob : { text: blob.toString('utf8').slice(0, 4_000_000) };
}

parentPort.on('message', ({ id, url, dryRun }) => {
  try {
    parentPort.postMessage({ id, result: review(url, dryRun) });
  } catch (err) {
    parentPort.postMessage({ id, error: err.message });
  }
});
