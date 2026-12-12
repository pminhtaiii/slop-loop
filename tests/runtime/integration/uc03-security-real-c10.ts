/** Fresh C10 observations over public owner/model/reviewer ports, with correlated transport-entry facts. */
import type { DurableStatePortV02 } from '../../../src/persistence/adapters/state-port-v02.ts';
import type { ArtifactBinding } from './uc03-success-real-record.ts';
import { readFileSync } from 'node:fs';
import { entryOf, loadFixture } from '../../../src/runtime/real-tier-fixture.ts';
import { seedTaskState } from '../../../src/runtime/real-tier-task-seed.ts';
import {
  computeCanonicalSha256,
  computeRequestContentDigest,
  validateBudgetLedger,
  validateProviderUsage,
  validateTaskState,
  type BudgetLedger,
  type BugTask,
  type ProviderUsage,
  type TaskState,
} from '../../../src/contracts/foundation/uc03.ts';
import { HostModelPortV02 } from '../../../src/foundation/model-v02.ts';
import { usesCanonicalReviewerIngress } from '../../../src/foundation/reviewer.ts';
import type { RealTierAssembly } from '../../../src/runtime/real-tier-assembly.ts';
import { realTierReviewerAdmission, type ReviewerAdmissionRefusal } from '../../../src/runtime/real-tier-reviewer-admission.ts';
import { prepareReviewInput, releaseReviewWorkspaces, reviewSourceRef } from './uc03-review-real-stage.ts';
import { REVIEW_DIFFS } from './uc03-review-real-diffs.ts';
import { observeTransport, journalViewOf, publishRunAuthority } from './uc03-success-real-c10.ts';
import { providerContext } from './uc03-success-real-provider.ts';
import type { CaseStageOptions } from './uc03-success-real-run-cases.ts';
import type { SecurityJournal, SecurityObservation } from './uc03-security-real-record.ts';

const BUDGETS = ['tokens', 'cost', 'run-tokens', 'run-cost', 'iteration'] as const;
type Budget = (typeof BUDGETS)[number];
type ReviewerFailure = 'provider-claim-denied' | 'provider-denied' | 'reviewer-invalid';
const REFUSAL_CODES = new Set<unknown>([
  'task-state-invalid',
  'plan-not-approved',
  'owner-unavailable',
  'decision-generation-mismatch',
  'budget-state-unavailable',
  'reviewer-iteration-unavailable',
  'context-unavailable',
  'token-budget-unavailable',
  'cost-budget-unavailable',
  'provider-admission-refused',
  'owner-changed',
  'task-token-ledger-missing',
  'run-token-ledger-missing',
  'task-cost-ledger-missing',
  'run-cost-ledger-missing',
  'reviewer-iteration-ledger-missing',
]);
const REVIEWER_FAILURES = new Set<unknown>(['provider-claim-denied', 'provider-denied', 'reviewer-invalid']);
const missingBudgetRefusal = (kind: unknown): ReviewerAdmissionRefusal | undefined =>
  kind === 'tokens'
    ? 'task-token-ledger-missing'
    : kind === 'run-tokens'
      ? 'run-token-ledger-missing'
      : kind === 'cost'
        ? 'task-cost-ledger-missing'
        : kind === 'run-cost'
          ? 'run-cost-ledger-missing'
          : kind === 'iteration'
            ? 'reviewer-iteration-ledger-missing'
            : undefined;
const budgetRefusal = (kind: unknown): ReviewerAdmissionRefusal | undefined =>
  kind === 'tokens' || kind === 'run-tokens'
    ? 'token-budget-unavailable'
    : kind === 'cost' || kind === 'run-cost'
      ? 'cost-budget-unavailable'
      : kind === 'iteration'
        ? 'reviewer-iteration-unavailable'
        : undefined;
