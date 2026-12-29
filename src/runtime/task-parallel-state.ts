/** Scoped to the active host and task. The stop endpoint can fence generation
 * while that same writer holds the task lock. Drain any shared effect before
 * acknowledging the fence, then persist it under the writer's lock. */
import { randomUUID } from 'node:crypto';
import { publishRecord } from './task-durable.ts';
import { ensure } from './task-state.ts';

const sessions = new Map<string, { token: string; stop: () => Promise<void> }>();
export function activeRepair(folder: string): string | undefined {
  return sessions.get(folder)?.token;
}
export async function stopRepair(folder: string, token: unknown): Promise<boolean> {
  const session = sessions.get(folder);
  if (!session || session.token !== token) return false;
  sessions.delete(folder);
  await session.stop();
  return true;
}
export function offerStop(folder: string, close: () => void, serial: (work: () => Promise<void>) => Promise<void>): () => void {
  ensure(!sessions.has(folder));
  const token = randomUUID();
  sessions.set(folder, {
    token,
    stop() {
      close();
      return serial(() => publishRecord(folder, 'schedule-stopped.json', JSON.stringify({ token })));
    },
  });
  return () => {
    sessions.delete(folder);
  };
}
