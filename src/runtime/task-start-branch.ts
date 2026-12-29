/** Only the trusted setup owner writes shared references. Never dereference or overwrite a colliding branch. */
import { readGit } from './project-source.ts';
import type { Project } from './project-library.ts';
import { admitRepository } from './task-admission.ts';
import { directRef } from './task-refs.ts';
import { ensure } from './task-state.ts';

export async function vacantBranch(project: Project, branch: string): Promise<void> {
  const common = await admitRepository(project);
  ensure(!(await directRef(common, branch)));
  const worktrees = await readGit(project.root, ['worktree', 'list', '--porcelain', '-z']);
  ensure(
    !worktrees
      .toString()
      .split('\0')
      .includes('branch ' + branch),
  );
  const keys = (await readGit(project.root, ['config', '--local', '--name-only', '--no-includes', '-z', '--list'])).toString().split('\0');
  ensure(!keys.some(key => key.toLowerCase().startsWith('branch.' + branch.slice('refs/heads/'.length) + '.')));
}

interface SourceRefs {
  readonly branch: string;
  readonly head: string;
  readonly main: string | undefined;
}
export async function createIntegration(project: Project, source: SourceRefs, taskId: string, commit: string, baseline: string): Promise<void> {
  // Git checks both observed sources and creates both destinations in one reference transaction.
  ensure(/^refs\/heads\/[^\s\0]+$/u.test(source.branch));
  const commands = ['verify ' + source.branch + ' ' + source.head];
  if (source.branch !== 'refs/heads/main') commands.push('verify refs/heads/main ' + (source.main ?? '0'.repeat(commit.length)));
  commands.push('create refs/heads/studio/' + taskId + ' ' + commit, 'create refs/studio/' + taskId + '/baseline ' + baseline);
  await readGit(project.root, ['update-ref', '--no-deref', '--stdin'], commands.join('\n') + '\n');
}
