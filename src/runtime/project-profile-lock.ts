import { mkdir, rmdir } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';

/** Atomic directory creation arbitrates writers across Studio processes.
 * Never steal a slow writer's lock. Readers still see complete files via rename.
 */
export async function withProfileLock<T>(file: string, update: () => Promise<T>): Promise<T> {
  const lock = file + '.lock';
  for (let attempt = 0; attempt < 100; attempt++) {
    const acquired = await mkdir(lock, { mode: 0o700 }).then(
      () => true,
      (error: NodeJS.ErrnoException) => {
        if (error.code !== 'EEXIST') throw error;
        return false;
      },
    );
    if (acquired) {
      try {
        return await update();
      } finally {
        await rmdir(lock);
      }
    }
    await delay(20);
  }
  throw Error('PICKER_BUSY');
}
