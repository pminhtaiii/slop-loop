/** Only the trusted workflow owner supplies authorization, state and execution.
 * Its isolated runner sees admitted files and can propose deltas, never a Git path. */
import type { Fix } from '../agents/investigator/proposal.ts';
import type { ParallelPolicy, AssignmentTurn } from './task-parallel-host.ts';
import type { Investigator } from './task-investigation.ts';
export type TaskFiles = Readonly<Record<string, string>>;
export type Delta = Readonly<Record<string, string | null>>;
export interface Workflow {
  readonly next: string;
  readonly evidence: readonly string[];
  readonly approval: null | { readonly id: string; readonly status: 'pending' | 'rejected' | 'approved'; readonly binding: string };
  readonly budgets: readonly { readonly name: string; readonly limit: number; readonly consumed: number; readonly reserved: number }[];
}
export type Boundary = 'resume' | 'admitted' | 'batch' | 'handoff' | 'interval' | 'requested' | 'destructive' | 'retry' | 'approval' | 'verification';
export interface TaskEvents {
  /** Durably buffer an incomplete delta until the maximum dirty interval or the next event. */
  stage(delta: Delta): Promise<void>;
  /** The owner must await this barrier and independently authorize the next operation. */
  before(action: 'destructive' | 'retry' | 'approval' | 'handoff'): Promise<void>;
  verified(): Promise<void>;
  requestCheckpoint(): Promise<void>;
  batch(delta: Delta): Promise<void>;
}
export interface TaskRun {
  readonly scope: readonly string[];
  state(): Workflow;
  /** Check current plan, edit approvals and exact scope. This grants only the checkpoint. */
  authorize(event: Boundary, delta: Delta): boolean;
  run(task: { readonly files: TaskFiles; readonly events: TaskEvents; readonly ownership?: AssignmentOwnership }): Promise<void>;
}
export interface AssignmentOwnership {
  readonly revision: string;
  readonly paths: readonly string[];
  readonly extensions: readonly { readonly at: string; readonly reason: string; readonly prior: string; readonly paths: readonly string[] }[];
  extend(expected: string, paths: readonly string[], reason: string): Promise<boolean>;
}
export interface AssignmentPolicy {
  readonly parallel?: ParallelPolicy;
  permitted(): boolean;
  /** A trusted owner may narrow the starting reservation. */
  initial?(paths: readonly string[]): readonly string[];
  permitExtension?(paths: readonly string[], reason: string): boolean;
}
import type { RetirementHost } from './task-delivery.ts';
import type { TaskReviewHost } from './task-review-host.ts';
import type { CorrectionOwner } from './task-review-assignment.ts';
export interface ApprovedInvestigation {
  readonly assignment?: AssignmentTurn;
  readonly fixPlan: Fix;
  readonly evidenceRef: string;
  readonly binding: string;
}
export interface TaskHost {
  /** Additional detached checkouts require a fresh host decision at every effect. */
  readonly assignment?: AssignmentPolicy;
  readonly investigator?: Investigator;
  readonly correction?: CorrectionOwner;
  readonly review?: TaskReviewHost;
  readonly retirement?: RetirementHost;
  readonly verification?: VerificationHost;
  readonly released: boolean;
  readonly maxDirtyMs?: number;
  schedule?(milliseconds: number, save: () => Promise<void>): () => void;
  /** Undefined confirms refusal without effects. Throw if admission is uncertain. */
  admit(taskId: string, projectId: string, approved?: ApprovedInvestigation): Promise<TaskRun | undefined>;
  /** Fresh, side-effect-free permission and evidence check. Restore the exact next step only. */
  resume?(checkpoint: { readonly taskId: string; readonly projectId: string; readonly tree: string; readonly operationId: string; readonly state: Workflow }): Promise<TaskRun | undefined>;
}
import type { VerificationHost } from './task-verify-host.ts';
