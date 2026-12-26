/** A retirement intent binds removable entries by identity and content. On retry only
 * actual children of the admitted roots are candidates, never journal-supplied paths.
 */
import { createHash } from 'node:crypto';
import { lstatSync } from 'node:fs';
import { readdir, rmdir, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { readRegular } from './project-source.ts';
import { digest, directoryId, ensure } from './task-state.ts';
import { exists } from './task-cleanup.ts';

interface Entry {
  readonly path: string;
  readonly root: string;
  readonly relative: string;
  readonly directory: boolean;
  readonly fingerprint: string;
}

async function describe(path: string, root: string, relative: string): Promise<Entry> {
  const info = lstatSync(path, { bigint: true });
  if (info.isDirectory()) return { path, root, relative, directory: true, fingerprint: digest([path, await directoryId(path)]) };
  ensure(info.isFile() && info.ino !== 0n);
  const bytes = await readRegular(root, relative, 8 * 1024 * 1024);
  ensure(bytes);
  const hash = createHash('sha256').update(bytes).digest('hex');
  return { path, root, relative, directory: false, fingerprint: digest([path, String(info.dev), String(info.ino), String(info.birthtimeNs), String(info.mode), hash]) };
}

export async function inventory(workspace: string, common: string, admin: string): Promise<Entry[]> {
  const result: Entry[] = [];
  let budget = 20100;
  const parent = join(common, 'worktrees');
  if (exists(parent)) await directoryId(parent);
  for (const root of [workspace, join(parent, admin)]) {
    if (!exists(root)) continue;
    await directoryId(root);
    const queue = [''];
    for (const dir of queue) {
      const current = join(root, dir);
      ensure(lstatSync(current).isDirectory());
      result.push(await describe(current, root, dir));
      for (const entry of await readdir(current, { withFileTypes: true })) {
        ensure(--budget >= 0);
        const name = dir ? dir + '/' + entry.name : entry.name;
        if (entry.isDirectory()) queue.push(name);
        else result.push(await describe(join(root, name), root, name));
      }
    }
  }
  return result;
}

export async function finishRemoval(workspace: string, common: string, admin: string, recorded: readonly string[]): Promise<void> {
  const expected = new Set(recorded);
  const remaining = await inventory(workspace, common, admin);
  for (const entry of remaining) ensure(expected.delete(entry.fingerprint));
  for (const entry of remaining.reverse()) {
    // Check again immediately before removal. The private task lock excludes
    // Studio writers but does not lock the filesystem against other processes.
    ensure((await describe(entry.path, entry.root, entry.relative)).fingerprint === entry.fingerprint);
    if (entry.directory) await rmdir(entry.path);
    else await unlink(entry.path);
  }
}
