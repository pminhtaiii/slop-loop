/** Private write-ahead buffer. A stage acknowledgement never advances the checkpoint.
 * Under the task lock retain a marker through replacement and until the save receipt exists.
 * Interruption leaves the last durable delta available for inspection and prevents replay.
 */
import { syncDirectory } from './task-durable.ts';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { rename, unlink, writeFile } from 'node:fs/promises';
import { readRegular } from './project-source.ts';
import { directoryId, ensure } from './task-state.ts';
import type { Delta } from './task-host.ts';
import type { TaskContext, Progress } from './task-save.ts';

export async function buffer(ctx: TaskContext, progress: Progress, delta: Delta, operationId?: string): Promise<string> {
  const { folder, taskId } = ctx.location;
  const { binding, workspaceId, folderId } = ctx.setup.intent;
  ensure((await directoryId(folder, true)) === folderId && (await ctx.current()) && ctx.host.released === true);
  const exclusive = { flag: 'wx', flush: true, mode: 0o600 };
  const id = operationId ?? randomUUID();
  const marker = JSON.stringify({ taskId, workspaceId, binding, id, sequence: progress.sequence, parent: progress.commit });
  if (!operationId) await writeFile(join(folder, 'pending.claim'), marker, exclusive);
  else ensure((await readRegular(folder, 'pending.claim'))?.toString() === marker);
  const file = join(folder, 'pending.next');
  await writeFile(file, JSON.stringify({ id, delta }), exclusive);
  await rename(file, join(folder, 'pending.json'));
  await syncDirectory(folder);
  return id;
}

export async function savedBuffer(folder: string): Promise<void> {
  await unlink(join(folder, 'pending.json'));
  await unlink(join(folder, 'pending.claim'));
  await syncDirectory(folder);
}
