import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'sdiff-turns-'));
process.env.SDIFF_HOME = HOME;
process.env.GIT_CONFIG_GLOBAL = path.join(HOME, 'gitconfig');
process.env.GIT_CONFIG_NOSYSTEM = '1';
process.env.XDG_CONFIG_HOME = HOME;

const { beginTurn, finishTurn, getTurn, listTurns, listOpenStates, cleanTurns, cleanTurnsBeforeToday, listTurnsBeforeToday, readState, turnPayload } = await import('../src/turns.js');
const { normalizeProjectDir, projectHash } = await import('../src/paths.js');

function project() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sdiff-turn-proj-'));
  fs.writeFileSync(path.join(dir, 'index.js'), 'console.log(1);\n');
  return dir;
}

test('begin + finish records exactly one turn', () => {
  const dir = project();
  const started = beginTurn(dir, { label: '第一轮', sessionId: 'chat-a' });
  fs.writeFileSync(path.join(dir, 'index.js'), 'console.log(2);\n');
  fs.writeFileSync(path.join(dir, 'extra.txt'), 'new\n');
  const turn = finishTurn(dir, { sessionId: 'chat-a' });

  assert.equal(turn.id, started.id);
  assert.equal(turn.sessionId, 'chat-a');
  assert.equal(turn.label, '第一轮');
  assert.equal(turn.stats.files, 2);
  assert.equal(turn.stats.insertions >= 2, true);
  assert.equal(readState(dir, 'chat-a'), null, 'state cleared after finish');
  assert.equal(listTurns(dir).length, 1);
  assert.equal(getTurn(dir, turn.id).id, turn.id);
});

test('finishing twice reuses the closed turn of this session', () => {
  const dir = project();
  beginTurn(dir, { sessionId: 'chat-a' });
  fs.writeFileSync(path.join(dir, 'a.txt'), 'a\n');
  const turn = finishTurn(dir, { sessionId: 'chat-a' });
  const again = finishTurn(dir, { sessionId: 'chat-a' });
  assert.equal(again.id, turn.id);
  assert.equal(again.reused, true);
  assert.equal(listTurns(dir).length, 1);
});

test('begin while a turn is open closes the previous one of this session', () => {
  const dir = project();
  beginTurn(dir, { label: '未收尾', sessionId: 'chat-a' });
  fs.writeFileSync(path.join(dir, 'b.txt'), 'b\n');
  const second = beginTurn(dir, { label: '下一轮', sessionId: 'chat-a' });
  assert.ok(second.autoClosed, 'previous turn auto-closed');
  assert.equal(second.autoClosed.label, '未收尾');

  fs.writeFileSync(path.join(dir, 'c.txt'), 'c\n');
  finishTurn(dir, { sessionId: 'chat-a' });
  const turns = listTurns(dir);
  assert.equal(turns.length, 2);
});

test('parallel sessions do not close or reuse each other', () => {
  const dir = project();
  const a = beginTurn(dir, { label: '会话A', sessionId: 'chat-a' });
  fs.writeFileSync(path.join(dir, 'a.txt'), 'from-a\n');
  const b = beginTurn(dir, { label: '会话B', sessionId: 'chat-b' });
  assert.equal(b.autoClosed, null, 'other session must not be auto-closed');
  assert.ok(readState(dir, 'chat-a'), 'session A still open');
  fs.writeFileSync(path.join(dir, 'b.txt'), 'from-b\n');

  const finishedA = finishTurn(dir, { sessionId: 'chat-a' });
  assert.equal(finishedA.id, a.id);
  assert.equal(finishedA.sessionId, 'chat-a');
  assert.ok(readState(dir, 'chat-b'), 'session B still open after A finishes');

  const finishedB = finishTurn(dir, { sessionId: 'chat-b' });
  assert.equal(finishedB.id, b.id);
  assert.equal(finishedB.sessionId, 'chat-b');
  assert.equal(listTurns(dir).length, 2);

  const reused = finishTurn(dir, { sessionId: 'chat-b' });
  assert.equal(reused.id, finishedB.id);
  assert.equal(reused.reused, true);
  assert.throws(() => finishTurn(dir, { sessionId: 'chat-other' }), /chat-other/);
});

test('begin and finish require a session id', () => {
  const dir = project();
  assert.throws(() => beginTurn(dir, { label: 'x' }), /缺少会话 id/);
  assert.throws(() => finishTurn(dir, {}), /缺少会话 id/);
});

