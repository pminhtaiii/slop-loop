/** Only host-selected checkouts enter this module. No shell, repository commands or Git index updates. */
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { anchoredRead } from './project-read-anchor.ts';
import { constants, lstatSync } from 'node:fs';
import { access, lstat, open, opendir, realpath } from 'node:fs/promises';
import { dirname, join, resolve, isAbsolute, sep } from 'node:path';
import { isCanonicalRelativePath, isProtectedPath } from '../contracts/foundation/uc03/identity.ts';
import { sanitizeText } from '../foundation/telemetry.ts';

export interface Checkout {
  readonly root: string;
  readonly identity: string;
  readonly head: string;
  readonly admin: string;
  readonly initializing?: true;
}

const run = promisify(execFile);
export async function readGit(
  root: string,
  args: readonly string[],
  input?: string | Buffer,
  gitDir = join(root, '.git'),
  limits?: { readonly deadline: number; readonly maxBytes: number },
): Promise<Buffer> {
  const cap = (input ? 10 : 4) * 1024 * 1024;
  const timeout = limits ? Math.min(5000, limits.deadline - Date.now()) : 5000;
  const maxBuffer = limits ? Math.min(cap, limits.maxBytes) : cap;
  requireSafe(Number.isSafeInteger(timeout) && timeout > 0 && Number.isSafeInteger(maxBuffer) && maxBuffer > 0);
  const pending = run(
    'git',
    [
      '--no-optional-locks',
      '--no-replace-objects',
      '--git-dir=' + gitDir,
      '--work-tree=' + root,
      '-c',
      'core.fsmonitor=false',
      '-c',
      'core.untrackedCache=false',
      '-c',
      'core.hooksPath=/dev/null',
      '-c',
      'core.pager=cat',
      '-c',
      'maintenance.auto=false',
      '-c',
      'gc.auto=0',
      ...args,
    ],
    {
      env: {
        PATH: process.env['PATH'],
        SystemRoot: process.env['SystemRoot'],
        GIT_CONFIG_NOSYSTEM: '1',
        GIT_CONFIG_GLOBAL: process.platform === 'win32' ? 'NUL' : '/dev/null',
        GIT_ALLOW_PROTOCOL: '',
        GIT_NO_LAZY_FETCH: '1',
        GIT_TERMINAL_PROMPT: '0',
      },
      encoding: 'buffer',
      windowsHide: true,
      timeout,
      maxBuffer,
    },
  );
  if (input !== undefined) {
    pending.child.stdin?.on('error', () => pending.child.kill());
    pending.child.stdin?.end(input);
  }
  return (await pending).stdout;
}

