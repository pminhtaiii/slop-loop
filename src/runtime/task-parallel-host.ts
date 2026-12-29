import type { Assignment } from '../agents/investigator/proposal.ts';
import type { ApprovedInvestigation, TaskHost } from './task-host.ts';
import type { Evidence } from './task-evidence.ts';
import type { Failure } from './task-verify-host.ts';

export interface AssignmentTurn {
  readonly id: string;
  readonly objective: string;
  readonly revision: string;
  readonly base: string;
}
export interface ParallelPolicy {
  /** Check the exact settled operations against host-owned accounting on restart. */
  settled?(turns: readonly AssignmentTurn[]): boolean;
  permitTransition?(point: 'scheduled' | 'dispatch' | 'submitted' | 'verified' | 'checkpointed' | 'integrated'): boolean;
  readonly maxCalls: number;
  readonly slots?: number;
  readonly timeoutMs?: number;
  /** Absence of positive independence evidence means sequential dispatch. */
  independent?(a: Assignment, b: Assignment): boolean;
  /** Declared by the trusted runner before dispatch, never by a coder. */
  outstanding?(assignment: Assignment): { failure: Failure; passing: readonly string[] } | undefined;
}
export interface Schedule {
  readonly approved: ApprovedInvestigation;
  readonly assignments: readonly Assignment[];
  readonly revision: string;
  readonly reproduced: Evidence;
}
export function parallelAllowed(host: TaskHost): boolean {
  const policy = host.assignment?.parallel;
  return !!policy && host.released === true && host.verification?.released === true && host.assignment?.permitted() === true && Number.isSafeInteger(policy.maxCalls) && policy.maxCalls > 0;
}
