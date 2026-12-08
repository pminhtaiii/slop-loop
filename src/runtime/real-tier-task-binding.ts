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
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { computeCanonicalSha256 } from '../contracts/foundation/uc03.ts';
import type { BugTask, PolicyAuthorityRefV02, TaskState } from '../contracts/foundation/uc03.ts';
import { WorkspaceFilesystemPort } from '../foundation/host-filesystem-port.ts';
import { bindRealTierWorkspace, measureRealTierAdmittedTree, RequiredFileProtectedContentError } from './real-tier-workspace.ts';
import type { ExecutionProfileV02 } from '../persistence/adapters/state-port-v02-admission.ts';
import { stateReadPolicyDigest } from '../persistence/adapters/state-port-v02-read-fence.ts';
import type { UC03GraphConfigV02, UC03GraphPortsV02 } from '../uc03/graph-types-v02.ts';
import { UC03_PRODUCTION_COMPONENTS_V02 } from '../uc03/graph-types-v02.ts';
import { createHostActionContext } from './host-action-context.ts';
import type { RealContextSource } from '../approvals/real-context-provider.ts';
import { seedTaskState } from './real-tier-task-seed.ts';
import type { SeededTaskIds } from './real-tier-task-seed.ts';
import type { RealTierAssembly } from './real-tier-assembly.ts';
import { hostDeliveries } from './real-tier-assembly.ts';
import { REAL_TIER_DELIVERY_CONTRACT } from './real-tier-owners.ts';
import { buildBoundCapabilities, retainedDiffSource, type BoundCapabilities } from './real-tier-task-producers.ts';
import { boundExecutionProfileOf, pinnedExecutionProfileOf } from './real-tier-execution-profile.ts';
import { entryOf, loadFixture, validateCustomTaskOverride, type RealTierFixture } from './real-tier-fixture.ts';
import { prepareUC03Host, type UC03HostInputs, type UC03HostReadiness } from './uc03-host-bootstrap.ts';

export { executionProfileOf, pinnedExecutionProfileOf, type PinnedExecutionProfileV02 } from './real-tier-execution-profile.ts';
export type { RealTierFixture };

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
   * Parent for the unique admitted working copy; defaults to the host temporary directory.
   * Reused per task on the same assembly; rebinds refuse with working-copy-unavailable if removed.
   */
  readonly workingCopyRoot?: string | undefined;
  /**
   * Optional custom bug task replacing only `taskId` and the six public bug fields on the template
   * fixture while keeping all template configuration, limits, checks, and fixture validation intact.
   */
  readonly customTask?: BugTask | undefined;
}

export type RealTierBindingRefusal = Readonly<{ status: 'unavailable'; reasonCode: string; path: string }>;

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

const refused = (reasonCode: string, path = '$'): RealTierBindingRefusal => Object.freeze({ status: 'unavailable', reasonCode, path });
const SAFE_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/u;
const BOUND = (value: unknown): number | undefined => (typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value : undefined);

let sequence = 0;
/** Safe and unique per process: the allocator used when the caller supplies no id source. */
const defaultIds = (kind: 'run' | 'workspace', caseId: string): string => `${kind}-${caseId}-${(sequence += 1)}`;

/** Working copies recorded per assembly and task id so rebinds reuse the copy behind cached context sources. */
const preparedTasks = new WeakMap<RealTierAssembly, Map<string, { sourceTaskDigest: string; task: BugTask; sourceRevision: string }>>();

