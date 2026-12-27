/** Bind baseline reproduction to its first admitted checkpoint. A resumed repair can reuse it, never silently rerun it. */
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { digest, ensure } from './task-state.ts';
import { readRegular } from './project-source.ts';
import { isObj } from './workspace-ui-repair-request.ts';
import { check, inputsFor, validateEvidence, type Evidence } from './task-evidence.ts';
import type { TaskContext, Progress } from './task-save.ts';
import type { CheckPolicy, VerificationHost } from './task-verify-host.ts';
import { workflow } from './task-journal.ts';
import { readHistory, type History } from './task-history.ts';

async function record(folder: string, file: string) {
  const bytes = await readRegular(folder, file, 64 * 1024 * 1024);
  ensure(bytes);
  const value: unknown = JSON.parse(bytes.toString());
  ensure(isObj(value));
  return value;
}

export async function reproduce(
  ctx: TaskContext,
  host: VerificationHost,
  policy: CheckPolicy,
  progress: Progress,
  initial: boolean,
  inspected?: History,
): Promise<{ result: Evidence; retries: number }> {
  const { folder } = ctx.location;
  const first = policy.checks[0];
  ensure(first);
  const admission = await record(folder, '1.saved.json');
  const base = { sequence: 1, tree: ctx.setup.intent.tree, commit: ctx.setup.intent.commit, input: ctx.setup.intent.input };
  const inputs = inputsFor(ctx, base, workflow(admission.state));
  const identity = digest([inputs, base.commit, policy, 'reproduce', first]);
  if (initial) {
    ensure(progress.sequence === 1);
    const result = await check(ctx, host, policy, base, inputs, 'reproduce', first);
    if (!result.failed.some(f => f.test === policy.target)) throw new Error('PREREQUISITE_SCOPE');
    await writeFile(join(folder, 'reproduction.json'), JSON.stringify({ result, receipt: digest(result) }), { flag: 'wx', mode: 0o600, flush: true });
    return { result, retries: 0 };
  }
  // Thread recovery may have proven a final changed checkpoint whose receipt is not yet durable.
  const current = inspected ?? (await readHistory(ctx));
  ensure(current.event !== 'retry' && current.event !== 'verification' && current.progress.sequence === progress.sequence);
  const saved = await record(folder, 'reproduction.json');
  ensure(isObj(saved.result) && saved.receipt === digest(saved.result));
  const result = validateEvidence(saved.result, 'reproduce', identity);
  ensure(result.failed.some(f => f.test === policy.target) && host.released === true && ctx.host.released === true && host.permitted(inputs, 'reproduce', identity) === true);
  let retries = 0;
  // The validated final event above cannot be a retry.
  for (let i = 2; i < progress.sequence; i++) {
    if ((await record(folder, i + '.saved.json')).event === 'retry') retries++;
  }
  return { result, retries };
}
