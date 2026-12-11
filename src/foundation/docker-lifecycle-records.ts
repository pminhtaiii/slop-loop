import { randomUUID } from 'node:crypto';
import { createArguments, type RunArgumentSpec } from './docker-controller-argv.ts';
import { spawnSucceeded } from './docker-spawn.ts';
import type { StructuredSpawnResult, LifecycleContainerKind, LifecycleVolumeRole } from './docker-workspace-types.ts';
import type { WorkspaceProvisionerConfig } from './docker-workspace-provisioning.ts';
import type { OriginalReservation, MaterialRecord } from './docker-workspace-provisioning-records.ts';
/** Strict sealed B journal decoding; checksum integrity never substitutes for nested validation. */
import { computeCanonicalSha256 } from '../contracts/foundation/uc03.ts';
import type { LifecycleJournal, LifecycleVolumeEntry, LifecycleContainerEntry } from './docker-workspace-types.ts';
export const LIFECYCLE_PROTOCOL = 'docker-owned-lifecycle/1';
const member = (v: unknown, values: readonly string[]): boolean => typeof v === 'string' && values.includes(v);
const object = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const keys = (v: Record<string, unknown>, names: readonly string[]) => Object.keys(v).length === names.length && names.every(n => Object.hasOwn(v, n));
const name = (v: unknown): v is string => typeof v === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/u.test(v) && !v.includes('..') && !['__proto__', 'constructor', 'prototype'].includes(v);
const operation = (v: unknown): v is string => typeof v === 'string' && /^(?:op|observation)-[A-Za-z0-9-]{1,128}$/u.test(v);
const fullId = (v: unknown): v is string => typeof v === 'string' && /^[a-f0-9]{64}$/u.test(v);
const digest = (v: unknown): v is string => typeof v === 'string' && /^sha256:[a-f0-9]{64}$/u.test(v);
function volume(v: unknown): v is LifecycleVolumeEntry {
  return (
    object(v) &&
    keys(v, ['role', 'state', 'operationId']) &&
    member(v['role'], ['repo', 'scratch', 'view']) &&
    member(v['state'], ['create-intent', 'created', 'remove-intent', 'removed']) &&
    operation(v['operationId'])
  );
}
function container(v: unknown): v is LifecycleContainerEntry {
  if (!object(v) || !keys(v, ['kind', 'operationId', 'intent', 'id', 'state', 'exitCode'])) return false;
  if (!member(v['kind'], ['helper', 'execution', 'anchor']) || !operation(v['operationId']) || !digest(v['intent'])) return false;
  if (!member(v['state'], ['create-intent', 'rejected', 'created', 'start-intent', 'remove-intent', 'removed'])) return false;
  if (!(v['id'] === null && v['state'] === 'create-intent') && !fullId(v['id'])) return false;
  const exit = v['exitCode'];
  return (exit === null || (Number.isSafeInteger(exit) && Number(exit) >= 0 && Number(exit) <= 255)) && (v['kind'] !== 'anchor' || (exit === null && v['state'] !== 'start-intent'));
}
export function validLifecycleJournal(v: unknown): v is LifecycleJournal {
  if (!object(v) || !keys(v, ['volumes', 'containers', 'anchor']) || !object(v['volumes']) || !object(v['containers'])) return false;
  if (!Object.entries(v['volumes']).every(([n, e]) => name(n) && volume(e)) || !Object.entries(v['containers']).every(([n, e]) => name(n) && container(e))) return false;
  const entries = Object.values(v['containers']);
  const ids = entries
    .filter(container)
    .map(c => c.id)
    .filter(id => id !== null);
  if (new Set(ids).size !== ids.length || Object.keys(v['volumes']).length > 100000 || entries.length > 100000) return false;
  const anchor = v['anchor'];
  if (anchor === null) return !Object.values(v['containers']).some(c => object(c) && c['kind'] === 'anchor' && c['state'] === 'created');
  if (!name(anchor)) return false;
  const entry = v['containers'][anchor];
  return (
    container(entry) &&
    entry.kind === 'anchor' &&
    entry.state === 'created' &&
    fullId(entry.id) &&
    Object.values(v['volumes']).filter(e => volume(e) && e.role === 'repo').length === 1 &&
    Object.values(v['volumes']).filter(e => volume(e) && e.role === 'scratch').length === 1 &&
    Object.values(v['volumes']).every(e => volume(e) && (e.role === 'view' || e.state === 'created')) &&
    Object.values(v['containers']).filter(c => object(c) && c['kind'] === 'anchor' && c['state'] === 'created').length === 1
  );
}
export function sealLifecycleJournal(bound: string, tier: string, content: LifecycleJournal): Record<string, unknown> {
  return { protocol: LIFECYCLE_PROTOCOL, binding: bound, tier, content, checksum: computeCanonicalSha256({ binding: bound, content }) };
}
export function openLifecycleJournal(raw: string, bound: string, tier: string, resources?: Readonly<{ repo: string; scratch: string; workspaceId: string }>): LifecycleJournal | null {
  let stored: unknown;
  try {
    stored = JSON.parse(raw);
  } catch {
    return null; /* Torn records remain held. */
  }
  if (
    !object(stored) ||
    !keys(stored, ['protocol', 'binding', 'tier', 'content', 'checksum']) ||
    stored['protocol'] !== LIFECYCLE_PROTOCOL ||
    stored['binding'] !== bound ||
    stored['tier'] !== tier ||
    !validLifecycleJournal(stored['content'])
  )
    return null;
  const content = stored['content'];
  if (
    resources &&
    Object.entries(content.volumes).some(([name, entry]) =>
      entry.role === 'repo' ? name !== resources.repo : entry.role === 'scratch' ? name !== resources.scratch : !name.startsWith(`view-${resources.workspaceId}-`),
    )
  )
    return null;
  return stored['checksum'] === computeCanonicalSha256({ binding: bound, content }) ? content : null;
}
export function lifecycleSettled(journal: LifecycleJournal, volumes: Readonly<{ repo: string; scratch: string }>): boolean {
  if (!validLifecycleJournal(journal) || journal.anchor === null || volumes.repo === volumes.scratch || Object.keys(journal.containers).length !== 1) return false;
  return (
    journal.volumes[volumes.repo]?.role === 'repo' &&
    journal.volumes[volumes.scratch]?.role === 'scratch' &&
    Object.entries(journal.volumes).every(([n, v]) => v.state === 'created' && (n === volumes.repo ? v.role === 'repo' : n === volumes.scratch ? v.role === 'scratch' : v.role === 'view'))
  );
}
/** Prune only known closed work; unresolved/invalid records yield no terminal evidence. */
export function closeLifecycleOperation(journal: LifecycleJournal, bound: string, operationId: string): string | null {
  if (!validLifecycleJournal(journal) || !operation(operationId)) return null;
  const mine = Object.entries(journal.containers).filter(([, c]) => c.operationId === operationId && c.kind !== 'anchor');
  if (mine.some(([, c]) => c.state !== 'removed') || Object.values(journal.volumes).some(v => v.operationId === operationId && v.state.endsWith('intent'))) return null;
  const evidence = computeCanonicalSha256({ bound, operationId, containers: Object.fromEntries(mine), volumes: journal.volumes, anchor: journal.anchor });
  journal.containers = Object.fromEntries(Object.entries(journal.containers).filter(([, c]) => c.operationId !== operationId || c.kind === 'anchor'));
  journal.volumes = Object.fromEntries(Object.entries(journal.volumes).filter(([, v]) => v.operationId !== operationId || v.state !== 'removed'));
  return evidence;
}

