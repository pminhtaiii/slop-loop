/** Immutable task records are published under the exclusive task lock. */
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { lstatSync } from 'node:fs';
import { open, rename, rm, writeFile } from 'node:fs/promises';
import { readRegular } from './project-source.ts';
import { ensure, digest } from './task-state.ts';
import { isObj, only } from './workspace-ui-repair-request.ts';

export async function publishRecord(folder: string, name: string, bytes: string): Promise<void> {
  const tmp = join(folder, '.' + randomUUID());
  const destination = join(folder, name);
  try {
    await writeFile(tmp, bytes, { flag: 'wx', flush: true, mode: 0o600 });
    ensure(!lstatSync(destination, { throwIfNoEntry: false }));
    await rename(tmp, destination);
    if (process.platform !== 'win32') {
      const dir = await open(folder, 'r');
      try {
        await dir.sync();
      } finally {
        await dir.close();
      }
    }
  } finally {
    await rm(tmp, { force: true });
  }
}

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
