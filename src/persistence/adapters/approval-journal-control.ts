/** Approval mutations and metadata observations share the strict selected task lock; intent indexes expose incomplete publication. */
import { isAsyncFunction } from 'node:util/types';
import { readWorkspaceObservation, same, type Issued } from './workspace-authority-records.ts';
import { randomUUID } from 'node:crypto';
import { closeSync, fsyncSync, fstatSync, lstatSync, mkdirSync, openSync, readFileSync, readdirSync, realpathSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, relative } from 'node:path';
import type { StoreResponse } from '../../approvals/service-data.ts';
import { plainContextData } from '../../approvals/service-context.ts';
import type { ApprovalRequestRecord, ApprovalTaskControl, DeveloperDirection, PolicyProfile } from '../../contracts/approvals/contracts.ts';
import { validateApprovalRequestRecord, validateDecisionEvent } from '../../contracts/approvals/contracts.ts';
import { computeCanonicalSha256, validateTaskState } from '../../contracts/foundation/uc03.ts';
import type { DurableStore } from '../store.ts';
import { isSafeStorageId } from '../store.ts';
import { readEvents } from './approval-events.ts';
import { decisionDir, taskDir, isSafeId, initialControl, initialControlMapping, readStoredTaskControl, makeFailure, writeJsonAtomic } from './approval-types.ts';
import { StatePortStore } from './state-port-v02-storage.ts';
import type { ControlRecordV02 } from './state-port-v02-types.ts';

function dataString(input: unknown, key: string): string | undefined {
  if (input === null || typeof input !== 'object') return undefined;
  const field = Object.getOwnPropertyDescriptor(input, key);
  return field && 'value' in field && typeof field.value === 'string' ? field.value : undefined;
}

export function mutationTaskId(input: unknown, key: 'request' | 'replacement' | 'direction' | 'trustedResponse', read: (id: string) => ApprovalRequestRecord | null): string | undefined {
  if (!plainContextData(input) || input === null || typeof input !== 'object') return undefined;
  const field = Object.getOwnPropertyDescriptor(input, key);
  if (!field || !('value' in field)) return undefined;
  if (key !== 'trustedResponse') return dataString(field.value, 'taskId');
  const id = dataString(field.value, 'decisionId');
  return id && isSafeStorageId(id) ? read(id)?.taskId : undefined;
}

export class ApprovalJournalControl {
  private head: ControlRecordV02;
  private readonly state: StatePortStore;
  private readonly taskId: string;
  private readonly storageDir: string;
  private readonly profile: PolicyProfile;
  private readonly mapping: { readonly repositoryId: string; readonly workspaceId: string };
  constructor(state: StatePortStore, taskId: string, storageDir: string, profile: PolicyProfile) {
    this.state = state;
    this.taskId = taskId;
    this.storageDir = storageDir;
    this.profile = profile;
    const head = state.readControlHead(taskId);
    const checked = validateTaskState(JSON.parse(readFileSync(state.statePath(taskId, 'task.json'), 'utf8')) as unknown);
    if (!head || !head.activeAuthorityRef || !checked.ok || checked.value.taskId !== taskId) throw new Error('shared-control-unavailable');
    this.head = head;
    this.mapping = checked.value;
  }

  private write(changes: Pick<ControlRecordV02, 'mode' | 'holdRef' | 'holdEventDigest'>): void {
    const next = { ...this.head, ...changes, controlVersion: this.head.controlVersion + 1, epoch: this.head.epoch + 1 };
    if (!Number.isSafeInteger(next.controlVersion) || !Number.isSafeInteger(next.epoch)) throw new Error('shared-control-exhausted');
    writeJsonAtomic(this.state.statePath(this.taskId, 'control.json'), next);
    this.head = next;
  }

  private hold(request: ApprovalRequestRecord, event: unknown): { holdRef: string; holdEventDigest: string } {
    const checked = validateDecisionEvent(event, this.profile);
    if (
      !checked.ok ||
      checked.value.type !== 'approval-request-created' ||
      checked.value.outcome !== 'pending' ||
      checked.value.taskId !== this.taskId ||
      request.repositoryId !== this.mapping.repositoryId ||
      request.workspaceId !== this.mapping.workspaceId ||
      checked.value.decisionId !== request.decisionId ||
      checked.value.runId !== request.createdRunId
    )
      throw new Error('shared-event-unavailable');
    const holdEventDigest = computeCanonicalSha256(checked.value);
    return { holdRef: `uc05-${computeCanonicalSha256({ request, holdEventDigest }).slice(7)}`, holdEventDigest };
  }

