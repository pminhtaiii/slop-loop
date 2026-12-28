/** Target validation and compare-and-swap belong to the trusted host. */
import { checkEntries } from './task-delivery-tree.ts';
import { readGit, readRegular } from './project-source.ts';
import { directRef } from './task-refs.ts';
import { admitRepository } from './task-admission.ts';
import { ensure } from './task-state.ts';
import type { TaskContext } from './task-save.ts';
import type { Baseline } from './task-git.ts';

export async function target(ctx: TaskContext, expected: string, plan?: Baseline): Promise<void> {
  const { project, setup, location } = ctx;
  const { start } = setup.intent;
  ensure(start);
  const common = await admitRepository(project);
  const branch = start.branch;
  const records = (await readGit(project.root, ['worktree', 'list', '--porcelain', '-z'])).toString().split('\0');
  ensure(!records.includes('branch ' + branch));
  const names = (await readGit(project.root, ['config', '--local', '--name-only', '--no-includes', '-z', '--list'])).toString().split('\0');
  ensure(!names.some(name => name.toLowerCase().startsWith('branch.' + branch.slice('refs/heads/'.length) + '.')));
  await readRegular(common, 'logs/' + branch, 4 * 1024 * 1024);
  if (plan) await checkEntries(project.root, plan.commit, plan);
  if (plan) ensure(plan.objects.get(plan.commit)?.data.equals(await readGit(project.root, ['cat-file', 'commit', plan.commit])));
  ensure((await ctx.current())?.identity === project.identity && (await directRef(common, branch)) === expected);
  ensure((await directRef(common, 'refs/studio/' + location.taskId + '/baseline')) === setup.intent.commit);
}