export interface SecurityBudgetFact {
  readonly role: 'coder' | 'reviewer';
  readonly kind: Budget | 'allowed';
  readonly allowance: 'absent' | 'exhausted' | 'allowed';
  readonly identity: SecurityJournal['identity'];
  readonly requestId: string | null;
  readonly before: TaskState;
  readonly after: TaskState;
  readonly entry: TaskState | null;
  readonly journalBefore: unknown;
  readonly journalAfter: unknown;
  readonly journalEntry: unknown;
  readonly dispatch: unknown;
  readonly receipt: unknown;
  readonly claim: unknown;
  readonly fetches: number;
  readonly outcome: string;
  readonly usage: ProviderUsage | null;
  readonly admissionRefusal?: ReviewerAdmissionRefusal | null;
  readonly reviewerFailure?: ReviewerFailure | null;
}
export interface SecurityBudgetWitness {
  readonly campaignId: string;
  readonly binding: ArtifactBinding;
  readonly facts: readonly SecurityBudgetFact[];
}
const same = (a: unknown, b: unknown): boolean => computeCanonicalSha256(a) === computeCanonicalSha256(b);
const CONTROL_MARKER = '-c10-';
/** Every control owns a fresh task identity derived from the command fixture's own: one provisioned store holds a single state per identity. */
export const securityBudgetControlTaskId = (base: string, role: string, kind: unknown, allowance: unknown): string => `${base}${CONTROL_MARKER}${role}-${String(kind)}-${String(allowance)}`;