  private storedHold(request: ApprovalRequestRecord): { holdRef: string; holdEventDigest: string } {
    const events = readEvents(this.storageDir, this.taskId);
    if (events.safe.outcome !== 'ok' || !events.value) throw new Error('shared-event-unavailable');
    const matches = events.value.filter(event => event.type === 'approval-request-created' && event.decisionId === request.decisionId);
    if (matches.length !== 1) throw new Error('shared-event-unavailable');
    return this.hold(request, matches[0]);
  }

  private request(decisionId: string): ApprovalRequestRecord {
    const checked = validateApprovalRequestRecord(JSON.parse(readFileSync(join(decisionDir(this.storageDir, decisionId), 'request.json'), 'utf8')) as unknown);
    if (!checked.ok || checked.value.taskId !== this.taskId) throw new Error('shared-request-unavailable');
    return checked.value;
  }

  private assertOwned(request: ApprovalRequestRecord): void {
    const owned = this.storedHold(request);
    if ((this.head.mode !== 'paused' && this.head.mode !== 'rejected') || this.head.holdRef !== owned.holdRef || this.head.holdEventDigest !== owned.holdEventDigest)
      throw new Error('shared-hold-conflict');
  }

  pause(request: ApprovalRequestRecord, event: unknown, previousDecisionId?: string): void {
    const owned = this.hold(request, event);
    if (previousDecisionId !== undefined) this.assertOwned(this.request(previousDecisionId));
    else if (this.head.mode !== 'runnable' || this.head.holdRef !== null) throw new Error('shared-hold-conflict');
    this.write({ mode: 'paused', ...owned });
  }

  resolution(request: ApprovalRequestRecord, approved: boolean): () => void {
    this.assertOwned(request);
    if (approved && this.head.activeClaimId !== null) throw new Error('shared-claim-outstanding');
    return () => this.write(approved ? { mode: 'runnable', holdRef: null, holdEventDigest: null } : { mode: 'rejected', holdRef: this.head.holdRef, holdEventDigest: this.head.holdEventDigest });
  }

  direction(control: ApprovalTaskControl, direction: DeveloperDirection): () => void {
    if (direction.direction === 'end') {
      return () => this.write({ mode: 'ended', holdRef: this.head.holdRef, holdEventDigest: this.head.holdEventDigest });
    }
    if (control.mode !== 'rejected' || this.head.mode !== 'rejected') throw new Error('shared-direction-ineligible');
    const events = readEvents(this.storageDir, this.taskId);
    const decisionId = events.value?.filter(event => event.type === 'human-resolution-recorded').at(-1)?.decisionId;
    if (!decisionId || events.safe.outcome !== 'ok') throw new Error('shared-resolution-unavailable');
    this.assertOwned(this.request(decisionId));
    if (this.head.activeClaimId !== null) throw new Error('shared-claim-outstanding');
    return () => this.write({ mode: 'runnable', holdRef: null, holdEventDigest: null });
  }
}

/** One nonblocking lock attempt; failure never steals an async claim's live lock. */
export function withApprovalJournal<T>(
  store: DurableStore | undefined,
  real: boolean,
  taskId: string | undefined,
  storageDir: string,
  profile: PolicyProfile,
  operation: (journal?: ApprovalJournalControl) => StoreResponse<T>,
  journalRequired = true,
): StoreResponse<T> {
  if (!real) return operation();
  if (!taskId || !isSafeStorageId(taskId)) return makeFailure('unknown', 1, 'invalid', 'invalid-mutation-identity');
  if (!store) return operation();
  try {
    const result = withSynchronousTaskLock(store, taskId, state =>
      operation(journalRequired && state.hasCanonicalState ? new ApprovalJournalControl(state.storage, taskId, storageDir, profile) : undefined),
    );
    return result.status === 'acquired' ? result.value : makeFailure(taskId, 1, 'unavailable', 'shared-control-busy-or-unavailable');
  } catch {
    return makeFailure(taskId, 1, 'unavailable', 'shared-control-unavailable');
  }
}

