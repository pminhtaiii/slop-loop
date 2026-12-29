/** Each numbered task-private record claims a single assignment before the coder may run. */
import { readdir, rename } from 'node:fs/promises';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import type { Delta, Workflow } from './task-host.ts';
import { readRegular } from './project-source.ts';
import { digest, ensure } from './task-state.ts';
import { publishRecord, syncDirectory } from './task-durable.ts';
import { isObj } from './workspace-ui-repair-request.ts';
import type { RepairAssignment } from './task-review-assignment.ts';
import type { TaskContext } from './task-save.ts';
import type { History } from './task-history.ts';
import { repairCount } from './task-parallel-conflict.ts';

export interface Rounds {
  readonly used: number;
  readonly sequences: readonly number[];
  readonly limit: number;
  readonly previous?: { binding: string; sequence: number; actions: number; excluded: number; operation?: string };
}
export async function rounds(ctx: TaskContext, h: History): Promise<Rounds> {
  const { folder, taskId } = ctx.location;
  const requested = ctx.host.correction?.limit;
  let limit = requested === undefined ? 3 : requested;
  ensure(Number.isSafeInteger(limit) && limit >= 0);
  limit = Math.max(0, Math.min(limit, 3) - (await repairCount(ctx)));
  const names = (await readdir(folder)).filter(name => name.startsWith('repair-round-'));
  ensure(names.length <= 3);
  const sequences: number[] = [];
  let previous: Rounds['previous'];
  for (let i = 1; i <= names.length; i++) {
    const bytes = await readRegular(folder, 'repair-round-' + i + '.json', 128 * 1024);
    ensure(bytes);
    const claim: unknown = JSON.parse(bytes.toString());
    ensure(isObj(claim) && isObj(claim.record) && claim.receipt === digest(claim.record));
    const record = claim.record;
    const { sequence, binding, actions, excluded } = record;
    ensure(record.taskId === taskId && record.start === ctx.setup.intent.binding && record.round === i);
    ensure(typeof record.limit === 'number' && Number.isSafeInteger(record.limit) && record.limit >= i && record.limit <= 3);
    ensure(typeof sequence === 'number' && Number.isSafeInteger(sequence) && sequence > (previous?.sequence ?? 0) && sequence <= h.progress.sequence);
    ensure(typeof binding === 'string' && Array.isArray(actions) && actions.length && Array.isArray(excluded));
    limit = Math.min(limit, record.limit);
    sequences.push(sequence);
    const operation = record.nonce === undefined ? undefined : digest(record);
    previous = { binding, sequence, actions: actions.length, excluded: excluded.length, ...(operation ? { operation } : {}) };
  }
  return { used: names.length, sequences, limit, ...(previous ? { previous } : {}) };
}

export async function claimRound(ctx: TaskContext, h: History, budget: Rounds, assignment: RepairAssignment): Promise<string> {
  ensure(budget.used < budget.limit && budget.previous?.binding !== assignment.binding);
  const round = budget.used + 1;
  const record = {
    nonce: randomUUID(),
    taskId: ctx.location.taskId,
    start: ctx.setup.intent.binding,
    round,
    limit: budget.limit,
    sequence: h.progress.sequence,
    binding: assignment.binding,
    revision: assignment.revision,
    actions: assignment.actions.map(a => a.sources),
    excluded: assignment.excluded,
  };
  const operation = digest(record);
  await publishRecord(ctx.location.folder, operation + '.coder-ready', operation);
  await publishRecord(ctx.location.folder, 'repair-round-' + round + '.json', JSON.stringify({ record, receipt: operation }));
  return operation;
}

// A missing marker is never proof of non-dispatch. Old claims and ambiguous effects stay held.
type CorrectionProgress = { status: 'ready' } | { status: 'saved'; delta: Delta; state: string };
export async function correctionProgress(folder: string, operation: string): Promise<CorrectionProgress | undefined> {
  const ready = await readRegular(folder, operation + '.coder-ready', 64);
  const started = await readRegular(folder, operation + '.coder-started', 64);
  const result = await readRegular(folder, operation + '.coder-result', 8 * 1024 * 1024);
  if (ready && !started && !result && ready.toString() === operation) return { status: 'ready' as const };
  if (ready || started?.toString() !== operation || !result) return;
  const value: unknown = JSON.parse(result.toString());
  ensure(isObj(value) && isObj(value.delta) && typeof value.state === 'string' && value.seal === digest([operation, value.state, value.delta]));
  ensure(Object.values(value.delta).every(text => typeof text === 'string'));
  return { status: 'saved' as const, delta: value.delta as Delta, state: value.state };
}

export async function beginCorrection(folder: string, operation: string, revalidate: () => Promise<boolean>): Promise<void> {
  await rename(join(folder, operation + '.coder-ready'), join(folder, operation + '.coder-started'));
  await syncDirectory(folder);
  try {
    ensure(await revalidate());
  } catch (error) {
    // The caller has not entered the coder yet. Never restore this marker once turn() begins.
    await rename(join(folder, operation + '.coder-started'), join(folder, operation + '.coder-ready'));
    await syncDirectory(folder);
    throw error;
  }
}

export async function retainCorrection(folder: string, operation: string, current: Workflow, delta: Delta): Promise<void> {
  const state = digest(current);
  await publishRecord(folder, operation + '.coder-result', JSON.stringify({ state, delta, seal: digest([operation, state, delta]) }));
}
