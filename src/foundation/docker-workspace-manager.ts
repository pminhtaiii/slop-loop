import type { CommandView, TaskWorkspace } from '../contracts/foundation/uc03.ts';
import { validateTaskWorkspace } from '../contracts/foundation/uc03.ts';
import { buildDockerCommandView } from './docker-view-builder.ts';
import type { CommandViewOwnerBindingParams, IssuedCommandView } from './docker-view-builder.ts';
import { StructuredCommandExecutor } from './docker-command-executor.ts';
import { DockerLifecycleController as RealDockerLifecycleController } from './docker-controller.ts';
import { computeWorkspaceVolumeIds, isValidFencingGeneration, SHA256_HEX_REGEX, validateDockerProfile } from './docker-workspace-policy.ts';
import type {
  AdmitCommandViewParams,
  CreateWorkspaceParams,
  DockerEnvironmentPolicy,
  DockerLifecycleController,
  DockerProfile,
  ResumeWorkspaceParams,
  WorkspaceEffectScope,
  WorkspaceLease,
} from './docker-workspace-types.ts';

/**
 * Workspace allocation, leases, metadata and view publication. With the branded real controller everything runs
 * inside one selected workspace operation before any effect or publication; controlled mocks are unchanged.
 */
export class DockerWorkspaceManager {
  private readonly controller: DockerLifecycleController;
  readonly #real: RealDockerLifecycleController | null;
  private readonly workspaces = new Map<string, TaskWorkspace>();
  private readonly canonicalVolumes = new Map<string, { readonly repoVolumeId: string; readonly scratchVolumeId: string }>();
  private readonly canonicalRevisions = new Map<string, string>();
  private readonly activeViews = new Map<string, CommandView>();
  private readonly issuedViewIds = new Map<string, Set<string>>();
  private readonly activeWriterLeases = new Map<string, WorkspaceLease>();
  private readonly activeReaderLeases = new Map<string, Set<WorkspaceLease>>();
  private readonly leaseWaiters = new Map<string, (() => void)[]>();
  private readonly fencingGenerations = new Map<string, number>();

  private wakeNextLeaseWaiter(workspaceId: string): void {
    if (this.activeWriterLeases.has(workspaceId)) return;
    const waiters = this.leaseWaiters.get(workspaceId);
    if (!waiters) return;
    this.leaseWaiters.delete(workspaceId);
    for (const wake of waiters) wake();
  }

  constructor(options: { readonly controller: DockerLifecycleController }) {
    if (!options || typeof options !== 'object' || !options.controller) {
      throw new Error('CONTROLLER_REQUIRED: Injected DockerLifecycleController is required');
    }
    if (options.controller.provenance === 'real' && !RealDockerLifecycleController.isAuthentic(options.controller)) {
      throw new Error('STRUCTURAL_REAL_CONTROLLER_REFUSED: a real controller must be the enforcing DockerLifecycleController');
    }
    this.controller = options.controller;
    this.#real = RealDockerLifecycleController.isAuthentic(options.controller) ? options.controller : null;
  }

