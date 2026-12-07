import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { paths, DEFAULT_PORT } from './paths.js';
import { ensureStore, gc, readBlob, listTree } from './store.js';
import {
  cleanTurnsBeforeToday,
  getTurn,
  lastTurn,
  listProjects,
  listTurns,
  listTurnsBeforeToday,
  normalizeRoots,
  normalizeTurnFiles,
  turnPayload,
} from './turns.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(HERE, '..');
const PUBLIC_DIR = path.join(ROOT, 'public');
const INDEX_FILE = path.join(PUBLIC_DIR, 'index.html');

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.json': 'application/json; charset=utf-8',
  '.woff2': 'font/woff2',
};

const IMAGE_MIME = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.avif': 'image/avif',
  '.bmp': 'image/bmp',
  '.ico': 'image/x-icon',
  '.svg': 'image/svg+xml',
};

function sendJson(res, status, value) {
  const body = JSON.stringify(value);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
  });
  res.end(body);
}

function sendText(res, status, text, type = 'text/plain; charset=utf-8') {
  res.writeHead(status, { 'content-type': type, 'cache-control': 'no-store' });
  res.end(text);
}

/** null when the directory this process was started in is gone or unreadable. */
function currentCwd() {
  try {
    const cwd = process.cwd();
    if (process.platform === 'win32') {
      fs.statSync(cwd);
      return cwd;
    }
    // After the directory is unlinked, process.cwd() can still report the old
    // path (macOS). /bin/pwd runs the same getcwd(3) git's children need.
    try {
      execFileSync('/bin/pwd', [], { stdio: 'ignore' });
    } catch (err) {
      if (err.code !== 'ENOENT' && err.code !== 'EACCES') return null;
      // No runnable /bin/pwd on this host is not evidence the cwd is gone.
      fs.statSync(cwd);
    }
    return cwd;
  } catch {
    return null;
  }
}

function readBody(req) {
  return new Promise((resolve) => {
    const chunks = [];
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size < 1_000_000) chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', () => resolve(''));
  });
}

function findTurn(id) {
  if (!id) return null;
  for (const project of listProjects()) {
    const hit = project.turns.find((t) => t.id === id);
    if (hit) return getTurn(project.project, id);
  }
  return null;
}

function projectTurns(projectDir, limit = 60) {
  return listTurns(projectDir).slice(0, limit).map((t) => ({
    id: t.id,
    label: t.label,
    startedAt: t.startedAt,
    finishedAt: t.finishedAt,
    stats: t.stats,
    roots: normalizeRoots(t).length || 1,
    status: t.status || 'done',
  }));
}

function bootstrapData({ turnId, projectDir }) {
  const projects = listProjects();
  let turn = turnId ? findTurn(turnId) : null;

  if (!turn && projectDir) {
    turn = lastTurn(projectDir);
  }
  if (!turn) {
    turn = projects[0] ? getTurn(projects[0].project, projects[0].turns[0].id) : null;
  }

  if (!turn) {
    return { projects: [], project: null, turns: [], turn: null, files: [], summary: { files: 0, insertions: 0, deletions: 0 } };
  }

  const payload = turnPayload(turn.project, turn);
  return {
    projects: projects.map((p) => ({
      project: p.project,
      name: p.name,
      turns: p.turns.slice(0, 60),
    })),
    project: { path: turn.project, name: turn.projectName },
    turns: projectTurns(turn.project),
    turn: payload.turn,
    roots: payload.roots,
    home: os.homedir(),
    files: payload.files,
    summary: payload.summary,
    truncated: payload.truncated,
    patchBytes: payload.patchBytes,
    open: Boolean(turn.open),
  };
}

/** Path whitelist of one root, so /api/file cannot read arbitrary paths. */
function guardPath(turn, filePath, rootIndex = 0) {
  const allowed = new Set();
  for (const file of normalizeTurnFiles(turn)) {
    if (file.root !== rootIndex) continue;
    if (file.path) allowed.add(file.path);
    if (file.oldPath) allowed.add(file.oldPath);
  }
  return allowed.has(filePath);
}

function rootIndexParam(url) {
  const raw = url.searchParams.get('root');
  if (raw === null || raw === '') return 0;
  const index = Number(raw);
  return Number.isInteger(index) && index >= 0 ? index : 0;
}

function rootTree(turn, rootIndex, side) {
  const root = normalizeRoots(turn)[rootIndex];
  if (!root) return null;
  return side === 'old' ? root.beforeTree : root.afterTree;
}

