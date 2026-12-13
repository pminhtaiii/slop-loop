import { replayCommittedTerminal, observeCommittedTerminal } from './workspace-authority-terminal.ts';
import { locked } from './workspace-authority-storage.ts';
import { StatePortStore } from './state-port-v02-storage.ts';
/** `selected-workspace-recovery/1` slice A under the strict task lock. Only process-local handles carry authority; checksums detect drift. */
export type {
  WorkspaceModeV1,
  WorkspaceAuthorityBinding,
  WorkspaceOperationRequest,
  WorkspaceTerminalFacts,
  WorkspacePendingOperation,
  WorkspaceAuthorityView,
  WorkspaceRecipientHandle,
  WorkspaceOperationHandle,
  WorkspaceRefusalReason,
  WorkspaceAuthorityFailure,
  WorkspaceAuthorityResult,
  WorkspaceSuccessorResult,
  WorkspaceEffectRecipientIdentity,
} from './workspace-authority-records.ts';
import type {
  WorkspaceAuthorityBinding,
  WorkspaceOperationRequest,
  WorkspaceTerminalFacts,
  WorkspaceRecipientHandle,
  WorkspaceOperationHandle,
  WorkspaceAuthorityResult,
  WorkspaceSuccessorResult,
  WorkspaceEffectRecipientIdentity,
} from './workspace-authority-records.ts';
import type { Viewed, WithHandle, Committed, Handle, Binding, View, Failure, Result, Reason, Pending, Issued, Step, Out } from './workspace-authority-records.ts';
import { observeWorkspaceOperation } from './approval-journal-control.ts';
import { randomUUID } from 'node:crypto';
import { computeCanonicalSha256 } from '../../contracts/foundation/uc03.ts';
import { isSafeStorageId, type DurableStore } from '../store.ts';
import { withRecoveryBinding, readLockedRecoveryEligibility, type WorkspaceRecoveryReader, type RecoveryReaderFacts } from './workspace-recovery-eligibility.ts';
export { createWorkspaceRecoveryReader, type WorkspaceRecoveryReader, type WorkspaceRecoveryInput } from './workspace-recovery-eligibility.ts';
import {
  refuse,
  shape,
  isObject,
  digest,
  kind,
  count,
  resources,
  same,
  opFile,
  trFile,
  validBinding,
  validOperation,
  validTerminal,
  type Head,
  type Context,
  type Stored,
  type Operation,
  type Transition,
} from './workspace-authority-records.ts';

const HEAD = 'workspace-authority.json';
const COMMITTED = 'committed' as const;
const REPLAYED = 'replayed' as const;
const refused = (reason: Reason): Failure => ({ status: 'refused', reason });
const issued = new WeakMap<object, Issued>();

function viewOf(ctx: Context, head: Head = ctx.head?.content ?? refuse('absent')): View {
  return structuredClone({ ...head, tail: head === ctx.head?.content ? ctx.tail.kind : 'none' });
}

function bindingStep<R>(store: DurableStore, binding: Binding, step: Step<R>, absent?: (ctx: Context, pinned: Issued) => Promise<R>): Out<R> {
  if (!validBinding(binding)) return Promise.resolve(refused('invalid-input'));
  const facts: Issued = { store, binding: structuredClone(binding), recipient: '', generation: 0 };
  return locked(store, facts.binding, ctx => {
    const pinned = { ...facts, bound: ctx.bound, image: ctx.image };
    return ctx.head ? step(ctx, ctx.head.content, pinned) : absent ? absent(ctx, pinned) : refuse('absent');
  });
}

function handleStep<R>(handle: unknown, operation: boolean, step: Step<R>): Out<R> {
  const facts = isObject(handle) ? issued.get(handle) : undefined;
  if (!facts || !facts.operation !== !operation) return Promise.resolve(refused('unauthentic-handle'));
  return locked(facts.store, facts.binding, ctx => {
    const head = (ctx.head ?? refuse('corrupt')).content;
    if (operation) return step(ctx, head, facts);
    if (head.recipient !== facts.recipient || head.generation !== facts.generation) refuse('stale');
    return ctx.tail.kind === 'none' ? step(ctx, head, facts) : refuse('tail-unresolved');
  });
}

