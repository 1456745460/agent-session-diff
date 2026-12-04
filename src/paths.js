import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const HOME = process.env.SDIFF_HOME || path.join(os.homedir(), '.session-diff-git');

export const paths = {
  home: HOME,
  objects: path.join(HOME, 'objects.git'),
  indexes: path.join(HOME, 'indexes'),
  turns: path.join(HOME, 'turns'),
  state: path.join(HOME, 'state'),
  excludes: path.join(HOME, 'excludes'),
  runtime: path.join(HOME, 'runtime.json'),
  log: path.join(HOME, 'server.log'),
};

export const DEFAULT_PORT = Number(process.env.SDIFF_PORT || 4399);

/** Resolve symlinks so /tmp/x and /private/tmp/x are the same project. */
export function normalizeProjectDir(dir) {
  const abs = path.resolve(dir);
  try {
    return fs.realpathSync.native(abs);
  } catch {
    return abs;
  }
}

export function projectHash(dir) {
  return crypto.createHash('sha1').update(dir).digest('hex').slice(0, 12);
}

export function projectName(dir) {
  return path.basename(dir) || dir;
}

export function nowStamp() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return (
    `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}` +
    `-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`
  );
}

export function randomSuffix() {
  return crypto.randomBytes(3).toString('hex');
}

export function turnId() {
  return `${nowStamp()}-${randomSuffix()}`;
}

/** Filesystem-safe key for a conversation session id. */
export function sessionKey(sessionId) {
  return crypto.createHash('sha1').update(String(sessionId)).digest('hex').slice(0, 12);
}
// smoke
