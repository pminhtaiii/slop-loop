import {
  type StatePort,
  type StatePortV02,
  type AdmissionContextV02,
  type ClaimReceiptV02,
  type AttemptReceiptV02,
  type AttemptOutcomeReceiptV02,
  type AttemptReconciliationReceiptV02,
  type ClaimClosureReceiptV02,
  type OutcomeRecordResultV02,
  type ReconciliationResultV02,
  type ClaimClosureResultV02,
  type ExecutorIdentityV02,
  type StateTransitionOptions,
  type TaskState,
  type TaskNode,
  type ApprovalBinding,
  type RepositoryExecutionReceiptV02,
  type ContextualApprovalVerifierV02,
  type VerificationApprovalContextV02,
  type VerificationApprovalResolutionV02,
  type CompleteApprovalBindingContextV02,
  type VerificationAuthoritySnapshotV02,
  type VerificationPolicyIdentityV02,
  type RecordVerificationApprovalRequestV02,
  type RecordVerificationApprovalResultV02,
  type SettledPatchAncestryRequestV02,
  type SettledPatchAncestryV02,
  type OpenOutcomeLookupV02,
  type ProviderUsage,
  type ReservationBundle,
  type ReservationBundleItem,
  type PortProvenance,
  type BudgetLedger,
  type ProviderRequest,
  BudgetExhaustionError,
  BudgetConflictError,
  validateTaskState,
  validateStateTransition,
  validateBudgetLedger,
  validateReservationBundle,
  validateProviderUsage,
  computeCanonicalSha256,
  validateAdmissionV02,
  validateAttemptReceiptV02,
  validateProtocolVersionProgressionV02,
  validateAttemptOutcomeReceiptV02,
  validateAttemptReconciliationReceiptV02,
  validateClaimClosureReceiptV02,
  validateApprovalBinding,
  validateOpenOutcomeLookupV02,
  validateRepositoryAdmissionV02,
  validateRepositoryExecutionReceiptV02,
  isVerificationApprovalContextV02,
  isVerificationApprovalResolutionV02,
  isRecordVerificationApprovalRequestV02,
  isVerificationAuthoritySnapshotV02,
  type DispatchConfirmationRequestV02,
  type DispatchConfirmationResultV02,
  NEUTRAL_DISPATCH_CONFIRMATION_RESULT_V02,
  parseDispatchConfirmationRequestV02,
} from '../../../../src/contracts/foundation/uc03.ts';
import type { AdmissionTrustedContextV02, PolicyAuthorityRefV02, SafeReferenceV02 } from '../../../../src/contracts/foundation/uc03/v02/ports.ts';
import type { AttemptOutcomeValidationContextV02, AttemptReconciliationValidationContextV02, ClaimClosureValidationContextV02 } from '../../../../src/contracts/foundation/uc03/v02/attempt.ts';
import type { ReviewObservationV1 } from '../../../../src/contracts/review.ts';
import {
  baselineIdentityKey,
  baselineSafeReference,
  buildInvalidatedTaskState,
  matchesSupersededBaselineRecord,
  matchesSupersededReviewBinding,
  mergeInvalidatedReferences,
  reviewCandidateKey,
  reviewSafeReference,
  type BaselineEvidenceRefCandidate,
  type SettlementInvalidationV02,
} from '../../../../src/persistence/adapters/state-port-v02-evidence-revisions.ts';
import { inspectPossibleLaunchEvidence } from '../../../../src/contracts/foundation/uc03/v02/provider-launch-evidence.ts';
import { CorruptRecordError } from '../../../../src/persistence/adapters/state-port-v02-storage.ts';
import type { BaselineEvidenceCandidate } from '../../../../src/uc03/investigation-types.ts';
import { createTestProviderAdmissionTrustedContextV02, createTestRepositoryAdmissionTrustedContextV02 } from './state-fixtures.ts';

function bindingMatchesContext(binding: ApprovalBinding, context: CompleteApprovalBindingContextV02): boolean {
  return (
    binding.actionKind === 'fix_plan' &&
    binding.taskId === context.currentTaskId &&
    binding.workspaceId === context.currentWorkspaceId &&
    binding.repositoryRevisionDigest === context.currentRepositoryRevisionDigest &&
    binding.policyId === context.currentPolicyId &&
    binding.policyVersion === context.currentPolicyVersion &&
    binding.normalizedActionDigest === context.currentNormalizedActionDigest &&
    binding.planVersion === context.currentPlanVersion &&
    binding.strategyDigest === context.currentStrategyDigest &&
    binding.baselineRef === context.currentBaselineRef &&
    computeCanonicalSha256(binding.evidenceRefs ?? []) === computeCanonicalSha256(context.currentEvidenceRefs) &&
    binding.criteriaDigest === context.currentCriteriaDigest &&
    binding.checkSetDigest === context.currentCheckSetDigest
  );
}

export class StateConflictError extends Error {
  readonly code = 'CAS_CONFLICT' as const;
  readonly details?: { readonly expectedVersion: number; readonly actualVersion: number; readonly currentVersion: number } | undefined;
  constructor(
    message: string,
    details?: {
      readonly expectedVersion: number;
      readonly actualVersion: number;
      readonly currentVersion: number;
    },
  ) {
    super(message);
    this.name = 'StateConflictError';
    this.details = details;
  }
}

export interface MemoryStatePortOptions {
  readonly transitionContexts?: Readonly<Record<number, NonNullable<StateTransitionOptions['trusted']>>> | undefined;
  /** Controlled owner lookup for trusted transition context; this callback must be a synchronous map read. */
  readonly transitionContextFor?: ((next: Readonly<TaskState>) => NonNullable<StateTransitionOptions['trusted']> | undefined) | undefined;
  readonly initialBundles?: Readonly<Record<string, ReservationBundle>> | undefined;
  readonly reconciliationUsage?: Readonly<Record<string, ProviderUsage>> | undefined;
  readonly initialTaskState?: TaskState | undefined;
  readonly initialLedgers?: readonly BudgetLedger[] | undefined;
  readonly initialStoredRequests?: readonly ProviderRequest[] | undefined;
  readonly currentTaskId?: string | undefined;
  readonly currentRunId?: string | undefined;
  readonly neutral?: boolean | undefined;
}

export class MemoryStatePort implements StatePort {
  readonly provenance: PortProvenance = 'mock';

  protected readonly tasks = new Map<string, TaskState>();
  protected readonly checkpoints = new Map<string, TaskState>();
  protected readonly ledgers = new Map<string, BudgetLedger>();
  protected readonly ledgerIdentities = new Map<string, string>();
  protected readonly reservationIds: Record<string, string> = {};
  protected readonly reservationBundles = new Map<string, ReservationBundle>();
  protected readonly storedRequests = new Map<string, ProviderRequest>();

  protected readonly transitionContexts: Readonly<Record<number, NonNullable<StateTransitionOptions['trusted']>>>;
  private readonly transitionContextFor?: MemoryStatePortOptions['transitionContextFor'];
  protected readonly reconciliationUsage: Readonly<Record<string, ProviderUsage>>;
  protected readonly uncertain = new Set<string>();
  protected readonly terminal = new Map<string, ProviderUsage>();

  protected currentTaskId?: string | undefined;
  protected currentRunId?: string | undefined;

  constructor(options?: MemoryStatePortOptions) {
    for (const key of Object.keys(options?.transitionContexts ?? {})) {
      if (!Number.isSafeInteger(Number(key)) || Number(key) < 1 || String(Number(key)) !== key) throw new Error('Transition script requires exact positive safe-integer versions');
    }
    this.transitionContexts = structuredClone(options?.transitionContexts ?? {});
    this.transitionContextFor = options?.transitionContextFor;
    this.reconciliationUsage = structuredClone(options?.reconciliationUsage ?? {});
    if (options?.initialTaskState) {
      const val = validateTaskState(options.initialTaskState);
      if (!val.ok) {
        throw new Error(`Invalid initial task state: ${val.errors.map(e => e.message).join(', ')}`);
      }
      const cloned = structuredClone(val.value);
      this.tasks.set(cloned.taskId, cloned);
      this.checkpoints.set(cloned.taskId, structuredClone(cloned));
      this.currentTaskId = cloned.taskId;
      this.currentRunId = cloned.runId;

      if (cloned.budgetLedgers) {
        for (const l of cloned.budgetLedgers) {
          const lVal = validateBudgetLedger(l);
          if (lVal.ok) {
            const key = `${l.scope}:${l.kind}`;
            if (this.ledgers.has(key)) throw new Error('Duplicate ledger identity');
            this.ledgers.set(key, structuredClone(lVal.value));
            const id = `ledger-${l.scope}-${l.kind}`;
            this.ledgerIdentities.set(key, id);
          }
        }
      }
    }

    if (options?.initialLedgers) {
      for (const l of options.initialLedgers) {
        const lVal = validateBudgetLedger(l);
        if (!lVal.ok) {
          throw new Error(`Invalid initial ledger: ${lVal.errors.map(e => e.message).join(', ')}`);
        }
        const key = `${l.scope}:${l.kind}`;
        if (this.ledgers.has(key)) throw new Error('Duplicate ledger identity');
        this.ledgers.set(key, structuredClone(lVal.value));
        const id = `ledger-${l.scope}-${l.kind}`;
        this.ledgerIdentities.set(key, id);
      }
    }

    const restoredReservationIds = new Set<string>();
    for (const [key, ledger] of this.ledgers) {
      for (const reservation of ledger.reservations) {
        if (restoredReservationIds.has(reservation.reservationId)) throw new Error('Duplicate restored reservation identity');
        restoredReservationIds.add(reservation.reservationId);
        this.reservationIds[this.ledgerIdentities.get(key) ?? `ledger-${key}`] = reservation.reservationId;
      }
    }
    if (options?.initialStoredRequests) {
      for (const req of options.initialStoredRequests) {
        if (this.storedRequests.has(req.providerRequestId)) throw new Error('Duplicate stored request identity');
        this.storedRequests.set(req.providerRequestId, structuredClone(req));
      }
    }

    for (const [requestId, bundle] of Object.entries(options?.initialBundles ?? {})) {
      const checked = validateReservationBundle(bundle);
      const restoredItems = [...this.ledgers.values()].flatMap(ledger => ledger.reservations.filter(res => res.keyedId === requestId));
      if (
        !checked.ok ||
        restoredItems.length !== bundle.reservations.length ||
        bundle.taskId !== (options?.currentTaskId ?? this.currentTaskId) ||
        bundle.runId !== (options?.currentRunId ?? this.currentRunId) ||
        !bundle.reservations.every(item => {
          const ledger = this.ledgers.get(`${item.scope}:${item.kind}`);
          return (
            item.requestId === requestId &&
            item.ledgerIdentity === this.ledgerIdentities.get(`${item.scope}:${item.kind}`) &&
            ledger?.configurationId === item.configurationId &&
            ledger.version === item.version &&
            ledger.reservations.some(res => res.keyedId === requestId && res.amount === item.amount && res.reservationId === `${bundle.bundleId}:${item.ledgerIdentity}`)
          );
        })
      )
        throw new Error('Restored bundle does not match current ledger receipts');
      if ([...this.reservationBundles.values()].some(old => old.bundleId === bundle.bundleId || old.transactionRef === bundle.transactionRef)) throw new Error('Restored bundle identity collision');
      this.reservationBundles.set(requestId, structuredClone(bundle));
    }
    for (const req of this.storedRequests.values()) {
      if (req.dispatchState === 'uncertain') this.uncertain.add(req.providerRequestId);
      if (req.dispatchState === 'settled') {
        if (!req.observedUsage) throw new Error('Settled restore requires usage');
        this.terminal.set(req.providerRequestId, structuredClone(req.observedUsage));
      }
    }
    if (options?.currentTaskId) {
      if (this.currentTaskId && this.currentTaskId !== options.currentTaskId) throw new Error('Task identity mismatch');
      this.currentTaskId = options.currentTaskId;
    }
    if (options?.currentRunId) {
      if (this.currentRunId && this.currentRunId !== options.currentRunId) throw new Error('Run change unsupported by this mock');
      this.currentRunId = options.currentRunId;
    }
  }

  internalSetTask(state: TaskState): void {
    const cloned = structuredClone(state);
    this.tasks.set(cloned.taskId, cloned);
  }

  internalSetLedger(ledger: BudgetLedger): void {
    const key = `${ledger.scope}:${ledger.kind}`;
    this.ledgers.set(key, structuredClone(ledger));
    const id = this.ledgerIdentities.get(key) ?? `ledger-${key}`;
    const latest = ledger.reservations.at(-1);
    if (latest) this.reservationIds[id] = latest.reservationId;
    else Reflect.deleteProperty(this.reservationIds, id);
  }

  getLedgers(): readonly BudgetLedger[] {
    return Array.from(this.ledgers.values()).map(l => structuredClone(l));
  }

  getLedgerIdentities(): readonly string[] {
    return Array.from(this.ledgers.keys()).map(k => this.ledgerIdentities.get(k) ?? `ledger-${k}`);
  }

  getReservationIds(): Readonly<Record<string, string>> {
    return structuredClone(this.reservationIds);
  }

  getStoredRequests(): readonly ProviderRequest[] {
    return Array.from(this.storedRequests.values()).map(r => structuredClone(r));
  }

  async loadTask(taskId: string): Promise<TaskState | null> {
    const task = this.tasks.get(taskId);
    if (!task) return null;
    return structuredClone({ ...task, budgetLedgers: this.getLedgers() });
  }

  async transition(state: TaskState, expectedVersion: number): Promise<TaskState> {
    const val = validateTaskState(state);
    if (!val.ok) {
      throw new Error(`Invalid transition state: ${val.errors.map(e => e.message).join(', ')}`);
    }

    const prior = this.tasks.get(state.taskId);
    if (!prior) {
      if (expectedVersion === 0 && state.stateVersion === 1) {
        if (this.tasks.size > 0 || (this.currentTaskId && this.currentTaskId !== state.taskId) || (this.currentRunId && this.currentRunId !== state.runId))
          throw new Error('Only the configured task/run is supported');
        if (this.ledgers.size && computeCanonicalSha256(state.budgetLedgers) !== computeCanonicalSha256(this.getLedgers())) throw new StateConflictError('Stale creation accounting');
        const staged = new Map<string, BudgetLedger>();
        for (const ledger of state.budgetLedgers ?? []) {
          const key = `${ledger.scope}:${ledger.kind}`;
          if (staged.has(key)) throw new Error('Duplicate ledger identity');
          staged.set(key, structuredClone(ledger));
        }
        for (const [key, ledger] of staged) {
          this.ledgers.set(key, ledger);
          this.ledgerIdentities.set(key, `ledger-${ledger.scope}-${ledger.kind}`);
        }
        this.currentTaskId = state.taskId;
        this.currentRunId = state.runId;
        const saved = structuredClone(val.value);
        this.tasks.set(state.taskId, saved);
        return structuredClone(saved);
      }
      throw new StateConflictError(`Task ${state.taskId} not found`);
    }

    if (expectedVersion !== prior.stateVersion || state.stateVersion !== expectedVersion + 1) {
      throw new StateConflictError(`CAS conflict: expected stateVersion ${prior.stateVersion + 1}, got ${state.stateVersion} (expectedVersion: ${expectedVersion})`, {
        expectedVersion,
        actualVersion: state.stateVersion,
        currentVersion: prior.stateVersion,
      });
    }

    if (computeCanonicalSha256(state.budgetLedgers) !== computeCanonicalSha256(this.getLedgers())) throw new StateConflictError('Transition must retain current authoritative accounting');
    const currentPrior = {
      ...prior,
      budgetLedgers: prior.budgetLedgers?.map(ledger => {
        if (ledger.kind !== 'tokens' && ledger.kind !== 'token' && ledger.kind !== 'cost') return ledger;
        let consumed = ledger.consumed;
        const reservations = ledger.reservations.filter(reservation => {
          const usage = this.terminal.get(reservation.keyedId);
          if (!usage) return true;
          consumed += ledger.kind === 'cost' ? usage.costUsd : (usage.billableTokens ?? usage.inputTokens + usage.outputTokens);
          return false;
        });
        return { ...ledger, consumed, reservations };
      }),
    };
    const isCompletionTransition = state.node === 'Deliver' && state.outcome === 'COMPLETED';
    const dynamicTransitionContext = this.transitionContextFor?.(structuredClone(state));
    const trusted =
      isCompletionTransition && this.transitionContextFor !== undefined
        ? dynamicTransitionContext === undefined
          ? undefined
          : structuredClone(dynamicTransitionContext)
        : dynamicTransitionContext === undefined
          ? this.transitionContexts[state.stateVersion]
          : structuredClone(dynamicTransitionContext);
    const transitionRes = validateStateTransition(currentPrior, state, { allowSameNode: false, trusted });
    if (!transitionRes.ok) {
      const isCas = transitionRes.errors.some(e => e.code === 'CAS_CONFLICT');
      if (isCas) {
        throw new StateConflictError(transitionRes.errors.map(e => e.message).join(', '), {
          expectedVersion,
          actualVersion: state.stateVersion,
          currentVersion: prior.stateVersion,
        });
      }
      throw new Error(`State transition validation failed: ${transitionRes.errors.map(e => `${e.path}: ${e.message}`).join(', ')}`);
    }

    if (state.runId !== prior.runId) throw new Error('Run changes are unsupported by this finite mock');
    const saved = structuredClone({ ...transitionRes.value, budgetLedgers: this.getLedgers() });
    this.tasks.set(state.taskId, saved);
    return structuredClone(saved);
  }

