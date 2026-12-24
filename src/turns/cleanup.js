import fs from 'node:fs';
import path from 'node:path';
import { normalizeProjectDir } from '../paths.js';
import { withMaintenance } from '../locks.js';
import { deleteRefs } from '../store.js';
import { listProjects } from './catalog.js';
import { projectDirPath, refBase, listTurns } from './repository.js';

function removeTurns(projectDir, turns) {
  if (!turns.length) return 0;
  const dir = projectDirPath(projectDir);
  const ids = new Set(turns.map(turn => turn.id));
  for (const name of fs.readdirSync(dir)) {
    if (name.endsWith('.patch.gz') && ids.has(name.split('.')[0])) {
      fs.unlinkSync(path.join(dir, name));
    }
  }
  deleteRefs(refBase(projectDir, ''), ids);
  for (const id of ids) fs.unlinkSync(path.join(dir, id + '.json'));
  return ids.size;
}

/** Delete all but the newest `keep` turns of a project. Returns the count removed. */
export function cleanTurns(projectDir, keep = 20) {
  projectDir = normalizeProjectDir(projectDir);
  if (!Number.isSafeInteger(keep) || keep < 0) throw new Error('keep 需要非负安全整数');
  return withMaintenance(() => removeTurns(projectDir, listTurns(projectDir).slice(keep)));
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
  const midnight = new Date(now).setHours(0, 0, 0, 0);
  for (const dir of dirs) {
    for (const turn of listTurns(dir)) {
      if (Date.parse(turn.startedAt) < midnight) out.push({ projectDir: dir, turn });
    }
  }
  return out;
}

/** Delete every turn that started before today. Returns the count removed. */
export function cleanTurnsBeforeToday(projectDir, options = {}) {
  return withMaintenance(() => {
    const doomed = listTurnsBeforeToday(projectDir, options);
    const groups = Map.groupBy(doomed, item => item.projectDir);
    for (const [dir, items] of groups) removeTurns(dir, items.map(item => item.turn));
    return doomed.length;
  });
}
