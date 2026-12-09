/** `selected-workspace-recovery/1` slice A under the strict task lock. Only process-local handles carry authority; checksums detect drift. */
import { randomUUID } from 'node:crypto';
import { existsSync, lstatSync } from 'node:fs';
import { readdir, readFile, realpath } from 'node:fs/promises';
import { join } from 'node:path';
import { computeCanonicalSha256 } from '../../contracts/foundation/uc03.ts';
import { isSafeStorageId, type DurableStore } from '../store.ts';
import { StatePortStore } from './state-port-v02-storage.ts';

const PROTOCOL = 'selected-workspace-recovery/1';
const HEAD = 'workspace-authority.json';
const MODES = ['active', 'freezing', 'attached-held'] as const;
const TERMINALS = ['succeeded', 'failed', 'aborted'] as const;
const ID_KEYS = ['taskId', 'runId', 'workspaceId'] as const;
const DIGEST_KEYS = ['w1', 'criteria', 'check', 'config', 'limits', 'profile'] as const;
const TEXT_KEYS = ['repositoryId', 'workingRoot', 'image', 'platform'] as const;
type BindingKey = (typeof ID_KEYS | typeof DIGEST_KEYS | typeof TEXT_KEYS)[number];

/** Workspace (not UC-05) modes; begin needs `active`. */
export type WorkspaceModeV1 = (typeof MODES)[number];
export type WorkspaceAuthorityBinding = Readonly<Record<BindingKey, string> & { daemon: Readonly<{ endpoint: string; identity: string }>; resources: Readonly<Record<string, string>> }>;
export type WorkspaceOperationRequest = Readonly<{ kind: string; payloadDigest: string; resources: readonly string[] }>;
export type WorkspaceTerminalFacts = Readonly<{ status: (typeof TERMINALS)[number]; evidenceDigest: string }>;
export type WorkspacePendingOperation = WorkspaceOperationRequest & Readonly<{ operationId: string; generation: number }>;
type Link = Readonly<{ generation: number; checksum: string }>;
type Head = Readonly<{ generation: number; revision: number; mode: WorkspaceModeV1; recipient: string; pending: Pending | null; lastTransition: Link | null }>;
/** Authority-free copy; `tail` names a committed record whose head update is due. */
export type WorkspaceAuthorityView = Head & Readonly<{ tail: 'none' | 'operation-terminal' | 'transition' }>;
type Handle<K, X = unknown> = Readonly<{ kind: K; taskId: string; generation: number } & X>;
export type WorkspaceRecipientHandle = Handle<'workspace-recipient'>;
export type WorkspaceOperationHandle = Handle<'workspace-operation', { operationId: string }>;
type StateRefusal = 'frozen' | 'not-active' | 'not-frozen' | 'not-held' | 'pending' | 'tail-unresolved' | 'exists' | 'absent';
export type WorkspaceRefusalReason = StateRefusal | 'invalid-input' | 'unauthentic-handle' | 'foreign' | 'corrupt' | 'stale' | 'conflict' | 'exhausted';
/** `refused` wrote nothing; `uncertain`: re-read. */
export type WorkspaceAuthorityFailure = Readonly<{ status: 'refused'; reason: Reason } | { status: 'uncertain'; reason: 'write-outcome-unknown' }>;
export type WorkspaceAuthorityResult<T, S extends string = 'committed' | 'replayed'> = (Readonly<{ status: S }> & T) | Failure;
type Viewed<S extends string = 'committed' | 'replayed'> = Promise<Result<Readonly<{ view: View }>, S>>;
type WithHandle = Readonly<{ view: View; handle: WorkspaceRecipientHandle }>;
type Committed<T> = Promise<Result<Readonly<T>, 'committed'>>;
export type WorkspaceSuccessorResult = Result<WithHandle, 'committed'> | Readonly<{ status: 'replayed'; view: View }>;

type Binding = WorkspaceAuthorityBinding;
type View = WorkspaceAuthorityView;
type Failure = WorkspaceAuthorityFailure;
type Result<T, S extends string> = WorkspaceAuthorityResult<T, S>;
type Reason = WorkspaceRefusalReason;
type Pending = WorkspacePendingOperation;
type Check = (v: unknown) => boolean;
type Stored<T> = Readonly<{ protocol: typeof PROTOCOL; binding: string; content: T; checksum: string }>;
type Operation = Readonly<{ operation: Pending; terminal: WorkspaceTerminalFacts }>;
type Transition = Readonly<{ from: Readonly<{ generation: number; revision: number; head: string }>; to: Readonly<{ generation: number; recipient: string }>; evidenceDigest: string }>;
type Tail = Readonly<{ kind: 'none' } | { kind: 'operation-terminal'; record: Stored<Operation> } | { kind: 'transition'; record: Stored<Transition> }>;
type Read = <T>(name: string, check: Check) => Promise<Stored<T> | null>;
type Put = <T>(name: string, content: T) => Promise<Stored<T>>;
type Context = Readonly<{ head: Stored<Head> | null; transition: Stored<Transition> | null; tail: Tail; read: Read; put: Put }>;
type Issued = Readonly<{ store: DurableStore; binding: Binding; recipient: string; generation: number; operation?: Pending }>;
type Step<R> = (ctx: Context, head: Head, facts: Issued) => Promise<R>;
type Out<R> = Promise<R | Failure>;

