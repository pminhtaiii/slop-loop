import { inspectWorkspaceEffectRecipient, initializeWorkspaceAuthority, type WorkspaceRecipientHandle, type WorkspaceAuthorityBinding } from '../persistence/adapters/workspace-operation-authority.ts';
import { WorkspaceOwnerStore, type WorkspaceOwnerExpectation } from '../persistence/adapters/workspace-owner-store.ts';
import type { WorkspaceOwner } from '../persistence/adapters/workspace-authority-records.ts';
import { createDockerOwnedLifecycle, isDockerOwnedLifecycle, type DockerOwnedLifecycle } from '../foundation/docker-owned-lifecycle.ts';
import { pinnedHostOf } from '../foundation/docker-workspace-host.ts';
import { dockerProfileOf } from './real-tier-assembly.ts';
/** Immutable initial workspace owner and explicitly fenced succession after confirmed process death. */
import { computeCanonicalSha256, computeCheckSetDigest } from '../contracts/foundation/uc03.ts';
import { computeWorkspaceVolumeIds } from '../foundation/docker-workspace-policy.ts';
import { isSafeStorageId } from '../persistence/store.ts';
import { withWorkingCopyRecord, workingCopyRoot } from './real-tier-working-copy.ts';
import type { RealTierAssembly } from './real-tier-assembly.ts';
import type { SeededTaskIds } from './real-tier-task-seed.ts';

function refuse(): never {
  throw new Error('WORKSPACE_OWNER_REQUIRED');
}
/** Owner updates require the authentic installed operation before any succession write.
 * A fresh process without a recipient remains held, even after confirmed predecessor death.
 */
export async function recoverRealTierWorkspaceOwner(assembly: RealTierAssembly, ids: SeededTaskIds): Promise<number> {
  return assembly.workspaceManager
    .within(ids.workspaceId, 'workspace-owner-recovery', undefined, async operation => {
      const generation = await accessOwner(assembly, ids, 'recover');
      assembly.executor.setFencingGeneration(generation);
      assembly.workspaceManager.setFencingGeneration(ids.workspaceId, generation, operation);
      return generation;
    })
    .catch(() => refuse());
}

/** Reserve before allocation, or assert the existing exact issuing executor before mirror effects.
 * Task/control reads and publication share the existing owner lock. Storage errors are translated
 * without raw filesystem content; a failed/uncertain publication never grants allocation or deletes.
 */
export async function requireRealTierWorkspaceOwner(assembly: RealTierAssembly, ids: SeededTaskIds, publish = false): Promise<void> {
  const restored = restoredOwners.get(assembly)?.get(ids.taskId);
  if (restored && !publish) {
    const identity = await inspectWorkspaceEffectRecipient(restored.recipient, assembly.owners.store, restored.binding);
    if (identity.status !== 'observed' || identity.identity.origin !== 'eligible-successor' || identity.identity.mode !== 'active') return refuse();
    await accessOwner(assembly, ids, 'attached');
    return;
  }
  await accessOwner(assembly, ids, publish ? 'publish' : 'require');
}

async function accessOwner(assembly: RealTierAssembly, ids: SeededTaskIds, mode: 'publish' | 'require' | 'recover' | 'attached'): Promise<number> {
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
      const expected: WorkspaceOwnerExpectation = {
        ids: { ...ids },
        repositoryId: mapping.task.repositoryId,
        preparation: computeCanonicalSha256(mapping),
        profile: computeCanonicalSha256(assembly.profile),
        hostRevision: assembly.revision,
        image: assembly.profile.image,
        volumes: computeWorkspaceVolumeIds(ids.taskId, ids.workspaceId),
        executor: { adapter, incarnation, generation, pid: process.pid },
      };
      const owners = new WorkspaceOwnerStore(store);
      if (mode === 'publish') return owners.publish(expected, mapping.taskDigest);
      if (mode === 'recover')
        return owners.recover(expected, mapping.taskDigest, () => ({
          workspaceGeneration: assembly.workspaceManager.getFencingGeneration(ids.workspaceId),
          hasActiveLease: assembly.workspaceManager.hasActiveWriterLease(ids.workspaceId) || assembly.workspaceManager.hasActiveReaderLease(ids.workspaceId),
        }));
      const restored = mode === 'attached' ? (restoredOwners.get(assembly)?.get(ids.taskId) ?? refuse()) : undefined;
      return owners.require(expected, mapping.taskDigest, restored && { executor: restored.executor, generation: restored.recipient.generation });
    });
  } catch {
    // No cleanup: even a failed write may already have committed the immutable recipient.
    refuse();
  }
}

interface InitialInstallation {
  binding: WorkspaceAuthorityBinding;
  recipient: WorkspaceRecipientHandle;
}
const restoredOwners = new WeakMap<RealTierAssembly, Map<string, InitialInstallation & { executor: WorkspaceOwner['executor'] }>>();

