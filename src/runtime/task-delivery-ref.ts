/** Target validation and compare-and-swap belong to the trusted host. */
import { checkEntries } from './task-delivery-tree.ts';
import { readGit, readRegular } from './project-source.ts';
import { directRef } from './task-refs.ts';
import { admitRepository } from './task-admission.ts';
import { ensure } from './task-state.ts';
import type { TaskContext } from './task-save.ts';
import type { Baseline } from './task-git.ts';
import { readLocalDelivery } from './task-delivery-receipt.ts';
import { digest } from './task-state.ts';
import { lstatSync } from 'node:fs';
import { dirname, join } from 'node:path';

export async function target(ctx: TaskContext, expected: string, plan?: Baseline): Promise<void> {
  const { project, setup, location } = ctx;
  const { start } = setup.intent;
  ensure(start);
  if (start.previous) {
    const folder = join(dirname(location.folder), start.previous);
    const prior = await readLocalDelivery({ owner: location.owner, folder, workspace: join(folder, 'work'), taskId: start.previous }, project);
    ensure(prior && prior.binding === start.observed && prior.commit === setup.intent.input.head && prior.branch === start.branch);
    ensure(location.taskId === digest([location.owner, continuationKey(prior.binding)]));
  }
  const common = await availableTarget(project, start.branch, expected);
  if (plan) await checkEntries(project.root, plan.commit, plan);
  if (plan) ensure(plan.objects.get(plan.commit)?.data.equals(await readGit(project.root, ['cat-file', 'commit', plan.commit])));
  ensure((await ctx.current())?.identity === project.identity && (await directRef(common, start.branch)) === expected);
  ensure((await directRef(common, 'refs/studio/' + location.taskId + '/baseline')) === setup.intent.commit);
}

export function continuationKey(binding: string): string {
  return digest(['continuation', binding]);
}

export async function availableTarget(project: TaskContext['project'], branch: string, expected: string): Promise<string> {
  const common = await admitRepository(project);
  const records = (await readGit(project.root, ['worktree', 'list', '--porcelain', '-z'])).toString().split('\0');
  ensure(!records.includes('branch ' + branch));
  const names = (await readGit(project.root, ['config', '--local', '--name-only', '--no-includes', '-z', '--list'])).toString().split('\0');
  ensure(!names.some(name => name.toLowerCase().startsWith('branch.' + branch.slice('refs/heads/'.length) + '.')));
  const log = 'logs/' + branch;
  if (lstatSync(join(common, log), { throwIfNoEntry: false })) ensure(await readRegular(common, log, 4 * 1024 * 1024));
  ensure((await directRef(common, branch)) === expected);
  return common;
}
