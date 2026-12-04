import { normalizeProjectDir } from './paths.js';

/**
 * A running server keeps its ES modules in memory, so one started from a code
 * directory that was later moved or deleted still answers `/api/*` — while every
 * static request re-reads `public/` from that vanished path and 404s. The health
 * payload names the code root (and whether the assets are readable) so the CLI
 * can tell "my own server" from "a zombie from another code directory".
 */
export function isCurrentService(body, codeRoot) {
  if (!body || body.ok !== true) return false;
  if (body.assets === false) return false;
  if (typeof body.root !== 'string' || !body.root) return false;
  return normalizeProjectDir(body.root) === normalizeProjectDir(codeRoot);
}
