import { open } from 'node:fs/promises';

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
