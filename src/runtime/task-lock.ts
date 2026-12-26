/** An exclusive transaction holds a kernel lock across asynchronous owner work.
 * A crashed process releases it without a timeout, PID guess or stale-lock deletion.
 * The database has no tables or rows. Keep its empty file outside the worktree. */
import { lstatSync } from 'node:fs';
import { dirname, basename } from 'node:path';
import { writeFile } from 'node:fs/promises';
import { readRegular } from './project-source.ts';
import { directoryId, ensure } from './task-state.ts';

export async function withTaskLock<T>(folder: string, action: () => Promise<T>): Promise<T> {
  const parent = dirname(folder);
  await directoryId(parent, true);
  const path = folder + '.writer';
  if (!lstatSync(path, { throwIfNoEntry: false })) await writeFile(path, '', { flag: 'wx', mode: 0o600 });
  ensure((await readRegular(parent, basename(path)))?.length === 0);
  for (const suffix of ['-wal', '-shm', '-journal']) ensure(!lstatSync(path + suffix, { throwIfNoEntry: false }));
  const { DatabaseSync } = await import('node:sqlite');
  const db = new DatabaseSync(path);
  try {
    db.exec('BEGIN EXCLUSIVE');
    return await action();
  } finally {
    db.close();
  }
}