const nextHead = (head: Head, change: Partial<Head>): Head => ({ ...head, ...change, revision: head.revision + 1 });
const applyTransition = (head: Head, { content: { to }, checksum }: Stored<Transition>): Head =>
  nextHead(head, { generation: to.generation, recipient: to.recipient, mode: 'attached-held', lastTransition: { generation: to.generation, checksum } });
const writeHead = async (ctx: Context, head: Head) => viewOf(ctx, (await ctx.put(HEAD, head)).content);

const issue = <T extends object>(handle: T, facts: Issued): T => (issued.set(Object.freeze(handle), facts), handle);

function newRecipient(facts: Issued, generation: number) {
  const { binding } = facts;
  const recipient = `recipient-${randomUUID()}`;
  return {
    recipient,
    handle: issue<WorkspaceRecipientHandle>(
      { kind: 'workspace-recipient', taskId: binding.taskId, generation },
      { ...facts, recipient, generation, origin: generation === 1 ? 'initial' : 'state-only-successor' },
    ),
  };
}

/** Generation 1 for a validated origin with no records. */
export function initializeWorkspaceAuthority(store: DurableStore, binding: Binding): Committed<WithHandle> {
  const exists = () => refuse('exists');
  return bindingStep<Awaited<Committed<WithHandle>>>(store, binding, exists, async (ctx, facts) => {
    const { recipient, handle } = newRecipient(facts, 1);
    return { status: COMMITTED, view: await writeHead(ctx, { generation: 1, revision: 1, mode: 'active', recipient, pending: null, lastTransition: null }), handle };
  });
}

export function readWorkspaceAuthority(store: DurableStore, binding: Binding): Viewed<'observed'> {
  return bindingStep(store, binding, async ctx => ({ status: 'observed' as const, view: viewOf(ctx) }));
}

/** Persists the pending operation before returning its handle. */
export function beginWorkspaceOperation(handle: WorkspaceRecipientHandle, request: WorkspaceOperationRequest): Committed<{ operation: WorkspaceOperationHandle }> {
  const allowed = issued.get(handle)?.binding.resources;
  if (allowed && !shape({ kind, payloadDigest: digest, resources: resources(Object.values(allowed)) })(request)) return Promise.resolve(refused('invalid-input'));
  const pinned = structuredClone(request);
  return handleStep(handle, false, async (ctx, head, facts) => {
    const { generation, binding } = facts;
    if (head.pending) refuse('pending');
    if (head.mode !== 'active') refuse(head.mode === 'freezing' ? 'frozen' : 'not-active');
    const pending = { ...pinned, operationId: `op-${randomUUID()}`, generation };
    await ctx.put(HEAD, nextHead(head, { pending }));
    const operation = issue<WorkspaceOperationHandle>({ kind: 'workspace-operation', taskId: binding.taskId, operationId: pending.operationId, generation }, { ...facts, operation: pending });
    return { status: COMMITTED, operation };
  });
}

/** Terminal record, then head clear; exact repeats replay, others conflict. */
export function endWorkspaceOperation(handle: WorkspaceOperationHandle, terminal: WorkspaceTerminalFacts): Viewed {
  return finishWorkspaceOperation(handle, terminal, false);
}

function finishWorkspaceOperation(handle: WorkspaceOperationHandle | WorkspaceRecoveryObservationHandle, terminal: WorkspaceTerminalFacts, observation: boolean): Viewed {
  if (!validTerminal(terminal)) return Promise.resolve(refused(issued.has(handle) ? 'invalid-input' : 'unauthentic-handle'));
  const outcome = structuredClone(terminal);
  return handleStep(handle, true, async (ctx, head, facts) => {
    if (!!facts.observation !== observation) refuse('unauthentic-handle');
    const operation = facts.operation ?? refuse('unauthentic-handle');
    if (head.pending?.operationId !== operation.operationId) {
      const ended = await ctx.read<Operation>(opFile(operation.operationId), validOperation);
      if (!ended || head.generation !== operation.generation || !same(ended.content.operation, operation)) refuse('stale');
      return same(ended?.content.terminal, outcome) ? { status: REPLAYED, view: viewOf(ctx) } : refuse('conflict');
    }
    const torn = ctx.tail.kind === 'operation-terminal' ? ctx.tail.record : null;
    if (!same(head.pending, operation) || (torn && !same(torn.content.terminal, outcome))) refuse(torn ? 'conflict' : 'corrupt');
    if (!torn) await ctx.put<Operation>(opFile(operation.operationId), { operation, terminal: outcome });
    return { status: torn ? REPLAYED : COMMITTED, view: await writeHead(ctx, nextHead(head, { pending: null })) };
  });
}

