/** Pure workspace record checks; no lock, publication or handle issuance. */
import { existsSync, lstatSync, readFileSync, realpathSync } from 'node:fs';
import { readdir, realpath } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { workingCopyRoot, type WorkingCopyRoot } from '../../runtime/real-tier-working-copy.ts';
import type { RealTierAssembly } from '../../runtime/real-tier-assembly.ts';
import type { SeededTaskIds } from '../../runtime/real-tier-task-seed.ts';
import type { computeWorkspaceVolumeIds } from '../../foundation/docker-workspace-policy.ts';
import { computeCanonicalSha256 } from '../../contracts/foundation/uc03.ts';
import type { StatePortStore } from './state-port-v02-storage.ts';
import { isSafeStorageId, type DurableStore } from '../store.ts';
import type { WorkspaceRecoveryReader } from './workspace-recovery-eligibility.ts';

export type Viewed<S extends string = 'committed' | 'replayed'> = Promise<Result<Readonly<{ view: View }>, S>>;
export type WithHandle = Readonly<{ view: View; handle: WorkspaceRecipientHandle }>;
export type Committed<T> = Promise<Result<Readonly<T>, 'committed'>>;
export type Handle<K, X = unknown> = Readonly<{ kind: K; taskId: string; generation: number } & X>;

export type Binding = WorkspaceAuthorityBinding;
export type View = WorkspaceAuthorityView;
export type Failure = WorkspaceAuthorityFailure;
export type Result<T, S extends string> = WorkspaceAuthorityResult<T, S>;
export type Reason = WorkspaceRefusalReason;
export type Pending = WorkspacePendingOperation;
export type Issued = Readonly<{
  store: DurableStore;
  binding: Binding;
  recipient: string;
  generation: number;
  recovery?: Readonly<{ reader: WorkspaceRecoveryReader; digest: string }>;
  observation?: boolean;
  operation?: Pending;
  bound?: string;
  image?: WorkspaceEffectRecipientIdentity['image'];
  origin?: WorkspaceEffectRecipientIdentity['origin'];
}>;
export type Step<R> = (ctx: Context, head: Head, facts: Issued) => Promise<R>;
export type Out<R> = Promise<R | Failure>;

type BindingKey = 'taskId' | 'runId' | 'workspaceId' | 'repositoryId' | 'workingRoot' | 'image' | 'platform' | 'w1' | 'criteria' | 'check' | 'config' | 'limits' | 'profile';

/** Workspace (not UC-05) modes; begin needs `active`. */
export type WorkspaceModeV1 = 'active' | 'freezing' | 'attached-held';
export type WorkspaceAuthorityBinding = Readonly<Record<BindingKey, string> & { daemon: Readonly<{ endpoint: string; identity: string }>; resources: Readonly<Record<string, string>> }>;
export type WorkspaceOperationRequest = Readonly<{ kind: string; payloadDigest: string; resources: readonly string[] }>;
export type WorkspaceTerminalFacts = Readonly<{ status: 'succeeded' | 'failed' | 'aborted'; evidenceDigest: string }>;
export type WorkspacePendingOperation = WorkspaceOperationRequest & Readonly<{ operationId: string; generation: number }>;
/** Authority-free copy; `tail` names a committed record whose head update is due. */
export type WorkspaceAuthorityView = Head & Readonly<{ tail: 'none' | 'operation-terminal' | 'transition' }>;
export type WorkspaceRecipientHandle = Handle<'workspace-recipient'>;
export type WorkspaceOperationHandle = Handle<'workspace-operation', { operationId: string }>;
type StateRefusal = 'frozen' | 'not-active' | 'not-frozen' | 'not-held' | 'pending' | 'tail-unresolved' | 'exists' | 'absent';
export type WorkspaceRefusalReason = StateRefusal | 'invalid-input' | 'unauthentic-handle' | 'foreign' | 'corrupt' | 'stale' | 'conflict' | 'exhausted' | 'ineligible';
/** `refused` wrote nothing; `uncertain`: re-read. */
export type WorkspaceAuthorityFailure = Readonly<{ status: 'refused'; reason: WorkspaceRefusalReason } | { status: 'uncertain'; reason: 'write-outcome-unknown' }>;
export type WorkspaceAuthorityResult<T, S extends string = 'committed' | 'replayed'> = (Readonly<{ status: S }> & T) | WorkspaceAuthorityFailure;
export type WorkspaceSuccessorResult =
  WorkspaceAuthorityResult<Readonly<{ view: WorkspaceAuthorityView; handle: WorkspaceRecipientHandle }>, 'committed'> | Readonly<{ status: 'replayed'; view: WorkspaceAuthorityView }>;

