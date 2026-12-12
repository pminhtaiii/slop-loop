import { releaseMockWorkspaceVolumes, disposeWorkspacePolicy, type WorkspaceDisposition } from './docker-workspace-disposition.ts';
import { BorrowedLeaseRegistry, createActivityLease, observeManagerActivity, wakeWorkspaceLeaseWaiters, type WorkspaceActivityObservation } from './docker-workspace-activity.ts';
import { ambientWorkspaceOperation, resolveCommandEnvironmentPolicy } from './docker-workspace-types.ts';
import { openScopeLifecycle } from './docker-owned-lifecycle.ts';
import type { CommandView, TaskWorkspace } from '../contracts/foundation/uc03.ts';
import { validateTaskWorkspace } from '../contracts/foundation/uc03.ts';
import { buildDockerCommandView, commandViewController } from './docker-view-builder.ts';
import type { CommandViewOwnerBindingParams, IssuedCommandView } from './docker-view-builder.ts';
import { StructuredCommandExecutor } from './docker-command-executor.ts';
import { DockerLifecycleController as RealDockerLifecycleController } from './docker-controller.ts';
import { computeWorkspaceVolumeIds, isValidFencingGeneration, SHA256_HEX_REGEX, validateDockerProfile } from './docker-workspace-policy.ts';
import type {
  AdmitCommandViewParams,
  CreateWorkspaceParams,
  CommandExecutorEnvironmentPolicy,
  DockerLifecycleController,
  DockerProfile,
  ResumeWorkspaceParams,
  WorkspaceEffectScope,
  WorkspaceLease,
  BorrowedExclusiveLease,
} from './docker-workspace-types.ts';

/** Operation-bound workspaces, leases and views. */
export class DockerWorkspaceManager {
  static isAuthentic(value: unknown): value is DockerWorkspaceManager {
    return typeof value === 'object' && value !== null && #real in value;
  }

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
  readonly #borrowers = new BorrowedLeaseRegistry(this.activeWriterLeases, this.canonicalRevisions, this.fencingGenerations, (workspace, scope) => this.#requireScope(workspace, scope));
  borrowExclusiveLease(lease: WorkspaceLease, digest: string, scope: WorkspaceEffectScope | undefined): BorrowedExclusiveLease {
    return this.#borrowers.issue(lease, digest, scope);
  }
  bindBorrowedAttempt(token: BorrowedExclusiveLease, attemptId: string): void {
    this.#borrowers.bind(token, attemptId);
  }
  validateBorrowedExclusiveLease(token: BorrowedExclusiveLease, workspaceId: string, revision: string, digest: string, scope: WorkspaceEffectScope | undefined, attemptId?: string): WorkspaceLease {
    return this.#borrowers.validate(token, workspaceId, revision, digest, scope, attemptId);
  }
  closeBorrowedExclusiveLease(token: BorrowedExclusiveLease): void {
    this.#borrowers.close(token);
  }

