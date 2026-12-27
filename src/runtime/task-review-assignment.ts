import type { TaskState } from '../contracts/foundation/uc03.ts';
import { reviewFindingsAreSafe } from '../foundation/review-findings.ts';
/** Consolidate only structurally identical actions. A different diagnosis on the same line stays distinct. */
import type { Review } from './task-commit.ts';
import type { RoleReport, ReviewRole } from './task-review-host.ts';
import type { RepairPlan } from './task-pipeline.ts';
import type { TaskContext } from './task-save.ts';
import type { History } from './task-history.ts';
import { digest, ensure } from './task-state.ts';

type Finding = RoleReport['findings'][number];
interface Reference {
  readonly role: ReviewRole;
  readonly id: string;
  readonly evidenceRef: string;
}
interface Action {
  readonly finding: Pick<Finding, 'file' | 'line' | 'side' | 'message' | 'severity'>;
  readonly sources: Reference[];
}
export interface RepairAssignment {
  readonly reviewFindings: NonNullable<TaskState['reviewFindings']>;
  readonly taskId: string;
  readonly projectId: string;
  readonly revision: string;
  readonly binding: string;
  readonly scope: readonly string[];
  readonly actions: readonly Action[];
  readonly excluded: readonly (Reference & { reason: 'advisory' })[];
}
export interface CorrectionOwner {
  readonly limit?: number;
  /** Resolve current permission on each use. A disputed error can prevent dispatch but cannot grant a pass. */
  permitted(assignment: RepairAssignment): boolean;
  /** Side-effect-free plan lookup. Provider dispatch only starts after the host durably claims the round. */
  admit(assignment: RepairAssignment): Promise<RepairPlan | undefined>;
}

export function group(ctx: TaskContext, h: History, review: Review): RepairAssignment {
  const reports = review.assessment?.reports;
  ensure(reports?.length === 2 && reports[0]?.role === 'standards' && reports[1]?.role === 'spec');
  const actions = new Map<string, Action>();
  const excluded: RepairAssignment['excluded'][number][] = [];
  for (const { role, findings } of reports) {
    for (const { file, line, side, severity, message, id, evidenceRef } of findings) {
      const source = { role, id, evidenceRef };
      if (severity !== 'error') {
        excluded.push({ ...source, reason: 'advisory' });
        continue;
      }
      const finding = { file, line, side, severity, message };
      const key = digest(finding);
      const action: Action = actions.get(key) ?? { finding, sources: [] };
      action.sources.push(source);
      actions.set(key, action);
    }
  }
  ensure(actions.size);
  const reviewFindings = {
    source: 'reviewer-output',
    isUntrustedModelOutput: true,
    reviewId: review.binding,
    findings: [...actions.values()].map(action => action.finding),
    truncated: false,
  } as const;
  ensure(reviewFindingsAreSafe(reviewFindings));
  return { reviewFindings, taskId: ctx.location.taskId, projectId: ctx.project.id, revision: h.progress.commit, binding: review.binding, scope: h.scope, actions: [...actions.values()], excluded };
}