/** Prepare on a detached clone; retain exact evidence until A confirms its terminal. */
export function prepareLifecycleClosure(journal: LifecycleJournal, bound: string, operationId: string): { evidenceDigest: string; before: string; after: LifecycleJournal } | null {
  const after = structuredClone(journal);
  const evidenceDigest = closeLifecycleOperation(after, bound, operationId);
  return evidenceDigest === null ? null : { evidenceDigest, before: computeCanonicalSha256(journal), after };
}

/** Compare-and-prune once under the existing journal lock; an acknowledged retry writes nothing. */
export async function commitLifecycleClosure(
  storage: { locked<T>(task: string, use: () => Promise<T>): Promise<T>; statePath(task: string, name: string): string; writeJson(path: string, value: unknown): Promise<void> },
  task: string,
  read: () => Promise<LifecycleJournal>,
  prepared: NonNullable<ReturnType<typeof prepareLifecycleClosure>>,
  bound: string,
  tier: string,
): Promise<void> {
  await storage.locked(task, async () => {
    const current = computeCanonicalSha256(await read());
    if (current === computeCanonicalSha256(prepared.after)) return;
    if (current !== prepared.before) throw new Error('LIFECYCLE_JOURNAL_DRIFT');
    await storage.writeJson(storage.statePath(task, 'docker-lifecycle.json'), sealLifecycleJournal(bound, tier, prepared.after));
  });
}