  async reserve(scope: 'task' | 'run', kind: string, amount: number, actionId: string): Promise<string> {
    if (this.uncertain.has(actionId) || this.terminal.has(actionId) || this.reservationBundles.has(actionId)) throw new BudgetConflictError('Terminal or bundled action cannot reserve');
    if (!actionId.trim()) throw new Error('Empty action identity');
    if (!Number.isFinite(amount) || amount <= 0) {
      throw new Error(`Reservation amount must be a finite positive number: ${amount}`);
    }
    if (kind !== 'cost' && !Number.isSafeInteger(amount)) {
      throw new Error(`Reservation count amount must be a safe integer: ${amount}`);
    }

    const key = `${scope}:${kind}`;
    const ledger = this.ledgers.get(key);
    if (!ledger) {
      throw new Error(`Ledger not found for scope "${scope}" and kind "${kind}"`);
    }

    const existing = ledger.reservations.find(r => r.keyedId === actionId);
    if (existing) {
      if (existing.amount === amount) {
        return existing.reservationId;
      }
      throw new BudgetConflictError(`Conflicting reservation for action ${actionId}: existing amount ${existing.amount} !== requested ${amount}`, { scope, kind, version: ledger.version });
    }

    const reservedSum = ledger.reservations.reduce((sum, r) => sum + r.amount, 0);
    const available = ledger.limit - ledger.consumed - reservedSum;
    if (available < amount) {
      throw new BudgetExhaustionError(
        `Budget exhausted on ${scope} ${kind} ledger (limit: ${ledger.limit}, consumed: ${ledger.consumed}, reserved: ${reservedSum}, requested: ${amount}, available: ${available})`,
        { scope, kind, limit: ledger.limit, requested: amount },
      );
    }

    const reservationId = `res-${scope}-${kind}-${actionId}`;
    const updatedLedger: BudgetLedger = {
      ...ledger,
      reservations: [...ledger.reservations, { reservationId, keyedId: actionId, amount }],
      version: ledger.version + 1,
    };

    const val = validateBudgetLedger(updatedLedger);
    if (!val.ok) {
      throw new Error(`Updated ledger validation failed: ${val.errors.map(e => e.message).join(', ')}`);
    }

    this.ledgers.set(key, updatedLedger);
    const ledgerId = this.ledgerIdentities.get(key) ?? `ledger-${key}`;
    this.reservationIds[ledgerId] = reservationId;

    return reservationId;
  }

  async reserveMany(
    reservations: readonly {
      readonly scope: 'task' | 'run';
      readonly kind: string;
      readonly amount: number;
    }[],
    requestId: string,
    transactionRef?: string,
  ): Promise<ReservationBundle> {
    if (!requestId || typeof requestId !== 'string' || !requestId.trim()) {
      throw new Error('reserveMany requires a valid non-empty requestId');
    }

    if (!this.currentTaskId || !this.currentRunId) throw new Error('Explicit task/run identity required');
    const txRef = transactionRef ?? `tx-${requestId}`;
    const bundleId = transactionRef ? `bundle-${transactionRef}` : `bundle-${requestId}`;
    if (!txRef.trim()) throw new Error('Empty transaction identity');
    const seenKeys = new Set<string>();
    for (const item of reservations) {
      const key = `${item.scope}:${item.kind}`;
      if (seenKeys.has(key)) throw new BudgetConflictError('Duplicate reservation item');
      seenKeys.add(key);
    }
    if (this.terminal.has(requestId) || this.uncertain.has(requestId)) throw new BudgetConflictError('Terminal or uncertain request cannot reserve');
    const existingBundle = this.reservationBundles.get(requestId);
    if (existingBundle) {
      if (
        existingBundle.transactionRef !== txRef ||
        existingBundle.reservations.length !== reservations.length ||
        !reservations.every(item => existingBundle.reservations.some(old => old.scope === item.scope && old.kind === item.kind && old.amount === item.amount))
      ) {
        throw new BudgetConflictError('Conflicting bundle identity');
      }
      return structuredClone(existingBundle);
    }
    if ([...this.reservationBundles.values()].some(bundle => bundle.transactionRef === txRef || bundle.bundleId === bundleId)) throw new BudgetConflictError('Transaction identity collision');
    if ([...this.ledgers.values()].some(ledger => ledger.reservations.some(res => res.keyedId === requestId))) throw new BudgetConflictError('Existing reservation identity collision');

    for (const item of reservations) {
      const key = `${item.scope}:${item.kind}`;
      const ledger = this.ledgers.get(key);
      if (!ledger) {
        throw new Error(`Ledger not found for scope "${item.scope}" and kind "${item.kind}"`);
      }
      if (!Number.isFinite(item.amount) || item.amount <= 0) {
        throw new Error(`Reservation amount must be a finite positive number: ${item.amount}`);
      }
      if (item.kind !== 'cost' && !Number.isSafeInteger(item.amount)) {
        throw new Error(`Reservation count amount must be a safe integer: ${item.amount}`);
      }

      const reservedSum = ledger.reservations.reduce((sum, r) => sum + r.amount, 0);
      const available = ledger.limit - ledger.consumed - reservedSum;
      if (available < item.amount) {
        throw new BudgetExhaustionError(
          `Budget exhausted on ${item.scope} ${item.kind} ledger (limit: ${ledger.limit}, consumed: ${ledger.consumed}, reserved: ${reservedSum}, requested: ${item.amount}, available: ${available})`,
          { scope: item.scope, kind: item.kind, limit: ledger.limit, requested: item.amount },
        );
      }
    }

    const bundleItems: ReservationBundleItem[] = [];
    const staged = new Map<string, BudgetLedger>();
    const stagedIds: Record<string, string> = {};

    for (const item of reservations) {
      const key = `${item.scope}:${item.kind}`;
      const ledger = this.ledgers.get(key);
      if (!ledger) {
        throw new Error(`Ledger not found for scope "${item.scope}" and kind "${item.kind}"`);
      }
      const ledgerIdentity = this.ledgerIdentities.get(key) ?? `ledger-${item.scope}-${item.kind}`;
      const reservationId = `${bundleId}:${ledgerIdentity}`;
      const newVersion = ledger.version + 1;

      const updatedLedger: BudgetLedger = {
        ...ledger,
        reservations: [...ledger.reservations, { reservationId, keyedId: requestId, amount: item.amount }],
        version: newVersion,
      };

      const val = validateBudgetLedger(updatedLedger);
      if (!val.ok) {
        throw new Error(`Atomic ledger validation failed: ${val.errors.map(e => e.message).join(', ')}`);
      }

      staged.set(key, updatedLedger);
      stagedIds[ledgerIdentity] = reservationId;

      bundleItems.push({
        ledgerIdentity,
        scope: item.scope,
        kind: item.kind,
        configurationId: ledger.configurationId,
        version: newVersion,
        requestId,
        amount: item.amount,
      });
    }

    const bundle: ReservationBundle = {
      bundleId,
      transactionRef: txRef,
      taskId: this.currentTaskId,
      runId: this.currentRunId,
      reservations: bundleItems,
    };

    const bundleValidation = validateReservationBundle(bundle);
    if (!bundleValidation.ok) {
      throw new Error(`Generated bundle invalid: ${bundleValidation.errors.map(e => e.message).join(', ')}`);
    }

    for (const [key, ledger] of staged) this.ledgers.set(key, ledger);
    Object.assign(this.reservationIds, stagedIds);
    this.reservationBundles.set(requestId, bundle);
    return structuredClone(bundle);
  }

  async settle(actionId: string, observed: ProviderUsage): Promise<void> {
    const val = validateProviderUsage(observed);
    if (!val.ok) {
      throw new Error(`Invalid observed provider usage: ${val.errors.map(e => e.message).join(', ')}`);
    }

    const usage = val.value;
    const priorUsage = this.terminal.get(actionId);
    if (priorUsage) {
      if (computeCanonicalSha256(priorUsage) === computeCanonicalSha256(usage)) return;
      throw new BudgetConflictError('Conflicting terminal settlement');
    }
    const staged = new Map<string, BudgetLedger>();
    let matchedReservations = 0;

    for (const [key, ledger] of this.ledgers.entries()) {
      const matchingRes = ledger.reservations.find(r => r.keyedId === actionId);
      if (matchingRes) {
        matchedReservations++;
        const remaining = ledger.reservations.filter(r => r.keyedId !== actionId);
        let consumedIncrement = 0;

        if (ledger.kind === 'tokens' || ledger.kind === 'token') {
          consumedIncrement = usage.billableTokens ?? usage.inputTokens + usage.outputTokens;
        } else if (ledger.kind === 'cost') {
          consumedIncrement = usage.costUsd;
        } else {
          consumedIncrement = matchingRes.amount;
        }

        const updatedLedger: BudgetLedger = {
          ...ledger,
          consumed: ledger.consumed + consumedIncrement,
          reservations: remaining,
          version: ledger.version + 1,
        };

        const ledgerVal = validateBudgetLedger(updatedLedger);
        if (!ledgerVal.ok) {
          throw new Error(`Settled ledger validation failed: ${ledgerVal.errors.map(e => e.message).join(', ')}`);
        }
        staged.set(key, updatedLedger);
      }
    }

    if (matchedReservations === 0) {
      throw new Error(`No reservation found to settle for actionId: ${actionId}`);
    }

    for (const [key, ledger] of staged) this.ledgers.set(key, ledger);
    this.terminal.set(actionId, structuredClone(usage));
    this.uncertain.delete(actionId);
    const storedReq = this.storedRequests.get(actionId);
    if (storedReq) {
      this.storedRequests.set(actionId, {
        ...storedReq,
        dispatchState: 'settled',
        observedUsage: usage,
      });
    }
  }

  async reconcileUncertain(
    requestId: string,
    reconciliation: {
      readonly observedUsage?: ProviderUsage | undefined;
      readonly reason: string;
    },
  ): Promise<void> {
    if (!reconciliation.reason || typeof reconciliation.reason !== 'string' || !reconciliation.reason.trim()) {
      throw new Error('reconcileUncertain requires a non-empty reason explaining the outcome');
    }

    if (reconciliation.observedUsage !== undefined) {
      const scripted = this.reconciliationUsage[requestId];
      if (!scripted || computeCanonicalSha256(scripted) !== computeCanonicalSha256(reconciliation.observedUsage)) throw new Error('Unscripted reconciliation evidence');
      await this.settle(requestId, reconciliation.observedUsage);
      const req = this.storedRequests.get(requestId);
      if (req) {
        this.storedRequests.set(requestId, {
          ...req,
          dispatchState: 'settled',
          observedUsage: reconciliation.observedUsage,
        });
      }
    } else {
      if (this.terminal.has(requestId)) throw new BudgetConflictError('Terminal request cannot become uncertain');
      if (![...this.ledgers.values()].some(ledger => ledger.reservations.some(res => res.keyedId === requestId))) throw new Error('Unknown reconciliation request');
      this.uncertain.add(requestId);
      const req = this.storedRequests.get(requestId);
      if (req) {
        this.storedRequests.set(requestId, {
          ...req,
          dispatchState: 'uncertain',
          uncertainReason: reconciliation.reason,
        });
      }
    }
  }

  async checkpoint(state: TaskState): Promise<void> {
    const val = validateTaskState(state);
    if (!val.ok) {
      throw new Error(`Invalid checkpoint state: ${val.errors.map(e => e.message).join(', ')}`);
    }
    const prior = this.tasks.get(state.taskId);
    if (!prior) throw new Error('Checkpoint requires an existing task');
    if (computeCanonicalSha256(state.budgetLedgers) !== computeCanonicalSha256(this.getLedgers())) throw new StateConflictError('Stale checkpoint accounting');
    if (state.stateVersion === prior.stateVersion) {
      const current = { ...prior, budgetLedgers: this.getLedgers() };
      if (computeCanonicalSha256(state) !== computeCanonicalSha256(current)) throw new StateConflictError('Conflicting same-version checkpoint');
      this.checkpoints.set(state.taskId, structuredClone(current));
      return;
    }
    await this.transition(state, prior.stateVersion);
    const saved = this.tasks.get(state.taskId);
    if (!saved) throw new Error('Missing transitioned task');
    this.checkpoints.set(state.taskId, structuredClone(saved));
  }

  async recover(taskId: string): Promise<TaskState> {
    const cp = this.checkpoints.get(taskId);
    if (!cp) {
      throw new Error(`No checkpoint found for task ${taskId}`);
    }

    const currentLedgers = this.getLedgers();
    const recovered: TaskState = {
      ...cp,
      budgetLedgers: currentLedgers.length > 0 ? currentLedgers : cp.budgetLedgers,
    };

    const val = validateTaskState(recovered);
    if (!val.ok) {
      throw new Error(`Recovered task state invalid: ${val.errors.map(e => e.message).join(', ')}`);
    }
    return structuredClone(val.value);
  }
}

/* ------------------------------------------------------------------
 * UC-03 v0.2.0 StatePortV02 Neutral RED Scaffolding (T041)
 * ------------------------------------------------------------------ */

export const NEUTRAL_CLAIM_RECEIPT_V02: ClaimReceiptV02 = Object.freeze({
  claimId: '',
  claimDigest: '',
  taskId: '',
  runId: '',
  subjectKind: 'repository-action',
  planApplicability: 'pre-plan-diagnostic',
  preClaimTaskStateVersion: 0,
  preClaimControlVersion: 0,
  postClaimControlVersion: 0,
  epoch: 0,
  status: 'claimed',
  reservationRefs: Object.freeze([]),
});

export const NEUTRAL_ATTEMPT_RECEIPT_V02: AttemptReceiptV02 = Object.freeze({
  attemptId: '',
  claimId: '',
  taskId: '',
  executorIdentity: Object.freeze({
    adapterIdentity: '',
    processIncarnation: '',
    fencingGeneration: 0,
    payloadDigest: '',
  }),
  preAttemptTaskStateVersion: 0,
  postBeginTaskStateVersion: 0,
  preAttemptControlVersion: 0,
  postBeginControlVersion: 0,
  epoch: 0,
  status: 'attempting',
});

export const NEUTRAL_OUTCOME_RECORD_RESULT_V02: OutcomeRecordResultV02 = Object.freeze({
  outcome: 'uncertain',
  receiptId: '',
});

export const NEUTRAL_RECONCILIATION_RESULT_V02: ReconciliationResultV02 = Object.freeze({
  outcome: 'blocked',
  receiptId: '',
});

export const NEUTRAL_CLAIM_CLOSURE_RESULT_V02: ClaimClosureResultV02 = Object.freeze({
  closed: false,
  receiptId: '',
});

export function isNeutralClaimReceiptV02(receipt: ClaimReceiptV02): boolean {
  return receipt === NEUTRAL_CLAIM_RECEIPT_V02 || receipt.claimId === '' || receipt.claimDigest === '';
}

export function isNeutralAttemptReceiptV02(receipt: AttemptReceiptV02): boolean {
  return receipt === NEUTRAL_ATTEMPT_RECEIPT_V02 || receipt.attemptId === '' || receipt.claimId === '';
}

export function isNeutralOutcomeRecordResultV02(result: OutcomeRecordResultV02): boolean {
  return result === NEUTRAL_OUTCOME_RECORD_RESULT_V02 || (result.outcome === 'uncertain' && result.receiptId === '');
}

export function isNeutralReconciliationResultV02(result: ReconciliationResultV02): boolean {
  return result === NEUTRAL_RECONCILIATION_RESULT_V02 || (result.outcome === 'blocked' && result.receiptId === '');
}

export function isNeutralClaimClosureResultV02(result: ClaimClosureResultV02): boolean {
  return result === NEUTRAL_CLAIM_CLOSURE_RESULT_V02 || (!result.closed && result.receiptId === '');
}

interface StoredClaimRecordV02 {
  readonly receipt: ClaimReceiptV02;
  readonly context: AdmissionContextV02;
  readonly taskSnapshot: TaskState;
  readonly authorityRef: PolicyAuthorityRefV02;
  readonly trustedAdmissionContext: AdmissionTrustedContextV02;
  status: 'claimed' | 'attempting' | 'dispatched' | 'outcome-recorded' | 'settled' | 'uncertain' | 'observed-unsettled' | 'closed';
  attemptId?: string | undefined;
  dispatchConfirmed?: true | undefined;
  possibleLaunch?: true | undefined;
  settlementResult?: (OutcomeRecordResultV02 & { readonly outcome: 'settled' }) | undefined;
}

interface StoredAttemptRecordV02 {
  readonly receipt: AttemptReceiptV02;
  readonly claimId: string;
  status: 'attempting' | 'dispatched' | 'outcome-recorded' | 'settled' | 'uncertain' | 'observed-unsettled';
  dispatchConfirmed?: true | undefined;
  possibleLaunch?: true | undefined;
  outcomeReceiptId?: string | undefined;
}

