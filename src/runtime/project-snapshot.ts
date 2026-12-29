/** Read checkout layers without using Git filters, diffs or the mutable index as a staging area. */
import { createHash } from 'node:crypto';
import { opendir, lstat, realpath } from 'node:fs/promises';
import { join } from 'node:path';
import { isCanonicalRelativePath } from '../contracts/foundation/uc03/identity.ts';
import type { Project } from './project-library.ts';
import { absentHead, containsCredential, eligiblePath, readGit, readRegular, unborn } from './project-source.ts';
import { lstatSync } from 'node:fs';
import { untrackedBeforeSetup } from './project-init.ts';

type Files = Readonly<Record<string, string>>;
type Delta = Readonly<Record<string, string | null>>;
export interface ProjectSnapshot {
  readonly projectId: string;
  readonly head: string;
  readonly modes?: Readonly<Record<'base' | 'staged' | 'working' | 'untracked', Files>>;
  readonly base: Files;
  readonly staged: Delta;
  readonly working: Delta;
  readonly untracked: Files;
}
export function savedMode(input: ProjectSnapshot, path: string): string | undefined {
  const modes = input.modes;
  if (!modes) return;
  if (Object.hasOwn(modes.working, path)) return modes.working[path];
  return Object.hasOwn(modes.untracked, path) ? modes.untracked[path] : undefined;
}

export function savedFiles(s: ProjectSnapshot): Files {
  const files = new Map(Object.entries(s.base));
  for (const changes of [s.staged, s.working, s.untracked]) {
    for (const [path, text] of Object.entries(changes)) {
      if (text === null) files.delete(path);
      else files.set(path, text);
    }
  }
  return Object.freeze(Object.fromEntries(files));
}
function delta(from: Map<string, string>, to: Map<string, string>): Delta {
  const changes = new Map<string, string | null>();
  for (const path of new Set([...from.keys(), ...to.keys()])) {
    if (from.get(path) !== to.get(path)) changes.set(path, to.get(path) ?? null);
  }
  return Object.freeze(Object.fromEntries(changes));
}

const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
function entries(data: Buffer) {
  return decoder.decode(data).split('\0').filter(Boolean);
}
function tracked(data: Buffer, modes: Map<string, string>, sparse?: Set<string>, strict = false) {
  const ids = new Map<string, string>();
  // Excluded paths can still be staged. Compare metadata only, never pass their IDs to contents().
  const excluded = new Map<string, string>();
  for (const line of entries(data)) {
    const match = /^(?:[HS] )?100(?:644|755) (?:blob ([a-f0-9]{40,64})|([a-f0-9]{40,64}) 0)\t(.+)$/u.exec(line);
    if (!match?.[3]) throw Error('UNSUPPORTED');
    const id = match[1] ?? match[2];
    if (!id || !safeName(match[3])) throw Error('UNSUPPORTED');
    if (line.startsWith('S ')) sparse?.add(match[3]);
    const mode = line.startsWith('100') ? line.slice(0, 6) : line.slice(2, 8);
    if (!eligiblePath(match[3])) {
      if (strict) throw Error('UNREPRESENTABLE');
      excluded.set(match[3], mode + ' ' + id);
      continue;
    }
    ids.set(match[3], id);
    modes.set(match[3], mode);
  }
  return { ids, excluded };
}

async function contents(root: string, ids: Set<string>) {
  const result = new Map<string, string>();
  if (!ids.size) return result;
  const raw = await readGit(root, ['cat-file', '--batch'], [...ids].join('\n') + '\n');
  let offset = 0;
  for (const id of ids) {
    const end = raw.indexOf(10, offset);
    const header = raw.toString('ascii', offset, end).split(' ');
    const length = Number(header[2]);
    if (end < 0 || header[0] !== id || header[1] !== 'blob' || !Number.isSafeInteger(length) || length < 0 || length > 524288 || raw[end + 1 + length] !== 10) throw Error('INCOMPLETE');
    result.set(id, admit(raw.subarray(end + 1, end + 1 + length)));
    offset = end + 2 + length;
  }
  return result;
}

function safeName(path: string) {
  return isCanonicalRelativePath(path) && !/:|[. ](?:\/|$)|(?:^|\/)\.git(?:\/|$)/iu.test(path);
}
function admit(bytes: Buffer) {
  const text = decoder.decode(bytes);
  if (bytes.includes(0) || containsCredential(text)) throw Error('PROTECTED');
  return text;
}

/** Git may silently skip FIFOs. Check directory entries before enumerating untracked files. */
async function inventory(project: Project) {
  const hash = createHash('sha256');
  const { root, admin } = project;
  const folders = [''];
  let budget = 20000;
  for (const dir of folders) {
    const full = join(root, dir);
    if ((await realpath(full)) !== full) throw Error('UNSAFE');
    for await (const item of await opendir(full)) {
      if (--budget < 0) throw Error('LIMIT');
      const path = dir ? dir + '/' + item.name : item.name;
      if (path === '.git' && (project.head !== absentHead || project.initializing)) continue;
      if (!safeName(path)) throw Error('UNSAFE');
      if (item.name === '.gitignore') {
        const policy = await readRegular(root, path);
        if (!policy) throw Error('UNSAFE');
        hash.update(JSON.stringify(path)).update(policy);
      }
      if (!eligiblePath(path)) continue;
      if (item.isDirectory()) folders.push(path);
      else if (!item.isFile()) throw Error('UNSAFE');
    }
  }
  if (project.head === absentHead || (unborn(project.head) && !lstatSync(join(admin, 'index'), { throwIfNoEntry: false }))) return hash.update('no-index');
  const index = await readRegular(admin, 'index', 4 * 1024 * 1024);
  if (!index) throw Error('INDEX');
  return hash.update(index);
}

