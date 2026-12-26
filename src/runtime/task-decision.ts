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
export async function interruptedApproval(folder: string, owner: string, binding: string): Promise<boolean> {
  return !lstatSync(join(folder, 'decision.json'), { throwIfNoEntry: false }) && (await readRegular(folder, 'decision.claim', 64))?.toString() === digest({ decision: 'approve', binding, owner });
}

export async function recordDecision(folder: string, owner: string, requested: { decision: 'approve' | 'reject'; binding: string }): Promise<void> {
  const value = { ...requested, owner };
  if (requested.decision !== 'approve' || !(await interruptedApproval(folder, owner, requested.binding))) await publishRecord(folder, 'decision.claim', digest(value));
  await publishRecord(folder, 'decision.json', JSON.stringify(value));
}
