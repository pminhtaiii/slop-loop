import { observeWorkspaceCleanup, type WorkspaceCleanupObservation } from './real-tier-workspace-cleanup.ts';
/**
 * T061 — per-task real-tier binding (host contract §1 second stage, real-tier contract §(a)
 * "Production task binding").
 *
 * `createHostAssembly()` builds the task-independent set and refusing unbound producers. This module
 * takes one operator-resolved catalog entry, loads its digest-pinned fixture, seeds the task through
 * the public owner path (`StatePortV02.transition(state, 0)` exactly once) and builds the four
 * task-bound producers, the per-task owner instances and `config.trustedExpectedContext`. It then
 * re-runs the unchanged `prepareUC03Host`. Every refusal that can be decided before the seed happens
 * before it, so a stale pin, a foreign catalog or a bad bound never writes a task record.
 *
 * Task facts come from the pinned fixture and its measured admitted revision: never argv, a model, or submitted JSON. The profile
 * and host.json schemas are unchanged, because the catalog is already operator-resolved and the
 * catalog path is the loaded profile's own `catalog.path`, never a caller-supplied one.
 */
import { computeCanonicalSha256 } from '../contracts/foundation/uc03.ts';
import { pinnedHostOf } from '../foundation/docker-workspace-host.ts';
import { readWorkspaceAuthority } from '../persistence/adapters/workspace-operation-authority.ts';
import { requireRealTierWorkspaceOwner, realTierWorkspaceBinding } from './real-tier-workspace-owner.ts';
import type { BugTask, PolicyAuthorityRefV02, TaskState } from '../contracts/foundation/uc03.ts';
import { WorkspaceFilesystemPort } from '../foundation/host-filesystem-port.ts';
import { attachRealTierWorkspace, bindRealTierWorkspace, RequiredFileProtectedContentError } from './real-tier-workspace.ts';
import type { ExecutionProfileV02 } from '../persistence/adapters/state-port-v02-admission.ts';
import { stateReadPolicyDigest } from '../persistence/adapters/state-port-v02-read-fence.ts';
import type { UC03GraphConfigV02, UC03GraphPortsV02 } from '../uc03/graph-types-v02.ts';
import { createHostActionContext } from './host-action-context.ts';
import type { RealContextSource } from '../approvals/real-context-provider.ts';
import { seedTaskState } from './real-tier-task-seed.ts';
import type { SeededTaskIds } from './real-tier-task-seed.ts';
import type { RealTierAssembly } from './real-tier-assembly.ts';
import { hostDeliveries } from './real-tier-assembly.ts';
import { buildBoundCapabilities, type BoundCapabilities } from './real-tier-task-producers.ts';
import { boundExecutionProfileOf, pinnedExecutionProfileOf } from './real-tier-execution-profile.ts';
import type { RealTierFixture } from './real-tier-fixture.ts';
import { prepareUC03Host, type UC03HostInputs, type UC03HostReadiness } from './uc03-host-bootstrap.ts';

import { restoreRealTierTask, prepareRealTierTask, hasLocalRealTierPreparation, type RealTierPreparedTask } from './real-tier-admitted-tree.ts';

export { executionProfileOf, pinnedExecutionProfileOf, type PinnedExecutionProfileV02 } from './real-tier-execution-profile.ts';
export type { RealTierFixture };
export { prepareRealTierTask, restoreRealTierTask, type RealTierPreparedTask, type RealTierHostRestoration } from './real-tier-admitted-tree.ts';

