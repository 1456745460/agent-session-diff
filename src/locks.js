import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { paths } from './paths.js';

const pause = new Int32Array(new SharedArrayBuffer(4));

// Publish a non-empty directory atomically. A dead owner's unique marker
// can never remove a replacement owner's marker, even with two waiters.
export function withLock(name, action) {
  const dir = path.join(paths.home, 'locks');
  fs.mkdirSync(dir, { recursive: true });
  const target = path.join(dir, name);
  const token = process.pid + '-' + randomUUID();
  const pending = path.join(dir, token);
  fs.mkdirSync(pending);
  fs.writeFileSync(path.join(pending, token), '');
  const deadline = Date.now() + 120_000;
  let acquired = false;
  try {
    while (!acquired) {
      try {
        fs.renameSync(pending, target);
        acquired = true;
      } catch (error) {
        if (!['EEXIST', 'ENOTEMPTY', 'EPERM'].includes(error.code)) throw error;
        try {
          const [owner] = fs.readdirSync(target);
          if (owner) {
            try {
              process.kill(Number(owner.split('-')[0]), 0);
            } catch (err) {
              if (err.code === 'ESRCH') fs.unlinkSync(path.join(target, owner));
            }
          }
        } catch (err) {
          if (err.code !== 'ENOENT') throw err;
        }
        if (Date.now() >= deadline) throw new Error('等待 sdiff 锁超时 ' + name);
        Atomics.wait(pause, 0, 0, 25);
      }
    }
    return action();
  } finally {
    const folder = acquired ? target : pending;
    fs.unlinkSync(path.join(folder, token));
    try { fs.rmdirSync(folder); } catch (err) {
      if (!['ENOENT', 'ENOTEMPTY', 'EEXIST'].includes(err.code)) throw err;
    }
  }
}

// Snapshot writers may overlap across projects. Maintenance blocks new
// writers and waits until all in-flight Git objects have a durable ref.
const writers = path.join(paths.home, 'writers');
// All protected callbacks are synchronous. A snapshot inside a session
// transaction shares its outer marker so maintenance cannot split the turn.
let writing = false;
export function withWriter(action) {
  if (writing) return action();
  const marker = path.join(writers, process.pid + '-' + randomUUID());
  withLock('store', () => {
    fs.mkdirSync(writers, { recursive: true });
    fs.writeFileSync(marker, '');
  });
  writing = true;
  try {
    return action();
  } finally {
    writing = false;
    fs.unlinkSync(marker);
  }
}

export function withMaintenance(action) {
  return withLock('store', () => {
    fs.mkdirSync(writers, { recursive: true });
    const deadline = Date.now() + 120_000;
    while (fs.readdirSync(writers).length) {
      for (const marker of fs.readdirSync(writers)) {
        try { process.kill(Number(marker.split('-')[0]), 0); } catch (err) {
          if (err.code === 'ESRCH') fs.rmSync(path.join(writers, marker), { force: true });
        }
      }
      if (Date.now() >= deadline) throw new Error('等待快照写入超时');
      Atomics.wait(pause, 0, 0, 25);
    }
    return action();
  });
}