class Refusal extends Error {}
const refuse = (reason: Reason): never => {
  throw new Refusal(reason);
};
const COMMITTED = 'committed' as const;
const REPLAYED = 'replayed' as const;
const refused = (reason: Reason): Failure => ({ status: 'refused', reason });
const issued = new WeakMap<object, Issued>();

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
function shape(spec: Readonly<Record<string, Check>>): Check {
  const keys = Object.keys(spec);
  return v => isObject(v) && Object.keys(v).length === keys.length && keys.every(key => Object.hasOwn(v, key) && spec[key]?.(v[key]));
}
const among =
  (values: readonly unknown[]): Check =>
  v =>
    values.includes(v);
const resources =
  (allowed: readonly string[] | null): Check =>
  v =>
    Array.isArray(v) && v.length > 0 && new Set(v).size === v.length && Array.from(v).every(id => isSafeStorageId(id) && (!allowed || allowed.includes(id)));
const text: Check = v => typeof v === 'string' && /^[^\p{Cc}]{1,1024}$/u.test(v);
const digest: Check = v => typeof v === 'string' && /^sha256:[0-9a-f]{64}$/u.test(v);
const kind: Check = v => typeof v === 'string' && /^[a-z][a-z0-9-]{0,63}$/u.test(v);
const count: Check = v => Number.isSafeInteger(v) && (v as number) >= 1;
const orNull =
  (check: Check): Check =>
  v =>
    v === null || check(v);
const each = (keys: readonly string[], check: Check) => Object.fromEntries(keys.map(key => [key, check]));
const same = (a: unknown, b: unknown) => computeCanonicalSha256(a) === computeCanonicalSha256(b);
const checksum = (binding: unknown, content: unknown) => computeCanonicalSha256({ protocol: PROTOCOL, binding, content });
const opFile = (operationId: string) => `workspace-operation-${operationId}.json`;
const trFile = (generation: number) => `workspace-transition-${generation}.json`;

const validBinding = shape({
  ...each(ID_KEYS, isSafeStorageId),
  ...each(DIGEST_KEYS, digest),
  ...each(TEXT_KEYS, text),
  daemon: shape({ endpoint: text, identity: text }),
  resources: v => isObject(v) && Object.keys(v).length > 0 && Object.values(v).every(isSafeStorageId),
});
const validPending = shape({ operationId: isSafeStorageId, kind, payloadDigest: digest, resources: resources(null), generation: count });
const validTerminal = shape({ status: among(TERMINALS), evidenceDigest: digest });
const headShape = shape({
  generation: count,
  revision: count,
  mode: among(MODES),
  recipient: isSafeStorageId,
  pending: orNull(validPending),
  lastTransition: orNull(shape({ generation: count, checksum: digest })),
});
const validHead: Check = v => {
  const h = v as Head;
  return headShape(v) && (!h.pending || (h.pending.generation === h.generation && h.mode !== 'attached-held')) && (h.lastTransition?.generation ?? 1) === h.generation;
};
const validOperation = shape({ operation: validPending, terminal: validTerminal });
const transitionShape = shape({ from: shape({ generation: count, revision: count, head: digest }), to: shape({ generation: count, recipient: isSafeStorageId }), evidenceDigest: digest });
const validTransition: Check = v => transitionShape(v) && (v as Transition).to.generation - (v as Transition).from.generation === 1;

function parse(raw: string): unknown {
  try {
    return JSON.parse(raw);
  } catch {
    return refuse('corrupt');
  }
}

async function readOrigin(store: DurableStore, b: Binding) {
  const path = join(store.baseDir, 'workspace-owners', computeCanonicalSha256(b.taskId).slice(7) + '.json');
  const stat = lstatSync(path, { throwIfNoEntry: false }) ?? refuse('absent');
  const record = stat.isFile() && stat.nlink === 1 ? parse(await readFile(path, 'utf8')) : null;
  if (!shape({ content: isObject, digest })(record) || !isObject(record) || record['digest'] !== computeCanonicalSha256(record['content'])) return refuse('corrupt');
  const c = record['content'] as Record<string, unknown>;
  const ids = Object.fromEntries(ID_KEYS.map(k => [k, b[k]]));
  return shape({ ...each(['label', 'imageId', 'base', 'user'], text), platform: v => v === b.platform })(c['image']) &&
    same([c['ids'], c['repositoryId'], c['preparation'], c['profile'], c['volumes'], computeCanonicalSha256(c['image'])], [ids, b.repositoryId, b.w1, b.profile, b.resources, b.image])
    ? String(record['digest'])
    : refuse('foreign');
}

