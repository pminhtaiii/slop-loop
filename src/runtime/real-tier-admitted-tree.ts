/** Trusted fixture-driven admitted-tree preparation before any TaskContext or owner state is issued.
 * Shares one durable immutable identity/copy mapping with binding; grants no plan or owner authority.
 */
import { lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { computeCanonicalSha256, type BugTask, type TaskState } from '../contracts/foundation/uc03.ts';
import { WorkspaceFilesystemPort } from '../foundation/host-filesystem-port.ts';
import { measureRealTierAdmittedTree, RequiredFileProtectedContentError } from './real-tier-workspace.ts';
import { UC03_PRODUCTION_COMPONENTS_V02 } from '../uc03/graph-types-v02.ts';
import { type RealTierAssembly, hostDeliveries } from './real-tier-assembly.ts';
import { REAL_TIER_DELIVERY_CONTRACT } from './real-tier-owners.ts';
import { retainedDiffSource } from './real-tier-task-producers.ts';
import { entryOf, loadFixture, validateCustomTaskOverride } from './real-tier-fixture.ts';
import { CorruptRecordError } from '../persistence/adapters/state-port-v02-storage.ts';
import { TrustedHostSnapshotError } from './trusted-host-snapshot.ts';
import { prepareUC03Host } from './uc03-host-bootstrap.ts';
import { createWorkingCopyRoot, inspectWorkingCopy, withWorkingCopyRecord, workingCopyRoot, WorkingCopyInvalidError, WorkingCopyPublicationError } from './real-tier-working-copy.ts';
import type { SeededTaskIds } from './real-tier-task-seed.ts';
import type { RealTierBindingOptions, RealTierBindingRefusal } from './real-tier-task-binding.ts';

export interface RealTierPreparedTask {
  readonly status: 'task-prepared';
  readonly task: BugTask;
  readonly ids: SeededTaskIds;
  readonly repositoryRoot: string;
  readonly admittedTree: Readonly<{ sourceRevision: string; admittedRevision: string }>;
}
// Only locally allocated preparations may reach Docker binding until W2 reattachment exists.
const localPreparations = new WeakMap<RealTierAssembly, Set<string>>();
export function hasLocalRealTierPreparation(assembly: RealTierAssembly, taskId: string): boolean {
  return localPreparations.get(assembly)?.has(taskId) === true;
}
export type RealTierHostRestoration = (Omit<RealTierPreparedTask, 'status'> & Readonly<{ status: 'host-restored' | 'recovery-required'; state: TaskState | null }>) | RealTierBindingRefusal;
type Preparation = RealTierPreparedTask & Readonly<{ state: TaskState | null; recoveryRequired: boolean }>;

/** Restore detached, validated host facts only. Never allocates, seeds, builds ports or enables binding. */
export async function restoreRealTierTask(assembly: RealTierAssembly, options: RealTierBindingOptions): Promise<RealTierHostRestoration> {
  const result = await prepare(assembly, options, true);
  if (result.status !== 'task-prepared') return result;
  const { recoveryRequired, ...facts } = result;
  return { ...facts, status: recoveryRequired ? 'recovery-required' : 'host-restored' };
}
const refused = (reasonCode: string, path = '$'): RealTierBindingRefusal => Object.freeze({ status: 'unavailable', reasonCode, path });
const SAFE_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/u;
const BOUND = (value: unknown): number | undefined => (typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value : undefined);
let sequence = 0;
const defaultIds = (kind: 'run' | 'workspace', caseId: string): string => `${kind}-${caseId}-${(sequence += 1)}`;

/**
 * Reloads the assembly's trusted catalog and pinned fixture, validates host/source pins, and prepares
 * the measured task copy and retained baseline before issuing a task. Returns detached task facts
 * for a caller's public seed path; binding reuses the private preparation, never caller revisions.
 * Reuses committed owner mappings. Already-issued state without a valid mapping refuses.
 */
export async function prepareRealTierTask(assembly: RealTierAssembly, options: RealTierBindingOptions): Promise<RealTierPreparedTask | RealTierBindingRefusal> {
  const result = await prepare(assembly, options, false);
  if (result.status !== 'task-prepared') return result;
  if (result.recoveryRequired) return refused('working-copy-recovery-required');
  return { status: result.status, task: result.task, ids: result.ids, repositoryRoot: result.repositoryRoot, admittedTree: result.admittedTree };
}
async function prepare(assembly: RealTierAssembly, options: RealTierBindingOptions, restoreOnly: boolean): Promise<Preparation | RealTierBindingRefusal> {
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

  if (!restoreOnly && !assembly.owners.claimTask(task.taskId)) return refused('assembly-task-bound', '$.task.taskId');
  if (!SAFE_ID.test(task.taskId) || task.taskId.includes('..')) return refused('task-id-invalid', '$.ids');
  const sourceTaskDigest = computeCanonicalSha256(task);
  const binding = {
    sourceTask: structuredClone(task),
    sourceTaskDigest,
    catalog: computeCanonicalSha256(catalogText),
    entry: found,
    sourceRoot: fixture.repositoryRoot,
    revision: assembly.revision,
    profile: assembly.metadata,
    pins: options.pins,
    identity: options.identity,
    policy: options.policyIdentity ?? null,
    actionTtlMs,
    maxReadPathLength,
    maxQueryLength,
    maxFileBytes,
  };
  const bindingDigest = computeCanonicalSha256(binding);
  try {
    return await withWorkingCopyRecord(assembly.owners.store, task.taskId, async (record, publish): Promise<Preparation | RealTierBindingRefusal> => {
      // An omitted constraint reuses the exact recorded parent; only the trusted default is canonicalized.
      const copyParent = options.workingCopyRoot === undefined ? (record?.copyParent.path ?? realpathSync(tmpdir())) : resolve(options.workingCopyRoot);
      const retainedParent = resolve(options.retainedRoot ?? assembly.profile.artifacts.retainRoot);
      if (record !== null) {
        if (
          record.bindingDigest !== bindingDigest ||
          record.sourceTaskDigest !== sourceTaskDigest ||
          record.sourceRevision !== task.initialRevisionDigest ||
          computeCanonicalSha256({ ...record.task, initialRevisionDigest: task.initialRevisionDigest }) !== sourceTaskDigest
        )
          return refused('working-copy-identity-mismatch');
        const source = new WorkspaceFilesystemPort({ root: fixture.repositoryRoot });
        let sourceBytes = 0;
        const sourceRevision = await source.getCurrentRevisionDigestBounded(
          { maxEntries: 100_000, maxFiles: 100_000, maxBytes: 8 * 1024 * 1024 },
          { signal: new AbortController().signal, deadlineEpochMs: Date.now() + assembly.profile.limits.commandTimeoutMs },
          (path, bytes) => {
            sourceBytes += Buffer.byteLength(path) + bytes.byteLength;
            if (bytes.byteLength > maxFileBytes || sourceBytes > 4 * 1024 * 1024) throw new WorkingCopyInvalidError();
          },
        );
        if (sourceRevision !== record.sourceRevision) return refused('working-copy-source-drift');
        const observed = await inspectWorkingCopy(assembly.owners.store, record, copyParent, retainedParent, maxFileBytes);
        return {
          status: 'task-prepared',
          task: structuredClone(record.task),
          ids: { ...record.ids },
          repositoryRoot: record.copy.path,
          admittedTree: { sourceRevision: record.sourceRevision, admittedRevision: record.task.initialRevisionDigest },
          ...observed,
        };
      }
      const existing = await assembly.owners.components.statePort.loadTask(task.taskId);
      if (existing !== null || restoreOnly) return refused('working-copy-unavailable');
      const allocate = options.ids ?? defaultIds;
      const ids: SeededTaskIds = { taskId: task.taskId, runId: allocate('run', options.caseId), workspaceId: allocate('workspace', options.caseId) };
      if (![ids.taskId, ids.runId, ids.workspaceId].every(id => SAFE_ID.test(id) && !id.includes('..'))) return refused('task-id-invalid', '$.ids');
      let allocatedCopy: string | undefined;
      try {
        const source = new WorkspaceFilesystemPort({ root: fixture.repositoryRoot });
        const admitted = await measureRealTierAdmittedTree(source, task.initialRevisionDigest, maxFileBytes, task.requiredChecks, {
          signal: new AbortController().signal,
          deadlineEpochMs: Date.now() + assembly.profile.limits.commandTimeoutMs,
        });
        const approvedCopyParent = workingCopyRoot(copyParent);
        const repositoryRoot = realpathSync(mkdtempSync(join(copyParent, 'repo-')));
        allocatedCopy = repositoryRoot;
        for (const [path, bytes] of Object.entries(admitted.files)) {
          const target = join(repositoryRoot, path);
          mkdirSync(dirname(target), { recursive: true });
          writeFileSync(target, bytes);
        }
        task = Object.freeze({ ...task, initialRevisionDigest: admitted.admittedRevision });
        const baselinePath = join(retainedParent, 'repository', task.taskId);
        createWorkingCopyRoot(join(retainedParent, 'repository'));
        const approvedRetainedParent = workingCopyRoot(retainedParent);
        if (lstatSync(baselinePath, { throwIfNoEntry: false })) workingCopyRoot(baselinePath);
        await retainedDiffSource({
          retainedRoot: baselinePath,
          repositoryRoot,
          taskId: task.taskId,
          workspaceId: ids.workspaceId,
          repositoryId: task.repositoryId,
          baseRevision: task.initialRevisionDigest,
          maxFileBytes,
          maxDiffBytes: Math.min(task.limits.maxOutputBytes, 1_048_576),
        }).prepare();
        const mapping = {
          schemaVersion: 1 as const,
          binding: structuredClone(binding),
          bindingDigest,
          sourceTaskDigest,
          sourceRevision: admitted.sourceRevision,
          task,
          taskDigest: computeCanonicalSha256(task),
          ids,
          copy: workingCopyRoot(repositoryRoot),
          copyParent: approvedCopyParent,
          baseline: workingCopyRoot(baselinePath),
          retainedParent: approvedRetainedParent,
        };
        const observed = await inspectWorkingCopy(assembly.owners.store, mapping, copyParent, retainedParent, maxFileBytes);
        try {
          await publish(mapping);
          allocatedCopy = undefined;
        } catch (error) {
          if (error instanceof WorkingCopyPublicationError) {
            if (error.publication !== 'absent') allocatedCopy = undefined;
            throw error.cause;
          }
          // An unexpected publisher failure carries no proof of absence.
          allocatedCopy = undefined;
          throw error;
        }
        const local = localPreparations.get(assembly) ?? new Set<string>();
        local.add(task.taskId);
        localPreparations.set(assembly, local);
        return {
          status: 'task-prepared',
          task: structuredClone(task),
          ids: { ...ids },
          repositoryRoot,
          admittedTree: { sourceRevision: admitted.sourceRevision, admittedRevision: task.initialRevisionDigest },
          ...observed,
        };
      } finally {
        if (allocatedCopy !== undefined) {
          if (dirname(realpathSync(allocatedCopy)) !== copyParent) throw new Error('ADMITTED_COPY_CLEANUP_SCOPE');
          rmSync(allocatedCopy, { recursive: true, force: true });
        }
      }
    });
  } catch (error) {
    if (error instanceof RequiredFileProtectedContentError) return refused(error.reasonCode, error.path);
    if (error instanceof WorkingCopyInvalidError) return refused(error.reasonCode);
    if (error instanceof CorruptRecordError || error instanceof TrustedHostSnapshotError) return refused('binding-unavailable');
    // The existing workspace measurement reports this explicit pin refusal as an Error.
    if (error instanceof Error && error.message === 'MIRROR_REVISION_MISMATCH') return refused('binding-unavailable');
    throw error;
  }
}