/** One nonblocking selected task lock; consumer exceptions propagate after token/inode guarded release. */
export function withSynchronousTaskLock<T>(
  store: DurableStore,
  taskId: string,
  use: (state: Readonly<{ storage: StatePortStore; hasCanonicalState: boolean }>) => T,
): Readonly<{ status: 'acquired'; value: T } | { status: 'unavailable' }> {
  if (!isSafeStorageId(taskId)) return { status: 'unavailable' };
  const state = new StatePortStore(store);
  const path = join(store.lockDir, `uc03v02-${taskId}.lock`);
  let fd: number;
  let hasCanonicalState = false;
  try {
    const task = lstatSync(state.statePath(taskId, 'task.json'), { throwIfNoEntry: false });
    const head = lstatSync(state.statePath(taskId, 'control.json'), { throwIfNoEntry: false });
    hasCanonicalState = !!(task || head);
    if (task?.isSymbolicLink() || head?.isSymbolicLink()) throw new Error('shared-control-unavailable');
    const base = realpathSync(store.baseDir);
    const requireContained = (directory: string): void => {
      const selected = relative(base, realpathSync(directory));
      if (selected.startsWith('..') || isAbsolute(selected)) throw new Error('shared-control-path-refused');
    };
    if (hasCanonicalState) requireContained(dirname(state.statePath(taskId, 'task.json')));
    mkdirSync(store.lockDir, { recursive: true });
    requireContained(store.lockDir);
    fd = openSync(path, 'wx', 0o600);
  } catch {
    return { status: 'unavailable' };
  }
  const token = randomUUID();
  const identity = fstatSync(fd);
  const release = (): void => {
    const current = lstatSync(path, { throwIfNoEntry: false });
    if (current && current.ino === identity.ino && current.dev === identity.dev) {
      const payload: unknown = JSON.parse(readFileSync(path, 'utf8'));
      if (dataString(payload, 'token') === token) unlinkSync(path);
    }
  };
  try {
    writeFileSync(fd, JSON.stringify({ pid: process.pid, token, createdAt: Date.now() }));
    fsyncSync(fd);
    const task = lstatSync(state.statePath(taskId, 'task.json'), { throwIfNoEntry: false });
    const head = lstatSync(state.statePath(taskId, 'control.json'), { throwIfNoEntry: false });
    if (task?.isSymbolicLink() || head?.isSymbolicLink()) throw new Error('shared-control-unavailable');
    hasCanonicalState = !!(task || head);
  } catch {
    closeSync(fd);
    release();
    return { status: 'unavailable' };
  }
  try {
    return { status: 'acquired', value: use({ storage: state, hasCanonicalState }) };
  } finally {
    closeSync(fd);
    release();
  }
}

const REQUEST_NAMESPACE = 'selected-task-request-intents/1';
const namespacePath = (dir: string) => join(dir, 'request-namespace.json');
const requestIndexPath = (dir: string, taskId: string) => join(taskDir(dir, taskId), 'request-intents.json');
type RequestIntent = Readonly<{ decisionId: string; requestDigest: string }>;

function boundedJson(path: string): unknown {
  const stat = lstatSync(path, { throwIfNoEntry: false });
  if (!stat) return null;
  if (!stat.isFile() || stat.nlink !== 1 || stat.size > 4 * 1024 * 1024) throw new Error('approval-index-unavailable');
  return JSON.parse(readFileSync(path, 'utf8')) as unknown;
}

/** A new empty store may establish completeness. Existing legacy decisions are never reindexed. */
function ensureRequestIndex(dir: string, taskId: string): boolean {
  let marker = boundedJson(namespacePath(dir));
  if (marker === null) {
    const decisions = join(dir, 'decisions');
    if (lstatSync(decisions, { throwIfNoEntry: false }) && readdirSync(decisions).length) return false;
    marker = { protocol: REQUEST_NAMESPACE };
    writeJsonAtomic(namespacePath(dir), marker);
  }
  if (computeCanonicalSha256(marker) !== computeCanonicalSha256({ protocol: REQUEST_NAMESPACE })) throw new Error('approval-index-unavailable');
  if (boundedJson(requestIndexPath(dir, taskId)) === null) {
    // Never reconstruct completeness in a task namespace that already existed.
    if (lstatSync(taskDir(dir, taskId), { throwIfNoEntry: false })) return false;
    writeJsonAtomic(requestIndexPath(dir, taskId), { protocol: REQUEST_NAMESPACE, taskId, intents: [] });
  }
  return true;
}