/** An original same-process closure reuses its exact prepared evidence across release retries. */
export function createLifecycleClosure(
  storage: Parameters<typeof commitLifecycleClosure>[0],
  task: string,
  read: () => Promise<LifecycleJournal>,
  bound: string,
  tier: string,
  taskOperation: string,
): { close(): Promise<string | null>; prune(): Promise<void> } {
  let prepared: ReturnType<typeof prepareLifecycleClosure> = null;
  return {
    close: async () => {
      prepared ??= prepareLifecycleClosure(await read(), bound, taskOperation);
      return prepared?.evidenceDigest ?? null;
    },
    prune: async () => {
      if (!prepared) throw new Error('LIFECYCLE_CLOSURE_UNPREPARED');
      await commitLifecycleClosure(storage, task, read, prepared, bound, tier);
    },
  };
}

/** Append-only verification pairs: an interrupted/failed observation is never reopened by a healthy later one. */
export function originalVerificationsClosed(raw: string): boolean {
  let pending: string | null = null;
  if (!raw.endsWith('\n')) return false;
  for (const line of raw.slice(0, -1).split('\n')) {
    let entry: unknown;
    try {
      entry = JSON.parse(line);
    } catch {
      return false;
    }
    if (!object(entry) || Object.keys(entry).length !== 2 || typeof entry['id'] !== 'string' || !/^[a-f0-9-]{36}$/u.test(entry['id'])) return false;
    if (entry['phase'] === 'intent' && pending === null) pending = entry['id'];
    else if (entry['phase'] === 'verified' && pending === entry['id']) pending = null;
    else return false;
  }
  return pending === null;
}

/** A hung finalizer cannot return authority after the original finite attempt deadline. */
export async function beforeDeadline<T>(deadline: number, use: () => Promise<T>): Promise<T> {
  const remaining = Math.ceil(deadline - performance.now());
  if (remaining <= 0) throw new Error('provisioning-deadline-expired');
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const value = await Promise.race([
      use(),
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error('provisioning-deadline-expired')), remaining);
      }),
    ]);
    if (performance.now() >= deadline) throw new Error('provisioning-deadline-expired');
    return value;
  } finally {
    clearTimeout(timer);
  }
}