test('listOpenStates lists every in-progress session', () => {
  const dir = project();
  beginTurn(dir, { sessionId: 'chat-a' });
  beginTurn(dir, { sessionId: 'chat-b' });
  const open = listOpenStates(dir);
  const ids = open.map((s) => s.sessionId).sort();
  assert.deepEqual(ids, ['chat-a', 'chat-b']);
  // Close them: the next tests reuse these session ids, and an open turn from
  // another project would now be joined by the same conversation.
  finishTurn(dir, { sessionId: 'chat-a' });
  finishTurn(dir, { sessionId: 'chat-b' });
});

test('cleanTurns keeps the newest N', () => {
  const dir = project();
  for (let i = 0; i < 4; i += 1) {
    beginTurn(dir, { label: `t${i}`, sessionId: 'chat-a' });
    fs.writeFileSync(path.join(dir, `f${i}.txt`), `${i}\n`);
    finishTurn(dir, { sessionId: 'chat-a' });
  }
  assert.equal(listTurns(dir).length, 4);
  const removed = cleanTurns(dir, 2);
  assert.equal(removed, 2);
  assert.equal(listTurns(dir).length, 2);
});

function backdateTurn(dir, id, startedAt) {
  const file = path.join(HOME, 'turns', projectHash(normalizeProjectDir(dir)), `${id}.json`);
  const turn = JSON.parse(fs.readFileSync(file, 'utf8'));
  turn.startedAt = startedAt;
  fs.writeFileSync(file, JSON.stringify(turn));
}

function finishThreeTurns(dir) {
  const ids = [];
  for (let i = 0; i < 3; i += 1) {
    beginTurn(dir, { label: `old-${i}`, sessionId: 'chat-a' });
    fs.writeFileSync(path.join(dir, `old${i}.txt`), `${i}\n`);
    ids.push(finishTurn(dir, { sessionId: 'chat-a' }).id);
  }
  return ids;
}

test('cleanTurnsBeforeToday keeps today and removes older turns', () => {
  const dir = project();
  const ids = finishThreeTurns(dir);
  backdateTurn(dir, ids[0], '2020-01-01T10:00:00.000Z');
  backdateTurn(dir, ids[1], '2020-01-02T10:00:00.000Z');

  assert.equal(listTurnsBeforeToday(dir).length, 2);
  assert.equal(cleanTurnsBeforeToday(dir), 2);
  assert.deepEqual(listTurns(dir).map((turn) => turn.id), [ids[2]]);
});

test('listTurnsBeforeToday spans every project', () => {
  const a = project();
  const b = project();
  const [aOld, aToday] = finishThreeTurns(a);
  const [bOld] = finishThreeTurns(b);
  backdateTurn(a, aOld, '2021-03-04T08:00:00.000Z');
  backdateTurn(b, bOld, '2021-03-05T08:00:00.000Z');

  const oldIds = listTurnsBeforeToday().map(({ turn }) => turn.id);
  assert.ok(oldIds.includes(aOld));
  assert.ok(oldIds.includes(bOld));
  assert.ok(!oldIds.includes(aToday));
});

test('finish without begin fails with a helpful message', () => {
  const dir = project();
  assert.throws(() => finishTurn(dir, { sessionId: 'chat-a' }), /sdiff begin --session chat-a/);
});

/* ---------------- multi-project turns ---------------- */

test('begin in another project joins this session\'s open turn', () => {
  const a = project();
  const b = project();
  const first = beginTurn(a, { label: '跨项目', sessionId: 'chat-multi' });
  fs.writeFileSync(path.join(a, 'a.txt'), 'a\n');
  const second = beginTurn(b, { sessionId: 'chat-multi' });
  assert.equal(second.id, first.id);
  assert.equal(second.joined, true);
  assert.equal(second.roots.length, 2);
  fs.writeFileSync(path.join(b, 'b.txt'), 'b\n');

  // Finishing from a secondary root closes the whole turn.
  const turn = finishTurn(b, { sessionId: 'chat-multi' });
  assert.equal(turn.id, first.id);
  assert.equal(turn.project, normalizeProjectDir(a));
  assert.equal(turn.roots.length, 2);
  assert.equal(turn.stats.files, 2);
  assert.equal(readState(a, 'chat-multi'), null);
  assert.equal(listTurns(a).length, 1);
  assert.equal(listTurns(b).length, 0);

  const paths = turn.files.map((file) => `${file.root}:${file.path}`).sort();
  assert.deepEqual(paths, ['0:a.txt', '1:b.txt']);
});

