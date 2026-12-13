/** Task-keyed workspace ownership: one serialized read/check/publication, preserving the legacy format. */
import { lstatSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { computeCanonicalSha256 } from '../../contracts/foundation/uc03.ts';
import { createWorkingCopyRoot, workingCopyRoot } from '../../runtime/real-tier-working-copy.ts';
import { isSafeStorageId, type DurableStore } from '../store.ts';
import { StatePortStore } from './state-port-v02-storage.ts';
import { DEFAULT_CONTROL, type ControlRecordV02 } from './state-port-v02-types.ts';
import { executorOwner, initialOwner, readOwnerContent, successor, type ExecutorOwner, type Succession, type WorkspaceOwner } from './workspace-authority-records.ts';

export type WorkspaceOwnerExpectation = Omit<WorkspaceOwner, 'schemaVersion' | 'store'>;
export type WorkspaceOwnerChain = Readonly<{ initial: WorkspaceOwner; current: ExecutorOwner; chain: readonly Succession[] }>;
export type WorkspaceOwnerRecoveryState = Readonly<{ workspaceGeneration: number; hasActiveLease: boolean }>;
type RestoredOwner = Readonly<{ executor: ExecutorOwner; generation: number }>;

function refuse(): never {
  throw new Error('WORKSPACE_OWNER_REQUIRED');
}

function regular(path: string): boolean {
  workingCopyRoot(dirname(path));
  const stat = lstatSync(path, { throwIfNoEntry: false });
  if (!stat) return false;
  if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1) refuse();
  return true;
}

function confirmedDead(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return false;
  } catch (error) {
    // Permission failures and PID reuse do not prove that a predecessor stopped.
    return (error as NodeJS.ErrnoException).code === 'ESRCH';
  }
}

/** No operation issues effect authority. Missing reads return null; malformed or stale owners refuse.
 * Publication and recovery share ticket 05's task serialization, without acquiring it recursively.
 */
export class WorkspaceOwnerStore {
  private readonly store: DurableStore;
  private readonly storage: StatePortStore;

  constructor(store: DurableStore) {
    this.store = store;
    this.storage = new StatePortStore(store);
  }

  private path(taskId: string, recovery = false): string {
    return join(this.store.baseDir, recovery ? 'workspace-recoveries' : 'workspace-owners', computeCanonicalSha256(taskId).slice(7) + '.json');
  }

  private async locked<T>(expectation: WorkspaceOwnerExpectation, operation: (expected: WorkspaceOwner) => Promise<T>): Promise<T> {
    try {
      const expected: WorkspaceOwner = { ...structuredClone(expectation), schemaVersion: 1, store: workingCopyRoot(this.store.baseDir) };
      if (!Object.values(expected.ids).every(isSafeStorageId) || !executorOwner(expected.executor)) return refuse();
      return await this.storage.locked(expected.ids.taskId, () => operation(expected));
    } catch {
      // A failed or uncertain publication never grants authority or triggers cleanup.
      return refuse();
    }
  }

  private resolve(expected: WorkspaceOwner): WorkspaceOwnerChain | null {
    const content = readOwnerContent(this.path(expected.ids.taskId));
    const recovery = readOwnerContent(this.path(expected.ids.taskId, true));
    if (content === null) return recovery === null ? null : refuse();
    const initial = initialOwner(content, expected) ?? refuse();
    const resolved = successor(recovery, initial) ?? refuse();
    return { initial, ...resolved };
  }

  private async control(expected: WorkspaceOwner, taskDigest: string): Promise<ControlRecordV02> {
    const ids = expected.ids;
    if (!regular(this.storage.statePath(ids.taskId, 'task.json'))) refuse();
    regular(this.storage.statePath(ids.taskId, 'control.json'));
    const task = await this.storage.readTask(ids.taskId);
    const control = await this.storage.readControl(ids.taskId, DEFAULT_CONTROL);
    if (
      !task ||
      task.taskId !== ids.taskId ||
      task.runId !== ids.runId ||
      task.workspaceId !== ids.workspaceId ||
      task.repositoryId !== expected.repositoryId ||
      computeCanonicalSha256(task.taskContext) !== taskDigest ||
      control.epoch < 0 ||
      control.controlVersion < 0
    )
      refuse();
    return control;
  }

