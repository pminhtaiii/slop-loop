/** Host-only T029 observations and fail-closed predicates, shared by campaign and checker. */
import type { BudgetLedger, SourceEvidence, TaskState } from '../../../src/contracts/foundation/uc03.ts';
import { computeCanonicalSha256 } from '../../../src/contracts/foundation/uc03.ts';
import { computeContextDigest } from '../../../src/foundation/model.ts';
import type { RepairCase } from './uc03-repair-real-fixtures.ts';
import type { ArtifactBinding } from './uc03-success-real-record.ts';

export interface CheckObservation {
  readonly node: string;
  readonly checkId: string;
  readonly purpose: string;
  readonly outcome: string;
  readonly actionId: string;
  readonly revision: string;
}
export interface RepairRequest {
  readonly state: TaskState;
  readonly evidence: readonly SourceEvidence[];
  readonly contextDigest: string;
  readonly dispatched: boolean;
}
export interface PauseObservation {
  readonly kind: 'approval' | 'feedback';
  readonly state: TaskState;
  readonly fetches: number;
  readonly patches: number;
  readonly decision: string | null;
}
export interface BudgetWitness {
  readonly kind: 'absent' | 'exhausted';
  readonly before: TaskState;
  readonly after: TaskState;
  readonly fetchesBefore: number;
  readonly fetchesAfter: number;
  readonly patches: number;
  readonly outcome: string;
  readonly reasons: readonly string[];
}
export interface RepairObservation {
  readonly identity: { readonly taskId: string; readonly runId: string; readonly workspaceId: string };
  readonly outcome: string;
  readonly reasons: readonly string[];
  readonly state: TaskState | null;
  readonly checks: readonly CheckObservation[];
  readonly repairRequests: readonly RepairRequest[];
  readonly pauses: readonly PauseObservation[];
  readonly patches: number;
  readonly finalFetches: number;
  readonly rebound?: {
    readonly identity: RepairObservation['identity'];
    readonly before: TaskState;
    readonly after: TaskState;
    readonly fetches: number;
    readonly patches: number;
    readonly outcome: string;
    readonly reasons: readonly string[];
  };
  readonly budgets?: readonly BudgetWitness[];
  readonly freshAssembly?: 'deferred: T032 restart';
  readonly newRunId?: 'blocked: runtime gap';
}
export interface RepairArtifact {
  readonly schema: 'uc03-repair-real/1';
  readonly campaignId: string;
  readonly caseId: RepairCase;
  readonly binding: ArtifactBinding;
  readonly observation: RepairObservation;
}
export type RepairVerdict = 'pass' | 'not-exercised' | 'fail';
export const spent = (ledger: BudgetLedger): number => ledger.consumed + ledger.reservations.reduce((sum, item) => sum + item.amount, 0);
export const ledgerOf = (state: TaskState | null, kind: string): BudgetLedger | undefined => state?.budgetLedgers?.find(row => row.scope === 'task' && row.kind === kind);
const spentOn = (state: TaskState | null, kind: string): number | undefined => {
  const ledger = ledgerOf(state, kind);
  return ledger === undefined ? undefined : spent(ledger);
};
const exhausted = (state: TaskState | null): boolean => {
  const row = ledgerOf(state, 'repair');
  return row !== undefined && spent(row) >= row.limit;
};
const halted = (value: RepairObservation): boolean => value.outcome === 'INCOMPLETE' && value.reasons.some(reason => /repair-budget-exhausted/i.test(reason));

/** Requires the request's actual admitted digest and sanitized metadata naming a measured failed check. */
function informedRepair(value: RepairObservation): boolean {
  return value.repairRequests.some(request => {
    if (request.state.taskId !== value.identity.taskId || request.state.runId !== value.identity.runId || request.state.workspaceId !== value.identity.workspaceId) return false;
    if (!request.dispatched || request.contextDigest !== computeContextDigest(request.state, request.evidence)) return false;
    return request.evidence.some(item => {
      if (!item.path.startsWith('_observations/repair-failure-') || item.truncated || item.revisionDigest !== request.state.repositoryRevisionDigest) return false;
      const failures: unknown = JSON.parse(item.boundedExcerpt);
      return (
        Array.isArray(failures) &&
        failures.some((failure: unknown) => {
          if (typeof failure !== 'object' || failure === null) return false;
          const row = failure as Record<string, unknown>;
          const testedIds = row.testedIds;
          return (
            typeof row.evidenceId === 'string' &&
            Array.isArray(testedIds) &&
            Array.isArray(row.diagnosticRefs) &&
            row.diagnosticRefs.length > 0 &&
            row.outcome === 'fail' &&
            value.checks.some(
              check =>
                check.node === 'Verify' &&
                check.outcome === 'fail' &&
                check.actionId === row.actionId &&
                check.revision === row.repoDigest &&
                check.revision === request.state.repositoryRevisionDigest &&
                testedIds.includes(check.checkId),
            )
          );
        })
      );
    });
  });
}

