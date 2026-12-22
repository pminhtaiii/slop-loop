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
  type ApprovalBinding,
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
  validateApprovalBinding,
  isVerificationApprovalContextV02,
  isVerificationApprovalResolutionV02,
  isRecordVerificationApprovalRequestV02,
  isVerificationAuthoritySnapshotV02,
  type DispatchConfirmationRequestV02,
  type DispatchConfirmationResultV02,
  NEUTRAL_DISPATCH_CONFIRMATION_RESULT_V02,
} from '../../../../src/contracts/foundation/uc03.ts';
import type { PolicyAuthorityRefV02, SafeReferenceV02 } from '../../../../src/contracts/foundation/uc03/v02/ports.ts';
import type { ReviewObservationV1 } from '../../../../src/contracts/review.ts';
import { type SettlementInvalidationV02 } from '../../../../src/persistence/adapters/state-port-test-support.ts';
import type { BaselineEvidenceCandidate } from '../../../../src/uc03/investigation-types.ts';
import { authorityRefV02 } from '../../../../src/approvals/control-v02.ts';
import { DEFAULT_CONTROL, type ControlRecordV02, type StoredClaimV02 } from '../../../../src/persistence/adapters/state-port-test-support.ts';
import { equal } from '../../../../src/persistence/adapters/state-port-test-support.ts';
import { claims } from '../../../../src/persistence/adapters/state-port-test-support.ts';
import { dispatch } from '../../../../src/persistence/adapters/state-port-test-support.ts';
import { reconcile } from '../../../../src/persistence/adapters/state-port-test-support.ts';
import { control } from '../../../../src/persistence/adapters/state-port-test-support.ts';
import { journal } from '../../../../src/persistence/adapters/state-port-test-support.ts';
import { taskOperations } from '../../../../src/persistence/adapters/state-port-test-support.ts';
import type { TaskOperationOptions } from '../../../../src/persistence/adapters/state-port-test-support.ts';
import { publishAuthority } from '../../../../src/persistence/adapters/state-port-test-support.ts';
import { readInvalidatedEvidence, readSettlementInvalidation } from '../../../../src/persistence/adapters/state-port-test-support.ts';
import { MemoryStateRecords } from '../memory-state-records.ts';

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

    this.commitLedgers(new Map([[key, updatedLedger]]));
    const ledgerId = this.ledgerIdentities.get(key) ?? `ledger-${key}`;
    this.reservationIds[ledgerId] = reservationId;

    return reservationId;
  }

  protected commitLedgers(staged: ReadonlyMap<string, BudgetLedger>): void {
    for (const [key, ledger] of staged) this.ledgers.set(key, ledger);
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

    this.commitLedgers(staged);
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

    this.commitLedgers(staged);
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

/** Keeps legacy StatePort callers on the same records as the v02 operations. */
class RecordBackedMemoryStatePort extends MemoryStatePort {
  readonly controlSeed: ControlRecordV02;
  private readonly records: MemoryStateRecords;
  private readonly options: MemoryStatePortOptions | undefined;
  private readonly trusted: TaskOperationOptions['trustedTransitions'];

  constructor(records: MemoryStateRecords, options?: MemoryStatePortV02Options) {
    super(options);
    const mode = options?.initialMode ?? 'runnable';
    this.controlSeed = {
      ...DEFAULT_CONTROL,
      mode,
      controlVersion: options?.initialControlVersion ?? 1,
      epoch: options?.initialEpoch ?? 1,
      activeAuthorityRef: structuredClone(options?.initialAuthorityRef ?? null),
      holdRef: mode === 'runnable' ? null : 'initial-hold',
    };
    this.records = records;
    this.options = options;
    this.trusted = structuredClone(options?.transitionContexts ?? {});
    if (options?.initialTaskState) {
      const initial = { ...options.initialTaskState, budgetLedgers: super.getLedgers() };
      this.internalSetTask(initial);
      records.seed(initial.taskId, [
        { record: { kind: 'checkpoint' }, value: initial },
        { record: { kind: 'control' }, value: this.initialControl(initial) },
      ]);
    }
  }

  private initialControl(state: TaskState): ControlRecordV02 {
    const { holdRef, mode, controlVersion, epoch } = this.controlSeed;
    if (!holdRef) return this.controlSeed;
    const holdEventDigest = computeCanonicalSha256({
      schemaVersion: 'uc04-control-event/0.2-draft',
      eventRef: holdRef,
      taskId: state.taskId,
      runId: state.runId,
      taskStateVersion: state.stateVersion,
      eventKind: mode === 'rejected' ? 'denial' : 'pause',
      mode,
      controlVersion,
      epoch,
    });
    return { ...this.controlSeed, holdEventDigest };
  }

  getTaskId(): string | undefined {
    return this.currentTaskId;
  }

  private taskOptions(): TaskOperationOptions {
    return { store: this.records.store, trustedTransitions: this.trusted, controlSeed: this.controlSeed, transitionContextFor: this.options?.transitionContextFor };
  }

  override internalSetTask(state: TaskState): void {
    this.currentTaskId = state.taskId;
    this.currentRunId = state.runId;
    this.records.seed(state.taskId, [{ record: { kind: 'task' }, value: state }]);
  }

  override internalSetLedger(ledger: BudgetLedger): void {
    const taskId = this.currentTaskId;
    const task = taskId ? this.records.read<TaskState>(taskId, { kind: 'task' }) : null;
    if (!task) {
      super.internalSetLedger(ledger);
      return;
    }
    const ledgers = [...(task.budgetLedgers ?? [])];
    const index = ledgers.findIndex(item => item.scope === ledger.scope && item.kind === ledger.kind);
    if (index < 0) ledgers.push(ledger);
    else ledgers[index] = ledger;
    this.internalSetTask({ ...task, budgetLedgers: ledgers });
  }

  override getLedgers(): readonly BudgetLedger[] {
    const taskId = this.currentTaskId;
    return (taskId ? this.records?.read<TaskState>(taskId, { kind: 'task' })?.budgetLedgers : undefined) ?? super.getLedgers();
  }

  override getLedgerIdentities(): readonly string[] {
    return this.getLedgers().map(ledger => `ledger-${ledger.scope}-${ledger.kind}`);
  }

  override getReservationIds(): Readonly<Record<string, string>> {
    return Object.fromEntries(
      this.getLedgers().flatMap(ledger => {
        const reservation = ledger.reservations.at(-1);
        return reservation ? [[`ledger-${ledger.scope}-${ledger.kind}`, reservation.reservationId]] : [];
      }),
    );
  }

  override loadTask(taskId: string): Promise<TaskState | null> {
    return this.records.store.readTask(taskId);
  }
  private creating = false;

  override async transition(state: TaskState, expectedVersion: number): Promise<TaskState> {
    if (this.creating || (this.currentTaskId && this.currentTaskId !== state.taskId) || (this.currentRunId && this.currentRunId !== state.runId)) {
      throw new StateConflictError('Only the configured task/run is supported');
    }
    this.creating = !this.currentTaskId;
    try {
      const snapshot = taskOperations.validatedTransitionState(state);
      const { store } = this.records;
      const saved = await store.locked(snapshot.taskId, async () => {
        if (expectedVersion === 0 && snapshot.stateVersion === 1 && !(await store.readTask(snapshot.taskId))) {
          if (this.ledgers.size && !equal(snapshot.budgetLedgers, this.getLedgers())) throw new StateConflictError('Stale creation accounting');
          if (!(await store.hasControl(snapshot.taskId))) await store.writeControl(snapshot.taskId, this.initialControl(snapshot));
        }
        return taskOperations.applyTransition(this.taskOptions(), snapshot, expectedVersion);
      });
      this.currentTaskId = saved.taskId;
      this.currentRunId = saved.runId;
      return saved;
    } finally {
      this.creating = false;
    }
  }
  override checkpoint(state: TaskState): Promise<void> {
    return taskOperations.checkpoint(this.taskOptions(), state);
  }
  override recover(taskId: string): Promise<TaskState> {
    return taskOperations.recover(this.taskOptions(), taskId);
  }

  protected override commitLedgers(staged: ReadonlyMap<string, BudgetLedger>): void {
    const task = this.currentTaskId ? this.records.read<TaskState>(this.currentTaskId, { kind: 'task' }) : null;
    if (task) this.internalSetTask({ ...task, budgetLedgers: [...new Map([...this.ledgers, ...staged]).values()] });
    super.commitLedgers(staged);
  }

  private async legacyAccounting<T>(operation: () => Promise<T>): Promise<T> {
    const taskId = this.currentTaskId;
    if (!taskId) return operation();
    return this.records.store.locked(taskId, async () => {
      const ledgers = this.getLedgers();
      this.ledgers.clear();
      for (const ledger of ledgers) this.ledgers.set(`${ledger.scope}:${ledger.kind}`, ledger);
      return operation();
    });
  }

  override reserve(scope: 'task' | 'run', kind: string, amount: number, actionId: string): Promise<string> {
    return this.legacyAccounting(() => super.reserve(scope, kind, amount, actionId));
  }

  override reserveMany(...args: Parameters<MemoryStatePort['reserveMany']>): Promise<ReservationBundle> {
    return this.legacyAccounting(() => super.reserveMany(...args));
  }

  override settle(actionId: string, observed: ProviderUsage): Promise<void> {
    return this.legacyAccounting(() => super.settle(actionId, observed));
  }
}

/** Approval fixtures use production transitions with instance-local record IO. */
export class MemoryStatePortV02 implements StatePortV02 {
  readonly provenance: PortProvenance = 'mock';
  readonly executionGuardApiVersion = '0.2.0' as const;
  private readonly records: MemoryStateRecords;
  private readonly underlying: RecordBackedMemoryStatePort;
  private readonly neutral: boolean;
  private readonly verificationApprovalVerifier: ContextualApprovalVerifierV02 | undefined;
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

  constructor(options?: MemoryStatePortV02Options) {
    this.records = new MemoryStateRecords(options?.initialTaskState?.taskId);
    this.underlying = new RecordBackedMemoryStatePort(this.records, options);
    this.neutral = options?.neutral ?? false;
    this.verificationApprovalVerifier = options?.verificationApprovalVerifier;
    for (const candidate of options?.initialBaselineEvidence ?? []) this.seedBaselineEvidence(candidate);
    for (const item of options?.initialReviewObservations ?? []) this.seedReviewObservation(item);
  }

  private get taskId(): string | undefined {
    return this.underlying.getTaskId();
  }
  private get controlHead(): ControlRecordV02 {
    return (this.taskId ? this.records.read<ControlRecordV02>(this.taskId, { kind: 'control' }) : null) ?? DEFAULT_CONTROL;
  }
  private get currentControlVersion(): number {
    return this.controlHead.controlVersion;
  }
  private get currentEpoch(): number {
    return this.controlHead.epoch;
  }
  private get mode(): MemoryTaskControlModeV02 {
    return this.controlHead.mode;
  }
  private get holdRef(): string | null {
    return this.controlHead.holdRef;
  }
  private get activeAuthorityRef(): PolicyAuthorityRefV02 | null {
    return this.controlHead.activeAuthorityRef;
  }
  private get activeClaimId(): string | null {
    return this.controlHead.activeClaimId;
  }
  private equal(left: unknown, right: unknown): boolean {
    return equal(left, right);
  }
  private validAuthority(ref: PolicyAuthorityRefV02): boolean {
    return authorityRefV02(ref) !== null;
  }

  private exclusive<T>(operation: () => Promise<T>): Promise<T> {
    return this.taskId ? this.records.store.locked(this.taskId, operation) : operation();
  }

  private async recordClaims(): Promise<StoredClaimV02[]> {
    if (!this.taskId) return [];
    const claims: StoredClaimV02[] = [];
    for (const name of await this.records.store.listClaimNames(this.taskId)) {
      if (!name.endsWith('.json')) continue;
      const claim = await this.records.store.readClaim(this.taskId, name.slice(0, -5));
      if (claim) claims.push(claim);
    }
    return claims;
  }

  getUnderlying(): MemoryStatePort {
    return this.underlying;
  }
  async reserveReplanAndTransition(
    prior: TaskState,
    next: TaskState,
    proposalId: string,
    configurationId: string,
  ): Promise<{ investigated: TaskState; reservationId: string; trustedReplan: NonNullable<StateTransitionOptions['trusted']> }> {
    return this.records.store.locked(prior.taskId, async () => {
      const current = await this.records.store.readTask(prior.taskId);
      if (!current || computeCanonicalSha256(current) !== computeCanonicalSha256(prior)) throw new StateConflictError('Stale replan state');
      const staged = new MemoryStatePort({ initialTaskState: current });
      const reservationId = await staged.reserve('task', 'replan', 1, proposalId);
      const trustedReplan = {
        replanReservation: { proposalId, taskId: prior.taskId, configurationId, priorCount: prior.replanCount, nextCount: next.replanCount, reservationId },
      };
      const result = validateStateTransition(current, { ...next, budgetLedgers: staged.getLedgers() }, { trusted: trustedReplan });
      if (!result.ok) throw new StateConflictError('Invalid material replan transition');
      const investigated = result.value;
      await this.records.store.writeTask(prior.taskId, investigated);
      return { investigated, reservationId, trustedReplan };
    });
  }
  /** Test-only seed owner; never exported by a production state port. */
  getRecordStorage(): MemoryStateRecords {
    return this.records;
  }
  seedBaselineEvidence(content: BaselineEvidenceCandidate): SafeReferenceV02 {
    return this.records.seedBaselineEvidence(content);
  }
  seedReviewObservation(input: MemoryReviewObservationInputV02): SafeReferenceV02 {
    return this.records.seedReviewObservation(input);
  }
  hasBaselineEvidence(taskId: string, workspaceId: string, repositoryId: string): boolean {
    return this.records.hasBaselineEvidence(taskId, workspaceId, repositoryId);
  }
  hasReviewObservation(digest: string): boolean {
    return this.records.hasReviewObservation(digest);
  }
  recoverReviewObservation(taskId: string, workspaceId: string, repositoryId: string, revision: string, diff: string): string | null {
    return this.records.recoverReviewObservation(taskId, workspaceId, repositoryId, revision, diff);
  }
  hasReviewIdempotencyKey(key: string): boolean {
    return this.records.hasReviewIdempotencyKey(key);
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
  loadTask(taskId: string): Promise<TaskState | null> {
    return this.underlying.loadTask(taskId);
  }
  transition(state: TaskState, expectedVersion: number): Promise<TaskState> {
    return this.underlying.transition(state, expectedVersion);
  }
  checkpoint(state: TaskState): Promise<void> {
    return this.underlying.checkpoint(state);
  }
  recover(taskId: string): Promise<TaskState> {
    return this.underlying.recover(taskId);
  }

  getJournalSnapshot(): MemoryJournalSnapshotV02 {
    const raw = this.taskId ? journal.getJournalSnapshot({ store: this.records.store, initialControl: DEFAULT_CONTROL }, this.taskId) : null;
    if (raw) return raw;
    if (this.taskId) throw new Error('Invalid memory journal snapshot');
    return {
      ...structuredClone(this.underlying.controlSeed),
      claims: [],
      attempts: [],
      outcomes: [],
      reconciliations: [],
      closures: [],
      authorityPublications: [],
      controlEventRefs: [],
      fenceProofs: [],
      recoveryEvidencePredecessorReceiptIds: [],
      fencedIncarnations: [],
    };
  }

  publishAuthority(options: { readonly authorityRef: PolicyAuthorityRefV02; readonly effectiveAt?: string }): Promise<MemoryAuthorityPublicationReceiptV02> {
    return publishAuthority({ store: this.records.store, taskId: this.taskId, initialControl: DEFAULT_CONTROL }, options);
  }
  setTaskControl(taskId: string, mode: MemoryTaskControlModeV02, eventRef: string): Promise<boolean> {
    return control.setTaskControl(this.records.store, taskId, mode, eventRef);
  }
  fenceClaimRecipient(claimId: string, recipient: ExecutorIdentityV02): Promise<MemoryFenceProofV02 | null> {
    return control.fenceClaimRecipient(this.records.store, claimId, recipient);
  }
  fenceAttemptRecipient(claimId: string, recipient: ExecutorIdentityV02): Promise<MemoryFenceProofV02 | null> {
    return control.fenceAttemptRecipient(this.records.store, claimId, recipient);
  }
  publishRecoveryEvidence(evidence: MemoryRecoveryEvidenceV02): Promise<boolean> {
    return this.taskId ? control.publishRecoveryEvidence(this.records.store, this.taskId, evidence) : Promise.resolve(false);
  }
  claim(context: AdmissionContextV02): Promise<ClaimReceiptV02> {
    return this.neutral ? Promise.resolve(NEUTRAL_CLAIM_RECEIPT_V02) : claims.claim({ store: this.records.store, initialControl: DEFAULT_CONTROL }, context);
  }
  beginAttempt(claimId: string, executor: ExecutorIdentityV02): Promise<AttemptReceiptV02> {
    return this.neutral ? Promise.resolve(NEUTRAL_ATTEMPT_RECEIPT_V02) : claims.beginAttempt(this.records.store, claimId, executor);
  }
  confirmDispatch(request: DispatchConfirmationRequestV02): Promise<DispatchConfirmationResultV02> {
    return this.neutral ? Promise.resolve(NEUTRAL_DISPATCH_CONFIRMATION_RESULT_V02) : dispatch.confirmDispatch(this.records.store, request);
  }
  recordOutcome(receipt: AttemptOutcomeReceiptV02): Promise<OutcomeRecordResultV02> {
    return this.neutral ? Promise.resolve(NEUTRAL_OUTCOME_RECORD_RESULT_V02) : claims.recordOutcome(this.records.store, receipt, this.records.evidenceStores);
  }
  reconcileObservedOutcome(receipt: AttemptReconciliationReceiptV02): Promise<ReconciliationResultV02> {
    return this.neutral ? Promise.resolve(NEUTRAL_RECONCILIATION_RESULT_V02) : reconcile.reconcileObservedOutcome(this.records.store, receipt, this.records.evidenceStores);
  }
  reconcileUncertain(receipt: AttemptReconciliationReceiptV02, includePatchRevision?: boolean): Promise<ReconciliationResultV02> {
    return this.neutral ? Promise.resolve(NEUTRAL_RECONCILIATION_RESULT_V02) : reconcile.reconcileUncertain(this.records.store, receipt, includePatchRevision, this.records.evidenceStores);
  }
  closeUnattemptedClaim(receipt: ClaimClosureReceiptV02): Promise<ClaimClosureResultV02> {
    return this.neutral ? Promise.resolve(NEUTRAL_CLAIM_CLOSURE_RESULT_V02) : reconcile.closeUnattemptedClaim(this.records.store, receipt);
  }
  readSettledPatchAncestry(request: SettledPatchAncestryRequestV02): Promise<SettledPatchAncestryV02 | null> {
    return this.neutral ? Promise.resolve(null) : journal.readSettledPatchAncestry(this.records.store, request);
  }
  readOpenOutcome(attemptId: string): Promise<OpenOutcomeLookupV02 | null> {
    return this.neutral ? Promise.resolve(null) : journal.readOpenOutcome(this.records.store, DEFAULT_CONTROL, attemptId);
  }
  readInvalidatedEvidence(claimId: string): Promise<readonly SafeReferenceV02[]> {
    return readInvalidatedEvidence(this.records.store, claimId);
  }
  readSettlementInvalidation(claimId: string): Promise<SettlementInvalidationV02 | null> {
    return readSettlementInvalidation(this.records.store, claimId);
  }

  readVerificationAuthoritySnapshot(taskId: string): Promise<VerificationAuthoritySnapshotV02 | null> {
    return this.exclusive(async () => {
      const task = await this.loadTask(taskId);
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
        activeClaimId: this.activeClaimId,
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
        const head = this.controlHead;
        await this.records.store.writeControl(latest.state.taskId, {
          ...head,
          mode: 'rejected',
          holdRef,
          controlVersion: head.controlVersion + 1,
          holdEventDigest: computeCanonicalSha256({
            schemaVersion: 'uc04-control-event/0.2-draft',
            eventRef: holdRef,
            taskId: latest.state.taskId,
            runId: latest.state.runId,
            taskStateVersion: latest.state.stateVersion,
            eventKind: 'denial',
            mode: 'rejected',
            controlVersion: head.controlVersion + 1,
            epoch: head.epoch,
          }),
        });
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
      await this.records.store.writeControl(latest.state.taskId, { ...this.controlHead, controlVersion: this.currentControlVersion + 1 });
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
      const matches = (await this.recordClaims()).filter(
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
}
