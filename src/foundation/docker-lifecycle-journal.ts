/** Bound lifecycle records and atomic, serialized changes; callers supply operations, never paths or seals. */
import { realpath } from 'node:fs/promises';
import { computeCanonicalSha256 } from '../contracts/foundation/uc03.ts';
import { FileStateRecordStorage } from '../persistence/adapters/state-port-v02-file-store.ts';
import type { StateRecordStorage } from '../persistence/adapters/state-port-v02-store.ts';
import type { WorkspaceAuthorityBinding } from '../persistence/adapters/workspace-operation-authority.ts';
import { isSafeStorageId, type DurableStore } from '../persistence/store.ts';
import { LIFECYCLE_PROTOCOL, openLifecycleJournal, prepareLifecycleClosure, sealLifecycleJournal } from './docker-lifecycle-records.ts';
import { pinnedHostOf, type TrustedDockerHost } from './docker-workspace-host.ts';
import type { LifecycleJournal } from './docker-workspace-types.ts';

export type LifecycleJournalRead = Readonly<{ status: 'missing' | 'invalid' }> | Readonly<{ status: 'observed'; journal: LifecycleJournal }>;
export type LifecycleJournalClosure = NonNullable<ReturnType<typeof prepareLifecycleClosure>>;
export type LifecycleJournalChange = Readonly<{
  /** Ordinary lifecycle operations opt into an empty missing journal; invalid records never initialize. */
  initializeMissing?: boolean;
  /** Recovery observation compares its earlier snapshot before changing any record. */
  expectedDigest?: string;
}>;
export type LifecycleJournalInitialization = Pick<LifecycleJournalChange, 'initializeMissing'>;

/** A publication error may have occurred after replacement; callers must retain their existing hold behavior. */
export class LifecycleJournalWriteError extends Error {
  constructor(cause: unknown) {
    super('LIFECYCLE_JOURNAL_WRITE_UNKNOWN', { cause });
  }
}

/** Operations borrowing a task lock. Valid only during the awaited `locked` callback. */
export interface LockedLifecycleJournal {
  read(): Promise<LifecycleJournalRead>;
  mutate(change: (journal: LifecycleJournal) => void, options?: LifecycleJournalChange): Promise<LifecycleJournal>;
  commitClosure(prepared: LifecycleJournalClosure, options?: LifecycleJournalInitialization): Promise<void>;
}

export class DockerLifecycleJournal {
  readonly bindingDigest: string;
  readonly #records: StateRecordStorage;
  readonly #taskId: string;
  readonly #tier: string;
  readonly #resources: Readonly<{ repo: string; scratch: string; workspaceId: string }>;

  private constructor(records: StateRecordStorage, binding: WorkspaceAuthorityBinding, bound: string, tier: string, repo: string, scratch: string) {
    this.#records = records;
    this.#taskId = binding.taskId;
    this.#tier = tier;
    this.bindingDigest = bound;
    this.#resources = Object.freeze({ repo, scratch, workspaceId: binding.workspaceId });
  }

  /** Captures an authentic host and detached workspace binding; this grants no effect or recovery authority. */
  static async open(store: DurableStore, host: TrustedDockerHost, input: WorkspaceAuthorityBinding): Promise<DockerLifecycleJournal> {
    const pinned = pinnedHostOf(host);
    const binding = structuredClone(input);
    if (!pinned || !isSafeStorageId(binding.taskId) || !isSafeStorageId(binding.workspaceId)) throw new Error('LIFECYCLE_JOURNAL_INVALID_BINDING');
    if (binding.daemon.endpoint !== pinned.endpoint || binding.daemon.identity !== pinned.daemonIdentity) throw new Error('LIFECYCLE_JOURNAL_HOST_MISMATCH');
    const { repoVolumeId: repo, scratchVolumeId: scratch } = binding.resources;
    if (!repo || !scratch || repo === scratch || Object.keys(binding.resources).length !== 2) throw new Error('LIFECYCLE_JOURNAL_INVALID_RESOURCES');
    const selected = await realpath(store.baseDir);
    if (pinned.store !== null && pinned.store !== selected) throw new Error('LIFECYCLE_JOURNAL_FOREIGN_STORE');
    const { endpoint, daemonIdentity: daemon, namespace, tier, lifetime } = pinned;
    const bound = computeCanonicalSha256({ protocol: LIFECYCLE_PROTOCOL, store: selected, binding, host: { endpoint, daemon, namespace, tier, lifetime } });
    return new DockerLifecycleJournal(new FileStateRecordStorage(store), binding, bound, tier, repo, scratch);
  }