const workingCopies = new WeakMap<RealTierAssembly, Map<string, string>>();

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
  const readText = options.readTextFile ?? ((path: string): string => readFileSync(path, 'utf8'));
  const catalogPath = assembly.profile.catalog.path;
  let catalogText: string;
  try {
    catalogText = readText(catalogPath);
  } catch {
    return refused('catalog-unreadable', '$.catalog');
  }
  const found = entryOf(catalogText, options.caseId);
  if ('status' in found) return found;
  if (options.expectedEntry && (found.caseDigest !== options.expectedEntry.caseDigest || found.fixtureDigest !== options.expectedEntry.fixtureDigest))
    return refused('catalog-entry-drift', '$.catalog');
  const fixture = loadFixture(readText, found, catalogPath);
  if ('status' in fixture) return fixture;
  let task = fixture.task;
  if (options.customTask !== undefined) {
    const custom = validateCustomTaskOverride(fixture.task, options.customTask);
    if ('status' in custom) return custom;
    task = custom;
  }

  // Every finite bound is validated here, before any effect: a zero TTL or path bound is a bad
  // binding, not a task that should stay half-built.
  const actionTtlMs = options.actionTtlMs ?? 60_000;
  const maxReadPathLength = options.maxReadPathLength ?? 512;
  const maxQueryLength = options.maxQueryLength ?? 256;
  const maxFileBytes = options.maxFileBytes ?? 1_048_576;
  if ([actionTtlMs, maxReadPathLength, maxQueryLength, maxFileBytes].some(value => BOUND(value) === undefined)) return refused('options-invalid', '$.options');

  // Static pins before any write: every delivery this binding emits declares the assembly's own
  // revision and the host contract, so a drifted host file is named here, not discovered after a seed.
  if (options.pins.contractVersion !== REAL_TIER_DELIVERY_CONTRACT) return refused('host-incompatible-delivery', '$');
  if (UC03_PRODUCTION_COMPONENTS_V02.some(component => options.pins.revisions[component] !== assembly.revision)) return refused('host-stale-revision', '$');
  // Identity too is pre-checkable, so it is decided here rather than after the task has been persisted
  // (STD-W4-003): the unchanged bootstrap over the task-independent inputs validates it with no effect.
  const staticReadiness = prepareUC03Host({
    owner: hostDeliveries(assembly.owners.deliveries, assembly.components, assembly.hostPorts, () => assembly.revision),
    producers: assembly.producers,
    config: assembly.config,
    pins: options.pins,
    identity: options.identity,
  });
  if (staticReadiness.status !== 'ready')
    return refused(`host-${staticReadiness.reasons.find(reason => reason.kind === 'identity')?.reasonCode ?? staticReadiness.reasons[0]?.reasonCode ?? 'unavailable'}`, '$');

  // An existing task is loaded before anything is allocated, and its persisted identity is
  // authoritative (§(g), §1): a rebind returns the same run and workspace, or it is refused.
  // One task per assembly: the shared approval port resolves `classify`/`resolve` by the sole bound
  // task. The claim is synchronous and precedes the first await, so concurrent binds cannot both pass;
  // rebinding the same task id stays legal, and a claim is never released.
  if (!assembly.owners.claimTask(task.taskId)) return refused('assembly-task-bound', '$.task.taskId');
  const existing = await assembly.owners.components.statePort.loadTask(task.taskId);
  const sourceTaskDigest = computeCanonicalSha256(task);
  const prepared = preparedTasks.get(assembly)?.get(task.taskId);
  if (existing !== null && prepared !== undefined) {
    if (prepared.sourceTaskDigest !== sourceTaskDigest) return refused('task-identity-mismatch', '$.task');
    task = prepared.task;
  }

  if (existing !== null) {
    if (existing.taskContext !== undefined && computeCanonicalSha256(existing.taskContext) !== computeCanonicalSha256(task)) return refused('task-identity-mismatch', '$.task');
    if (existing.repositoryId !== task.repositoryId) return refused('task-repository-mismatch', '$.task.repositoryId');
    if (existing.repositoryRevisionDigest !== task.initialRevisionDigest && assembly.workspaceManager.getCanonicalRevision(existing.workspaceId) !== existing.repositoryRevisionDigest)
      return refused('task-revision-mismatch', '$.task.initialRevisionDigest');
  }
  const allocate = options.ids ?? defaultIds;
  const ids: SeededTaskIds =
    existing === null
      ? { taskId: task.taskId, runId: allocate('run', options.caseId), workspaceId: allocate('workspace', options.caseId) }
      : { taskId: task.taskId, runId: existing.runId, workspaceId: existing.workspaceId };
  if (![ids.taskId, ids.runId, ids.workspaceId].every(id => SAFE_ID.test(id) && !id.includes('..'))) return refused('task-id-invalid', '$.ids');

  let repositoryRoot = workingCopies.get(assembly)?.get(task.taskId) ?? fixture.repositoryRoot;
  let sourceRevision = prepared?.sourceRevision ?? task.initialRevisionDigest;
  if (existing !== null && !workingCopies.get(assembly)?.has(task.taskId)) return refused('working-copy-unavailable', '$');
  if (!existsSync(repositoryRoot)) return refused('working-copy-unavailable', '$');
  if (existing === null) {
    try {
      const source = new WorkspaceFilesystemPort({ root: fixture.repositoryRoot });
      const admitted = await measureRealTierAdmittedTree(source, task.initialRevisionDigest, maxFileBytes, task.requiredChecks, {
        signal: new AbortController().signal,
        deadlineEpochMs: Date.now() + assembly.profile.limits.commandTimeoutMs,
      });
      sourceRevision = admitted.sourceRevision;
      repositoryRoot = realpathSync(mkdtempSync(join(options.workingCopyRoot ?? tmpdir(), 'repo-')));
      for (const [path, bytes] of Object.entries(admitted.files)) {
        const target = join(repositoryRoot, path);
        mkdirSync(dirname(target), { recursive: true });
        writeFileSync(target, bytes);
      }
      const copies = workingCopies.get(assembly) ?? new Map<string, string>();
      copies.set(task.taskId, repositoryRoot);
      workingCopies.set(assembly, copies);
      task = Object.freeze({ ...task, initialRevisionDigest: admitted.admittedRevision });
      // Capture the same actual admitted tree before any durable TaskContext is issued.
      await retainedDiffSource({
        retainedRoot: join(options.retainedRoot ?? assembly.profile.artifacts.retainRoot, 'repository', task.taskId),
        repositoryRoot,
        taskId: task.taskId,
        workspaceId: ids.workspaceId,
        repositoryId: task.repositoryId,
        baseRevision: task.initialRevisionDigest,
        maxFileBytes,
        maxDiffBytes: Math.min(task.limits.maxOutputBytes, 1_048_576),
      }).prepare();
      const tasks = preparedTasks.get(assembly) ?? new Map<string, { sourceTaskDigest: string; task: BugTask; sourceRevision: string }>();
      tasks.set(task.taskId, { sourceTaskDigest, task, sourceRevision });
      preparedTasks.set(assembly, tasks);
    } catch (error) {
      if (error instanceof RequiredFileProtectedContentError) return refused(error.reasonCode, error.path);
      return refused('binding-unavailable', '$');
    }
  }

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
    createdWorkspace = await bindRealTierWorkspace(assembly, ids, filesystem, seeded.repositoryRevisionDigest, maxFileBytes, task.requiredChecks);
    bound = await buildBoundCapabilities(assembly, task, ids, filesystem, owners, contextSource, {
      authorityRef,
      currentRevision: seeded.repositoryRevisionDigest,
      repositoryRoot,
      policyDigest,
      maxReadPathLength,
      maxQueryLength,
      maxFileBytes,
      retainedRoot: options.retainedRoot ?? assembly.profile.artifacts.retainRoot,
    });
    // Recheck the immutable pre-seed baseline without recapturing patched bytes.
    await bound.diff.prepare();
  } catch (error) {
    if (createdWorkspace) await assembly.workspaceManager.releaseWorkspace(ids.taskId, ids.workspaceId).catch(() => undefined);
    if (error instanceof RequiredFileProtectedContentError) return refused(error.reasonCode, error.path);
    return refused('binding-unavailable', '$');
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
    if (createdWorkspace) await assembly.workspaceManager.releaseWorkspace(ids.taskId, ids.workspaceId).catch(() => undefined);
    return refused(`host-${readiness.reasons[0]?.reasonCode ?? 'unavailable'}`, '$');
  }

  return Object.freeze({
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
}
