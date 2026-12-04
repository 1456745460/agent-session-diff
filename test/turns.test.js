import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'sdiff-turns-'));
process.env.SDIFF_HOME = HOME;

const { beginTurn, finishTurn, getTurn, listTurns, listOpenStates, cleanTurns, cleanTurnsBeforeToday, listTurnsBeforeToday, readState } = await import('../src/turns.js');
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
