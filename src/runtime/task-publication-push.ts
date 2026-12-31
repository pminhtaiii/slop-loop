import { githubEnvironment } from './task-publication-environment.ts';
/** A disposable Git directory borrows only objects, never project refs, config, helpers or hooks. */
import { execFile } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { ensure } from './task-state.ts';

const run = promisify(execFile);
export interface Push {
  readonly common: string;
  readonly head: string;
  readonly commit: string;
  readonly repository: string;
}

export type PushOutcome = 'created' | 'rejected' | 'unknown';
type Transport = (url: string) => string;

async function dispose(folder: string) {
  await rm(folder, { recursive: true, force: true, maxRetries: 2 });
}
export async function createHead(input: Push, localTransport?: Transport, cleanup = dispose): Promise<PushOutcome> {
  return push(input, '', localTransport, cleanup);
}
/** Update only the existing expected parent. Reject merges and unrelated commits before opening the transport. */
export async function advanceHead(input: Push & { expected: string }, localTransport?: Transport): Promise<PushOutcome> {
  ensure(/^[a-f0-9]{40}$/u.test(input.expected) && /^[a-f0-9]{40}$/u.test(input.commit));
  const { stdout } = await run('git', ['--no-replace-objects', '--git-dir=' + input.common, 'cat-file', 'commit', input.commit], { env: githubEnvironment(), windowsHide: true, timeout: 10000 });
  ensure(
    stdout
      .split('\n\n')[0]
      ?.split('\n')
      .filter(line => line.startsWith('parent '))
      .join() ===
      'parent ' + input.expected,
  );
  return push(input, input.expected, localTransport, dispose);
}
async function push(input: Push, expected: string, localTransport: Transport | undefined, cleanup: typeof dispose): Promise<PushOutcome> {
  const { common, head, commit, repository } = input;
  const url = 'https://github.com/' + repository + '.git';
  const remote = localTransport ? localTransport(url) : url;
  const ref = 'refs/heads/' + head;
  ensure(/^[a-f0-9]{40}$/u.test(commit));
  const cwd = await mkdtemp(join(tmpdir(), 'studio-publish-'));
  const env = {
    ...githubEnvironment(),
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: process.platform === 'win32' ? 'NUL' : '/dev/null',
    GIT_ALLOW_PROTOCOL: localTransport ? 'file' : 'https',
    GIT_TERMINAL_PROMPT: '0',
    GIT_NO_REPLACE_OBJECTS: '1',
  };
  const options = { cwd, windowsHide: true, maxBuffer: 256 * 1024, timeout: 30000 };
  try {
    await run('git', ['init', '--bare', '--template=', '-q', '.'], { ...options, env });
    const args = [
      '--git-dir=.',
      '-c',
      'core.hooksPath=/dev/null',
      '-c',
      'credential.helper=',
      '-c',
      'credential.helper=!gh auth git-credential',
      '-c',
      'http.followRedirects=false',
      'push',
      '--porcelain',
      '--no-verify',
      '--no-follow-tags',
      '--recurse-submodules=no',
      '--force-with-lease=' + ref + ':' + expected,
      '--',
      remote,
      commit + ':' + ref,
    ];
    const result = await run('git', args, { ...options, env: { ...env, GIT_OBJECT_DIRECTORY: join(common, 'objects') } }).catch((error: unknown) => {
      // Only an explicit per-ref rejection establishes no write.
      if (
        error instanceof Error &&
        'stdout' in error &&
        typeof error.stdout === 'string' &&
        error.stdout.split(/\r?\n/u).some(row => row.startsWith('!\t' + commit + ':' + ref + '\t[rejected]') || row.startsWith('!\t' + commit + ':' + ref + '\t[remote rejected]'))
      )
        return 'rejected';
      return 'unknown';
    });
    if (typeof result === 'string') return result;
    return result.stdout.split(/\r?\n/u).some(row => row.startsWith((expected ? ' ' : '*') + '\t' + commit + ':' + ref + '\t')) ? 'created' : 'unknown';
  } finally {
    // A temporary directory cleanup failure cannot change a confirmed remote outcome.
    await cleanup(cwd).catch(() => process.emitWarning('Studio could not remove the temporary publication directory.', { code: 'STUDIO_PUBLICATION_CLEANUP' }));
  }
}
