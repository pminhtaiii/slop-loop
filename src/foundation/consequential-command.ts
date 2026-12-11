/** Process-private finite-operation authority. Approval never manufactures executor authority. */
import { computeActionDigest, computeCanonicalSha256 } from '../contracts/foundation/uc03.ts';
import { computeAttemptOutcomeDigest } from '../contracts/foundation/uc03/v02/attempt.ts';
import type {
  CommandView,
  RunCommandAction,
  RepositoryAdmissionContextV02,
  ClaimReceiptV02,
  AttemptReceiptV02,
  RepositoryExecutionReceiptV02,
  RepositoryActionOutcomeReceiptV02,
} from '../contracts/foundation/uc03.ts';
import type { DockerContainerPlan, WorkspaceEffectScope, BorrowedExclusiveLease } from './docker-workspace-types.ts';
import { DockerWorkspaceManager } from './docker-workspace-manager.ts';
import { DockerLifecycleController } from './docker-controller.ts';
import { ConsequentialOperationStore } from '../persistence/adapters/consequential-operation-store.ts';
import type { ConsequentialOperation } from '../persistence/adapters/consequential-operation-records.ts';
import { isConsequentialMeasurement } from '../persistence/adapters/consequential-operation-records.ts';
import type { ConsequentialHelperData } from './consequential-command-scripts.ts';
import { finiteConsequentialAction, type ConsequentialHostPolicy, type ConsequentialIntent } from './consequential-command-scripts.ts';

export interface ConsequentialCapability {
  readonly kind: 'consequential-capability';
}
export type ConsequentialStage = 'spent' | 'post-effect' | 'settled';
interface Entry {
  readonly manager: DockerWorkspaceManager;
  readonly controller: DockerLifecycleController;
  readonly operation: ConsequentialOperation;
  readonly store: ConsequentialOperationStore;
  readonly data: ConsequentialHelperData;
  readonly view: CommandView;
  readonly onStage: ((stage: ConsequentialStage) => Promise<void>) | undefined;
  context?: RepositoryAdmissionContextV02;
  borrower?: BorrowedExclusiveLease;
  scope?: WorkspaceEffectScope | undefined;
  active: boolean;
  spent: boolean;
  verified?: string;
}
const capabilities = new WeakMap<ConsequentialCapability, Entry>();
const admissions = new WeakMap<DockerWorkspaceManager, Map<string, ConsequentialCapability>>();
const plans = new WeakMap<DockerContainerPlan, { capability: ConsequentialCapability; digest: string }>();