export function containsCredential(text: string): boolean {
  return sanitizeText(text) !== text || /(?:authorization|password|api[_-]?key|token|secret)["']?\s*[:=]\s*\S|(?:gh[pousr]_|github_pat_|sk-|AKIA)[a-zA-Z0-9_-]{16,}|:\/\/[^\s/@]+@/iu.test(text);
}

export function eligiblePath(path: string): boolean {
  return (
    isCanonicalRelativePath(path) &&
    !isProtectedPath(path) &&
    !/[\\:\x00-\x1f\ufffd]/u.test(path) &&
    path
      .split('/')
      .every(part => !/^(?:\.(?!github$)|node_modules$|venv$|vendor$|__pycache__$|dist$|build$|site-packages$|env$)|(?:secret|credential|password|token|private[_-]?key)|[. ]$/iu.test(part))
  );
}

function requireSafe(condition: boolean): asserts condition {
  if (!condition) throw Error('PROJECT_UNAVAILABLE');
}

/** Check each component before opening and compare the open handle against the admitted file. */
export async function readRegular(root: string, path: string, limit = 512 * 1024): Promise<Buffer | undefined> {
  requireSafe(isCanonicalRelativePath(path) && !/[\\:]/u.test(path));
  let file = root;
  for (const segment of path.split('/')) {
    file = join(file, segment);
    const info = await lstat(file, { bigint: true }).catch((e: NodeJS.ErrnoException) => {
      if (e.code === 'ENOENT') return undefined;
      throw e;
    });
    if (!info || info.isSymbolicLink()) return;
    if (file !== join(root, path)) {
      if (!info.isDirectory()) return;
      continue;
    }
    if (!info.isFile() || info.nlink !== 1n || info.size > limit) return;
    requireSafe((await realpath(file)) === file);
    const fd = await open(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
    try {
      const check = async () => {
        const current = await fd.stat({ bigint: true });
        requireSafe(current.ino === info.ino && current.dev === info.dev && current.ctimeNs === info.ctimeNs && current.size === info.size && current.nlink === 1n && (await realpath(file)) === file);
      };
      await check();
      const buffer = Buffer.alloc(Number(info.size) + 1);
      const bytesRead = await anchoredRead(fd, file, info, buffer);
      requireSafe(bytesRead === Number(info.size));
      await check();
      return buffer.subarray(0, bytesRead);
    } finally {
      await fd.close();
    }
  }
  return;
}

async function pythonHint(root: string, absent = false) {
  const queue = [''];
  let remaining = 2048;
  for (const dir of queue) {
    const path = join(root, dir);
    if (absent && dir) requireSafe(!lstatSync(join(path, '.git'), { throwIfNoEntry: false }));
    requireSafe((await realpath(path)) === path);
    for await (const entry of await opendir(path)) {
      requireSafe(--remaining >= 0);
      const name = dir ? dir + '/' + entry.name : entry.name;
      if (!eligiblePath(name)) continue;
      if (entry.isFile() && /(?:\.py$|^(?:pyproject\.toml|requirements\.txt|Pipfile)$)/u.test(entry.name)) return true;
      if (entry.isDirectory() && name.split('/').length < 5) queue.push(name);
    }
  }
  return false;
}

export const absentHead = 'absent';
export function unborn(head: string): boolean {
  return /^(?:0{40}|0{64})$/u.test(head);
}

/** A missing target is distinct from a present ref whose commit cannot be read. */
async function checkoutHead(root: string, admin: string) {
  const resolved = await readGit(root, ['rev-parse', '--quiet', '--verify', 'HEAD^{commit}']).catch((error: NodeJS.ErrnoException) => {
    if (Number(error.code) === 1) return;
    throw error;
  });
  if (resolved) {
    const head = resolved.toString().trim();
    requireSafe(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/u.test(head) && !unborn(head));
    return head;
  }
  const raw = await readRegular(admin, 'HEAD', 4096);
  requireSafe(raw !== undefined);
  const symbolic = /^ref: (refs\/heads\/[^\r\n]+)\r?\n?$/u.exec(raw.toString())?.[1];
  if (symbolic) {
    const target = (await readGit(root, ['symbolic-ref', '--no-recurse', 'HEAD'])).toString().trim();
    requireSafe(target === symbolic);
    const missing = await readGit(root, ['show-ref', '--exists', target]).then(
      () => false,
      (error: NodeJS.ErrnoException) => {
        if (Number(error.code) === 2) return true;
        throw error;
      },
    );
    if (missing) {
      requireSafe(admin === join(root, '.git') && !lstatSync(join(admin, target), { throwIfNoEntry: false }));
      const format = (await readGit(root, ['rev-parse', '--show-object-format'])).toString().trim();
      requireSafe(format === 'sha1' || format === 'sha256');
      return '0'.repeat(format === 'sha1' ? 40 : 64);
    }
  }
  throw Error('INVALID_HEAD');
}

export async function inspectCheckout(path: string, opening = false, claimed?: string): Promise<Checkout> {
  requireSafe(isAbsolute(path) && !path.startsWith(sep + sep));
  const root = await realpath(path);
  requireSafe(root === resolve(path));
  const info = await lstat(root, { bigint: true });
  requireSafe(info.isDirectory() && info.ino !== 0n);
  await access(root, constants.R_OK | constants.X_OK);
  const marker = join(root, '.git');
  const meta = lstatSync(marker, { bigint: true, throwIfNoEntry: false });
  if (!meta || claimed) {
    if (claimed) requireSafe(meta !== undefined && meta.isDirectory() && [meta.dev, meta.ino, meta.birthtimeNs].join(':') === claimed);
    for (let dir = root; ; dir = dirname(dir)) {
      for (const name of ['.git', 'HEAD', 'commondir', 'gitdir']) {
        if (claimed && dir === root && name === '.git') continue;
        requireSafe(!lstatSync(join(dir, name), { throwIfNoEntry: false }));
      }
      if (dirname(dir) === dir) break;
    }
    requireSafe((!process.getuid || info.uid === BigInt(process.getuid())) && (!opening || (await pythonHint(root, true))));
    return { ...(claimed ? { initializing: true as const } : {}), root, head: absentHead, admin: marker, identity: [info.dev, info.ino, info.birthtimeNs, 'absent'].join(':') };
  }
  let admin = marker;
  const ids = [info, meta];
  if (meta.isFile()) {
    const pointer = (await readRegular(root, '.git', 4096))?.toString().trim();
    requireSafe(!!pointer && pointer.startsWith('gitdir: ') && !/^[\\/]{2}/u.test(pointer.slice(8)));
    admin = resolve(root, pointer.slice(8));
    const directory = await lstat(admin, { bigint: true });
    requireSafe(directory.isDirectory() && directory.ino !== 0n);
    ids.push(directory);
    requireSafe((await realpath(admin)) === admin && resolve(admin, (await readRegular(admin, 'gitdir', 4096))?.toString().trim() ?? '') === marker);
  } else requireSafe(meta.isDirectory());
  const head = await checkoutHead(root, admin);
  requireSafe(!opening || (await pythonHint(root)));
  return { root, head, admin, identity: ids.flatMap(entry => [entry.dev, entry.ino, entry.birthtimeNs]).join(':') };
}
