import { initializeWorkspaceAuthority, type WorkspaceAuthorityBinding } from '../persistence/adapters/workspace-operation-authority.ts';
import { createDockerOwnedLifecycle, isDockerOwnedLifecycle, type DockerOwnedLifecycle } from '../foundation/docker-owned-lifecycle.ts';
import { pinnedHostOf } from '../foundation/docker-workspace-host.ts';
import { dockerProfileOf } from './real-tier-assembly.ts';
/** Immutable initial workspace owner and explicitly fenced succession after confirmed process death. */
import { lstatSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { computeCanonicalSha256, computeCheckSetDigest } from '../contracts/foundation/uc03.ts';
import { computeWorkspaceVolumeIds } from '../foundation/docker-workspace-policy.ts';
import { atomicWrite, isSafeStorageId } from '../persistence/store.ts';
import { StatePortStore } from '../persistence/adapters/state-port-v02-storage.ts';
import { DEFAULT_CONTROL } from '../persistence/adapters/state-port-v02-types.ts';
import { createWorkingCopyRoot, withWorkingCopyRecord, workingCopyRoot, type WorkingCopyRoot } from './real-tier-working-copy.ts';
import type { RealTierAssembly } from './real-tier-assembly.ts';
import type { SeededTaskIds } from './real-tier-task-seed.ts';

function refuse(): never {
  throw new Error('WORKSPACE_OWNER_REQUIRED');
}
function regular(path: string): boolean {
  workingCopyRoot(dirname(path));
  const stat = lstatSync(path, { throwIfNoEntry: false });
  if (!stat) return false;
  if (!stat.isFile() || stat.isSymbolicLink()) refuse();
  return true;
}

interface ExecutorOwner {
  readonly adapter: string;
  readonly incarnation: string;
  readonly generation: number;
  readonly pid: number;
}
interface WorkspaceOwner {
  readonly schemaVersion: number;
  readonly store: WorkingCopyRoot;
  readonly ids: SeededTaskIds;
  readonly repositoryId: string;
  readonly preparation: string;
  readonly profile: string;
  readonly hostRevision: string;
  readonly image: RealTierAssembly['profile']['image'];
  readonly volumes: ReturnType<typeof computeWorkspaceVolumeIds>;
  readonly executor: ExecutorOwner;
}
interface Succession {
  readonly predecessorDigest: string;
  readonly executor: ExecutorOwner;
}
function executorOwner(value: unknown): value is ExecutorOwner {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const record = value as Record<string, unknown>;
  return (
    Object.keys(record).length === 4 &&
    typeof record['adapter'] === 'string' &&
    !!record['adapter'] &&
    typeof record['incarnation'] === 'string' &&
    !!record['incarnation'] &&
    typeof record['generation'] === 'number' &&
    Number.isSafeInteger(record['generation']) &&
    record['generation'] > 0 &&
    typeof record['pid'] === 'number' &&
    Number.isSafeInteger(record['pid']) &&
    record['pid'] > 0
  );
}
function readContent(path: string): unknown {
  if (!lstatSync(dirname(path), { throwIfNoEntry: false }) || !regular(path)) return null;
  if (lstatSync(path).size > 65536) return refuse();
  const record: unknown = JSON.parse(readFileSync(path, 'utf8'));
  if (
    !record ||
    typeof record !== 'object' ||
    Array.isArray(record) ||
    !('content' in record) ||
    !record.content ||
    typeof record.content !== 'object' ||
    Array.isArray(record.content) ||
    !('digest' in record) ||
    record.digest !== computeCanonicalSha256(record.content)
  )
    return refuse();
  return record.content;
}
async function publishContent(path: string, content: unknown): Promise<void> {
  const serialized = JSON.stringify({ content, digest: computeCanonicalSha256(content) });
  if (Buffer.byteLength(serialized) > 65536) refuse();
  createWorkingCopyRoot(dirname(path));
  await atomicWrite(path, serialized);
  if (computeCanonicalSha256(readContent(path)) !== computeCanonicalSha256(content)) refuse();
}
function initialOwner(content: unknown, expected: WorkspaceOwner): WorkspaceOwner {
  if (!content || typeof content !== 'object' || !('executor' in content) || !executorOwner(content.executor)) return refuse();
  if (computeCanonicalSha256(content) !== computeCanonicalSha256({ ...expected, executor: content.executor })) return refuse();
  // The remaining shape is exactly the trusted binding above; only the validated actor differs.
  return content as WorkspaceOwner;
}
function successor(content: unknown, initial: WorkspaceOwner): { readonly current: ExecutorOwner; readonly chain: readonly Succession[] } {
  if (content === null) return { current: initial.executor, chain: [] };
  if (!content || typeof content !== 'object' || Array.isArray(content) || !('initialDigest' in content) || !('chain' in content)) return refuse();
  const initialDigest = computeCanonicalSha256(initial);
  if (Object.keys(content).length !== 2 || content.initialDigest !== initialDigest || !Array.isArray(content.chain) || content.chain.length === 0) return refuse();
  let current = initial.executor;
  let predecessorDigest = initialDigest;
  for (const entry of content.chain as unknown[]) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry) || Object.keys(entry).length !== 2 || !('predecessorDigest' in entry) || !('executor' in entry)) return refuse();
    if (
      !executorOwner(entry.executor) ||
      entry.predecessorDigest !== predecessorDigest ||
      entry.executor.adapter !== current.adapter ||
      entry.executor.incarnation === current.incarnation ||
      entry.executor.generation !== current.generation + 1
    )
      return refuse();
    current = entry.executor;
    predecessorDigest = computeCanonicalSha256({ initialDigest, ...entry });
  }
  // Every link's predecessor and actor were checked against the immutable initial owner.
  return { current, chain: content.chain as Succession[] };
}
function confirmedDead(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return false;
  } catch (error) {
    // EPERM, PID reuse and unknown host failures are not proof that the prior process stopped.
    return (error as NodeJS.ErrnoException).code === 'ESRCH';
  }
}

