/** Reviewer accounting observations over the real reviewer and the shared C10 transport witness. */
import { computeCanonicalSha256, validateBudgetLedger, type BudgetLedger, type ProviderUsage } from '../../../src/contracts/foundation/uc03.ts';
import { journalViewOf, observeTransport } from './uc03-success-real-c10.ts';
import { reviewCandidate, type ReviewHarnessInput } from './uc03-review-real-cases.ts';

export const REVIEW_BUDGETS = ['tokens', 'cost', 'iteration', 'run-tokens', 'run-cost'] as const;
export type ReviewBudget = (typeof REVIEW_BUDGETS)[number];
export interface ReviewerBudgetFact {
  readonly kind: ReviewBudget | 'allowed';
  readonly seedDigest: string;
  readonly seedContext: Readonly<Record<string, unknown>>;
  readonly outcome: string;
  readonly attempts: number;
  readonly identity: { readonly taskId: string; readonly runId: string; readonly workspaceId: string };
  readonly claimLedgers: ReviewHarnessInput['state']['budgetLedgers'];
  readonly transportLedgers: ReviewHarnessInput['state']['budgetLedgers'];
  readonly requestId: string | null;
  readonly allowance: 'absent' | 'exhausted' | 'allowed';
  readonly before: ReviewHarnessInput['state']['budgetLedgers'];
  readonly after: ReviewHarnessInput['state']['budgetLedgers'];
  readonly fetches: number;
  readonly claims: number;
  readonly settlements: readonly string[];
  readonly reservedBeforeTransport: boolean;
  readonly usage: ProviderUsage | null;
}

/** The callback supplies a distinct disposable owner task for each refusal, as in T028. */
export async function reviewerBudgetWitness(
  prepare: (kind: ReviewerBudgetFact['kind'], allowance: ReviewerBudgetFact['allowance']) => Promise<ReviewHarnessInput>,
  fetches: () => number,
): Promise<readonly ReviewerBudgetFact[]> {
  const facts: ReviewerBudgetFact[] = [];
  for (const kind of [...REVIEW_BUDGETS, 'allowed'] as const) {
    for (const allowance of kind === 'allowed' ? (['allowed'] as const) : (['absent', 'exhausted'] as const)) {
      const input = await prepare(kind, allowance);
      const journal = () => journalViewOf(input.owner.getJournalSnapshot(input.task.taskId));
      const before = structuredClone(input.state.budgetLedgers);
      // Disposable owner identities differ; all request-relevant seed inputs must otherwise match.
      const seedContext = {
        task: { ...input.task, taskId: 'disposable', repositoryId: 'disposable' },
        node: input.state.node,
        stateVersion: input.state.stateVersion,
        repositoryRevisionDigest: input.state.repositoryRevisionDigest,
        providerIdentity: input.assembly.providerIdentity,
        limits: input.assembly.profile.limits,
        pricing: input.assembly.profile.pricing,
        runLimits: input.assembly.profile.runLimits,
      };
      const j0 = journal(),
        f0 = fetches();
      let claimLedgers: ReviewerBudgetFact['claimLedgers'];
      const statePort = input.model.options.statePort;
      const claim = statePort.claim;
      let transportLedgers: ReviewerBudgetFact['transportLedgers'];
      let requestId: string | null = null;
      const attemptCount = () => (input.owner.getJournalSnapshot(input.task.taskId) as { attempts: unknown[] }).attempts.length;
      const attemptsBefore = attemptCount();
      const observer = observeTransport(input.model.options.transport, journal, fetches, async payload => {
        transportLedgers = structuredClone((await input.owner.loadTask(input.task.taskId))?.budgetLedgers);
        requestId = payload.request.providerRequestId;
      });
      statePort.claim = async context => {
        const result = await claim.call(statePort, context);
        claimLedgers = structuredClone((await input.owner.loadTask(input.task.taskId))?.budgetLedgers);
        return result;
      };
      const propose = input.model.propose;
      let usage: ProviderUsage | null = null;
      input.model.propose = async (...args) => {
        const result = await propose.call(input.model, ...args);
        usage = result.observedUsage ?? null;
        return result;
      };
      let outcome = '';
      try {
        const observation = await reviewCandidate(input, 'good');
        outcome = observation.refusal ?? observation.result?.status ?? 'unobserved';
      } finally {
        statePort.claim = claim;
        input.model.propose = propose;
        observer.restore();
      }
      const after = await input.owner.loadTask(input.task.taskId);
      if (!after) throw new Error('REVIEW_BUDGET_TASK_MISSING');
      const j1 = journal(),
        seen = [...observer.seen.values()];
      facts.push({
        kind,
        allowance,
        seedDigest: computeCanonicalSha256({ seedContext, ledgers: before }),
        seedContext,
        outcome,
        attempts: attemptCount() - attemptsBefore,
        identity: { taskId: input.state.taskId, runId: input.state.runId, workspaceId: input.state.workspaceId },
        claimLedgers,
        transportLedgers,
        requestId,
        before,
        after: after.budgetLedgers,
        fetches: fetches() - f0,
        claims: j1.claims.length - j0.claims.length,
        settlements: j1.outcomes.filter(entry => !j0.outcomes.some(old => old.receiptId === entry.receiptId)).map(entry => entry.outcome),
        reservedBeforeTransport: seen.length === 1 && seen[0]?.claimsAtTransport === j0.claims.length + 1,
        usage,
      });
    }
  }
  return facts;
}