/** Complete selected-task intent namespace; absence/legacy/corruption never means an empty index. */
export function readApprovalRequestIntents(dir: string, taskId: string): readonly RequestIntent[] | null {
  const marker = boundedJson(namespacePath(dir));
  if (computeCanonicalSha256(marker) !== computeCanonicalSha256({ protocol: REQUEST_NAMESPACE })) return null;
  const raw = boundedJson(requestIndexPath(dir, taskId));
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const record = raw as Record<string, unknown>;
  if (Object.keys(record).sort().join(',') !== 'intents,protocol,taskId' || record['protocol'] !== REQUEST_NAMESPACE || record['taskId'] !== taskId || !Array.isArray(record['intents'])) return null;
  const ids = new Set<string>();
  const intents: RequestIntent[] = [];
  for (const value of record['intents'] as unknown[]) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
    const row = value as Record<string, unknown>;
    if (
      Object.keys(row).sort().join(',') !== 'decisionId,requestDigest' ||
      typeof row['decisionId'] !== 'string' ||
      !isSafeId(row['decisionId']) ||
      ids.has(row['decisionId']) ||
      typeof row['requestDigest'] !== 'string' ||
      !/^sha256:[a-f0-9]{64}$/u.test(row['requestDigest'])
    )
      return null;
    ids.add(row['decisionId']);
    intents.push({ decisionId: row['decisionId'], requestDigest: row['requestDigest'] });
  }
  return intents;
}

/** Caller holds the task lock. The intent precedes any global decision-directory publication. */
export function recordApprovalRequestIntent(dir: string, request: ApprovalRequestRecord): void {
  if (!ensureRequestIndex(dir, request.taskId)) return; // Legacy writes remain compatible; recovery remains unavailable.
  const intents = readApprovalRequestIntents(dir, request.taskId);
  if (!intents) throw new Error('approval-index-unavailable');
  const intent = { decisionId: request.decisionId, requestDigest: computeCanonicalSha256(request) };
  const prior = intents.find(row => row.decisionId === request.decisionId);
  if (prior && computeCanonicalSha256(prior) !== computeCanonicalSha256(intent)) throw new Error('approval-index-conflict');
  if (!prior) writeJsonAtomic(requestIndexPath(dir, request.taskId), { protocol: REQUEST_NAMESPACE, taskId: request.taskId, intents: [...intents, intent] });
}

/** Private initialization body for the already-held selected task lock. */
export function loadApprovalTaskControlLocked(dir: string, store: DurableStore | undefined, taskId: string): StoreResponse<ApprovalTaskControl> {
  const res = readStoredTaskControl(dir, taskId);
  if (res.safe.safeReasonCode !== 'control-not-found') return res;
  const initial = initialControl(taskId, initialControlMapping(store, taskId, undefined));
  if (initial.value !== null) {
    ensureRequestIndex(dir, taskId);
    writeJsonAtomic(join(taskDir(dir, taskId), 'control.json'), initial.value);
  }
  return initial;
}

/** Metadata-only A observer: acquisition/validation failures never invoke the consumer. */
export function observeWorkspaceOperation<T>(facts: Issued | undefined, use: () => T): Readonly<{ status: 'observed'; value: T } | { status: 'unavailable' }> {
  const unavailable = { status: 'unavailable' } as const;
  if (!facts?.operation || facts.observation || typeof use !== 'function' || isAsyncFunction(use)) return unavailable;
  const result = withSynchronousTaskLock(facts.store, facts.binding.taskId, ({ storage }) => {
    try {
      const current = readWorkspaceObservation(facts.store, facts.binding, storage);
      const h = current.head;
      if (current.bound !== facts.bound || h.mode !== 'active' || h.recipient !== facts.recipient || h.generation !== facts.generation || !same(h.pending, facts.operation)) return unavailable;
    } catch {
      return unavailable;
    }
    const value = use();
    if ((typeof value === 'object' && value !== null) || typeof value === 'function') {
      if ('then' in value) return unavailable;
    }
    return { status: 'observed' as const, value };
  });
  return result.status === 'acquired' ? result.value : unavailable;
}
