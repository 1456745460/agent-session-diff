#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { ensureStore, gc as gcStore, revParse } from '../src/store.js';
import {
  beginTurn,
  cleanTurns,
  finishTurn,
  findOpenStatesForSession,
  findTurn,
  lastTurn,
  listOpenStates,
  listProjects,
  listTurns,
} from '../src/turns.js';
import { paths, DEFAULT_PORT, normalizeProjectDir } from '../src/paths.js';
import { isCurrentService } from '../src/service.js';
import { gitVersion } from '../src/git.js';

process.stdout.on('error', (err) => {
  if (err.code === 'EPIPE') process.exit(0);
});
process.stderr.on('error', () => {});

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ENTRY = path.join(HERE, 'sdiff.js');
/** Code directory this CLI runs from; a live server must report the same root. */
const CODE_ROOT = path.join(HERE, '..');

function parseArgs(argv) {
  const out = { _: [] };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '-l') {
      out.label = argv[++i];
    } else if (arg === '-p') {
      out.path = argv[++i];
    } else if (arg.startsWith('--')) {
      const separator = arg.indexOf('=');
      const key = separator < 0 ? arg.slice(2) : arg.slice(2, separator);
      const inline = separator < 0 ? undefined : arg.slice(separator + 1);
      if (key === 'keep' && key in out) throw new Error('--keep 只能指定一次');
      if (inline !== undefined) out[key] = inline;
      else if (argv[i + 1] && !argv[i + 1].startsWith('-')) out[key] = argv[++i];
      else out[key] = true;
    } else if (arg === '-h') {
      out.help = true;
    } else {
      out._.push(arg);
    }
  }
  return out;
}

function fmtTime(iso) {
  const d = new Date(iso);
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

function fmtStats(stats = {}) {
  const files = stats.files || 0;
  const add = stats.insertions || 0;
  const del = stats.deletions || 0;
  return `${files} 个文件  +${add} −${del}`;
}

function projectPath(args) {
  return normalizeProjectDir(args.path && args.path !== true ? args.path : process.cwd());
}

function resolveSessionId(args, { required = true } = {}) {
  const fromArgs = args.session && args.session !== true ? String(args.session).trim() : '';
  const id = fromArgs
    || String(process.env.SDIFF_SESSION || '').trim()
    || String(process.env.PI_SESSION_ID || '').trim();
  if (!id && required) {
    throw new Error('缺少会话 id。请传 --session <当前对话会话id>，或设置 SDIFF_SESSION / PI_SESSION_ID。');
  }
  return id;
}

function baseUrl(port) {
  return `http://127.0.0.1:${port}`;
}

function readRuntime() {
  try {
    return JSON.parse(fs.readFileSync(paths.runtime, 'utf8'));
  } catch {
    return null;
  }
}

async function health(port, timeout = 700) {
  try {
    const res = await fetch(`${baseUrl(port)}/api/health`, {
      signal: AbortSignal.timeout(timeout),
    });
    if (!res.ok) return null;
    const body = await res.json();
    return body?.ok ? body : null;
  } catch {
    return null;
  }
}

async function waitForHealth(port, attempts = 40) {
  for (let i = 0; i < attempts; i += 1) {
    const body = await health(port, 400);
    if (body) return body;
    await new Promise((r) => setTimeout(r, 150));
  }
  return null;
}

function startServer(port) {
  fs.mkdirSync(paths.home, { recursive: true });
  const log = fs.openSync(paths.log, 'a');
  const child = spawn(process.execPath, [ENTRY, 'serve', '--port', String(port)], {
    detached: true,
    // Never inherit the caller's cwd: it may be a worktree that gets deleted
    // before this service stops, which breaks every git child it spawns.
    cwd: paths.home,
    stdio: ['ignore', log, log],
    env: { ...process.env, SDIFF_PORT: String(port) },
  });
  child.unref();
  return child.pid;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Stop a server that answers on `port` but runs from another (often moved or
 * deleted) code directory. Waits for the port to go quiet so the caller can
 * rebind it immediately.
 */
async function retireService(body, port) {
  const pid = Number(body.pid);
  if (!pid) return false;
  try {
    process.kill(pid, 'SIGTERM');
  } catch {
    return false;
  }
  for (let i = 0; i < 25; i += 1) {
    await sleep(100);
    if (!(await health(port, 300))) return true;
  }
  try {
    process.kill(pid, 'SIGKILL');
  } catch {}
  await sleep(150);
  return !(await health(port, 300));
}

async function ensureServer(port) {
  const tried = new Set();
  const runtime = readRuntime();
  for (const candidate of [runtime?.port, port, DEFAULT_PORT]) {
    if (!candidate || tried.has(candidate)) continue;
    tried.add(candidate);
    const body = await health(candidate);
    if (!body) continue;
    // Reuse only a service from this code directory that can still read its own
    // cwd; older servers omit cwdOk, and a deleted cwd breaks every git child.
    if (isCurrentService(body, CODE_ROOT) && body.version === 2 && body.cwdOk === true) {
      return { ...body, started: false };
    }
    // A service whose code directory moved still answers /api/* from memory but
    // serves every page from the vanished public/; one whose cwd vanished
    // answers 500 on every git call. Restart both from this code.
    await retireService(body, candidate);
  }
  const pid = startServer(port);
  const body = await waitForHealth(port);
  if (!body) {
    throw new Error(`本地服务启动失败，查看日志：${paths.log}`);
  }
  if (!isCurrentService(body, CODE_ROOT)) {
    throw new Error(`端口 ${port} 上的服务不来自当前代码目录（${CODE_ROOT}），请先手动结束它`);
  }
  return { ...body, pid, started: true };
}

function openBrowser(url) {
  if (process.env.SDIFF_NO_OPEN === '1') return false;
  const cmd = process.platform === 'darwin' ? 'open' : process.platform === 'win32' ? 'cmd' : 'xdg-open';
  const args = process.platform === 'win32' ? ['/c', 'start', '', url] : [url];
  try {
    const child = spawn(cmd, args, { detached: true, stdio: 'ignore' });
    child.unref();
    return true;
  } catch {
    return false;
  }
}

function pkgVersion() {
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(HERE, '..', 'package.json'), 'utf8'));
    return pkg.version || '0.0.0';
  } catch {
    return '0.0.0';
  }
}

