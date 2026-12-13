import { replayDockerLifecycleTerminal } from '../foundation/docker-workspace-activity.ts';
/** Bind/resume the real tier's canonical volume and mirror settled host patches under its writer lease. */
import { computeCanonicalSha256, isProtectedPath } from '../contracts/foundation/uc03.ts';
import type { BugTask, PolicyAuthorityRefV02 } from '../contracts/foundation/uc03.ts';
import { posix } from 'node:path';
import { requireRealTierWorkspaceOwner, installRealTierWorkspaceAuthority } from './real-tier-workspace-owner.ts';
import { extractCheckTestSelectors } from '../uc03/selectors.ts';
import { containsProtectedContent } from '../foundation/docker-workspace-policy.ts';
import { WorkspaceFilesystemPort } from '../foundation/host-filesystem-port.ts';
import { dockerProfileOf, type RealTierAssembly } from './real-tier-assembly.ts';
import type { SeededTaskIds } from './real-tier-task-seed.ts';
import type { QuestionRepositoryOperationControl } from '../foundation/repository-types.ts';
import { realTierWorkspaceBinding, attachableRealTierWorkspaceOwner, installRestoredRealTierWorkspaceAuthority } from './real-tier-workspace-owner.ts';
import { pinnedHostOf } from '../foundation/docker-workspace-host.ts';
import { StatePortStore } from '../persistence/adapters/state-port-v02-storage.ts';
import { withRecoveryBinding, readLockedRecoveryEligibility } from '../persistence/adapters/workspace-recovery-eligibility.ts';
import { createDockerOwnedLifecycle, isDockerOwnedLifecycle } from '../foundation/docker-owned-lifecycle.ts';
import { observeHeldDockerWorkspace } from '../foundation/docker-workspace-recovery.ts';
import {
  readWorkspaceAuthority,
  freezeWorkspaceAuthority,
  readWorkspaceRecoveryEligibility,
  issueEligibleWorkspaceSuccessor,
  beginWorkspaceRecoveryObservation,
  activateEligibleWorkspaceRecipient,
} from '../persistence/adapters/workspace-operation-authority.ts';

const MAX_ENTRIES = 100_000;
const MAX_BYTES = 4 * 1024 * 1024;

/** Fresh-process restoration only: no allocation, fill, mirror, seed or reconstructed recipient. */
const attachments = new WeakMap<RealTierAssembly, Map<string, { ids: string; pending: Promise<void> }>>();
export function attachRealTierWorkspace(assembly: RealTierAssembly, ids: SeededTaskIds, authority: PolicyAuthorityRefV02): Promise<void> {
  const tasks = attachments.get(assembly) ?? new Map();
  attachments.set(assembly, tasks);
  const existing = tasks.get(ids.taskId);
  if (existing) return existing.ids === computeCanonicalSha256(ids) ? existing.pending : Promise.reject(new Error('WORKSPACE_IDENTITY_MISMATCH'));
  const pending = attachWorkspace(assembly, ids, authority);
  tasks.set(ids.taskId, { ids: computeCanonicalSha256(ids), pending });
  return pending;
}