export type WorkspaceEffectRecipientIdentity = Readonly<{
  image: Readonly<{ label: string; imageId: string; base: string; platform: string; user: string }>;
  profileDigest: string;
  origin: 'initial' | 'eligible-successor' | 'state-only-successor';
  mode: WorkspaceModeV1;
}>;

const PROTOCOL = 'selected-workspace-recovery/1';
const MODES = ['active', 'freezing', 'attached-held'] as const;
const TERMINALS = ['succeeded', 'failed', 'aborted'] as const;
const ID_KEYS = ['taskId', 'runId', 'workspaceId'] as const;
const DIGEST_KEYS = ['w1', 'criteria', 'check', 'config', 'limits', 'profile'] as const;
const TEXT_KEYS = ['repositoryId', 'workingRoot', 'image', 'platform'] as const;

export type Check = (v: unknown) => boolean;
export type Head = Readonly<{
  generation: number;
  revision: number;
  mode: (typeof MODES)[number];
  recipient: string;
  pending: Pending | null;
  lastTransition: Readonly<{ generation: number; checksum: string }> | null;
}>;
export type Stored<T> = Readonly<{ protocol: typeof PROTOCOL; binding: string; content: T; checksum: string }>;
export type Operation = Readonly<{ operation: Pending; terminal: WorkspaceTerminalFacts }>;
export type Transition = Readonly<{ from: Readonly<{ generation: number; revision: number; head: string }>; to: Readonly<{ generation: number; recipient: string }>; evidenceDigest: string }>;
export const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
export function shape(spec: Readonly<Record<string, Check>>): Check {
  const keys = Object.keys(spec);
  return v => isObject(v) && Object.keys(v).length === keys.length && keys.every(key => Object.hasOwn(v, key) && spec[key]?.(v[key]));
}
export const among =
  (values: readonly unknown[]): Check =>
  v =>
    values.includes(v);
export const resources =
  (allowed: readonly string[] | null): Check =>
  v =>
    Array.isArray(v) && v.length > 0 && new Set(v).size === v.length && Array.from(v).every(id => isSafeStorageId(id) && (!allowed || allowed.includes(id)));
export const text: Check = v => typeof v === 'string' && /^[^\p{Cc}]{1,1024}$/u.test(v);
export const digest: Check = v => typeof v === 'string' && /^sha256:[0-9a-f]{64}$/u.test(v);
export const kind: Check = v => typeof v === 'string' && /^[a-z][a-z0-9-]{0,63}$/u.test(v);
export const count: Check = v => Number.isSafeInteger(v) && (v as number) >= 1;
export const orNull =
  (check: Check): Check =>
  v =>
    v === null || check(v);
export const each = (keys: readonly string[], check: Check): Record<string, Check> => Object.fromEntries(keys.map(key => [key, check]));
export const same = (a: unknown, b: unknown): boolean => computeCanonicalSha256(a) === computeCanonicalSha256(b);
export const checksum = (binding: unknown, content: unknown): string => computeCanonicalSha256({ protocol: PROTOCOL, binding, content });
export const opFile = (operationId: string): string => `workspace-operation-${operationId}.json`;
export const trFile = (generation: number): string => `workspace-transition-${generation}.json`;

