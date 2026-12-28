/** Server-selected review authority for a checked task. No paths or grants arrive from the browser. */
import type { BugTask, ProviderUsage, ModelPortV02, ProviderAdmissionContextV02, ProviderAdmissionTrustedContextV02, ReviewFinding } from '../contracts/foundation/uc03.ts';
import type { ReviewAuthorityV1, ReviewProfileV1 } from '../contracts/review.ts';
import type { PriorTurn } from './task-review-continuity.ts';
import type { TaskIdentity } from './task-instruction.ts';
import type { CheckPolicy } from './task-verify-host.ts';

export type ReviewRole = 'standards' | 'spec';

export interface ReviewCandidate extends TaskIdentity {
  readonly baseRevisionDigest: string;
  readonly checkedTree: string;
  readonly revision: string;
  readonly operationId: string;
  readonly sequence: number;
  readonly scope: readonly string[];
  readonly checks: CheckPolicy;
  readonly receipts: readonly string[];
  readonly comparisons?: readonly { recipe: string; receipt: string }[];
  readonly baseline: string;
}

export interface ReviewPolicy {
  readonly task: BugTask;
  readonly profile: ReviewProfileV1;
  readonly authority: ReviewAuthorityV1;
  readonly runId: string;
  readonly paths: readonly string[];
  readonly readMs: number;
  /** Original check and evidence applicability, pinned before review. Uncertainty prevents reuse. */
  readonly squash?: { readonly checks: 'tree' | 'revision'; readonly evidence: 'tree' | 'history' };
}

export interface TaskReviewHost {
  /** Read-only proof for an interrupted admission. A dispatched or ambiguous request must never qualify. */
  reserved?(input: { candidate: ReviewCandidate; role: ReviewRole; contextDigest: string; operation: string }): string | undefined;
  readonly model: ModelPortV02;
  /** Lookup only. Bind the same role's saved context before dispatch. Keep the full diff available to that session within the approved limits. */
  restoreSession?(
    turn: PriorTurn & { readonly role: ReviewRole; readonly candidate: ReviewCandidate; readonly fullDiff: string },
  ): { readonly role: ReviewRole; readonly requestId: string; readonly contextDigest: string; readonly model: ModelPortV02; current(): boolean } | undefined;
  /** Scheduling preference only. Each role keeps its own evidence and outcome. */
  readonly firstRole?: ReviewRole;
  /** Look up a pre-existing external revision. Missing identity holds the comparison. */
  proposedSquash?(candidate: ReviewCandidate): string | undefined;
  /** Lookup only. Return the original requirements and the current approved evidence limits. */
  policy(candidate: ReviewCandidate): ReviewPolicy | undefined;
  /** Recheck the complete binding and current grants before every dispatch and result. */
  permitted(candidate: ReviewCandidate, policy: ReviewPolicy): boolean;
  /** The host reserves provider usage for this exact context. ModelPortV02 owns settlement, including failures.
   * Return undefined only for a definite refusal without a reservation. An uncertain admission must throw. */
  admit(input: {
    readonly reservedRequestId?: string;
    readonly candidate: ReviewCandidate;
    readonly role: ReviewRole;
    readonly contextDigest: string;
    readonly operation: string;
    readonly previousUsage: readonly ProviderUsage[];
  }): Promise<{ readonly context: ProviderAdmissionContextV02; readonly trustedContext: ProviderAdmissionTrustedContextV02 } | undefined>;
}

export interface RoleReport {
  readonly dispositions?: readonly { readonly role: ReviewRole; readonly id: string; readonly resolution: 'resolved' | 'open'; readonly revision: string; readonly evidenceRef: string }[];
  readonly role: ReviewRole;
  readonly status: 'pass' | 'blocked';
  readonly findings: readonly (ReviewFinding & { readonly id: string; readonly evidenceRef: string; readonly revision: string })[];
}
export interface Assessment {
  readonly binding: string;
  readonly reports: readonly RoleReport[];
  readonly reads: readonly { readonly role: ReviewRole; readonly path: string; readonly evidenceRef: string; readonly contentDigest: string }[];
  readonly omitted: readonly string[];
}
