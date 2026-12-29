/** Resolve an explicit source without fetching or modifying the developer index. */
import type { Project } from './project-library.ts';
import { readGit, unborn } from './project-source.ts';
import { committedSnapshot, snapshot, type ProjectSnapshot } from './project-snapshot.ts';
import { admitRepository } from './task-admission.ts';
import { directRef } from './task-refs.ts';
import { digest, ensure } from './task-state.ts';
import { baseline } from './task-git.ts';

export type Source = 'main' | 'current' | 'working';
type Resolution =
  | { readonly status: 'choose' | 'missing-main'; readonly choices: readonly Source[] }
  | {
      readonly status: 'resolved';
      readonly source: Source;
      readonly commit: string;
      readonly branch: string;
      readonly head: string;
      readonly main: string | undefined;
      readonly observed: string;
      readonly checkout: string;
      readonly input: ProjectSnapshot;
    };
export async function inspectSource(project: Project, choice: Source | 'unspecified'): Promise<Resolution> {
  const resolve = await surveySource(project, choice === 'working');
  return resolve(choice);
}

export async function surveySource(project: Project, strict = false): Promise<(choice: Source | 'unspecified') => Promise<Resolution>> {
  const { root, head } = project;
  ensure(!unborn(head));
  const common = await admitRepository(project);
  const branch = (await readGit(root, ['symbolic-ref', '--no-recurse', 'HEAD'])).toString().trim();
  ensure(branch.startsWith('refs/heads/') && (await directRef(common, branch)) === head);
  const main = await directRef(common, 'refs/heads/main');
  const capture = await snapshot(project, strict, 'survey');
  ensure(capture);
  const { input: work, stamp } = capture;
  const dirty =
    [work.staged, work.working, work.untracked].some(layer => Object.keys(layer).length) ||
    digest(work.modes?.base) !== digest(work.modes?.staged) ||
    digest(work.modes?.staged) !== digest(work.modes?.working) ||
    capture.hasExcludedStaging ||
    capture.hasUntracked;
  return async choice => {
    if (choice === 'working') ensure(!capture.hasExcludedStaging && capture.hasPython);
    if (!main && (choice === 'main' || choice === 'unspecified')) return { status: 'missing-main' as const, choices: ['current', 'working'] };
    if (choice === 'unspecified' && dirty) return { status: 'choose' as const, choices: ['main', 'working'] };
    const source = choice === 'unspecified' ? 'main' : choice;
    const commit = source === 'main' ? main : head;
    ensure(commit);
    const base = await committedSnapshot(project, commit);
    const tree = (await readGit(root, ['rev-parse', '--verify', commit + '^{tree}'])).toString().trim();
    ensure(baseline(base, '').treeId === tree);
    if (source === 'working') ensure(digest(work.base) === digest(base.base) && digest(work.modes?.base) === digest(base.modes?.base));
    return {
      status: 'resolved' as const,
      source,
      commit,
      branch,
      head,
      main,
      checkout: digest(work),
      input: source === 'working' ? work : base,
      observed: digest([project.identity, branch, head, main, stamp, tree]),
    };
  };
}
