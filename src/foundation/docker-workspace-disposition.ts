import { computeWorkspaceVolumeIds } from './docker-workspace-policy.ts';
import type { DockerLifecycleController } from './docker-workspace-types.ts';

export type WorkspaceDisposition = { readonly taskId: string; readonly workspaceId: string } & (
  { readonly disposition: 'retained'; readonly reason: 'anchored-originals' } | { readonly disposition: 'released'; readonly reason: 'unallocated-or-mock' }
);

/** Only the manager's mock release path may remove these volumes. */
export async function releaseMockWorkspaceVolumes(controller: DockerLifecycleController, taskId: string, workspaceId: string, issuedViewIds: Map<string, Set<string>>): Promise<void> {
  const { repoVolumeId, scratchVolumeId } = computeWorkspaceVolumeIds(taskId, workspaceId);
  const trackedViews = issuedViewIds.get(workspaceId);
  const controllerViews = controller.getWorkspaceViewVolumes?.(workspaceId) ?? [];
  const volumes = new Set([repoVolumeId, scratchVolumeId, ...(trackedViews ?? []), ...controllerViews]);
  const checkExists = (volume: string) => (controller.hasVolumeStrict ? controller.hasVolumeStrict(volume) : controller.hasVolume(volume));
  const results = await Promise.allSettled(
    [...volumes].map(async volume => {
      if (await checkExists(volume)) await controller.removeVolume(volume);
      trackedViews?.delete(volume);
    }),
  );
  if (trackedViews && trackedViews.size === 0) issuedViewIds.delete(workspaceId);
  if (results.some(result => result.status === 'rejected')) throw new Error('WORKSPACE_RELEASE_FAILED');
}

/** Separates explicit retention from actual mock release; missing identity remains unverified. */
export async function disposeWorkspacePolicy(
  taskId: string,
  workspaceId: string,
  recordedTask: string | undefined,
  real: boolean,
  installed: boolean,
  release: () => Promise<void>,
): Promise<WorkspaceDisposition> {
  if (recordedTask !== undefined && recordedTask !== taskId) throw new Error('WORKSPACE_TASK_MISMATCH');
  if (real && installed && recordedTask === undefined) throw new Error('WORKSPACE_DISPOSITION_UNVERIFIED');
  if (real && recordedTask !== undefined) return { disposition: 'retained', reason: 'anchored-originals', taskId, workspaceId };
  await release();
  return { disposition: 'released', reason: 'unallocated-or-mock', taskId, workspaceId };
}
