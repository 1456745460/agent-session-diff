import { execFileSync } from 'node:child_process';

export class GitError extends Error {
  constructor(args, stderr, status) {
    super(`git ${args.join(' ')} failed${status ? ` (exit ${status})` : ''}: ${stderr.trim()}`);
    this.name = 'GitError';
    this.args = args;
    this.stderr = stderr;
    this.status = status;
  }
}

const MAX_BUFFER = 256 * 1024 * 1024;

/**
 * Run git synchronously. `env` is merged on top of process.env; `input` is a
 * string or Buffer written to stdin. Returns stdout as string, or Buffer when
 * `buffer` is true.
 */
export function git(args, { env, cwd, input, buffer = false, allowFailure = false } = {}) {
  try {
    const out = execFileSync('git', args, {
      cwd,
      input,
      encoding: buffer ? 'buffer' : 'utf8',
      maxBuffer: MAX_BUFFER,
      env: { ...process.env, ...env },
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    return buffer ? out : out.toString('utf8');
  } catch (err) {
    const stderr = String(err.stderr || '');
    if (allowFailure) return null;
    if (err.code === 'ENOENT') {
      throw new Error('git 未安装或不在 PATH 中（需要 git >= 2.30）');
    }
    throw new GitError(args, stderr, err.status);
  }
}

export function gitVersion() {
  return git(['--version']).trim();
}

/** True when the path is inside a git work tree. */
export function isGitRepo(dir) {
  try {
    return git(['rev-parse', '--is-inside-work-tree'], { cwd: dir, allowFailure: true })?.trim() === 'true';
  } catch {
    return false;
  }
}
