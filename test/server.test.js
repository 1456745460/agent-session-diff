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
