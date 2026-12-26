import { publishRecord } from './task-durable.ts';
/** Immutable task records are published under the exclusive task lock. */
import { join } from 'node:path';
import { lstatSync } from 'node:fs';
import { readRegular } from './project-source.ts';
import { ensure, digest } from './task-state.ts';
import { isObj, only } from './workspace-ui-repair-request.ts';

interface Decision {
  readonly decision: 'approve' | 'reject';
  readonly binding: string;
  readonly owner: string;
}

export async function readDecision(folder: string, owner: string): Promise<Decision | undefined> {
  if (!lstatSync(join(folder, 'decision.claim'), { throwIfNoEntry: false }) && !lstatSync(join(folder, 'decision.json'), { throwIfNoEntry: false })) return;
  const bytes = await readRegular(folder, 'decision.json');
  ensure(bytes);
  const value: unknown = JSON.parse(bytes.toString());
  ensure(isObj(value) && only(value, ['decision', 'binding', 'owner']) && value.owner === owner && typeof value.binding === 'string' && (value.decision === 'approve' || value.decision === 'reject'));
  ensure(JSON.stringify(value) === bytes.toString() && (await readRegular(folder, 'decision.claim', 64))?.toString() === digest(value));
  return { binding: value.binding, decision: value.decision, owner };
}

/** An interrupted claim can only be completed by resubmitting that exact decision.
 * The claim itself never grants permission, even when it matches. */
export async function interruptedDecision(folder: string, owner: string, binding: string): Promise<Decision['decision'] | undefined> {
  if (lstatSync(join(folder, 'decision.json'), { throwIfNoEntry: false })) return;
  const claim = (await readRegular(folder, 'decision.claim', 64))?.toString();
  if (!claim) return;
  for (const decision of ['approve', 'reject'] as const) {
    if (claim === digest({ decision, binding, owner })) return decision;
  }
  throw Error('TASK_HELD');
}

export async function recordDecision(folder: string, owner: string, requested: { decision: 'approve' | 'reject'; binding: string }): Promise<void> {
  const value = { decision: requested.decision, binding: requested.binding, owner };
  const interrupted = await interruptedDecision(folder, owner, value.binding);
  if (interrupted) ensure(interrupted === requested.decision);
  else await publishRecord(folder, 'decision.claim', digest(value));
  await publishRecord(folder, 'decision.json', JSON.stringify(value));
}