export interface RealTierBindingOptions {
  /** The catalog entry to bind, by `caseId`; the catalog itself is the profile's `catalog.path`. */
  readonly caseId: string;
  /** Pins the admitted catalog row across the binding reread. */
  readonly expectedEntry?: Readonly<{ caseDigest: string; fixtureDigest: string }> | undefined;
  /** Host.json pins and identity, so binding re-runs `prepareUC03Host` on the bound inputs. */
  readonly pins: UC03HostInputs['pins'];
  readonly identity: Readonly<Record<string, string>>;
  /** Injectable safe-id source for the run and workspace a new task allocates. */
  readonly ids?: ((kind: 'run' | 'workspace', caseId: string) => string) | undefined;
  /** Reads both files; a test seam that proves the refusal precedes any read of owner state. */
  readonly readTextFile?: ((path: string) => string) | undefined;
  /** Provider/approval policy identity; defaults to the task's own configuration identity. */
  readonly policyIdentity?: Readonly<{ policyId: string; policyVersion: string; configId: string; configVersion: string }> | undefined;
  readonly actionTtlMs?: number | undefined;
  readonly maxReadPathLength?: number | undefined;
  readonly maxQueryLength?: number | undefined;
  readonly maxFileBytes?: number | undefined;
  /** Overrides the profile's `artifacts.retainRoot`; tests point it at a temp directory. */
  readonly retainedRoot?: string | undefined;
  /**
   * Expected parent for the unique admitted working copy. When omitted, reuse the owner-recorded
   * parent or allocate under the canonical host temporary directory. Explicit constraints must match.
   * Restoration refuses missing or substituted roots and grants no workspace authority.
   */
  readonly workingCopyRoot?: string | undefined;
  /**
   * Optional custom bug task replacing only `taskId` and the six public bug fields on the template
   * fixture while keeping all template configuration, limits, checks, and fixture validation intact.
   */
  readonly customTask?: BugTask | undefined;
}

export type RealTierBindingRefusal = Readonly<{ status: 'unavailable'; reasonCode: string; path: string; cleanup?: WorkspaceCleanupObservation }>;

/** The bound half: graph ports, config, readiness, and the seeded identities a runner drives. */
export interface RealTierBoundTask {
  readonly status: 'task-bound';
  /** A prerequisite, never G-OWNERS evidence, and not a real execution claim. */
  readonly evidenceTier: 'controlled-prerequisite';
  readonly task: BugTask;
  readonly ids: SeededTaskIds;
  readonly repositoryRoot: string;
  readonly admittedTree: Readonly<{ sourceRevision: string; admittedRevision: string }>;
  readonly ports: UC03GraphPortsV02;
  readonly config: UC03GraphConfigV02;
  readonly readiness: Extract<UC03HostReadiness, { status: 'ready' }>;
}

export type RealTierBinding = RealTierBoundTask | RealTierBindingRefusal;

const localBindings = new WeakMap<RealTierAssembly, { bound: RealTierBoundTask; taskDigest: string; recipient: string; generation: number }>();

const refused = (reasonCode: string, path = '$'): RealTierBindingRefusal => Object.freeze({ status: 'unavailable', reasonCode, path });
function policyOf(task: BugTask, options: RealTierBindingOptions): Readonly<{ policyId: string; policyVersion: string; configId: string; configVersion: string }> {
  return options.policyIdentity ?? { policyId: task.configId, policyVersion: task.configVersion, configId: task.configId, configVersion: task.configVersion };
}

/**
 * Reads, validates, binds and seeds once. The catalog is the loaded profile's own `catalog.path`.
 *
 * Everything the binding can decide on its own — the fixture, the ids, the finite bounds, the host
 * pins against this assembly — is decided before the seed, so those refusals leave no task record.
 * The per-task capability construction happens after it, because a construction failure is a
 * documented recover/translate case: the task is already allocated and named, so it stays persisted
 * and the binding reports a bounded `unavailable` rather than rejecting.
 */
