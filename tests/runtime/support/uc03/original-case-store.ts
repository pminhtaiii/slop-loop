/**
 * Original-case store binding for UC-03 campaign runners.
 *
 * A provisioned workspace capability is bound to exactly one selected store, so a campaign may run exactly one
 * real case on it. `assembleCase` is the single place every runner and collector resolves a case assembly:
 * without a capability it forwards the dependencies unchanged; with one it lets only the first call build an
 * assembly at `dirname(original.store)` and refuses every later call as held, mirroring
 * `src/runtime/real-tier-console.ts`. `bindOriginalStore` observes the original store once (async) before cases.
 */
import { dirname, resolve } from 'node:path';
import { originalWorkspaceProvisioning, type WorkspaceProvisioningCapability } from '../../../../src/foundation/docker-workspace-provisioning.ts';
import type { RealTierAssembly, RealTierDependencies, RealTierResolution, RealTierUnavailable } from '../../../../src/runtime/real-tier-assembly.ts';

export const ORIGINAL_STORE_REQUIRED = 'workspace-original-store-required';
export const ORIGINAL_CASE_HELD = 'workspace-original-case-held';
const REASONS: ReadonlySet<string> = new Set([ORIGINAL_STORE_REQUIRED, ORIGINAL_CASE_HELD]);

interface OriginalCase {
  store: string | null;
  claimed: boolean;
}
/** Keyed by capability object: the claim lasts for the capability's (process) lifetime and cannot be reset by a later campaign. */
const originals = new WeakMap<WorkspaceProvisioningCapability, OriginalCase>();

const refusal = (reasonCode: string): RealTierUnavailable => ({ status: 'unavailable', reasonCode, path: '$.stateRoot' });

/**
 * Observes the capability's original store before any case assembles. A capability that no longer verifies
 * binds `null`, which refuses every case as store-required. A repeat call refreshes the store but keeps the claim.
 */
export async function bindOriginalStore(capability: WorkspaceProvisioningCapability): Promise<void> {
  const store = (await originalWorkspaceProvisioning(capability))?.store ?? null;
  originals.set(capability, { store, claimed: originals.get(capability)?.claimed ?? false });
}

/**
 * Resolves one case assembly. `assemble` receives the caller's dependencies untouched when no capability is
 * present. With a capability only the first call proceeds, at the original store's parent; its fresh assembly
 * must resolve to that exact store or the case is refused. Refusals are `unavailable` resolutions, so each
 * runner records them through its existing not-run path, and nothing else is built.
 */
export function assembleCase(assemble: (dependencies: RealTierDependencies) => RealTierResolution, dependencies: RealTierDependencies): RealTierResolution {
  const capability = dependencies.workspaceProvisioning;
  if (capability === undefined) return assemble(dependencies);
  const original = originals.get(capability);
  if (original?.store === null || original === undefined) return refusal(ORIGINAL_STORE_REQUIRED);
  if (original.claimed) return refusal(ORIGINAL_CASE_HELD);
  original.claimed = true;
  const resolved = assemble({ ...dependencies, stateRoot: dirname(original.store) });
  if (resolved.status === 'assembly-ready' && resolve(resolved.owners.store.baseDir) !== resolve(original.store)) return refusal(ORIGINAL_STORE_REQUIRED);
  return resolved;
}

/** The original-case reason carried by a stage's own assembly error (`stageCode` or the reason itself), if any. */
export function originalCaseReason(error: unknown): string | undefined {
  return error instanceof Error && REASONS.has(error.message) ? error.message : undefined;
}

/**
 * Returns a ready assembly or throws. An original-case refusal throws its own reason so a stage's catch can
 * record it; any other unavailability throws `fallbackCode`, as the runner did before.
 */
export function readyOrThrow(resolved: RealTierResolution, fallbackCode: string): RealTierAssembly {
  if (resolved.status === 'assembly-ready') return resolved;
  throw new Error(REASONS.has(resolved.reasonCode) ? resolved.reasonCode : fallbackCode);
}