async function load(store: DurableStore, binding: Binding, storage: StatePortStore, put: Put): Promise<Context & { readonly bound: string }> {
  const bound = computeCanonicalSha256({ store: await realpath(store.baseDir), origin: await readOrigin(store, binding), binding });
  const read: Read = async <T>(name: string, check: Check): Promise<Stored<T> | null> => {
    const raw = await storage.readText(storage.statePath(binding.taskId, name));
    const v = raw === null ? null : parse(raw);
    if (raw === null || !isObject(v)) return raw === null ? null : refuse('corrupt');
    if (!shape({ protocol: v => v === PROTOCOL, binding: digest, content: check, checksum: digest })(v) || v['checksum'] !== checksum(v['binding'], v['content'])) refuse('corrupt');
    return v['binding'] === bound ? (v as Stored<T>) : refuse('foreign');
  };
  const head = await read<Head>(HEAD, validHead);
  const none = { kind: 'none' } as const;
  if (!head) {
    const directory = storage.statePath(binding.taskId, '.');
    if (existsSync(directory) && (await readdir(directory)).some(name => name.startsWith('workspace-'))) refuse('corrupt');
    return { bound, head, read, put, transition: null, tail: none };
  }
  const { generation, revision, pending, lastTransition } = head.content;
  const transition = lastTransition && (await read<Transition>(trFile(generation), validTransition));
  if (transition?.checksum !== lastTransition?.checksum) refuse('corrupt');
  const next = await read<Transition>(trFile(generation + 1), validTransition);
  const terminal = pending && (await read<Operation>(opFile(pending.operationId), validOperation));
  if (next && (pending || !same(next.content.from, { generation, revision, head: head.checksum }))) refuse('corrupt');
  if (terminal && !same(terminal.content.operation, pending)) refuse('corrupt');
  const tail: Tail = terminal ? { kind: 'operation-terminal', record: terminal } : next ? { kind: 'transition', record: next } : none;
  return { bound, head, read, put, transition, tail };
}

function viewOf(ctx: Context, head: Head = ctx.head?.content ?? refuse('absent')): View {
  return structuredClone({ ...head, tail: head === ctx.head?.content ? ctx.tail.kind : 'none' });
}

async function locked<R>(store: DurableStore, binding: Binding, step: (ctx: Context) => Promise<R>): Out<R> {
  const storage = new StatePortStore(store, binding.taskId);
  let wrote = false;
  let bound = '';
  const put: Put = async <T>(name: string, content: T): Promise<Stored<T>> => {
    const record: Stored<T> = { protocol: PROTOCOL, binding: bound, content, checksum: checksum(bound, content) };
    wrote = true;
    await storage.writeJson(storage.statePath(binding.taskId, name), record);
    return record;
  };
  try {
    return await storage.locked(binding.taskId, async () => {
      const ctx = await load(store, binding, storage, put);
      bound = ctx.bound;
      return step(ctx);
    });
  } catch (error: unknown) {
    if (wrote) return { status: 'uncertain', reason: 'write-outcome-unknown' };
    if (error instanceof Refusal) return refused(error.message as Reason);
    throw error;
  }
}

function bindingStep<R>(store: DurableStore, binding: Binding, step: Step<R>, absent?: (ctx: Context, pinned: Issued) => Promise<R>): Out<R> {
  if (!validBinding(binding)) return Promise.resolve(refused('invalid-input'));
  const facts: Issued = { store, binding: structuredClone(binding), recipient: '', generation: 0 };
  return locked(store, facts.binding, ctx => (ctx.head ? step(ctx, ctx.head.content, facts) : absent ? absent(ctx, facts) : refuse('absent')));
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

function newRecipient({ store, binding }: Issued, generation: number) {
  const recipient = `recipient-${randomUUID()}`;
  return { recipient, handle: issue<WorkspaceRecipientHandle>({ kind: 'workspace-recipient', taskId: binding.taskId, generation }, { store, binding, recipient, generation }) };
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
  if (!validTerminal(terminal)) return Promise.resolve(refused(issued.has(handle) ? 'invalid-input' : 'unauthentic-handle'));
  const outcome = structuredClone(terminal);
  return handleStep(handle, true, async (ctx, head, facts) => {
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
  });
}

/** State only: B/C must revalidate enforcement before effects. */
export function activateWorkspaceRecipient(handle: WorkspaceRecipientHandle): Viewed<'committed'> {
  return handleStep(handle, false, async (ctx, head) => {
    if (head.mode !== 'attached-held') refuse('not-held');
    return { status: COMMITTED, view: await writeHead(ctx, nextHead(head, { mode: 'active' })) };
  });
}