function turnUrl(port, id) {
  return id ? `${baseUrl(port)}/?turn=${encodeURIComponent(id)}` : `${baseUrl(port)}/`;
}

function printHelp() {
  process.stdout.write(`sdiff — 看这一轮对话改了什么

用法：
  sdiff begin   [-l 说明] [--session id] [--path 目录] [--new]
                                                        改文件之前：记录本轮起点；在另一个项目目录再次执行会并入本轮
  sdiff finish  [-l 说明] [--session id] [--no-open]     改完之后：记录终点（所有项目一起），打开网页
  sdiff open    [--turn id]                              打开/聚焦本地审查页面
  sdiff serve   [--port 4399]                            只启动本地服务
  sdiff list    [--json]                                 列出所有项目的轮次
  sdiff status  [--session id]                           当前轮次状态
  sdiff clean   [--keep 20] [--dry-run]                  当前项目只保留最近 N 轮
  sdiff doctor                                           环境自检
  sdiff version                                          版本号

环境变量：
  SDIFF_HOME   数据目录（默认 ~/.session-diff-git）
  SDIFF_PORT   端口（默认 4399）
  SDIFF_NO_OPEN=1  不自动打开浏览器
  SDIFF_SESSION / PI_SESSION_ID  当前对话会话 id（--session 未传时使用）
`);
}

async function cmdBegin(args) {
  const dir = projectPath(args);
  const sessionId = resolveSessionId(args);
  const res = beginTurn(dir, {
    label: args.label && args.label !== true ? String(args.label) : '',
    sessionId,
    forceNew: args.new === true,
  });
  const autoNote = res.autoClosed
    ? `（上一轮 ${res.autoClosed.id} 未收尾，已自动结束：${fmtStats(res.autoClosed.stats)}）`
    : '';
  if (res.joined && res.unchanged) {
    process.stdout.write(
      `● 该目录已在本轮 ${res.id} 中，基线不变  ${path.basename(dir)}${autoNote}\n`,
    );
    return;
  }
  if (res.joined) {
    process.stdout.write(
      `● 已并入本轮 ${res.id}  会话 ${sessionId}  ${path.basename(dir)}  ` +
      `（本轮 ${res.roots.length} 个项目）\n`,
    );
    return;
  }
  process.stdout.write(`● 轮次已开始 ${res.id}  会话 ${sessionId}  ${path.basename(dir)}${autoNote}\n`);
}

