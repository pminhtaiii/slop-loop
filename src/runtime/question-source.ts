/** Host-owned repository registry and bounded immutable source admission for UC-02. */
import type { QuestionBudgetProfileV1, QuestionIdentityV1, RepositoryBindingV1, SourceSnapshotV1 } from '../contracts/questions/contracts.ts';
import { validateQuestionBudgetProfile, validateQuestionIdentity, validateRepositoryBinding, validateSourceSnapshot } from '../contracts/questions/validation.ts';
import { containsProtectedContent } from '../foundation/docker-workspace-policy.ts';
import { decodeFile, lineArray, type ToolFailure } from '../foundation/question-repository-primitives.ts';
import { QuestionRepositorySnapshotReader } from '../foundation/question-repository-snapshot.ts';
import { ControlledRepositoryReader } from '../foundation/repository-read.ts';
import { RepositoryPathGuard } from '../foundation/repository-path-guard.ts';
import type {
  ExecutionGuardReadCapability,
  QuestionRepositoryBindingPort,
  QuestionRepositoryOperationControl,
  QuestionRepositoryReadLimits,
  TrustedFilesystemPort,
  TrustedQuestionRepositorySnapshotPort,
} from '../foundation/repository-types.ts';
import type { QuestionBudgetLedger } from '../questions/budget.ts';
import type { QuestionChunkSource } from '../questions/chunks.ts';
import { trackRepositoryWork } from '../questions/retrieval-control.ts';
import { waitForIndexControl } from '../questions/index-client.ts';
import { createQuestionRepositoryPort, type QuestionRepositoryPort } from '../questions/repository.ts';

export interface QuestionSourceRegistration {
  readonly repositoryId: string;
  readonly binding: RepositoryBindingV1;
  readonly workspaceRoot?: string;
  readonly filesystem: TrustedFilesystemPort;
  readonly bindingPort: QuestionRepositoryBindingPort;
  /** Supplied trusted owner guarantees stable acquisition; this module never manufactures a lease from a mutable tree. */
  readonly snapshotPort?: TrustedQuestionRepositorySnapshotPort;
  readonly guardFor: (identity: QuestionIdentityV1) => ExecutionGuardReadCapability;
}

export interface QuestionAdmittedSource {
  readonly snapshot: SourceSnapshotV1;
  readonly repository: QuestionRepositoryPort;
  readonly sources: readonly QuestionChunkSource[];
  /** Caller supplies bounded owner-check admission. Snapshot metadata alone is never sufficient. */
  authorize(snapshot: unknown, control: QuestionRepositoryOperationControl): Promise<boolean>;
  close(): Promise<void>;
}

export interface QuestionSourceAdmission {
  readonly repositoryId: unknown;
  readonly identity: unknown;
  readonly profile: unknown;
  /** Independent host refresh policy; never replaces the question task profile. */
  readonly indexProfile?: unknown;
  readonly budget: QuestionBudgetLedger;
}

export type QuestionSourceCleanupFailure = Readonly<{ repositoryId: string; reasonCode: 'cleanup-unconfirmed'; errors: readonly unknown[] }>;
export type QuestionSourceFailure = (ToolFailure | { readonly status: 'unavailable'; readonly reasonCode: 'snapshot-unavailable' }) & { readonly cleanupFailure?: QuestionSourceCleanupFailure };
export type QuestionSourceResult = { readonly status: 'ok'; readonly source: QuestionAdmittedSource } | QuestionSourceFailure;

export interface QuestionSourceRegistry {
  binding(repositoryId: unknown): RepositoryBindingV1 | undefined;
  /** Host-only replacement invalidates every admission using the previous registration. */
  replace(registration: QuestionSourceRegistration): void;
  revoke(repositoryId: string): void;
  admit(input: QuestionSourceAdmission, control: QuestionRepositoryOperationControl, onCleanupFailure?: (failure: QuestionSourceCleanupFailure) => void): Promise<QuestionSourceResult>;
}

