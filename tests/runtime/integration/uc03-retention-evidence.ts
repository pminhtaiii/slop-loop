/** Read-only preservation measurements around terminal disposition. Never opens an effect scope. */
import { createHash } from 'node:crypto';
import { lstatSync, readFileSync, readdirSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { computeCanonicalSha256, computeCheckSetDigest, validateBugTask } from '../../../src/contracts/foundation/uc03.ts';
import { computeWorkspaceVolumeIds } from '../../../src/foundation/docker-workspace-policy.ts';
import { LIFECYCLE_PROTOCOL, openLifecycleJournal, lifecycleSettled } from '../../../src/foundation/docker-lifecycle-records.ts';
import { readWorkspaceObservation, executorOwner, validBinding, type WorkspaceAuthorityBinding } from '../../../src/persistence/adapters/workspace-authority-records.ts';
import { safeDataV02 } from '../../../src/approvals/control-v02.ts';
import { StatePortStore } from '../../../src/persistence/adapters/state-port-test-support.ts';
import { originalRealTierWorkspaceOwner, realTierWorkspaceBinding } from '../../../src/runtime/real-tier-workspace-owner.ts';
import { pinnedHostOf, type PinnedDockerHost } from '../../../src/foundation/docker-workspace-host.ts';
import { callPinnedHost } from '../../../src/foundation/docker-spawn.ts';
import { observeContainer } from '../../../src/foundation/docker-container-observation.ts';
import { VOLUME_OP_OPTIONS } from '../../../src/foundation/docker-controller-argv.ts';
import type { StructuredSpawn } from '../../../src/foundation/docker-controller.ts';
import { withWorkingCopyRecord, workingCopyRoot } from '../../../src/runtime/real-tier-working-copy.ts';
import type { WorkingCopyRecord } from '../../../src/runtime/real-tier-working-copy.ts';
import type { SeededTaskIds } from '../../../src/runtime/real-tier-task-seed.ts';
import type { RealTierAssembly } from '../../../src/runtime/real-tier-assembly.ts';

export interface PreservationEvidence {
  readonly schema: 'uc03-terminal-preservation/1';
  readonly before: PreservationSnapshot;
  readonly after: PreservationSnapshot;
}
type FileFact = Readonly<{ path: string; digest: string }>;
export interface PreservationSnapshot {
  readonly ids: SeededTaskIds;
  readonly repositoryId: string;
  readonly resources: ReturnType<typeof computeWorkspaceVolumeIds>;
  readonly mapping: WorkingCopyRecord;
  readonly owner: Awaited<ReturnType<typeof originalRealTierWorkspaceOwner>>;
  readonly authorityBinding: WorkspaceAuthorityBinding;
  readonly lifecycle: {
    readonly binding: string;
    readonly tier: string;
    readonly raw: string;
    readonly host: Readonly<{ endpoint: string; daemon: string; namespace: string; tier: string; lifetime: string }>;
  };
  readonly anchor: Awaited<ReturnType<RealTierAssembly['controller']['observeContainer']>>;
  readonly files: readonly FileFact[];
  readonly baselineFiles: readonly FileFact[];
  readonly ownerFiles: readonly FileFact[];
  readonly immutableFiles: readonly FileFact[];
}
const object = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const digest = (v: unknown): v is string => typeof v === 'string' && /^sha256:[a-f0-9]{64}$/u.test(v);
const same = (a: unknown, b: unknown): boolean => a !== undefined && b !== undefined && computeCanonicalSha256(a) === computeCanonicalSha256(b);
const keys = (v: Record<string, unknown>, expected: readonly string[]) => same(Object.keys(v).sort(), [...expected].sort());

function files(root: string): FileFact[] {
  workingCopyRoot(root);
  const result: FileFact[] = [];
  const walk = (relative: string): void => {
    for (const entry of readdirSync(join(root, relative), { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const path = relative ? `${relative}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        workingCopyRoot(join(root, path));
        walk(path);
      } else if (entry.isFile() && !entry.isSymbolicLink()) {
        const stat = lstatSync(join(root, path));
        if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 16 * 1024 * 1024) throw new Error('PRESERVATION_FILE_UNAVAILABLE');
        result.push({
          path,
          digest: `sha256:${createHash('sha256')
            .update(readFileSync(join(root, path)))
            .digest('hex')}`,
        });
      } else throw new Error('PRESERVATION_LINK_OR_SPECIAL_FILE');
      if (result.length > 100000) throw new Error('PRESERVATION_INVENTORY_LIMIT');
    }
  };
  walk('');
  return result.sort((a, b) => a.path.localeCompare(b.path));
}
/**
 * The anchor is read on the host the workspace was issued on. The controller's own client is the ambient one: on a provisioned
 * store it would reach the outer daemon, which knows no workspace container, so its observation could never describe the anchor.
 */
const issuedSpawn =
  (host: PinnedDockerHost): StructuredSpawn =>
  async (_command, args, options) => {
    const result = await callPinnedHost(host, args, options);
    if (result === null) throw new Error('PRESERVATION_HOST_UNAVAILABLE');
    return result;
  };
/** Captures the selected original actor, exact W1 roots, complete file inventories and B journal.
 * Anchor inspect is read-only. No volume helper, lease, A operation or successor is issued.
 */
export async function measurePreservation(assembly: RealTierAssembly, ids: SeededTaskIds): Promise<PreservationSnapshot> {
  if (assembly.controller.getUncertainWorkspaces().includes(ids.workspaceId)) throw new Error('PRESERVATION_UNCERTAIN');
  const mapping = await withWorkingCopyRecord(assembly.owners.store, ids.taskId, async value => {
    if (!value || !same(value.ids, ids)) throw new Error('PRESERVATION_MAPPING_MISSING');
    for (const root of [value.copy, value.copyParent, value.baseline, value.retainedParent]) if (!same(workingCopyRoot(root.path), root)) throw new Error('PRESERVATION_ROOT_DRIFT');
    return structuredClone(value);
  });
  const owner = await originalRealTierWorkspaceOwner(assembly, ids);
  const host = await assembly.workspaceHost(assembly.owners.store);
  if ('status' in host) throw new Error('PRESERVATION_HOST_UNAVAILABLE');
  const pinned = pinnedHostOf(host);
  if (!pinned) throw new Error('PRESERVATION_HOST_UNAVAILABLE');
  const binding = await realTierWorkspaceBinding(assembly, ids, pinned);
  const storage = new StatePortStore(assembly.owners.store, ids.taskId);
  const raw = await storage.readText(storage.statePath(ids.taskId, 'docker-lifecycle.json'));
  const resources = computeWorkspaceVolumeIds(ids.taskId, ids.workspaceId);
  const observed = await storage.locked(ids.taskId, async () => readWorkspaceObservation(assembly.owners.store, binding, storage));
  if (observed.head.pending !== null) throw new Error('PRESERVATION_OPERATION_PENDING');
  const hostFacts = { endpoint: pinned.endpoint, daemon: pinned.daemonIdentity, namespace: pinned.namespace, tier: pinned.tier, lifetime: pinned.lifetime };
  const bound = computeCanonicalSha256({ protocol: LIFECYCLE_PROTOCOL, store: owner.store.path, binding, host: hostFacts });
  // Decode against independently measured selected-host/W1 identity, never a submitted journal binding.
  const journal = raw === null ? null : openLifecycleJournal(raw, bound, host.tier, { repo: resources.repoVolumeId, scratch: resources.scratchVolumeId, workspaceId: ids.workspaceId });
  if (!journal || !lifecycleSettled(journal, { repo: resources.repoVolumeId, scratch: resources.scratchVolumeId }) || !journal.anchor) throw new Error('PRESERVATION_LIFECYCLE_UNSETTLED');
  const id = journal.containers[journal.anchor]?.id;
  if (!id || raw === null) throw new Error('PRESERVATION_ANCHOR_MISSING');
  return {
    ids: structuredClone(ids),
    repositoryId: mapping.task.repositoryId,
    resources,
    mapping,
    owner,
    authorityBinding: binding,
    lifecycle: { binding: bound, tier: host.tier, raw, host: hostFacts },
    anchor: await observeContainer(id, issuedSpawn(pinned), VOLUME_OP_OPTIONS),
    files: files(mapping.copy.path),
    baselineFiles: files(mapping.baseline.path),
    ownerFiles: files(storage.taskDir(ids.taskId)),
    immutableFiles: ['working-copies', 'workspace-owners'].map(directory => {
      const path = `${directory}/${computeCanonicalSha256(ids.taskId).slice(7)}.json`;
      const absolute = join(assembly.owners.store.baseDir, path);
      const stat = lstatSync(absolute);
      if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1 || stat.size > 65536) throw new Error('PRESERVATION_IMMUTABLE_FILE_UNAVAILABLE');
      return { path, digest: `sha256:${createHash('sha256').update(readFileSync(absolute)).digest('hex')}` };
    }),
  };
}

function inventory(v: unknown): boolean {
  if (!Array.isArray(v) || v.length === 0 || v.length > 100000) return false;
  const paths = new Set<string>();
  return v.every(
    row =>
      object(row) &&
      keys(row, ['path', 'digest']) &&
      typeof row.path === 'string' &&
      row.path.length > 0 &&
      !row.path.startsWith('/') &&
      !row.path.includes('\\') &&
      row.path.split('/').every(p => p !== '' && p !== '.' && p !== '..') &&
      !paths.has(row.path) &&
      !!paths.add(row.path) &&
      digest(row.digest),
  );
}
/** Fixed additive schema: retained labels, absent facts, duplicate resources and drift never pass.
 * This validates collector evidence, not a signature or execution/recovery authority.
 */
export function validPreservation(value: unknown, expected: Readonly<{ taskId: string; runId: string; workspaceId: string; repositoryId?: string }>): value is PreservationEvidence {
  if (
    !safeDataV02(value) ||
    !object(value) ||
    !keys(value, ['schema', 'before', 'after']) ||
    value.schema !== 'uc03-terminal-preservation/1' ||
    !same(value.before, value.after) ||
    !object(value.before)
  )
    return false;
  const s = value.before;
  if (
    !keys(s, ['ids', 'repositoryId', 'resources', 'mapping', 'owner', 'authorityBinding', 'lifecycle', 'anchor', 'files', 'baselineFiles', 'ownerFiles', 'immutableFiles']) ||
    !object(s.ids) ||
    !keys(s.ids, ['taskId', 'runId', 'workspaceId']) ||
    !Object.entries(expected).every(([k, v]) => (k === 'repositoryId' ? s.repositoryId === v : s.ids && Reflect.get(s.ids as object, k) === v))
  )
    return false;
  if (!Object.values(s.ids).every(v => typeof v === 'string' && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,126}$/u.test(v) && !v.includes('..')) || typeof s.repositoryId !== 'string') return false;
  const resources = computeWorkspaceVolumeIds(expected.taskId, expected.workspaceId);
  if (!same(s.resources, resources) || !object(s.mapping) || !object(s.owner) || !object(s.lifecycle) || !object(s.anchor)) return false;
  const m = s.mapping,
    o = s.owner,
    l = s.lifecycle,
    a = s.anchor;
  const task = validateBugTask(m.task);
  if (
    !task.ok ||
    !keys(m, ['schemaVersion', 'bindingDigest', 'binding', 'sourceTaskDigest', 'sourceRevision', 'task', 'taskDigest', 'ids', 'copy', 'copyParent', 'baseline', 'retainedParent']) ||
    !object(m.binding) ||
    !digest(m.sourceTaskDigest) ||
    !digest(m.sourceRevision) ||
    !keys(o, ['schemaVersion', 'store', 'ids', 'repositoryId', 'preparation', 'profile', 'hostRevision', 'image', 'volumes', 'executor']) ||
    !executorOwner(o.executor) ||
    !digest(o.profile) ||
    typeof o.hostRevision !== 'string' ||
    !/^[a-f0-9]{40}$/u.test(o.hostRevision) ||
    !object(o.image) ||
    !keys(o.image, ['label', 'imageId', 'base', 'platform', 'user']) ||
    !Object.values(o.image).every(v => typeof v === 'string' && v.length > 0) ||
    !object(o.store) ||
    !keys(o.store, ['path', 'device', 'inode', 'birth']) ||
    typeof o.store.path !== 'string' ||
    !isAbsolute(o.store.path) ||
    !['device', 'inode', 'birth'].every(k => typeof (o.store as Record<string, unknown>)[k] === 'number')
  )
    return false;
  if (
    !same(m.ids, s.ids) ||
    !object(m.task) ||
    m.task.taskId !== expected.taskId ||
    m.task.repositoryId !== s.repositoryId ||
    m.taskDigest !== computeCanonicalSha256(m.task) ||
    m.bindingDigest !== computeCanonicalSha256(m.binding) ||
    m.schemaVersion !== 1
  )
    return false;
  if (!same(o.ids, s.ids) || o.repositoryId !== s.repositoryId || !same(o.volumes, resources) || o.preparation !== computeCanonicalSha256(m) || o.schemaVersion !== 1) return false;
  for (const key of ['copy', 'copyParent', 'baseline', 'retainedParent']) {
    const root = m[key];
    if (
      !object(root) ||
      !keys(root, ['path', 'device', 'inode', 'birth']) ||
      typeof root.path !== 'string' ||
      !isAbsolute(root.path) ||
      !['device', 'inode', 'birth'].every(k => typeof root[k] === 'number' && Number.isFinite(root[k]))
    )
      return false;
  }
  if (
    !validBinding(s.authorityBinding) ||
    !object(s.authorityBinding) ||
    s.authorityBinding.criteria !== computeCanonicalSha256(task.value.acceptanceCriteria) ||
    s.authorityBinding.check !== computeCheckSetDigest(task.value.requiredChecks) ||
    s.authorityBinding.config !== computeCanonicalSha256({ configId: task.value.configId, configVersion: task.value.configVersion }) ||
    s.authorityBinding.limits !== computeCanonicalSha256({ execution: task.value.limits, budget: task.value.budgetLimits }) ||
    !same(s.authorityBinding.resources, resources) ||
    s.authorityBinding.w1 !== computeCanonicalSha256(m) ||
    !same(Object.fromEntries(['taskId', 'runId', 'workspaceId'].map(k => [k, s.authorityBinding && Reflect.get(s.authorityBinding as object, k)])), s.ids) ||
    s.authorityBinding.repositoryId !== s.repositoryId ||
    s.authorityBinding.workingRoot !== (m.copy as Record<string, unknown>).path ||
    s.authorityBinding.profile !== o.profile ||
    s.authorityBinding.image !== computeCanonicalSha256(o.image) ||
    !object(l.host) ||
    !keys(l.host, ['endpoint', 'daemon', 'namespace', 'tier', 'lifetime']) ||
    !Object.values(l.host).every(v => typeof v === 'string' && v.length > 0) ||
    !object(s.authorityBinding.daemon) ||
    l.host.endpoint !== s.authorityBinding.daemon.endpoint ||
    l.host.daemon !== s.authorityBinding.daemon.identity ||
    l.host.tier !== l.tier ||
    l.binding !== computeCanonicalSha256({ protocol: LIFECYCLE_PROTOCOL, store: object(o.store) ? o.store.path : null, binding: s.authorityBinding, host: l.host })
  )
    return false;
  if (!digest(l.binding) || !['controlled', 'isolated'].includes(String(l.tier)) || typeof l.raw !== 'string' || !keys(l, ['binding', 'tier', 'raw', 'host'])) return false;
  const journal = openLifecycleJournal(l.raw, l.binding, String(l.tier), { repo: resources.repoVolumeId, scratch: resources.scratchVolumeId, workspaceId: expected.workspaceId });
  if (
    !journal ||
    !lifecycleSettled(journal, { repo: resources.repoVolumeId, scratch: resources.scratchVolumeId }) ||
    !journal.anchor ||
    a.outcome !== 'observed' ||
    a.containerId !== journal.containers[journal.anchor]?.id ||
    !object(o.image) ||
    a.imageId !== o.image.imageId ||
    !keys(a, ['outcome', 'containerId', 'imageId', 'state', 'mounts']) ||
    !object(a.state) ||
    !keys(a.state, ['status', 'running', 'paused', 'restarting', 'oomKilled', 'dead']) ||
    a.state.status !== 'created' ||
    a.state.running !== false ||
    a.state.paused !== false ||
    a.state.restarting !== false ||
    a.state.dead !== false ||
    a.state.oomKilled !== false ||
    !Array.isArray(a.mounts)
  )
    return false;
  if (
    !same(a.mounts, [
      { type: 'volume', volumeName: resources.repoVolumeId, destination: '/workspace/repo', readWrite: false },
      { type: 'volume', volumeName: resources.scratchVolumeId, destination: '/workspace/scratch', readWrite: false },
    ])
  )
    return false;
  if (!object(m.binding['profile']) || m.binding['revision'] !== o.hostRevision) return false;
  if (!inventory(s.files) || !inventory(s.baselineFiles) || !inventory(s.ownerFiles) || !inventory(s.immutableFiles)) return false;
  const immutable = s.immutableFiles as FileFact[];
  if (immutable.length !== 2 || !['working-copies', 'workspace-owners'].every(directory => immutable.some(row => row.path === `${directory}/${computeCanonicalSha256(expected.taskId).slice(7)}.json`)))
    return false;
  const baseline = s.baselineFiles as FileFact[];
  const ownerFiles = s.ownerFiles as FileFact[];
  if (
    computeCanonicalSha256(
      baseline
        .map(row => `${row.path}\0${row.digest}\n`)
        .sort()
        .join(''),
    ) !== task.value.initialRevisionDigest
  )
    return false;
  if (!['v02/task.json', 'v02/control.json', 'v02/docker-lifecycle.json', 'v02/workspace-authority.json'].every(path => ownerFiles.some(row => row.path === path))) return false;
  const lifecycleDigest = `sha256:${createHash('sha256').update(l.raw).digest('hex')}`;
  if (!ownerFiles.some(row => row.path === 'v02/docker-lifecycle.json' && row.digest === lifecycleDigest)) return false;
  return true;
}

export async function disposeWithPreservation(assembly: RealTierAssembly, ids: SeededTaskIds): Promise<Readonly<{ disposition: 'retained'; preservation: PreservationEvidence }>> {
  const before = await measurePreservation(assembly, ids);
  const result = await assembly.workspaceManager.disposeWorkspace(ids.taskId, ids.workspaceId);
  const after = await measurePreservation(assembly, ids);
  const preservation = { schema: 'uc03-terminal-preservation/1' as const, before, after };
  if (result.disposition !== 'retained' || !validPreservation(preservation, ids)) throw new Error('PRESERVATION_UNVERIFIED');
  return { disposition: 'retained', preservation };
}
