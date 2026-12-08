/** Trusted fixture-driven admitted-tree preparation before any TaskContext or owner state is issued.
 * Shares one assembly-local identity/copy mapping with binding; grants no plan or owner authority.
 */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { computeCanonicalSha256, type BugTask } from '../contracts/foundation/uc03.ts';
import { WorkspaceFilesystemPort } from '../foundation/host-filesystem-port.ts';
import { measureRealTierAdmittedTree, RequiredFileProtectedContentError } from './real-tier-workspace.ts';
import { UC03_PRODUCTION_COMPONENTS_V02 } from '../uc03/graph-types-v02.ts';
import { type RealTierAssembly, hostDeliveries } from './real-tier-assembly.ts';
import { REAL_TIER_DELIVERY_CONTRACT } from './real-tier-owners.ts';
import { retainedDiffSource } from './real-tier-task-producers.ts';
import { entryOf, loadFixture, validateCustomTaskOverride } from './real-tier-fixture.ts';
import { prepareUC03Host } from './uc03-host-bootstrap.ts';
import type { SeededTaskIds } from './real-tier-task-seed.ts';
import type { RealTierBindingOptions, RealTierBindingRefusal } from './real-tier-task-binding.ts';

export interface RealTierPreparedTask {
  readonly status: 'task-prepared';
  readonly task: BugTask;
  readonly ids: SeededTaskIds;
  readonly repositoryRoot: string;
  readonly admittedTree: Readonly<{ sourceRevision: string; admittedRevision: string }>;
}
interface CachedPreparation {
  readonly sourceTaskDigest: string;
  readonly task: BugTask;
  readonly sourceRevision: string;
  readonly ids: SeededTaskIds;
  readonly repositoryRoot: string;
}
const preparedTasks = new WeakMap<RealTierAssembly, Map<string, CachedPreparation>>();
const refused = (reasonCode: string, path = '$'): RealTierBindingRefusal => Object.freeze({ status: 'unavailable', reasonCode, path });
const SAFE_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/u;
const BOUND = (value: unknown): number | undefined => (typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value : undefined);
let sequence = 0;
const defaultIds = (kind: 'run' | 'workspace', caseId: string): string => `${kind}-${caseId}-${(sequence += 1)}`;

/**
 * Reloads the assembly's trusted catalog and pinned fixture, validates host/source pins, and prepares
 * the measured task copy and retained baseline before issuing a task. Returns detached task facts
 * for a caller's public seed path; binding reuses the private preparation, never caller revisions.
 * Reuses only this assembly's mapping. Already-issued unprepared state refuses without effects.
 */
export async function prepareRealTierTask(assembly: RealTierAssembly, options: RealTierBindingOptions): Promise<RealTierPreparedTask | RealTierBindingRefusal> {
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
  if (prepared !== undefined) {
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
      ? (prepared?.ids ?? { taskId: task.taskId, runId: allocate('run', options.caseId), workspaceId: allocate('workspace', options.caseId) })
      : { taskId: task.taskId, runId: existing.runId, workspaceId: existing.workspaceId };
  if (prepared !== undefined && computeCanonicalSha256(ids) !== computeCanonicalSha256(prepared.ids)) return refused('task-identity-mismatch', '$.ids');
  if (![ids.taskId, ids.runId, ids.workspaceId].every(id => SAFE_ID.test(id) && !id.includes('..'))) return refused('task-id-invalid', '$.ids');

  let repositoryRoot = prepared?.repositoryRoot ?? fixture.repositoryRoot;
  let sourceRevision = prepared?.sourceRevision ?? task.initialRevisionDigest;
  if (existing !== null && prepared === undefined) return refused('working-copy-unavailable', '$');
  if (!existsSync(repositoryRoot)) return refused('working-copy-unavailable', '$');
  if (existing === null && prepared === undefined) {
    let allocatedCopy: { root: string; parent: string } | undefined;
    try {
      const source = new WorkspaceFilesystemPort({ root: fixture.repositoryRoot });
      const admitted = await measureRealTierAdmittedTree(source, task.initialRevisionDigest, maxFileBytes, task.requiredChecks, {
        signal: new AbortController().signal,
        deadlineEpochMs: Date.now() + assembly.profile.limits.commandTimeoutMs,
      });
      sourceRevision = admitted.sourceRevision;
      const copyParent = realpathSync(options.workingCopyRoot ?? tmpdir());
      repositoryRoot = realpathSync(mkdtempSync(join(copyParent, 'repo-')));
      allocatedCopy = { root: repositoryRoot, parent: copyParent };
      for (const [path, bytes] of Object.entries(admitted.files)) {
        const target = join(repositoryRoot, path);
        mkdirSync(dirname(target), { recursive: true });
        writeFileSync(target, bytes);
      }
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
      const tasks = preparedTasks.get(assembly) ?? new Map<string, CachedPreparation>();
      tasks.set(task.taskId, { sourceTaskDigest, task, sourceRevision, ids: Object.freeze(ids), repositoryRoot });
      preparedTasks.set(assembly, tasks);
      allocatedCopy = undefined;
    } catch (error) {
      if (allocatedCopy) {
        if (dirname(realpathSync(allocatedCopy.root)) !== allocatedCopy.parent) throw new Error('ADMITTED_COPY_CLEANUP_SCOPE');
        rmSync(allocatedCopy.root, { recursive: true, force: true });
      }
      if (error instanceof RequiredFileProtectedContentError) return refused(error.reasonCode, error.path);
      return refused('binding-unavailable', '$');
    }
  }

  return Object.freeze({
    status: 'task-prepared',
    task: structuredClone(task),
    ids: Object.freeze({ ...ids }),
    repositoryRoot,
    admittedTree: Object.freeze({ sourceRevision, admittedRevision: task.initialRevisionDigest }),
  });
}
