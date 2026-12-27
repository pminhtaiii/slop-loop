/** Each numbered task-private record claims a single assignment before the coder may run. */
import { readdir } from 'node:fs/promises';
import { readRegular } from './project-source.ts';
import { digest, ensure } from './task-state.ts';
import { publishRecord } from './task-durable.ts';
import { isObj } from './workspace-ui-repair-request.ts';
import type { RepairAssignment } from './task-review-assignment.ts';
import type { TaskContext } from './task-save.ts';
import type { History } from './task-history.ts';

export interface Rounds {
  readonly used: number;
  readonly sequences: readonly number[];
  readonly limit: number;
  readonly previous?: { binding: string; sequence: number; actions: number; excluded: number };
}
export async function rounds(ctx: TaskContext, h: History): Promise<Rounds> {
  const { folder, taskId } = ctx.location;
  const requested = ctx.host.correction?.limit;
  let limit = requested === undefined ? 3 : requested;
  ensure(Number.isSafeInteger(limit) && limit >= 0);
  limit = Math.min(limit, 3);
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
    previous = { binding, sequence, actions: actions.length, excluded: excluded.length };
  }
  return { used: names.length, sequences, limit, ...(previous ? { previous } : {}) };
}

export async function claimRound(ctx: TaskContext, h: History, budget: Rounds, assignment: RepairAssignment): Promise<void> {
  ensure(budget.used < budget.limit && budget.previous?.binding !== assignment.binding);
  const round = budget.used + 1;
  const record = {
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
  await publishRecord(ctx.location.folder, 'repair-round-' + round + '.json', JSON.stringify({ record, receipt: digest(record) }));
}