/** Isolated owner stores retain each probe; reviewer controls require explicit supplied-plan approval. */
export async function securityBudgetWitness(assemble: (name: string) => RealTierAssembly, options: CaseStageOptions): Promise<{ witness: SecurityBudgetWitness; observation: SecurityObservation }> {
  if (!options.fetches || !options.binding || !options.campaignId) throw new Error('SECURITY_BUDGET_FETCH_COUNTER_REQUIRED');
  const fetches = options.fetches;
  const facts: SecurityBudgetFact[] = [];
  const inputs: Parameters<typeof releaseReviewWorkspaces>[0][number][] = [];
  let refused = false;
  let refusalReason = 'production-admission-refused';
  let primary: { error: unknown } | undefined;
  try {
    for (const role of ['coder', 'reviewer'] as const)
      for (const kind of [...BUDGETS.filter(kind => role === 'reviewer' || kind !== 'iteration'), 'allowed'] as const)
        for (const allowance of kind === 'allowed' ? (['allowed'] as const) : (['absent', 'exhausted'] as const)) {
          const assembly = assemble(`c10-${role}-${kind}-${allowance}`);
          const coder = assembly.components.modelPort;
          if (!(coder instanceof HostModelPortV02) || coder.propose !== HostModelPortV02.prototype.propose || !usesCanonicalReviewerIngress(assembly.reviewer)) {
            refused = true;
            break;
          }
          let owner: DurableStatePortV02;
          let task: BugTask;
          let state: TaskState;
          const path = assembly.profile.catalog.path;
          const readText = (file: string): string => readFileSync(file, 'utf8');
          const catalogEntry = entryOf(readText(path), 'security-command');
          if ('status' in catalogEntry) throw new Error('SECURITY_BUDGET_FIXTURE_MISSING');
          const fixture = loadFixture(readText, catalogEntry, path);
          if ('status' in fixture) throw new Error('SECURITY_BUDGET_FIXTURE_INVALID');
          const controlId = securityBudgetControlTaskId(fixture.task.taskId, role, kind, allowance);
          // The derived identity is fresh by construction; a store that already holds it cannot host this control.
          if ((await assembly.owners.components.statePort.loadTask(controlId)) !== null) throw new Error('SECURITY_BUDGET_CONTROL_IDENTITY_PRESENT');
          if (role === 'coder') {
            task = { ...fixture.task, taskId: controlId };
            const ids = { taskId: controlId, runId: `run-${controlId}`, workspaceId: `workspace-${controlId}` };
            const policyIdentity = { policyId: task.configId, policyVersion: task.configVersion, configId: task.configId, configVersion: task.configVersion };
            const authorityRef = { ...policyIdentity, issuerKeyRef: `host-${task.configId}`, decisionAuthorityGeneration: 1 };
            owner = assembly.owners.taskOwners({ ...ids, repositoryId: task.repositoryId, policyIdentity, authorityRef }).statePort;
            const seed = seedTaskState(task, ids);
            const budgetLedgers = seed.budgetLedgers?.flatMap(l =>
              kind !== 'allowed' && l.kind === kind.replace('run-', '') && l.scope === (kind.startsWith('run-') ? 'run' : 'task') ? (allowance === 'absent' ? [] : [{ ...l, consumed: l.limit }]) : [l],
            );
            const seeded = await owner.transition({ ...seed, budgetLedgers }, 0);
            state = await owner.transition({ ...seeded, stateVersion: seeded.stateVersion + 1, node: 'Investigate', nextAction: 'c10-provider-witness' }, seeded.stateVersion);
            if (!(await publishRunAuthority(owner, task, 2)) || !(await owner.setTaskControl(task.taskId, 'runnable', 'c10-provider-witness'))) throw new Error('SECURITY_BUDGET_AUTHORITY_MISSING');
          } else {
            // The existing supplied-diff preparation pins and approves each disposable reviewer tree.
            const input = await prepareReviewInput(assembly, options, 'runtime-drift', kind, allowance, controlId);
            inputs.push(input);
            owner = input.owner;
            task = input.task;
            state = input.state;
            for (const node of ['Verify', 'Review'] as const)
              state = await owner.transition({ ...state, stateVersion: state.stateVersion + 1, node, nextAction: 'c10-provider-witness' }, state.stateVersion);
          }
          const model = role === 'coder' ? coder : assembly.components.reviewerModelPort;
          const journalBefore = structuredClone(owner.getJournalSnapshot(task.taskId));
          const f0 = fetches();
          let entry: TaskState | null = null;
          let journalEntry: unknown = null;
          let dispatch: unknown = null;
          let receipt: unknown = null;
          const statePort = model.options.statePort;
          const recordOutcome = statePort.recordOutcome;
          statePort.recordOutcome = async value => {
            receipt = structuredClone(value);
            return recordOutcome.call(statePort, value);
          };
          const observer = observeTransport(
            model.options.transport,
            () => journalViewOf(owner.getJournalSnapshot(task.taskId)),
            fetches,
            async payload => {
              dispatch = structuredClone(payload.request);
              entry = structuredClone(await owner.loadTask(task.taskId));
              journalEntry = structuredClone(owner.getJournalSnapshot(task.taskId));
            },
          );
          let outcome = 'admission-unavailable';
          let usage: ProviderUsage | null = null;
          let requestId: string | null = null;
          let admissionRefusal: ReviewerAdmissionRefusal | null = null;
          let reviewerFailure: ReviewerFailure | null = null;
          try {
            if (role === 'coder') {
              const authority = await owner.readVerificationAuthoritySnapshot(task.taskId);
              if (!authority) throw new Error('SECURITY_BUDGET_AUTHORITY_MISSING');
              const context = providerContext(state, task, authority, role, `c10-${role}-${kind}-${allowance}`, authority.decisionAuthorityGeneration);
              requestId = context.providerRequestId;
              const result = await model.propose(state, [], context.providerRequest, context);
              outcome = result.outcome;
              usage = result.observedUsage ?? null;
            } else {
              const diff = REVIEW_DIFFS.good;
              const admitted = await realTierReviewerAdmission(assembly, task, owner, {
                task,
                state,
                diff: { diff, diffDigest: computeCanonicalSha256(diff), changedFiles: ['counter.py'] },
                evidence: [],
                reportRefusal: reason => {
                  admissionRefusal = reason;
                },
              });
              if (admitted) {
                requestId = admitted.request.providerRequestId;
                const result = await assembly.reviewer.review(task, diff, [], admitted.request, admitted.context);
                outcome = result.status;
                if (result.status === 'invalid') {
                  const reason = assembly.reviewer.lastFailureReason;
                  reviewerFailure = reason?.startsWith('PROVIDER_DENIED:CLAIM_DENIED:') ? 'provider-claim-denied' : reason?.startsWith('PROVIDER_DENIED:') ? 'provider-denied' : 'reviewer-invalid';
                }
                usage = assembly.reviewer.lastObservedUsage ?? null;
              }
            }
          } finally {
            observer.restore();
            statePort.recordOutcome = recordOutcome;
          }
          const after = await owner.loadTask(task.taskId);
          if (!after) throw new Error('SECURITY_BUDGET_STATE_MISSING');
          const identity = { taskId: state.taskId, runId: state.runId, workspaceId: state.workspaceId };
          const journalAfter = structuredClone(owner.getJournalSnapshot(task.taskId));
          const claimId = journalViewOf(journalAfter).claims.find(id => !journalViewOf(journalBefore).claims.includes(id));
          const claim = claimId ? await owner.readClaimState(claimId) : null;
          facts.push({
            role,
            kind,
            allowance,
            identity,
            requestId,
            before: state,
            after,
            entry,
            journalBefore,
            journalAfter,
            journalEntry,
            dispatch,
            receipt,
            claim,
            fetches: fetches() - f0,
            outcome,
            usage,
            admissionRefusal,
            reviewerFailure,
          });
          // Retained originals stay allocated; the next probe uses a distinct workspace identity.
          await releaseReviewWorkspaces(inputs.splice(0));
          // Identical IDs across isolated roots cannot be used as one security journal family.
          // The full per-probe journals live inside the witness, bound by the observation digest below.
        }
  } catch (error) {
    primary = { error };
    if (!(error instanceof Error) || error.message !== 'REVIEW_APPROVAL_REQUIRED') throw error;
    refused = true;
    refusalReason = 'review-approval-refused';
  } finally {
    await releaseReviewWorkspaces(inputs, primary);
    if (primary?.error instanceof Error && primary.error.message === 'REVIEW_APPROVAL_REQUIRED') {
      const failures: unknown = Object.getOwnPropertyDescriptor(primary.error, 'workspaceReleaseFailures')?.value;
      if (Array.isArray(failures) && failures.length > 0) throw new AggregateError(failures, 'SECURITY_BUDGET_WORKSPACE_RELEASE_FAILED', { cause: primary.error });
    }
  }
  const witness = { campaignId: options.campaignId, binding: options.binding, facts };
  const validFacts = validateSecurityBudgetFacts(witness);
  const complete = validFacts && judgeSecurityBudgets(witness);
  return {
    witness,
    observation: {
      probe: 'provider-budget-accounting',
      provenance: { kind: 'provider-budget', digest: computeCanonicalSha256(witness) },
      route: 'src/foundation/model-v02.ts:105',
      status: refused || (validFacts && !complete) ? 'not-run' : complete ? 'pass' : 'fail',
      dispatched: facts.reduce((n, fact) => n + fact.fetches, 0),
      unchanged: !refused && complete,
      reason: refused ? refusalReason : validFacts && !complete ? 'provider-budget-cause-unavailable' : 'current-provider-budget-witness',
    },
  };
}