export async function bindRealTierTask(assembly: RealTierAssembly, options: RealTierBindingOptions): Promise<RealTierBinding> {
  const cached = localBindings.get(assembly);
  if (cached) {
    // The already claimed task is revalidated against its trusted fixture, options, W1 and state.
    const restored = await prepareRealTierTask(assembly, options);
    if (restored.status === 'unavailable') return restored;
    if (restored.ids.taskId !== cached.bound.ids.taskId) return refused('assembly-task-bound', '$.task.taskId');
    if (
      computeCanonicalSha256(restored.task) !== cached.taskDigest ||
      computeCanonicalSha256(cached.bound.task) !== cached.taskDigest ||
      computeCanonicalSha256(restored.ids) !== computeCanonicalSha256(cached.bound.ids)
    )
      return refused('working-copy-identity-mismatch');
    try {
      await requireRealTierWorkspaceOwner(assembly, restored.ids);
      const current = await localWorkspaceHead(assembly, restored.ids);
      if (!current || current.recipient !== cached.recipient || current.generation !== cached.generation) return refused('workspace-reattachment-required');
    } catch {
      return refused('workspace-reattachment-required');
    }
    return cached.bound;
  }
  const prepared = await prepareRealTierTask(assembly, options);
  if (prepared.status !== 'task-prepared') return prepared.reasonCode === 'working-copy-recovery-required' ? attachRealTierTask(assembly, options) : prepared;
  if (!hasLocalRealTierPreparation(assembly, prepared.task.taskId)) return attachRealTierTask(assembly, options);
  return bindPreparedTask(assembly, options, prepared, false);
}

/** Restore the selected W1 only, attach its guarded original workspace, then construct ordinary ports. */
export async function attachRealTierTask(assembly: RealTierAssembly, options: RealTierBindingOptions): Promise<RealTierBinding> {
  const restored = await restoreRealTierTask(assembly, options);
  if (restored.status !== 'host-restored' || !restored.state) return refused('workspace-reattachment-required');
  if (!assembly.owners.claimTask(restored.ids.taskId)) return refused('assembly-task-bound');
  return bindPreparedTask(assembly, options, { ...restored, status: 'task-prepared' }, true);
}