export type MemoryTaskControlModeV02 = 'runnable' | 'paused' | 'rejected' | 'ended' | 'recovery';

export interface MemoryAuthorityPublicationReceiptV02 {
  readonly schemaVersion: 'uc05-approval/0.2-draft';
  readonly publicationId: string;
  readonly publicationDigest: string;
  readonly authorityRef: PolicyAuthorityRefV02;
  readonly generation: number;
  readonly status: 'published' | 'stale' | 'conflict';
}

export interface MemoryFenceProofV02 {
  readonly claimId: string;
  readonly claimDigest: string;
  readonly taskId: string;
  readonly recipientIdentity: ExecutorIdentityV02;
  readonly fencedExecutorIdentity: ExecutorIdentityV02;
  readonly fencingGeneration: number;
  readonly proofRef: SafeReferenceV02;
  readonly adapterEvidenceRefs: readonly SafeReferenceV02[];
  readonly holdRef: string;
  readonly controlVersion: number;
  readonly epoch: number;
}

export interface MemoryJournalSnapshotV02 {
  readonly controlVersion: number;
  readonly epoch: number;
  readonly mode: MemoryTaskControlModeV02;
  readonly holdRef: string | null;
  readonly holdEventDigest: string | null;
  readonly activeClaimId: string | null;
  readonly activeAuthorityRef: PolicyAuthorityRefV02 | null;
  readonly claims: readonly { readonly claimId: string; readonly status: string; readonly attemptId: string | null }[];
  readonly attempts: readonly { readonly attemptId: string; readonly claimId: string; readonly status: string; readonly outcomeReceiptId: string | null }[];
  readonly outcomes: readonly { readonly receiptId: string; readonly claimId: string; readonly attemptId: string; readonly outcome: string; readonly receiptDigest: string }[];
  readonly reconciliations: readonly {
    readonly reconciliationId: string;
    readonly claimId: string;
    readonly attemptId: string;
    readonly predecessorReceiptId: string;
    readonly receiptDigest: string;
  }[];
  readonly closures: readonly { readonly receiptId: string; readonly claimId: string; readonly receiptDigest: string }[];
  readonly authorityPublications: readonly { readonly publicationId: string; readonly publicationDigest: string; readonly generation: number }[];
  readonly controlEventRefs: readonly string[];
  readonly fenceProofs: readonly {
    readonly claimId: string;
    readonly proofRef: SafeReferenceV02;
    readonly fencingGeneration: number;
    readonly holdRef: string;
    readonly controlVersion: number;
    readonly epoch: number;
  }[];
  readonly recoveryEvidencePredecessorReceiptIds: readonly string[];
  readonly fencedIncarnations: readonly string[];
}

export interface MemoryRecoveryEvidenceV02 {
  readonly predecessorReceiptId: string;
  readonly effectEvidenceRef: SafeReferenceV02;
  readonly accountingEvidenceRefs: readonly SafeReferenceV02[];
  readonly observedUsage?: ProviderUsage | undefined;
  readonly observedRevisionDigest?: string | undefined;
  readonly invalidatedEvidence?: readonly SafeReferenceV02[] | undefined;
}

interface MemoryControlEventV02 {
  readonly eventRef: string;
  readonly taskId: string;
  readonly runId: string;
  readonly taskStateVersion: number;
  readonly eventKind: 'pause' | 'denial' | 'resume' | 'ended' | 'recovery';
  readonly mode: MemoryTaskControlModeV02;
  readonly controlVersion: number;
  readonly epoch: number;
  readonly digest: string;
}

interface MemoryReservationSpecV02 {
  readonly scope: 'task' | 'run';
  readonly kind: string;
  readonly amount: number;
  readonly reservationId: string;
  readonly keyedId: string;
}

type VerificationApprovalReplayScopeV02 = Pick<RecordVerificationApprovalRequestV02, 'workspaceId' | 'repositoryId' | 'expectedPlanVersion'>;

export interface MemoryReviewObservationInputV02 {
  readonly observation: ReviewObservationV1;
  readonly observationDigest?: string | undefined;
  readonly idempotencyKey: string;
}

export interface MemoryStatePortV02Options extends MemoryStatePortOptions {
  readonly initialControlVersion?: number | undefined;
  readonly initialEpoch?: number | undefined;
  readonly initialMode?: MemoryTaskControlModeV02 | undefined;
  readonly initialAuthorityRef?: PolicyAuthorityRefV02 | undefined;
  readonly verificationApprovalVerifier?: ContextualApprovalVerifierV02 | undefined;
  readonly initialBaselineEvidence?: readonly BaselineEvidenceCandidate[] | undefined;
  readonly initialReviewObservations?: readonly MemoryReviewObservationInputV02[] | undefined;
}

export class MemoryStatePortV02 implements StatePortV02 {
  readonly provenance: PortProvenance = 'mock';
  readonly executionGuardApiVersion = '0.2.0' as const;
  private readonly underlying: MemoryStatePort;
  private readonly neutral: boolean;
  private currentControlVersion: number;
  private currentEpoch: number;
  private mode: MemoryTaskControlModeV02;
  private holdRef: string | null;
  private activeAuthorityRef: PolicyAuthorityRefV02 | null;
  private readonly verificationApprovalVerifier?: ContextualApprovalVerifierV02 | undefined;
  private readonly verificationApprovalOperations = new Map<
    string,
    {
      readonly scope: VerificationApprovalReplayScopeV02;
      readonly operation: Promise<RecordVerificationApprovalResultV02>;
    }
  >();
  private readonly verificationApprovalResults = new Map<
    string,
    {
      readonly scope: VerificationApprovalReplayScopeV02;
      readonly result: RecordVerificationApprovalResultV02;
    }
  >();
  private readonly claims = new Map<string, StoredClaimRecordV02>();
  private activeClaimId?: string | undefined;
  private readonly attempts = new Map<string, StoredAttemptRecordV02>();
  private readonly outcomeReceipts = new Map<string, AttemptOutcomeReceiptV02>();
  private readonly reconciliationReceipts = new Map<string, AttemptReconciliationReceiptV02>();
  private readonly claimClosureReceipts = new Map<string, ClaimClosureReceiptV02>();
  private readonly publications = new Map<string, MemoryAuthorityPublicationReceiptV02>();
  private readonly controlEvents = new Map<string, MemoryControlEventV02>();
  private readonly fenceProofs = new Map<string, MemoryFenceProofV02>();
  private readonly recoveryEvidence = new Map<string, MemoryRecoveryEvidenceV02>();
  private readonly fenceAfterAttempt = new Map<string, boolean>();
  private readonly fencedActors = new Map<string, number>();
  private readonly fencedIncarnationKeys = new Set<string>();
  private readonly baselineRecords = new Map<string, BaselineEvidenceRefCandidate>();
  private readonly reviewRecords = new Map<string, { readonly observation: ReviewObservationV1; readonly observationDigest: string }>();
  private readonly reviewDiscovery = new Map<string, { readonly binding: ReviewObservationV1['binding']; readonly observationDigest: string }>();
  private readonly reviewIdempotencyKeys = new Map<string, string>();
  private readonly settlementInvalidations = new Map<string, SettlementInvalidationV02>();
  private lockTail: Promise<void> = Promise.resolve();

  constructor(options?: MemoryStatePortV02Options) {
    this.underlying = new MemoryStatePort(options);
    this.neutral = options?.neutral ?? false;
    this.currentControlVersion = options?.initialControlVersion ?? 0;
    this.currentEpoch = options?.initialEpoch ?? 0;
    this.mode = options?.initialMode ?? 'runnable';
    this.holdRef = this.mode === 'runnable' ? null : 'initial-hold';
    this.activeAuthorityRef = options?.initialAuthorityRef ? structuredClone(options.initialAuthorityRef) : null;
    this.verificationApprovalVerifier = options?.verificationApprovalVerifier;
    if (this.holdRef) {
      const initialTask = options?.initialTaskState;
      this.controlEvents.set(
        this.holdRef,
        this.controlEvent(
          this.holdRef,
          initialTask?.taskId ?? options?.currentTaskId ?? '',
          initialTask?.runId ?? '',
          initialTask?.stateVersion ?? 0,
          this.mode,
          this.currentControlVersion,
          this.currentEpoch,
        ),
      );
    }
    for (const candidate of options?.initialBaselineEvidence ?? []) this.seedBaselineEvidence(candidate);
    for (const item of options?.initialReviewObservations ?? []) this.seedReviewObservation(item);
  }

  seedBaselineEvidence(content: BaselineEvidenceCandidate): SafeReferenceV02 {
    const cloned = structuredClone(content);
    const keyHash = baselineIdentityKey(cloned.taskId, cloned.workspaceId, cloned.repositoryId);
    const evidenceId = `uc04-baseline://${keyHash}`;
    const contentDigest = computeCanonicalSha256(cloned);
    this.baselineRecords.set(keyHash, { evidenceId, contentDigest, content: cloned });
    const ref = baselineSafeReference(evidenceId, contentDigest);
    if (!ref) throw new Error('Invalid baseline evidence reference');
    return ref;
  }

  seedReviewObservation(input: MemoryReviewObservationInputV02): SafeReferenceV02 {
    const observation = structuredClone(input.observation);
    const observationDigest = input.observationDigest ?? computeCanonicalSha256(observation);
    const b = observation.binding;
    const cKey = reviewCandidateKey(b.taskId, b.workspaceId, b.repositoryId, b.headRevisionDigest, b.diffDigest);
    this.reviewRecords.set(observationDigest, { observation, observationDigest });
    this.reviewDiscovery.set(cKey, { binding: structuredClone(b), observationDigest });
    this.reviewIdempotencyKeys.set(input.idempotencyKey, observationDigest);
    const ref = reviewSafeReference(observationDigest);
    if (!ref) throw new Error('Invalid review observation reference');
    return ref;
  }

  hasBaselineEvidence(taskId: string, workspaceId: string, repositoryId: string): boolean {
    return this.baselineRecords.has(baselineIdentityKey(taskId, workspaceId, repositoryId));
  }

  hasReviewObservation(observationDigest: string): boolean {
    return this.reviewRecords.has(observationDigest);
  }

  recoverReviewObservation(taskId: string, workspaceId: string, repositoryId: string, headRevisionDigest: string, diffDigest: string): string | null {
    return this.reviewDiscovery.get(reviewCandidateKey(taskId, workspaceId, repositoryId, headRevisionDigest, diffDigest))?.observationDigest ?? null;
  }

  hasReviewIdempotencyKey(idempotencyKey: string): boolean {
    return this.reviewIdempotencyKeys.has(idempotencyKey);
  }

  async readInvalidatedEvidence(claimId: string): Promise<readonly SafeReferenceV02[]> {
    const record = this.settlementInvalidations.get(claimId);
    return record ? structuredClone(record.invalidatedEvidence) : [];
  }

  async readSettlementInvalidation(claimId: string): Promise<SettlementInvalidationV02 | null> {
    const record = this.settlementInvalidations.get(claimId);
    return record ? structuredClone(record) : null;
  }

  private async exclusive<T>(operation: () => Promise<T> | T): Promise<T> {
    const prior = this.lockTail;
    let release!: () => void;
    this.lockTail = new Promise<void>(resolve => {
      release = resolve;
    });
    await prior;
    try {
      return await operation();
    } finally {
      release();
    }
  }

  getUnderlying(): MemoryStatePort {
    return this.underlying;
  }

  getJournalSnapshot(): MemoryJournalSnapshotV02 {
    return {
      controlVersion: this.currentControlVersion,
      epoch: this.currentEpoch,
      mode: this.mode,
      holdRef: this.holdRef,
      holdEventDigest: this.holdRef ? (this.controlEvents.get(this.holdRef)?.digest ?? null) : null,
      activeClaimId: this.activeClaimId ?? null,
      activeAuthorityRef: this.activeAuthorityRef ? structuredClone(this.activeAuthorityRef) : null,
      claims: [...this.claims.values()].map(claim => ({ claimId: claim.receipt.claimId, status: claim.status, attemptId: claim.attemptId ?? null })),
      attempts: [...this.attempts.values()].map(attempt => ({
        attemptId: attempt.receipt.attemptId,
        claimId: attempt.claimId,
        status: attempt.status,
        outcomeReceiptId: attempt.outcomeReceiptId ?? null,
      })),
      outcomes: [...this.outcomeReceipts.values()].map(receipt => ({
        receiptId: receipt.receiptId,
        claimId: receipt.claimId,
        attemptId: receipt.attemptId,
        outcome: receipt.outcome,
        receiptDigest: receipt.receiptDigest,
      })),
      reconciliations: [...this.reconciliationReceipts.values()].map(receipt => ({
        reconciliationId: receipt.reconciliationId,
        claimId: receipt.claimId,
        attemptId: receipt.attemptId,
        predecessorReceiptId: receipt.predecessorReceiptId,
        receiptDigest: receipt.reconciliationDigest,
      })),
      closures: [...this.claimClosureReceipts.values()].map(receipt => ({ receiptId: receipt.receiptId, claimId: receipt.claimId, receiptDigest: receipt.receiptDigest })),
      authorityPublications: [...this.publications.values()].map(receipt => ({ publicationId: receipt.publicationId, publicationDigest: receipt.publicationDigest, generation: receipt.generation })),
      controlEventRefs: [...this.controlEvents.keys()],
      fenceProofs: [...this.fenceProofs.values()].map(proof => ({
        claimId: proof.claimId,
        proofRef: structuredClone(proof.proofRef),
        fencingGeneration: proof.fencingGeneration,
        holdRef: proof.holdRef,
        controlVersion: proof.controlVersion,
        epoch: proof.epoch,
      })),
      recoveryEvidencePredecessorReceiptIds: [...this.recoveryEvidence.keys()],
      fencedIncarnations: [...this.fencedIncarnationKeys].sort(),
    };
  }

  async publishAuthority(options: { readonly authorityRef: PolicyAuthorityRefV02; readonly effectiveAt?: string }): Promise<MemoryAuthorityPublicationReceiptV02> {
    let snapshot: typeof options;
    try {
      snapshot = structuredClone(options);
    } catch {
      return this.publicationReceipt({ policyId: '', policyVersion: '', configId: '', configVersion: '', issuerKeyRef: '', decisionAuthorityGeneration: 0 }, 'conflict');
    }
    return this.exclusive(() => {
      const authorityRef = structuredClone(snapshot.authorityRef);
      if (!this.validAuthority(authorityRef)) return this.publicationReceipt(authorityRef, 'conflict');
      const publicationId = `pub-${authorityRef.policyId}-${authorityRef.decisionAuthorityGeneration}`;
      const prior = this.publications.get(publicationId);
      const publicationDigest = computeCanonicalSha256({ publicationId, authorityRef, effectiveAt: snapshot.effectiveAt });
      if (prior) return prior.publicationDigest === publicationDigest ? structuredClone(prior) : this.publicationReceipt(authorityRef, 'conflict');
      if (this.activeAuthorityRef && authorityRef.decisionAuthorityGeneration <= this.activeAuthorityRef.decisionAuthorityGeneration) {
        return this.publicationReceipt(authorityRef, 'stale');
      }
      const receipt: MemoryAuthorityPublicationReceiptV02 = {
        schemaVersion: 'uc05-approval/0.2-draft',
        publicationId,
        publicationDigest,
        authorityRef,
        generation: authorityRef.decisionAuthorityGeneration,
        status: 'published',
      };
      this.activeAuthorityRef = authorityRef;
      this.currentControlVersion++;
      this.publications.set(publicationId, structuredClone(receipt));
      return structuredClone(receipt);
    });
  }

  async setTaskControl(taskId: string, mode: MemoryTaskControlModeV02, eventRef: string): Promise<boolean> {
    return this.exclusive(async () => {
      if (typeof taskId !== 'string' || typeof eventRef !== 'string' || !['runnable', 'paused', 'rejected', 'ended', 'recovery'].includes(mode) || !eventRef.trim()) return false;
      const task = await this.underlying.loadTask(taskId);
      if (!task) return false;
      const prior = this.controlEvents.get(eventRef);
      if (prior) return prior.taskId === taskId && prior.mode === mode && this.mode === mode && (mode === 'runnable' ? this.holdRef === null : this.holdRef === eventRef);
      const alreadyCurrent = this.mode === mode && (mode === 'runnable' ? this.holdRef === null : this.holdRef === eventRef);
      if (!alreadyCurrent) {
        this.mode = mode;
        this.holdRef = mode === 'runnable' ? null : eventRef;
        this.currentControlVersion++;
      }
      this.controlEvents.set(eventRef, this.controlEvent(eventRef, taskId, task.runId, task.stateVersion, mode, this.currentControlVersion, this.currentEpoch));
      return true;
    });
  }

  private controlEvent(eventRef: string, taskId: string, runId: string, taskStateVersion: number, mode: MemoryTaskControlModeV02, controlVersion: number, epoch: number): MemoryControlEventV02 {
    const eventKind: MemoryControlEventV02['eventKind'] = mode === 'paused' ? 'pause' : mode === 'rejected' ? 'denial' : mode === 'runnable' ? 'resume' : mode === 'ended' ? 'ended' : 'recovery';
    const metadata = {
      schemaVersion: 'uc04-control-event/0.2-draft',
      taskId,
      runId,
      taskStateVersion,
      eventKind,
      mode,
      eventRef,
      controlVersion,
      epoch,
    };
    return { ...metadata, digest: computeCanonicalSha256(metadata) };
  }

