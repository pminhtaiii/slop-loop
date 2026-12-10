/** Operation-local admission and drain; no handles, effects or authority are issued here. */
import { AsyncLocalStorage } from 'node:async_hooks';
import type { WorkspaceEffectScope } from './docker-workspace-types.ts';
const currentOperation = new AsyncLocalStorage<WorkspaceEffectScope>();
export const ambientWorkspaceOperation = (): WorkspaceEffectScope | undefined => currentOperation.getStore();
export const withinWorkspaceOperation = <T>(operation: WorkspaceEffectScope, use: () => Promise<T>): Promise<T> => currentOperation.run(operation, use);
import { closeLifecycleOperation, type LifecycleJournal } from './docker-workspace-types.ts';
import { computeCanonicalSha256 } from '../contracts/foundation/uc03.ts';
import { endWorkspaceOperation, type WorkspaceOperationHandle } from '../persistence/adapters/workspace-operation-authority.ts';
import { anchorMounts, assertVolumeName, type RunArgumentSpec } from './docker-controller-argv.ts';
import type { DockerProfile, LifecycleVolumeRole } from './docker-workspace-types.ts';
export function workspaceVolumeRole(volumeId: string, volumes: Readonly<{ repo: string; scratch: string }>, workspaceId: string): LifecycleVolumeRole {
  assertVolumeName(volumeId);
  if (volumeId === volumes.repo) return 'repo';
  if (volumeId === volumes.scratch) return 'scratch';
  if (volumeId.startsWith('view-' + workspaceId + '-')) return 'view';
  throw new Error('FOREIGN_VOLUME: volume is not owned by workspace');
}
export function anchorSpec(profile: DockerProfile, volumes: Readonly<{ repo: string; scratch: string }>): Omit<RunArgumentSpec, 'name'> {
  const { user, limits } = profile;
  return { user, memoryBytes: limits.maxMemoryBytes, cpus: limits.maxCpuCores, pids: limits.maxPids, mounts: anchorMounts(volumes.repo, volumes.scratch), tail: ['true'] };
}
export interface EffectAdmission {
  accepting: boolean;
  effects: Promise<{ error: unknown } | null>[];
}
export function admitEffect<T>(state: EffectAdmission, use: () => Promise<T>, readOnly = false): Promise<T> {
  if (!state.accepting) return Promise.reject(new Error('STALE_WORKSPACE_OPERATION: effect admission has closed'));
  const result = Promise.resolve().then(use);
  state.effects.push(
    result.then(
      () => null,
      error => (readOnly ? null : { error }),
    ),
  );
  return result;
}
export async function drainEffects(state: EffectAdmission): Promise<{ error: unknown } | undefined> {
  state.accepting = false;
  return (await Promise.all(state.effects)).find(value => value !== null);
}
interface Closure {
  evidence: string;
  before: string;
  after: LifecycleJournal;
}
export function prepareClosure(journal: LifecycleJournal, bound: string, operationId: string): Closure | null {
  const after = structuredClone(journal);
  const evidence = closeLifecycleOperation(after, bound, operationId);
  return evidence === null ? null : { evidence, before: computeCanonicalSha256(journal), after };
}
/** Canonical A terminal commits before destructive journal pruning; failed persistence retains the history. */
export async function settleOperation<T>(
  admission: EffectAdmission,
  operation: WorkspaceOperationHandle,
  result: { value: T } | { error: unknown },
  close: () => void,
  prepare: () => Promise<Closure | null>,
  prune: (prepared: Closure) => Promise<void>,
  hold: (reason: string) => void,
): Promise<T> {
  const effectError = await drainEffects(admission);
  if (effectError && !('error' in result)) result = effectError;
  close();
  const prepared = await prepare().catch(() => null);
  const ended = prepared && (await endWorkspaceOperation(operation, { status: 'error' in result ? 'failed' : 'succeeded', evidenceDigest: prepared.evidence }));
  if (!prepared || !ended || !['committed', 'replayed'].includes(ended.status)) {
    hold(prepared ? 'end-not-recorded' : 'unresolved-effects');
    throw new Error('WORKSPACE_EFFECT_UNRESOLVED: the workspace operation remains pending', 'error' in result ? { cause: result.error } : undefined);
  }
  try {
    await prune(prepared);
  } catch (error) {
    hold('terminal-prune-unknown');
    throw error;
  }
  if ('error' in result) throw result.error;
  return result.value;
}
export async function verifyAnchor(
  journal: LifecycleJournal,
  volumes: Readonly<{ repo: string; scratch: string }>,
  initial: boolean,
  inspect: (id: string, name: string, operationId: string) => Promise<boolean>,
): Promise<void> {
  if (journal.anchor === null) {
    const allocated = journal.volumes[volumes.repo]?.state === 'created' || journal.volumes[volumes.scratch]?.state === 'created';
    if (allocated && !(initial && !Object.values(journal.containers).some(c => c.kind === 'anchor' && c.state !== 'removed')))
      throw new Error('ANCHOR_MISSING: allocated original volumes have no journalled anchor');
    return;
  }
  const entry = journal.containers[journal.anchor];
  if (entry?.kind !== 'anchor' || entry.state !== 'created' || entry.id === null || !(await inspect(entry.id, journal.anchor, entry.operationId)))
    throw new Error('ANCHOR_INVALID: the original-volume anchor is missing, replaced or was started');
}
