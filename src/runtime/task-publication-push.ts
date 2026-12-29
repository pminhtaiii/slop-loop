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

export async function createHead(input: Push, localTransport?: Transport): Promise<PushOutcome> {
  const { common, head, commit, repository } = input;
  const url = 'https://github.com/' + repository + '.git';
  const remote = localTransport ? localTransport(url) : url;
  const ref = 'refs/heads/' + head;
  ensure(/^[a-f0-9]{40}$/u.test(commit));
  const cwd = await mkdtemp(join(tmpdir(), 'studio-publish-'));
  const env = {
    PATH: process.env['PATH'],
    SystemRoot: process.env['SystemRoot'],
    HOME: process.env['HOME'],
    USERPROFILE: process.env['USERPROFILE'],
    APPDATA: process.env['APPDATA'],
    LOCALAPPDATA: process.env['LOCALAPPDATA'],
    XDG_CONFIG_HOME: process.env['XDG_CONFIG_HOME'],
    GH_CONFIG_DIR: process.env['GH_CONFIG_DIR'],
    GH_HOST: 'github.com',
    GH_PROMPT_DISABLED: '1',
    GH_NO_UPDATE_NOTIFIER: '1',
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
      '--force-with-lease=' + ref + ':',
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
    return result.stdout.split(/\r?\n/u).some(row => row.startsWith('*\t' + commit + ':' + ref + '\t')) ? 'created' : 'unknown';
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
}
