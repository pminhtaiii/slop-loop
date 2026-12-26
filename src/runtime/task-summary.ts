/** The cleanup intent persists across Git worktree removal. No stored absolute
 * path is used as authority. Retain the outcome independently of task files. */
import { id as evidenceId } from './task-evidence.ts';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { writeFile, rename, unlink } from 'node:fs/promises';
import { isObj, only } from './workspace-ui-repair-request.ts';
import { readRegular } from './project-source.ts';
import { ensure, digest } from './task-state.ts';
import { validDelivery, type Delivery } from './task-delivery.ts';
import { exists, type Refs } from './task-cleanup.ts';

export interface Retirement {
  readonly revision: string;
  readonly inventory?: readonly string[];
  readonly admin: string;
  readonly managed: boolean;
  readonly refs: Refs;
  readonly delivery: Delivery | null;
  readonly verification: { commit: string; passed: number; failed: number; unrelated: readonly string[] } | null;
}
function oid(value: unknown): value is string {
  return typeof value === 'string' && /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/u.test(value);
}
function count(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}
function valid(value: unknown): value is Retirement {
  if (!isObj(value) || !only(value, ['revision', 'admin', 'managed', 'refs', 'delivery', 'verification', 'inventory'])) return false;
  if (value.inventory !== undefined && (!Array.isArray(value.inventory) || value.inventory.length > 20102 || !value.inventory.every(oid))) return false;
  const { revision, admin, managed, refs, delivery, verification } = value;
  if (!oid(revision) || revision.length !== 64 || typeof admin !== 'string' || !/^work\d*$/u.test(admin) || typeof managed !== 'boolean') return false;
  if (!isObj(refs) || !only(refs, ['baseline', 'checkpoint', 'feature']) || !oid(refs.baseline) || !Object.values(refs).every(oid)) return false;
  if (verification === null) return !refs.feature && delivery === null;
  return (
    isObj(verification) &&
    only(verification, ['commit', 'passed', 'failed', 'unrelated']) &&
    oid(refs.checkpoint) &&
    oid(refs.feature) &&
    refs.feature === verification.commit &&
    count(verification.passed) &&
    count(verification.failed) &&
    Array.isArray(verification.unrelated) &&
    verification.unrelated.length === verification.failed &&
    verification.unrelated.every(evidenceId) &&
    (delivery === null || (managed && validDelivery(delivery)))
  );
}
// The exclusive task lock serializes publishers. Only complete flushed records become visible.
export async function publishRecord(folder: string, name: string, bytes: string): Promise<void> {
  const target = join(folder, name);
  const tmp = join(folder, name + '.' + randomUUID());
  try {
    await writeFile(tmp, bytes, { flag: 'wx', mode: 0o600, flush: true });
    ensure(!exists(target));
    await rename(tmp, target);
  } finally {
    if (exists(tmp)) await unlink(tmp);
  }
}
export async function journal(folder: string, key: string, plan: Retirement): Promise<void> {
  ensure(valid(plan));
  await publishRecord(folder, 'retire.intent.json', JSON.stringify({ plan, receipt: digest([key, plan]) }));
}
export async function pending(folder: string, key: string): Promise<Retirement | undefined> {
  if (!exists(join(folder, 'retire.intent.json'))) return;
  const value: unknown = JSON.parse((await readRegular(folder, 'retire.intent.json', 32 * 1024 * 1024))?.toString() ?? 'null');
  ensure(isObj(value) && valid(value.plan) && digest([key, value.plan]) === value.receipt);
  return value.plan;
}
export async function summary(folder: string, key: string, taskId: string, plan: Retirement, complete = false): Promise<Record<string, unknown> | undefined> {
  const result = { status: 'retired', taskId, outcome: plan.delivery ? 'delivered' : 'discarded', ...plan.delivery, ...plan.verification };
  const bytes = JSON.stringify({ summary: result, receipt: digest([key, plan, result]) });
  if (exists(join(folder, 'retired.json'))) ensure((await readRegular(folder, 'retired.json', 32 * 1024 * 1024))?.toString() === bytes);
  else if (complete) await publishRecord(folder, 'retired.json', bytes);
  else return;
  return result;
}
