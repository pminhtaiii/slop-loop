/** Only a proven content conflict or a validated failing check can authorize a repair. */
import { readdir } from 'node:fs/promises';
import { readRegular } from './project-source.ts';
import { isObj } from './workspace-ui-repair-request.ts';
import type { TaskContext } from './task-save.ts';
import { publishRecord } from './task-durable.ts';
import { digest, ensure } from './task-state.ts';
import type { Delta } from './task-host.ts';

export interface Correction {
  readonly reason: 'overlap' | 'combined-failure';
  readonly priorSubmission: Delta;
  readonly tests: readonly string[];
  readonly evidence: string;
}
export class Conflict extends Error {
  readonly correction: Correction;
  readonly verify: () => Promise<void>;
  constructor(correction: Correction, verify: () => Promise<void>) {
    super(correction.reason);
    this.correction = correction;
    this.verify = verify;
  }
}
export async function repairCount(ctx: TaskContext): Promise<number> {
  const { folder, taskId } = ctx.location;
  const records = (await readdir(folder)).filter(name => name.startsWith('parallel-round-'));
  ensure(records.length <= 3);
  for (let round = 1; round <= records.length; round++) {
    const bytes = await readRegular(folder, 'parallel-round-' + round + '.json');
    ensure(bytes);
    const value: unknown = JSON.parse(bytes.toString());
    ensure(isObj(value) && isObj(value.claim) && value.claim.taskId === taskId && value.claim.round === round && value.receipt === digest(value.claim));
  }
  return records.length;
}
export async function reserveRepair(ctx: TaskContext, correction: Correction, revision: string): Promise<void> {
  const round = 1 + (await repairCount(ctx));
  ensure(round <= Math.min(3, ctx.host.correction?.limit ?? 3));
  const claim = { round, taskId: ctx.location.taskId, revision, evidence: correction.evidence };
  await publishRecord(ctx.location.folder, 'parallel-round-' + round + '.json', JSON.stringify({ claim, receipt: digest(claim) }));
}