export const validBinding = shape({
  ...each(ID_KEYS, isSafeStorageId),
  ...each(DIGEST_KEYS, digest),
  ...each(TEXT_KEYS, text),
  daemon: shape({ endpoint: text, identity: text }),
  resources: v => isObject(v) && Object.keys(v).length > 0 && Object.values(v).every(isSafeStorageId),
});
export const validPending = shape({ operationId: isSafeStorageId, kind, payloadDigest: digest, resources: resources(null), generation: count });
export const validTerminal = shape({ status: among(TERMINALS), evidenceDigest: digest });
const headShape = shape({
  generation: count,
  revision: count,
  mode: among(MODES),
  recipient: isSafeStorageId,
  pending: orNull(validPending),
  lastTransition: orNull(shape({ generation: count, checksum: digest })),
});
export const validHead: Check = v => {
  const h = v as Head;
  return (
    headShape(v) &&
    (!h.pending || (h.pending.generation === h.generation && (h.mode !== 'attached-held' || h.pending.kind === 'recovery-observation'))) &&
    (h.lastTransition?.generation ?? 1) === h.generation
  );
};
export const validOperation = shape({ operation: validPending, terminal: validTerminal });
const transitionShape = shape({ from: shape({ generation: count, revision: count, head: digest }), to: shape({ generation: count, recipient: isSafeStorageId }), evidenceDigest: digest });
export const validTransition: Check = v => transitionShape(v) && (v as Transition).to.generation - (v as Transition).from.generation === 1;

export interface ExecutorOwner {
  readonly adapter: string;
  readonly incarnation: string;
  readonly generation: number;
  readonly pid: number;
}
export interface WorkspaceOwner {
  readonly schemaVersion: number;
  readonly store: WorkingCopyRoot;
  readonly ids: SeededTaskIds;
  readonly repositoryId: string;
  readonly preparation: string;
  readonly profile: string;
  readonly hostRevision: string;
  readonly image: RealTierAssembly['profile']['image'];
  readonly volumes: ReturnType<typeof computeWorkspaceVolumeIds>;
  readonly executor: ExecutorOwner;
}
export interface Succession {
  readonly predecessorDigest: string;
  readonly executor: ExecutorOwner;
}
export function executorOwner(value: unknown): value is ExecutorOwner {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const record = value as Record<string, unknown>;
  return (
    Object.keys(record).length === 4 &&
    typeof record['adapter'] === 'string' &&
    !!record['adapter'] &&
    typeof record['incarnation'] === 'string' &&
    !!record['incarnation'] &&
    typeof record['generation'] === 'number' &&
    Number.isSafeInteger(record['generation']) &&
    record['generation'] > 0 &&
    typeof record['pid'] === 'number' &&
    Number.isSafeInteger(record['pid']) &&
    record['pid'] > 0
  );
}

export function initialOwner(content: unknown, expected: WorkspaceOwner): WorkspaceOwner | null {
  if (!content || typeof content !== 'object' || !('executor' in content) || !executorOwner(content.executor)) return null;
  if (computeCanonicalSha256(content) !== computeCanonicalSha256({ ...expected, executor: content.executor })) return null;
  // The remaining shape is exactly the trusted binding above; only the validated actor differs.
  return content as WorkspaceOwner;
}
export function successor(content: unknown, initial: WorkspaceOwner): { readonly current: ExecutorOwner; readonly chain: readonly Succession[] } | null {
  if (content === null) return { current: initial.executor, chain: [] };
  if (!content || typeof content !== 'object' || Array.isArray(content) || !('initialDigest' in content) || !('chain' in content)) return null;
  const initialDigest = computeCanonicalSha256(initial);
  if (Object.keys(content).length !== 2 || content.initialDigest !== initialDigest || !Array.isArray(content.chain) || content.chain.length === 0) return null;
  let current = initial.executor;
  let predecessorDigest = initialDigest;
  for (const entry of content.chain as unknown[]) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry) || Object.keys(entry).length !== 2 || !('predecessorDigest' in entry) || !('executor' in entry)) return null;
    if (
      !executorOwner(entry.executor) ||
      entry.predecessorDigest !== predecessorDigest ||
      entry.executor.adapter !== current.adapter ||
      entry.executor.incarnation === current.incarnation ||
      entry.executor.generation !== current.generation + 1
    )
      return null;
    current = entry.executor;
    predecessorDigest = computeCanonicalSha256({ initialDigest, ...entry });
  }
  // Every link's predecessor and actor were checked against the immutable initial owner.
  return { current, chain: content.chain as Succession[] };
}