/** A committed choice never reads mutable layers into the repair baseline. */
export async function committedSnapshot(project: Project, head: string): Promise<ProjectSnapshot> {
  const modes = new Map<string, string>();
  const { ids } = tracked(await readGit(project.root, ['ls-tree', '-rz', head]), modes, undefined, true);
  const blobs = await contents(project.root, new Set(ids.values()));
  const base = Object.fromEntries(
    [...ids].map(([path, id]) => {
      const text = blobs.get(id);
      if (text === undefined) throw Error('INCOMPLETE');
      return [path, text];
    }),
  );
  if (!Object.keys(base).some(path => path.endsWith('.py'))) throw Error('MISSING_SOURCE');
  const layer = Object.fromEntries(modes);
  return { projectId: project.id, head, base, staged: {}, working: {}, untracked: {}, modes: { base: layer, staged: layer, working: layer, untracked: {} } };
}

export type SnapshotPurpose = 'capture' | 'survey';

export async function snapshot(
  project: Project,
  strict = false,
  purpose: SnapshotPurpose = 'capture',
): Promise<{ input: ProjectSnapshot; stamp: string; hasUntracked: boolean; hasExcludedStaging: boolean; hasPython: boolean } | undefined> {
  const hash = await inventory(project);
  let remaining = 8 * 1024 * 1024;
  const { root, head } = project;
  const [tree, stage, other] =
    head === absentHead
      ? ([Buffer.alloc(0), Buffer.alloc(0), await untrackedBeforeSetup(root)] as const)
      : await Promise.all([
          unborn(head) ? Buffer.alloc(0) : readGit(root, ['ls-tree', '-rz', head]),
          readGit(root, ['ls-files', '--stage', '-t', '-z']),
          readGit(root, ['ls-files', '--others', '--exclude-standard', '-z']),
        ]);
  hash.update(stage).update(other);
  const sparse = new Set<string>();
  const modes = { base: new Map<string, string>(), staged: new Map<string, string>(), working: new Map<string, string>(), untracked: new Map<string, string>() };
  const { ids: baseIds, excluded: baseExcluded } = tracked(tree, modes.base, undefined, strict);
  const { ids: indexIds, excluded: indexExcluded } = tracked(stage, modes.staged, sparse, strict);
  const hasExcludedStaging = Object.keys(delta(baseExcluded, indexExcluded)).length > 0;
  const blobs = await contents(root, new Set([...baseIds.values(), ...indexIds.values()]));
  const layer = (ids: Map<string, string>) =>
    new Map(
      [...ids].map(([p, id]) => {
        const text = blobs.get(id);
        if (text === undefined || (remaining -= Buffer.byteLength(text)) < 0) throw Error('LIMIT');
        return [p, text] as const;
      }),
    );
  const base = layer(baseIds),
    index = layer(indexIds);
  const work = new Map<string, string>(),
    untracked = new Map<string, string>();
  for (const path of [...index.keys(), ...entries(other)]) {
    if (!safeName(path)) throw Error('UNSAFE');
    if (!eligiblePath(path)) continue;
    const bytes = await readRegular(root, path);
    if (!bytes) {
      if (sparse.has(path)) throw Error('INCOMPLETE');
      const info = await lstat(join(root, path)).catch((error: NodeJS.ErrnoException) => {
        if (error.code === 'ENOENT') return;
        throw error;
      });
      if (info) throw Error('INCOMPLETE');
      if (!index.has(path)) return undefined;
      continue;
    }
    const info = await lstat(join(root, path), { bigint: true });
    if (!info.isFile() || info.nlink !== 1n || (remaining -= bytes.length) < 0) throw Error('INCOMPLETE');
    const mode = process.platform === 'win32' ? (modes.staged.get(path) ?? '100644') : info.mode & 0o100n ? '100755' : '100644';
    (index.has(path) ? modes.working : modes.untracked).set(path, mode);
    hash.update([info.dev, info.ino, info.ctimeNs].join(':'));
    (index.has(path) ? work : untracked).set(path, admit(bytes));
  }
  const hasPython = [...work.keys(), ...untracked.keys()].some(path => path.endsWith('.py'));
  if (purpose === 'capture' && !hasPython) throw Error('MISSING_SOURCE');
  const input = Object.freeze({
    modes: Object.freeze({
      base: Object.freeze(Object.fromEntries(modes.base)),
      staged: Object.freeze(Object.fromEntries(modes.staged)),
      working: Object.freeze(Object.fromEntries(modes.working)),
      untracked: Object.freeze(Object.fromEntries(modes.untracked)),
    }),
    projectId: project.id,
    head,
    base: Object.freeze(Object.fromEntries(base)),
    staged: delta(base, index),
    working: delta(index, work),
    untracked: Object.freeze(Object.fromEntries(untracked)),
  });
  return { input, stamp: hash.update(JSON.stringify(input)).digest('hex'), hasUntracked: other.length > 0, hasExcludedStaging, hasPython };
}
