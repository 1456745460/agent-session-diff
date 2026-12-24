import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

// Isolate the object store before paths.js is first imported.
const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'sdiff-server-test-'));
process.env.SDIFF_HOME = HOME;
process.env.GIT_CONFIG_GLOBAL = path.join(HOME, 'gitconfig');
process.env.GIT_CONFIG_NOSYSTEM = '1';
process.env.XDG_CONFIG_HOME = HOME;
const { startWebServer } = await import('../src/server.js');

const CODE_ROOT = fileURLToPath(new URL('..', import.meta.url));

test('serves the review page and reports its own code root', async () => {
  const { server, port } = await startWebServer({ port: 0, recordRuntime: false });
  const base = `http://127.0.0.1:${port}`;
  try {
    const health = await (await fetch(`${base}/api/health`)).json();
    assert.equal(health.ok, true);
    assert.equal(health.assets, true);
    assert.equal(health.cwdOk, true);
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
    assert.equal((await post({ dryRun: 'true' })).status, 400);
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

test('bootstrap exposes roots and /api/file reads the requested root', async () => {
  const { beginTurn, finishTurn } = await import('../src/turns.js');
  const { normalizeProjectDir } = await import('../src/paths.js');
  const a = fs.mkdtempSync(path.join(os.tmpdir(), 'sdiff-api-root-a-'));
  const b = fs.mkdtempSync(path.join(os.tmpdir(), 'sdiff-api-root-b-'));
  fs.writeFileSync(path.join(a, 'index.js'), 'a\n');
  fs.writeFileSync(path.join(b, 'index.js'), 'b\n');

  beginTurn(a, { sessionId: 'chat-api-roots' });
  beginTurn(b, { sessionId: 'chat-api-roots' });
  fs.writeFileSync(path.join(a, 'a.txt'), 'from-a\n');
  fs.writeFileSync(path.join(b, 'b.txt'), 'from-b\n');
  const turn = finishTurn(a, { sessionId: 'chat-api-roots' });

  const { server, port } = await startWebServer({ port: 0, recordRuntime: false });
  const base = `http://127.0.0.1:${port}`;
  try {
    const boot = await (await fetch(`${base}/api/bootstrap?turn=${turn.id}`)).json();
    assert.equal(boot.roots.length, 2);
    assert.equal(boot.roots[1].path, normalizeProjectDir(b));
    assert.ok(boot.home);

    const fileB = boot.files.find((file) => file.root === 1 && file.path === 'b.txt');
    assert.ok(fileB, 'b.txt belongs to the second root');
    const newText = await (
      await fetch(`${base}/api/file?turn=${turn.id}&root=1&path=b.txt&side=new`)
    ).json();
    assert.equal(newText.text, 'from-b\n');

    // The same relative path is not readable through the wrong root.
    const wrongRoot = await fetch(`${base}/api/file?turn=${turn.id}&root=0&path=b.txt&side=new`);
    assert.equal(wrongRoot.status, 404);
  } finally {
    server.closeAllConnections?.();
    server.close();
  }
});

test('lazy review exposes exact totals, per-file changes, search, whitespace and export', async t => {
  const { beginTurn, finishTurn } = await import('../src/turns.js');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sdiff-review-'));
  const opts = { sessionId: 'review' };
  fs.writeFileSync(path.join(dir, 'a b.txt'), 'a b\n');
  beginTurn(dir, opts);
  fs.writeFileSync(path.join(dir, 'a b.txt'), 'ab\n');
  fs.writeFileSync(path.join(dir, '大.txt'), 'line\n'.repeat(20000) + 'needle\n');
  const turn = finishTurn(dir, opts);
  const { server, port } = await startWebServer({ port: 0, recordRuntime: false });
  t.after(() => server.close());
  const get = route => fetch('http://127.0.0.1:' + port + '/api/' + route.replace('?', '?turn=' + turn.id + '&'));
  const data = await (await get('bootstrap?lazy=1')).json();
  assert.equal(data.summary.insertions, 20002);
  assert.equal(data.files[0].hunks, undefined);
  assert.equal((await (await get('diff?path=大.txt')).json()).truncated, true);
  assert.deepEqual((await (await get('diff?path=a+b.txt&ignore=1')).json()).hunks, []);
  assert.deepEqual((await (await get('search?q=needle')).json()).matches, [1]);
  assert.match(await (await get('export?root=0')).text(), /\+needle/);
});

test('older rounds with misparsed paths are repaired from the archived patch', async t => {
  const { beginTurn, finishTurn } = await import('../src/turns.js');
  const { turnJsonPath } = await import('../src/turns/repository.js');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sdiff-legacy-'));
  const opts = { sessionId: 'legacy-patch' };
  fs.writeFileSync(path.join(dir, 'demo.md'), '-- old\n');
  beginTurn(dir, opts);
  fs.writeFileSync(path.join(dir, 'demo.md'), '++ new\n');
  const turn = finishTurn(dir, opts);
  delete turn.formatVersion;
  turn.files[0].path = 'new';
  turn.stats.insertions = 0;
  fs.writeFileSync(turnJsonPath(turn.project, turn.id), JSON.stringify(turn));
  const { server, port } = await startWebServer({ port: 0, recordRuntime: false });
  t.after(() => server.close());
  const api = 'http://127.0.0.1:' + port + '/api/';
  const data = await (await fetch(api + 'bootstrap?lazy=1&turn=' + turn.id)).json();
  assert.equal(data.files[0].path, 'demo.md');
  assert.equal(data.summary.insertions, 1);
  const file = await fetch(api + 'file?path=demo.md&turn=' + turn.id);
  assert.equal((await file.json()).text, '++ new\n');
});