  /** Absence stays distinct from a present malformed or foreign seal, so callers preserve their baseline result. */
  async read(): Promise<LifecycleJournalRead> {
    let stored: Awaited<ReturnType<StateRecordStorage['read']>>;
    try {
      stored = await this.#records.read(this.#taskId, { kind: 'docker-lifecycle' });
    } catch (error) {
      if (error instanceof SyntaxError) return { status: 'invalid' };
      throw error;
    }
    if (stored === null) return { status: 'missing' };
    const journal = openLifecycleJournal(JSON.stringify(stored.value), this.bindingDigest, this.#tier, this.#resources);
    return journal === null ? { status: 'invalid' } : { status: 'observed', journal };
  }

  /** Compose changes under one task lock using the supplied operations, including when the lock is already held. */
  locked<T>(operation: (journal: LockedLifecycleJournal) => Promise<T>): Promise<T> {
    return this.#records.locked(this.#taskId, async () => {
      let active = true;
      const check = (): void => {
        if (!active) throw new Error('LIFECYCLE_JOURNAL_LOCK_CLOSED');
      };
      // Queue sibling operations as well as avoiding recursive lock acquisition.
      let pending = Promise.resolve();
      const run = <R>(use: () => Promise<R>): Promise<R> => {
        check();
        const result = pending.then(use);
        pending = result.then(
          () => undefined,
          () => undefined,
        );
        return result;
      };
      try {
        return await operation({
          read: () => run(() => this.read()),
          mutate: (change, options) => {
            const captured = { ...options };
            return run(() => this.#mutate(change, captured));
          },
          commitClosure: (prepared, options) => {
            const captured = structuredClone(prepared);
            const initialization = { ...options };
            return run(() => this.#commitClosure(captured, initialization));
          },
        });
      } finally {
        active = false;
        await pending;
      }
    });
  }

  mutate(change: (journal: LifecycleJournal) => void, options?: LifecycleJournalChange): Promise<LifecycleJournal> {
    const captured = { ...options };
    return this.locked(journal => journal.mutate(change, captured));
  }

  async #mutate(change: (journal: LifecycleJournal) => void, options: LifecycleJournalChange = {}): Promise<LifecycleJournal> {
    const read = await this.read();
    if (read.status === 'invalid') throw new Error('LIFECYCLE_JOURNAL_INVALID');
    if (read.status === 'missing' && !options.initializeMissing) throw new Error('LIFECYCLE_JOURNAL_UNAVAILABLE');
    const current = read.status === 'observed' ? read.journal : { volumes: {}, containers: {}, anchor: null };
    if (options.expectedDigest !== undefined && computeCanonicalSha256(current) !== options.expectedDigest) throw new Error('LIFECYCLE_JOURNAL_DRIFT');
    change(current);
    await this.#publish(current);
    return current;
  }

  async #publish(content: LifecycleJournal): Promise<void> {
    // Detach before the first await so retained callback references cannot change published bytes.
    const sealed = sealLifecycleJournal(this.bindingDigest, this.#tier, structuredClone(content));
    if (openLifecycleJournal(JSON.stringify(sealed), this.bindingDigest, this.#tier, this.#resources) === null) throw new Error('LIFECYCLE_JOURNAL_INVALID');
    try {
      await this.#records.write(this.#taskId, { kind: 'docker-lifecycle' }, sealed);
    } catch (error) {
      throw new LifecycleJournalWriteError(error);
    }
  }

  async prepareClosure(operationId: string, options: LifecycleJournalChange = {}): Promise<LifecycleJournalClosure | null> {
    const { initializeMissing, expectedDigest } = options;
    const read = await this.read();
    if (read.status === 'invalid' || (read.status === 'missing' && !initializeMissing)) return null;
    const current = read.status === 'observed' ? read.journal : { volumes: {}, containers: {}, anchor: null };
    if (expectedDigest !== undefined && computeCanonicalSha256(current) !== expectedDigest) return null;
    return prepareLifecycleClosure(current, this.bindingDigest, operationId);
  }

  commitClosure(prepared: LifecycleJournalClosure, options?: LifecycleJournalInitialization): Promise<void> {
    // Capture the caller's proposal before waiting for the lock.
    const captured = structuredClone(prepared);
    const initialization = { ...options };
    return this.locked(journal => journal.commitClosure(captured, initialization));
  }

  async #commitClosure(prepared: LifecycleJournalClosure, options: LifecycleJournalInitialization = {}): Promise<void> {
    const read = await this.read();
    if (read.status === 'invalid' || (read.status === 'missing' && !options.initializeMissing)) throw new Error('LIFECYCLE_JOURNAL_UNAVAILABLE');
    const current = computeCanonicalSha256(read.status === 'observed' ? read.journal : { volumes: {}, containers: {}, anchor: null });
    if (current === computeCanonicalSha256(prepared.after)) return;
    if (current !== prepared.before) throw new Error('LIFECYCLE_JOURNAL_DRIFT');
    await this.#publish(prepared.after);
  }

  /** Retains original terminal evidence through same-process release retries; pruning is an idempotent CAS. */
  createClosure(operationId: string, options: LifecycleJournalInitialization = {}): { close(): Promise<string | null>; prune(): Promise<void> } {
    const captured = { ...options };
    let prepared: LifecycleJournalClosure | null = null;
    return {
      close: async () => {
        prepared ??= await this.prepareClosure(operationId, captured);
        return prepared?.evidenceDigest ?? null;
      },
      prune: async () => {
        if (prepared === null) throw new Error('LIFECYCLE_CLOSURE_UNPREPARED');
        try {
          await this.commitClosure(prepared, captured);
        } catch (error) {
          throw error instanceof LifecycleJournalWriteError ? error.cause : error;
        }
      },
    };
  }
}