async function cmdFinish(args) {
  const dir = projectPath(args);
  const sessionId = resolveSessionId(args);
  const turn = finishTurn(dir, {
    label: args.label && args.label !== true ? String(args.label) : '',
    sessionId,
  });
  const port = Number(args.port || DEFAULT_PORT);

  process.stdout.write(`✓ 本轮 ${fmtStats(turn.stats)}  ${turn.reused ? '（已收尾过，直接复用）' : ''}\n`);
  if (turn.roots?.length > 1) {
    const names = turn.roots.map((root) => (root.missing ? `${root.name}（已不可用）` : root.name));
    process.stdout.write(`  项目 ${turn.roots.length} 个：${names.join('、')}\n`);
  }
  if (turn.truncated) console.log('  部分差异预览已截断，统计包含全部变更');
  const skipped = turn.skipped || [];
  if (skipped.length) {
    const listed = skipped
      .slice(0, 3)
      .map((file) => `${file.path}（${(file.size / 1024 / 1024).toFixed(1)}MB）`)
      .join('、');
    const more = skipped.length > 3 ? ` 等 ${skipped.length} 个` : '';
    process.stdout.write(`  跳过 ${skipped.length} 个超过 2MB 的文件：${listed}${more}\n`);
  }
  process.stdout.write(`  轮次 ${turn.id}\n`);

  try {
    const server = await ensureServer(port);
    await fetch(`${baseUrl(server.port)}/api/notify`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ turn: turn.id }),
    }).catch(() => {});
    const url = turnUrl(server.port, turn.id);
    const shouldOpen = args['no-open'] !== true && !server.clients;
    if (shouldOpen) openBrowser(url);
    process.stdout.write(`  查看 ${url}\n`);
  } catch (err) {
    process.stdout.write(`  页面服务未启动：${err.message}\n`);
    process.stdout.write(`  之后可运行 sdiff open 重试\n`);
  }
}

async function cmdOpen(args) {
  const dir = projectPath(args);
  const port = Number(args.port || DEFAULT_PORT);
  const turn = args.turn && args.turn !== true
    ? findTurn(String(args.turn))
    : lastTurn(dir);
  if (!turn) {
    process.stdout.write(`还没有轮次。先运行 sdiff begin，改完再 sdiff finish。\n`);
    process.exitCode = 1;
    return;
  }
  const server = await ensureServer(port);
  const url = turnUrl(server.port, turn.id);
  if (server.clients) {
    // A page is already open: tell it to select this turn instead of opening
    // a duplicate tab.
    await fetch(`${baseUrl(server.port)}/api/notify`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ turn: turn.id, select: turn.id }),
    }).catch(() => {});
  } else {
    openBrowser(url);
  }
  process.stdout.write(`${url}\n`);
}

async function cmdServe(args) {
  const port = Number(args.port || DEFAULT_PORT);
  const { startWebServer } = await import('../src/server.js');
  await startWebServer({ port });
  process.stdout.write(`sdiff listening on ${baseUrl(port)}\n`);
}

function cmdList(args) {
  const projects = listProjects();
  if (args.json) {
    process.stdout.write(`${JSON.stringify(projects, null, 2)}\n`);
    return;
  }
  if (!projects.length) {
    process.stdout.write('还没有任何轮次。\n');
    return;
  }
  for (const project of projects) {
    process.stdout.write(`\n${project.name}  ${project.project}\n`);
    for (const turn of project.turns) {
      const label = turn.label ? ` ${turn.label}` : '';
      const when = fmtTime(turn.startedAt);
      const roots = (turn.roots || 1) > 1 ? ` · ${turn.roots} 个项目` : '';
      process.stdout.write(`  ${when}  ${fmtStats(turn.stats)}${roots}${label}  ${turn.id}\n`);
    }
  }
}