const failure = (status: 'invalid' | 'unavailable' | 'denied' | 'stale'): ToolFailure =>
  status === 'invalid'
    ? { status, reasonCode: 'invalid-request' }
    : status === 'unavailable'
      ? { status, reasonCode: 'unsupported-adapter' }
      : status === 'denied'
        ? { status, reasonCode: 'read-not-authorized' }
        : { status, reasonCode: 'binding-mismatch' };
const same = (left: RepositoryBindingV1, right: RepositoryBindingV1) =>
  left.repositoryId === right.repositoryId && left.workspaceId === right.workspaceId && left.revisionDigest === right.revisionDigest && left.policyDigest === right.policyDigest;

function validControl(control: QuestionRepositoryOperationControl): boolean {
  return control?.signal instanceof AbortSignal && Number.isFinite(control.deadlineEpochMs) && control.deadlineEpochMs > 0;
}

function stopped(control: QuestionRepositoryOperationControl): ToolFailure | undefined {
  return control.signal.aborted ? { status: 'cancelled', reasonCode: 'cancelled' } : Date.now() >= control.deadlineEpochMs ? { status: 'exhausted', reasonCode: 'deadline' } : undefined;
}

function readLimits(profile: QuestionBudgetProfileV1): QuestionRepositoryReadLimits {
  return Object.freeze({
    ...profile.repository,
    maxScannedFiles: profile.runtime.maxScannedFiles,
    maxScannedBytes: profile.runtime.maxScannedBytes,
    maxReturnedBytes: profile.runtime.maxReturnedBytes,
    maxCursors: profile.runtime.maxToolCalls,
    contextLinesBefore: 2,
    contextLinesAfter: 2,
  });
}

function fileType(path: string): QuestionChunkSource['file']['fileType'] {
  if (path.endsWith('.py')) return /(^|\/)(tests?|test_[^/]*)(\/|$)/u.test(path) ? 'python-test' : 'python-source';
  return /\.(md|rst|txt)$/iu.test(path) || !path.includes('.') ? 'documentation' : 'configuration';
}

