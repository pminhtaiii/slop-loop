import { constants, type Stats } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { lstat, mkdir, open, opendir, realpath, rename, rm } from 'node:fs/promises';
import { dirname, join, parse, resolve, sep } from 'node:path';
import { atomicWrite } from '../store.ts';
export type QuestionStoreReason = 'conflict' | 'quota-exhausted' | 'store-unavailable' | 'invalid-record';
export class QuestionStoreError extends Error {
  readonly reasonCode: QuestionStoreReason;
  constructor(reasonCode: QuestionStoreReason) {
    super('QUESTION_STORE_' + reasonCode.toUpperCase().replaceAll('-', '_'));
    this.reasonCode = reasonCode;
  }
}
export const fail = (reason: QuestionStoreReason = 'invalid-record'): never => {
  throw new QuestionStoreError(reason);
};
/** Reject every linked existing component, including ancestors before creating a dedicated store. */
export async function safeComponents(path: string, allowMissing = false): Promise<void> {
  const absolute = resolve(path);
  const base = parse(absolute).root;
  let current = base;
  for (const part of absolute.slice(base.length).split(sep).filter(Boolean)) {
    current = join(current, part);
    const stat = await lstat(current).catch((error: unknown) => {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT' && allowMissing) return null;
      throw error;
    });
    if (!stat) return;
    if (stat.isSymbolicLink() || (!stat.isDirectory() && (!stat.isFile() || stat.nlink !== 1))) return fail('store-unavailable');
    if (resolve(await realpath(current)).toLowerCase() !== resolve(current).toLowerCase()) return fail('store-unavailable');
  }
}

/** Opens one bounded regular file, refusing inode/link replacement before and after the read. */
export async function readBounded(path: string, limit: number): Promise<string | null> {
  await safeComponents(dirname(path));
  const before = await lstat(path).catch((error: unknown) => {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  });
  if (!before) return null;
  if (!before.isFile() || before.isSymbolicLink() || before.nlink !== 1 || before.size > limit) return fail();
  const handle = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  try {
    const opened = await handle.stat();
    if (opened.dev !== before.dev || opened.ino !== before.ino || opened.nlink !== 1 || opened.size > limit) return fail();
    const bytes = Buffer.alloc(limit + 1);
    let length = 0;
    while (length <= limit) {
      const read = await handle.read(bytes, length, limit + 1 - length, length);
      if (!read.bytesRead) break;
      length += read.bytesRead;
    }
    if (length > limit) return fail();
    const after = await handle.stat();
    const current = await lstat(path);
    if (current.isSymbolicLink() || current.nlink !== 1 || current.dev !== opened.dev || current.ino !== opened.ino || after.size !== length || before.mtimeMs !== after.mtimeMs) return fail();
    await safeComponents(dirname(path));
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(0, length));
  } finally {
    await handle.close();
  }
}

export async function syncDirectory(path: string): Promise<void> {
  if (process.platform === 'win32') return; // Directory handles cannot be fsynced on Windows.
  const handle = await open(path, constants.O_RDONLY | constants.O_DIRECTORY);
  try {
    await handle.sync();
  } finally {
    await handle.close();
  }
}

export async function renameFile(from: string, to: string): Promise<void> {
  for (let attempt = 0; ; attempt++) {
    try {
      await rename(from, to);
      return;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if ((code !== 'EPERM' && code !== 'EBUSY') || attempt >= 5) throw error;
      await new Promise(resolveDelay => setTimeout(resolveDelay, 10 * (attempt + 1)));
    }
  }
}

/** Stages initial directories and catalog before publishing root, syncing each newly created directory's parent. */
export async function bootstrapStoreRoot(root: string, catalogContent: string): Promise<void> {
  const parent = dirname(root);
  const firstCreated = await mkdir(parent, { recursive: true, mode: 0o700 });
  await safeComponents(parent);
  const staging = join(parent, '.init-' + randomUUID());
  let cleanupStaging = true;
  try {
    await mkdir(staging, { mode: 0o700 });
    await mkdir(join(staging, 'records'), { mode: 0o700 });
    await mkdir(join(staging, 'locks'), { mode: 0o700 });
    await atomicWrite(join(staging, 'catalog.json'), catalogContent);
    await syncDirectory(join(staging, 'records'));
    await syncDirectory(join(staging, 'locks'));
    await syncDirectory(staging);
    try {
      for (let attempt = 0; ; attempt++) {
        try {
          await rename(staging, root);
          cleanupStaging = false;
          break;
        } catch (error) {
          const code = (error as NodeJS.ErrnoException).code;
          const existing = await lstat(root).catch(() => null);
          if (!existing && (code === 'EPERM' || code === 'EBUSY') && attempt < 5) {
            await new Promise(resolveDelay => setTimeout(resolveDelay, 10 * (attempt + 1)));
            continue;
          }
          throw error;
        }
      }
    } catch (error) {
      const existing = await lstat(root).catch(() => null);
      if (existing && existing.isDirectory() && !existing.isSymbolicLink()) return;
      throw error;
    }
    const stop = resolve(parent);
    await syncDirectory(stop);
    if (firstCreated) {
      const ancestor = dirname(resolve(firstCreated));
      for (let cur = dirname(stop); cur.length >= ancestor.length; cur = dirname(cur)) {
        await syncDirectory(cur);
        if (cur === ancestor || cur === dirname(cur)) break;
      }
    }
  } finally {
    if (cleanupStaging) await rm(staging, { recursive: true, force: true }).catch(() => undefined);
  }
}

export const inspectStorePath = (path: string): Promise<Stats | null> =>
  lstat(path).catch((error: unknown) => {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  });

export async function restoreEmptyLayout(root: string, emptyCatalog: () => Promise<boolean>): Promise<void> {
  const recordsDir = join(root, 'records'),
    locksDir = join(root, 'locks'),
    catalogPath = join(root, 'catalog.json');
  // Temporary-directory cleanup can prune empty directories but leave the catalog.
  // Only rebuild an unused layout. Never recreate a missing session or discard a staged write.
  if (!(await inspectStorePath(recordsDir)) || !(await inspectStorePath(locksDir))) {
    if (!(await inspectStorePath(catalogPath)) || !(await emptyCatalog())) return fail('store-unavailable');
    for await (const entry of await opendir(root)) {
      if (entry.name === 'catalog.json') continue;
      if (!entry.isDirectory() || !['records', 'locks'].includes(entry.name)) return fail('store-unavailable');
      const path = join(root, entry.name);
      await safeComponents(path);
      for await (const _entry of await opendir(path)) return fail('store-unavailable');
    }
    for (const path of [recordsDir, locksDir]) {
      await safeComponents(root);
      if (!(await inspectStorePath(path))) await mkdir(path);
    }
    await syncDirectory(root);
  }
}
