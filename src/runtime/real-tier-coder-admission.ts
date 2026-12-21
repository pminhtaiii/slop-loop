import { permitsProviderCost } from '../contracts/foundation/free-groq.ts';
/**
 * The approved-plan coder admission for the real tier (`Patch`/`Repair` proposal turns).
 *
 * Once a plan is approved the coder still needs an owner admission to propose the patch that
 * implements it. This resolver binds the current owner head, the approved plan decision and plan
 * binding digest, the coder request and its context digest, and issues the UC-05 provider receipt
 * through the production evaluator. It returns `undefined` for any state or purpose it does not
 * cover, so a Diagnostic or an Investigate turn never reaches it.
 */
import { randomUUID } from 'node:crypto';
import type { BugTask, ProviderRequest, SourceEvidence, TaskState } from '../contracts/foundation/uc03.ts';
import { computeContextDigest } from '../foundation/model.ts';
import { microUsd } from '../foundation/deepseek-transport-request.ts';
import type { DurableStatePortV02 } from '../persistence/adapters/state-port-v02.ts';
import type { CoderPurpose } from '../uc03/graph-generation.ts';
import type { UC03CoderAdmission } from '../uc03/graph-types.ts';
import { fitTokenReservation } from './real-tier-admission-budgets.ts';
import { buildRoleAdmission } from './real-tier-role-admission.ts';
import type { RealTierAssembly } from './real-tier-assembly.ts';

export interface ApprovedPlanCoderRequest {
  readonly task: BugTask;
  readonly state: TaskState;
  readonly purpose: CoderPurpose;
  readonly evidence: readonly SourceEvidence[];
}

/** The patch/repair proposal a coder turn may make once its plan is approved. */
export function approvedPlanCoderAdmission(
  assembly: RealTierAssembly,
  task: BugTask,
  port: DurableStatePortV02,
  request: ApprovedPlanCoderRequest,
): Promise<UC03CoderAdmission | undefined> | UC03CoderAdmission | undefined {
  const { state } = request;
  if (request.purpose !== 'propose-patch' && request.purpose !== 'propose-repair' && request.purpose !== 'propose-replan') return undefined;
  if (state.node !== 'Patch' && state.node !== 'Repair' && state.node !== 'AwaitFeedback') return undefined;
  // Everything below is async; keep the resolver promise-typed throughout.
  return resolveAdmission(assembly, task, port, request);
}

async function resolveAdmission(
  assembly: RealTierAssembly,
  task: BugTask,
  port: DurableStatePortV02,
  { task: requestedTask, state, purpose, evidence }: ApprovedPlanCoderRequest,
): Promise<UC03CoderAdmission | undefined> {
  const admission = await buildRoleAdmission(task, port, { role: 'coder', state, requestedTask, purpose });
  if (!admission.ok) return undefined;
  const { owner } = admission;
  const { limits, pricing, runLimits } = assembly.profile;
  const current = await port.loadTask(state.taskId);
  if (!current?.budgetLedgers) return undefined;
  const costLedgers = current.budgetLedgers.filter(ledger => ledger.kind === 'cost');
  const tokenLedgers = current.budgetLedgers.filter(ledger => ledger.kind === 'tokens');
  const remainingCost = Math.min(
    ...(costLedgers.length > 0
      ? costLedgers.map(ledger => ledger.limit - ledger.consumed - ledger.reservations.reduce((sum, reservation) => sum + reservation.amount, 0))
      : [task.budgetLimits.maxCostUsd]),
    task.budgetLimits.maxCostUsd,
  );
  const remainingTokens = Math.min(
    ...(tokenLedgers.length > 0
      ? tokenLedgers.map(ledger => ledger.limit - ledger.consumed - ledger.reservations.reduce((sum, reservation) => sum + reservation.amount, 0))
      : [task.budgetLimits.maxTokens]),
    task.budgetLimits.maxTokens,
  );
  const maxInputCeiling = Math.min(limits.inputTokensPerRequest, runLimits.perRunInputTokens, task.budgetLimits.maxTokens);
  const maxOutputCeiling = Math.min(limits.outputTokensPerRequest, runLimits.perRunOutputTokens, task.budgetLimits.maxTokens);
  const fittedTokens = fitTokenReservation(remainingTokens, maxInputCeiling, maxOutputCeiling);
  if (!fittedTokens) return undefined;
  const { maxInputTokens, maxOutputTokens, maxBillableTokens } = fittedTokens;
  const maxCostUsd = Math.min(remainingCost, task.budgetLimits.maxCostUsd, microUsd(pricing, maxInputTokens, maxOutputTokens, maxInputTokens) / 1_000_000);
  if (!permitsProviderCost(maxCostUsd, task, current.budgetLedgers, pricing, assembly.providerIdentity, owner.policyIdentity.configId)) return undefined;
  const providerRequestId = `coder-${randomUUID()}`;
  const providerRequest: ProviderRequest = {
    providerRequestId,
    taskId: state.taskId,
    runId: state.runId,
    role: 'coder',
    purpose,
    ...assembly.providerIdentity,
    configId: owner.policyIdentity.configId,
    pricingPolicyId: owner.policyIdentity.policyId,
    contextDigest: computeContextDigest(state, evidence),
    timeoutMs: limits.providerTimeoutMs,
    maxInputTokens,
    maxOutputTokens,
    maxBillableTokens,
    maxCostUsd,
    reservationRef: `res-${providerRequestId}`,
    dispatchState: 'reserved',
  };
  const result = await admission.admitProvider(assembly, providerRequest, { maxInputTokens, maxOutputTokens, maxBillableTokens, maxCostUsd });
  return result.ok ? result.admission : undefined;
}