/** Registry entries are trusted capabilities, detached from mutable host configuration. */
export function createQuestionSourceRegistry(options: { readonly repositories: readonly QuestionSourceRegistration[] }): QuestionSourceRegistry {
  const registrations = new Map<string, QuestionSourceRegistration>();
  function capture(input: QuestionSourceRegistration): QuestionSourceRegistration {
    const binding = validateRepositoryBinding(input?.binding);
    if (
      !binding.ok ||
      input.repositoryId !== binding.value.repositoryId ||
      typeof input.guardFor !== 'function' ||
      typeof input.filesystem?.realpath !== 'function' ||
      typeof input.filesystem.lstat !== 'function' ||
      typeof input.bindingPort?.checkBinding !== 'function' ||
      typeof input.bindingPort.checkBindingBounded !== 'function' ||
      (input.workspaceRoot !== undefined && (typeof input.workspaceRoot !== 'string' || !input.workspaceRoot.trim()))
    ) {
      throw new TypeError('Invalid question source registration');
    }
    return Object.freeze({ ...input, binding: binding.value, guardFor: input.guardFor.bind(input) });
  }
  if (!Array.isArray(options?.repositories)) throw new TypeError('Invalid question source registry');
  for (const input of options.repositories) {
    const registration = capture(input);
    if (registrations.has(registration.repositoryId)) throw new TypeError('Duplicate question source registration');
    registrations.set(registration.repositoryId, registration);
  }
  async function admit(input: QuestionSourceAdmission, control: QuestionRepositoryOperationControl, onCleanupFailure?: (failure: QuestionSourceCleanupFailure) => void): Promise<QuestionSourceResult> {
    if (!input || typeof input !== 'object' || Object.keys(input).some(key => !['repositoryId', 'identity', 'profile', 'indexProfile', 'budget'].includes(key)) || !validControl(control))
      return failure('invalid');
    const registration = typeof input.repositoryId === 'string' ? registrations.get(input.repositoryId) : undefined;
    const identity = validateQuestionIdentity(input.identity);
    const profile = validateQuestionBudgetProfile(input.profile);
    const indexing = validateQuestionBudgetProfile(input.indexProfile ?? input.profile);
    if (!registration) return failure('denied');
    if (!identity.ok || !profile.ok || !indexing.ok || !same(identity.value.binding, registration.binding)) return failure('invalid');
    const interruption = stopped(control);
    if (interruption) return interruption;
    const owner = registration.snapshotPort;
    if (typeof owner?.acquireSnapshot !== 'function' || typeof owner.acquireSnapshotBounded !== 'function') return { status: 'unavailable', reasonCode: 'snapshot-unavailable' };
    const acquireOwner = owner.acquireSnapshotBounded.bind(owner);
    if (typeof input.budget?.reserveSnapshotAdmission !== 'function') return failure('invalid');
    const reservation = input.budget.reserveSnapshotAdmission();
    if (!reservation.ok) return reservation.reasonCode === 'cancelled' ? { status: 'cancelled', reasonCode: 'cancelled' } : { status: 'exhausted', reasonCode: 'scan-limit' };
    const tracked = trackRepositoryWork(reservation.value.maximumWork, control.work);
    let closed = false;
    let release: (() => Promise<void>) | undefined;
    let closePromise: Promise<void> | undefined;
    const current = () => !closed && registrations.get(registration.repositoryId) === registration;
    const close = async () => {
      closed = true;
      if (closePromise) return closePromise;
      const cleanup = release;
      release = undefined;
      if (!cleanup) return;
      closePromise = (async () => {
        const confirmed = await waitForIndexControl(
          cleanup().then(() => true),
          { signal: new AbortController().signal, deadlineEpochMs: Date.now() + 1000 },
        );
        if (confirmed !== true) throw new Error('QUESTION_SOURCE_CLEANUP_UNCONFIRMED');
      })();
      return closePromise;
    };
    let recordedCleanupFailure: QuestionSourceCleanupFailure | undefined;
    const closeRefusedLease = async (): Promise<QuestionSourceCleanupFailure | undefined> => {
      if (recordedCleanupFailure) return recordedCleanupFailure;
      try {
        await close();
        return undefined;
      } catch (error) {
        if (recordedCleanupFailure) return recordedCleanupFailure;
        const outcome: QuestionSourceCleanupFailure = Object.freeze({
          repositoryId: registration.repositoryId,
          reasonCode: 'cleanup-unconfirmed' as const,
          errors: Object.freeze([error]),
        });
        recordedCleanupFailure = outcome;
        try {
          void Promise.resolve(onCleanupFailure?.(outcome)).catch(() => undefined);
        } catch {
          // Cleanup observers cannot replace the admission refusal.
        }
        return outcome;
      }
    };
    const bindingPort: QuestionRepositoryBindingPort = {
      async checkBinding(expected, bounded) {
        if (!current()) return { status: 'denied' };
        const result = await registration.bindingPort.checkBinding(expected, bounded);
        return current() ? result : { status: 'denied' };
      },
      async checkBindingBounded(expected, bounded) {
        if (!current()) return { status: 'denied' };
        const result = await registration.bindingPort.checkBindingBounded?.(expected, bounded);
        return current() ? result : { status: 'denied' };
      },
    };
    const acquire: NonNullable<TrustedQuestionRepositorySnapshotPort['acquireSnapshotBounded']> = async request => {
      if (!current()) return { status: 'denied' };
      const value = await acquireOwner(request);
      if (typeof value === 'object' && value !== null && 'close' in value && typeof value.close === 'function') {
        const cleanup = value.close.bind(value);
        release = async () => {
          await cleanup();
        };
      }
      if (!current()) await closeRefusedLease();
      return current() ? value : { status: 'denied' };
    };
    const snapshotPort: TrustedQuestionRepositorySnapshotPort = {
      async acquireSnapshot(request) {
        return acquire({ ...request, control: { ...request.control, work: tracked.meter } });
      },
      acquireSnapshotBounded: acquire,
    };
    let result: QuestionSourceResult;
    try {
      const pendingExecution = reservation.value.execute(
        async context => {
          const bounded = Object.freeze({
            signal: AbortSignal.any([control.signal, context.signal]),
            deadlineEpochMs: Math.min(control.deadlineEpochMs, Date.now() + context.remainingMs),
            work: tracked.meter,
          });
          const guard = registration.guardFor(identity.value);
          if (!guard || guard.taskId !== identity.value.taskId || guard.workspaceId !== registration.binding.workspaceId || typeof guard.mediateRead !== 'function') return failure('unavailable');
          const limits = readLimits(profile.value);
          const checkReadHold = () => {
            if (!current()) throw new Error('GUARD_DENIED: question source is inactive');
          };
          const pathGuard = new RepositoryPathGuard({ fsPort: registration.filesystem, workspaceRoot: registration.workspaceRoot, checkReadHold });
          const reader = new QuestionRepositorySnapshotReader({
            identity: identity.value,
            limits,
            bindingPort,
            snapshotPort,
            checkReadHold,
            checkPathContainment: (path, active) => pathGuard.checkPathContainment(path, active),
          });
          const admitted = await guard.mediateRead({ kind: 'list', targetPath: '.', execute: () => reader.ensureSnapshot(bounded) });
          if ('status' in admitted) return admitted;
          const snapshot = admitted.snapshot;
          if (snapshot.manifest.length > profile.value.retrieval.maxFiles) return { status: 'exhausted', reasonCode: 'scan-limit' } as const;
          const descriptions: Omit<QuestionChunkSource, 'repository'>[] = [];
          for (const file of snapshot.manifest) {
            const bytes = await guard.mediateRead({ kind: 'read', targetPath: file.path, execute: () => reader.readSnapshotFile(file.path, admitted, bounded) });
            if (bytes.status !== 'ok') return bytes;
            const decoded = decodeFile(bytes.bytes);
            if (decoded === undefined) return { status: 'unavailable', reasonCode: 'binary' } as const;
            if (containsProtectedContent(decoded)) return { status: 'denied', reasonCode: 'protected' } as const;
            const normalized = decoded.replace(/\r\n/gu, '\n');
            descriptions.push({
              file: Object.freeze({ ...file, fileType: fileType(file.path), lineCount: lineArray(normalized).length }),
              binding: snapshot.binding,
              snapshotId: snapshot.snapshotId,
              manifestDigest: snapshot.manifestDigest,
              pageLines: Math.min(60, limits.maxSpanLines),
              maxSourceBytes: Math.max(1, Buffer.byteLength(normalized)),
              maxChunks: profile.value.retrieval.maxChunks,
            });
          }
          const clampLimit = (original: number, requested: number): number => (Number.isFinite(requested) ? Math.min(original, Math.floor(requested)) : original);
          const scopedLease = (requested: Readonly<{ maxFiles: number; maxBytes: number; maxElapsedMs: number }>) =>
            Object.freeze({
              snapshot: Object.freeze({
                ...snapshot,
                admissionLimits: Object.freeze({
                  maxFiles: clampLimit(snapshot.admissionLimits.maxFiles, requested.maxFiles),
                  maxBytes: clampLimit(snapshot.admissionLimits.maxBytes, requested.maxBytes),
                  maxElapsedMs: clampLimit(snapshot.admissionLimits.maxElapsedMs, requested.maxElapsedMs),
                }),
              }),
              readFile: admitted.readFile,
            });
          const fixedSnapshotPort: TrustedQuestionRepositorySnapshotPort = {
            async acquireSnapshot(request) {
              return scopedLease(request.admissionLimits);
            },
            async acquireSnapshotBounded(request) {
              return scopedLease(request.admissionLimits);
            },
          };
          const tools = new ControlledRepositoryReader({
            guardCapability: guard,
            fsPort: registration.filesystem,
            limits: { maxExcerptBytes: limits.maxSpanBytes, maxResultCount: limits.maxSearchHits },
            ...(registration.workspaceRoot === undefined ? {} : { workspaceRoot: registration.workspaceRoot }),
            questionIdentity: identity.value,
            questionLimits: limits,
            questionBindingPort: bindingPort,
            questionSnapshotPort: fixedSnapshotPort,
          });
          const repository = createQuestionRepositoryPort({ binding: snapshot.binding, reader: tools, bindingPort });
          // Index preparation transports corpus pages to the host, not to the model. It has its own reader counters.
          const indexLimits = { ...readLimits(indexing.value), maxReturnedBytes: indexing.value.runtime.maxScannedBytes };
          const indexReader = new ControlledRepositoryReader({
            guardCapability: guard,
            fsPort: registration.filesystem,
            limits: { maxExcerptBytes: indexLimits.maxSpanBytes, maxResultCount: indexLimits.maxSearchHits },
            ...(registration.workspaceRoot === undefined ? {} : { workspaceRoot: registration.workspaceRoot }),
            questionIdentity: identity.value,
            questionLimits: indexLimits,
            questionBindingPort: bindingPort,
            questionSnapshotPort: fixedSnapshotPort,
          });
          const indexRepository = createQuestionRepositoryPort({ binding: snapshot.binding, reader: indexReader, bindingPort });
          const source: QuestionAdmittedSource = Object.freeze({
            snapshot,
            repository,
            sources: Object.freeze(descriptions.map(description => Object.freeze({ ...description, repository: indexRepository }))),
            close,
            async authorize(candidate: unknown, active: QuestionRepositoryOperationControl): Promise<boolean> {
              if (!current() || !validControl(active) || stopped(active)) return false;
              const checked = validateSourceSnapshot(candidate);
              if (!checked.ok || JSON.stringify(checked.value) !== JSON.stringify(snapshot)) return false;
              try {
                const checkedBinding = await waitForIndexControl(guard.mediateRead({ kind: 'list', targetPath: '.', execute: () => repository.checkBinding(active) }), active);
                return current() && !stopped(active) && checkedBinding.status === 'ok';
              } catch {
                return false;
              }
            },
          });
          return { status: 'ok', source } as const;
        },
        () => ({ kind: 'work', work: tracked.consumed }),
      );
      const execution = await waitForIndexControl(pendingExecution, control);
      if ('status' in execution) {
        input.budget.cancel();
        result = execution.status === 'cancelled' ? { status: 'cancelled', reasonCode: 'cancelled' } : { status: 'exhausted', reasonCode: 'deadline' };
      } else result = execution.ok ? execution.value : execution.reasonCode === 'cancelled' ? { status: 'cancelled', reasonCode: 'cancelled' } : { status: 'exhausted', reasonCode: 'deadline' };
    } catch {
      result = failure('unavailable');
    }
    if (result.status !== 'ok' || !current()) {
      const refusal = result.status === 'ok' ? failure('denied') : result;
      const cleanupFailure = (await closeRefusedLease()) ?? recordedCleanupFailure;
      return cleanupFailure ? { ...refusal, cleanupFailure } : refusal;
    }
    return result;
  }
  return Object.freeze({
    binding(repositoryId: unknown): RepositoryBindingV1 | undefined {
      return typeof repositoryId === 'string' ? registrations.get(repositoryId)?.binding : undefined;
    },
    replace(registration: QuestionSourceRegistration): void {
      const value = capture(registration);
      registrations.set(value.repositoryId, value);
    },
    revoke(repositoryId: string): void {
      registrations.delete(repositoryId);
    },
    admit,
  });
}
