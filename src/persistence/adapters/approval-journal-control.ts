/** Synchronous approval mutations share the production journal's cross-process task lock. */
import { randomUUID } from 'node:crypto';
import { closeSync, fsyncSync, fstatSync, lstatSync, mkdirSync, openSync, readFileSync, realpathSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, relative } from 'node:path';
import type { StoreResponse } from '../../approvals/service-data.ts';
import { plainContextData } from '../../approvals/service-context.ts';
import type { ApprovalRequestRecord, ApprovalTaskControl, DeveloperDirection, PolicyProfile } from '../../contracts/approvals/contracts.ts';
import { validateApprovalRequestRecord, validateDecisionEvent } from '../../contracts/approvals/contracts.ts';
import { computeCanonicalSha256, validateTaskState } from '../../contracts/foundation/uc03.ts';
import type { DurableStore } from '../store.ts';
import { isSafeStorageId } from '../store.ts';
import { readEvents } from './approval-events.ts';
import { decisionDir, makeFailure, writeJsonAtomic } from './approval-types.ts';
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
    return makeFailure(taskId, 1, 'unavailable', 'shared-control-busy-or-unavailable');
  }
  const token = randomUUID();
  const identity = fstatSync(fd);
  try {
    writeFileSync(fd, JSON.stringify({ pid: process.pid, token, createdAt: Date.now() }));
    fsyncSync(fd);
    const task = lstatSync(state.statePath(taskId, 'task.json'), { throwIfNoEntry: false });
    const head = lstatSync(state.statePath(taskId, 'control.json'), { throwIfNoEntry: false });
    if (task?.isSymbolicLink() || head?.isSymbolicLink()) throw new Error('shared-control-unavailable');
    hasCanonicalState = !!(task || head);
    return operation(journalRequired && hasCanonicalState ? new ApprovalJournalControl(state, taskId, storageDir, profile) : undefined);
  } catch {
    return makeFailure(taskId, 1, 'unavailable', 'shared-control-unavailable');
  } finally {
    closeSync(fd);
    const current = lstatSync(path, { throwIfNoEntry: false });
    if (current && current.ino === identity.ino && current.dev === identity.dev) {
      const payload: unknown = JSON.parse(readFileSync(path, 'utf8'));
      if (dataString(payload, 'token') === token) unlinkSync(path);
    }
  }
}