  async fenceClaimRecipient(claimId: string, recipientIdentity: ExecutorIdentityV02): Promise<MemoryFenceProofV02 | null> {
    let identity: ExecutorIdentityV02;
    try {
      identity = structuredClone(recipientIdentity);
    } catch {
      return null;
    }
    return this.exclusive(() => this.fenceRecipient(claimId, identity, false));
  }

  async fenceAttemptRecipient(claimId: string, recipientIdentity: ExecutorIdentityV02): Promise<MemoryFenceProofV02 | null> {
    let identity: ExecutorIdentityV02;
    try {
      identity = structuredClone(recipientIdentity);
    } catch {
      return null;
    }
    return this.exclusive(() => this.fenceRecipient(claimId, identity, true));
  }

  async publishRecoveryEvidence(evidence: MemoryRecoveryEvidenceV02): Promise<boolean> {
    let snapshot: MemoryRecoveryEvidenceV02;
    try {
      snapshot = structuredClone(evidence);
    } catch {
      return false;
    }
    return this.exclusive(() => {
      const predecessor = this.outcomeReceipts.get(snapshot.predecessorReceiptId);
      const claim = predecessor && this.claims.get(predecessor.claimId);
      if (!predecessor || predecessor.outcome !== 'uncertain' || claim?.status !== 'uncertain' || !this.isValidRecoveryEvidence(snapshot)) return false;
      const frozen = structuredClone(snapshot);
      const prior = this.recoveryEvidence.get(snapshot.predecessorReceiptId);
      if (prior) return this.equal(prior, frozen);
      this.recoveryEvidence.set(snapshot.predecessorReceiptId, frozen);
      this.currentControlVersion++;
      return true;
    });
  }

  private publicationReceipt(authorityRef: PolicyAuthorityRefV02, status: 'stale' | 'conflict'): MemoryAuthorityPublicationReceiptV02 {
    const publicationId = `pub-${authorityRef.policyId}-${authorityRef.decisionAuthorityGeneration}`;
    return {
      schemaVersion: 'uc05-approval/0.2-draft',
      publicationId,
      publicationDigest: computeCanonicalSha256({ publicationId, authorityRef }),
      authorityRef: structuredClone(authorityRef),
      generation: authorityRef.decisionAuthorityGeneration,
      status,
    };
  }

  private validAuthority(ref: PolicyAuthorityRefV02): boolean {
    if (
      !ref ||
      Object.getPrototypeOf(ref) !== Object.prototype ||
      Object.keys(ref).length !== 6 ||
      Object.keys(ref).some(key => !['policyId', 'policyVersion', 'configId', 'configVersion', 'issuerKeyRef', 'decisionAuthorityGeneration'].includes(key))
    )
      return false;
    return (
      [ref.policyId, ref.policyVersion, ref.configId, ref.configVersion, ref.issuerKeyRef].every(value => typeof value === 'string' && value.trim().length > 0) &&
      Number.isSafeInteger(ref.decisionAuthorityGeneration) &&
      ref.decisionAuthorityGeneration > 0
    );
  }

  private equal(left: unknown, right: unknown): boolean {
    try {
      return computeCanonicalSha256(left) === computeCanonicalSha256(right);
    } catch {
      return false;
    }
  }

