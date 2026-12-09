/**
 * Strict UC-03 v0.2 per-task owner lock over the selected DurableStore. Entry point:
 * `withStrictTaskLock`. It uses only the store's non-waiting `withLock` and never the generic
 * age-based reaper. A task lock is reclaimed only when it names another, definitely absent process.
 * Scope: cooperating callers of the same selected store. This gives no protection against arbitrary
 * filesystem tampering, other stores or already-issued capabilities.
 */
import { createHash } from 'node:crypto';
import { lstat, readFile, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import type { DurableStore } from '../store.ts';

/** Finite acquisition budget and poll interval, matching the store's bounded retry defaults. */
const TASK_LOCK_WAIT_MS = 1_000;
const TASK_LOCK_DELAY_MS = 20;

/** Exact facts of a task lock file seen naming a definitely absent owner. */
interface DeadOwnerFacts {
  readonly text: string;
  readonly dev: number;
  readonly ino: number;
}

function isBusy(error: unknown, resource: string): boolean {
  return error instanceof Error && error.message.startsWith(`Resource ${resource} is busy / already locked`);
}

/** True only when the probe definitely reports no such process. Permission or other errors prove nothing. */
function processAbsent(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return false;
  } catch (error: unknown) {
    return (error as NodeJS.ErrnoException).code === 'ESRCH';
  }
}

/**
 * Reads the lock as one regular, singly linked file. Returns its facts only if it is a JSON object
 * with a non-empty token and a positive safe-integer PID of another process that is definitely absent.
 */
async function readDeadOwner(path: string): Promise<DeadOwnerFacts | null> {
  // Absence and unreadable metadata alike establish nothing about the owner.
  const before = await lstat(path).catch(() => null);
  if (!before || !before.isFile() || before.nlink !== 1) return null;
  const text = await readFile(path, 'utf8').catch(() => null);
  const after = await lstat(path).catch(() => null);
  if (text === null || !after || !after.isFile() || after.nlink !== 1 || after.dev !== before.dev || after.ino !== before.ino) return null;
  let record: unknown;
  try {
    record = JSON.parse(text);
  } catch {
    return null;
  }
  if (typeof record !== 'object' || record === null || Array.isArray(record)) return null;
  const { pid, token } = record as { readonly pid?: unknown; readonly token?: unknown };
  if (typeof pid !== 'number' || !Number.isSafeInteger(pid) || pid <= 0 || pid === process.pid) return null;
  if (typeof token !== 'string' || token.length === 0 || !processAbsent(pid)) return null;
  return { text, dev: after.dev, ino: after.ino };
}

/**
 * Under the exclusive recovery guard, unlinks the task lock once if it is still exactly the validated
 * dead-owner file. An existing guard is never taken over, whatever its age or owner: recovery then
 * waits within the caller's budget. An orphaned guard therefore blocks recovery (explicit limitation).
 */
async function reapUnderGuard(store: DurableStore, path: string, guard: string, facts: DeadOwnerFacts): Promise<'reaped' | 'changed' | 'guard-busy'> {
  try {
    return await store.withLock(guard, async () => {
      const current = await readDeadOwner(path);
      if (!current || current.text !== facts.text || current.dev !== facts.dev || current.ino !== facts.ino) return 'changed';
      await unlink(path);
      return 'reaped';
    });
  } catch (error: unknown) {
    if (isBusy(error, guard)) return 'guard-busy';
    throw error;
  }
}

/**
 * Runs `operation` at most once under the task's owner lock (`uc03v02-<taskId>`). Live, malformed,
 * tokenless, linked or unidentifiable locks are never reclaimed, whatever their age. Contention waits
 * one finite budget and then propagates the store's original busy error, so callers restart from a
 * fresh read. A busy-looking error thrown by a started operation propagates and is never retried.
 * Reclaiming a dead owner's file lock releases no accounting, fencing or effect authority.
 */
export async function withStrictTaskLock<T>(store: DurableStore, taskId: string, operation: () => Promise<T>): Promise<T> {
  const resource = `uc03v02-${taskId}`;
  const path = join(store.lockDir, `${resource}.lock`);
  const guard = `uc03v02-reap-${createHash('sha256').update(resource).digest('hex')}`;
  let started = false;
  const run = (): Promise<T> => {
    started = true;
    return operation();
  };
  const deadline = Date.now() + TASK_LOCK_WAIT_MS;
  // Facts validated outside the guard; the guard re-reads and must find exactly these before unlinking.
  let candidate: DeadOwnerFacts | null = null;
  for (;;) {
    try {
      return await store.withLock(resource, run);
    } catch (error: unknown) {
      if (started || !isBusy(error, resource) || Date.now() >= deadline) throw error;
    }
    candidate ??= await readDeadOwner(path);
    if (candidate) {
      const result = await reapUnderGuard(store, path, guard, candidate);
      if (result !== 'guard-busy') candidate = null;
      if (result === 'reaped') continue;
    }
    await delay(TASK_LOCK_DELAY_MS);
  }
}
