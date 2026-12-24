import { normalizeProjectDir, projectName } from '../paths.js';
import { diffTrees } from '../store.js';
import { parsePatch } from '../diff.js';
import { normalizeRoots } from './repository.js';
import { readTurnPatch } from './patch.js';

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
      ? parsePatch(patch, { maxFiles: Infinity })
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
