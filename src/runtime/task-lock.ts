/** An exclusive transaction holds a kernel lock across asynchronous owner work.
 * A crashed process releases it without a timeout, PID guess or stale-lock deletion.
 * The database has no tables or rows. Keep its empty file outside the worktree. */
import { lstatSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { writeFile } from 'node:fs/promises';

import { directoryId, ensure } from './task-state.ts';

export async function withTaskLock<T>(folder: string, action: () => Promise<T>, retiring = false): Promise<T> {
  const parent = dirname(folder);
  await directoryId(parent, true);
  const path = folder + '.writer';
  if (!lstatSync(path, { throwIfNoEntry: false })) await writeFile(path, '', { flag: 'wx', mode: 0o600 });
  // Opening and closing a second descriptor can drop all POSIX locks for
  // this file in the current process. Validate the name without opening it.
  const info = lstatSync(path, { throwIfNoEntry: false });
  ensure(info?.isFile() && info.nlink === 1 && info.size === 0);
  for (const suffix of ['-wal', '-shm', '-journal']) ensure(!lstatSync(path + suffix, { throwIfNoEntry: false }));
  const { DatabaseSync } = await import('node:sqlite');
  const db = new DatabaseSync(path);
  try {
    db.exec('BEGIN EXCLUSIVE');
    if (!retiring) ensure(!lstatSync(join(folder, 'retire.intent.json'), { throwIfNoEntry: false }));
    return await action();
  } finally {
    db.close();
  }
}
