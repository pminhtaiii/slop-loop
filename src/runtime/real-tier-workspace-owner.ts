/** Immutable initial recipient in the selected store. No release, transfer or restart authority. */
import { lstatSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { computeCanonicalSha256 } from '../contracts/foundation/uc03.ts';
import { computeWorkspaceVolumeIds } from '../foundation/docker-workspace-policy.ts';
import { atomicWrite, isSafeStorageId } from '../persistence/store.ts';
import { StatePortStore } from '../persistence/adapters/state-port-v02-storage.ts';
import { DEFAULT_CONTROL } from '../persistence/adapters/state-port-v02-types.ts';
import { createWorkingCopyRoot, withWorkingCopyRecord, workingCopyRoot } from './real-tier-working-copy.ts';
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

/** Reserve before allocation, or assert the existing exact issuing executor before mirror effects.
 * Task/control reads and publication share the existing owner lock. Storage errors are translated
 * without raw filesystem content; a failed/uncertain publication never grants allocation or deletes.
 */
export async function requireRealTierWorkspaceOwner(assembly: RealTierAssembly, ids: SeededTaskIds, publish = false): Promise<void> {
  try {
    if (![ids.taskId, ids.runId, ids.workspaceId].every(isSafeStorageId)) refuse();
    const store = assembly.owners.store;
    workingCopyRoot(store.baseDir);
    await withWorkingCopyRecord(store, ids.taskId, async mapping => {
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
      const expected = {
        schemaVersion: 1,
        store: workingCopyRoot(store.baseDir),
        ids: { ...ids },
        repositoryId: mapping.task.repositoryId,
        preparation: computeCanonicalSha256(mapping),
        profile: computeCanonicalSha256(assembly.profile),
        hostRevision: assembly.revision,
        image: assembly.profile.image,
        volumes: computeWorkspaceVolumeIds(ids.taskId, ids.workspaceId),
        executor: { adapter, incarnation, generation },
      };
      const storage = new StatePortStore(store, ids.taskId);
      // Same lock resource as StatePortStore.locked, with existing bounded dead-owner recovery.
      await store.withLockRetry(`uc03v02-${ids.taskId}`, async () => {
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
        if (lstatSync(dirname(path), { throwIfNoEntry: false })) {
          if (regular(path)) {
            const record: unknown = JSON.parse(readFileSync(path, 'utf8'));
            if (
              !record ||
              typeof record !== 'object' ||
              Array.isArray(record) ||
              !('content' in record) ||
              !('digest' in record) ||
              record.digest !== computeCanonicalSha256(record.content) ||
              computeCanonicalSha256(record.content) !== computeCanonicalSha256(expected)
            )
              refuse();
            return;
          }
        }
        if (!publish || control.mode !== 'runnable' || control.activeClaimId !== null) refuse();
        createWorkingCopyRoot(dirname(path));
        await atomicWrite(path, JSON.stringify({ content: expected, digest: computeCanonicalSha256(expected) }));
        // Read back before permitting any allocation; an uncertain reply remains refused.
        if (!regular(path) || readFileSync(path, 'utf8') !== JSON.stringify({ content: expected, digest: computeCanonicalSha256(expected) })) refuse();
      });
    });
  } catch {
    // No cleanup: even a failed write may already have committed the immutable recipient.
    refuse();
  }
}
