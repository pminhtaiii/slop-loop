/**
 * Original-case store binding for UC-03 campaign runners.
 *
 * A provisioned workspace capability is bound to exactly one selected store. One campaign process runs all of
 * its real cases on that store, one at a time: every case builds its own assembly at `dirname(original.store)`
 * with its own task, run and workspace identity. `assembleCase` is the single place every runner and collector
 * resolves a case assembly. Without a capability it forwards the dependencies unchanged. With one it grants the
 * store's single case slot to the new assembly and refuses any further assembly as held until that case is
 * released (`releaseCase`) or re-entered by its own assembly (`withCase`), mirroring `src/runtime/real-tier-console.ts`.
 * Reusing a task identity is not decided here: the source owners (working-copy record, workspace owner, W1) refuse a
 * fresh assembly on an identity that is already reserved. `bindOriginalStore` observes the original store once (async).
 */
import { dirname, resolve } from 'node:path';
import { originalWorkspaceProvisioning, type WorkspaceProvisioningCapability } from '../../../../src/foundation/docker-workspace-provisioning.ts';
import type { RealTierAssembly, RealTierDependencies, RealTierResolution, RealTierUnavailable } from '../../../../src/runtime/real-tier-assembly.ts';

export const ORIGINAL_STORE_REQUIRED = 'workspace-original-store-required';
export const ORIGINAL_CASE_HELD = 'workspace-original-case-held';
const REASONS: ReadonlySet<string> = new Set([ORIGINAL_STORE_REQUIRED, ORIGINAL_CASE_HELD]);

/** The verified original store each bound capability object resolved to; `null` when it did not verify. */
const stores = new WeakMap<WorkspaceProvisioningCapability, string | null>();
/**
 * The case slot of each verified original-store path: the assembly running its case now (a placeholder while one is
 * being built). Keyed by path rather than the capability object, so reloading the same issuance (a new capability
 * object) shares the slot. Process-level: not a persistent limit and not cross-process sharing.
 */
const active = new Map<string, object>();
/** The verified original store an assembly was admitted on, so it can be released or re-entered. */
const admitted = new WeakMap<object, string>();

const refusal = (reasonCode: string): RealTierUnavailable => ({ status: 'unavailable', reasonCode, path: '$.stateRoot' });

/**
 * Observes the capability's original store before any case assembles and returns it. A capability that no
 * longer verifies binds `null`, which refuses every case as store-required. A repeat call keeps any slot.
 */
export async function bindOriginalStore(capability: WorkspaceProvisioningCapability): Promise<string | null> {
  const store = (await originalWorkspaceProvisioning(capability))?.store ?? null;
  stores.set(capability, store === null ? null : resolve(store));
  return store;
}

/**
 * Builds one case's assembly while holding the store's case slot, at the original store's parent. `assemble`
 * receives the caller's dependencies untouched when no capability is present. A held slot or an unverified store
 * refuses before anything is built; a build that is not ready, or whose assembly does not resolve to that exact
 * store, refuses and frees the slot. Refusals are `unavailable` resolutions, so each runner records them through
 * its existing not-run path.
 */
export function leaseCase<T extends object>(
  build: (dependencies: RealTierDependencies) => T,
  dependencies: RealTierDependencies,
  assemblyOf: (built: T) => RealTierAssembly | undefined,
): T | RealTierUnavailable {
  const capability = dependencies.workspaceProvisioning;
  if (capability === undefined) return build(dependencies);
  const store = stores.get(capability);
  if (store === undefined || store === null) return refusal(ORIGINAL_STORE_REQUIRED);
  if (active.has(store)) return refusal(ORIGINAL_CASE_HELD);
  const placeholder = {};
  active.set(store, placeholder);
  try {
    const built = build({ ...dependencies, stateRoot: dirname(store) });
    const assembly = assemblyOf(built);
    if (assembly === undefined) {
      active.delete(store);
      return built;
    }
    if (resolve(assembly.owners.store.baseDir) !== store) {
      active.delete(store);
      return refusal(ORIGINAL_STORE_REQUIRED);
    }
    active.set(store, assembly);
    admitted.set(assembly, store);
    return built;
  } catch (error) {
    active.delete(store);
    throw error;
  }
}

/** Resolves one case assembly under the store's case slot; see `leaseCase`. */
export function assembleCase(assemble: (dependencies: RealTierDependencies) => RealTierResolution, dependencies: RealTierDependencies): RealTierResolution {
  return leaseCase(assemble, dependencies, resolved => (resolved.status === 'assembly-ready' ? resolved : undefined));
}

/** Frees the store's case slot once the case run on `assembly` has finished; anything not holding it is ignored. */
export function releaseCase(assembly: unknown): void {
  const store = typeof assembly === 'object' && assembly !== null ? admitted.get(assembly) : undefined;
  if (store !== undefined && active.get(store) === assembly) active.delete(store);
}

/**
 * Runs `operation` as the active case of an already admitted assembly, for a collector that comes back to an earlier
 * case after another one has run. It throws the held reason if a different case holds the slot, takes the slot for
 * the duration, and frees it afterwards unless this assembly already held it.
 */
export async function withCase<T>(assembly: RealTierAssembly, operation: () => Promise<T>): Promise<T> {
  const store = admitted.get(assembly);
  if (store === undefined) return operation();
  const holder = active.get(store);
  if (holder !== undefined && holder !== assembly) throw new Error(ORIGINAL_CASE_HELD);
  active.set(store, assembly);
  try {
    return await operation();
  } finally {
    if (holder === undefined && active.get(store) === assembly) active.delete(store);
  }
}

/**
 * Adapter for a stage that awaits each case before it requests the next: every request first retires the case it
 * issued before, and `finish` retires the last one. The stage must not use a retired assembly's case ports again;
 * only its own held-workspace cleanup may follow. Concurrent callers stay refused by the slot itself.
 */
export function sequentialCases<A extends unknown[]>(build: (...args: A) => RealTierResolution): { readonly assemble: (...args: A) => RealTierResolution; readonly finish: () => void } {
  let previous: unknown;
  return {
    assemble: (...args) => {
      releaseCase(previous);
      const resolved = build(...args);
      previous = resolved;
      return resolved;
    },
    finish: () => releaseCase(previous),
  };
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