/** Bounded, checksummed regular-file read; never creates a parent or record. */
export function readOwnerContent(path: string): unknown {
  if (!lstatSync(dirname(path), { throwIfNoEntry: false })) return null;
  workingCopyRoot(dirname(path));
  const stat = lstatSync(path, { throwIfNoEntry: false });
  if (!stat) return null;
  if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1 || stat.size > 65536) throw new Error('WORKSPACE_OWNER_REQUIRED');
  const record: unknown = JSON.parse(readFileSync(path, 'utf8'));
  if (!isObject(record) || !isObject(record['content']) || record['digest'] !== computeCanonicalSha256(record['content'])) throw new Error('WORKSPACE_OWNER_REQUIRED');
  return record['content'];
}

const HEAD = 'workspace-authority.json';
export type Tail = Readonly<{ kind: 'none' } | { kind: 'operation-terminal'; record: Stored<Operation> } | { kind: 'transition'; record: Stored<Transition> }>;
export type Read = <T>(name: string, check: Check) => Promise<Stored<T> | null>;
export type Put = <T>(name: string, content: T) => Promise<Stored<T>>;
export type Context = Readonly<{ bound: string; image: WorkspaceEffectRecipientIdentity['image']; head: Stored<Head> | null; transition: Stored<Transition> | null; tail: Tail; read: Read; put: Put }>;
export class Refusal extends Error {}
export const refuse = (reason: Reason): never => {
  throw new Refusal(reason);
};
function parse(raw: string): unknown {
  try {
    return JSON.parse(raw);
  } catch {
    return refuse('corrupt');
  }
}

type Origin = Readonly<{ digest: string; image: WorkspaceEffectRecipientIdentity['image'] }>;
/** Exact immutable owner image/profile binding; no caller-selected identity facts. */
function readOrigin(store: DurableStore, b: Binding): Origin {
  const path = join(store.baseDir, 'workspace-owners', computeCanonicalSha256(b.taskId).slice(7) + '.json');
  const c = readOwnerContent(path);
  if (!isObject(c)) return refuse('absent');
  const ids = Object.fromEntries(ID_KEYS.map(k => [k, b[k]]));
  if (
    !shape({ ...each(['label', 'imageId', 'base', 'user'], text), platform: v => v === b.platform })(c['image']) ||
    !same([c['ids'], c['repositoryId'], c['preparation'], c['profile'], c['volumes'], computeCanonicalSha256(c['image'])], [ids, b.repositoryId, b.w1, b.profile, b.resources, b.image])
  )
    refuse('foreign');
  // The exact five-field image shape above establishes this local boundary type.
  return { digest: computeCanonicalSha256(c), image: structuredClone(c['image']) as Origin['image'] };
}

function decodeRecord<T>(raw: string | null, bound: string, check: Check): Stored<T> | null {
  const v = raw === null ? null : parse(raw);
  if (raw === null || !isObject(v)) return raw === null ? null : refuse('corrupt');
  if (!shape({ protocol: v => v === PROTOCOL, binding: digest, content: check, checksum: digest })(v) || v['checksum'] !== checksum(v['binding'], v['content'])) refuse('corrupt');
  return v['binding'] === bound ? (v as Stored<T>) : refuse('foreign');
}

