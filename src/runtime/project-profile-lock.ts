import { withWriterLock } from './task-lock.ts';

/** Use the same process-lifetime lock for profile and setup writes. A legacy lock directory still blocks access. */
export async function withProfileLock<T>(file: string, update: () => Promise<T>): Promise<T> {
  return withWriterLock(file + '.lock', update, 100);
}