  private async publishContent(taskId: string, content: unknown, recovery = false): Promise<void> {
    const record = { content, digest: computeCanonicalSha256(content) };
    if (Buffer.byteLength(JSON.stringify(record, null, 2)) > 65536) refuse();
    const path = this.path(taskId, recovery);
    createWorkingCopyRoot(dirname(path));
    await this.storage.writeJson(path, record);
    if (computeCanonicalSha256(readOwnerContent(path)) !== computeCanonicalSha256(content)) refuse();
  }

  /** Reopen a bound chain without mutation; attachment additionally requires a dead current owner. */
  read(expected: WorkspaceOwnerExpectation, requireDead = false): Promise<WorkspaceOwnerChain | null> {
    return this.locked(expected, async pinned => {
      const resolved = this.resolve(pinned);
      if (resolved && (resolved.current.adapter !== pinned.executor.adapter || (requireDead && !confirmedDead(resolved.current.pid)))) refuse();
      return resolved;
    });
  }

  /** Reserve initial ownership only for an idle runnable task; exact-owner repeats are idempotent. */
  publish(expected: WorkspaceOwnerExpectation, taskDigest: string): Promise<number> {
    return this.locked(expected, async pinned => {
      const control = await this.control(pinned, taskDigest);
      const resolved = this.resolve(pinned);
      if (!resolved) {
        if (control.mode !== 'runnable' || control.activeClaimId !== null) refuse();
        await this.publishContent(pinned.ids.taskId, pinned);
      } else if (computeCanonicalSha256(resolved.current) !== computeCanonicalSha256(pinned.executor)) refuse();
      return pinned.executor.generation;
    });
  }

  /** Check the exact executor, or the runtime's already authenticated installed successor facts. */
  require(expected: WorkspaceOwnerExpectation, taskDigest: string, restored?: RestoredOwner): Promise<number> {
    const installed = restored && structuredClone(restored);
    return this.locked(expected, async pinned => {
      await this.control(pinned, taskDigest);
      const resolved = this.resolve(pinned) ?? refuse();
      if (installed) {
        if (installed.generation !== pinned.executor.generation || computeCanonicalSha256(installed.executor) !== computeCanonicalSha256(pinned.executor)) refuse();
      } else if (computeCanonicalSha256(resolved.current) !== computeCanonicalSha256(pinned.executor)) refuse();
      return pinned.executor.generation;
    });
  }

  /** Install one fenced successor only after confirming the current process is absent.
   * A same-executor retry returns the committed generation; competing successors cannot replace it.
   */
  recover(expected: WorkspaceOwnerExpectation, taskDigest: string, observe: () => WorkspaceOwnerRecoveryState): Promise<number> {
    return this.locked(expected, async pinned => {
      await this.control(pinned, taskDigest);
      const { initial, current, chain } = this.resolve(pinned) ?? refuse();
      const executor = pinned.executor;
      // Observe live manager facts after waiting for the task lock, just as before extraction.
      const { workspaceGeneration, hasActiveLease } = observe();
      if (hasActiveLease) refuse();
      if (current.adapter === executor.adapter && current.incarnation === executor.incarnation && current.pid === executor.pid) {
        if (executor.generation > current.generation || workspaceGeneration > current.generation) refuse();
        return current.generation;
      }
      if (current.adapter !== executor.adapter || !confirmedDead(current.pid)) refuse();
      const generation = current.generation + 1;
      if (!Number.isSafeInteger(generation) || executor.generation > generation || workspaceGeneration > generation) refuse();
      const initialDigest = computeCanonicalSha256(initial);
      const prior = chain.at(-1);
      const predecessorDigest = prior ? computeCanonicalSha256({ initialDigest, ...prior }) : initialDigest;
      const next = { initialDigest, chain: [...chain, { predecessorDigest, executor: { ...executor, generation } }] };
      if (!successor(next, initial)) refuse();
      await this.publishContent(pinned.ids.taskId, next, true);
      return generation;
    });
  }
}
