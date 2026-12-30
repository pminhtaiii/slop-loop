import { handover, acknowledgeIntegration } from './task-parallel-journal.ts';
/** Merge only submitted paths. The isolated runner sees prospective bytes before
 * any parent checkpoint, branch or developer file can be changed. */
import { writeFile, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import type { Assignment } from '../agents/investigator/proposal.ts';
import type { TaskContext, Progress } from './task-save.ts';
import type { TaskEvents, TaskRun, Delta, AssignmentOwnership } from './task-host.ts';
import type { Schedule, ParallelPolicy } from './task-parallel-host.ts';
import { submit, type Checkout } from './task-assignment-worktree.ts';
import { savedFiles } from './project-snapshot.ts';
import { readGit } from './project-source.ts';
import { publishRecord } from './task-durable.ts';
import { baseline } from './task-git.ts';
import { readHistory } from './task-history.ts';
import { candidate } from './task-delta.ts';
import { ensure, digest } from './task-state.ts';
import { check, inputsFor } from './task-evidence.ts';
import type { CheckPolicy } from './task-verify-host.ts';
import { Conflict } from './task-parallel-conflict.ts';
import { CheckHold } from './task-runner.ts';

interface Handoff {
  readonly base: Progress;
  readonly tip: Progress;
  readonly assignment: Assignment;
  readonly lease: Checkout;
  readonly ownership: AssignmentOwnership;
  readonly delta: Delta;
  readonly plan: Schedule;
  readonly checks: CheckPolicy;
  readonly expected: ReturnType<NonNullable<ParallelPolicy['outstanding']>>;
  readonly events: TaskEvents;
  readonly run: TaskRun;
  ready(): boolean;
}
async function combine(ctx: TaskContext, { base, tip, delta, lease }: Handoff): Promise<Delta | undefined> {
  const original = savedFiles(base.input),
    current = savedFiles(tip.input);
  const result = { ...delta };
  for (const [path, edit] of Object.entries(delta)) {
    const before = original[path],
      now = current[path];
    ensure(edit !== before && edit !== now);
    if (before === now) continue;
    if (typeof before !== 'string' || typeof now !== 'string' || edit === null) return;
    // Use ordinary host files for compatibility with Git versions before --object-id.
    const files: string[] = [];
    try {
      for (const text of [now, before, edit]) {
        const file = join(ctx.location.folder, lease.name + '.merge-' + files.length);
        await writeFile(file, text, { flag: 'wx', mode: 0o600 });
        files.push(file);
      }
      const bytes = await readGit(ctx.project.root, ['merge-file', '-p', '--', ...files]).catch((error: unknown) => {
        if (
          error instanceof Error &&
          'code' in error &&
          typeof error.code === 'number' &&
          error.code > 0 &&
          error.code <= 127 &&
          'stdout' in error &&
          Buffer.isBuffer(error.stdout) &&
          error.stdout.includes('<<<<<<< ')
        )
          return undefined;
        throw error;
      });
      if (!bytes) return;
      result[path] = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
      ensure(result[path] !== now);
    } finally {
      for (const file of files) await unlink(file);
    }
  }
  return Object.freeze(result);
}
export async function integrate(ctx: TaskContext, h: Handoff): Promise<Progress> {
  const { base, tip, assignment, lease, ownership, delta, plan, checks, expected, events, run, ready } = h;
  const { folder } = ctx.location;
  const host = ctx.host.verification;
  ensure(host && ready() && lease.registration.id === assignment.id && lease.registration.revision === plan.revision && lease.registration.base === base.commit);
  ensure(run.authorize('batch', delta) && Object.keys(delta).every(path => ownership.paths.includes(path)));
  const record = await submit(ctx, base, lease, ownership.paths, delta, ownership.revision);
  const fence = (point: 'submitted' | 'verified' | 'checkpointed' | 'integrated') => ensure(ready() && ctx.host.assignment?.parallel?.permitTransition?.(point) !== false);
  fence('submitted');
  async function report(reason: 'overlap' | 'combined-failure', observed: unknown): Promise<never> {
    await record.verify();
    ensure(ready() && run.authorize('batch', delta));
    const tests = checks.checks.map(r => r.selection);
    const details = { reason, id: assignment.id, base: base.commit, previous: tip.commit, submission: record.receipt, expected: expected ?? 'passing', observed, tests, revision: plan.revision };
    const evidence = digest(details);
    await publishRecord(folder, lease.name + '.conflict.json', JSON.stringify({ details, evidence }));
    throw new Conflict({ reason, priorSubmission: delta, tests, evidence }, record.verify);
  }
  const merged = await combine(ctx, h);
  if (!merged) return report('overlap', 'Conflicting changes on the verified tip');
  const input = candidate(tip.input, ownership.paths, merged);
  const proposal = baseline(input, record.receipt, tip.commit);
  const progress = { ...tip, commit: proposal.commit, tree: proposal.treeId, input };
  ensure(progress.tree !== tip.tree);
  const inputs = inputsFor(ctx, progress, run.state());
  const recipes = checks.checks.filter(recipe => assignment.checks.includes(recipe.recipe) || recipe.mandatory || recipe === checks.checks[0]);
  const handoff = { previous: tip.commit, submission: record.receipt, tree: proposal.treeId, delta: digest(merged), recipes, expected };
  await publishRecord(folder, lease.name + '.checking.json', JSON.stringify(handoff));
  const evidence = [];
  for (const recipe of recipes) {
    ensure(ready());
    const observed = await check(ctx, host, checks, progress, inputs, 'candidate', recipe, digest(handoff));
    evidence.push(observed);
    await publishRecord(folder, lease.name + '.observed-' + evidence.length + '.json', JSON.stringify(observed));
    const allowed =
      recipe === checks.checks[0] &&
      expected &&
      expected.passing.length > 0 &&
      expected.failure.test === checks.target &&
      plan.reproduced.failed.some(f => digest(f) === digest(expected.failure)) &&
      digest(observed.failed) === digest([expected.failure]);
    if (!observed.passed.length || (observed.failed.length && !allowed) || (recipe === checks.checks[0] && expected && !expected.passing.every(test => observed.passed.includes(test)))) {
      // A failed first prerequisite has no combined change to reconcile.
      if (tip.tree === ctx.setup.intent.tree) throw new CheckHold('checks-failed');
      return report('combined-failure', observed);
    }
  }
  await record.verify();
  ensure(ready() && digest(checks) === digest(host.policy) && run.authorize('batch', delta));
  const proof = { handoff, evidence: digest(evidence) };
  await publishRecord(folder, lease.name + '.verified.json', JSON.stringify(proof));
  await handover(folder, lease.name, tip.sequence + 1, merged);
  fence('verified');
  await events.batch(merged);
  fence('checkpointed');
  const next = (await readHistory(ctx)).progress;
  ensure(next.sequence === tip.sequence + 1 && next.tree === proposal.treeId && !next.paused);
  await acknowledgeIntegration(folder, lease.name, digest(proof), next);
  fence('integrated');
  return next;
}
