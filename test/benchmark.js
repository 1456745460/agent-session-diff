// Run separately with node test/benchmark.js. All snapshots and synthetic
// history live under a disposable data directory, including the Git store.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';

const home = fs.mkdtempSync(path.join(os.tmpdir(), 'sdiff-bench-'));
process.env.SDIFF_HOME = home;
const { beginTurn, finishTurn } = await import('../src/turns.js');
const { startWebServer } = await import('../src/server.js');
const { projectDirPath } = await import('../src/turns/repository.js');

async function measure(label, run) {
  const start = performance.now();
  const result = await run();
  console.log(label, (performance.now() - start).toFixed(1), 'ms');
  return result;
}

try {
  const project = path.join(home, 'fixture');
  fs.mkdirSync(project);
  const options = { sessionId: 'benchmark' };
  await measure('begin', () => beginTurn(project, options));
  fs.writeFileSync(path.join(project, 'demo.txt'), 'example line\n'.repeat(10000));
  const turn = await measure('finish', () => finishTurn(project, options));
  const dir = projectDirPath(turn.project);
  let count = 1;
  for (const total of [1000, 10000]) {
    while (count < total) {
      const id = 'sample-' + count++;
      fs.writeFileSync(path.join(dir, id + '.json'), JSON.stringify({ ...turn, id }));
    }
    const { server, port } = await startWebServer({ port: 0, recordRuntime: false });
    try {
      const get = async route => {
        const response = await fetch('http://127.0.0.1:' + port + '/api/' + route + '&turn=' + turn.id);
        assert.equal(response.status, 200);
        return response.json();
      };
      for (const phase of ['cold', 'warm']) {
        const data = await measure(total + ' bootstrap ' + phase, () => get('bootstrap?lazy=1'));
        assert.equal(data.turns.length, 60);
        assert.equal(data.files[0].insertions, 10000);
      }
      const file = await measure(total + ' file', () => get('diff?path=demo.txt'));
      assert.equal(file.hunks[0].lines.length, 10000);
    } finally {
      await new Promise(resolve => server.close(resolve));
    }
  }
} finally {
  fs.rmSync(home, { recursive: true, force: true });
}