/** Installs only an active genuine eligible successor; immutable origin and legacy chains remain untouched. */
export async function installRestoredRealTierWorkspaceAuthority(
  assembly: RealTierAssembly,
  ids: SeededTaskIds,
  binding: WorkspaceAuthorityBinding,
  recipient: WorkspaceRecipientHandle,
  lifecycle: DockerOwnedLifecycle,
): Promise<void> {
  const identity = await inspectWorkspaceEffectRecipient(recipient, assembly.owners.store, binding);
  if (
    identity.status !== 'observed' ||
    identity.identity.origin !== 'eligible-successor' ||
    identity.identity.mode !== 'active' ||
    !isDockerOwnedLifecycle(lifecycle) ||
    lifecycle.taskId !== ids.taskId ||
    lifecycle.workspaceId !== ids.workspaceId
  )
    return refuse();
  assembly.controller.installWorkspaceLifecycle(lifecycle);
  await assembly.workspaceManager.within(ids.workspaceId, 'workspace-attach-owner', undefined, async operation => {
    assembly.executor.setFencingGeneration(recipient.generation);
    assembly.workspaceManager.setFencingGeneration(ids.workspaceId, recipient.generation, operation);
  });
  const tasks = restoredOwners.get(assembly) ?? new Map();
  tasks.set(ids.taskId, {
    binding: structuredClone(binding),
    recipient,
    executor: { adapter: assembly.executor.getAdapterIdentity(), incarnation: assembly.executor.getProcessIncarnation(), generation: recipient.generation, pid: process.pid },
  });
  restoredOwners.set(assembly, tasks);
}

const initialInstallations = new WeakMap<RealTierAssembly, Map<string, InitialInstallation>>();
const authorities = new WeakMap<RealTierAssembly, Map<string, { ids: string; lifecycle: Promise<DockerOwnedLifecycle> }>>();

/** Trusted W1/profile/selected-host expectation shared by initial installation and guarded restoration. */
export async function realTierWorkspaceBinding(assembly: RealTierAssembly, ids: SeededTaskIds, pinned: NonNullable<ReturnType<typeof pinnedHostOf>>): Promise<WorkspaceAuthorityBinding> {
  const store = assembly.owners.store;
  return withWorkingCopyRecord(store, ids.taskId, async record => {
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
}

/** Read the original actor only after independently checking every immutable runtime expectation. */
export async function originalRealTierWorkspaceOwner(assembly: RealTierAssembly, ids: SeededTaskIds): Promise<WorkspaceOwner> {
  return readOriginalWorkspaceOwner(assembly, ids, false);
}

/** Attachment preflight also requires confirmed death of the current successor before host effects. */
export async function attachableRealTierWorkspaceOwner(assembly: RealTierAssembly, ids: SeededTaskIds): Promise<WorkspaceOwner> {
  return readOriginalWorkspaceOwner(assembly, ids, true);
}

async function readOriginalWorkspaceOwner(assembly: RealTierAssembly, ids: SeededTaskIds, attachment: boolean): Promise<WorkspaceOwner> {
  return withWorkingCopyRecord(assembly.owners.store, ids.taskId, async record => {
    if (
      !record ||
      computeCanonicalSha256(record.ids) !== computeCanonicalSha256(ids) ||
      record.binding['revision'] !== assembly.revision ||
      computeCanonicalSha256(record.binding['profile']) !== computeCanonicalSha256(assembly.metadata)
    )
      return refuse();
    const expected: WorkspaceOwnerExpectation = {
      ids,
      repositoryId: record.task.repositoryId,
      preparation: computeCanonicalSha256(record),
      profile: computeCanonicalSha256(assembly.profile),
      hostRevision: assembly.revision,
      image: assembly.profile.image,
      volumes: computeWorkspaceVolumeIds(ids.taskId, ids.workspaceId),
      executor: { adapter: assembly.executor.getAdapterIdentity(), incarnation: assembly.executor.getProcessIncarnation(), generation: 1, pid: process.pid },
    };
    const resolved = (await new WorkspaceOwnerStore(assembly.owners.store).read(expected, attachment)) ?? refuse();
    return structuredClone(resolved.initial);
  });
}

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
    const binding = await realTierWorkspaceBinding(assembly, ids, pinned);
    const phases = initialInstallations.get(assembly) ?? new Map<string, InitialInstallation>();
    initialInstallations.set(assembly, phases);
    let initial = phases.get(ids.taskId);
    if (initial && computeCanonicalSha256(initial.binding) !== computeCanonicalSha256(binding)) throw new Error('WORKSPACE_IDENTITY_MISMATCH');
    if (!initial) {
      const initialized = await initializeWorkspaceAuthority(store, binding);
      if (initialized.status !== 'committed') throw new Error('WORKSPACE_AUTHORITY_ATTACHMENT_REQUIRED');
      initial = { binding: structuredClone(binding), recipient: initialized.handle };
      phases.set(ids.taskId, initial);
    }
    const lifecycle = await createDockerOwnedLifecycle({ store, binding: initial.binding, recipient: initial.recipient, host, profile });
    if (!isDockerOwnedLifecycle(lifecycle)) throw new Error('WORKSPACE_LIFECYCLE_UNAVAILABLE');
    assembly.controller.installWorkspaceLifecycle(lifecycle);
    return lifecycle;
  };
  const pending = install();
  tasks.set(ids.taskId, { ids: computeCanonicalSha256(ids), lifecycle: pending });
  void pending.catch(() => {
    // Retry only the same genuine initial recipient; durable/unknown issuance still refuses on re-entry.
    if (tasks.get(ids.taskId)?.lifecycle === pending) tasks.delete(ids.taskId);
  });
  return pending;
}