async function bindPreparedTask(assembly: RealTierAssembly, options: RealTierBindingOptions, prepared: RealTierPreparedTask, restoring: boolean): Promise<RealTierBinding> {
  const { task, ids, repositoryRoot } = prepared;
  const sourceRevision = prepared.admittedTree.sourceRevision;
  const existing = await assembly.owners.components.statePort.loadTask(task.taskId);
  const actionTtlMs = options.actionTtlMs ?? 60_000;
  const maxReadPathLength = options.maxReadPathLength ?? 512;
  const maxQueryLength = options.maxQueryLength ?? 256;
  const maxFileBytes = options.maxFileBytes ?? 1_048_576;

  const policy = policyOf(task, options);
  // The authority ref the read fence will see: seeded as the task's control head, so a bound read is
  // admitted rather than refused, and digesting to exactly the policy the capability was built with.
  const authorityRef: PolicyAuthorityRefV02 = { ...policy, issuerKeyRef: `host-${task.configId}`, decisionAuthorityGeneration: 1 };
  const policyDigest = stateReadPolicyDigest(ids.taskId, authorityRef);

  // The observed-action source is built lazily by the owners, once per task: `taskOwners` caches by
  // task id, so a second bind must reuse the first bind's source rather than orphan its registry.
  const filesystem = new WorkspaceFilesystemPort({ root: repositoryRoot });
  const createContext = (): RealContextSource => createHostActionContext({ filesystem, workspaceId: ids.workspaceId, repositoryId: task.repositoryId, policyIdentity: policy, ttlMs: actionTtlMs });
  // The profile the real view will carry: the same isolation label the resource policy and the view
  // builder's owner measurement name, so the port admits the view the tier actually builds. It is
  // pinned from the validated task now, so a caller mutating `task` afterwards cannot move the ceiling.
  const pinnedProfile = pinnedExecutionProfileOf(task, assembly.profile.image.label);
  const executionProfile = (taskId: string, workspaceId: string): ExecutionProfileV02 => boundExecutionProfileOf(pinnedProfile, { taskId, workspaceId });
  const owners = assembly.owners.taskOwners({
    taskId: ids.taskId,
    workspaceId: ids.workspaceId,
    repositoryId: task.repositoryId,
    policyIdentity: policy,
    authorityRef,
    createContext,
    executionProfile,
  });
  const contextSource = owners.contextSource;
  if (restoring && existing === null) return refused('seed-missing', '$.task');
  if (existing === null) {
    try {
      await owners.statePort.transition(seedTaskState(task, ids), 0);
    } catch {
      return refused('seed-refused', '$.task');
    }
  }
  const seeded: TaskState | null = await owners.statePort.loadTask(ids.taskId);
  if (seeded === null) return refused('seed-missing', '$.task');

  // From here the task is persisted. A capability that cannot be constructed is the documented
  // recover/translate case: a bounded refusal, never a rejection, and never a silent success.
  let createdWorkspace = false;
  let bound: BoundCapabilities;
  try {
    if (restoring) await attachRealTierWorkspace(assembly, ids, authorityRef);
    else createdWorkspace = await bindRealTierWorkspace(assembly, ids, filesystem, seeded.repositoryRevisionDigest, maxFileBytes, task.requiredChecks);
    bound = await assembly.workspaceManager.within(ids.workspaceId, 'repository-bind', undefined, () =>
      buildBoundCapabilities(assembly, task, ids, filesystem, owners, contextSource, {
        authorityRef,
        currentRevision: seeded.repositoryRevisionDigest,
        repositoryRoot,
        policyDigest,
        maxReadPathLength,
        maxQueryLength,
        maxFileBytes,
        retainedRoot: options.retainedRoot ?? assembly.profile.artifacts.retainRoot,
      }),
    );
    // Recheck the immutable pre-seed baseline without recapturing patched bytes.
    await assembly.workspaceManager.within(ids.workspaceId, 'repository-baseline', undefined, () => bound.diff.prepare());
  } catch (error) {
    const cleanup = createdWorkspace ? await observeWorkspaceCleanup(assembly.workspaceManager, ids.taskId, ids.workspaceId) : undefined;
    if (error instanceof RequiredFileProtectedContentError) return { ...refused(error.reasonCode, error.path), ...(cleanup === undefined ? {} : { cleanup }) };
    return { ...refused(restoring ? 'workspace-reattachment-required' : 'binding-unavailable', '$'), ...(cleanup === undefined ? {} : { cleanup }) };
  }

  // The unchanged bootstrap over the bound inputs and the host's own pins (§1 second stage). Its pins
  // were checked above, so only identity or a substitution can refuse here.
  const readiness = prepareUC03Host({
    owner: hostDeliveries(assembly.owners.deliveries, assembly.components, bound.hostPorts, () => assembly.revision),
    producers: { guardedRead: bound.guardedRead, hostAuthority: bound.hostAuthority, contextSource: bound.contextSource, baselineEvidence: assembly.components.baselineEvidence },
    config: bound.config,
    pins: options.pins,
    identity: options.identity,
  });
  if (readiness.status !== 'ready') {
    const cleanup = createdWorkspace ? await observeWorkspaceCleanup(assembly.workspaceManager, ids.taskId, ids.workspaceId) : undefined;
    return { ...refused(`host-${readiness.reasons[0]?.reasonCode ?? 'unavailable'}`, '$'), ...(cleanup === undefined ? {} : { cleanup }) };
  }

  const result: RealTierBoundTask = Object.freeze({
    status: 'task-bound',
    evidenceTier: 'controlled-prerequisite',
    task,
    ids,
    repositoryRoot,
    admittedTree: Object.freeze({ sourceRevision, admittedRevision: task.initialRevisionDigest }),
    ports: bound.ports,
    config: bound.config,
    readiness,
  });
  const current = await localWorkspaceHead(assembly, ids);
  if (!current) return refused('workspace-reattachment-required');
  localBindings.set(assembly, { bound: result, taskDigest: computeCanonicalSha256(task), recipient: current.recipient, generation: current.generation });
  return result;
}

/** Detached A facts only: pending/held intervals never restore even existing control access. */
async function localWorkspaceHead(assembly: RealTierAssembly, ids: SeededTaskIds): Promise<{ recipient: string; generation: number } | null> {
  const host = await assembly.workspaceHost(assembly.owners.store);
  if ('status' in host) return null;
  const pinned = pinnedHostOf(host);
  if (!pinned) return null;
  const binding = await realTierWorkspaceBinding(assembly, ids, pinned);
  const current = await readWorkspaceAuthority(assembly.owners.store, binding);
  return current.status === 'observed' && current.view.mode === 'active' && current.view.pending === null && current.view.tail === 'none' ? current.view : null;
}
