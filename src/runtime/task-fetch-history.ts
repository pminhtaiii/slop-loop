/** Explicit, selection-bound history recovery. No repository-provided command or credential helper is trusted. */
import { withHistoryDestination } from './task-history-destination.ts';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { tmpdir } from 'node:os';
import { mkdtemp, rm } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { admitRepository, inspectRepository } from './task-admission.ts';
import type { Project, ProjectLibrary, ProjectOptions } from './project-library.ts';
import { readGit, readRegular } from './project-source.ts';
import { directoryId, ensure } from './task-state.ts';

interface Offer {
  readonly token: string;
  readonly binding: string;
}
const offers = new WeakMap<ProjectLibrary, Map<string, Offer>>();

async function source(project: Project, options: ProjectOptions) {
  ensure(process.platform === 'win32' || process.platform === 'linux');
  const common = await inspectRepository(project);
  ensure(common === join(project.root, '.git') && project.head.length === 40);
  const boundary = await readRegular(common, 'shallow');
  // The isolated fetch requests HEAD alone. Other shallow histories require manual recovery.
  const tip = boundary?.toString('utf8').trimEnd();
  ensure(tip && /^[a-f0-9]{40}$/u.test(tip));
  if (tip !== project.head) await readGit(project.root, ['merge-base', '--is-ancestor', tip, project.head]);
  const head = await readRegular(common, 'HEAD', 4096);
  ensure(head);
  const config = await readGit(project.root, ['config', '--local', '--no-includes', '-z', '--get-regexp', '^remote\\.']);
  const entries = config.toString().split('\0').filter(Boolean);
  ensure(entries.every(line => /^remote\.origin\.(?:url|fetch)\n/u.test(line)));
  const urls = entries.filter(line => line.startsWith('remote.origin.url\n'));
  const url = urls[0]?.slice('remote.origin.url\n'.length);
  ensure(url && urls.length === 1);
  let mirrorId;
  if (options.historyMirror && url === pathToFileURL(options.historyMirror).href) {
    mirrorId = await directoryId(options.historyMirror);
    ensure((await readGit(project.root, ['config', '--local', '--no-includes', 'core.bare'], undefined, options.historyMirror)).toString().trim() === 'true');
  } else ensure(/^https:\/\/github\.com\/[a-zA-Z0-9][a-zA-Z0-9-]{0,38}\/[a-zA-Z0-9_-][a-zA-Z0-9_.-]{0,99}$/u.test(url));
  return { url, binding: JSON.stringify([project.identity, project.head, head.toString(), tip, url, mirrorId]) };
}

export async function historyOffer(library: ProjectLibrary, selection: string, project: Project, options: ProjectOptions): Promise<{ status: 'shallow'; history?: string }> {
  const pending = offers.get(library) ?? new Map<string, Offer>();
  offers.set(library, pending);
  pending.delete(selection);
  const origin = await source(project, options).catch(() => undefined);
  if (!origin) return { status: 'shallow' };
  if (pending.size >= 64) pending.delete(pending.keys().next().value ?? '');
  const token = randomUUID();
  pending.set(selection, { token, binding: origin.binding });
  return { status: 'shallow', history: token };
}

const execute = promisify(execFile);
async function git(directory: string, protocol: 'file' | 'https', args: string[]) {
  await execute(
    'git',
    [
      '--no-optional-locks',
      '--no-replace-objects',
      '--git-dir=' + directory,
      '-c',
      'core.hooksPath=/dev/null',
      '-c',
      'core.fsmonitor=false',
      '-c',
      'gc.auto=0',
      '-c',
      'maintenance.auto=false',
      '-c',
      'http.followRedirects=false',
      '-c',
      'fetch.fsckObjects=true',
      '-c',
      'credential.helper=',
      ...args,
    ],
    {
      windowsHide: true,
      timeout: 60000,
      maxBuffer: 1024 * 1024,
      env: {
        PATH: process.env['PATH'],
        SystemRoot: process.env['SystemRoot'],
        GIT_ALLOW_PROTOCOL: protocol,
        GIT_NO_LAZY_FETCH: '1',
        GIT_CONFIG_NOSYSTEM: '1',
        GIT_CONFIG_GLOBAL: process.platform === 'win32' ? 'NUL' : '/dev/null',
        GIT_TERMINAL_PROMPT: '0',
      },
    },
  );
}

/** Consume before any effect. Download just the pinned commit's ancestry in a clean repository so
 * negotiation with the network cannot disclose private local refs, objects or shallow boundaries. */
export async function confirmHistory(
  library: ProjectLibrary,
  options: ProjectOptions,
  current: () => Promise<Project | undefined>,
  selection: string,
  token: string,
  confirmed: boolean,
): Promise<boolean> {
  const pending = offers.get(library);
  const offer = pending?.get(selection);
  if (!offer || offer.token !== token) return false;
  pending?.delete(selection);
  if (!confirmed) return false;
  const project = await current();
  ensure(project);
  const origin = await source(project, options);
  ensure(origin.binding === offer.binding);
  const scratch = await mkdtemp(join(tmpdir(), 'studio-history-'));
  try {
    const fetch = ['fetch', '--no-write-fetch-head', '--no-tags', '--no-recurse-submodules', '--refmap='];
    await git(scratch, 'file', ['init', '--bare', '--template=']);
    await git(scratch, origin.url.startsWith('https:') ? 'https' : 'file', [...fetch, origin.url, project.head + ':refs/heads/history']);
    const check = await current();
    ensure(check && (await source(check, options)).binding === origin.binding);
    await withHistoryDestination(check, directory => git(directory, 'file', [...fetch, '--unshallow', pathToFileURL(scratch).href, check.head]));
    const updated = await current();
    ensure(updated && updated.head === project.head && updated.identity === project.identity);
    await admitRepository(updated);
    return true;
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}