/** Distinguish unknown journal writes from pre-write refusal. */
export async function mutateLifecycleJournal(
  storage: { locked<T>(task: string, use: () => Promise<T>): Promise<T>; statePath(task: string, name: string): string; writeJson(path: string, value: unknown): Promise<void> },
  task: string,
  read: () => Promise<LifecycleJournal>,
  change: (j: LifecycleJournal) => void,
  bound: string,
  tier: string,
  hold: () => never,
): Promise<void> {
  let writing = false;
  try {
    await storage.locked(task, async () => {
      const journal = await read();
      change(journal);
      writing = true;
      await storage.writeJson(storage.statePath(task, 'docker-lifecycle.json'), sealLifecycleJournal(bound, tier, journal));
    });
  } catch (error) {
    if (writing) hold();
    throw error;
  }
}

/** Intent is durable before any new lifetime observation; incomplete verification never heals on load. */
export async function verifyOriginalCustody(
  config: WorkspaceProvisionerConfig,
  reservation: OriginalReservation,
  issuance: { material: MaterialRecord },
  controlled: boolean,
  observe: () => Promise<unknown>,
): Promise<void> {
  const { custody, journal, appendOriginalVerification, same, reservationMatches, materialRecord } = await import('./docker-workspace-provisioning-records.ts');
  await custody(config.authorityRoot);
  const entries = await journal(config.authorityRoot);
  const id = crypto.randomUUID();
  await appendOriginalVerification(config.authorityRoot, id, 'intent');
  if (
    !same(entries[0]?.data, reservation) ||
    !same(entries[5]?.data, issuance) ||
    !(await reservationMatches(reservation, config)) ||
    !same(await materialRecord(config.authorityRoot, controlled), issuance.material) ||
    !same(await observe(), issuance)
  )
    throw new Error('original-verification-failed');
  await appendOriginalVerification(config.authorityRoot, id, 'verified');
  await journal(config.authorityRoot);
}

/** Decode the original issuance chain without adoption or mutation. */
export async function readOriginalIssuance(
  config: WorkspaceProvisionerConfig,
  controlled: boolean,
): Promise<{ original: OriginalReservation; issued: { outer: string; inner: string; id: string; configuration: unknown; lifetime: unknown; material: MaterialRecord } }> {
  const { custody, journal, object, reservationMatches, same, field, provisioningArguments: createArgs } = await import('./docker-workspace-provisioning-records.ts');
  const fail = (): never => {
    throw new Error('original-provisioning-unverified');
  };
  const ID = /^[a-f0-9]{64}$/u;
  await custody(config.authorityRoot);
  const entries = await journal(config.authorityRoot);
  const reservation = entries[0]?.data;
  const issuance = entries[5]?.data;
  if (
    !object(reservation) ||
    !object(issuance) ||
    reservation['schema'] !== 1 ||
    reservation['tier'] !== (controlled ? 'controlled' : 'isolated') ||
    reservation['issuer'] !== entries[0]?.issuer ||
    !object(reservation['root']) ||
    !object(reservation['store']) ||
    !object(issuance['material']) ||
    !ID.test(String(issuance['id']))
  )
    fail();
  // All remaining fields are checked against genuine observations and the exact original chain below.
  const original = reservation as unknown as OriginalReservation;
  const issued = issuance as unknown as {
    outer: string;
    inner: string;
    id: string;
    configuration: unknown;
    lifetime: unknown;
    material: MaterialRecord;
  };
  if (
    !(await reservationMatches(original, config)) ||
    !same(entries[1]?.data, issued.material) ||
    !same(field(entries[2]?.data, 'args'), createArgs(config, original.issuer)) ||
    field(entries[2]?.data, 'outer') !== issued.outer ||
    field(entries[3]?.data, 'id') !== issued.id ||
    !same(field(entries[3]?.data, 'configuration'), issued.configuration) ||
    !same(entries[4]?.data, { id: issued.id, material: issued.material, load: { image: config.preparedImage, archive: config.preparedArchive } })
  )
    fail();
  return { original, issued };
}