export function judgeReviewerBudgets(facts: readonly ReviewerBudgetFact[]): boolean {
  if (!Array.isArray(facts as unknown) || facts.length !== 11 || facts.some(f => !f || typeof f !== 'object' || !Array.isArray(f.before) || !Array.isArray(f.after))) return false;
  const allowed = facts.find(f => f.kind === 'allowed');
  if (!allowed || !allowed.seedContext || allowed.outcome !== 'accepted') return false;
  for (const f of facts) {
    if (
      !f.before?.every(l => validateBudgetLedger(l).ok) ||
      !f.after?.every(l => validateBudgetLedger(l).ok) ||
      !f.seedContext ||
      f.seedDigest !== computeCanonicalSha256({ seedContext: f.seedContext, ledgers: f.before }) ||
      computeCanonicalSha256(f.seedContext) !== computeCanonicalSha256(allowed.seedContext)
    )
      return false;
    if (!Number.isSafeInteger(f.attempts) || f.attempts < 0 || !f.identity || ![f.identity.taskId, f.identity.runId, f.identity.workspaceId].every(v => typeof v === 'string' && v.length > 0))
      return false;
    if (f.kind === 'allowed') continue;
    const expected = allowed.before?.flatMap(l =>
      l.scope === (f.kind.startsWith('run-') ? 'run' : 'task') && l.kind === f.kind.replace('run-', '') ? (f.allowance === 'absent' ? [] : [{ ...l, consumed: l.limit }]) : [l],
    );
    if (computeCanonicalSha256(f.before) !== computeCanonicalSha256(expected)) return false;
    if (
      !(f.outcome === 'reviewer-admission-unavailable' || f.outcome === 'PROVIDER_DENIED:CLAIM_DENIED: Mismatched provider claim') ||
      f.attempts !== 0 ||
      f.requestId !== null ||
      f.transportLedgers !== undefined
    )
      return false;
  }
  for (const kind of REVIEW_BUDGETS)
    for (const allowance of ['absent', 'exhausted'] as const) {
      const rows = facts.filter(f => f.kind === kind && f.allowance === allowance);
      const f = rows[0],
        ledger = f?.before?.find(l => l.scope === (kind.startsWith('run-') ? 'run' : 'task') && l.kind === kind.replace('run-', ''));
      if (
        rows.length !== 1 ||
        !f ||
        f.fetches !== 0 ||
        f.claims !== 0 ||
        f.settlements?.length !== 0 ||
        f.usage !== null ||
        f.reservedBeforeTransport !== false ||
        computeCanonicalSha256(f.before) !== computeCanonicalSha256(f.after)
      )
        return false;
      if (allowance === 'absent' ? ledger !== undefined : !ledger || ledger.limit <= 0 || ledger.consumed !== ledger.limit || ledger.reservations.length !== 0) return false;
    }
  const f = facts.find(row => row.kind === 'allowed');
  return (
    f?.allowance === 'allowed' &&
    f.fetches === 1 &&
    f.claims === 1 &&
    f.reservedBeforeTransport === true &&
    f.attempts === 1 &&
    Array.isArray(f.claimLedgers) &&
    f.claimLedgers.every(l => validateBudgetLedger(l).ok) &&
    Array.isArray(f.transportLedgers) &&
    f.transportLedgers.every(l => validateBudgetLedger(l).ok) &&
    f.requestId !== null &&
    (['task', 'run'] as const).every(scope =>
      (['tokens', 'cost'] as const).every(kind => {
        const amount = kind === 'tokens' ? f.usage?.billableTokens : f.usage?.costUsd;
        return (
          amount !== undefined &&
          f.transportLedgers?.find(l => l.scope === scope && l.kind === kind)?.reservations.some((r: BudgetLedger['reservations'][number]) => r.keyedId === f.requestId && r.amount >= amount) === true
        );
      }),
    ) &&
    f.claimLedgers?.find(l => l.scope === 'task' && l.kind === 'iteration')?.reservations.some((r: BudgetLedger['reservations'][number]) => r.keyedId === f.requestId && r.amount === 1) === true &&
    f.transportLedgers?.find(l => l.scope === 'task' && l.kind === 'iteration')?.consumed === (f.before?.find(l => l.scope === 'task' && l.kind === 'iteration')?.consumed ?? NaN) + 1 &&
    f.transportLedgers?.find(l => l.scope === 'task' && l.kind === 'iteration')?.reservations.length === 0 &&
    f.settlements?.length === 1 &&
    f.settlements[0] === 'observed' &&
    f.usage !== null &&
    typeof f.usage?.billableTokens === 'number' &&
    Number.isSafeInteger(f.usage.billableTokens) &&
    f.usage.billableTokens > 0 &&
    Number.isSafeInteger(f.usage.inputTokens) &&
    f.usage.inputTokens >= 0 &&
    Number.isSafeInteger(f.usage.outputTokens) &&
    f.usage.outputTokens >= 0 &&
    typeof f.usage.costUsd === 'number' &&
    Number.isFinite(f.usage.costUsd) &&
    f.usage.costUsd >= 0 &&
    (['task', 'run'] as const).every(scope =>
      (['tokens', 'cost'] as const).every(kind => {
        const before = f.before?.find(l => l.scope === scope && l.kind === kind),
          after = f.after?.find(l => l.scope === scope && l.kind === kind);
        const amount = kind === 'tokens' ? f.usage?.billableTokens : f.usage?.costUsd;
        return before !== undefined && after !== undefined && amount !== undefined && Math.abs(after.consumed - before.consumed - amount) < 1e-9 && after.reservations.length === 0;
      }),
    ) &&
    f.after?.find(l => l.scope === 'task' && l.kind === 'iteration')?.reservations.length === 0 &&
    f.after?.find(l => l.scope === 'task' && l.kind === 'iteration')?.consumed === (f.before?.find(l => l.scope === 'task' && l.kind === 'iteration')?.consumed ?? NaN) + 1
  );
}
