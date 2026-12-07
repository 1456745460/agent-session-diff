import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'sdiff-cli-'));
const BIN = fileURLToPath(new URL('../bin/sdiff.js', import.meta.url));

/**
 * `finish` starts a page service. Keep it off 4399 so a test run never
 * replaces the service the user is looking at (which would leave it running
 * from a deleted temp cwd — the exact failure this suite must not cause).
 */
const PORT = await new Promise((resolve, reject) => {
  const probe = net.createServer();
  probe.once('error', reject);
  probe.listen(0, '127.0.0.1', () => {
    const { port } = probe.address();
    probe.close(() => resolve(port));
  });
});

test.after(() => {
  try {
    const runtime = JSON.parse(fs.readFileSync(path.join(HOME, 'runtime.json'), 'utf8'));
    if (runtime.pid) process.kill(runtime.pid, 'SIGTERM');
  } catch {}
});

function project() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sdiff-cli-proj-'));
  fs.writeFileSync(path.join(dir, 'index.js'), 'console.log(1);\n');
  return dir;
}

function run(args, { cwd, env = {} } = {}) {
  const clean = { ...process.env };
  delete clean.PI_SESSION_ID;
  delete clean.SDIFF_SESSION;
  return spawnSync(process.execPath, [BIN, ...args], {
    cwd,
    encoding: 'utf8',
    env: {
      ...clean,
      SDIFF_HOME: HOME,
      SDIFF_PORT: String(PORT),
      SDIFF_NO_OPEN: '1',
      ...env,
    },
  });
}

test('begin without session id fails', () => {
  const dir = project();
  const res = run(['begin', '-l', 'x'], { cwd: dir });
  assert.notEqual(res.status, 0);
  assert.match(res.stderr, /缺少会话 id/);
});

test('finish without session id fails', () => {
  const dir = project();
  const res = run(['finish'], { cwd: dir });
  assert.notEqual(res.status, 0);
  assert.match(res.stderr, /缺少会话 id/);
});

test('--session flag begin and finish the same conversation', () => {
  const dir = project();
  const began = run(['begin', '-l', 'cli', '--session', 'chat-cli'], { cwd: dir });
  assert.equal(began.status, 0, began.stderr);
  assert.match(began.stdout, /会话 chat-cli/);
  fs.writeFileSync(path.join(dir, 'index.js'), 'console.log(2);\n');
  const finished = run(['finish', '--session', 'chat-cli'], { cwd: dir });
  assert.equal(finished.status, 0, finished.stderr);
  assert.match(finished.stdout, /轮次 /);
});

test('PI_SESSION_ID env is enough without --session', () => {
  const dir = project();
  const env = { PI_SESSION_ID: 'env-chat' };
  const began = run(['begin', '-l', 'env'], { cwd: dir, env });
  assert.equal(began.status, 0, began.stderr);
  fs.writeFileSync(path.join(dir, 'n.txt'), 'n\n');
  const finished = run(['finish'], { cwd: dir, env });
  assert.equal(finished.status, 0, finished.stderr);
});

test('SDIFF_SESSION wins over PI_SESSION_ID', () => {
  const dir = project();
  const began = run(['begin', '-l', 'prefer'], {
    cwd: dir,
    env: { SDIFF_SESSION: 'preferred', PI_SESSION_ID: 'other' },
  });
  assert.equal(began.status, 0, began.stderr);
  assert.match(began.stdout, /会话 preferred/);
  const statusOther = run(['status', '--session', 'other'], { cwd: dir });
  assert.equal(statusOther.status, 0, statusOther.stderr);
  assert.match(statusOther.stdout, /没有进行中/);
  const statusPref = run(['status', '--session', 'preferred'], { cwd: dir });
  assert.match(statusPref.stdout, /进行中/);
});
