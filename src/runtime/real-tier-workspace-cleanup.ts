import { readdirSync, rmdirSync } from 'node:fs';
import { workingCopyRoot } from './real-tier-working-copy.ts';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { computeCanonicalSha256 } from '../contracts/foundation/uc03.ts';
import { atomicWrite, type DurableStore } from '../persistence/store.ts';
/** Terminal policy observation only; failed cleanup is distinct and never grants effect authority. */
import type { DockerWorkspaceManager } from '../foundation/docker-workspace-manager.ts';
import type { WorkspaceDisposition } from '../foundation/docker-workspace-disposition.ts';
export type WorkspaceCleanupObservation = WorkspaceDisposition | Readonly<{ disposition: 'failed'; taskId: string; workspaceId: string; reason: 'workspace-disposition-unavailable' }>;
export async function observeWorkspaceCleanup(manager: Pick<DockerWorkspaceManager, 'disposeWorkspace'>, taskId: string, workspaceId: string): Promise<WorkspaceCleanupObservation> {
  try {
    const result = await manager.disposeWorkspace(taskId, workspaceId);
    if (
      result.taskId !== taskId ||
      result.workspaceId !== workspaceId ||
      !((result.disposition === 'retained' && result.reason === 'anchored-originals') || (result.disposition === 'released' && result.reason === 'unallocated-or-mock'))
    )
      throw new Error('WORKSPACE_DISPOSITION_MISMATCH');
    return result;
  } catch {
    return { disposition: 'failed', taskId, workspaceId, reason: 'workspace-disposition-unavailable' };
  }
}

/** Append a bounded diagnostic outside owner authority. Never overwrites primary run observations. */
export async function recordWorkspaceCleanup(store: DurableStore, observation: WorkspaceCleanupObservation): Promise<boolean> {
  const id = computeCanonicalSha256({ taskId: observation.taskId, workspaceId: observation.workspaceId, nonce: randomUUID() }).slice(7);
  try {
    await atomicWrite(join(store.baseDir, 'workspace-dispositions', `${id}.json`), JSON.stringify({ schema: 'workspace-disposition-observation/1', observation }));
    return true;
  } catch {
    process.stderr.write(JSON.stringify({ event: 'workspace_disposition_evidence_failed', taskId: observation.taskId, workspaceId: observation.workspaceId }) + '\n');
    return false;
  }
}

/** Only an unchanged empty temporary parent is unallocated; W1/lost-reply children are retained. */
export function unallocatedCopyCleanup(root: string): () => void {
  const original = computeCanonicalSha256(workingCopyRoot(root));
  return () => {
    try {
      if (computeCanonicalSha256(workingCopyRoot(root)) === original && readdirSync(root).length === 0) rmdirSync(root);
    } catch {
      // Substitution, concurrent allocation and unknown filesystem failures retain evidence.
    }
  };
}
