import assert from 'node:assert/strict';
import test from 'node:test';

import { isCurrentService } from '../src/service.js';

const ROOT = '/tmp/sdiff-code';

test('accepts a server reporting the same code root', () => {
  assert.equal(isCurrentService({ ok: true, root: ROOT, assets: true }, ROOT), true);
});

test('rejects a server from another code directory', () => {
  assert.equal(isCurrentService({ ok: true, root: '/tmp/sdiff-old-code', assets: true }, ROOT), false);
});

test('rejects legacy health payloads without a code root', () => {
  // A pre-upgrade server cannot prove where it runs; it must be restarted.
  assert.equal(isCurrentService({ ok: true, version: 1 }, ROOT), false);
});

test('rejects a server whose page assets are already gone', () => {
  assert.equal(isCurrentService({ ok: true, root: ROOT, assets: false }, ROOT), false);
});

test('rejects missing or failing health payloads', () => {
  assert.equal(isCurrentService(null, ROOT), false);
  assert.equal(isCurrentService({ ok: false, root: ROOT }, ROOT), false);
});
