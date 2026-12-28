/** Prove equivalence of the two ordered deltas without touching either checkout's index. */
import { candidate } from './task-delta.ts';
import { baseline, type Baseline } from './task-git.ts';
import { readGit } from './project-source.ts';
import { committedSnapshot, savedFiles } from './project-snapshot.ts';
import { ensure } from './task-state.ts';
import type { TaskContext } from './task-save.ts';
import type { deliveryEvidence } from './task-commit.ts';

type Evidence = Awaited<ReturnType<typeof deliveryEvidence>>;
interface Trees {
  readonly plan: Baseline;
  readonly inherited: string;
  readonly diff: string;
}
async function changes(root: string, before: string, after: string) {
  const bytes = await readGit(root, ['diff', '--text', '--no-ext-diff', '--no-textconv', '--no-renames', '--no-color', '--src-prefix=a/', '--dst-prefix=b/', before, after, '--']);
  return bytes.toString();
}

export async function reconstruct(ctx: TaskContext, evidence: Evidence): Promise<Trees> {
  const { project, setup } = ctx;
  const { input, start, tree } = setup.intent;
  const { inputs, verified, history } = evidence;
  ensure(start);
  // Resolve the original commit independently. The index and developer files may have moved.
  const selected = await committedSnapshot(project, input.head);
  const source = baseline(selected, '');
  ensure((await readGit(project.root, ['rev-parse', '--verify', input.head + '^{tree}'])).toString().trim() === source.treeId);
  const captured = start.source === 'working' ? { ...input, base: selected.base } : selected;
  ensure(baseline(captured, '').treeId === tree && verified.parent === setup.intent.commit);
  const combined = candidate(captured, history.scope, inputs.delta);
  const plan = baseline(combined, verified.review.binding, input.head, true);
  ensure(plan.treeId === verified.tree && plan.treeId === inputs.tree && plan.treeId === history.progress.tree);
  // Compare Git's actual checked objects, including executable bits, against the rebuilt entries.
  await checkEntries(project.root, verified.commit, plan);
  ensure(Object.keys(savedFiles(combined)).length === plan.entries.size);
  const inherited = await changes(project.root, source.treeId, tree);
  const diff = await changes(project.root, tree, verified.tree);
  ensure(diff && (source.treeId === tree || inherited));
  return { plan, inherited, diff };
}

export async function checkEntries(root: string, commit: string, plan: Baseline): Promise<void> {
  const remaining = new Map(plan.entries);
  for (const entry of (await readGit(root, ['ls-tree', '-rz', commit])).toString().split('\0')) {
    if (!entry) continue;
    const [row, path] = entry.split('\t');
    ensure(row && path && remaining.get(path) === row.replace(' blob ', ' ') + ' 0' && remaining.delete(path));
  }
  ensure(!remaining.size);
}