test('beginning a secondary root again keeps its baseline', () => {
  const a = project();
  const b = project();
  beginTurn(a, { sessionId: 'chat-idem' });
  beginTurn(b, { sessionId: 'chat-idem' });
  fs.writeFileSync(path.join(b, 'b.txt'), 'b\n');
  const again = beginTurn(b, { sessionId: 'chat-idem' });
  assert.equal(again.joined, true);
  assert.equal(again.unchanged, true);

  const turn = finishTurn(a, { sessionId: 'chat-idem' });
  assert.equal(turn.roots[1].stats.files, 1, 'b.txt must survive the repeated begin');
  assert.ok(turn.files.some((file) => file.root === 1 && file.path === 'b.txt'));
});

test('beginning the primary root again closes and restarts the turn', () => {
  const a = project();
  const b = project();
  const first = beginTurn(a, { label: 'first', sessionId: 'chat-main' });
  beginTurn(b, { sessionId: 'chat-main' });
  fs.writeFileSync(path.join(a, 'a.txt'), 'a\n');
  const second = beginTurn(a, { label: 'second', sessionId: 'chat-main' });
  assert.ok(second.autoClosed);
  assert.equal(second.autoClosed.id, first.id);
  assert.equal(second.autoClosed.roots.length, 2);
  assert.notEqual(second.id, first.id);
  assert.equal(second.roots.length, 1);

  fs.writeFileSync(path.join(b, 'b2.txt'), 'b\n');
  const turn = finishTurn(a, { sessionId: 'chat-main' });
  assert.equal(turn.roots.length, 1, 'the new turn only contains the primary root');
});

test('forceNew closes the open turn and starts a new one elsewhere', () => {
  const a = project();
  const b = project();
  beginTurn(a, { sessionId: 'chat-force' });
  fs.writeFileSync(path.join(a, 'a.txt'), 'a\n');
  const res = beginTurn(b, { sessionId: 'chat-force', forceNew: true });
  assert.ok(res.autoClosed);
  assert.equal(res.roots.length, 1);
  assert.equal(res.roots[0].path, normalizeProjectDir(b));
});

test('a missing root is marked instead of aborting finish', () => {
  const a = project();
  const b = project();
  beginTurn(a, { sessionId: 'chat-missing' });
  beginTurn(b, { sessionId: 'chat-missing' });
  fs.rmSync(b, { recursive: true, force: true });
  fs.writeFileSync(path.join(a, 'a.txt'), 'a\n');
  const turn = finishTurn(a, { sessionId: 'chat-missing' });
  assert.equal(turn.roots.length, 2);
  assert.equal(turn.roots[1].missing, true);
  assert.equal(turn.stats.files, 1);
});

test('turnPayload exposes roots and per-root files', () => {
  const a = project();
  const b = project();
  beginTurn(a, { sessionId: 'chat-payload' });
  beginTurn(b, { sessionId: 'chat-payload' });
  fs.writeFileSync(path.join(a, 'a.txt'), 'a\n');
  fs.writeFileSync(path.join(b, 'b.txt'), 'b\n');
  const turn = finishTurn(a, { sessionId: 'chat-payload' });
  const payload = turnPayload(a, turn);
  assert.equal(payload.roots.length, 2);
  assert.deepEqual(payload.roots.map((root) => root.index), [0, 1]);
  assert.deepEqual(
    payload.files.map((file) => `${file.root}:${file.path}`).sort(),
    ['0:a.txt', '1:b.txt'],
  );
});

test('turnPayload normalizes a turn written before multi-root support', () => {
  const dir = project();
  beginTurn(dir, { sessionId: 'chat-old' });
  fs.writeFileSync(path.join(dir, 'a.txt'), 'a\n');
  const turn = finishTurn(dir, { sessionId: 'chat-old' });
  delete turn.roots;
  const payload = turnPayload(dir, turn);
  assert.equal(payload.roots.length, 1);
  assert.equal(payload.roots[0].path, normalizeProjectDir(dir));
  assert.ok(payload.files.every((file) => file.root === 0));
  assert.ok(payload.files.some((file) => file.path === 'a.txt'));
});
