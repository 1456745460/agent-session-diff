import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { projectDirPath } from './repository.js';

/**
 * One patch per project root. A single-root turn keeps the historical
 * `<id>.patch.gz` name so older readers still find it.
 */
function turnPatchPath(projectDir, id, { rootIndex = null, totalRoots = 1 } = {}) {
  const name = totalRoots > 1 ? `${id}.${rootIndex ?? 0}.patch.gz` : `${id}.patch.gz`;
  return path.join(projectDirPath(projectDir), name);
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