async function attachWorkspace(assembly: RealTierAssembly, ids: SeededTaskIds, authority: PolicyAuthorityRefV02): Promise<void> {
  const fail = (): never => {
    throw new Error('WORKSPACE_ATTACHMENT_HELD');
  };
  const store = assembly.owners.store;
  const owner = await attachableRealTierWorkspaceOwner(assembly, ids);
  const state = await assembly.owners.components.statePort.loadTask(ids.taskId);
  if (!state || state.runId !== ids.runId || state.workspaceId !== ids.workspaceId) return fail();
  const host = await assembly.workspaceHost(store);
  if ('status' in host) return fail();
  const pinned = pinnedHostOf(host);
  const profile = dockerProfileOf(assembly.profile);
  if (!pinned || 'status' in profile) return fail();
  const binding = await realTierWorkspaceBinding(assembly, ids, pinned);
  const filesystem = new WorkspaceFilesystemPort({ root: binding.workingRoot });
  let current = await readWorkspaceAuthority(store, binding);
  if (current.status !== 'observed') return fail();
  if (current.view.mode === 'attached-held') return fail();
  if (current.view.pending) {
    if (current.view.tail !== 'operation-terminal') return fail();
    const replay = await replayDockerLifecycleTerminal({ store, binding, host, operation: current.view.pending });
    if (replay.status !== 'replayed') return fail();
    current = await readWorkspaceAuthority(store, binding);
    if (current.status !== 'observed' || current.view.pending) return fail();
  }
  const policy = { policyId: authority.policyId, policyVersion: authority.policyVersion, configId: authority.configId, configVersion: authority.configVersion };
  const reader = assembly.owners.workspaceRecoveryReader(binding, owner, policy, authority);
  // Refuse incomplete canonical facts before freezing A; issuance still repeats eligibility under its lock.
  const preflight = await withRecoveryBinding(reader, facts => new StatePortStore(facts.store, facts.binding.taskId).locked(facts.binding.taskId, () => readLockedRecoveryEligibility(facts)));
  if (!preflight) return fail();
  const frozen = await freezeWorkspaceAuthority(store, binding);
  if (frozen.status !== 'committed' && frozen.status !== 'replayed') return fail();
  const eligible = await readWorkspaceRecoveryEligibility(reader);
  if (eligible.status !== 'observed' || computeCanonicalSha256(await assembly.owners.components.statePort.loadTask(ids.taskId)) !== computeCanonicalSha256(state)) return fail();
  if ((await pinned.verify()) !== null) return fail();
  const issued = await issueEligibleWorkspaceSuccessor(reader, {
    expectedGeneration: eligible.generation,
    expectedHeadChecksum: eligible.headChecksum,
    expectedEligibilityDigest: eligible.eligibilityDigest,
    evidenceDigest: computeCanonicalSha256({ binding, state }),
  });
  if (issued.status !== 'committed') return fail(); // A replay never returns a replacement handle.
  const options = { store, binding, host, profile, recipient: issued.handle };
  // Repeat complete measurement immediately before activation; A freezes ordinary writers throughout.
  for (let pass = 0; pass < 2; pass++) {
    const begun = await beginWorkspaceRecoveryObservation(issued.handle);
    if (begun.status !== 'committed') return fail();
    const observed = await observeHeldDockerWorkspace({ ...options, observation: begun.observation });
    if (
      observed.status !== 'observed' ||
      observed.snapshot.canonicalRevisionDigest !== state.repositoryRevisionDigest ||
      (await hostRevision(filesystem, controlOf(assembly))) !== state.repositoryRevisionDigest
    )
      return fail();
  }
  const lifecycle = await createDockerOwnedLifecycle(options);
  if (!isDockerOwnedLifecycle(lifecycle) || (await pinned.verify()) !== null) return fail();
  const activated = await activateEligibleWorkspaceRecipient(issued.handle, eligible.eligibilityDigest);
  if (activated.status !== 'committed') return fail();
  try {
    await installRestoredRealTierWorkspaceAuthority(assembly, ids, binding, issued.handle, lifecycle);
    await assembly.workspaceManager.resumeWorkspace({
      workspace: {
        taskId: ids.taskId,
        workspaceId: ids.workspaceId,
        containerImageDigest: profile.imageDigest,
        ...binding.resources,
        repoVolumeId: owner.volumes.repoVolumeId,
        scratchVolumeId: owner.volumes.scratchVolumeId,
        expectedRepoState: state.repositoryRevisionDigest,
      },
      profile,
      expectedRevisionDigest: state.repositoryRevisionDigest,
    });
  } catch (error) {
    lifecycle.hold('attachment-unverified');
    await freezeWorkspaceAuthority(store, binding);
    throw error;
  }
}

/** Safe mirror refusal; carries the required path, never its protected bytes. */
export class RequiredFileProtectedContentError extends Error {
  readonly reasonCode = 'REQUIRED_FILE_CONTAINS_PROTECTED_CONTENT';
  readonly path: string;

  constructor(path: string) {
    super(`REQUIRED_FILE_CONTAINS_PROTECTED_CONTENT: ${path}`);
    this.name = 'RequiredFileProtectedContentError';
    this.path = path;
  }
}

function controlOf(assembly: RealTierAssembly): QuestionRepositoryOperationControl {
  return { signal: new AbortController().signal, deadlineEpochMs: Date.now() + assembly.profile.limits.commandTimeoutMs };
}

function hostRevision(filesystem: WorkspaceFilesystemPort, control: QuestionRepositoryOperationControl): Promise<string> {
  return filesystem.getCurrentRevisionDigestBounded({ maxEntries: MAX_ENTRIES, maxFiles: MAX_ENTRIES, maxBytes: 2 * MAX_BYTES }, control);
}

function protectedEntry(path: string): boolean {
  let prefix = '';
  return path.split('/').some(segment => {
    prefix = prefix ? `${prefix}/${segment}` : segment;
    return segment.toLowerCase() === '.ssh' || isProtectedPath(prefix);
  });
}

