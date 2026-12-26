import { randomUUID } from 'node:crypto';
import { lstatSync } from 'node:fs';
import { open, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { ensure } from './task-state.ts';

/** Persist directory entries as well as file contents on systems that support it.
 * Node cannot open Windows directories for fsync. There we retain file flushes
 * and process-restart recovery without claiming power-loss durability. */
export async function syncDirectory(folder: string): Promise<void> {
  if (process.platform === 'win32') return;
  const handle = await open(folder, 'r');
  try {
    await handle.sync();
  } finally {
    await handle.close();
  }
}

/** Call under the exclusive task lock. Publish only a complete flushed record. */
export async function publishRecord(folder: string, name: string, bytes: string): Promise<void> {
  const temp = join(folder, '.' + randomUUID());
  const destination = join(folder, name);
  try {
    await writeFile(temp, bytes, { flag: 'wx', flush: true, mode: 0o600 });
    ensure(!lstatSync(destination, { throwIfNoEntry: false }));
    await rename(temp, destination);
    await syncDirectory(folder);
  } finally {
    await rm(temp, { force: true });
  }
}
