/** Bind/resume the real tier's canonical volume and mirror settled host patches under its writer lease. */
import { computeCanonicalSha256, computeCheckSetDigest, isProtectedPath } from '../contracts/foundation/uc03.ts';
import type { BugTask } from '../contracts/foundation/uc03.ts';
import { existsSync } from 'node:fs';
import { join, posix } from 'node:path';
import { requireRealTierWorkspaceOwner } from './real-tier-workspace-owner.ts';
import { extractCheckTestSelectors } from '../uc03/selectors.ts';
import { computeWorkspaceVolumeIds, containsProtectedContent } from '../foundation/docker-workspace-policy.ts';
import { createDockerOwnedLifecycle, isDockerOwnedLifecycle } from '../foundation/docker-owned-lifecycle.ts';
import type { WorkspaceFilesystemPort } from '../foundation/host-filesystem-port.ts';
import { initializeWorkspaceAuthority, type WorkspaceAuthorityBinding } from '../persistence/adapters/workspace-operation-authority.ts';
import { isSafeStorageId } from '../persistence/store.ts';
import { dockerProfileOf, pinnedRealTierHost, type RealTierAssembly } from './real-tier-assembly.ts';
import { withWorkingCopyRecord } from './real-tier-working-copy.ts';
import type { SeededTaskIds } from './real-tier-task-seed.ts';
import type { QuestionRepositoryOperationControl } from '../foundation/repository-types.ts';

const MAX_ENTRIES = 100_000;
const MAX_BYTES = 4 * 1024 * 1024;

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
  const workspace = assembly.workspaceManager.getWorkspace(ids.workspaceId);
  if (!workspace || workspace.taskId !== ids.taskId) throw new Error('MIRROR_WORKSPACE_MISSING');
  const control = controlOf(assembly);
  const { files, admittedRevision } = await measureRealTierAdmittedTree(filesystem, revision, maxFileBytes, requiredChecks, control);
  await assembly.workspaceManager.within(ids.workspaceId, 'mirror', undefined, async operation => {
    const measured = await assembly.controller.mirrorRepository(workspace.repoVolumeId, files, operation);
    if (measured !== admittedRevision || (await hostRevision(filesystem, control)) !== revision) throw new Error('MIRROR_REVISION_MISMATCH');
    assembly.workspaceManager.setCanonicalRevision(ids.workspaceId, revision, operation);
  });
}

const initializing = new WeakMap<RealTierAssembly['workspaceManager'], Map<string, Promise<void>>>();

/** Rebinds resume without filling twice; failed initial fills release their entire allocation. Returns true only when this call initialized the workspace. */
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
  const host = pinnedRealTierHost(assembly);
  if (!assembly.controller.hasWorkspaceLifecycle(ids.workspaceId) && !host) {
    if (isSafeStorageId(ids.taskId)) {
      const ownerPath = join(assembly.owners.store.baseDir, 'workspace-owners', `${computeCanonicalSha256(ids.taskId).slice(7)}.json`);
      if (existsSync(ownerPath)) await requireRealTierWorkspaceOwner(assembly, ids, false);
    }
    throw new Error('WORKSPACE_AUTHORITY_REQUIRED: trusted docker host is required');
  }
  await requireRealTierWorkspaceOwner(assembly, ids, true);
  const manager = assembly.workspaceManager;
  const fills = initializing.get(manager) ?? new Map<string, Promise<void>>();
  initializing.set(manager, fills);
  const pending = fills.get(ids.workspaceId);
  if (pending) await pending;
  const existing = assembly.workspaceManager.getWorkspace(ids.workspaceId);
  if (existing) {
    if (existing.taskId !== ids.taskId) throw new Error('MIRROR_WORKSPACE_MISMATCH');
    await assembly.workspaceManager.resumeWorkspace({ workspace: existing, profile, expectedRevisionDigest: revision });
    if ((await hostRevision(filesystem, controlOf(assembly))) !== revision) throw new Error('MIRROR_REVISION_MISMATCH');
    return false;
  }
  const initialize = async (): Promise<void> => {
    try {
      if (!assembly.controller.hasWorkspaceLifecycle(ids.workspaceId)) {
        if (!host) throw new Error('WORKSPACE_AUTHORITY_REQUIRED: trusted docker host is required');
        const record = await withWorkingCopyRecord(assembly.owners.store, ids.taskId, async current => current);
        if (!record) throw new Error('WORKSPACE_AUTHORITY_REQUIRED: working copy record is required');
        const task = record.task;
        const binding: WorkspaceAuthorityBinding = {
          ...ids,
          repositoryId: task.repositoryId,
          workingRoot: record.copy.path,
          w1: computeCanonicalSha256(record),
          criteria: computeCanonicalSha256(task.acceptanceCriteria),
          check: computeCheckSetDigest(task.requiredChecks),
          config: computeCanonicalSha256({ configId: task.configId, configVersion: task.configVersion }),
          limits: computeCanonicalSha256({ execution: task.limits, budget: task.budgetLimits }),
          profile: computeCanonicalSha256(assembly.profile),
          image: computeCanonicalSha256(assembly.profile.image),
          platform: assembly.profile.image.platform,
          daemon: { endpoint: host.pinned.endpoint, identity: host.pinned.daemonIdentity },
          resources: computeWorkspaceVolumeIds(ids.taskId, ids.workspaceId),
        };
        const initialized = await initializeWorkspaceAuthority(assembly.owners.store, binding);
        if (initialized.status !== 'committed') throw new Error(`WORKSPACE_AUTHORITY_REQUIRED: authority initialization refused (${initialized.reason})`);
        const lifecycle = await createDockerOwnedLifecycle({
          store: assembly.owners.store,
          binding,
          recipient: initialized.handle,
          host: host.trusted,
          profile,
        });
        if (!isDockerOwnedLifecycle(lifecycle)) throw new Error(`WORKSPACE_AUTHORITY_REQUIRED: lifecycle refused (${lifecycle.reason})`);
        assembly.controller.installWorkspaceLifecycle(lifecycle);
      }
      await assembly.workspaceManager.createWorkspace({ ...ids, profile, initialRevisionDigest: revision });
      await mirrorRealTierWorkspace(assembly, ids, filesystem, revision, maxFileBytes, requiredChecks);
    } catch (error) {
      await assembly.workspaceManager.releaseWorkspace(ids.taskId, ids.workspaceId).catch(() => undefined);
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
}
