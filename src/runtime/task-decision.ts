/** A missing decision file after its exclusive claim can never reopen a proposal. */
import { join } from 'node:path';
import { lstatSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { readRegular } from './project-source.ts';
import { ensure, digest } from './task-state.ts';
import { isObj, only } from './workspace-ui-repair-request.ts';

export async function readDecision(folder: string, owner: string): Promise<{ binding: string; decision: 'approve' | 'reject'; owner: string } | undefined> {
  if (!lstatSync(join(folder, 'decision.claim'), { throwIfNoEntry: false }) && !lstatSync(join(folder, 'decision.json'), { throwIfNoEntry: false })) return;
  const bytes = await readRegular(folder, 'decision.json');
  ensure(bytes);
  const value: unknown = JSON.parse(bytes.toString());
  ensure(isObj(value) && only(value, ['decision', 'binding', 'owner']) && value.owner === owner && typeof value.binding === 'string' && (value.decision === 'approve' || value.decision === 'reject'));
  ensure(JSON.stringify(value) === bytes.toString() && (await readRegular(folder, 'decision.claim', 64))?.toString() === digest(value));
  return { binding: value.binding, decision: value.decision, owner };
}

export async function recordDecision(folder: string, owner: string, requested: { decision: 'approve' | 'reject'; binding: string }): Promise<void> {
  const value = { ...requested, owner };
  const exclusive = { flag: 'wx', flush: true, mode: 0o600 };
  await writeFile(join(folder, 'decision.claim'), digest(value), exclusive);
  await writeFile(join(folder, 'decision.json'), JSON.stringify(value), exclusive);
}