/** Observe the exact committed terminal without clearing pending or issuing a recipient. */
export function readWorkspaceOperationTerminal(
  store: DurableStore,
  binding: WorkspaceAuthorityBinding,
  operationId: string,
): Promise<WorkspaceAuthorityResult<Readonly<{ operation: Pending; terminal: WorkspaceTerminalFacts }>, 'observed'>> {
  if (!isSafeStorageId(operationId)) return Promise.resolve(refused('invalid-input'));
  return bindingStep(store, binding, async (ctx, head) => {
    return observeCommittedTerminal(ctx, head, operationId);
  });
}

/** Acknowledges only the fixed, already committed A terminal; never issues a handle or invents an outcome. */
export function replayWorkspaceOperationTerminal(
  store: DurableStore,
  binding: WorkspaceAuthorityBinding,
  operationId: string,
): Promise<WorkspaceAuthorityResult<Readonly<{ view: View; operation: Pending; terminal: WorkspaceTerminalFacts }>, 'replayed'>> {
  if (!isSafeStorageId(operationId)) return Promise.resolve(refused('invalid-input'));
  return bindingStep(store, binding, async (ctx, head) => {
    return replayCommittedTerminal(ctx, head, binding, operationId);
  });
}

/** Restorer entry: replays any tail, then closes begin; pending work stays pending. */
export function freezeWorkspaceAuthority(store: DurableStore, binding: Binding): Viewed {
  return bindingStep(store, binding, async (ctx, head) => {
    const tail = ctx.tail;
    const resolved = tail.kind === 'none' ? head : tail.kind === 'operation-terminal' ? { ...head, pending: null } : applyTransition(head, tail.record);
    if (resolved.mode === 'freezing' && tail.kind === 'none') return { status: REPLAYED, view: viewOf(ctx) };
    return { status: COMMITTED, view: await writeHead(ctx, { ...resolved, mode: 'freezing', revision: head.revision + 1 }) };
  });
}

/** CAS a frozen idle `expected` generation to + 1; exact repeats replay without a handle. */
export function issueWorkspaceSuccessor(store: DurableStore, binding: Binding, request: Readonly<{ expected: number; evidenceDigest: string }>): Promise<WorkspaceSuccessorResult> {
  if (!shape({ expected: count, evidenceDigest: digest })(request)) return Promise.resolve(refused('invalid-input'));
  const { evidenceDigest, expected: generation } = request;
  return bindingStep<Exclude<WorkspaceSuccessorResult, Failure>>(store, binding, async (ctx, head, facts) => {
    return successorStep(ctx, head, facts, generation, evidenceDigest);
  });
}

async function successorStep(ctx: Context, head: Head, facts: Issued, generation: number, evidenceDigest: string): Promise<Exclude<WorkspaceSuccessorResult, Failure>> {
  const last = ctx.transition?.content;
  if (ctx.tail.kind !== 'none') refuse('tail-unresolved');
  if (last?.to.generation === head.generation && last.from.generation === generation) {
    return last.evidenceDigest === evidenceDigest ? { status: 'replayed', view: viewOf(ctx) } : refuse('conflict');
  }
  if (head.pending) refuse('pending');
  if (head.mode !== 'freezing') refuse('not-frozen');
  if (head.generation !== generation) refuse('stale');
  const to = generation + 1;
  if (!Number.isSafeInteger(to)) refuse('exhausted');
  const { recipient, handle } = newRecipient(facts, to);
  const record = await ctx.put<Transition>(trFile(to), {
    from: { generation, revision: head.revision, head: (ctx.head ?? refuse('absent')).checksum },
    to: { generation: to, recipient },
    evidenceDigest,
  });
  return { status: 'committed', view: await writeHead(ctx, applyTransition(head, record)), handle };
}

