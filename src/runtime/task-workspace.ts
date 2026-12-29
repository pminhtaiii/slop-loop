/** Bind each authorized repair start to a single private worktree. Replay is observation only. */
import { indexTask } from './task-discovery.ts';
import { directRef } from './task-refs.ts';
import { lstatSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Project, ProjectOptions } from './project-library.ts';
import type { ProjectSnapshot } from './project-snapshot.ts';
import { createBaseline, indexBaseline } from './task-git.ts';
import { beginSetup, digest, ensure, loadSetup, taskLocation, directoryId, type TaskLocation, type IntegrationStart, type Setup } from './task-state.ts';
import { changedFiles, populate } from './task-files.ts';
import { readGit, readRegular } from './project-source.ts';
import { admitRepository, vacantTask, worktreeIdentity } from './task-admission.ts';

export interface TaskSummary {
  readonly status: 'isolated';
  readonly taskId: string;
  readonly changedFiles: number;
  readonly diverged: boolean;
}

export async function reconcile(location: TaskLocation, common: string, setup: Setup, changes: number): Promise<void> {
  const { taskId, workspace, folder } = location;
  const { intent, plan } = setup;
  ensure((await directoryId(folder, true)) === intent.folderId && (await directoryId(workspace, true)) === intent.workspaceId);
  const adminId = await worktreeIdentity(common, workspace, intent.commit);
  const ref = 'refs/studio/' + taskId + '/baseline';
  ensure((await directRef(common, ref)) === intent.commit);
  const raw = await readGit(workspace, ['cat-file', 'commit', intent.commit]);
  ensure(plan.objects.get(intent.commit)?.data.equals(raw));
  const ready = JSON.stringify({ taskId, adminId, binding: intent.binding, commit: intent.commit });
  const path = join(folder, 'ready.json');
  if (lstatSync(path, { throwIfNoEntry: false })) {
    ensure((await readRegular(folder, 'ready.json'))?.toString() === ready);
    return;
  }
  // No terminal receipt. Prove a unique complete effect or preserve everything on hold.
  ensure(changes === 0);
  const entries = new Map(plan.entries);
  for (const row of (await readGit(workspace, ['ls-files', '--stage', '-z'])).toString().split('\0')) {
    if (!row) continue;
    const [mode, path] = row.split('\t');
    ensure(path && entries.get(path) === mode && entries.delete(path));
  }
  ensure(!entries.size);
  await writeFile(path, ready, { flag: 'wx', mode: 0o600, flush: true });
}

export async function isolatedTask(
  project: Project,
  input: ProjectSnapshot,
  options: ProjectOptions,
  caller: string,
  key: { requestId: string } | { taskId: string },
  current: () => Promise<Project | undefined>,
  integration?: { start: IntegrationStart; create(taskId: string, commit: string): Promise<void> },
): Promise<TaskSummary> {
  ensure(options.taskSetup !== false);
  const location = await taskLocation(options.directory, project, caller, key);
  const { taskId, workspace, folder } = location;
  const fresh = 'requestId' in key && !lstatSync(folder, { throwIfNoEntry: false });
  const setup = fresh ? await beginSetup(location, project, input, integration?.start) : await loadSetup(location, project);
  if (integration) ensure(setup.intent.start && digest(setup.intent.start) === digest(integration.start) && digest(setup.intent.input) === digest(input));
  await indexTask(location);
  const { intent, plan } = setup;
  const common = await admitRepository(project);
  if (fresh) {
    await vacantTask(common, taskId, workspace);
    ensure((await current())?.head === (integration ? project.head : input.head));
    await createBaseline(project.root, workspace, taskId, plan, integration ? () => integration.create(taskId, plan.commit) : undefined);
    await worktreeIdentity(common, workspace, intent.commit);
    ensure((await directoryId(workspace, true)) === intent.workspaceId);
    await populate(workspace, input);
    await indexBaseline(workspace, plan);
  }
  if (intent.start) ensure((await directRef(common, intent.start.branch)) === intent.input.head);
  const changes = await changedFiles(workspace, intent.input);
  await reconcile(location, common, setup, changes);
  ensure(await current());
  return { taskId, status: 'isolated', changedFiles: changes, diverged: !integration && digest(input) !== (intent.start?.checkout ?? digest(intent.input)) };
}