async function handleApi(req, res, url, state) {
  const route = url.pathname;

  if (route === '/api/health') {
    const cwd = currentCwd();
    sendJson(res, 200, {
      ok: true,
      port: state.port,
      pid: process.pid,
      clients: state.clients.size,
      version: 1,
      // A cwd that was deleted still accepts requests but breaks every git
      // child, so the CLI replaces this service when cwdOk is false.
      cwd,
      cwdOk: cwd !== null,
      // Let the CLI verify this service runs the same code it just invoked.
      root: ROOT,
      assets: fs.existsSync(INDEX_FILE),
    });
    return true;
  }

  if (route === '/api/bootstrap') {
    const turnId = url.searchParams.get('turn') || undefined;
    const projectDir = url.searchParams.get('project') || undefined;
    sendJson(res, 200, bootstrapData({ turnId, projectDir }));
    return true;
  }

  if (route === '/api/turn') {
    const id = url.searchParams.get('turn');
    const context = url.searchParams.get('context');
    const turn = id ? findTurn(id) : null;
    if (!turn) {
      sendJson(res, 404, { error: 'turn not found' });
      return true;
    }
    const payload = turnPayload(turn.project, turn, {
      context: context === null ? undefined : Number(context),
    });
    sendJson(res, 200, {
      turn: payload.turn,
      roots: payload.roots,
      files: payload.files,
      summary: payload.summary,
      truncated: payload.truncated,
      patchBytes: payload.patchBytes,
    });
    return true;
  }

  if (route === '/api/file') {
    const id = url.searchParams.get('turn');
    const filePath = url.searchParams.get('path');
    const side = url.searchParams.get('side') === 'old' ? 'old' : 'new';
    const rootIndex = rootIndexParam(url);
    const turn = id ? findTurn(id) : null;
    if (!turn || !filePath || !guardPath(turn, filePath, rootIndex)) {
      sendJson(res, 404, { error: 'file not found' });
      return true;
    }
    const tree = rootTree(turn, rootIndex, side);
    const blob = readBlob(tree, filePath);
    if (blob === null) {
      sendJson(res, 404, { error: 'blob not found' });
      return true;
    }
    sendJson(res, 200, { text: blob.toString('utf8').slice(0, 4_000_000) });
    return true;
  }

  if (route === '/api/raw') {
    const id = url.searchParams.get('turn');
    const filePath = url.searchParams.get('path');
    const side = url.searchParams.get('side') === 'old' ? 'old' : 'new';
    const rootIndex = rootIndexParam(url);
    const turn = id ? findTurn(id) : null;
    if (!turn || !filePath || !guardPath(turn, filePath, rootIndex)) {
      sendText(res, 404, 'not found');
      return true;
    }
    const tree = rootTree(turn, rootIndex, side);
    const blob = readBlob(tree, filePath);
    if (blob === null) {
      sendText(res, 404, 'not found');
      return true;
    }
    const ext = path.extname(filePath).toLowerCase();
    res.writeHead(200, {
      'content-type': IMAGE_MIME[ext] || 'application/octet-stream',
      'cache-control': 'no-store',
      'content-length': blob.length,
    });
    res.end(blob);
    return true;
  }

  if (route === '/api/notify' && req.method === 'POST') {
    const raw = await readBody(req);
    let payload = {};
    try { payload = JSON.parse(raw || '{}'); } catch {}
    const message = `data: ${JSON.stringify({ type: 'turn', turn: payload.turn || null, select: payload.select || null, at: Date.now() })}\n\n`;
    for (const client of state.clients) client.write(message);
    sendJson(res, 200, { ok: true, delivered: state.clients.size });
    return true;
  }

  if (route === '/api/events') {
    res.writeHead(200, {
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-store',
      connection: 'keep-alive',
      'x-accel-buffering': 'no',
    });
    res.write(`retry: 2000\n\n`);
    res.write(`data: ${JSON.stringify({ type: 'hello', port: state.port })}\n\n`);
    state.clients.add(res);
    // `req` emits "close" as soon as the request body ends; the response is
    // what stays open for the life of the SSE stream.
    res.on('close', () => state.clients.delete(res));
    return true;
  }

  if (route === '/api/projects') {
    sendJson(res, 200, { projects: listProjects() });
    return true;
  }

  if (route === '/api/clean-turns' && req.method === 'POST') {
    const raw = await readBody(req);
    let payload = {};
    try { payload = JSON.parse(raw || '{}'); } catch {}
    if (payload.dryRun === true) {
      sendJson(res, 200, { dryRun: true, removed: listTurnsBeforeToday().length });
      return true;
    }
    const removed = cleanTurnsBeforeToday();
    if (removed) {
      gc();
      const message = `data: ${JSON.stringify({ type: 'turns-cleaned', removed, at: Date.now() })}\n\n`;
      for (const client of state.clients) client.write(message);
    }
    sendJson(res, 200, { dryRun: false, removed });
    return true;
  }

  return false;
}