  private wakeNextLeaseWaiter(workspaceId: string): void {
    wakeWorkspaceLeaseWaiters(workspaceId, this.activeWriterLeases, this.leaseWaiters);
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

  within<T>(workspaceId: string, kind: string, operation: WorkspaceEffectScope | undefined, fn: (operation?: WorkspaceEffectScope) => Promise<T>): Promise<T> {
    return this.#real ? this.#real.operate(workspaceId, kind, operation, fn) : fn(operation);
  }

  observeApprovalActivity<T>(workspaceId: string, use: (facts: WorkspaceActivityObservation | null) => T): Promise<T> {
    return observeManagerActivity(workspaceId, { workspaces: this.workspaces, readers: this.activeReaderLeases, writers: this.activeWriterLeases }, this.#real, use);
  }

  #requireScope(workspaceId: string, operation: WorkspaceEffectScope | undefined): void {
    this.#real?.assertScope(workspaceId, operation ?? ambientWorkspaceOperation());
  }

  getCanonicalRevision(workspaceId: string): string | undefined {
    this.#requireScope(workspaceId, undefined);
    return this.canonicalRevisions.get(workspaceId);
  }

  getWorkspace(workspaceId: string): TaskWorkspace | undefined {
    this.#requireScope(workspaceId, undefined);
    const workspace = this.workspaces.get(workspaceId);
    return workspace ? { ...workspace } : undefined;
  }

  getController(): DockerLifecycleController {
    return this.controller;
  }

  getFencingGeneration(workspaceId: string): number {
    this.#requireScope(workspaceId, undefined);
    return this.fencingGenerations.get(workspaceId) ?? 1;
  }

  setFencingGeneration(workspaceId: string, generation: number, operation?: WorkspaceEffectScope): void {
    this.#requireScope(workspaceId, operation);
    if (!isValidFencingGeneration(generation)) {
      throw new Error('INVALID_FENCING_GENERATION: Fencing generation must be a positive safe integer');
    }
    if (generation < (this.fencingGenerations.get(workspaceId) ?? 1)) {
      throw new Error('STALE_FENCING_GENERATION: Workspace fencing generation cannot move backwards');
    }
    this.fencingGenerations.set(workspaceId, generation);
  }

  hasActiveWriterLease(workspaceId: string): boolean {
    this.#requireScope(workspaceId, undefined);
    return this.activeWriterLeases.has(workspaceId);
  }

  hasActiveReaderLease(workspaceId: string): boolean {
    this.#requireScope(workspaceId, undefined);
    const readers = this.activeReaderLeases.get(workspaceId);
    return readers !== undefined && readers.size > 0;
  }

  async acquireWriteLease(workspaceId: string, expectedRevision?: string, operation?: WorkspaceEffectScope): Promise<WorkspaceLease> {
    return this.#awaitLease(workspaceId, expectedRevision, operation, 'write', revision => {
      const lease = this.#lease(workspaceId, 'write', revision, operation ?? ambientWorkspaceOperation(), self => {
        if (this.activeWriterLeases.get(workspaceId) !== self) return;
        this.activeWriterLeases.delete(workspaceId);
        this.wakeNextLeaseWaiter(workspaceId);
      });
      this.activeWriterLeases.set(workspaceId, lease);
      return lease;
    });
  }

  async acquireReadLease(workspaceId: string, expectedRevision?: string, operation?: WorkspaceEffectScope): Promise<WorkspaceLease> {
    return this.#awaitLease(workspaceId, expectedRevision, operation, 'read', revision => {
      const lease = this.#lease(workspaceId, 'read', revision, operation ?? ambientWorkspaceOperation(), self => {
        const readers = this.activeReaderLeases.get(workspaceId);
        if (readers?.delete(self) && readers.size === 0) this.wakeNextLeaseWaiter(workspaceId);
      });
      const readers = this.activeReaderLeases.get(workspaceId) ?? new Set<WorkspaceLease>();
      this.activeReaderLeases.set(workspaceId, readers);
      readers.add(lease);
      return lease;
    });
  }

  #lease(workspaceId: string, kind: 'read' | 'write', canonicalRevision: string, operation: WorkspaceEffectScope | undefined, onRelease: (lease: WorkspaceLease) => void): WorkspaceLease {
    const lifecycle = this.#real ? openScopeLifecycle(operation) : null;
    return createActivityLease(
      { workspaceId, kind, fencingGeneration: this.fencingGenerations.get(workspaceId) ?? 1, canonicalRevision },
      () => (lifecycle ? lifecycle.assertLeaseRelease(operation as WorkspaceEffectScope) : this.#requireScope(workspaceId, operation)),
      () => lifecycle?.retain(operation as WorkspaceEffectScope),
      onRelease,
    );
  }

  createCommandExecutor(profile?: DockerProfile, environmentPolicy?: CommandExecutorEnvironmentPolicy): StructuredCommandExecutor {
    return new StructuredCommandExecutor({
      manager: this,
      controller: this.controller,
      profile,
      ...resolveCommandEnvironmentPolicy(environmentPolicy),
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

    return this.within(params.workspaceId, 'workspace-create', params.operation, async operation => {
      await this.controller.createVolume(repoVolumeId, operation);
      await this.controller.createVolume(scratchVolumeId, operation);
      if (this.#real) await this.#real.createAnchor(params.workspaceId, operation as WorkspaceEffectScope);

      this.workspaces.set(params.workspaceId, workspace);
      this.canonicalVolumes.set(params.workspaceId, { repoVolumeId, scratchVolumeId });
      this.canonicalRevisions.set(params.workspaceId, params.initialRevisionDigest);
      return workspace;
    });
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
    return this.within(params.workspace.workspaceId, 'workspace-resume', params.operation, async operation => {
      if (this.#real && !(await this.#real.hasJournalledAnchor(params.workspace.workspaceId))) throw new Error('LEGACY_UNJOURNALLED_WORKSPACE: no journalled original-volume anchor');
      const present = (await this.controller.hasVolume(params.workspace.repoVolumeId, operation)) && (await this.controller.hasVolume(params.workspace.scratchVolumeId, operation));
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
    });
  }

  setCanonicalRevision(workspaceId: string, newRevisionDigest: string, operation?: WorkspaceEffectScope): void {
    this.#requireScope(workspaceId, operation);
    this.canonicalRevisions.set(workspaceId, newRevisionDigest);
    const workspace = this.workspaces.get(workspaceId);
    if (workspace) this.workspaces.set(workspaceId, { ...workspace, expectedRepoState: newRevisionDigest });
    this.#invalidate(workspaceId);
  }

  async disposeWorkspace(taskId: string, workspaceId: string): Promise<WorkspaceDisposition> {
    return disposeWorkspacePolicy(taskId, workspaceId, this.workspaces.get(workspaceId)?.taskId, this.#real !== null, this.#real?.hasWorkspaceLifecycle(workspaceId) ?? false, () =>
      this.releaseWorkspace(taskId, workspaceId),
    );
  }

  async releaseWorkspace(taskId: string, workspaceId: string): Promise<void> {
    if (this.#real && (this.workspaces.has(workspaceId) || this.#real.hasWorkspaceLifecycle(workspaceId))) {
      throw new Error('WORKSPACE_RELEASE_ANCHORED: retained original volumes are released only by the recovery protocol');
    }
    this.#invalidate(workspaceId);
    this.workspaces.delete(workspaceId);
    this.canonicalVolumes.delete(workspaceId);
    this.canonicalRevisions.delete(workspaceId);
    if (this.#real) return;
    await releaseMockWorkspaceVolumes(this.controller, taskId, workspaceId, this.issuedViewIds);
  }

  invalidateViews(workspaceId: string, operation?: WorkspaceEffectScope): void {
    this.#requireScope(workspaceId, operation);
    this.#invalidate(workspaceId);
  }

  #invalidate(workspaceId: string): void {
    this.activeViews.delete(workspaceId);
  }

  async #awaitLease(
    workspaceId: string,
    expectedRevision: string | undefined,
    operation: WorkspaceEffectScope | undefined,
    kind: 'read' | 'write',
    grant: (revision: string) => WorkspaceLease,
  ): Promise<WorkspaceLease> {
    this.#requireScope(workspaceId, operation);
    const currentRev = this.canonicalRevisions.get(workspaceId);
    if (!currentRev) throw new Error(`WORKSPACE_NOT_FOUND: Workspace '${workspaceId}' not found`);
    const drift = (revision: string | undefined, when: string) => {
      if (expectedRevision !== undefined && revision !== expectedRevision) throw new Error(`STALE_REVISION_DRIFT: Revision changed from '${expectedRevision}' to '${revision}' ${when} ${kind} lease`);
    };
    drift(currentRev, 'before acquiring');
    const blocked = () => this.activeWriterLeases.has(workspaceId) || (kind === 'write' && (this.activeReaderLeases.get(workspaceId)?.size ?? 0) > 0);
    if (this.#real && blocked()) throw new Error('WORKSPACE_LEASE_BUSY: retained lease requires settlement before admission');
    while (blocked()) {
      await new Promise<void>(resolve => {
        const waiters = this.leaseWaiters.get(workspaceId) ?? [];
        this.leaseWaiters.set(workspaceId, waiters);
        waiters.push(() => resolve());
      });
      try {
        const revAfterWait = this.canonicalRevisions.get(workspaceId);
        this.#requireScope(workspaceId, operation);
        drift(revAfterWait, 'while waiting for');
      } catch (error) {
        // Pass a refused wake-up to the next waiter.
        this.wakeNextLeaseWaiter(workspaceId);
        throw error;
      }
    }
    const revision = this.getCanonicalRevision(workspaceId);
    this.#requireScope(workspaceId, operation);
    drift(revision, 'when granting');
    if (!revision) throw new Error('WORKSPACE_NOT_FOUND');
    return grant(revision);
  }

  getActiveCommandView(workspaceId: string): CommandView | null {
    this.#requireScope(workspaceId, undefined);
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

  admitMeasuredCommandView(params: CommandViewOwnerBindingParams, operation?: WorkspaceEffectScope): Promise<IssuedCommandView> {
    let published: IssuedCommandView | undefined;
    return this.within(params?.workspaceId, 'command-view', operation, async scope => {
      published = await this.#admit(params, scope);
      return published;
    }).catch(error => {
      if (published && this.activeViews.get(params.workspaceId)?.viewId === published.view.viewId) this.activeViews.delete(params.workspaceId);
      throw error;
    });
  }

  #admit(params: CommandViewOwnerBindingParams, operation: WorkspaceEffectScope | undefined): Promise<IssuedCommandView> {
    const real = this.#real;
    const controller = commandViewController(real, this.controller, operation);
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