/** Owner updates require the authentic installed operation before any succession write.
 * A fresh process without a recipient remains held, even after confirmed predecessor death.
 */
export async function recoverRealTierWorkspaceOwner(assembly: RealTierAssembly, ids: SeededTaskIds): Promise<number> {
  return assembly.workspaceManager
    .within(ids.workspaceId, 'workspace-owner-recovery', undefined, async () => {
      const generation = await accessOwner(assembly, ids, 'recover');
      assembly.executor.setFencingGeneration(generation);
      assembly.workspaceManager.setFencingGeneration(ids.workspaceId, generation);
      return generation;
    })
    .catch(() => refuse());
}

/** Reserve before allocation, or assert the existing exact issuing executor before mirror effects.
 * Task/control reads and publication share the existing owner lock. Storage errors are translated
 * without raw filesystem content; a failed/uncertain publication never grants allocation or deletes.
 */
export async function requireRealTierWorkspaceOwner(assembly: RealTierAssembly, ids: SeededTaskIds, publish = false): Promise<void> {
  await accessOwner(assembly, ids, publish ? 'publish' : 'require');
}

async function accessOwner(assembly: RealTierAssembly, ids: SeededTaskIds, mode: 'publish' | 'require' | 'recover'): Promise<number> {
  try {
    if (![ids.taskId, ids.runId, ids.workspaceId].every(isSafeStorageId)) refuse();
    const store = assembly.owners.store;
    workingCopyRoot(store.baseDir);
    return await withWorkingCopyRecord(store, ids.taskId, async mapping => {
      if (
        !mapping ||
        computeCanonicalSha256(mapping.ids) !== computeCanonicalSha256(ids) ||
        computeCanonicalSha256(mapping.binding['profile']) !== computeCanonicalSha256(assembly.metadata) ||
        mapping.binding['revision'] !== assembly.revision
      )
        refuse();
      // The immutable mapping was measured before seeding; pin its exact roots and preparation.
      for (const root of [mapping.copy, mapping.copyParent, mapping.baseline, mapping.retainedParent]) {
        if (computeCanonicalSha256(workingCopyRoot(root.path)) !== computeCanonicalSha256(root)) refuse();
      }
      const adapter = assembly.executor.getAdapterIdentity();
      const incarnation = assembly.executor.getProcessIncarnation();
      const generation = assembly.executor.getFencingGeneration();
      if (!adapter || !incarnation || !Number.isSafeInteger(generation) || generation < 1) refuse();
      const expected: WorkspaceOwner = {
        schemaVersion: 1,
        store: workingCopyRoot(store.baseDir),
        ids: { ...ids },
        repositoryId: mapping.task.repositoryId,
        preparation: computeCanonicalSha256(mapping),
        profile: computeCanonicalSha256(assembly.profile),
        hostRevision: assembly.revision,
        image: assembly.profile.image,
        volumes: computeWorkspaceVolumeIds(ids.taskId, ids.workspaceId),
        executor: { adapter, incarnation, generation, pid: process.pid },
      };
      const storage = new StatePortStore(store, ids.taskId);
      // Initial allocation and recovery share the strict task owner lock.
      return await storage.locked(ids.taskId, async () => {
        const taskPath = storage.statePath(ids.taskId, 'task.json');
        const controlPath = storage.statePath(ids.taskId, 'control.json');
        if (!regular(taskPath)) refuse();
        // Unbound seeding may omit the authority head; validate any present path before the
        // canonical owner read supplies its authority-free default without persisting it.
        regular(controlPath);
        const task = await storage.readTask(ids.taskId);
        const control = await storage.readControl(ids.taskId, DEFAULT_CONTROL);
        if (
          !task ||
          task.taskId !== ids.taskId ||
          task.runId !== ids.runId ||
          task.workspaceId !== ids.workspaceId ||
          task.repositoryId !== mapping.task.repositoryId ||
          computeCanonicalSha256(task.taskContext) !== mapping.taskDigest ||
          control.epoch < 0 ||
          control.controlVersion < 0
        )
          refuse();
        const path = join(store.baseDir, 'workspace-owners', computeCanonicalSha256(ids.taskId).slice(7) + '.json');
        const content = readContent(path);
        const recoveryPath = join(store.baseDir, 'workspace-recoveries', computeCanonicalSha256(ids.taskId).slice(7) + '.json');
        if (content === null) {
          if (mode !== 'publish' || control.mode !== 'runnable' || control.activeClaimId !== null || readContent(recoveryPath) !== null) refuse();
          await publishContent(path, expected);
          return generation;
        }
        const initial = initialOwner(content, expected);
        const { current, chain } = successor(readContent(recoveryPath), initial);
        if (mode !== 'recover') {
          if (computeCanonicalSha256(current) !== computeCanonicalSha256(expected.executor)) refuse();
          return current.generation;
        }
        if (assembly.workspaceManager.hasActiveWriterLease(ids.workspaceId) || assembly.workspaceManager.hasActiveReaderLease(ids.workspaceId)) refuse();
        if (current.adapter === adapter && current.incarnation === incarnation && current.pid === process.pid) {
          if (generation > current.generation || assembly.workspaceManager.getFencingGeneration(ids.workspaceId) > current.generation) refuse();
          return current.generation;
        }
        if (current.adapter !== adapter || !confirmedDead(current.pid)) refuse();
        const nextGeneration = current.generation + 1;
        if (!Number.isSafeInteger(nextGeneration) || generation > nextGeneration || assembly.workspaceManager.getFencingGeneration(ids.workspaceId) > nextGeneration) refuse();
        const initialDigest = computeCanonicalSha256(initial);
        const prior = chain.at(-1);
        const predecessorDigest = prior ? computeCanonicalSha256({ initialDigest, ...prior }) : initialDigest;
        await publishContent(recoveryPath, {
          initialDigest,
          chain: [...chain, { predecessorDigest, executor: { adapter, incarnation, generation: nextGeneration, pid: process.pid } }],
        });
        return nextGeneration;
      });
    });
  } catch {
    // No cleanup: even a failed write may already have committed the immutable recipient.
    refuse();
  }
}