/** Bounded TLS readiness after confirmed start; never retries an effect or uncertain launch. */
export async function awaitProvisioningTls(
  deadline: number,
  inspect: () => Promise<unknown>,
  authenticate: () => Promise<Readonly<{ server: string; client: string }> | null>,
  material: Readonly<{ server: string; client: string }>,
): Promise<void> {
  const end = Math.min(deadline, performance.now() + 60_000);
  const original = await beforeDeadline(end, inspect);
  while (performance.now() < end) {
    if (JSON.stringify(await beforeDeadline(end, inspect)) !== JSON.stringify(original)) throw new Error('provisioning-lifetime-changed');
    const peer = await beforeDeadline(end, authenticate);
    if (peer) {
      if (peer.server !== material.server || peer.client !== material.client) throw new Error('provisioning-peer-changed');
      return;
    }
    await new Promise(resolve => setTimeout(resolve, Math.min(250, Math.max(1, end - performance.now()))));
  }
  throw new Error('provisioning-deadline-expired');
}

/** Persist intent and exact inspected ID before making a newly created container usable. */
export async function createOwnedLifecycleContainer(
  input: {
    namespace: string;
    operationId: string;
    kind: LifecycleContainerKind;
    spec: Omit<RunArgumentSpec, 'name'>;
    platform: string;
    imageDigest: string;
    labels: readonly string[];
  },
  io: {
    mutate(change: (journal: LifecycleJournal) => void): Promise<void>;
    docker(args: readonly string[]): Promise<StructuredSpawnResult | null>;
    inspect(id: string, name: string, labels: readonly string[]): Promise<boolean>;
    remove(name: string, id: string): Promise<void>;
    hold(reason: string): never;
  },
): Promise<{ name: string; id: string }> {
  const { kind, operationId, labels } = input;
  const name = `${input.namespace}-${kind}-${randomUUID()}`;
  const args = createArguments({ ...input.spec, name }, input.platform, input.imageDigest, labels);
  await io.mutate(j => {
    j.containers[name] = { kind, operationId, intent: computeCanonicalSha256(args), id: null, state: 'create-intent', exitCode: null };
  });
  const created = await io.docker(args);
  const id = spawnSucceeded(created) ? created.stdout.replace(/\n$/u, '') : '';
  // A lost reply may create later; never retry its name.
  if (!fullId(id)) io.hold(`create outcome unknown for '${name}'`);
  const set = (j: LifecycleJournal, state: LifecycleContainerEntry['state']) => {
    const entry = j.containers[name];
    if (!entry) throw new Error('LIFECYCLE_JOURNAL_CORRUPT');
    j.containers[name] = { ...entry, id, state };
  };
  if (!(await io.inspect(id, name, labels))) {
    await io.mutate(j => set(j, 'rejected'));
    await io.remove(name, id);
    throw new Error('LAUNCH_INSPECT_REJECTED: created container does not match its journalled intent');
  }
  await io.mutate(j => {
    set(j, 'created');
    if (kind === 'anchor') j.anchor = name;
  });
  return { name, id };
}

/** A volume transition remains an intent until the exact-name effect reply is confirmed. */
export async function applyLifecycleVolumeEffect(
  operationId: string,
  volumeId: string,
  role: LifecycleVolumeRole,
  verb: readonly string[],
  effect: 'create' | 'remove',
  mutate: (change: (journal: LifecycleJournal) => void) => Promise<void>,
  docker: (args: readonly string[]) => Promise<StructuredSpawnResult | null>,
  hold: (reason: string) => never,
): Promise<void> {
  await mutate(j => {
    j.volumes[volumeId] = { role, state: `${effect}-intent`, operationId };
  });
  const result = await docker(['volume', ...verb, volumeId]);
  if (!spawnSucceeded(result) || result.stdout.trim() !== volumeId) hold(`volume '${volumeId}' ${effect} outcome unknown`);
  await mutate(j => {
    j.volumes[volumeId] = { role, state: effect === 'create' ? 'created' : 'removed', operationId };
  });
}