function cmdStatus(args) {
  const dir = projectPath(args);
  const sessionId = resolveSessionId(args, { required: false });
  const last = lastTurn(dir);
  const rootNote = (roots) => ((roots?.length || 1) > 1 ? `  ${roots.length} 个项目` : '');
  if (sessionId) {
    const open = findOpenStatesForSession(sessionId);
    const state = open[0]?.state;
    if (state) {
      process.stdout.write(`进行中：${state.id}  会话 ${sessionId}  开始于 ${fmtTime(state.startedAt)}${rootNote(state.roots)}\n`);
      return;
    }
    if (last && last.sessionId === sessionId) {
      process.stdout.write(`最近一轮：${last.id}  ${fmtStats(last.stats)}${rootNote(last.roots)}\n`);
      process.stdout.write(`没有进行中的轮次。\n`);
      return;
    }
    process.stdout.write(`会话 ${sessionId} 没有进行中的轮次。\n`);
    return;
  }
  const open = listOpenStates(dir);
  if (open.length) {
    for (const state of open) {
      const sid = state.sessionId ? `  会话 ${state.sessionId}` : '  会话 (无)';
      process.stdout.write(`进行中：${state.id}${sid}  开始于 ${fmtTime(state.startedAt)}${rootNote(state.roots)}\n`);
    }
    return;
  }
  if (last) {
    process.stdout.write(`最近一轮：${last.id}  ${fmtStats(last.stats)}${rootNote(last.roots)}\n`);
    process.stdout.write(`没有进行中的轮次。\n`);
  } else {
    process.stdout.write(`这个项目还没有轮次记录。\n`);
  }
}

function cmdClean(args) {
  if (args.help) return printHelp();
  const allowed = new Set(['_', 'keep', 'dry-run', 'path']);
  if (args._.length !== 1 || Object.keys(args).some(key => !allowed.has(key)) ||
      ('path' in args && (typeof args.path !== 'string' || !args.path.trim()))) {
    throw new Error('清理参数无效，请使用 sdiff clean [--path 目录] [--keep N] [--dry-run]');
  }
  const dir = projectPath(args);
  const value = args.keep ?? '20';
  if (typeof value !== 'string' || !/^\d+$/.test(value) || !Number.isSafeInteger(Number(value))) {
    throw new Error('--keep 需要非负安全整数');
  }
  const keep = Number(value);
  if ('dry-run' in args) {
    console.log('预计清理 ' + Math.max(0, listTurns(dir).length - keep) + ' 轮');
    return;
  }
  const removed = cleanTurns(dir, keep);
  if (removed) gcStore();
  process.stdout.write(`清理了 ${removed} 轮（保留最近 ${keep} 轮）\n`);
}

function cmdDoctor() {
  const lines = [];
  try {
    lines.push(`git        ${gitVersion()}`);
  } catch (err) {
    lines.push(`git        ✗ ${err.message}`);
  }
  lines.push(`node       ${process.version}`);
  lines.push(`数据目录   ${paths.home}`);
  try {
    fs.mkdirSync(paths.home, { recursive: true });
    fs.accessSync(paths.home, fs.constants.W_OK);
    lines.push(`可写       ✓`);
  } catch {
    lines.push(`可写       ✗ 无法写入 ${paths.home}`);
  }
  ensureStore();
  lines.push(`对象库     ${paths.objects}`);
  const head = revParse('HEAD', { allowMissing: true });
  lines.push(`对象库健康 ${head ? '✓' : '✓（还没有快照）'}`);

  const projects = listProjects();
  lines.push(`项目数     ${projects.length}`);
  for (const p of projects.slice(0, 5)) {
    lines.push(`  ${p.name}  ${p.turns.length} 轮  最近 ${fmtTime(p.turns[0].startedAt)}`);
  }

  const runtime = readRuntime();
  if (runtime?.port) {
    lines.push(`服务       ${baseUrl(runtime.port)} (pid ${runtime.pid || '?'})`);
  } else {
    lines.push(`服务       未运行（finish 时会自动启动）`);
  }
  process.stdout.write(`${lines.join('\n')}\n`);
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const cmd = args._[0] || (args.help ? 'help' : 'help');
  switch (cmd) {
    case 'begin': return cmdBegin(args);
    case 'finish': return cmdFinish(args);
    case 'open': return cmdOpen(args);
    case 'serve': return cmdServe(args);
    case 'list': return cmdList(args);
    case 'status': return cmdStatus(args);
    case 'clean': return cmdClean(args);
    case 'doctor': return cmdDoctor();
    case 'version':
    case '--version':
      process.stdout.write(`sdiff ${pkgVersion()}\n`);
      return;
    case 'help':
    default:
      printHelp();
      if (cmd !== 'help') process.exitCode = 1;
  }
}

main().catch((err) => {
  process.stderr.write(`sdiff: ${err.message}\n`);
  process.exitCode = 1;
});
