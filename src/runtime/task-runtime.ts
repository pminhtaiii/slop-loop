import { proposeInvestigation } from './task-investigation.ts';
import type { PlanActivity } from './task-activity.ts';
import { exhausted } from './task-journal.ts';
import { readRegular } from './project-source.ts';
import type { TaskHost, TaskRun } from './task-host.ts';
import { readdir, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { execute } from './task-events.ts';
import { save, type TaskContext, type Progress } from './task-save.ts';
import { ensure } from './task-state.ts';
import { changedFiles } from './task-files.ts';
import { reconcile } from './task-workspace.ts';
import { admitRepository } from './task-admission.ts';

/** The exclusive admission record also survives process death. Only recovery
 * may advance an interrupted task. A duplicate start never re-enters the host. */
export async function startRun(
  input: Omit<TaskContext, 'host'>,
  bind: () => TaskHost | undefined,
  activity?: PlanActivity,
): Promise<Awaited<ReturnType<typeof proposeInvestigation>> | { status: 'denied' } | { status: 'saved'; sequence: number }> {
  const { location, setup, project } = input;
  const { intent } = setup;
  ensure((await readdir(location.folder)).every(name => ['intent.json', 'ready.json', 'work'].includes(name)));
  ensure((await changedFiles(location.workspace, intent.input)) === 0);
  await reconcile(location, await admitRepository(project), setup, 0);
  ensure(await input.current());
  const host = bind();
  if (host?.released !== true) return { status: 'denied' };
  const ctx = { ...input, host };
  const claim = JSON.stringify({ taskId: location.taskId, binding: intent.binding, pid: process.pid, verification: Boolean(host.verification) });
  await writeFile(join(location.folder, 'run.json'), claim, { flag: 'wx', mode: 0o600, flush: true });
  const run = await host.admit(location.taskId, project.id);
  // Only a definite refusal leaves the isolated task eligible for a fresh attempt.
  if (run === undefined) {
    ensure((await readRegular(location.folder, 'run.json'))?.toString() === claim);
    await unlink(join(location.folder, 'run.json'));
    return { status: 'denied' };
  }
  const baseline: Progress = { sequence: 0, commit: intent.commit, tree: intent.tree, input: intent.input };
  const progress = await save(ctx, run, baseline, 'admitted', {});
  ensure(!progress.paused && progress.budgets && !exhausted(progress.budgets));
  if (host.investigator) {
    activity?.begin(host.investigator.instruction);
    let binding: string | undefined;
    try {
      const result = await proposeInvestigation(ctx, progress);
      if (result.status === 'plan-approval') binding = result.binding;
      return result;
    } finally {
      activity?.finish(binding);
    }
  }
  return runAndVerify(ctx, run, progress, true);
}

export async function runAndVerify(ctx: TaskContext, run: TaskRun, progress: Progress, initial = false): Promise<{ status: 'saved'; sequence: number }> {
  if (ctx.host.verification) {
    report(ctx.location, { passed: 0, failed: 0, unrelated: [] });
    try {
      const result = await verifyRepair(ctx, run, progress, ctx.host.verification, initial);
      result.verification = await afterCommit(ctx, result.verification);
      return result;
    } finally {
      finishReport(ctx.location);
    }
  }
  const last = await execute(ctx, run, progress);
  return { status: 'saved', sequence: last.sequence };
}
import { afterCommit } from './task-retire.ts';
import { verifyRepair } from './task-verify.ts';
import { report, finishReport } from './task-results.ts';
