/** An exclusive transaction holds a kernel lock across asynchronous owner work.
 * A crashed process releases it without a timeout, PID guess or stale-lock deletion.
 * The database has no tables or rows. Keep its empty file outside the worktree. */
import { lstatSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

import { directoryId, ensure } from './task-state.ts';

export async function withTaskLock<T>(folder: string, action: () => Promise<T>, retiring = false): Promise<T> {
  const parent = dirname(folder);
  await directoryId(parent, true);
  return withWriterLock(folder + '.writer', async () => {
    if (!retiring) ensure(!lstatSync(join(folder, 'retire.intent.json'), { throwIfNoEntry: false }));
    return action();
  });
}

export async function withWriterLock<T>(path: string, action: () => Promise<T>, retries = 0): Promise<T> {
  if (!lstatSync(path, { throwIfNoEntry: false })) writeFileSync(path, '', { flag: 'wx', mode: 0o600 });
  // Opening and closing a second descriptor can drop all POSIX locks for
  // this file in the current process. Validate the name without opening it.
  const info = lstatSync(path, { throwIfNoEntry: false });
  ensure(info?.isFile() && info.nlink === 1 && info.size === 0);
  for (const suffix of ['-wal', '-shm', '-journal']) ensure(!lstatSync(path + suffix, { throwIfNoEntry: false }));
  const { DatabaseSync } = await import('node:sqlite');
  const db = new DatabaseSync(path);
  try {
    // This database is never written. A disk journal could outlive a killed writer and block retries.
    // SQLite can report contention during journal configuration as well as BEGIN.
    for (let attempt = 0; ; attempt++) {
      try {
        db.exec('PRAGMA journal_mode=MEMORY; BEGIN EXCLUSIVE');
        break;
      } catch (error) {
        // SQLITE_BUSY. Yield to the current writer, which may run in this process.
        if (attempt >= retries || !(error instanceof Error && 'errcode' in error && error.errcode === 5)) throw error;
        await delay(20);
      }
    }
    return await action();
  } finally {
    db.close();
  }
}
