/** Compare an owner-selected, already existing single-parent commit under the task lock.
 * This is review evidence only. Nothing here creates a Git object, moves a ref or grants approval. */
import { readGit, readRegular } from './project-source.ts';
import { publishRecord } from './task-durable.ts';
import { verifyChecks } from './task-attempts.ts';
import { checkedPolicy, inputsFor } from './task-evidence.ts';
import { readHistory, type History } from './task-history.ts';
import { reviewBinding } from './task-review.ts';
import type { TaskContext } from './task-save.ts';
import { digest, ensure } from './task-state.ts';
import type { ReviewCandidate } from './task-review-host.ts';

interface Equivalence {
  readonly reviewed: string;
  readonly target: string;
  readonly start: string;
  readonly tree: string;
}

function objectId(value: unknown, length: number): value is string {
  return typeof value === 'string' && value.length === length && /^[a-f0-9]+$/u.test(value);
}

async function commitHeaders(root: string, revision: string) {
  // Use the object ID and type returned by Git itself. Never peel an annotated tag.
  const raw = await readGit(root, ['cat-file', '--batch'], revision + '\n');
  const end = raw.indexOf('\n\n');
  ensure(end > 0);
  const [header, tree, ...headers] = raw.toString('latin1', 0, end).split('\n');
  ensure(header?.startsWith(revision + ' commit ') && tree && tree.startsWith('tree '));
  return { tree: tree.slice(5), parents: headers.filter(line => line.startsWith('parent ')).map(line => line.slice(7)) };
}

async function compare(root: string, candidate: ReviewCandidate, target: string): Promise<Equivalence> {
  ensure(objectId(target, candidate.revision.length) && target !== candidate.revision);
  const result = await commitHeaders(root, target);
  const [parent] = result.parents;
  ensure(result.tree === candidate.checkedTree && result.parents.length === 1 && objectId(parent, target.length));
  const start = await commitHeaders(root, parent);
  ensure(start.tree === candidate.tree);
  return { reviewed: candidate.revision, target, start: start.tree, tree: result.tree };
}

export async function squashEvidence(ctx: TaskContext, history: History, details: Parameters<typeof reviewBinding>[2], assessmentBinding: string): Promise<Equivalence | undefined> {
  const { folder } = ctx.location;
  function select(live: History) {
    const { candidate, policy, binding } = reviewBinding(ctx, live, details);
    const verification = ctx.host.verification;
    ensure(binding === assessmentBinding && policy.squash?.checks === 'tree' && policy.squash.evidence === 'tree');
    ensure(ctx.host.released && verification?.released && digest(checkedPolicy(verification)) === digest(details.policy));
    const inputs = inputsFor(ctx, live.progress, live.state);
    for (const recipe of details.policy.checks) {
      const identity = digest([inputs, candidate.revision, details.policy, 'candidate', recipe]);
      ensure(verification.permitted(structuredClone(inputs), 'candidate', identity) === true);
      if (details.comparisons?.includes(recipe.recipe)) {
        const comparison = digest([inputs, candidate.revision, details.policy, 'compare', recipe]);
        ensure(verification.permitted(structuredClone(inputs), 'compare', comparison) === true);
      }
    }
    const target = ctx.host.review?.proposedSquash?.(structuredClone(candidate));
    ensure(objectId(target, candidate.revision.length));
    return { candidate, target };
  }
  const { candidate, target } = select(history);
  const proof = await compare(ctx.project.root, candidate, target);
  const name = 'equivalence-' + assessmentBinding + '.json';
  const record = JSON.stringify({ assessmentBinding, ...proof });
  const previous = await readRegular(folder, name);
  if (previous && previous.toString() !== record) return;
  await verifyChecks(folder, details.evidence);
  const current = await readHistory(ctx);
  ensure((await ctx.current()) && select(current).target === target);
  if (!previous) await publishRecord(folder, name, record);
  ensure((await ctx.current()) && select(current).target === target);
  return proof;
}