/** State only: B/C must revalidate enforcement before effects. */
export function activateWorkspaceRecipient(handle: WorkspaceRecipientHandle): Viewed<'committed'> {
  const recovery = issued.get(handle)?.recovery;
  if (recovery) return activateEligibleWorkspaceRecipient(handle, recovery.digest);
  return handleStep(handle, false, async (ctx, head) => {
    if (head.pending) refuse('pending');
    if (head.mode !== 'attached-held') refuse('not-held');
    return { status: COMMITTED, view: await writeHead(ctx, nextHead(head, { mode: 'active' })) };
  });
}

export type WorkspaceRecoveryObservationHandle = Handle<'workspace-recovery-observation', { operationId: string }>;
export function beginWorkspaceRecoveryObservation(handle: WorkspaceRecipientHandle): Committed<{ observation: WorkspaceRecoveryObservationHandle }> {
  return handleStep(handle, false, async (ctx, head, facts) => {
    if (head.mode !== 'attached-held') refuse('not-held');
    if (head.pending) refuse('pending');
    const operation: Pending = {
      kind: 'recovery-observation',
      payloadDigest: computeCanonicalSha256({ binding: facts.binding, purpose: 'original-bytes-anchor-launch-closure' }),
      resources: Object.values(facts.binding.resources),
      operationId: 'observation-' + randomUUID(),
      generation: facts.generation,
    };
    await ctx.put(HEAD, nextHead(head, { pending: operation }));
    const observation = issue<WorkspaceRecoveryObservationHandle>(
      { kind: 'workspace-recovery-observation', taskId: facts.binding.taskId, generation: facts.generation, operationId: operation.operationId },
      { ...facts, operation, observation: true },
    );
    return { status: COMMITTED, observation };
  });
}

/** B may consume only this separate read-only purpose; it is never a normal operation handle. */
export function readWorkspaceRecoveryObservation(handle: WorkspaceRecoveryObservationHandle): Promise<Result<{ binding: Binding; operation: Pending }, 'observed'>> {
  return handleStep(handle, true, async (ctx, head, facts) => {
    if (!facts.observation) refuse('unauthentic-handle');
    if (head.mode !== 'attached-held' || head.generation !== facts.generation || head.recipient !== facts.recipient || !same(head.pending, facts.operation) || ctx.tail.kind !== 'none')
      refuse('stale');
    return { status: 'observed' as const, binding: structuredClone(facts.binding), operation: structuredClone(facts.operation ?? refuse('corrupt')) };
  });
}

export function endWorkspaceRecoveryObservation(handle: WorkspaceRecoveryObservationHandle, terminal: WorkspaceTerminalFacts): Viewed {
  return finishWorkspaceOperation(handle, terminal, true);
}

async function recoveryStep<T>(reader: WorkspaceRecoveryReader, step: (facts: RecoveryReaderFacts) => Out<T>): Out<T> {
  let entered = false;
  try {
    return (
      (await withRecoveryBinding(reader, facts => {
        entered = true;
        return step(facts);
      })) ?? refused('ineligible')
    );
  } catch {
    return entered ? { status: 'uncertain', reason: 'write-outcome-unknown' } : refused('ineligible');
  }
}

/** Check complete canonical facts under the task owner before any freeze or host effect. */
export function preflightWorkspaceRecoveryEligibility(reader: WorkspaceRecoveryReader): Promise<boolean> {
  return withRecoveryBinding(reader, facts => new StatePortStore(facts.store, facts.binding.taskId).locked(facts.binding.taskId, () => readLockedRecoveryEligibility(facts))).then(
    result => result !== null,
  );
}

export function readWorkspaceRecoveryEligibility(reader: WorkspaceRecoveryReader): Promise<Result<{ eligibilityDigest: string; headChecksum: string; generation: number }, 'observed'>> {
  return recoveryStep(reader, facts =>
    bindingStep(facts.store, facts.binding, async (ctx, head) => {
      if (head.mode !== 'freezing' || head.pending || ctx.tail.kind !== 'none') refuse('ineligible');
      const eligibilityDigest = (await readLockedRecoveryEligibility(facts)) ?? refuse('ineligible');
      return { status: 'observed' as const, eligibilityDigest, headChecksum: (ctx.head ?? refuse('absent')).checksum, generation: head.generation };
    }),
  );
}

