/** Each numbered intent claims one operation. A receipt acknowledges its exact commit and state. */
import { syncDirectory } from './task-durable.ts';
import { IsolatedChecks } from './task-runner.ts';
import { directRef } from './task-refs.ts';
import { workflow, paused, checkBudgets } from './task-journal.ts';
import { randomUUID } from 'node:crypto';
import { lstatSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Project } from './project-library.ts';
import type { ProjectSnapshot } from './project-snapshot.ts';
import type { Workflow, Boundary, Delta, TaskHost, TaskRun } from './task-host.ts';
import { ensure, digest, directoryId, type TaskLocation, type Setup } from './task-state.ts';
import { baseline, writeObjects } from './task-git.ts';
import { readGit, readRegular } from './project-source.ts';
import { changedFiles } from './task-files.ts';
import { reconcile } from './task-workspace.ts';
import { admitRepository } from './task-admission.ts';
import { candidate, applyDelta } from './task-delta.ts';
import type { PlanActivity } from './task-activity.ts';
export interface TaskContext {
  readonly activity?: PlanActivity;
  readonly location: TaskLocation;
  readonly setup: Setup;
  readonly project: Project;
  readonly host: TaskHost;
  current(): Promise<Project | undefined>;
}
export interface Progress {
  readonly sequence: number;
  readonly paused?: boolean;
  readonly budgets?: Workflow['budgets'];
  readonly commit: string;
  readonly tree: string;
  readonly input: ProjectSnapshot;
}
export async function save(ctx: TaskContext, run: TaskRun, previous: Progress, event: Boundary, delta: Delta, operationId: string = randomUUID()): Promise<Progress> {
  const { location, setup, project } = ctx;
  const { workspace, folder, taskId } = location;
  const scope = [...run.scope];
  const edits = Object.freeze({ ...delta });
  const input = candidate(previous.input, scope, edits);
  ensure(ctx.host.released === true);
  const state = workflow(run.state());
  checkBudgets(previous.budgets, state.budgets);
  const sequence = previous.sequence + 1;
  const plan = baseline(input, operationId, previous.commit);
  const commit = plan.treeId === previous.tree ? previous.commit : plan.commit;
  const ref = 'refs/studio/' + taskId + '/checkpoint';
  const expected = previous.sequence ? previous.commit : '0'.repeat(commit.length);
  const record = {
    sequence,
    operationId,
    taskId,
    binding: setup.intent.binding,
    workspaceId: setup.intent.workspaceId,
    event,
    state,
    scope,
    delta: edits,
    parent: previous.commit,
    expected,
    ref,
    tree: plan.treeId,
    commit,
  };
  const common = await admitRepository(project);
  ensure(await readRegular(folder, 'ready.json'));
  await reconcile(location, common, setup, 0);
  const taskDir = join(common, 'refs', 'studio', taskId);
  if (lstatSync(taskDir, { throwIfNoEntry: false })) await directoryId(taskDir);
  const logDir = join(common, 'logs', 'refs', 'studio', taskId);
  if (lstatSync(logDir, { throwIfNoEntry: false })) {
    await directoryId(logDir);
    if (lstatSync(join(logDir, 'checkpoint'), { throwIfNoEntry: false })) ensure(await readRegular(logDir, 'checkpoint', 8 * 1024 * 1024));
  }
  ensure((await directRef(common, ref)) === (previous.sequence ? previous.commit : undefined));
  ensure((await changedFiles(workspace, previous.input)) === 0 && (await ctx.current()));
  ensure(ctx.host.released === true && run.authorize(event, edits) === true && digest(state) === digest(run.state()));
  const options = { flag: 'wx', mode: 0o600, flush: true };
  // A transition can reuse the previous Git tree. Preserve its sequence independently
  // so losing its intent and receipt cannot resurrect an earlier permission.
  await writeFile(join(folder, sequence + '.claim'), digest(record), options);
  await writeFile(join(folder, sequence + '.intent.json'), JSON.stringify(record), options);
  await syncDirectory(folder);
  await applyDelta(workspace, previous.input, edits);
  ensure((await changedFiles(workspace, input)) === 0);
  if (commit !== previous.commit) await writeObjects(project.root, plan);
  await readGit(project.root, ['update-ref', '--no-deref', ref, commit, expected]);
  // Only a new isolated handoff has proof that the first candidate check has not started.
  if (event === 'handoff' && ctx.host.verification instanceof IsolatedChecks) {
    await writeFile(join(folder, sequence + '.checks-ready'), operationId, options);
  }
  await writeFile(join(folder, sequence + '.saved.json'), JSON.stringify({ ...record, receipt: digest(record) }), options);
  await syncDirectory(folder);
  return { sequence, commit, tree: plan.treeId, input, budgets: state.budgets, paused: paused(state) };
}