/** Caller holds the selected task lock. Bounded regular-file reads never initialize state. */
export function readWorkspaceObservation(store: DurableStore, binding: Binding, storage: StatePortStore): Readonly<{ bound: string; head: Head; image: Origin['image'] }> {
  const origin = readOrigin(store, binding);
  const bound = computeCanonicalSha256({ store: realpathSync(store.baseDir), origin: origin.digest, binding });
  const read = <T>(name: string, check: Check): Stored<T> | null => {
    const path = storage.statePath(binding.taskId, name);
    workingCopyRoot(dirname(path));
    const stat = lstatSync(path, { throwIfNoEntry: false });
    if (!stat) return null;
    if (!stat.isFile() || stat.nlink !== 1 || stat.size > 4 * 1024 * 1024) refuse('corrupt');
    return decodeRecord<T>(readFileSync(path, 'utf8'), bound, check);
  };
  const head = read<Head>(HEAD, validHead) ?? refuse('absent');
  const h = head.content;
  const transition = h.lastTransition && read<Transition>(trFile(h.generation), validTransition);
  if (transition?.checksum !== h.lastTransition?.checksum) refuse('corrupt');
  if (read<Transition>(trFile(h.generation + 1), validTransition) || (h.pending && read<Operation>(opFile(h.pending.operationId), validOperation))) refuse('tail-unresolved');
  return { bound, head: h, image: origin.image };
}

export async function load(store: DurableStore, binding: Binding, storage: StatePortStore, put: Put): Promise<Context & { readonly bound: string; readonly image: Origin['image'] }> {
  const origin = readOrigin(store, binding);
  const bound = computeCanonicalSha256({ store: await realpath(store.baseDir), origin: origin.digest, binding });
  const read: Read = async <T>(name: string, check: Check): Promise<Stored<T> | null> => {
    const raw = await storage.readText(storage.statePath(binding.taskId, name));
    return decodeRecord<T>(raw, bound, check);
  };
  const head = await read<Head>(HEAD, validHead);
  const none = { kind: 'none' } as const;
  if (!head) {
    const directory = storage.statePath(binding.taskId, '.');
    if (existsSync(directory) && (await readdir(directory)).some(name => name.startsWith('workspace-'))) refuse('corrupt');
    return { bound, image: origin.image, head, read, put, transition: null, tail: none };
  }
  const { generation, revision, pending, lastTransition } = head.content;
  const transition = lastTransition && (await read<Transition>(trFile(generation), validTransition));
  if (transition?.checksum !== lastTransition?.checksum) refuse('corrupt');
  const next = await read<Transition>(trFile(generation + 1), validTransition);
  const terminal = pending && (await read<Operation>(opFile(pending.operationId), validOperation));
  if (next && (pending || !same(next.content.from, { generation, revision, head: head.checksum }))) refuse('corrupt');
  if (terminal && !same(terminal.content.operation, pending)) refuse('corrupt');
  const tail: Tail = terminal ? { kind: 'operation-terminal', record: terminal } : next ? { kind: 'transition', record: next } : none;
  return { bound, image: origin.image, head, read, put, transition, tail };
}

/** Already-locked canonical terminal acknowledgement; returns detached facts, never authority. */
export async function replayCommittedTerminal(
  ctx: Context,
  head: Head,
  binding: Binding,
  operationId: string,
): Promise<Result<Readonly<{ view: View; operation: Pending; terminal: WorkspaceTerminalFacts }>, 'replayed'>> {
  if (ctx.tail.kind === 'transition') refuse('tail-unresolved');
  if (head.pending && head.pending.operationId !== operationId) refuse('pending');
  const record = (await ctx.read<Operation>(opFile(operationId), validOperation)) ?? refuse('absent');
  const { operation, terminal } = record.content;
  if (operation.operationId !== operationId) refuse('conflict');
  if (operation.generation !== head.generation) refuse('stale');
  if (!resources(Object.values(binding.resources))(operation.resources)) refuse('foreign');
  if (head.pending && (ctx.tail.kind !== 'operation-terminal' || !same(ctx.tail.record, record) || !same(head.pending, operation))) refuse('conflict');
  const resolved = head.pending ? (await ctx.put(HEAD, { ...head, pending: null, revision: head.revision + 1 })).content : head;
  const view: View = structuredClone({ ...resolved, tail: 'none' });
  return { status: 'replayed' as const, view, ...structuredClone({ operation, terminal }) };
}
