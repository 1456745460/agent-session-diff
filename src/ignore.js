import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { git } from './git.js';
import { normalizeProjectDir, paths, projectHash } from './paths.js';

/**
 * A single file larger than this never enters a snapshot, whatever its
 * extension. Extension rules always miss something; this caps the cost.
 */
export const MAX_SNAPSHOT_BYTES = 2 * 1024 * 1024;

const DEFAULTS_FILE = new URL('../defaults/exclude', import.meta.url);

function readText(file) {
  try {
    return fs.readFileSync(file, 'utf8');
  } catch {
    return '';
  }
}

let cachedDefaults = null;

/** Built-in rules, shipped as a plain text file so they stay readable. */
function defaultRules() {
  if (cachedDefaults === null) cachedDefaults = readText(DEFAULTS_FILE);
  return cachedDefaults;
}

let cachedGlobal;

/** The user's own global excludes file, resolved the way git resolves it. */
function globalExcludesFile() {
  if (cachedGlobal !== undefined) return cachedGlobal;
  const configured = git(['config', '--get', '--path', 'core.excludesFile'], { allowFailure: true });
  const value = configured ? configured.trim() : '';
  cachedGlobal = value
    ? value
    : path.join(process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config'), 'git', 'ignore');
  return cachedGlobal;
}

/**
 * Build the per-project excludes file passed to `git add` as
 * `core.excludesFile`. Order inside the file decides priority (later wins):
 *
 *   1. built-in defaults — the floor, so a missing .gitignore still excludes
 *      .svn/, node_modules/, build output, binaries and media;
 *   2. the user's global excludes — an explicit user rule beats a default;
 *   3. the project's own `.sdiffignore` — the narrowest override we read.
 *
 * A project `.gitignore` outranks this whole file, so `!logo.png` there still
 * brings a file back.
 */
export function excludesFileFor(projectDir) {
  projectDir = normalizeProjectDir(projectDir);
  const globalFile = globalExcludesFile();

  const parts = [
    '# sdiff excludes — later rules win; a project .gitignore still outranks this file.',
    defaultRules().trim(),
  ];
  const globalRules = readText(globalFile).trim();
  if (globalRules) parts.push(`# user global excludes (${globalFile})`, globalRules);
  const projectRules = readText(path.join(projectDir, '.sdiffignore')).trim();
  if (projectRules) parts.push('# project .sdiffignore', projectRules);

  const body = `${parts.filter(Boolean).join('\n')}\n`;
  const target = path.join(paths.excludes, `${projectHash(projectDir)}.ignore`);
  try {
    // Rewrite only when the merged rules changed: the file is read by git from
    // an absolute path, so a stale one would silently drop a new .sdiffignore.
    if (readText(target) === body) return target;
    fs.mkdirSync(paths.excludes, { recursive: true });
    const tmp = `${target}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, body);
    fs.renameSync(tmp, target);
  } catch {
    // A read-only home must not block snapshots; git then sees only .gitignore.
  }
  return target;
}

/** Candidates that exceed the cap, as { path, size } with a relative path. */
export function oversizeFiles(projectDir, candidates) {
  const skipped = [];
  for (const rel of candidates) {
    let size;
    try {
      size = fs.lstatSync(path.join(projectDir, rel)).size;
    } catch {
      continue;
    }
    if (size > MAX_SNAPSHOT_BYTES) skipped.push({ path: rel, size });
  }
  return skipped;
}

/** `:(exclude,literal)` pathspecs, so glob characters in a name stay literal. */
export function excludePathspecs(relPaths) {
  return relPaths.map((rel) => `:(exclude,literal)${rel}`);
}
