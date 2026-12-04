import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'sdiff-turns-'));
process.env.SDIFF_HOME = HOME;

const { beginTurn, finishTurn, getTurn, listTurns, cleanTurns, readState } = await import('../src/turns.js');

function project() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sdiff-turn-proj-'));
  fs.writeFileSync(path.join(dir, 'index.js'), 'console.log(1);\n');
  return dir;
}

test('begin + finish records exactly one turn', () => {
  const dir = project();
  const started = beginTurn(dir, { label: '第一轮' });
  fs.writeFileSync(path.join(dir, 'index.js'), 'console.log(2);\n');
  fs.writeFileSync(path.join(dir, 'extra.txt'), 'new\n');
  const turn = finishTurn(dir);

  assert.equal(turn.id, started.id);
  assert.equal(turn.label, '第一轮');
  assert.equal(turn.stats.files, 2);
  assert.equal(turn.stats.insertions >= 2, true);
  assert.equal(readState(dir), null, 'state cleared after finish');
  assert.equal(listTurns(dir).length, 1);
  assert.equal(getTurn(dir, turn.id).id, turn.id);
});

test('finishing twice reuses the closed turn', () => {
  const dir = project();
  beginTurn(dir, {});
  fs.writeFileSync(path.join(dir, 'a.txt'), 'a\n');
  const turn = finishTurn(dir);
  const again = finishTurn(dir);
  assert.equal(again.id, turn.id);
  assert.equal(again.reused, true);
  assert.equal(listTurns(dir).length, 1);
});

test('begin while a turn is open closes the previous one', () => {
  const dir = project();
  beginTurn(dir, { label: '未收尾' });
  fs.writeFileSync(path.join(dir, 'b.txt'), 'b\n');
  const second = beginTurn(dir, { label: '下一轮' });
  assert.ok(second.autoClosed, 'previous turn auto-closed');
  assert.equal(second.autoClosed.label, '未收尾');

  fs.writeFileSync(path.join(dir, 'c.txt'), 'c\n');
  finishTurn(dir);
  const turns = listTurns(dir);
  assert.equal(turns.length, 2);
});

test('cleanTurns keeps the newest N', () => {
  const dir = project();
  for (let i = 0; i < 4; i += 1) {
    beginTurn(dir, { label: `t${i}` });
    fs.writeFileSync(path.join(dir, `f${i}.txt`), `${i}\n`);
    finishTurn(dir);
  }
  assert.equal(listTurns(dir).length, 4);
  const removed = cleanTurns(dir, 2);
  assert.equal(removed, 2);
  assert.equal(listTurns(dir).length, 2);
});

test('finish without begin fails with a helpful message', () => {
  const dir = project();
  assert.throws(() => finishTurn(dir), /sdiff begin/);
});
