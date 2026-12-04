import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

// Isolate the object store before paths.js is first imported.
const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'sdiff-server-test-'));
process.env.SDIFF_HOME = HOME;
const { startWebServer } = await import('../src/server.js');

const CODE_ROOT = fileURLToPath(new URL('..', import.meta.url));

test('serves the review page and reports its own code root', async () => {
  const { server, port } = await startWebServer({ port: 0, recordRuntime: false });
  const base = `http://127.0.0.1:${port}`;
  try {
    const health = await (await fetch(`${base}/api/health`)).json();
    assert.equal(health.ok, true);
    assert.equal(health.assets, true);
    assert.equal(
      fs.realpathSync.native(health.root),
      fs.realpathSync.native(CODE_ROOT),
      'health must name the code directory the server runs from',
    );

    // A page URL carrying a turn id is the SPA entry point, never a 404.
    const page = await fetch(`${base}/?turn=20260101-000000-abcdef`);
    assert.equal(page.status, 200);
    assert.match(await page.text(), /<!doctype html>/i);

    const asset = await fetch(`${base}/app.js`);
    assert.equal(asset.status, 200);
  } finally {
    server.closeAllConnections?.();
    server.close();
  }
});

test('answers 404 for a genuinely missing asset file', async () => {
  const { server, port } = await startWebServer({ port: 0, recordRuntime: false });
  try {
    const res = await fetch(`http://127.0.0.1:${port}/missing.css`);
    assert.equal(res.status, 404);
  } finally {
    server.closeAllConnections?.();
    server.close();
  }
});

test('clean-turns API removes turns before today and keeps today\'s', async () => {
  const { beginTurn, finishTurn, listTurns } = await import('../src/turns.js');
  const { paths, normalizeProjectDir, projectHash } = await import('../src/paths.js');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sdiff-clean-api-'));
  fs.writeFileSync(path.join(dir, 'index.js'), 'console.log(1);\n');

  beginTurn(dir, { label: 'old', sessionId: 'chat-clean' });
  fs.writeFileSync(path.join(dir, 'old.txt'), 'old\n');
  const oldTurn = finishTurn(dir, { sessionId: 'chat-clean' });
  beginTurn(dir, { label: 'today', sessionId: 'chat-clean' });
  fs.writeFileSync(path.join(dir, 'today.txt'), 'today\n');
  const todayTurn = finishTurn(dir, { sessionId: 'chat-clean' });

  const oldFile = path.join(paths.turns, projectHash(normalizeProjectDir(dir)), `${oldTurn.id}.json`);
  const oldJson = JSON.parse(fs.readFileSync(oldFile, 'utf8'));
  oldJson.startedAt = '2020-01-01T10:00:00.000Z';
  fs.writeFileSync(oldFile, JSON.stringify(oldJson));

  const { server, port } = await startWebServer({ port: 0, recordRuntime: false });
  const base = `http://127.0.0.1:${port}`;
  const post = (body) => fetch(`${base}/api/clean-turns`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  try {
    assert.equal((await (await post({ dryRun: true })).json()).removed, 1, 'dry run counts without deleting');
    assert.equal(listTurns(dir).length, 2);

    assert.equal((await (await post({})).json()).removed, 1);
    assert.deepEqual(listTurns(dir).map((turn) => turn.id), [todayTurn.id]);
    assert.equal((await (await post({ dryRun: true })).json()).removed, 0);
  } finally {
    server.closeAllConnections?.();
    server.close();
  }
});