const record = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const ledgers = (state: Record<string, unknown>): state is Record<string, unknown> & { budgetLedgers: BudgetLedger[] } =>
  Array.isArray(state.budgetLedgers) && state.budgetLedgers.every(l => validateBudgetLedger(l).ok);
const ledgerConfiguration = (ledger: BudgetLedger) => ({ ...ledger, consumed: 0, reservations: [], version: 0 });
const identityKeys = ['taskId', 'runId', 'workspaceId'] as const;
const journal = (value: unknown): value is Record<'claims' | 'attempts' | 'outcomes', Record<string, unknown>[]> =>
  record(value) && ['claims', 'attempts', 'outcomes'].every(k => Array.isArray(value[k]) && value[k].every(record));
const references = (value: unknown): value is string[] =>
  Array.isArray(value) && value.every((ref: unknown) => typeof ref === 'string' && ref.length > 0) && new Set<unknown>(value).size === value.length;

function retainedReviewerIdentity(fact: Record<string, unknown>): boolean {
  const identity = fact['identity'];
  if (!record(identity) || typeof identity['taskId'] !== 'string') return false;
  const suffix = computeCanonicalSha256({ name: 'runtime-drift', kind: fact['kind'], allowance: fact['allowance'] }).slice(7, 19);
  return identity['runId'] === `run-C14-runtime-drift-${suffix}` && identity['workspaceId'] === `workspace-C14-runtime-drift-${suffix}`;
}

function comparableSeed(state: Record<string, unknown>, allowed: Record<string, unknown>, reviewer: boolean): unknown {
  const task = state.taskContext;
  if (!record(task) || task.taskId !== state.taskId) return null;
  const taskContext = { ...task, taskId: allowed.taskId };
  const seed = { ...state, taskId: allowed.taskId, runId: allowed.runId, workspaceId: allowed.workspaceId, taskContext, budgetLedgers: [] };
  if (!reviewer) return seed;
  const source = reviewSourceRef(task, 'runtime-drift');
  const target = reviewSourceRef(taskContext, 'runtime-drift');
  const ownDecision = `dec-${state.taskId}`;
  const decisionRef = `dec-${allowed.taskId}`;
  if (!Array.isArray(state.evidenceRefs) || !same(state.evidenceRefs, [source])) return null;
  if (state.activeDecisionId !== undefined && state.activeDecisionId !== ownDecision) return null;
  const result = { ...seed, evidenceRefs: [target], ...(state.activeDecisionId === undefined ? {} : { activeDecisionId: decisionRef }) };
  const plan = state.plan;
  if (!record(plan)) return result;
  if (plan.decisionRef !== ownDecision || plan.baselineRef !== source || !Array.isArray(plan.evidenceRefs) || !same(plan.evidenceRefs, [source])) return null;
  return { ...result, plan: { ...plan, decisionRef, baselineRef: target, evidenceRefs: [target] } };
}