const authorities = new WeakMap<RealTierAssembly, Map<string, { ids: string; lifecycle: Promise<DockerOwnedLifecycle> }>>();

/** Initial allocation only. Existing authority without its genuine local recipient remains held for recovery. */
export function installRealTierWorkspaceAuthority(assembly: RealTierAssembly, ids: SeededTaskIds): Promise<DockerOwnedLifecycle> {
  const tasks = authorities.get(assembly) ?? new Map<string, { ids: string; lifecycle: Promise<DockerOwnedLifecycle> }>();
  authorities.set(assembly, tasks);
  const existing = tasks.get(ids.taskId);
  if (existing) return existing.ids === computeCanonicalSha256(ids) ? existing.lifecycle : Promise.reject(new Error('WORKSPACE_IDENTITY_MISMATCH'));
  const install = async (): Promise<DockerOwnedLifecycle> => {
    await requireRealTierWorkspaceOwner(assembly, ids);
    const store = assembly.owners.store;
    const host = await assembly.workspaceHost(store);
    if ('status' in host) throw new Error('WORKSPACE_HOST_UNAVAILABLE');
    const pinned = pinnedHostOf(host);
    if (!pinned) throw new Error('WORKSPACE_HOST_UNAVAILABLE');
    const profile = dockerProfileOf(assembly.profile);
    if ('status' in profile) throw new Error('WORKSPACE_PROFILE_UNAVAILABLE');
    const binding = await withWorkingCopyRecord(store, ids.taskId, async record => {
      if (!record || computeCanonicalSha256(record.ids) !== computeCanonicalSha256(ids)) return refuse();
      const task = record.task;
      const bound: WorkspaceAuthorityBinding = {
        ...ids,
        repositoryId: task.repositoryId,
        w1: computeCanonicalSha256(record),
        criteria: computeCanonicalSha256(task.acceptanceCriteria),
        check: computeCheckSetDigest(task.requiredChecks),
        config: computeCanonicalSha256({ configId: task.configId, configVersion: task.configVersion }),
        limits: computeCanonicalSha256({ execution: task.limits, budget: task.budgetLimits }),
        profile: computeCanonicalSha256(assembly.profile),
        workingRoot: record.copy.path,
        image: computeCanonicalSha256(assembly.profile.image),
        platform: assembly.profile.image.platform,
        daemon: { endpoint: pinned.endpoint, identity: pinned.daemonIdentity },
        resources: computeWorkspaceVolumeIds(ids.taskId, ids.workspaceId),
      };
      return bound;
    });
    const initialized = await initializeWorkspaceAuthority(store, binding);
    if (initialized.status !== 'committed') throw new Error('WORKSPACE_AUTHORITY_ATTACHMENT_REQUIRED');
    const lifecycle = await createDockerOwnedLifecycle({ store, binding, recipient: initialized.handle, host, profile });
    if (!isDockerOwnedLifecycle(lifecycle)) throw new Error('WORKSPACE_LIFECYCLE_UNAVAILABLE');
    assembly.controller.installWorkspaceLifecycle(lifecycle);
    return lifecycle;
  };
  const pending = install();
  tasks.set(ids.taskId, { ids: computeCanonicalSha256(ids), lifecycle: pending });
  return pending;
}