/** The assets live only on disk: when they are gone, say so instead of a bare 404. */
function sendMissingAssets(res, err) {
  sendText(
    res,
    500,
    `页面资源缺失：${INDEX_FILE}\n` +
      `(${err.code || 'ERROR'}) 服务可能来自一个已移动或删除的代码目录。\n` +
      `请重新运行 sdiff open，让服务从当前代码目录启动。\n`,
  );
}

function serveStatic(req, res, url) {
  let rel = decodeURIComponent(url.pathname);
  if (rel === '/' || rel === '') rel = '/index.html';
  const file = path.normalize(path.join(PUBLIC_DIR, rel));
  if (!file.startsWith(PUBLIC_DIR)) {
    sendText(res, 403, 'forbidden');
    return;
  }
  fs.readFile(file, (err, data) => {
    if (err) {
      // Single-page app: unknown paths fall back to index.html.
      if (!path.extname(rel)) {
        fs.readFile(INDEX_FILE, (err2, html) => {
          if (err2) return sendMissingAssets(res, err2);
          res.writeHead(200, { 'content-type': MIME['.html'], 'cache-control': 'no-store' });
          res.end(html);
        });
        return;
      }
      sendText(res, 404, 'not found');
      return;
    }
    const ext = path.extname(file).toLowerCase();
    res.writeHead(200, {
      'content-type': MIME[ext] || 'application/octet-stream',
      'cache-control': 'no-store',
      'content-security-policy':
        "default-src 'self'; img-src 'self' data:; style-src 'self'; script-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'",
      'x-content-type-options': 'nosniff',
    });
    res.end(data);
  });
}

export async function startWebServer({ port = DEFAULT_PORT, recordRuntime = true } = {}) {
  ensureStore();
  const state = { port, clients: new Set() };

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url || '/', `http://127.0.0.1:${port}`);
    try {
      if (url.pathname.startsWith('/api/')) {
        const handled = await handleApi(req, res, url, state);
        if (!handled) sendJson(res, 404, { error: 'unknown api' });
        return;
      }
      serveStatic(req, res, url);
    } catch (err) {
      sendJson(res, 500, { error: String(err.message || err) });
    }
  });

  await new Promise((resolve, reject) => {
    server.once('error', (err) => {
      if (err.code === 'EADDRINUSE') {
        // Another instance already owns the port — not an error for the caller.
        process.exit(0);
      }
      reject(err);
    });
    server.listen(port, '127.0.0.1', resolve);
  });

  state.port = server.address().port;
  if (!fs.existsSync(INDEX_FILE)) {
    process.stderr.write(`sdiff: 页面资源缺失 ${INDEX_FILE}，页面将无法打开\n`);
  }
  if (recordRuntime) {
    fs.mkdirSync(paths.home, { recursive: true });
    fs.writeFileSync(
      paths.runtime,
      JSON.stringify({ port: state.port, pid: process.pid, startedAt: new Date().toISOString() }),
    );
  }

  const ping = setInterval(() => {
    for (const client of state.clients) client.write(': ping\n\n');
  }, 25_000);
  ping.unref?.();

  const shutdown = () => {
    clearInterval(ping);
    try {
      const runtime = JSON.parse(fs.readFileSync(paths.runtime, 'utf8'));
      if (runtime.pid === process.pid) fs.unlinkSync(paths.runtime);
    } catch {}
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 500).unref();
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);

  return { server, port: state.port };
}

// Allow `node src/server.js` for debugging.
if (process.argv[1] && process.argv[1].endsWith('server.js')) {
  const portArg = process.argv.indexOf('--port');
  const port = portArg > 0 ? Number(process.argv[portArg + 1]) : DEFAULT_PORT;
  startWebServer({ port }).then(({ port: p }) => {
    process.stdout.write(`sdiff listening on http://127.0.0.1:${p}\n`);
  });
}

export { listTree };