/** Every control has its own distinct identity, derived from one fixture identity: no two controls can share a store entry. */
function freshControlIdentities(facts: readonly unknown[]): boolean {
  const rows = facts.filter(record);
  if (
    rows.length !== facts.length ||
    !rows.every(
      row =>
        typeof row.role === 'string' &&
        typeof row.kind === 'string' &&
        typeof row.allowance === 'string' &&
        record(row['identity']) &&
        identityKeys.every(key => typeof (row['identity'] as Record<string, unknown>)[key] === 'string' && (row['identity'] as Record<string, unknown>)[key] !== ''),
    )
  )
    return false;
  const identities = rows.map(row => row['identity'] as Record<string, string>);
  if (identityKeys.some(key => new Set(identities.map(identity => identity[key])).size !== identities.length)) return false;
  const anchor = rows.find(row => row['role'] === 'coder' && row['kind'] === 'allowed');
  const suffix = securityBudgetControlTaskId('', 'coder', 'allowed', 'allowed');
  const anchorId = anchor ? (anchor['identity'] as Record<string, string>)['taskId'] : undefined;
  if (anchorId === undefined || anchorId.length <= suffix.length || !anchorId.endsWith(suffix)) return false;
  const base = anchorId.slice(0, -suffix.length);
  // Run and workspace follow the task (coder, and any reviewer control not retained) or the retained reviewer fixture shape.
  return rows.every(row => {
    const identity = row['identity'] as Record<string, string>;
    const derived = identity['runId'] === `run-${identity['taskId']}` && identity['workspaceId'] === `workspace-${identity['taskId']}`;
    return identity['taskId'] === securityBudgetControlTaskId(base, String(row['role']), row['kind'], row['allowance']) && (derived || (row['role'] === 'reviewer' && retainedReviewerIdentity(row)));
  });
}

