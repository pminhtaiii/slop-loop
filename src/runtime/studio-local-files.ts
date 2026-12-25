/** Passive host reads only. Suppress optional index writes, filesystem monitors and lazy fetch. */
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { lstat, readdir, realpath, open } from 'node:fs/promises';
import { constants, type BigIntStats } from 'node:fs';
import { basename, join } from 'node:path';
import { containsProtectedContent } from '../foundation/docker-workspace-policy.ts';
import { isProtectedPath } from '../contracts/foundation/uc03.ts';

function passiveGit(root: string, args: string[], maxBuffer = 1024 * 1024) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^GIT_/iu.test(name)));
  return promisify(execFile)('git', ['--no-optional-locks', '--no-replace-objects', '-c', 'core.fsmonitor=false', '-c', 'core.hooksPath=/dev/null', ...args], {
    cwd: root,
    windowsHide: true,
    timeout: 5000,
    maxBuffer,
    encoding: 'buffer',
    env: { ...env, GIT_NO_LAZY_FETCH: '1', GIT_ALLOW_PROTOCOL: '', GIT_TERMINAL_PROMPT: '0', GIT_CONFIG_NOSYSTEM: '1' },
  });
}
export async function readGit(root: string, args: string[]): Promise<string> {
  const { stdout } = await passiveGit(root, args);
  return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(stdout);
}
/** Bound historical reads before admitting any blob to the task. No checkout filters. */
export async function readObjects(root: string, ids: readonly string[], sizes: boolean): Promise<Buffer> {
  const run = passiveGit(root, ['cat-file', sizes ? '--batch-check' : '--batch'], 9 * 1024 * 1024);
  run.child.stdin?.on('error', () => run.child.kill());
  run.child.stdin?.end(ids.join('\n') + '\n');
  return (await run).stdout;
}
export interface CheckoutIdentity {
  readonly name: string;
  readonly root: string;
  readonly language: 'python';
  readonly revision: string;
}

export async function projectIdentity(root: string): Promise<CheckoutIdentity | undefined> {
  if ((await realpath(root)) !== root) return;
  const info = await lstat(root, { bigint: true });
  const git = await lstat(join(root, '.git'), { bigint: true });
  if (!info.isDirectory() || !(git.isFile() || git.isDirectory())) return;
  const name = basename(root);
  if (!/^[\p{L}\p{N}][\p{L}\p{N} _.-]{0,63}$/u.test(name) || containsProtectedContent(name)) return;
  const rev = await readGit(root, ['rev-parse', '--show-toplevel', '--verify', 'HEAD^{commit}']);
  const [top, head] = rev.trim().split(/\r?\n/u);
  if (!top || (await realpath(top)) !== root || !head || !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/u.test(head)) return;
  const entries = await readdir(root, { withFileTypes: true });
  if (!entries.some(entry => entry.isFile() && (/\.py$/u.test(entry.name) || ['pyproject.toml', 'requirements.txt', 'Pipfile', 'setup.cfg'].includes(entry.name)))) return;
  return { name, root, language: 'python', revision: [info.dev, info.ino, info.birthtimeNs, git.dev, git.ino, git.birthtimeNs].join('-') };
}

export function admittedPath(name: string): boolean {
  return (
    !isProtectedPath(name) &&
    !containsProtectedContent(name) &&
    !/[\\:\p{Cc}]/u.test(name) &&
    name
      .split('/')
      .every(part => part && !/^(?:\.{1,2}|\.git|\.env.*|\.ssh|\.aws|\.venv|venv|node_modules|__pycache__|site-packages|private|credentials.*|secrets?.*|id_rsa|.*\.(?:key|pem|p12|pfx))$/iu.test(part))
  );
}

/** Check each component before opening. Verify the opened file is the inspected regular file. */
export async function readSource(root: string, name: string, strict = false): Promise<string | undefined> {
  if (!admittedPath(name)) return;
  const path = join(root, name);
  const directories: { parent: string; info: BigIntStats }[] = [];
  let parent = root;
  for (const part of ['', ...name.split('/').slice(0, -1)]) {
    parent = join(parent, part);
    const info = await lstat(parent, { bigint: true });
    if (!info.isDirectory()) {
      if (strict) throw Error('unsafe parent');
      return;
    }
    directories.push({ parent, info });
  }
  const before = await lstat(path, { bigint: true });
  if (!before.isFile() || before.nlink !== 1n || before.size > 262144n || (await realpath(path)) !== path) return;
  const unchanged = async () => {
    for (const entry of directories) {
      const now = await lstat(entry.parent, { bigint: true });
      if (!now.isDirectory() || now.dev !== entry.info.dev || now.ino !== entry.info.ino || now.birthtimeNs !== entry.info.birthtimeNs) return false;
    }
    const now = await lstat(path, { bigint: true });
    return now.isFile() && now.nlink === 1n && now.dev === before.dev && now.ino === before.ino && now.ctimeNs === before.ctimeNs && (await realpath(path)) === path;
  };
  if (!(await unchanged())) return;
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const info = await file.stat({ bigint: true });
    if (info.dev !== before.dev || info.ino !== before.ino || info.size !== before.size || !info.isFile() || !(await unchanged())) return;
    const bytes = Buffer.alloc(Number(info.size) + 1);
    const { bytesRead } = await file.read(bytes);
    if (bytesRead !== Number(info.size) || bytes.subarray(0, bytesRead).includes(0) || !(await unchanged())) return;
    const content = bytes.toString('utf8', 0, bytesRead);
    if (!containsProtectedContent(content) && Buffer.from(content).equals(bytes.subarray(0, bytesRead))) return content;
    return undefined;
  } finally {
    await file.close();
  }
}