  /** Runs `fn` inside the supplied or a new workspace operation on real controllers; mocks run it directly. */
  #within<T>(workspaceId: string, kind: string, operation: WorkspaceEffectScope | undefined, fn: (operation?: WorkspaceEffectScope) => Promise<T>): Promise<T> {
    return this.#real ? this.#real.operate(workspaceId, kind, operation, fn) : fn(operation);
  }

  #requireScope(workspaceId: string, operation: WorkspaceEffectScope | undefined): void {
    this.#real?.assertScope(workspaceId, operation);
  }

  getCanonicalRevision(workspaceId: string): string | undefined {
    return this.canonicalRevisions.get(workspaceId);
  }

  getWorkspace(workspaceId: string): TaskWorkspace | undefined {
    return this.workspaces.get(workspaceId);
  }

  getController(): DockerLifecycleController {
    return this.controller;
  }

  getFencingGeneration(workspaceId: string): number {
    return this.fencingGenerations.get(workspaceId) ?? 1;
  }

  setFencingGeneration(workspaceId: string, generation: number, operation?: WorkspaceEffectScope): void {
    this.#requireScope(workspaceId, operation);
    if (!isValidFencingGeneration(generation)) {
      throw new Error('INVALID_FENCING_GENERATION: Fencing generation must be a positive safe integer');
    }
    if (generation < this.getFencingGeneration(workspaceId)) {
      throw new Error('STALE_FENCING_GENERATION: Workspace fencing generation cannot move backwards');
    }
    this.fencingGenerations.set(workspaceId, generation);
  }

  hasActiveWriterLease(workspaceId: string): boolean {
    return this.activeWriterLeases.has(workspaceId);
  }

  hasActiveReaderLease(workspaceId: string): boolean {
    const readers = this.activeReaderLeases.get(workspaceId);
    return readers !== undefined && readers.size > 0;
  }

  async acquireWriteLease(workspaceId: string, expectedRevision?: string, operation?: WorkspaceEffectScope): Promise<WorkspaceLease> {
    const lease = this.#lease(workspaceId, 'write', await this.#awaitLease(workspaceId, expectedRevision, operation, 'write'), self => {
      // Exact entry only: an old release can never clear or wake past a successor's writer.
      if (this.activeWriterLeases.get(workspaceId) !== self) return;
      this.activeWriterLeases.delete(workspaceId);
      this.wakeNextLeaseWaiter(workspaceId);
    });
    this.activeWriterLeases.set(workspaceId, lease);
    return lease;
  }

  async acquireReadLease(workspaceId: string, expectedRevision?: string, operation?: WorkspaceEffectScope): Promise<WorkspaceLease> {
    const lease = this.#lease(workspaceId, 'read', await this.#awaitLease(workspaceId, expectedRevision, operation, 'read'), self => {
      const readers = this.activeReaderLeases.get(workspaceId);
      if (readers?.delete(self) && readers.size === 0) this.wakeNextLeaseWaiter(workspaceId);
    });
    const readers = this.activeReaderLeases.get(workspaceId) ?? new Set<WorkspaceLease>();
    this.activeReaderLeases.set(workspaceId, readers);
    readers.add(lease);
    return lease;
  }

  /** A lease at the current fencing generation whose release runs `onRelease` at most once. */
  #lease(workspaceId: string, kind: 'read' | 'write', canonicalRevision: string, onRelease: (lease: WorkspaceLease) => void): WorkspaceLease {
    const leaseId = `lease-${kind[0]}-${workspaceId}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    let released = false;
    const lease: WorkspaceLease = {
      leaseId,
      workspaceId,
      kind,
      fencingGeneration: this.fencingGenerations.get(workspaceId) ?? 1,
      canonicalRevision,
      release: () => {
        if (released) return;
        released = true;
        onRelease(lease);
      },
    };
    return lease;
  }

  createCommandExecutor(
    profile?: DockerProfile,
    environmentPolicy?:
      | DockerEnvironmentPolicy
      | readonly string[]
      | ReadonlySet<string>
      | {
          readonly environmentPolicy?: DockerEnvironmentPolicy | undefined;
          readonly allowedEnvKeys?: readonly string[] | ReadonlySet<string> | undefined;
        },
  ): StructuredCommandExecutor {
    let resolvedPolicy: DockerEnvironmentPolicy | readonly string[] | ReadonlySet<string> | undefined;
    let resolvedAllowedKeys: readonly string[] | ReadonlySet<string> | undefined;

    if (environmentPolicy !== undefined) {
      if (
        typeof environmentPolicy === 'object' &&
        environmentPolicy !== null &&
        !(environmentPolicy instanceof Set) &&
        !Array.isArray(environmentPolicy) &&
        ('environmentPolicy' in environmentPolicy || 'allowedEnvKeys' in environmentPolicy)
      ) {
        resolvedPolicy = environmentPolicy.environmentPolicy;
        resolvedAllowedKeys = environmentPolicy.allowedEnvKeys;
      } else {
        resolvedPolicy = environmentPolicy as DockerEnvironmentPolicy | readonly string[] | ReadonlySet<string>;
      }
    }

    return new StructuredCommandExecutor({
      manager: this,
      controller: this.controller,
      profile,
      environmentPolicy: resolvedPolicy,
      allowedEnvKeys: resolvedAllowedKeys,
    });
  }

  async createWorkspace(params: CreateWorkspaceParams): Promise<TaskWorkspace> {
    if (!params || typeof params !== 'object') {
      throw new Error('INVALID_WORKSPACE_PARAMS: params must be an object');
    }
    const profileRes = validateDockerProfile(params.profile);
    if (!profileRes.ok) throw new Error(`INVALID_DOCKER_PROFILE: ${profileRes.errors.map(e => e.message).join('; ')}`);

    if (!SHA256_HEX_REGEX.test(params.initialRevisionDigest)) {
      throw new Error('INVALID_REVISION_DIGEST: initialRevisionDigest must be sha256 hex digest');
    }

    const { repoVolumeId, scratchVolumeId } = computeWorkspaceVolumeIds(params.taskId, params.workspaceId);

    const workspace: TaskWorkspace = {
      taskId: params.taskId,
      workspaceId: params.workspaceId,
      containerImageDigest: params.profile.imageDigest,
      repoVolumeId,
      scratchVolumeId,
      expectedRepoState: params.initialRevisionDigest,
    };
    const validWs = validateTaskWorkspace(workspace);
    if (!validWs.ok) throw new Error(`INVALID_TASK_WORKSPACE: ${validWs.errors.map(e => e.message).join('; ')}`);

    if (this.workspaces.has(params.workspaceId)) {
      throw new Error(`WORKSPACE_ALREADY_EXISTS: Workspace '${params.workspaceId}' already exists; use resumeWorkspace`);
    }

    // Allocate only after full validation; real allocation also journals the original-volume anchor before publication.
    await this.#within(params.workspaceId, 'workspace-create', params.operation, async operation => {
      await this.controller.createVolume(repoVolumeId, operation);
      await this.controller.createVolume(scratchVolumeId, operation);
      if (this.#real) await this.#real.createAnchor(params.workspaceId, operation as WorkspaceEffectScope);
    });

    this.workspaces.set(params.workspaceId, workspace);
    this.canonicalVolumes.set(params.workspaceId, { repoVolumeId, scratchVolumeId });
    this.canonicalRevisions.set(params.workspaceId, params.initialRevisionDigest);
    return workspace;
  }

  async resumeWorkspace(params: ResumeWorkspaceParams): Promise<TaskWorkspace> {
    if (!params || typeof params !== 'object') {
      throw new Error('INVALID_WORKSPACE_PARAMS: params must be an object');
    }
    const validWs = validateTaskWorkspace(params.workspace);
    if (!validWs.ok) throw new Error(`INVALID_TASK_WORKSPACE: ${validWs.errors.map(e => e.message).join('; ')}`);
    const profileRes = validateDockerProfile(params.profile);
    if (!profileRes.ok) throw new Error(`INVALID_DOCKER_PROFILE: ${profileRes.errors.map(e => e.message).join('; ')}`);

    if (params.expectedRevisionDigest !== undefined && !SHA256_HEX_REGEX.test(params.expectedRevisionDigest)) {
      throw new Error('INVALID_REVISION_DIGEST: expectedRevisionDigest must be sha256 hex digest');
    }

    if (params.workspace.containerImageDigest !== params.profile.imageDigest) {
      throw new Error(`IMAGE_DIGEST_MISMATCH: ${params.workspace.containerImageDigest} !== ${params.profile.imageDigest}`);
    }

    const expectedVolumeIds = computeWorkspaceVolumeIds(params.workspace.taskId, params.workspace.workspaceId);
    if (params.workspace.repoVolumeId !== expectedVolumeIds.repoVolumeId || params.workspace.scratchVolumeId !== expectedVolumeIds.scratchVolumeId) {
      throw new Error('VOLUME_IDENTITY_MISMATCH: Resumed workspace volume identities do not match canonical deterministic volume identities');
    }

    const recordedWs = this.workspaces.get(params.workspace.workspaceId);
    if (recordedWs && recordedWs.taskId !== params.workspace.taskId) {
      throw new Error(`VOLUME_IDENTITY_MISMATCH: Cross-task workspace identity drift detected: taskId '${params.workspace.taskId}' does not match recorded taskId '${recordedWs.taskId}'`);
    }
    const recorded = this.canonicalVolumes.get(params.workspace.workspaceId);
    if (recorded && (recorded.repoVolumeId !== params.workspace.repoVolumeId || recorded.scratchVolumeId !== params.workspace.scratchVolumeId)) {
      throw new Error('VOLUME_IDENTITY_MISMATCH: Resumed workspace volume identities do not match canonical recorded volumes');
    }
    // Real resumption requires the journalled anchor, which every operation begin revalidates.
    const present = await this.#within(params.workspace.workspaceId, 'workspace-resume', params.operation, async operation => {
      if (this.#real && !(await this.#real.hasJournalledAnchor(params.workspace.workspaceId))) throw new Error('LEGACY_UNJOURNALLED_WORKSPACE: no journalled original-volume anchor');
      return (await this.controller.hasVolume(params.workspace.repoVolumeId, operation)) && (await this.controller.hasVolume(params.workspace.scratchVolumeId, operation));
    });
    if (!present) {
      throw new Error('VOLUME_NOT_FOUND: Workspace volumes missing in lifecycle controller');
    }
    if (params.expectedRevisionDigest !== undefined && params.workspace.expectedRepoState !== params.expectedRevisionDigest) {
      throw new Error('REVISION_MISMATCH: Workspace repo state does not match expected revision');
    }

    const currentRev = this.canonicalRevisions.get(params.workspace.workspaceId);
    if (currentRev && currentRev !== params.workspace.expectedRepoState) this.#invalidate(params.workspace.workspaceId);

    this.workspaces.set(params.workspace.workspaceId, params.workspace);
    this.canonicalVolumes.set(params.workspace.workspaceId, { repoVolumeId: params.workspace.repoVolumeId, scratchVolumeId: params.workspace.scratchVolumeId });
    this.canonicalRevisions.set(params.workspace.workspaceId, params.workspace.expectedRepoState);
    return params.workspace;
  }

  setCanonicalRevision(workspaceId: string, newRevisionDigest: string, operation?: WorkspaceEffectScope): void {
    this.#requireScope(workspaceId, operation);
    this.canonicalRevisions.set(workspaceId, newRevisionDigest);
    const workspace = this.workspaces.get(workspaceId);
    if (workspace) this.workspaces.set(workspaceId, { ...workspace, expectedRepoState: newRevisionDigest });
    this.#invalidate(workspaceId);
  }

  /**
   * Releases failed setup or terminal workspaces, including repo, scratch, and command-view volumes.
   * Real workspaces are anchored: ordinary release refuses before any effect or map change.
   */
  async releaseWorkspace(taskId: string, workspaceId: string): Promise<void> {
    if (this.#real) throw new Error('WORKSPACE_RELEASE_ANCHORED: retained original volumes are released only by the recovery protocol');
    this.#invalidate(workspaceId);
    this.workspaces.delete(workspaceId);
    this.canonicalVolumes.delete(workspaceId);
    this.canonicalRevisions.delete(workspaceId);
    const { repoVolumeId, scratchVolumeId } = computeWorkspaceVolumeIds(taskId, workspaceId);
    const trackedViews = this.issuedViewIds.get(workspaceId);
    const controllerViews = this.controller.getWorkspaceViewVolumes?.(workspaceId) ?? [];
    const volumes = new Set([repoVolumeId, scratchVolumeId, ...(trackedViews ?? []), ...controllerViews]);
    const checkExists = (volume: string) => (this.controller.hasVolumeStrict ? this.controller.hasVolumeStrict(volume) : this.controller.hasVolume(volume));
    const results = await Promise.allSettled(
      [...volumes].map(async volume => {
        if (await checkExists(volume)) await this.controller.removeVolume(volume);
        trackedViews?.delete(volume);
      }),
    );
    if (trackedViews && trackedViews.size === 0) this.issuedViewIds.delete(workspaceId);
    if (results.some(result => result.status === 'rejected')) throw new Error('WORKSPACE_RELEASE_FAILED');
  }

  invalidateViews(workspaceId: string, operation?: WorkspaceEffectScope): void {
    this.#requireScope(workspaceId, operation);
    this.#invalidate(workspaceId);
  }

  #invalidate(workspaceId: string): void {
    this.activeViews.delete(workspaceId);
  }

  /**
   * Scope and revision checks, then waits until the lease kind is free. A woken real waiter must still hold its
   * open operation, and revision drift while waiting refuses; either refusal passes the wake-up on.
   */
  async #awaitLease(workspaceId: string, expectedRevision: string | undefined, operation: WorkspaceEffectScope | undefined, kind: 'read' | 'write'): Promise<string> {
    this.#requireScope(workspaceId, operation);
    const currentRev = this.getCanonicalRevision(workspaceId);
    if (!currentRev) throw new Error(`WORKSPACE_NOT_FOUND: Workspace '${workspaceId}' not found`);
    const drift = (revision: string | undefined, when: string) => {
      if (expectedRevision !== undefined && revision !== expectedRevision) throw new Error(`STALE_REVISION_DRIFT: Revision changed from '${expectedRevision}' to '${revision}' ${when} ${kind} lease`);
    };
    drift(currentRev, 'before acquiring');
    const blocked = () => this.activeWriterLeases.has(workspaceId) || (kind === 'write' && (this.activeReaderLeases.get(workspaceId)?.size ?? 0) > 0);
    while (blocked()) {
      await new Promise<void>(resolve => {
        const waiters = this.leaseWaiters.get(workspaceId) ?? [];
        this.leaseWaiters.set(workspaceId, waiters);
        waiters.push(() => resolve());
      });
      try {
        const revAfterWait = this.getCanonicalRevision(workspaceId);
        this.#requireScope(workspaceId, operation);
        drift(revAfterWait, 'while waiting for');
      } catch (error) {
        // Translate: a refused waiter must not swallow the wake-up meant for the next one.
        this.wakeNextLeaseWaiter(workspaceId);
        throw error;
      }
    }
    return currentRev;
  }

  getActiveCommandView(workspaceId: string): CommandView | null {
    const view = this.activeViews.get(workspaceId);
    if (!view) return null;
    const currentRev = this.canonicalRevisions.get(workspaceId);
    if (currentRev && view.canonicalRevisionDigest !== currentRev) {
      this.activeViews.delete(workspaceId);
      return null;
    }
    return view;
  }

  async admitCommandView(params: AdmitCommandViewParams, operation?: WorkspaceEffectScope): Promise<CommandView> {
    const { view } = await this.admitMeasuredCommandView(params, operation);
    return view;
  }

  /** Snapshot, materialization and publication form one workspace operation. */
  admitMeasuredCommandView(params: CommandViewOwnerBindingParams, operation?: WorkspaceEffectScope): Promise<IssuedCommandView> {
    return this.#within(params?.workspaceId, 'command-view', operation, scope => this.#admit(params, scope));
  }

  #admit(params: CommandViewOwnerBindingParams, operation: WorkspaceEffectScope | undefined): Promise<IssuedCommandView> {
    const real = this.#real;
    const controller: DockerLifecycleController = real
      ? {
          provenance: 'real',
          createVolume: volumeId => real.createVolume(volumeId, operation),
          hasVolume: volumeId => real.hasVolume(volumeId, operation),
          removeVolume: volumeId => real.removeVolume(volumeId, operation),
          getCanonicalSnapshot: workspaceId => real.getCanonicalSnapshot(workspaceId, operation),
          materializeView: view => real.materializeView({ ...view, operation }),
        }
      : this.controller;
    return buildDockerCommandView(params, controller, {
      getWorkspace: workspaceId => this.getWorkspace(workspaceId),
      getCanonicalRevision: workspaceId => this.getCanonicalRevision(workspaceId),
      acquireReadLease: (workspaceId, expectedRevision) => this.acquireReadLease(workspaceId, expectedRevision, operation),
      invalidateViews: workspaceId => this.invalidateViews(workspaceId, operation),
      publishView: (workspaceId, view) => {
        this.#requireScope(workspaceId, operation);
        let views = this.issuedViewIds.get(workspaceId);
        if (!views) {
          views = new Set();
          this.issuedViewIds.set(workspaceId, views);
        }
        views.add(view.viewId);
        this.activeViews.set(workspaceId, view);
      },
    });
  }
}