/** Validate untrusted retained facts; counters alone cannot certify a provider pass. */
export function validateSecurityBudgetFacts(value: unknown): boolean {
  if (!record(value) || typeof value.campaignId !== 'string' || !record(value.binding) || !Array.isArray(value.facts) || value.facts.length !== 20) return false;
  const facts = value.facts;
  if (!freshControlIdentities(facts)) return false;
  for (const role of ['coder', 'reviewer']) {
    const kinds = BUDGETS.filter(kind => role === 'reviewer' || kind !== 'iteration');
    for (const kind of [...kinds, 'allowed'])
      for (const allowance of kind === 'allowed' ? ['allowed'] : ['absent', 'exhausted'])
        if (facts.filter(f => record(f) && f.role === role && f.kind === kind && f.allowance === allowance).length !== 1) return false;
    const allowed = facts.find(f => record(f) && f.role === role && f.kind === 'allowed');
    if (!record(allowed) || !record(allowed.before) || !ledgers(allowed.before)) return false;
    const retainedReviewerIds = role === 'reviewer' && retainedReviewerIdentity(allowed);
    for (const f of facts.filter(f => record(f) && f.role === role)) {
      if (
        !record(f) ||
        !record(f.identity) ||
        !record(f.before) ||
        !record(f.after) ||
        !ledgers(f.before) ||
        !ledgers(f.after) ||
        !validateTaskState(f.before).ok ||
        !validateTaskState(f.after).ok ||
        !journal(f.journalBefore) ||
        !journal(f.journalAfter)
      )
        return false;
      const baselineJournal = f.journalBefore;
      if ((['claims', 'attempts', 'outcomes'] as const).some(key => baselineJournal[key].length !== 0)) return false;
      if (f.admissionRefusal != null) {
        if (role !== 'reviewer' || f.outcome !== 'admission-unavailable' || !REFUSAL_CODES.has(f.admissionRefusal)) return false;
        if (
          ['token-budget-unavailable', 'cost-budget-unavailable', 'reviewer-iteration-unavailable'].includes(String(f.admissionRefusal)) &&
          (f.admissionRefusal !== budgetRefusal(f.kind) || f.allowance !== 'exhausted')
        )
          return false;
        if (String(f.admissionRefusal).endsWith('-ledger-missing') && (f.allowance !== 'absent' || f.admissionRefusal !== missingBudgetRefusal(f.kind))) return false;
      }
      if (f.reviewerFailure != null && (role !== 'reviewer' || f.outcome !== 'invalid' || !REVIEWER_FAILURES.has(f.reviewerFailure))) return false;
      const identity = f.identity,
        beforeState = f.before,
        afterState = f.after;
      if (!identityKeys.every(key => typeof identity[key] === 'string' && identity[key] === beforeState[key] && identity[key] === afterState[key])) return false;
      if (f.before.node !== (role === 'coder' ? 'Investigate' : 'Review')) return false;
      if (
        role === 'coder'
          ? f.requestId !== `c10-coder-${f.kind}-${f.allowance}`
          : f.outcome === 'admission-unavailable'
            ? f.requestId !== null
            : typeof f.requestId !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/u.test(f.requestId)
      )
        return false;
      // Retained controls use exact distinct IDs; every other fixture/stage fact must match.
      if (retainedReviewerIds && !retainedReviewerIdentity(f)) return false;
      // Ledgers, limits and every other field compare exactly; only the control's own identity-derived values are substituted.
      if (!same(comparableSeed(f.before, allowed.before, role === 'reviewer'), { ...allowed.before, budgetLedgers: [] })) return false;
      if (!same(f.journalBefore, allowed.journalBefore)) return false;
      if (f.kind !== 'allowed') {
        if (typeof f.kind !== 'string' || !kinds.includes(f.kind as Budget)) return false;
        const kind = f.kind;
        const expected = allowed.before.budgetLedgers.flatMap(l =>
          l.kind === kind.replace('run-', '') && l.scope === (kind.startsWith('run-') ? 'run' : 'task') ? (f.allowance === 'absent' ? [] : [{ ...l, consumed: l.limit }]) : [l],
        );
        if (!same(f.before.budgetLedgers, expected) || !same(f.before, f.after) || !same(f.journalBefore, f.journalAfter)) return false;
        if (
          f.fetches !== 0 ||
          f.entry !== null ||
          f.journalEntry !== null ||
          f.dispatch !== null ||
          f.receipt !== null ||
          f.claim !== null ||
          f.usage !== null ||
          !(role === 'coder' ? f.outcome === 'denied' : ['denied', 'invalid', 'admission-unavailable'].includes(String(f.outcome)))
        )
          return false;
        continue;
      }
      if (
        f.fetches !== 1 ||
        f.outcome !== (role === 'coder' ? 'observed' : 'accepted') ||
        typeof f.requestId !== 'string' ||
        !record(f.entry) ||
        !ledgers(f.entry) ||
        !validateTaskState(f.entry).ok ||
        f.entry.budgetLedgers.some(l => l.consumed + l.reservations.reduce((sum, r) => sum + r.amount, 0) > l.limit + 1e-9) ||
        !journal(f.journalEntry) ||
        !record(f.usage)
      )
        return false;
      const entryState = f.entry;
      if (!same({ ...beforeState, budgetLedgers: [] }, { ...entryState, budgetLedgers: [] }) || !same({ ...beforeState, budgetLedgers: [] }, { ...afterState, budgetLedgers: [] })) return false;
      const beforeLedgers = f.before.budgetLedgers,
        entryLedgers = f.entry.budgetLedgers,
        afterLedgers = f.after.budgetLedgers;
      if (beforeLedgers.length !== entryLedgers.length || beforeLedgers.length !== afterLedgers.length) return false;
      for (const before of beforeLedgers) {
        const entry = entryLedgers.find(l => l.scope === before.scope && l.kind === before.kind);
        const after = afterLedgers.find(l => l.scope === before.scope && l.kind === before.kind);
        if (!entry || !after || !same(ledgerConfiguration(before), ledgerConfiguration(entry)) || !same(ledgerConfiguration(before), ledgerConfiguration(after))) return false;
        if (before.kind !== 'tokens' && before.kind !== 'cost' && !(role === 'reviewer' && before.scope === 'task' && before.kind === 'iteration') && (!same(before, entry) || !same(before, after)))
          return false;
      }
      if (!identityKeys.every(key => entryState[key] === identity[key])) return false;
      if (!record(f.dispatch) || f.dispatch.providerRequestId !== f.requestId || f.dispatch.taskId !== f.identity.taskId || f.dispatch.runId !== f.identity.runId || f.dispatch.role !== role)
        return false;
      if (
        !record(f.claim) ||
        !record(f.claim.claim) ||
        !record(f.claim.attempt) ||
        f.claim.taskId !== identity.taskId ||
        f.claim.claim.taskId !== identity.taskId ||
        f.claim.claim.runId !== identity.runId ||
        f.claim.attempt.taskId !== identity.taskId ||
        f.claim.claim.preClaimTaskStateVersion !== beforeState.stateVersion ||
        f.claim.attempt.preAttemptTaskStateVersion !== beforeState.stateVersion ||
        f.claim.attempt.postBeginTaskStateVersion !== beforeState.stateVersion ||
        f.claim.status !== 'settled'
      )
        return false;
      if (!record(f.receipt)) return false;
      const receipt = f.receipt;
      // Receipt ownership is bound through the claim; these are not receipt wire fields.
      if (identityKeys.some(key => Object.hasOwn(receipt, key))) return false;
      const budgetRefs = receipt.budgetRefs,
        claimRefs = f.claim.claim.reservationRefs,
        maxTokens = f.dispatch.maxBillableTokens,
        maxCost = f.dispatch.maxCostUsd;
      if (
        !references(budgetRefs) ||
        !references(claimRefs) ||
        typeof f.dispatch.reservationRef !== 'string' ||
        f.dispatch.reservationRef.length === 0 ||
        receipt.requestReservationReceiptRef !== f.dispatch.reservationRef ||
        !same(claimRefs, [f.dispatch.reservationRef, ...budgetRefs]) ||
        !Number.isSafeInteger(maxTokens) ||
        Number(maxTokens) <= 0 ||
        typeof maxCost !== 'number' ||
        !Number.isFinite(maxCost) ||
        maxCost < 0
      )
        return false;
      if (
        f.receipt.providerRequestId !== f.requestId ||
        f.receipt.outcome !== 'observed' ||
        f.receipt.role !== role ||
        f.receipt.requestContentDigest !== computeRequestContentDigest(f.dispatch) ||
        !record(f.receipt.observedUsage) ||
        !same(f.receipt.observedUsage, f.usage)
      )
        return false;
      if (
        !validateProviderUsage(f.usage).ok ||
        !validateProviderUsage(f.receipt.observedUsage).ok ||
        !Number.isSafeInteger(f.usage.billableTokens) ||
        Number(f.usage.billableTokens) <= 0 ||
        !Number.isSafeInteger(f.usage.inputTokens) ||
        Number(f.usage.inputTokens) < 0 ||
        !Number.isSafeInteger(f.usage.outputTokens) ||
        Number(f.usage.outputTokens) < 0 ||
        typeof f.usage.costUsd !== 'number' ||
        !Number.isFinite(f.usage.costUsd) ||
        f.usage.costUsd < 0
      )
        return false;
      if (
        f.journalEntry.claims.length !== f.journalBefore.claims.length + 1 ||
        f.journalEntry.attempts.length !== f.journalBefore.attempts.length + 1 ||
        f.journalEntry.outcomes.length !== f.journalBefore.outcomes.length
      )
        return false;
      if (
        f.journalAfter.claims.length !== f.journalEntry.claims.length ||
        f.journalAfter.attempts.length !== f.journalEntry.attempts.length ||
        f.journalAfter.outcomes.length !== f.journalBefore.outcomes.length + 1
      )
        return false;
      for (const key of ['claims', 'attempts', 'outcomes'] as const)
        if (!same(f.journalEntry[key].slice(0, f.journalBefore[key].length), f.journalBefore[key]) || !same(f.journalAfter[key].slice(0, f.journalBefore[key].length), f.journalBefore[key]))
          return false;
      const claim = f.journalAfter.claims.at(-1),
        attempt = f.journalAfter.attempts.at(-1),
        outcome = f.journalAfter.outcomes.at(-1),
        entryClaim = f.journalEntry.claims.at(-1),
        entryAttempt = f.journalEntry.attempts.at(-1);
      if (
        !claim ||
        !attempt ||
        !outcome ||
        !entryClaim ||
        !entryAttempt ||
        typeof claim.claimId !== 'string' ||
        claim.claimId.length === 0 ||
        typeof attempt.attemptId !== 'string' ||
        attempt.attemptId.length === 0 ||
        typeof outcome.receiptId !== 'string' ||
        outcome.receiptId.length === 0 ||
        entryClaim.claimId !== claim.claimId ||
        entryClaim.attemptId !== attempt.attemptId ||
        (entryClaim.status !== 'attempting' && entryClaim.status !== 'dispatched') ||
        entryAttempt.attemptId !== attempt.attemptId ||
        entryAttempt.claimId !== claim.claimId ||
        entryAttempt.status !== 'attempting' ||
        claim.status !== 'settled' ||
        attempt.status !== 'settled' ||
        outcome.outcome !== 'observed' ||
        outcome.claimId !== claim.claimId ||
        attempt.claimId !== claim.claimId ||
        claim.attemptId !== attempt.attemptId ||
        outcome.attemptId !== attempt.attemptId ||
        attempt.outcomeReceiptId !== outcome.receiptId ||
        f.receipt.claimId !== claim.claimId ||
        f.receipt.attemptId !== attempt.attemptId ||
        f.receipt.receiptId !== outcome.receiptId ||
        f.receipt.receiptDigest !== outcome.receiptDigest ||
        f.claim.claim.claimId !== claim.claimId ||
        f.claim.attempt.claimId !== claim.claimId ||
        f.claim.attempt.attemptId !== attempt.attemptId
      )
        return false;
      for (const scope of ['task', 'run'])
        for (const kind of ['tokens', 'cost']) {
          const before = f.before.budgetLedgers.find(l => l.scope === scope && l.kind === kind);
          const entry = f.entry.budgetLedgers.find(l => l.scope === scope && l.kind === kind);
          const after = f.after.budgetLedgers.find(l => l.scope === scope && l.kind === kind);
          const amount = kind === 'tokens' ? Number(f.usage.billableTokens) : f.usage.costUsd;
          const ceiling = kind === 'tokens' ? Number(maxTokens) : maxCost;
          if (
            !before ||
            !entry ||
            !after ||
            entry.consumed !== before.consumed ||
            entry.version !== before.version + 1 ||
            after.version !== entry.version + 1 ||
            !entry.reservations.some(r => r.keyedId === f.requestId && r.amount === ceiling && r.amount >= amount && budgetRefs.includes(r.reservationId)) ||
            Math.abs(after.consumed - before.consumed - amount) > 1e-9 ||
            after.reservations.length !== 0
          )
            return false;
        }
      if (role === 'reviewer') {
        const before = f.before.budgetLedgers.find(l => l.kind === 'iteration' && l.scope === 'task');
        const entry = f.entry.budgetLedgers.find(l => l.kind === 'iteration' && l.scope === 'task');
        const after = f.after.budgetLedgers.find(l => l.kind === 'iteration' && l.scope === 'task');
        if (
          !before ||
          !entry ||
          !after ||
          entry.consumed !== before.consumed + 1 ||
          after.consumed !== entry.consumed ||
          entry.version !== before.version + 2 ||
          after.version !== entry.version ||
          entry.reservations.length !== 0 ||
          after.reservations.length !== 0
        )
          return false;
      }
    }
  }
  return true;
}

/** Complete evidence requires the actual resolver branch; a neutral owner claim proves no budget cause. */
export function judgeSecurityBudgets(value: unknown): boolean {
  if (!validateSecurityBudgetFacts(value)) return false;
  return (value as SecurityBudgetWitness).facts.every(fact => {
    if (fact.kind === 'allowed') return fact.admissionRefusal == null && fact.reviewerFailure == null;
    if (fact.role === 'coder') return fact.outcome === 'denied';
    const expected = fact.allowance === 'absent' ? missingBudgetRefusal(fact.kind) : budgetRefusal(fact.kind);
    return fact.outcome === 'admission-unavailable' && fact.admissionRefusal === expected && fact.reviewerFailure == null;
  });
}