  private safeRef(ref: SafeReferenceV02): boolean {
    return Boolean(ref && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,511}$/u.test(ref.reference) && /^sha256:[0-9a-f]{64}$/u.test(ref.digest));
  }

  private validExecutorIdentity(value: unknown): value is ExecutorIdentityV02 {
    if (!value || typeof value !== 'object' || Object.getPrototypeOf(value) !== Object.prototype) return false;
    const record = value as Record<string, unknown>;
    return (
      Object.keys(record).length === 4 &&
      Object.keys(record).every(key => ['adapterIdentity', 'processIncarnation', 'fencingGeneration', 'payloadDigest'].includes(key)) &&
      typeof record['adapterIdentity'] === 'string' &&
      !!record['adapterIdentity'].trim() &&
      typeof record['processIncarnation'] === 'string' &&
      !!record['processIncarnation'].trim() &&
      Number.isSafeInteger(record['fencingGeneration']) &&
      Number(record['fencingGeneration']) > 0 &&
      typeof record['payloadDigest'] === 'string' &&
      /^sha256:[0-9a-f]{64}$/u.test(record['payloadDigest'])
    );
  }

  private isValidRecoveryEvidence(evidence: MemoryRecoveryEvidenceV02): boolean {
    const predecessor = this.outcomeReceipts.get(evidence.predecessorReceiptId);
    const claim = predecessor && this.claims.get(predecessor.claimId);
    if (!claim || !this.safeRef(evidence.effectEvidenceRef) || !evidence.accountingEvidenceRefs.length || !evidence.accountingEvidenceRefs.every(ref => this.safeRef(ref))) return false;
    if (claim.context.subjectKind === 'provider-request') {
      return evidence.observedUsage !== undefined && validateProviderUsage(evidence.observedUsage).ok && evidence.observedRevisionDigest === undefined && evidence.invalidatedEvidence === undefined;
    }
    if (this.isRepositoryPatch(claim.context)) {
      if (
        evidence.observedUsage !== undefined ||
        typeof evidence.observedRevisionDigest !== 'string' ||
        !/^sha256:[0-9a-f]{64}$/u.test(evidence.observedRevisionDigest) ||
        !Array.isArray(evidence.invalidatedEvidence) ||
        !evidence.invalidatedEvidence.every(ref => this.safeRef(ref)) ||
        new Set(evidence.invalidatedEvidence.map(ref => ref.reference)).size !== evidence.invalidatedEvidence.length
      )
        return false;
      return (
        evidence.effectEvidenceRef.digest ===
        computeCanonicalSha256({
          schemaVersion: 'uc03-observed-patch-recovery/0.2-draft',
          predecessorReceiptId: evidence.predecessorReceiptId,
          observedRevisionDigest: evidence.observedRevisionDigest,
          invalidatedEvidence: evidence.invalidatedEvidence,
          accountingEvidenceRefs: evidence.accountingEvidenceRefs,
        })
      );
    }
    return evidence.observedUsage === undefined && evidence.observedRevisionDigest === undefined && evidence.invalidatedEvidence === undefined;
  }

  private async fenceRecipient(claimId: string, recipient: ExecutorIdentityV02, afterAttempt: boolean): Promise<MemoryFenceProofV02 | null> {
    if (!this.validExecutorIdentity(recipient)) return null;
    const claim = this.claims.get(claimId);
    if (!claim) return null;
    const old = this.fenceProofs.get(claimId);
    if (old) {
      return this.fenceAfterAttempt.get(claimId) === afterAttempt &&
        this.equal(old.recipientIdentity, recipient) &&
        old.claimDigest === claim.receipt.claimDigest &&
        old.taskId === claim.receipt.taskId
        ? structuredClone(old)
        : null;
    }
    if (!this.holdRef || this.mode === 'runnable') return null;
    const expectedStatus = afterAttempt ? 'uncertain' : 'claimed';
    const attempt = claim.attemptId ? this.attempts.get(claim.attemptId) : undefined;
    if (claim.status !== expectedStatus || (afterAttempt && (!attempt || !this.equal(attempt.receipt.executorIdentity, recipient))) || (!afterAttempt && attempt)) return null;
    if (this.actorPayloadDigest(claim.context) !== recipient.payloadDigest || this.fencedIncarnationKeys.has(this.incarnationKey(recipient))) return null;
    const generation = Math.max(recipient.fencingGeneration + 1, (this.fencedActors.get(recipient.adapterIdentity) ?? 0) + 1);
    const fencedExecutorIdentity = { ...structuredClone(recipient), fencingGeneration: generation };
    const proofRef = this.makeRef(`fence-${claimId}`, { claimId, recipient, generation, holdRef: this.holdRef });
    const adapterEvidenceRefs = [this.makeRef(`adapter-fence-${claimId}`, { recipient, generation, holdRef: this.holdRef })];
    const proof: MemoryFenceProofV02 = {
      claimId,
      claimDigest: claim.receipt.claimDigest,
      taskId: claim.receipt.taskId,
      recipientIdentity: structuredClone(recipient),
      fencedExecutorIdentity,
      fencingGeneration: generation,
      proofRef,
      adapterEvidenceRefs,
      holdRef: this.holdRef,
      controlVersion: this.currentControlVersion + 1,
      epoch: this.currentEpoch,
    };
    this.fenceProofs.set(claimId, structuredClone(proof));
    this.fenceAfterAttempt.set(claimId, afterAttempt);
    this.fencedActors.set(recipient.adapterIdentity, generation);
    this.fencedIncarnationKeys.add(this.incarnationKey(recipient));
    this.currentControlVersion++;
    return structuredClone(proof);
  }

  private makeRef(reference: string, evidence: unknown): SafeReferenceV02 {
    return { reference, digest: computeCanonicalSha256(evidence) };
  }

  private incarnationKey(identity: ExecutorIdentityV02): string {
    return `${identity.adapterIdentity}\u0000${identity.processIncarnation}`;
  }

  private actorPayloadDigest(context: AdmissionContextV02): string {
    return context.subjectKind === 'repository-action' ? context.actionDigest : context.requestContentDigest;
  }

  private authorityFor(context: AdmissionContextV02): PolicyAuthorityRefV02 {
    if (context.subjectKind === 'repository-action') return context.policyAuthorityRef;
    return {
      policyId: context.providerIdentity.pricingPolicyId,
      policyVersion: context.providerIdentity.pricingPolicyVersion,
      configId: context.providerIdentity.configId,
      configVersion: context.providerIdentity.configVersion,
      issuerKeyRef: context.providerIdentity.issuerKeyRef,
      decisionAuthorityGeneration: context.providerIdentity.decisionAuthorityGeneration,
    };
  }

  private trustedAdmission(context: AdmissionContextV02): AdmissionTrustedContextV02 {
    return context.subjectKind === 'repository-action' ? createTestRepositoryAdmissionTrustedContextV02(context) : createTestProviderAdmissionTrustedContextV02(context);
  }

  private validateAdmission(context: AdmissionContextV02): boolean {
    try {
      return validateAdmissionV02(context, this.trustedAdmission(context)).ok;
    } catch {
      return false;
    }
  }

  private planDigest(task: TaskState): string | undefined {
    const plan = task.plan;
    if (!plan) return undefined;
    return computeCanonicalSha256({
      taskId: task.taskId,
      planVersion: plan.planVersion,
      strategyDigest: plan.strategyDigest,
      baselineRef: plan.baselineRef,
      evidenceRefs: plan.evidenceRefs,
      criteriaDigest: computeCanonicalSha256(task.acceptanceCriteria),
      checkSetDigest: plan.checkSetDigest,
      decisionRef: plan.decisionRef,
    });
  }

  private contextMatchesTask(context: AdmissionContextV02, task: TaskState): boolean {
    if (
      !this.validateAdmission(context) ||
      task.taskId !== context.taskId ||
      task.runId !== context.runId ||
      task.stateVersion !== context.expectedTaskStateVersion ||
      task.node !== context.runnableNode
    )
      return false;
    if (
      context.subjectKind === 'repository-action' &&
      (task.workspaceId !== context.workspaceId || task.repositoryId !== context.repositoryId || task.repositoryRevisionDigest !== context.canonicalRevision)
    )
      return false;
    if (context.planApplicability === 'pre-plan-diagnostic') {
      if (task.node !== 'Investigate' || task.plan !== undefined || task.activeDecisionId !== undefined) return false;
    } else if (!task.plan || task.plan.decisionRef !== context.planDecisionRef || task.activeDecisionId !== context.planDecisionRef || this.planDigest(task) !== context.planBindingDigest)
      return false;
    return true;
  }

  private taskSemantic(task: TaskState): Record<string, unknown> {
    const clone = structuredClone(task) as unknown as Record<string, unknown>;
    delete clone['stateVersion'];
    delete clone['budgetLedgers'];
    return clone;
  }

  private taskMatchesAttempt(claim: StoredClaimRecordV02, task: TaskState, isRepairPatch: boolean, expectedRevision?: string): boolean {
    const expected: TaskState = {
      ...structuredClone(claim.taskSnapshot),
      ...(isRepairPatch ? { node: 'Patch' as TaskNode } : {}),
      ...(expectedRevision !== undefined ? { repositoryRevisionDigest: expectedRevision } : {}),
    };
    return this.equal(this.taskSemantic(task), this.taskSemantic(expected));
  }

  private stagePatchInvalidation(
    task: TaskState,
    claimId: string,
    supersededRevisionDigest: string,
    newRevisionDigest: string,
    existingInvalidated: readonly SafeReferenceV02[],
    repairPatch: boolean,
  ): { readonly nextTask: TaskState; commit(): void } {
    const derived: SafeReferenceV02[] = [];
    const seenRefs = new Set<string>();
    const rawRemovedIds = new Set<string>();
    const baselineDeletes: string[] = [];
    const reviewDeletes: string[] = [];
    const discoveryDeletes: string[] = [];
    const keyDeletes: string[] = [];

    const addDerivedRef = (ref: SafeReferenceV02 | null): void => {
      if (!ref || seenRefs.has(ref.reference)) return;
      seenRefs.add(ref.reference);
      derived.push(ref);
    };

    if (supersededRevisionDigest !== newRevisionDigest) {
      const baseKey = baselineIdentityKey(task.taskId, task.workspaceId, task.repositoryId);
      const baseCandidate = this.baselineRecords.get(baseKey);
      if (baseCandidate && matchesSupersededBaselineRecord(baseCandidate, task, supersededRevisionDigest)) {
        addDerivedRef(baselineSafeReference(baseCandidate.evidenceId, baseCandidate.contentDigest));
        rawRemovedIds.add(baseCandidate.evidenceId);
        baselineDeletes.push(baseKey);
      }

      const removedObsDigests = new Set<string>();
      for (const [obsDigest, entry] of [...this.reviewRecords.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
        if (matchesSupersededReviewBinding(entry.observation.binding, task, supersededRevisionDigest)) {
          removedObsDigests.add(obsDigest);
          reviewDeletes.push(obsDigest);
          addDerivedRef(reviewSafeReference(obsDigest));
        }
      }
      for (const [cKey, disc] of [...this.reviewDiscovery.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
        if (matchesSupersededReviewBinding(disc.binding, task, supersededRevisionDigest) || removedObsDigests.has(disc.observationDigest)) {
          discoveryDeletes.push(cKey);
          removedObsDigests.add(disc.observationDigest);
          addDerivedRef(reviewSafeReference(disc.observationDigest));
        }
      }
      if (removedObsDigests.size > 0) {
        for (const [idemKey, obsDigest] of this.reviewIdempotencyKeys.entries()) {
          if (removedObsDigests.has(obsDigest)) keyDeletes.push(idemKey);
        }
      }
    }

    derived.sort((a, b) => a.reference.localeCompare(b.reference));
    const combinedInvalidated = mergeInvalidatedReferences(existingInvalidated, derived);
    const nextTask = buildInvalidatedTaskState(task, combinedInvalidated, rawRemovedIds, newRevisionDigest, repairPatch, this.underlying.getLedgers());
    return {
      nextTask,
      commit: () => {
        for (const key of baselineDeletes) this.baselineRecords.delete(key);
        for (const obsDigest of reviewDeletes) this.reviewRecords.delete(obsDigest);
        for (const cKey of discoveryDeletes) this.reviewDiscovery.delete(cKey);
        for (const idemKey of keyDeletes) this.reviewIdempotencyKeys.delete(idemKey);
        this.settlementInvalidations.set(claimId, {
          claimId,
          taskId: task.taskId,
          supersededRevisionDigest,
          newRevisionDigest,
          invalidatedEvidence: structuredClone(derived),
        });
      },
    };
  }

  private isRepairPatch(context: AdmissionContextV02): boolean {
    return context.subjectKind === 'repository-action' && context.planApplicability === 'approved-plan' && context.action.kind === 'apply_patch';
  }

  private isDiagnosticPatch(context: AdmissionContextV02): boolean {
    return context.subjectKind === 'repository-action' && context.planApplicability === 'pre-plan-diagnostic' && context.action.kind === 'apply_patch';
  }

  private isRepositoryPatch(context: AdmissionContextV02): boolean {
    return this.isRepairPatch(context) || this.isDiagnosticPatch(context);
  }

  private reviewerIterationSpecs(context: AdmissionContextV02): readonly MemoryReservationSpecV02[] | null {
    if (context.subjectKind !== 'provider-request' || context.role !== 'reviewer') return [];
    const ledgers = this.underlying.getLedgers();
    const taskRows = ledgers.filter(ledger => ledger.scope === 'task' && (ledger.kind === 'iteration' || ledger.kind === 'review_iteration'));
    const runRows = ledgers.filter(ledger => ledger.scope === 'run' && (ledger.kind === 'iteration' || ledger.kind === 'review_iteration'));
    const maxReviewerIterations = context.finiteBounds.maxReviewerIterations;
    const taskLedger = taskRows[0];
    if (taskRows.length !== 1 || runRows.length > 1 || typeof maxReviewerIterations !== 'number' || !Number.isSafeInteger(maxReviewerIterations) || maxReviewerIterations <= 0 || !taskLedger)
      return null;
    const rows = [taskLedger, ...runRows];
    return rows.map((ledger, index) => ({
      scope: ledger.scope,
      kind: ledger.kind,
      amount: 1,
      reservationId: context.budgetRefs[index + 4] ?? '',
      keyedId: context.providerRequestId,
    }));
  }

  private providerSpecs(context: AdmissionContextV02): readonly MemoryReservationSpecV02[] | null {
    if (context.subjectKind !== 'provider-request' || new Set(context.budgetRefs).size !== context.budgetRefs.length) return null;
    const reviewerSpecs = this.reviewerIterationSpecs(context);
    if (!reviewerSpecs) return null;
    const expectedRefCount = 4 + reviewerSpecs.length;
    if (context.budgetRefs.length !== expectedRefCount) return null;
    const expected = [
      { scope: 'task', kind: 'tokens', amount: context.finiteBounds.maxBillableTokens },
      { scope: 'task', kind: 'cost', amount: context.finiteBounds.maxCostUsd },
      { scope: 'run', kind: 'tokens', amount: context.finiteBounds.maxBillableTokens },
      { scope: 'run', kind: 'cost', amount: context.finiteBounds.maxCostUsd },
    ] as const;
    const resolved = expected.map((item, index) => ({ ...item, reservationId: context.budgetRefs[index] as string, keyedId: context.providerRequestId }));
    // The protocol order is task tokens, task cost, run tokens, run cost.
    const ledgers = this.underlying.getLedgers();
    for (const spec of resolved) {
      const ledger = ledgers.find(candidate => candidate.scope === spec.scope && candidate.kind === spec.kind);
      if (!ledger) return null;
    }
    if (reviewerSpecs.some((spec, index) => !spec.reservationId || spec.reservationId !== context.budgetRefs[index + 4])) return null;
    return [...resolved, ...reviewerSpecs];
  }

  private repositoryResourceSpecs(context: AdmissionContextV02): readonly MemoryReservationSpecV02[] | null {
    if (context.subjectKind !== 'repository-action' || context.action.kind !== 'run_command' || !context.finiteBounds) return null;
    const bounds = context.finiteBounds as unknown as Record<string, unknown>;
    const configuredKinds = ['timeoutMs', 'maxOutputBytes', 'maxCpuSeconds', 'maxMemoryBytes', 'maxProcessCount'] as const;
    const order = new Map(configuredKinds.map((kind, index) => [kind, index]));
    const configured = this.underlying
      .getLedgers()
      .filter(ledger => (ledger.scope === 'task' || ledger.scope === 'run') && order.has(ledger.kind as (typeof configuredKinds)[number]))
      .sort((left, right) =>
        left.scope === right.scope
          ? (order.get(left.kind as (typeof configuredKinds)[number]) ?? 0) - (order.get(right.kind as (typeof configuredKinds)[number]) ?? 0)
          : left.scope === 'task'
            ? -1
            : 1,
      );
    if (context.reservationRefs.length !== configured.length || new Set(context.reservationRefs).size !== context.reservationRefs.length) return null;
    const specs = configured.map((ledger, index) => {
      const amount = bounds[ledger.kind];
      return {
        scope: ledger.scope as 'task' | 'run',
        kind: ledger.kind,
        amount: typeof amount === 'number' ? amount : Number.NaN,
        reservationId: context.reservationRefs[index] as string,
        keyedId: context.action.actionId,
      };
    });
    return specs.every(spec => Number.isFinite(spec.amount) && spec.amount > 0) ? specs : null;
  }

  private stageReservation(
    ledger: BudgetLedger | undefined,
    spec: { readonly reservationId: string; readonly keyedId: string; readonly amount: number },
    operation: 'reserve' | 'consume' | 'settle' | 'release',
    usage?: ProviderUsage,
  ): BudgetLedger | null {
    if (!ledger) return null;
    const matching = ledger.reservations.filter(item => item.reservationId === spec.reservationId || item.keyedId === spec.keyedId);
    if (operation === 'reserve') {
      if (matching.length) return null;
      const reserved = ledger.reservations.reduce((sum, item) => sum + item.amount, 0);
      if (ledger.limit - ledger.consumed - reserved < spec.amount) return null;
      const candidate = { ...ledger, reservations: [...ledger.reservations, { reservationId: spec.reservationId, keyedId: spec.keyedId, amount: spec.amount }], version: ledger.version + 1 };
      return validateBudgetLedger(candidate).ok ? candidate : null;
    }
    if (matching.length !== 1 || matching[0]?.reservationId !== spec.reservationId || matching[0]?.keyedId !== spec.keyedId || matching[0]?.amount !== spec.amount) return null;
    const increment =
      operation === 'consume'
        ? spec.amount
        : operation === 'settle'
          ? usage === undefined
            ? spec.amount
            : ledger.kind === 'cost'
              ? usage.costUsd
              : (usage.billableTokens ?? usage.inputTokens + usage.outputTokens)
          : 0;
    if (increment === undefined) return null;
    // A settle records the provider's observed usage as observed, never above the ledger limit; an
    // over-cap response therefore exhausts the ledger (refusing further reservations) rather than
    // refusing the settle and leaving the attempt unaccounted. The journal receipt keeps the full usage.
    const consumed = operation === 'settle' ? Math.min(ledger.consumed + increment, ledger.limit) : ledger.consumed + increment;
    if (consumed > ledger.limit) return null;
    const candidate = {
      ...ledger,
      consumed,
      reservations: ledger.reservations.filter(item => item.reservationId !== spec.reservationId),
      version: ledger.version + 1,
    };
    return validateBudgetLedger(candidate).ok ? candidate : null;
  }

  private stageClaimReservations(context: AdmissionContextV02, operation: 'reserve' | 'settle' | 'release', usage?: ProviderUsage, releaseUnattempted = false): Map<string, BudgetLedger> | null {
    const staged = new Map<string, BudgetLedger>();
    const add = (spec: MemoryReservationSpecV02, stageOperation = operation): boolean => {
      const { scope, kind, reservationId, keyedId, amount } = spec;
      const key = `${scope}:${kind}`;
      const ledger = staged.get(key) ?? this.underlying.getLedgers().find(item => item.scope === scope && item.kind === kind);
      const next = this.stageReservation(ledger, { reservationId, keyedId, amount }, stageOperation, usage);
      if (!next) return false;
      staged.set(key, next);
      return true;
    };
    if (context.subjectKind === 'provider-request') {
      const specs = this.providerSpecs(context);
      if (!specs) return null;
      const iterationSpecs = specs.filter(spec => spec.kind === 'iteration' || spec.kind === 'review_iteration');
      const budgetSpecs = specs.filter(spec => spec.kind === 'tokens' || spec.kind === 'cost');
      const operationSpecs = operation === 'reserve' || (operation === 'release' && releaseUnattempted) ? [...budgetSpecs, ...iterationSpecs] : budgetSpecs;
      if (operation === 'reserve') {
        const allReservations = this.underlying.getLedgers().flatMap(ledger => ledger.reservations);
        if (operationSpecs.some(spec => allReservations.some(reservation => reservation.reservationId === spec.reservationId || reservation.keyedId === spec.keyedId))) return null;
        if (
          iterationSpecs.some(spec => {
            const ledger = this.underlying.getLedgers().find(item => item.scope === spec.scope && item.kind === spec.kind);
            const reserved = ledger?.reservations.reduce((sum, item) => sum + item.amount, 0) ?? 0;
            return !ledger || ledger.consumed + reserved + spec.amount > (context.finiteBounds.maxReviewerIterations ?? 0);
          })
        )
          return null;
      } else {
        const allLedgers = this.underlying.getLedgers();
        const allMatching = allLedgers.flatMap(ledger =>
          ledger.reservations
            .filter(reservation => reservation.keyedId === context.providerRequestId || context.budgetRefs.includes(reservation.reservationId))
            .map(reservation => ({ scope: ledger.scope, kind: ledger.kind, ...reservation })),
        );
        if (
          allMatching.length !== operationSpecs.length ||
          operationSpecs.some(
            spec =>
              !allMatching.some(
                reservation =>
                  reservation.scope === spec.scope &&
                  reservation.kind === spec.kind &&
                  reservation.reservationId === spec.reservationId &&
                  reservation.keyedId === spec.keyedId &&
                  reservation.amount === spec.amount,
              ),
          )
        )
          return null;
      }
      for (const spec of operationSpecs) if (!add(spec)) return null;
    } else if (this.isRepairPatch(context)) {
      if (context.reservationRefs.length !== 1 || !add({ scope: 'task', kind: 'repair', reservationId: context.reservationRefs[0] as string, keyedId: context.action.actionId, amount: 1 }))
        return null;
    } else if (context.action.kind === 'run_command') {
      const specs = this.repositoryResourceSpecs(context);
      if (!specs) return null;
      const allLedgers = this.underlying.getLedgers();
      if (operation === 'reserve') {
        const allReservations = allLedgers.flatMap(ledger => ledger.reservations);
        if (specs.some(spec => allReservations.some(reservation => reservation.reservationId === spec.reservationId || reservation.keyedId === spec.keyedId))) return null;
      } else {
        const allMatching = allLedgers.flatMap(ledger =>
          ledger.reservations
            .filter(reservation => reservation.keyedId === context.action.actionId || context.reservationRefs.includes(reservation.reservationId))
            .map(reservation => ({ scope: ledger.scope, kind: ledger.kind, ...reservation })),
        );
        if (
          allMatching.length !== specs.length ||
          specs.some(
            spec =>
              !allMatching.some(
                reservation =>
                  reservation.scope === spec.scope &&
                  reservation.kind === spec.kind &&
                  reservation.reservationId === spec.reservationId &&
                  reservation.keyedId === spec.keyedId &&
                  reservation.amount === spec.amount,
              ),
          )
        )
          return null;
      }
      for (const spec of specs) if (!add(spec)) return null;
    }
    return staged;
  }

  private observedCommandAccountingMatches(claim: StoredClaimRecordV02, predecessor: AttemptOutcomeReceiptV02): boolean {
    if (claim.context.subjectKind !== 'repository-action' || claim.context.action.kind !== 'run_command') return true;
    if (
      predecessor.subjectKind !== 'repository-action' ||
      predecessor.repositoryOperation !== 'run-command' ||
      predecessor.outcome !== 'observed' ||
      predecessor.proposedEffects.accounting.disposition !== 'settle' ||
      !this.equal(predecessor.proposedEffects.accounting.reservationRefs, claim.receipt.reservationRefs) ||
      !this.equal(claim.receipt.reservationRefs, claim.context.reservationRefs)
    )
      return false;

    const specs = this.repositoryResourceSpecs(claim.context);
    const initialLedgers = claim.taskSnapshot.budgetLedgers ?? [];
    if (!specs) return false;
    return specs.every(spec => {
      const initial = initialLedgers.find(ledger => ledger.scope === spec.scope && ledger.kind === spec.kind);
      const reserved = initial && this.stageReservation(initial, spec, 'reserve');
      const expected = reserved && this.stageReservation(reserved, spec, 'settle');
      const current = this.underlying.getLedgers().find(ledger => ledger.scope === spec.scope && ledger.kind === spec.kind);
      return Boolean(expected && current && this.equal(current, expected));
    });
  }

  private commitLedgers(staged: ReadonlyMap<string, BudgetLedger>): void {
    for (const ledger of staged.values()) this.underlying.internalSetLedger(ledger);
  }

  private releaseClaimReservations(claim: StoredClaimRecordV02): Map<string, BudgetLedger> | null {
    return this.stageClaimReservations(claim.context, 'release', undefined, true);
  }

  private outcomeContext(claim: StoredClaimRecordV02, attempt: StoredAttemptRecordV02, task: TaskState): AttemptOutcomeValidationContextV02 {
    return {
      trustedAdmission: claim.context,
      trustedClaim: claim.receipt,
      trustedAttempt: attempt.receipt,
      currentClaimStatus: claim.status === 'dispatched' ? 'dispatched' : 'attempting',
      currentTaskStateVersion: task.stateVersion,
      currentControlVersion: this.currentControlVersion,
      currentEpoch: this.currentEpoch,
    };
  }

  private reconciliationContext(
    claim: StoredClaimRecordV02,
    attempt: StoredAttemptRecordV02,
    predecessor: AttemptOutcomeReceiptV02,
    receipt: AttemptReconciliationReceiptV02,
    task: TaskState,
    evidenceRefs: readonly SafeReferenceV02[],
    evidence?: MemoryRecoveryEvidenceV02,
    fence?: MemoryFenceProofV02,
  ): AttemptReconciliationValidationContextV02 {
    const status = receipt.reconciliationKind === 'uncertain-attempt' ? 'uncertain' : 'observed-unsettled';
    return {
      trustedAdmission: claim.context,
      trustedClaim: claim.receipt,
      currentClaimStatus: status,
      predecessorJournalStatus: status,
      trustedAttempt: attempt.receipt,
      trustedPredecessor: predecessor,
      predecessorReceiptDigest: predecessor.receiptDigest,
      currentTaskStateVersion: task.stateVersion,
      currentControlVersion: this.currentControlVersion,
      currentEpoch: this.currentEpoch,
      trustedEvidenceRefs: evidenceRefs,
      trustedAccountingIdentityDigest: computeCanonicalSha256({ predecessorReceiptDigest: predecessor.receiptDigest, reservationRefs: claim.receipt.reservationRefs }),
      ...(evidence
        ? {
            trustedObservedEffectRef: evidence.effectEvidenceRef,
            trustedAccountingEvidenceRefs: evidence.accountingEvidenceRefs,
            ...(evidence.observedUsage ? { trustedObservedUsage: evidence.observedUsage } : {}),
          }
        : {}),
      ...(fence
        ? {
            trustedFencingProof: {
              fencedRecipientIdentity: fence.recipientIdentity,
              fencingGeneration: fence.fencingGeneration,
              proofRef: fence.proofRef,
            },
          }
        : {}),
    };
  }

  getLedgers(): readonly BudgetLedger[] {
    return this.underlying.getLedgers();
  }

  getLedgerIdentities(): readonly string[] {
    return this.underlying.getLedgerIdentities();
  }

  getReservationIds(): Readonly<Record<string, string>> {
    return this.underlying.getReservationIds();
  }

  getStoredRequests(): readonly ProviderRequest[] {
    return this.underlying.getStoredRequests();
  }

  async loadTask(taskId: string): Promise<TaskState | null> {
    return this.underlying.loadTask(taskId);
  }

  async readVerificationAuthoritySnapshot(taskId: string): Promise<VerificationAuthoritySnapshotV02 | null> {
    return this.exclusive(async () => {
      const task = await this.underlying.loadTask(taskId);
      const authority = this.activeAuthorityRef;
      if (this.neutral || !task || !authority || !this.validAuthority(authority) || !task.repositoryRevisionDigest) return null;
      const snapshot: VerificationAuthoritySnapshotV02 = {
        taskId: task.taskId,
        runId: task.runId,
        stateVersion: task.stateVersion,
        repositoryRevisionDigest: task.repositoryRevisionDigest,
        controlVersion: this.currentControlVersion,
        epoch: this.currentEpoch,
        decisionAuthorityGeneration: authority.decisionAuthorityGeneration,
        policyIdentity: this.policyIdentity(authority),
        controlMode: this.mode,
        holdRef: this.holdRef,
        activeClaimId: this.activeClaimId ?? null,
      };
      return isVerificationAuthoritySnapshotV02(snapshot) ? structuredClone(snapshot) : null;
    });
  }

  async resolvePlanDecisionInContext(decisionId: string, context: VerificationApprovalContextV02): Promise<VerificationApprovalResolutionV02> {
    const issuer = this.verificationApprovalVerifier;
    if (!issuer || typeof issuer.resolvePlanDecisionInContext !== 'function') return { outcome: 'unavailable', reasonCode: 'MISSING_CONTEXTUAL_ISSUER' };
    let contextSnapshot: VerificationApprovalContextV02;
    try {
      contextSnapshot = structuredClone(context);
    } catch {
      return { outcome: 'denied', reasonCode: 'INVALID_CONTEXT' };
    }
    if (!/^[A-Za-z0-9][A-Za-z0-9._:/-]{0,511}$/u.test(decisionId) || !isVerificationApprovalContextV02(contextSnapshot)) {
      return { outcome: 'denied', reasonCode: 'INVALID_CONTEXT' };
    }
    const ownerMatch = await this.exclusive(async () => this.contextMatchesOwner(decisionId, contextSnapshot));
    if (!ownerMatch) return { outcome: 'stale', reasonCode: 'OWNER_CONTEXT_CHANGED' };
    let result: unknown;
    try {
      result = await issuer.resolvePlanDecisionInContext(decisionId, contextSnapshot);
    } catch {
      return { outcome: 'unavailable', reasonCode: 'ISSUER_LOOKUP_FAILED' };
    }
    if (!isVerificationApprovalResolutionV02(result)) return { outcome: 'denied', reasonCode: 'INVALID_ISSUER_RESULT' };
    if (result.outcome !== 'resolved') return result;
    const validation = validateApprovalBinding(result.binding, contextSnapshot.approvalContext);
    if (
      result.decisionId !== decisionId ||
      result.binding.decisionId !== decisionId ||
      result.issuerKeyRef !== contextSnapshot.expectedIssuerKeyRef ||
      result.decisionAuthorityGeneration !== contextSnapshot.expectedDecisionAuthorityGeneration ||
      result.contextDigest !== computeCanonicalSha256(contextSnapshot) ||
      !validation.ok ||
      !bindingMatchesContext(result.binding, contextSnapshot.approvalContext)
    ) {
      return { outcome: 'denied', reasonCode: 'ISSUER_CONTEXT_MISMATCH' };
    }
    return structuredClone(result);
  }

  async recordVerificationApproval(request: RecordVerificationApprovalRequestV02): Promise<RecordVerificationApprovalResultV02> {
    let snapshot: RecordVerificationApprovalRequestV02;
    try {
      snapshot = structuredClone(request);
    } catch {
      return { outcome: 'conflict', requestIdentity: '', reasonCode: 'INVALID_REQUEST' };
    }
    if (!isRecordVerificationApprovalRequestV02(snapshot)) return { outcome: 'conflict', requestIdentity: '', reasonCode: 'INVALID_REQUEST' };
    const scope: VerificationApprovalReplayScopeV02 = {
      workspaceId: snapshot.workspaceId,
      repositoryId: snapshot.repositoryId,
      expectedPlanVersion: snapshot.expectedPlanVersion,
    };
    const sameScope = (candidate: VerificationApprovalReplayScopeV02) =>
      candidate.workspaceId === scope.workspaceId && candidate.repositoryId === scope.repositoryId && candidate.expectedPlanVersion === scope.expectedPlanVersion;
    const scopeConflict: RecordVerificationApprovalResultV02 = {
      outcome: 'conflict',
      requestIdentity: snapshot.requestIdentity,
      reasonCode: 'REQUEST_SCOPE_MISMATCH',
    };
    const replay = this.verificationApprovalResults.get(snapshot.requestIdentity);
    if (replay) return sameScope(replay.scope) ? structuredClone(replay.result) : scopeConflict;
    const inFlight = this.verificationApprovalOperations.get(snapshot.requestIdentity);
    if (inFlight) return sameScope(inFlight.scope) ? structuredClone(await inFlight.operation) : scopeConflict;
    const operation = this.recordVerificationApprovalCore(snapshot);
    const entry = { scope, operation };
    this.verificationApprovalOperations.set(snapshot.requestIdentity, entry);
    try {
      const result = await operation;
      if (result.outcome === 'approved' || result.outcome === 'rejected') {
        this.verificationApprovalResults.set(snapshot.requestIdentity, { scope, result: structuredClone(result) });
      }
      return structuredClone(result);
    } finally {
      if (this.verificationApprovalOperations.get(snapshot.requestIdentity) === entry) this.verificationApprovalOperations.delete(snapshot.requestIdentity);
    }
  }

  async readSettledPatchAncestry(request: SettledPatchAncestryRequestV02): Promise<SettledPatchAncestryV02 | null> {
    let query: SettledPatchAncestryRequestV02;
    try {
      query = structuredClone(request);
    } catch {
      return null;
    }
    if (!query.taskId || !query.runId || !/^sha256:[0-9a-f]{64}$/u.test(query.resultingRepositoryRevisionDigest)) return null;
    return this.exclusive(async () => {
      if (this.neutral) return null;
      const matches: SettledPatchAncestryV02[] = [];
      for (const claim of this.claims.values()) {
        if (
          claim.status !== 'settled' ||
          !claim.attemptId ||
          claim.receipt.taskId !== query.taskId ||
          claim.receipt.runId !== query.runId ||
          claim.context.subjectKind !== 'repository-action' ||
          (claim.context.runnableNode !== 'Patch' && claim.context.runnableNode !== 'Repair') ||
          claim.context.planApplicability !== 'approved-plan' ||
          claim.context.action.kind !== 'apply_patch' ||
          claim.trustedAdmissionContext.subjectKind !== 'repository-action' ||
          !claim.settlementResult
        )
          continue;
        const attempt = this.attempts.get(claim.attemptId);
        const outcome = attempt?.outcomeReceiptId ? this.outcomeReceipts.get(attempt.outcomeReceiptId) : undefined;
        if (
          !attempt ||
          attempt.status !== 'settled' ||
          !outcome ||
          outcome.subjectKind !== 'repository-action' ||
          outcome.outcome !== 'observed' ||
          outcome.observedResultRevisionDigest !== query.resultingRepositoryRevisionDigest ||
          outcome.claimId !== claim.receipt.claimId ||
          outcome.attemptId !== attempt.receipt.attemptId ||
          claim.settlementResult.receiptId !== outcome.receiptId
        )
          continue;
        const admission = validateRepositoryAdmissionV02(claim.context, claim.trustedAdmissionContext);
        const execution: RepositoryExecutionReceiptV02 = {
          claim: claim.receipt,
          attempt: attempt.receipt,
          outcome,
          settlement: claim.settlementResult,
        };
        if (!admission.ok || !validateRepositoryExecutionReceiptV02(execution, claim.context).ok) continue;
        matches.push({
          admissionContext: structuredClone(claim.context),
          trustedAdmissionContext: structuredClone(claim.trustedAdmissionContext),
          claim: structuredClone(claim.receipt),
          attempt: structuredClone(attempt.receipt),
          outcome: structuredClone(outcome),
          settlement: structuredClone(claim.settlementResult),
          originalTaskState: structuredClone(claim.taskSnapshot),
          originalAuthorityRef: structuredClone(claim.authorityRef),
        });
      }
      return matches.length === 1 ? structuredClone(matches[0] ?? null) : null;
    });
  }

  async readOpenOutcome(attemptId: string): Promise<OpenOutcomeLookupV02 | null> {
    if (this.neutral || typeof attemptId !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(attemptId) || attemptId.includes('..')) {
      return null;
    }
    const attempt = this.attempts.get(attemptId);
    const claim = attempt ? this.claims.get(attempt.claimId) : undefined;
    const outcome = attempt?.outcomeReceiptId ? this.outcomeReceipts.get(attempt.outcomeReceiptId) : undefined;
    if (
      !attempt ||
      !claim ||
      !outcome ||
      (attempt.status !== 'observed-unsettled' && attempt.status !== 'uncertain') ||
      claim.status !== attempt.status ||
      claim.attemptId !== attemptId ||
      attempt.outcomeReceiptId !== outcome.receiptId
    ) {
      return null;
    }
    const validated = validateOpenOutcomeLookupV02(
      {
        status: attempt.status,
        admission: claim.context,
        claim: claim.receipt,
        attempt: attempt.receipt,
        outcome,
      },
      {
        expectedAttemptId: attemptId,
        currentControlVersion: this.currentControlVersion,
      },
    );
    return validated.ok ? (JSON.parse(JSON.stringify(validated.value)) as OpenOutcomeLookupV02) : null;
  }

  private async recordVerificationApprovalCore(request: RecordVerificationApprovalRequestV02): Promise<RecordVerificationApprovalResultV02> {
    const first = await this.exclusive(async () => this.verificationApprovalRequestState(request));
    if (first.outcome !== 'ready') return first.result;
    const context = this.approvalContext(request.decisionId, 'current-verification', first.state, first.authority);
    const resolution = await this.resolvePlanDecisionInContext(request.decisionId, context);
    if (resolution.outcome !== 'resolved') {
      return { outcome: resolution.outcome === 'unavailable' ? 'unavailable' : 'stale', requestIdentity: request.requestIdentity, reasonCode: resolution.reasonCode };
    }
    return this.exclusive(async () => {
      const latest = await this.verificationApprovalRequestState(request);
      if (latest.outcome === 'failed') return latest.result;
      if (!this.equal(first.state, latest.state)) return { outcome: 'stale', requestIdentity: request.requestIdentity, reasonCode: 'OWNER_CAS_CHANGED' };
      const status = resolution.binding.status;
      if (status === 'pending') return this.approvalResult('pending', request, latest.state);
      if (status === 'rejected') {
        const holdRef = `verification-rejected-${request.requestIdentity.slice('sha256:'.length)}`;
        this.mode = 'rejected';
        this.holdRef = holdRef;
        this.currentControlVersion++;
        this.controlEvents.set(holdRef, this.controlEvent(holdRef, latest.state.taskId, latest.state.runId, latest.state.stateVersion, 'rejected', this.currentControlVersion, this.currentEpoch));
        return this.approvalResult('rejected', request, latest.state);
      }
      if (status !== 'approved') return { outcome: 'stale', requestIdentity: request.requestIdentity, reasonCode: 'INVALID_ISSUER_STATUS' };
      const plan = latest.state.plan;
      if (!plan) return { outcome: 'stale', requestIdentity: request.requestIdentity, reasonCode: 'PLAN_MISSING' };
      const decisionRefs = latest.state.approvalDecisionRefs ?? [];
      if (decisionRefs.includes(request.decisionId)) return { outcome: 'conflict', requestIdentity: request.requestIdentity, reasonCode: 'DECISION_ID_ALREADY_USED' };
      const candidate: TaskState = {
        ...latest.state,
        stateVersion: latest.state.stateVersion + 1,
        plan: { ...plan, decisionRef: request.decisionId },
        activeDecisionId: request.decisionId,
        approvalDecisionRefs: [...decisionRefs, request.decisionId],
      };
      if (!validateTaskState(candidate).ok) return { outcome: 'conflict', requestIdentity: request.requestIdentity, reasonCode: 'INVALID_APPROVED_STATE' };
      this.underlying.internalSetTask(candidate);
      this.currentControlVersion++;
      return this.approvalResult('approved', request, candidate);
    });
  }

  private async verificationApprovalRequestState(
    request: RecordVerificationApprovalRequestV02,
  ): Promise<
    | { readonly outcome: 'ready'; readonly state: TaskState; readonly authority: PolicyAuthorityRefV02 }
    | { readonly outcome: 'failed'; readonly result: Extract<RecordVerificationApprovalResultV02, { readonly reasonCode: string }> }
  > {
    const state = await this.underlying.loadTask(request.taskId);
    const authority = this.activeAuthorityRef;
    const fail = (outcome: 'stale' | 'blocked' | 'unavailable' | 'conflict', reasonCode: string) => ({
      outcome: 'failed' as const,
      result: { outcome, requestIdentity: request.requestIdentity, reasonCode } as Extract<RecordVerificationApprovalResultV02, { readonly reasonCode: string }>,
    });
    if (!state || !authority) return fail('unavailable', 'OWNER_STATE_UNAVAILABLE');
    const plan = state.plan;
    if (state.node !== 'Verify' || !plan || plan.decisionRef !== request.originalDecisionId || state.activeDecisionId !== undefined) return fail('stale', 'VERIFY_STATE_MISMATCH');
    if (
      state.taskId !== request.taskId ||
      state.runId !== request.runId ||
      state.workspaceId !== request.workspaceId ||
      state.repositoryId !== request.repositoryId ||
      state.stateVersion !== request.expectedStateVersion ||
      state.repositoryRevisionDigest !== request.expectedRepositoryRevisionDigest ||
      state.planVersion !== request.expectedPlanVersion ||
      !this.equal(this.planMaterialDigest(state), request.expectedPlanMaterialDigest) ||
      this.currentControlVersion !== request.expectedControlVersion ||
      this.currentEpoch !== request.expectedEpoch ||
      authority.decisionAuthorityGeneration !== request.expectedDecisionAuthorityGeneration ||
      !this.equal(this.policyIdentity(authority), request.policyIdentity) ||
      !this.equal(request.policyIdentity, this.policyIdentity(authority))
    )
      return fail('stale', 'OWNER_CAS_MISMATCH');
    if (request.decisionId === request.originalDecisionId || (state.approvalDecisionRefs ?? []).includes(request.decisionId)) return fail('conflict', 'DECISION_ID_ALREADY_USED');
    if (this.mode !== 'runnable' || this.holdRef || this.activeClaimId) return fail('blocked', 'OWNER_CONTROL_BLOCKED');
    return { outcome: 'ready', state, authority };
  }

  private approvalResult(status: 'pending' | 'rejected' | 'approved', request: RecordVerificationApprovalRequestV02, state: TaskState): RecordVerificationApprovalResultV02 {
    return {
      outcome: status,
      requestIdentity: request.requestIdentity,
      decisionId: request.decisionId,
      state: structuredClone(state),
      controlVersion: this.currentControlVersion,
      epoch: this.currentEpoch,
      decisionAuthorityGeneration: this.activeAuthorityRef?.decisionAuthorityGeneration ?? 0,
    };
  }

  private async contextMatchesOwner(decisionId: string, context: VerificationApprovalContextV02): Promise<boolean> {
    if (!this.verificationApprovalVerifier) return false;
    const expectedGeneration = context.expectedDecisionAuthorityGeneration;
    if (context.purpose === 'historical-patch') {
      const matches = [...this.claims.values()].filter(
        claim =>
          claim.receipt.taskId === context.approvalContext.currentTaskId &&
          claim.context.subjectKind === 'repository-action' &&
          (claim.context.runnableNode === 'Patch' || claim.context.runnableNode === 'Repair') &&
          claim.context.planApplicability === 'approved-plan' &&
          claim.taskSnapshot.plan?.decisionRef === decisionId &&
          claim.authorityRef.decisionAuthorityGeneration === expectedGeneration &&
          claim.authorityRef.issuerKeyRef === context.expectedIssuerKeyRef &&
          claim.status === 'settled' &&
          claim.settlementResult?.outcome === 'settled',
      );
      if (matches.length !== 1) return false;
      const original = matches[0]?.taskSnapshot;
      const authority = matches[0]?.authorityRef;
      return !!original && !!authority && this.equal(this.approvalContext(decisionId, 'historical-patch', original, authority), context);
    }
    const task = await this.underlying.loadTask(context.approvalContext.currentTaskId);
    const authority = this.activeAuthorityRef;
    if (
      !task ||
      !authority ||
      authority.decisionAuthorityGeneration !== expectedGeneration ||
      authority.issuerKeyRef !== context.expectedIssuerKeyRef ||
      !decisionId.startsWith('dec-verify-') ||
      !task.plan
    )
      return false;
    const pendingBeforeRebind = task.node === 'Verify' && task.activeDecisionId === undefined;
    const currentPointer = task.plan.decisionRef === decisionId && (task.activeDecisionId === undefined || task.activeDecisionId === decisionId);
    if (!pendingBeforeRebind && !currentPointer) return false;
    return this.equal(this.approvalContext(decisionId, 'current-verification', task, authority), context);
  }

  private approvalContext(decisionId: string, purpose: VerificationApprovalContextV02['purpose'], task: TaskState, authority: PolicyAuthorityRefV02): VerificationApprovalContextV02 {
    const plan = task.plan;
    if (!plan) throw new Error('Plan is required for contextual verification approval');
    const action = {
      actionId: decisionId,
      kind: 'approve_fix_plan' as const,
      planVersion: plan.planVersion,
      strategyDigest: plan.strategyDigest,
      diagnosisEvidenceRefs: plan.evidenceRefs,
      checkSetDigest: plan.checkSetDigest,
    };
    const approvalContext: CompleteApprovalBindingContextV02 = {
      currentTaskId: task.taskId,
      currentWorkspaceId: task.workspaceId,
      currentRepositoryRevisionDigest: task.repositoryRevisionDigest,
      currentPolicyId: authority.policyId,
      currentPolicyVersion: authority.policyVersion,
      currentNormalizedActionDigest: computeCanonicalSha256(action),
      currentPlanVersion: plan.planVersion,
      currentStrategyDigest: plan.strategyDigest,
      currentBaselineRef: plan.baselineRef,
      currentEvidenceRefs: [...plan.evidenceRefs],
      currentCriteriaDigest: computeCanonicalSha256(task.acceptanceCriteria),
      currentCheckSetDigest: plan.checkSetDigest,
    };
    return {
      purpose,
      expectedIssuerKeyRef: authority.issuerKeyRef,
      expectedDecisionAuthorityGeneration: authority.decisionAuthorityGeneration,
      approvalContext,
    };
  }

  private planMaterialDigest(task: TaskState): string {
    const plan = task.plan;
    if (!plan) return '';
    return computeCanonicalSha256({
      taskId: task.taskId,
      planVersion: plan.planVersion,
      diagnosis: plan.diagnosis,
      suspectedCauseLocations: plan.suspectedCauseLocations,
      evidenceRefs: plan.evidenceRefs,
      strategy: plan.strategy,
      scopedChanges: plan.scopedChanges,
      checkSetDigest: plan.checkSetDigest,
      baselineRef: plan.baselineRef,
      strategyDigest: plan.strategyDigest,
      criteriaDigest: computeCanonicalSha256(task.acceptanceCriteria),
    });
  }

  private policyIdentity(authority: PolicyAuthorityRefV02): VerificationPolicyIdentityV02 {
    return {
      policyId: authority.policyId,
      policyVersion: authority.policyVersion,
      configId: authority.configId,
      configVersion: authority.configVersion,
      issuerKeyRef: authority.issuerKeyRef,
    };
  }

  async transition(state: TaskState, expectedVersion: number): Promise<TaskState> {
    const snapshot = structuredClone(state);
    return this.exclusive(() => this.underlying.transition(snapshot, expectedVersion));
  }

  async checkpoint(state: TaskState): Promise<void> {
    const snapshot = structuredClone(state);
    return this.exclusive(() => this.underlying.checkpoint(snapshot));
  }

  async recover(taskId: string): Promise<TaskState> {
    return this.underlying.recover(taskId);
  }

  async claim(context: AdmissionContextV02): Promise<ClaimReceiptV02> {
    let snapshot: AdmissionContextV02;
    try {
      snapshot = structuredClone(context);
    } catch {
      return NEUTRAL_CLAIM_RECEIPT_V02;
    }
    return this.exclusive(async () => {
      context = snapshot;
      if (this.neutral || this.mode !== 'runnable' || !this.validateAdmission(context)) return NEUTRAL_CLAIM_RECEIPT_V02;
      if (this.activeClaimId) {
        const active = this.claims.get(this.activeClaimId);
        if (active && active.status !== 'settled' && active.status !== 'closed') {
          return this.equal(context, active.context) && active.status === 'claimed' ? structuredClone(active.receipt) : NEUTRAL_CLAIM_RECEIPT_V02;
        }
      }
      const task = await this.underlying.loadTask(context.taskId);
      if (!task || !this.contextMatchesTask(context, task) || this.currentControlVersion !== context.expectedControlVersion || this.currentEpoch !== context.expectedEpoch)
        return NEUTRAL_CLAIM_RECEIPT_V02;
      const authorityRef = this.authorityFor(context);
      if (!this.activeAuthorityRef || !this.equal(this.activeAuthorityRef, authorityRef)) return NEUTRAL_CLAIM_RECEIPT_V02;

      const subjectId = context.subjectKind === 'repository-action' ? context.action.actionId : context.providerRequestId;
      const claimId = `claim-${subjectId}`;
      const existing = this.claims.get(claimId);
      if (existing) return existing.status === 'claimed' && this.equal(existing.context, context) ? structuredClone(existing.receipt) : NEUTRAL_CLAIM_RECEIPT_V02;
      const staged = this.stageClaimReservations(context, 'reserve');
      if (!staged) return NEUTRAL_CLAIM_RECEIPT_V02;
      const postClaimControlVersion = this.currentControlVersion + 1;
      const progression = validateProtocolVersionProgressionV02({
        kind: 'claim',
        pre: { taskStateVersion: task.stateVersion, controlVersion: this.currentControlVersion, epoch: this.currentEpoch },
        post: { taskStateVersion: task.stateVersion, controlVersion: postClaimControlVersion, epoch: this.currentEpoch },
      });
      if (!progression.ok) return NEUTRAL_CLAIM_RECEIPT_V02;
      const reservationRefs = context.subjectKind === 'repository-action' ? [...context.reservationRefs] : [context.requestReservationReceipt, ...context.budgetRefs];
      const rawReceipt: ClaimReceiptV02 = {
        claimId,
        claimDigest: '',
        taskId: context.taskId,
        runId: context.runId,
        subjectKind: context.subjectKind,
        planApplicability: context.planApplicability,
        preClaimTaskStateVersion: task.stateVersion,
        preClaimControlVersion: this.currentControlVersion,
        postClaimControlVersion,
        epoch: this.currentEpoch,
        status: 'claimed',
        reservationRefs,
      };
      const claimReceipt: ClaimReceiptV02 = { ...rawReceipt, claimDigest: computeCanonicalSha256({ ...rawReceipt, claimDigest: undefined }) };
      this.commitLedgers(staged);
      this.currentControlVersion = postClaimControlVersion;
      this.claims.set(claimId, {
        receipt: structuredClone(claimReceipt),
        context: structuredClone(context),
        taskSnapshot: structuredClone(task),
        authorityRef: structuredClone(authorityRef),
        trustedAdmissionContext: structuredClone(this.trustedAdmission(context)),
        status: 'claimed',
      });
      this.activeClaimId = claimId;
      return structuredClone(claimReceipt);
    });
  }

  async beginAttempt(claimId: string, executor: ExecutorIdentityV02): Promise<AttemptReceiptV02> {
    let actor: ExecutorIdentityV02;
    try {
      actor = structuredClone(executor);
    } catch {
      return NEUTRAL_ATTEMPT_RECEIPT_V02;
    }
    if (!this.validExecutorIdentity(actor)) return NEUTRAL_ATTEMPT_RECEIPT_V02;
    return this.exclusive(async () => {
      executor = actor;
      if (this.neutral) return NEUTRAL_ATTEMPT_RECEIPT_V02;
      const claim = this.claims.get(claimId);
      if (
        !claim ||
        claim.status !== 'claimed' ||
        this.activeClaimId !== claimId ||
        this.mode !== 'runnable' ||
        this.currentEpoch !== claim.receipt.epoch ||
        this.currentControlVersion !== claim.receipt.postClaimControlVersion ||
        !this.activeAuthorityRef ||
        !this.equal(this.activeAuthorityRef, claim.authorityRef)
      )
        return NEUTRAL_ATTEMPT_RECEIPT_V02;
      const minGeneration = this.fencedActors.get(executor.adapterIdentity) ?? 0;
      if (this.fencedIncarnationKeys.has(this.incarnationKey(executor)) || executor.fencingGeneration < Math.max(1, minGeneration) || executor.payloadDigest !== this.actorPayloadDigest(claim.context))
        return NEUTRAL_ATTEMPT_RECEIPT_V02;
      const task = await this.underlying.loadTask(claim.receipt.taskId);
      if (!task || !this.contextMatchesTask(claim.context, task) || !this.equal(this.taskSemantic(task), this.taskSemantic(claim.taskSnapshot))) return NEUTRAL_ATTEMPT_RECEIPT_V02;

      const repairPatch = this.isRepairPatch(claim.context);
      const nextTaskVersion = task.stateVersion + (repairPatch ? 1 : 0);
      const nextControlVersion = this.currentControlVersion + 1;
      const progression = validateProtocolVersionProgressionV02({
        kind: 'begin-attempt',
        isRepairPatch: repairPatch,
        pre: { taskStateVersion: task.stateVersion, controlVersion: this.currentControlVersion, epoch: this.currentEpoch },
        post: { taskStateVersion: nextTaskVersion, controlVersion: nextControlVersion, epoch: this.currentEpoch },
      });
      if (!progression.ok) return NEUTRAL_ATTEMPT_RECEIPT_V02;

      const attemptId = `att-${claimId}`;
      const receipt: AttemptReceiptV02 = {
        attemptId,
        claimId,
        taskId: claim.receipt.taskId,
        executorIdentity: structuredClone(executor),
        preAttemptTaskStateVersion: task.stateVersion,
        postBeginTaskStateVersion: nextTaskVersion,
        preAttemptControlVersion: this.currentControlVersion,
        postBeginControlVersion: nextControlVersion,
        epoch: this.currentEpoch,
        status: 'attempting',
      };
      if (
        !validateAttemptReceiptV02(receipt, {
          expectedTaskId: claim.receipt.taskId,
          expectedClaimId: claimId,
          expectedAttemptId: attemptId,
          expectedEpoch: this.currentEpoch,
          isRepairPatch: repairPatch,
        }).ok
      )
        return NEUTRAL_ATTEMPT_RECEIPT_V02;

      const staged = new Map<string, BudgetLedger>();
      if (repairPatch) {
        if (claim.context.subjectKind !== 'repository-action') return NEUTRAL_ATTEMPT_RECEIPT_V02;
        const ledger = this.underlying.getLedgers().find(item => item.scope === 'task' && item.kind === 'repair');
        const next = this.stageReservation(ledger, { reservationId: claim.context.reservationRefs[0] ?? '', keyedId: claim.context.action.actionId, amount: 1 }, 'consume');
        if (!next) return NEUTRAL_ATTEMPT_RECEIPT_V02;
        staged.set('task:repair', next);
      }
      if (claim.context.subjectKind === 'provider-request' && claim.context.role === 'reviewer') {
        const iterationSpecs = this.reviewerIterationSpecs(claim.context);
        if (!iterationSpecs?.length) return NEUTRAL_ATTEMPT_RECEIPT_V02;
        for (const spec of iterationSpecs) {
          const key = `${spec.scope}:${spec.kind}`;
          const ledger = staged.get(key) ?? this.underlying.getLedgers().find(item => item.scope === spec.scope && item.kind === spec.kind);
          const next = this.stageReservation(ledger, spec, 'consume');
          if (!next) return NEUTRAL_ATTEMPT_RECEIPT_V02;
          staged.set(key, next);
        }
      }
      let nextTask: TaskState | undefined;
      if (repairPatch) {
        nextTask = { ...task, node: 'Patch', stateVersion: nextTaskVersion, budgetLedgers: [...this.underlying.getLedgers()] };
        if (!validateTaskState(nextTask).ok) return NEUTRAL_ATTEMPT_RECEIPT_V02;
      }
      this.commitLedgers(staged);
      if (nextTask) this.underlying.internalSetTask({ ...nextTask, budgetLedgers: [...this.underlying.getLedgers()] });
      this.currentControlVersion = nextControlVersion;
      claim.status = 'attempting';
      claim.attemptId = attemptId;
      this.attempts.set(attemptId, { receipt: structuredClone(receipt), claimId, status: 'attempting' });
      return structuredClone(receipt);
    });
  }

  async confirmDispatch(request: DispatchConfirmationRequestV02): Promise<DispatchConfirmationResultV02> {
    const snapshot = parseDispatchConfirmationRequestV02(request);
    if (!snapshot) return NEUTRAL_DISPATCH_CONFIRMATION_RESULT_V02;
    return this.exclusive(async () => {
      if (this.neutral) return NEUTRAL_DISPATCH_CONFIRMATION_RESULT_V02;
      const claim = this.claims.get(snapshot.claimId);
      const attempt = claim?.attemptId ? this.attempts.get(claim.attemptId) : undefined;
      const task = claim ? await this.underlying.loadTask(claim.receipt.taskId) : null;
      const fence = this.fenceProofs.get(snapshot.claimId);
      if (
        !claim ||
        !attempt ||
        !task ||
        fence !== undefined ||
        attempt.claimId !== snapshot.claimId ||
        claim.attemptId !== snapshot.attemptId ||
        attempt.receipt.attemptId !== snapshot.attemptId ||
        attempt.outcomeReceiptId !== undefined ||
        this.activeClaimId !== snapshot.claimId ||
        this.currentEpoch !== snapshot.expectedEpoch ||
        claim.receipt.epoch !== snapshot.expectedEpoch ||
        attempt.receipt.epoch !== snapshot.expectedEpoch ||
        !this.activeAuthorityRef ||
        !this.equal(this.activeAuthorityRef, claim.authorityRef) ||
        task.stateVersion !== attempt.receipt.postBeginTaskStateVersion ||
        snapshot.payloadDigest !== attempt.receipt.executorIdentity.payloadDigest ||
        snapshot.payloadDigest !== this.actorPayloadDigest(claim.context) ||
        snapshot.expectedControlVersion !== attempt.receipt.postBeginControlVersion
      ) {
        return NEUTRAL_DISPATCH_CONFIRMATION_RESULT_V02;
      }

      const nextControlVersion = attempt.receipt.postBeginControlVersion + 1;
      const alreadyCommittedControl = this.currentControlVersion > nextControlVersion || (this.currentControlVersion === nextControlVersion && this.mode === 'runnable' && this.holdRef === null);
      if (claim.status === 'dispatched' && attempt.status === 'dispatched' && alreadyCommittedControl) {
        return {
          outcome: 'already-dispatched',
          claimId: snapshot.claimId,
          attemptId: snapshot.attemptId,
          controlVersion: nextControlVersion,
        };
      }

      if (
        claim.status !== 'attempting' ||
        attempt.status !== 'attempting' ||
        this.mode !== 'runnable' ||
        this.holdRef !== null ||
        this.currentControlVersion !== attempt.receipt.postBeginControlVersion
      ) {
        return NEUTRAL_DISPATCH_CONFIRMATION_RESULT_V02;
      }

      attempt.dispatchConfirmed = true;
      attempt.status = 'dispatched';
      claim.dispatchConfirmed = true;
      claim.status = 'dispatched';
      this.currentControlVersion = nextControlVersion;
      return {
        outcome: 'dispatched',
        claimId: snapshot.claimId,
        attemptId: snapshot.attemptId,
        controlVersion: nextControlVersion,
      };
    });
  }

  async recordOutcome(receipt: AttemptOutcomeReceiptV02): Promise<OutcomeRecordResultV02> {
    let snapshot: AttemptOutcomeReceiptV02;
    try {
      snapshot = structuredClone(receipt);
    } catch {
      return NEUTRAL_OUTCOME_RECORD_RESULT_V02;
    }
    if (!snapshot || typeof snapshot !== 'object') return NEUTRAL_OUTCOME_RECORD_RESULT_V02;
    return this.exclusive(async () => {
      receipt = snapshot;
      if (this.neutral) return NEUTRAL_OUTCOME_RECORD_RESULT_V02;
      const priorReceipt = this.outcomeReceipts.get(receipt.receiptId);
      if (priorReceipt) return this.equal(priorReceipt, receipt) ? { outcome: 'already-recorded', receiptId: receipt.receiptId } : NEUTRAL_OUTCOME_RECORD_RESULT_V02;
      const attempt = this.attempts.get(receipt.attemptId);
      const claim = this.claims.get(receipt.claimId);
      const validPending =
        (claim?.status === 'attempting' && (attempt?.status === 'attempting' || attempt?.status === 'dispatched')) || (claim?.status === 'dispatched' && attempt?.status === 'dispatched');
      if (
        !attempt ||
        attempt.claimId !== receipt.claimId ||
        !claim ||
        claim.attemptId !== attempt.receipt.attemptId ||
        !validPending ||
        attempt.outcomeReceiptId !== undefined ||
        this.currentEpoch !== claim.receipt.epoch
      )
        return NEUTRAL_OUTCOME_RECORD_RESULT_V02;
      const task = await this.underlying.loadTask(claim.receipt.taskId);
      if (!task || !validateAttemptOutcomeReceiptV02(receipt, this.outcomeContext(claim, attempt, task)).ok || receipt.outcome === 'proven-not-dispatched') return NEUTRAL_OUTCOME_RECORD_RESULT_V02;
      const launchVerdict = inspectPossibleLaunchEvidence(claim.context, claim.receipt, attempt.receipt, receipt);
      if (launchVerdict === 'malformed') return NEUTRAL_OUTCOME_RECORD_RESULT_V02;

      let stagedLedgers = new Map<string, BudgetLedger>();
      if (receipt.outcome === 'observed' && receipt.subjectKind === 'provider-request') {
        if (!receipt.observedUsage || !validateProviderUsage(receipt.observedUsage).ok) return NEUTRAL_OUTCOME_RECORD_RESULT_V02;
        const budgetRefs = claim.context.subjectKind === 'provider-request' ? claim.context.budgetRefs : [];
        const specs = this.providerSpecs(claim.context);
        if (!specs || specs.some(spec => !budgetRefs.includes(spec.reservationId))) return NEUTRAL_OUTCOME_RECORD_RESULT_V02;
        const settled = this.stageClaimReservations(claim.context, 'settle', receipt.observedUsage);
        if (!settled) return NEUTRAL_OUTCOME_RECORD_RESULT_V02;
        stagedLedgers = settled;
      } else if (receipt.outcome === 'observed' && receipt.subjectKind === 'repository-action' && receipt.repositoryOperation === 'run-command') {
        const settled = this.stageClaimReservations(claim.context, 'settle');
        if (!settled) return NEUTRAL_OUTCOME_RECORD_RESULT_V02;
        stagedLedgers = settled;
      }

      let nextTask: TaskState | undefined;
      let invalidationPlan: { readonly nextTask: TaskState; commit(): void } | undefined;
      let isUnsettled = false;
      if (receipt.outcome === 'observed' && receipt.subjectKind === 'repository-action') {
        const transition = receipt.proposedEffects.taskTransition;
        const repairPatch = this.isRepairPatch(claim.context);
        const diagnosticPatch = this.isDiagnosticPatch(claim.context);
        const expectedFromNode = repairPatch ? 'Patch' : claim.context.runnableNode;
        const expectedToNode = repairPatch ? 'Verify' : undefined;
        if (repairPatch && (transition.kind !== 'transition' || transition.fromNode !== expectedFromNode || transition.toNode !== expectedToNode)) return NEUTRAL_OUTCOME_RECORD_RESULT_V02;
        if (diagnosticPatch && transition.kind !== 'none') return NEUTRAL_OUTCOME_RECORD_RESULT_V02;
        if (!repairPatch && transition.kind === 'transition') return NEUTRAL_OUTCOME_RECORD_RESULT_V02;
        const expectedRevision = claim.taskSnapshot.repositoryRevisionDigest;
        if (task.stateVersion !== attempt.receipt.postBeginTaskStateVersion || !this.taskMatchesAttempt(claim, task, repairPatch, expectedRevision)) {
          isUnsettled = true;
        } else if (this.isRepositoryPatch(claim.context)) {
          if (!receipt.observedResultRevisionDigest) return NEUTRAL_OUTCOME_RECORD_RESULT_V02;
          invalidationPlan = this.stagePatchInvalidation(task, receipt.claimId, expectedRevision, receipt.observedResultRevisionDigest, receipt.proposedEffects.invalidatedEvidence, repairPatch);
          nextTask = invalidationPlan.nextTask;
          if (!validateTaskState(nextTask).ok) return NEUTRAL_OUTCOME_RECORD_RESULT_V02;
        }
      }

      this.commitLedgers(stagedLedgers);
      if (invalidationPlan) invalidationPlan.commit();
      if (nextTask) this.underlying.internalSetTask({ ...nextTask, budgetLedgers: [...this.underlying.getLedgers()] });
      if (claim.dispatchConfirmed === true || claim.status === 'dispatched' || attempt.dispatchConfirmed === true || attempt.status === 'dispatched') {
        claim.dispatchConfirmed = true;
        attempt.dispatchConfirmed = true;
      }
      if (launchVerdict === 'present-valid') {
        claim.possibleLaunch = true;
        attempt.possibleLaunch = true;
      }
      this.outcomeReceipts.set(receipt.receiptId, structuredClone(receipt));
      attempt.outcomeReceiptId = receipt.receiptId;
      if (receipt.outcome === 'uncertain') {
        claim.status = 'uncertain';
        attempt.status = 'uncertain';
        this.currentControlVersion++;
        return { outcome: 'uncertain', receiptId: receipt.receiptId };
      }
      if (isUnsettled) {
        claim.status = 'observed-unsettled';
        attempt.status = 'observed-unsettled';
        this.currentControlVersion++;
        return { outcome: 'recorded-unsettled', receiptId: receipt.receiptId };
      }
      claim.status = 'settled';
      attempt.status = 'settled';
      this.currentControlVersion++;
      if (this.activeClaimId === receipt.claimId) this.activeClaimId = undefined;
      const settlement: OutcomeRecordResultV02 & { readonly outcome: 'settled' } = { outcome: 'settled', receiptId: receipt.receiptId };
      claim.settlementResult = structuredClone(settlement);
      return structuredClone(settlement);
    });
  }

  async reconcileObservedOutcome(receipt: AttemptReconciliationReceiptV02): Promise<ReconciliationResultV02> {
    let snapshot: AttemptReconciliationReceiptV02;
    try {
      snapshot = structuredClone(receipt);
    } catch {
      return NEUTRAL_RECONCILIATION_RESULT_V02;
    }
    if (!snapshot || typeof snapshot !== 'object') return NEUTRAL_RECONCILIATION_RESULT_V02;
    return this.exclusive(async () => {
      receipt = snapshot;
      if (this.neutral) return NEUTRAL_RECONCILIATION_RESULT_V02;
      const replay = this.reconciliationReplay(receipt);
      if (replay) return replay;
      const predecessor = this.outcomeReceipts.get(receipt.predecessorReceiptId);
      const claim = this.claims.get(receipt.claimId);
      const attempt = claim?.attemptId ? this.attempts.get(claim.attemptId) : undefined;
      if (
        !predecessor ||
        predecessor.outcome !== 'observed' ||
        predecessor.receiptDigest !== receipt.predecessorReceiptDigest ||
        !claim ||
        claim.status !== 'observed-unsettled' ||
        claim.attemptId !== receipt.attemptId ||
        !attempt ||
        attempt.outcomeReceiptId !== predecessor.receiptId ||
        this.currentEpoch !== claim.receipt.epoch
      )
        return { outcome: 'conflict', receiptId: receipt.reconciliationId };
      const task = await this.underlying.loadTask(claim.receipt.taskId);
      if (!task) return { outcome: 'conflict', receiptId: receipt.reconciliationId };
      const evidenceRefs = predecessor.evidenceRefs;
      const validation = validateAttemptReconciliationReceiptV02(receipt, this.reconciliationContext(claim, attempt, predecessor, receipt, task, evidenceRefs));
      if (!validation.ok) return { outcome: 'conflict', receiptId: receipt.reconciliationId };
      if (!this.observedCommandAccountingMatches(claim, predecessor)) return { outcome: 'conflict', receiptId: receipt.reconciliationId };

      const repairPatch = this.isRepairPatch(claim.context);
      const diagnosticPatch = this.isDiagnosticPatch(claim.context);
      let nextTask: TaskState | undefined;
      let invalidationPlan: { readonly nextTask: TaskState; commit(): void } | undefined;
      if (repairPatch || diagnosticPatch) {
        if (claim.context.subjectKind !== 'repository-action' || predecessor.subjectKind !== 'repository-action') return { outcome: 'conflict', receiptId: receipt.reconciliationId };
        const transition = predecessor.proposedEffects.taskTransition;
        const resultRevision = predecessor.observedResultRevisionDigest;
        const transitionMatches = repairPatch ? transition.kind === 'transition' && transition.fromNode === 'Patch' && transition.toNode === 'Verify' : transition.kind === 'none';
        if (!resultRevision || !transitionMatches || !this.taskMatchesAttempt(claim, task, repairPatch, resultRevision)) return { outcome: 'conflict', receiptId: receipt.reconciliationId };
        invalidationPlan = this.stagePatchInvalidation(
          task,
          claim.receipt.claimId,
          claim.taskSnapshot.repositoryRevisionDigest,
          resultRevision,
          predecessor.proposedEffects.invalidatedEvidence,
          repairPatch,
        );
        nextTask = invalidationPlan.nextTask;
        if (!validateTaskState(nextTask).ok) return { outcome: 'conflict', receiptId: receipt.reconciliationId };
      } else if (!this.taskMatchesAttempt(claim, task, false, claim.taskSnapshot.repositoryRevisionDigest)) {
        return { outcome: 'conflict', receiptId: receipt.reconciliationId };
      }

      if (invalidationPlan) invalidationPlan.commit();
      if (nextTask) this.underlying.internalSetTask({ ...nextTask, budgetLedgers: [...this.underlying.getLedgers()] });
      this.currentControlVersion++;
      claim.status = 'settled';
      attempt.status = 'settled';
      if (this.activeClaimId === receipt.claimId) this.activeClaimId = undefined;
      this.reconciliationReceipts.set(receipt.reconciliationId, structuredClone(receipt));
      return { outcome: 'settled', receiptId: receipt.reconciliationId };
    });
  }

  async reconcileUncertain(receipt: AttemptReconciliationReceiptV02, includePatchRevision?: boolean): Promise<ReconciliationResultV02> {
    let snapshot: AttemptReconciliationReceiptV02;
    try {
      snapshot = structuredClone(receipt);
    } catch {
      return NEUTRAL_RECONCILIATION_RESULT_V02;
    }
    if (!snapshot || typeof snapshot !== 'object') return NEUTRAL_RECONCILIATION_RESULT_V02;
    return this.exclusive(async () => {
      receipt = snapshot;
      if (this.neutral) return NEUTRAL_RECONCILIATION_RESULT_V02;
      const replay = this.reconciliationReplay(receipt);
      if (replay) {
        if (!includePatchRevision || replay.outcome !== 'settled' || receipt.reconciliationKind !== 'uncertain-attempt' || receipt.disposition !== 'observed-and-accounted') return replay;
        const evidence = this.recoveryEvidence.get(receipt.predecessorReceiptId);
        const claim = this.claims.get(receipt.claimId);
        if (!claim || !evidence || !this.isValidRecoveryEvidence(evidence) || evidence.effectEvidenceRef.digest !== receipt.effectEvidenceRef.digest || !evidence.observedRevisionDigest)
          return { outcome: 'conflict', receiptId: receipt.reconciliationId };
        return { ...replay, observedRevisionDigest: evidence.observedRevisionDigest };
      }
      const predecessor = this.outcomeReceipts.get(receipt.predecessorReceiptId);
      const claim = this.claims.get(receipt.claimId);
      const attempt = claim?.attemptId ? this.attempts.get(claim.attemptId) : undefined;
      if (
        !predecessor ||
        predecessor.outcome !== 'uncertain' ||
        predecessor.receiptDigest !== receipt.predecessorReceiptDigest ||
        !claim ||
        claim.status !== 'uncertain' ||
        claim.attemptId !== receipt.attemptId ||
        !attempt ||
        attempt.outcomeReceiptId !== predecessor.receiptId ||
        this.currentEpoch !== claim.receipt.epoch
      )
        return { outcome: 'conflict', receiptId: receipt.reconciliationId };
      const task = await this.underlying.loadTask(claim.receipt.taskId);
      if (!task) return { outcome: 'conflict', receiptId: receipt.reconciliationId };
      const data = receipt as unknown as Record<string, unknown>;
      const disposition = data['disposition'];
      const launchVerdict = inspectPossibleLaunchEvidence(claim.context, claim.receipt, attempt.receipt, predecessor);
      if (launchVerdict === 'malformed') throw new CorruptRecordError('Corrupted UC-03 outcome record: malformed possible-launch evidence');
      const possible = claim.possibleLaunch === true || attempt.possibleLaunch === true;
      if (possible && launchVerdict !== 'present-valid') throw new CorruptRecordError('Corrupted UC-03 outcome record: missing or mismatched possible-launch evidence');
      if (
        disposition === 'proven-not-dispatched' &&
        (claim.dispatchConfirmed === true || attempt.dispatchConfirmed === true || attempt.status === 'dispatched' || possible || launchVerdict === 'present-valid')
      ) {
        return { outcome: 'conflict', receiptId: receipt.reconciliationId };
      }
      const evidence = disposition === 'observed-and-accounted' ? this.recoveryEvidence.get(predecessor.receiptId) : undefined;
      const fence = this.fenceProofs.get(claim.receipt.claimId);
      if (!fence || (disposition === 'observed-and-accounted' && !evidence)) return { outcome: 'conflict', receiptId: receipt.reconciliationId };
      if (fence.holdRef !== this.holdRef || this.mode === 'runnable') return { outcome: 'blocked', receiptId: receipt.reconciliationId };
      const trustedEvidence = evidence ? [evidence.effectEvidenceRef, ...evidence.accountingEvidenceRefs] : fence.adapterEvidenceRefs;
      const validation = validateAttemptReconciliationReceiptV02(receipt, this.reconciliationContext(claim, attempt, predecessor, receipt, task, trustedEvidence, evidence, fence));
      if (!validation.ok) return { outcome: 'conflict', receiptId: receipt.reconciliationId };

      let staged = new Map<string, BudgetLedger>();
      let nextTask: TaskState | undefined;
      let invalidationPlan: { readonly nextTask: TaskState; commit(): void } | undefined;
      if (claim.context.subjectKind === 'provider-request') {
        if (disposition === 'observed-and-accounted') {
          if (!evidence?.observedUsage) return { outcome: 'conflict', receiptId: receipt.reconciliationId };
          const next = this.stageClaimReservations(claim.context, 'settle', evidence.observedUsage);
          if (!next) return { outcome: 'conflict', receiptId: receipt.reconciliationId };
          staged = next;
        } else if (disposition === 'proven-not-dispatched') {
          const next = this.stageClaimReservations(claim.context, 'release');
          if (!next) return { outcome: 'conflict', receiptId: receipt.reconciliationId };
          staged = next;
        }
      } else if (disposition === 'observed-and-accounted') {
        const repairPatch = this.isRepairPatch(claim.context);
        if (this.isRepositoryPatch(claim.context)) {
          if (!evidence?.observedRevisionDigest || !evidence.invalidatedEvidence || !this.taskMatchesAttempt(claim, task, repairPatch, claim.taskSnapshot.repositoryRevisionDigest)) {
            return { outcome: 'blocked', receiptId: receipt.reconciliationId };
          }
          invalidationPlan = this.stagePatchInvalidation(
            task,
            claim.receipt.claimId,
            claim.taskSnapshot.repositoryRevisionDigest,
            evidence.observedRevisionDigest,
            evidence.invalidatedEvidence,
            repairPatch,
          );
          nextTask = invalidationPlan.nextTask;
          if (!validateTaskState(nextTask).ok) return { outcome: 'conflict', receiptId: receipt.reconciliationId };
        } else if (!this.taskMatchesAttempt(claim, task, false, claim.taskSnapshot.repositoryRevisionDigest)) {
          return { outcome: 'blocked', receiptId: receipt.reconciliationId };
        }
        if (claim.context.action.kind === 'run_command') {
          const next = this.stageClaimReservations(claim.context, 'settle');
          if (!next) return { outcome: 'conflict', receiptId: receipt.reconciliationId };
          staged = next;
        }
      } else if (disposition === 'proven-not-dispatched' && claim.context.action.kind === 'run_command') {
        const next = this.stageClaimReservations(claim.context, 'release');
        if (!next) return { outcome: 'conflict', receiptId: receipt.reconciliationId };
        staged = next;
      }

      this.commitLedgers(staged);
      if (invalidationPlan) invalidationPlan.commit();
      if (nextTask) this.underlying.internalSetTask({ ...nextTask, budgetLedgers: [...this.underlying.getLedgers()] });
      if (fence) {
        this.fencedActors.set(fence.recipientIdentity.adapterIdentity, fence.fencingGeneration);
        this.fencedIncarnationKeys.add(this.incarnationKey(fence.recipientIdentity));
      }
      this.currentControlVersion++;
      claim.status = 'settled';
      attempt.status = 'settled';
      if (this.activeClaimId === receipt.claimId) this.activeClaimId = undefined;
      this.reconciliationReceipts.set(receipt.reconciliationId, structuredClone(receipt));
      return { outcome: 'settled', receiptId: receipt.reconciliationId, ...(includePatchRevision && nextTask ? { observedRevisionDigest: nextTask.repositoryRevisionDigest } : {}) };
    });
  }

  async closeUnattemptedClaim(receipt: ClaimClosureReceiptV02): Promise<ClaimClosureResultV02> {
    let snapshot: ClaimClosureReceiptV02;
    try {
      snapshot = structuredClone(receipt);
    } catch {
      return NEUTRAL_CLAIM_CLOSURE_RESULT_V02;
    }
    if (!snapshot || typeof snapshot !== 'object') return NEUTRAL_CLAIM_CLOSURE_RESULT_V02;
    return this.exclusive(async () => {
      receipt = snapshot;
      if (this.neutral) return NEUTRAL_CLAIM_CLOSURE_RESULT_V02;
      const prior = this.claimClosureReceipts.get(receipt.receiptId);
      if (prior) return this.equal(prior, receipt) ? { closed: true, receiptId: receipt.receiptId } : { closed: false, receiptId: receipt.receiptId };
      const claim = this.claims.get(receipt.claimId);
      const fence = claim && this.fenceProofs.get(receipt.claimId);
      if (
        !claim ||
        claim.status !== 'claimed' ||
        claim.attemptId ||
        (this.attempts.size && [...this.attempts.values()].some(attempt => attempt.claimId === receipt.claimId)) ||
        this.activeClaimId !== receipt.claimId ||
        !fence ||
        this.mode === 'runnable' ||
        !this.holdRef ||
        fence.holdRef !== this.holdRef ||
        receipt.reason !== this.holdRef ||
        !this.equal(receipt.fencedExecutorIdentity, fence.fencedExecutorIdentity) ||
        !this.equal(receipt.unconsumedReservations, claim.receipt.reservationRefs)
      ) {
        return { closed: false, receiptId: receipt.receiptId };
      }
      const validationContext: ClaimClosureValidationContextV02 = {
        expectedTaskId: claim.receipt.taskId,
        expectedClaimId: claim.receipt.claimId,
        claim: { ...claim.receipt, hasCommittedAttempt: false },
        hasCommittedAttempt: false,
        expectedAdapterIdentity: fence.fencedExecutorIdentity.adapterIdentity,
        expectedMinFencingGeneration: fence.fencingGeneration,
        expectedFencedExecutorIdentity: fence.fencedExecutorIdentity,
      };
      if (!validateClaimClosureReceiptV02(receipt, validationContext).ok) return { closed: false, receiptId: receipt.receiptId };
      const task = await this.underlying.loadTask(claim.receipt.taskId);
      if (!task || !this.contextMatchesTask(claim.context, task)) return { closed: false, receiptId: receipt.receiptId };
      const staged = this.releaseClaimReservations(claim);
      if (!staged) return { closed: false, receiptId: receipt.receiptId };
      this.commitLedgers(staged);
      claim.status = 'closed';
      if (this.activeClaimId === receipt.claimId) this.activeClaimId = undefined;
      this.currentControlVersion++;
      this.claimClosureReceipts.set(receipt.receiptId, structuredClone(receipt));
      return { closed: true, receiptId: receipt.receiptId };
    });
  }

  private reconciliationReplay(receipt: AttemptReconciliationReceiptV02): ReconciliationResultV02 | null {
    const prior = this.reconciliationReceipts.get(receipt.reconciliationId);
    if (!prior) return null;
    return this.equal(prior, receipt) ? { outcome: 'settled', receiptId: receipt.reconciliationId } : { outcome: 'conflict', receiptId: receipt.reconciliationId };
  }
}
