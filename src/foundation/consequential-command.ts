/** Supported finite-operation factory; authentic collaborators are required before private registry insertion. */
import { computeActionDigest, computeCanonicalSha256 } from '../contracts/foundation/uc03.ts';
import { DockerWorkspaceManager } from './docker-workspace-manager.ts';
import { DockerLifecycleController } from './docker-controller.ts';
import { ConsequentialOperationStore } from '../persistence/adapters/consequential-operation-store.ts';
import { finiteConsequentialAction, type ConsequentialHostPolicy, type ConsequentialIntent } from './consequential-command-scripts.ts';
import { registerAuthenticatedConsequentialCapability } from './consequential-command-registry.ts';
import type { ConsequentialEntry as Entry, ConsequentialCapability } from './consequential-command-registry.ts';
export type { ConsequentialCapability, ConsequentialStage } from './consequential-command-registry.ts';
export {
  bindConsequentialAdmission,
  consequentialForAdmission,
  openConsequentialExecution,
  closeConsequentialExecution,
  validateConsequentialInvocation,
  markConsequentialPlan,
  isConsequentialPlan,
  spendConsequential,
  verifyConsequentialEffect,
  assertConsequentialHelper,
  settleConsequential,
  linkConsequentialOutcome,
} from './consequential-command-registry.ts';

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
  return registerAuthenticatedConsequentialCapability(input);
}