export interface EligibleWorkspaceSuccessorRequest {
  readonly expectedGeneration: number;
  readonly expectedHeadChecksum: string;
  readonly expectedEligibilityDigest: string;
  readonly evidenceDigest: string;
}

/** Fixed eligibility and head CAS in A's single task-lock section, before any successor write. */
export function issueEligibleWorkspaceSuccessor(reader: WorkspaceRecoveryReader, request: EligibleWorkspaceSuccessorRequest): Promise<WorkspaceSuccessorResult> {
  if (!shape({ expectedGeneration: count, expectedHeadChecksum: digest, expectedEligibilityDigest: digest, evidenceDigest: digest })(request)) return Promise.resolve(refused('invalid-input'));
  const pinned = structuredClone(request);
  return recoveryStep(reader, facts =>
    bindingStep<Exclude<WorkspaceSuccessorResult, Failure>>(facts.store, facts.binding, async (ctx, head, issuedFacts) => {
      if (ctx.tail.kind !== 'none') refuse('tail-unresolved');
      const eligibility = (await readLockedRecoveryEligibility(facts)) ?? refuse('ineligible');
      if (eligibility !== pinned.expectedEligibilityDigest) refuse('ineligible');
      const evidence = computeCanonicalSha256(pinned);
      if (ctx.transition?.content.from.generation === pinned.expectedGeneration && ctx.transition.content.evidenceDigest === evidence) return { status: REPLAYED, view: viewOf(ctx) };
      if (ctx.head?.checksum !== pinned.expectedHeadChecksum) refuse('stale');
      const result = await successorStep(ctx, head, issuedFacts, pinned.expectedGeneration, evidence);
      if (result.status === 'committed') issued.set(result.handle, { ...(issued.get(result.handle) ?? refuse('corrupt')), origin: 'eligible-successor', recovery: { reader, digest: eligibility } });
      return result;
    }),
  );
}

/** Rechecks the complete current read-set; a later writer leaves the recipient held. */
export function activateEligibleWorkspaceRecipient(handle: WorkspaceRecipientHandle, expectedEligibilityDigest: string): Viewed<'committed'> {
  const recovery = issued.get(handle)?.recovery;
  if (!recovery) return Promise.resolve(refused('unauthentic-handle'));
  if (expectedEligibilityDigest !== recovery.digest) return Promise.resolve(refused('stale'));
  return recoveryStep(recovery.reader, facts =>
    handleStep(handle, false, async (ctx, head) => {
      if (head.mode !== 'attached-held') refuse('not-held');
      if (head.pending) refuse('pending');
      if ((await readLockedRecoveryEligibility(facts)) !== expectedEligibilityDigest) refuse('ineligible');
      return { status: COMMITTED, view: await writeHead(ctx, nextHead(head, { mode: 'active' })) };
    }),
  );
}

/** Authenticates the exact issued recipient and returns detached facts only. */
export function inspectWorkspaceEffectRecipient(
  handle: WorkspaceRecipientHandle,
  store: DurableStore,
  binding: WorkspaceAuthorityBinding,
): Promise<WorkspaceAuthorityResult<{ identity: WorkspaceEffectRecipientIdentity }, 'observed'>> {
  const facts = issued.get(handle);
  if (!facts || facts.operation) return Promise.resolve(refused('unauthentic-handle'));
  if (facts.store !== store || !validBinding(binding) || !same(facts.binding, binding)) return Promise.resolve(refused('foreign'));
  return handleStep(handle, false, async (ctx, head) => {
    if (ctx.bound !== facts.bound || !facts.image || !facts.origin) return refuse('foreign');
    return { status: 'observed' as const, identity: structuredClone({ image: facts.image, profileDigest: facts.binding.profile, origin: facts.origin, mode: head.mode }) };
  });
}

/** Metadata/cancellation only: one fresh synchronous task-lock observation, never an effect scope. */
export function withWorkspaceOperationObservation<T>(handle: WorkspaceOperationHandle, use: () => T): Readonly<{ status: 'observed'; value: T } | { status: 'unavailable' }> {
  return observeWorkspaceOperation(issued.get(handle), use);
}