/** Measures the source pin and its byte-identical admitted projection before task identity issuance. */
export async function measureRealTierAdmittedTree(
  filesystem: WorkspaceFilesystemPort,
  revision: string,
  maxFileBytes: number,
  requiredChecks: BugTask['requiredChecks'],
  control: QuestionRepositoryOperationControl,
): Promise<Readonly<{ sourceRevision: string; admittedRevision: string; files: Readonly<Record<string, Uint8Array>> }>> {
  // Validate the original source pin before applying required-file or omission policy.
  if ((await hostRevision(filesystem, control)) !== revision) throw new Error('MIRROR_REVISION_MISMATCH');
  // Pin source and admitted inventory from the same bounded byte reads.
  const files: Record<string, Uint8Array> = Object.create(null);
  const permitted: string[] = [];
  const required = requiredChecks.flatMap(check => {
    const directory = posix.normalize(check.workingDirectory ?? '/workspace/repo');
    if (directory !== '/workspace/repo' && !directory.startsWith('/workspace/repo/')) return [];
    const relative = posix.relative('/workspace/repo', directory);
    return extractCheckTestSelectors(check).map(selector => ({ ...selector, filePath: posix.join(relative, selector.filePath) }));
  });
  let total = 0;
  const sourceRevision = await filesystem.getCurrentRevisionDigestBounded({ maxEntries: MAX_ENTRIES, maxFiles: MAX_ENTRIES, maxBytes: 2 * MAX_BYTES }, control, (path, bytes, digest) => {
    total += Buffer.byteLength(path) + bytes.byteLength;
    if (bytes.byteLength > maxFileBytes || total > MAX_BYTES) throw new Error('MIRROR_PAYLOAD_TOO_LARGE');
    if (containsProtectedContent(bytes.toString('utf8'))) {
      if (required.some(selector => selector.filePath === path || (selector.isDirectory && path.startsWith(`${selector.filePath}/`)))) throw new RequiredFileProtectedContentError(path);
      return;
    }
    if (protectedEntry(path)) return;
    files[path] = bytes;
    permitted.push(`${path}\0${digest}\n`);
  });
  if (sourceRevision !== revision || (await hostRevision(filesystem, control)) !== revision) throw new Error('MIRROR_REVISION_MISMATCH');
  return { sourceRevision, admittedRevision: computeCanonicalSha256(permitted.sort().join('')), files };
}

/** Refuses protected required check files before mirroring; other protected files are excluded. Failures retain the caller's patch writer lease and never advance the manager. */
export async function mirrorRealTierWorkspace(
  assembly: RealTierAssembly,
  ids: SeededTaskIds,
  filesystem: WorkspaceFilesystemPort,
  revision: string,
  maxFileBytes: number,
  requiredChecks: BugTask['requiredChecks'] = [],
): Promise<void> {
  await requireRealTierWorkspaceOwner(assembly, ids);
  return assembly.workspaceManager.within(ids.workspaceId, 'workspace-mirror', undefined, async () => {
    await requireRealTierWorkspaceOwner(assembly, ids);
    const workspace = assembly.workspaceManager.getWorkspace(ids.workspaceId);
    if (!workspace || workspace.taskId !== ids.taskId) throw new Error('MIRROR_WORKSPACE_MISSING');
    const control = controlOf(assembly);
    const { files, admittedRevision } = await measureRealTierAdmittedTree(filesystem, revision, maxFileBytes, requiredChecks, control);
    const measured = await assembly.controller.mirrorRepository(workspace.repoVolumeId, files);
    // The Docker mirror has its own bounds and may use the whole command window; the recheck gets a fresh filesystem deadline.
    if (measured !== admittedRevision || (await hostRevision(filesystem, controlOf(assembly))) !== revision) throw new Error('MIRROR_REVISION_MISMATCH');
    assembly.workspaceManager.setCanonicalRevision(ids.workspaceId, revision);
  });
}

const initializing = new WeakMap<RealTierAssembly['workspaceManager'], Map<string, Promise<void>>>();

/** Initial fill and metadata share one operation; failed fills remain held instead of being refilled. */
export async function bindRealTierWorkspace(
  assembly: RealTierAssembly,
  ids: SeededTaskIds,
  filesystem: WorkspaceFilesystemPort,
  revision: string,
  maxFileBytes: number,
  requiredChecks: BugTask['requiredChecks'] = [],
): Promise<boolean> {
  const profile = dockerProfileOf(assembly.profile);
  if ('status' in profile) throw new Error('MIRROR_PROFILE_INVALID');
  await requireRealTierWorkspaceOwner(assembly, ids, true);
  const lifecycle = await installRealTierWorkspaceAuthority(assembly, ids);
  const manager = assembly.workspaceManager;
  const fills = initializing.get(manager) ?? new Map<string, Promise<void>>();
  initializing.set(manager, fills);
  const pending = fills.get(ids.workspaceId);
  if (pending) await pending;
  return manager.within(ids.workspaceId, 'workspace-bind', undefined, async () => {
    const existing = assembly.workspaceManager.getWorkspace(ids.workspaceId);
    if (existing) {
      if (existing.taskId !== ids.taskId) throw new Error('MIRROR_WORKSPACE_MISMATCH');
      await assembly.workspaceManager.resumeWorkspace({ workspace: existing, profile, expectedRevisionDigest: revision });
      const measured = await assembly.controller.measureRepositoryVolume(existing.repoVolumeId);
      if (measured.canonicalRevisionDigest !== revision || (await hostRevision(filesystem, controlOf(assembly))) !== revision) throw new Error('MIRROR_REVISION_MISMATCH');
      return false;
    }
    const initialize = async (): Promise<void> => {
      try {
        await assembly.workspaceManager.createWorkspace({ ...ids, profile, initialRevisionDigest: revision });
        await mirrorRealTierWorkspace(assembly, ids, filesystem, revision, maxFileBytes, requiredChecks);
      } catch (error) {
        lifecycle.hold('initial-fill-unverified');
        // Unverified fill remains held with its original volumes and evidence.
        throw error;
      }
    };
    const fill = initialize();
    fills.set(ids.workspaceId, fill);
    try {
      await fill;
    } finally {
      fills.delete(ids.workspaceId);
    }
    return true;
  });
}
