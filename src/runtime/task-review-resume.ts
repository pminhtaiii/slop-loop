/** Recover review only. Browsing a saved checkpoint cannot reserve, dispatch or commit. */
import { readHistory } from './task-history.ts';
import { pendingStart, savedReview, reviewProgress } from './task-review-journal.ts';
import { reviewBinding } from './task-review.ts';
import { propose, type Review } from './task-commit.ts';
import { verifyChecks } from './task-attempts.ts';
import { checkedPolicy, inputsFor } from './task-evidence.ts';
import { exhausted } from './task-journal.ts';
import { digest, ensure } from './task-state.ts';
import type { TaskContext } from './task-save.ts';
import type { ReviewRole } from './task-review-host.ts';

interface Paused {
  status: 'review-paused';
  completed: ReviewRole[];
  binding: string;
}
export async function pendingReview(ctx: TaskContext, requested?: string): Promise<Paused | (Review & { status: string })> {
  const history = await readHistory(ctx);
  const { folder } = ctx.location;
  const { sequence } = history.progress;
  const host = ctx.host.verification;
  ensure(host?.released && !exhausted(history.state.budgets) && history.state.budgets.every(b => !b.reserved));
  const staged = await pendingStart(folder, sequence, history.operationId);
  if (staged) {
    const { details, report } = staged;
    ensure(digest(checkedPolicy(host)) === digest(details.policy));
    await verifyChecks(folder, details.evidence);
    const binding = digest([reviewBinding(ctx, history, details).binding, report, 'prepare']);
    if (requested === undefined) return { status: 'review-paused', completed: [], binding };
    ensure(requested === binding);
    return propose(ctx, host, inputsFor(ctx, history.progress, history.state), details, report);
  }
  const saved = await savedReview(folder, sequence);
  const { details, report } = saved;
  ensure(digest(checkedPolicy(host)) === digest(details.policy) && reviewBinding(ctx, history, details).binding === saved.binding);
  await verifyChecks(folder, details.evidence);
  const { results, revision } = await reviewProgress(folder, sequence, saved, ctx.host.review);
  if (requested === undefined) return { status: 'review-paused', completed: results.map(r => r.report.role), binding: revision };
  ensure(requested === revision);
  return propose(ctx, host, inputsFor(ctx, history.progress, history.state), details, report, revision);
}