/** Host-only factory: inputs are produced by the bound finite producer, never repository data. */
export function issueConsequentialCapability(input: Omit<Entry, 'active' | 'spent'>, intent: ConsequentialIntent, policy: ConsequentialHostPolicy): ConsequentialCapability {
  if (
    !DockerWorkspaceManager.isAuthentic(input?.manager) ||
    !DockerLifecycleController.isAuthentic(input.controller) ||
    input.manager.getController() !== input.controller ||
    !ConsequentialOperationStore.isAuthentic(input.store)
  )
    throw new Error('CONSEQUENTIAL_AUTHENTIC_COLLABORATORS_REQUIRED');
  const finite = finiteConsequentialAction(intent, policy, input.operation.operationId);
  if (!finite || computeActionDigest(finite.action) !== input.operation.actionDigest || computeCanonicalSha256(input.operation.action) !== computeCanonicalSha256(finite.action))
    throw new Error('CONSEQUENTIAL_FINITE_ACTION_REQUIRED');
  const capability = Object.freeze({ kind: 'consequential-capability' as const });
  const entry = { ...input, operation: structuredClone(input.operation), data: structuredClone(input.data), view: structuredClone(input.view), active: false, spent: false };
  capabilities.set(capability, entry);
  return capability;
}
function requireEntry(capability: ConsequentialCapability): Entry {
  const entry = capabilities.get(capability);
  if (!entry) throw new Error('CONSEQUENTIAL_CAPABILITY_INVALID');
  return entry;
}
export function bindConsequentialAdmission(capability: ConsequentialCapability, context: RepositoryAdmissionContextV02): void {
  const entry = requireEntry(capability);
  if (
    context.taskId !== entry.operation.taskId ||
    context.runId !== entry.operation.runId ||
    context.workspaceId !== entry.operation.workspaceId ||
    context.actionDigest !== entry.operation.actionDigest ||
    context.canonicalRevision !== entry.operation.sourceRevision
  )
    throw new Error('CONSEQUENTIAL_ADMISSION_MISMATCH');
  entry.context = structuredClone(context);
  const map = admissions.get(entry.manager) ?? new Map();
  map.set(context.actionDigest, capability);
  admissions.set(entry.manager, map);
}
export function consequentialForAdmission(manager: DockerWorkspaceManager, context: RepositoryAdmissionContextV02): ConsequentialCapability | undefined {
  const capability = admissions.get(manager)?.get(context.actionDigest);
  if (!capability) return undefined;
  const entry = requireEntry(capability);
  if (computeCanonicalSha256(entry.context) !== computeCanonicalSha256(context)) throw new Error('CONSEQUENTIAL_ADMISSION_MISMATCH');
  return capability;
}
export function openConsequentialExecution(capability: ConsequentialCapability, borrower: BorrowedExclusiveLease, scope: WorkspaceEffectScope | undefined): void {
  const entry = requireEntry(capability);
  if (entry.active) throw new Error('CONSEQUENTIAL_ALREADY_ACTIVE');
  entry.manager.validateBorrowedExclusiveLease(borrower, entry.operation.workspaceId, entry.operation.sourceRevision, entry.operation.actionDigest, scope);
  entry.active = true;
  entry.borrower = borrower;
  entry.scope = scope;
}
export function closeConsequentialExecution(capability: ConsequentialCapability): void {
  const entry = requireEntry(capability);
  entry.active = false;
  delete entry.borrower;
  delete entry.scope;
}
export function validateConsequentialInvocation(capability: ConsequentialCapability, action: RunCommandAction, scope: WorkspaceEffectScope | undefined, attemptId?: string): Entry {
  const entry = requireEntry(capability);
  if (!entry.active || !entry.borrower || entry.scope !== scope || computeActionDigest(action) !== entry.operation.actionDigest) throw new Error('CONSEQUENTIAL_INVOCATION_REFUSED');
  entry.manager.validateBorrowedExclusiveLease(entry.borrower, entry.operation.workspaceId, entry.operation.sourceRevision, entry.operation.actionDigest, scope, attemptId);
  return entry;
}
export function markConsequentialPlan(capability: ConsequentialCapability, plan: DockerContainerPlan, action: RunCommandAction, scope: WorkspaceEffectScope | undefined): void {
  if (!validateConsequentialInvocation(capability, action, scope).spent) throw new Error('CONSEQUENTIAL_SPEND_REQUIRED');
  plans.set(plan, { capability, digest: computeCanonicalSha256(plan) });
}
/** Both controller and plan builder require the same authentic, currently active exact tuple. */
export function isConsequentialPlan(plan: DockerContainerPlan): boolean {
  const issued = plans.get(plan);
  if (!issued || issued.digest !== computeCanonicalSha256(plan)) return false;
  const capability = issued.capability;
  const entry = requireEntry(capability);
  validateConsequentialInvocation(capability, entry.operation.action, entry.scope);
  return (
    plan.executable === entry.operation.action.executable &&
    plan.workingDirectory === entry.operation.action.workingDirectory &&
    computeCanonicalSha256(plan.argv) === computeCanonicalSha256(entry.operation.action.argv) &&
    plan.mounts[0]?.source === entry.view.viewId &&
    plan.mounts[1]?.source === entry.operation.scratchIdentity
  );
}
export async function spendConsequential(capability: ConsequentialCapability, context: RepositoryAdmissionContextV02, claim: ClaimReceiptV02, attempt: AttemptReceiptV02): Promise<void> {
  const entry = validateConsequentialInvocation(capability, entryAction(capability), requireEntry(capability).scope, attempt.attemptId);
  const measured = await entry.controller.consequentialHelper(entry.view, 'measure', entry.data, entry.scope);
  if (!isConsequentialMeasurement(measured) || measured.fingerprint !== entry.operation.expected.fingerprint) throw new Error('CONSEQUENTIAL_INPUT_DRIFT');
  await entry.store.spend(entry.operation.operationId, context, claim, attempt);
  entry.spent = true;
  await entry.onStage?.('spent');
}
const entryAction = (capability: ConsequentialCapability) => requireEntry(capability).operation.action;
export async function verifyConsequentialEffect(capability: ConsequentialCapability, attemptId: string): Promise<string> {
  const entry = validateConsequentialInvocation(capability, entryAction(capability), requireEntry(capability).scope, attemptId);
  const proof = await entry.controller.consequentialHelper(entry.view, 'verify', { ...entry.data, expected: entry.operation.expected }, entry.scope, capability);
  if (!isConsequentialMeasurement(proof)) throw new Error('CONSEQUENTIAL_EFFECT_UNVERIFIED');
  await entry.onStage?.('post-effect');
  const effect = computeCanonicalSha256(proof);
  await entry.store.observeVerifiedEffect(entry.operation.operationId, attemptId, effect);
  entry.verified = effect;
  return effect;
}

/** Effectful pointer activation is available only to the live spent receiver operation. */
export function assertConsequentialHelper(
  capability: ConsequentialCapability | undefined,
  controller: DockerLifecycleController,
  view: CommandView,
  data: ConsequentialHelperData,
  scope: WorkspaceEffectScope | undefined,
): void {
  if (!capability) throw new Error('CONSEQUENTIAL_HELPER_CAPABILITY_REQUIRED');
  const entry = validateConsequentialInvocation(capability, entryAction(capability), scope);
  if (!entry.spent) throw new Error('CONSEQUENTIAL_SPEND_REQUIRED');
  if (
    entry.controller !== controller ||
    computeCanonicalSha256(view) !== computeCanonicalSha256(entry.view) ||
    computeCanonicalSha256(data) !== computeCanonicalSha256({ ...entry.data, expected: entry.operation.expected })
  )
    throw new Error('CONSEQUENTIAL_HELPER_BINDING');
}
export async function settleConsequential(capability: ConsequentialCapability, receipt: RepositoryExecutionReceiptV02): Promise<void> {
  const entry = requireEntry(capability);
  if (!entry.verified) throw new Error('CONSEQUENTIAL_EFFECT_UNVERIFIED');
  await entry.onStage?.('settled');
  await entry.store.attachSettlement(entry.operation.operationId, receipt);
}

export function linkConsequentialOutcome(capability: ConsequentialCapability, outcome: RepositoryActionOutcomeReceiptV02): RepositoryActionOutcomeReceiptV02 {
  const effect = requireEntry(capability).verified;
  if (!effect || outcome.outcome !== 'observed') throw new Error('CONSEQUENTIAL_EFFECT_UNVERIFIED');
  const linked = { ...outcome, evidenceRefs: [...outcome.evidenceRefs, { reference: `consequential-effect-${requireEntry(capability).operation.operationId}`, digest: effect }] };
  return { ...linked, receiptDigest: computeAttemptOutcomeDigest(linked) };
}
