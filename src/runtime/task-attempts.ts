/** Keep every validated check even when a later comparison holds the repair. */
import { createHash } from 'node:crypto';
import type { Evidence } from './task-evidence.ts';
import type { CheckPolicy, Recipe, Inputs } from './task-verify-host.ts';
import type { TaskLocation } from './task-state.ts';
import { digest, ensure } from './task-state.ts';
import { publishRecord } from './task-decision.ts';
import { readRegular } from './project-source.ts';

function receipt(bytes: string | Buffer): string {
  return createHash('sha256').update(bytes).digest('hex');
}

export async function retainCheck(location: TaskLocation, sequence: number, inputs: Inputs, policy: CheckPolicy, recipe: Recipe, result: Evidence): Promise<string> {
  const bytes = JSON.stringify({ taskId: location.taskId, sequence, tree: inputs.tree, inputs: digest(inputs), policy: digest(policy), recipe, result });
  const id = receipt(bytes);
  await publishRecord(location.folder, id + '.check.json', bytes);
  return id;
}

export async function verifyChecks(folder: string, records: readonly unknown[]): Promise<void> {
  ensure(records.length <= 33);
  for (const entry of records) {
    // The reproduction and older proposals carry inline evidence in their binding.
    if (typeof entry !== 'string') continue;
    ensure(/^[0-9a-f]{64}$/u.test(entry));
    const bytes = await readRegular(folder, entry + '.check.json', 4 * 1024 * 1024);
    ensure(bytes && receipt(bytes) === entry);
  }
}