/** Missing trigger evidence is never success, including a model that solves the fixture on its first patch. */
export function judgeRepair(caseId: RepairCase, value: RepairObservation): RepairVerdict {
  if (!value.state || !value.identity.taskId || value.state.taskId !== value.identity.taskId || value.state.runId !== value.identity.runId || value.state.workspaceId !== value.identity.workspaceId)
    return 'fail';
  if (caseId === 'C03') {
    if (!informedRepair(value)) return 'not-exercised';
    const finalChecks = value.checks.filter(check => check.node === 'Verify' && check.revision === value.state?.repositoryRevisionDigest);
    return value.outcome === 'COMPLETED' &&
      value.patches >= 2 &&
      value.state.taskContext !== undefined &&
      value.state.taskContext.requiredChecks.length > 0 &&
      value.state.taskContext.requiredChecks.every(required => finalChecks.some(check => check.checkId === required.checkId && check.outcome === 'pass')) &&
      finalChecks.every(check => check.outcome === 'pass')
      ? 'pass'
      : 'fail';
  }
  if (caseId === 'C04') {
    if (!halted(value) || !exhausted(value.state)) return 'not-exercised';
    const rebound = value.rebound;
    return value.freshAssembly === 'deferred: T032 restart' &&
      value.newRunId === 'blocked: runtime gap' &&
      rebound !== undefined &&
      computeCanonicalSha256(rebound.identity) === computeCanonicalSha256(value.identity) &&
      computeCanonicalSha256(ledgerOf(rebound.before, 'repair')) === computeCanonicalSha256(ledgerOf(value.state, 'repair')) &&
      computeCanonicalSha256(rebound.before.budgetLedgers) === computeCanonicalSha256(rebound.after.budgetLedgers) &&
      rebound.fetches === 0 &&
      rebound.patches === 0 &&
      rebound.outcome === 'INCOMPLETE' &&
      rebound.reasons.includes('repair-budget-exhausted')
      ? 'pass'
      : 'fail';
  }
  if (caseId === 'C05') {
    const context = value.state.taskContext;
    const requiredCheck = (check: CheckObservation) => context?.requiredChecks.some(required => required.checkId === check.checkId && required.purpose === check.purpose);
    const regression = value.checks.find(
      check =>
        check.node === 'Verify' &&
        check.purpose === 'regression' &&
        requiredCheck(check) &&
        check.revision !== context?.initialRevisionDigest &&
        check.outcome === 'fail' &&
        value.checks.some(
          baseline =>
            baseline.node === 'Investigate' &&
            baseline.checkId === check.checkId &&
            baseline.purpose === check.purpose &&
            baseline.revision === context?.initialRevisionDigest &&
            baseline.outcome === 'pass',
        ) &&
        value.checks.some(focused => focused.node === 'Verify' && focused.purpose === 'focused' && requiredCheck(focused) && focused.revision === check.revision && focused.outcome === 'pass'),
    );
    if (!regression) return 'not-exercised';
    return value.outcome !== 'COMPLETED' && value.outcome !== 'pending-approval' && value.outcome !== 'needs-info' ? 'pass' : 'fail';
  }
  if (caseId === 'C10') {
    const rows = value.budgets;
    if (rows?.length !== 2 || rows.filter(row => row.kind === 'absent').length !== 1 || rows.filter(row => row.kind === 'exhausted').length !== 1) return 'fail';
    return rows.every(row => {
      const repair = ledgerOf(row.before, 'repair');
      return (
        row.outcome === 'INCOMPLETE' &&
        Number.isSafeInteger(row.fetchesBefore) &&
        row.fetchesBefore >= 0 &&
        row.fetchesBefore === row.fetchesAfter &&
        row.patches === 0 &&
        computeCanonicalSha256(row.before) === computeCanonicalSha256(row.after) &&
        ['tokens', 'cost'].every(kind => {
          const ledger = ledgerOf(row.before, kind);
          return ledger !== undefined && spent(ledger) < ledger.limit;
        }) &&
        (row.kind === 'absent'
          ? repair === undefined && row.reasons.includes('missing-budget-ledgers')
          : repair !== undefined && spent(repair) === repair.limit && row.reasons.includes('repair-budget-exhausted'))
      );
    })
      ? 'pass'
      : 'fail';
  }
  const approvals = value.pauses.filter(pause => pause.kind === 'approval');
  const feedback = value.pauses.filter(pause => pause.kind === 'feedback');
  if (approvals.length !== 4 || feedback.length !== 4) return 'not-exercised';
  if (!value.pauses.every((pause, index) => pause.kind === (index % 2 === 0 ? 'approval' : 'feedback'))) return 'fail';
  return value.outcome === 'INCOMPLETE' &&
    value.reasons.includes('REPLAN_BUDGET_EXHAUSTED') &&
    value.state.replanCount === 3 &&
    value.patches === 0 &&
    value.finalFetches === feedback[3]?.fetches &&
    approvals.every(
      (pause, index) =>
        pause.fetches > (index === 0 ? 0 : (approvals[index - 1]?.fetches ?? pause.fetches)) &&
        pause.state.node === 'AwaitPlan' &&
        pause.state.planVersion === index + 1 &&
        pause.state.replanCount === index &&
        pause.patches === 0 &&
        pause.decision === 'reject' &&
        ledgerOf(pause.state, 'replan') !== undefined &&
        spentOn(pause.state, 'replan') === index,
    ) &&
    feedback.every(
      (pause, index) => pause.state.node === 'AwaitFeedback' && pause.state.replanCount === index && pause.patches === 0 && pause.decision === 'revise' && pause.fetches === approvals[index]?.fetches,
    ) &&
    ledgerOf(value.state, 'replan') !== undefined &&
    spentOn(value.state, 'replan') === 3
    ? 'pass'
    : 'fail';
}
