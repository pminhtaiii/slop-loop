import { beforeDeadline, verifyOriginalCustody, readOriginalIssuance, awaitProvisioningTls } from './docker-lifecycle-records.ts';
/** Original operator provisioning only; no receipt/profile enrollment. */
import { randomUUID } from 'node:crypto';
import { isAbsolute, join, resolve } from 'node:path';
import type { StructuredSpawn, StructuredSpawnOptions, StructuredSpawnResult } from './docker-controller.ts';
import { pinnedDockerSpawn, spawnSucceeded, structuredSpawn } from './docker-spawn.ts';
import {
  append,
  authenticate,
  custody,
  provisioningArguments as createArgs,
  directoryIdentity,
  field,
  generateMaterial,
  holdOriginal,
  materialRecord,
  provisioningReferenceOf,
  reservationMatches,
  reserve,
  same,
  type MaterialRecord,
  type OriginalReservation,
} from './docker-workspace-provisioning-records.ts';
import type * as RecoveryVerifier from './docker-workspace-recovery.ts';
import type { PinnedDockerHost } from './docker-workspace-host.ts';

export interface WorkspaceProvisioner {
  readonly kind: 'workspace-provisioner';
}
export interface WorkspaceProvisioningCapability {
  readonly kind: 'workspace-provisioning';
}
export interface WorkspaceProvisionerConfig {
  readonly authorityRoot: string;
  readonly selectedStore: string;
  readonly namespace: string;
  readonly outerEndpoint: string;
  readonly endpoint: string;
  readonly provisioningImage: string;
  readonly preparedImage: string;
  readonly preparedArchive: string;
  readonly opensslExecutable: string;
  readonly limits: Readonly<{ memoryBytes: number; cpus: number; pids: number }>;
}
export interface ControlledProvisioningTransport {
  readonly spawn: StructuredSpawn;
  readonly generateMaterial: (root: string, issuer: string) => Promise<void>;
  readonly authenticate: (root: string, endpoint: string) => Promise<Readonly<{ server: string; client: string }> | null>;
}
type Refusal = Readonly<{ status: 'unavailable'; reason: string }>;
interface Operator {
  readonly config: WorkspaceProvisionerConfig;
  readonly transport: ControlledProvisioningTransport;
  readonly controlled: boolean;
  attempted: boolean;
}
type Issuance = Readonly<{ outer: string; inner: string; id: string; configuration: unknown; lifetime: unknown; material: MaterialRecord }>;
const operators = new WeakMap<object, Operator>();
const capabilities = new WeakMap<object, Readonly<{ operator: Operator; reservation: OriginalReservation; issuance: Issuance; verify: () => Promise<string | null>; current: () => boolean }>>();
const heldRoots = new Set<string>();
const capabilityHosts = new WeakMap<object, WorkspaceProvisioningCapability>();
let scopeVerifier: ((scope: unknown, host: PinnedDockerHost) => boolean) | undefined;
let recoveryVerifier: typeof RecoveryVerifier | undefined;
const ID = /^[a-f0-9]{64}$/u;
const DAEMON = /^[A-Za-z0-9:-]{8,128}$/u;
const LOCAL = /^(?:unix:\/\/\/[A-Za-z0-9._/-]{1,512}|npipe:\/\/\/\/\.\/pipe\/[A-Za-z0-9._-]{1,128})$/u;
const INNER = /^tcp:\/\/127\.0\.0\.1:([1-9][0-9]{0,4})$/u;
const IMAGE = /^(?:[a-z0-9./_-]+@)?sha256:[a-f0-9]{64}$/u;
function fail(): never {
  throw new Error('original-provisioning-unverified');
}
const refused = (reason = 'original-provisioning-unverified'): Refusal => Object.freeze({ status: 'unavailable', reason });
const authentic = (value: unknown): value is object => typeof value === 'object' && value !== null;

function configuration(input: WorkspaceProvisionerConfig): WorkspaceProvisionerConfig {
  const config: WorkspaceProvisionerConfig = structuredClone(input);
  const safe = (value: string) => typeof value === 'string' && isAbsolute(value) && resolve(value) === value && value.length <= 1024 && !/[\p{Cc},=]/u.test(value);
  if (
    ![config.authorityRoot, config.selectedStore, config.opensslExecutable, config.preparedArchive].every(safe) ||
    !/^[a-z][a-z0-9-]{2,31}$/u.test(config.namespace) ||
    !LOCAL.test(config.outerEndpoint) ||
    !INNER.test(config.endpoint) ||
    Number(INNER.exec(config.endpoint)?.[1]) > 65535 ||
    !IMAGE.test(config.provisioningImage) ||
    !/^sha256:[a-f0-9]{64}$/u.test(config.preparedImage)
  )
    fail();
  const limits = config.limits;
  if (
    !limits ||
    !Number.isSafeInteger(limits.memoryBytes) ||
    limits.memoryBytes <= 0 ||
    !Number.isFinite(limits.cpus) ||
    limits.cpus <= 0 ||
    limits.cpus > 64 ||
    !Number.isSafeInteger(limits.pids) ||
    limits.pids <= 0
  )
    fail();
  return Object.freeze({ ...config, limits: Object.freeze({ ...limits }) });
}

function operator(config: WorkspaceProvisionerConfig, transport: ControlledProvisioningTransport, controlled: boolean): WorkspaceProvisioner {
  const handle = Object.freeze({ kind: 'workspace-provisioner' as const });
  operators.set(handle, { config: configuration(config), transport: Object.freeze({ ...transport }), controlled, attempted: false });
  return handle;
}

/** Trusted operator configuration only; construction is effect-free. */
export function createWorkspaceProvisioner(config: WorkspaceProvisionerConfig): WorkspaceProvisioner {
  const retained = configuration(config);
  return operator(retained, { spawn: pinnedDockerSpawn, generateMaterial: (_root, issuer) => generateMaterial(retained, issuer), authenticate }, false);
}

/** Controlled transports can never mint isolated provenance. */
export function createControlledWorkspaceProvisioner(config: WorkspaceProvisionerConfig, transport: ControlledProvisioningTransport): WorkspaceProvisioner {
  if (
    !transport ||
    typeof transport.spawn !== 'function' ||
    transport.spawn === pinnedDockerSpawn ||
    transport.spawn === structuredSpawn ||
    typeof transport.generateMaterial !== 'function' ||
    typeof transport.authenticate !== 'function'
  )
    fail();
  return operator(config, transport, true);
}

async function call(op: Operator, args: readonly string[], deadline = performance.now() + 30_000): Promise<string> {
  const remaining = Math.ceil(Math.min(30_000, deadline - performance.now()));
  if (remaining <= 0) return fail();
  const result = await op.transport.spawn('docker', args, { timeoutMs: remaining, maxOutputBytes: 128 * 1024, signal: AbortSignal.timeout(remaining) });
  return spawnSucceeded(result) ? result.stdout : fail();
}
const outerPrefix = (config: WorkspaceProvisionerConfig) => [`--host=${config.outerEndpoint}`];
function prefix(config: WorkspaceProvisionerConfig): readonly string[] {
  const root = config.authorityRoot;
  return [`--host=${config.endpoint}`, '--tlsverify', `--tlscacert=${join(root, 'ca.pem')}`, `--tlscert=${join(root, 'client.pem')}`, `--tlskey=${join(root, 'client-key.pem')}`];
}
async function daemon(op: Operator, args: readonly string[], deadline?: number): Promise<string> {
  const result = (await call(op, [...args, 'info', '--format', '{{.ID}}'], deadline)).trim();
  return DAEMON.test(result) ? result : fail();
}

async function inspect(op: Operator, id: string, running: boolean, deadline?: number): Promise<Readonly<{ configuration: unknown; lifetime: unknown }>> {
  if (!ID.test(id)) return fail();
  const parsed: unknown = JSON.parse(await call(op, [...outerPrefix(op.config), 'container', 'inspect', id], deadline));
  const item: unknown = Array.isArray(parsed) && parsed.length === 1 ? parsed[0] : undefined;
  const state = field(item, 'State');
  const host = field(item, 'HostConfig');
  const config = field(item, 'Config');
  const mounts = field(item, 'Mounts');
  const port = INNER.exec(op.config.endpoint)?.[1];
  const bindings = field(host, 'PortBindings');
  const restart = field(host, 'RestartPolicy');
  const started = field(state, 'StartedAt');
  const labels = field(config, 'Labels');
  const args = createArgs(op.config, String(field(labels, 'uc03.issuer')));
  const imageIndex = args.indexOf(op.config.provisioningImage);
  if (
    field(item, 'Id') !== id ||
    !ID.test(String(field(item, 'Image')).replace(/^sha256:/u, '')) ||
    field(config, 'Image') !== op.config.provisioningImage ||
    !same(field(config, 'Entrypoint'), ['dockerd']) ||
    !same(field(config, 'Cmd'), args.slice(imageIndex + 1)) ||
    field(labels, 'uc03.namespace') !== op.config.namespace ||
    field(host, 'Privileged') !== true ||
    field(host, 'AutoRemove') !== false ||
    field(restart, 'Name') !== 'no' ||
    field(host, 'Memory') !== op.config.limits.memoryBytes ||
    field(host, 'NanoCpus') !== op.config.limits.cpus * 1e9 ||
    field(host, 'PidsLimit') !== op.config.limits.pids ||
    !same(bindings, { '2376/tcp': [{ HostIp: '127.0.0.1', HostPort: port }] })
  )
    return fail();
  if (
    !Array.isArray(mounts) ||
    mounts.length !== 1 ||
    field(mounts[0], 'Type') !== 'volume' ||
    field(mounts[0], 'Destination') !== '/var/lib/docker' ||
    field(mounts[0], 'Name') !== `${op.config.namespace}-data-${String(field(labels, 'uc03.issuer'))}` ||
    field(mounts[0], 'RW') !== true ||
    ![null, undefined].includes(field(host, 'Binds') as null | undefined)
  )
    return fail();
  if (
    field(state, 'Running') !== running ||
    field(state, 'Status') !== (running ? 'running' : 'created') ||
    field(state, 'Restarting') !== false ||
    field(state, 'Paused') !== false ||
    field(state, 'Dead') !== false ||
    field(item, 'RestartCount') !== 0
  )
    return fail();
  if (
    running
      ? typeof started !== 'string' || !/^\d{4}-\d{2}-\d{2}T[0-9:.]+Z$/u.test(started) || !Number.isSafeInteger(field(state, 'Pid')) || Number(field(state, 'Pid')) <= 0
      : started !== '0001-01-01T00:00:00Z' || field(state, 'Pid') !== 0
  )
    return fail();
  // Docker 29: null once running.
  const o = field(host, 'OomKillDisable');
  const hostFacts = { ...(host as object), OomKillDisable: o === null ? false : o };
  return { configuration: { image: field(item, 'Image'), config, host: hostFacts, mounts }, lifetime: { startedAt: started, pid: field(state, 'Pid'), restartCount: field(item, 'RestartCount') } };
}

async function observe(op: Operator, id: string, material: MaterialRecord, deadline?: number): Promise<Issuance> {
  const outer = await daemon(op, outerPrefix(op.config), deadline);
  const observed = await inspect(op, id, true, deadline);
  const peer = await op.transport.authenticate(op.config.authorityRoot, op.config.endpoint);
  if (!peer || peer.server !== material.server || peer.client !== material.client) return fail();
  const inner = await daemon(op, prefix(op.config), deadline);
  if ((await call(op, [...prefix(op.config), 'image', 'inspect', op.config.preparedImage, '--format', '{{.Id}}'], deadline)).trim() !== op.config.preparedImage) fail();
  if (!same(observed, await inspect(op, id, true, deadline)) || outer !== (await daemon(op, outerPrefix(op.config), deadline))) return fail();
  return { outer, inner, id, ...observed, material };
}

async function awaitTls(op: Operator, id: string, material: MaterialRecord, deadline: number): Promise<void> {
  return awaitProvisioningTls(
    deadline,
    () => inspect(op, id, true, deadline),
    () => op.transport.authenticate(op.config.authorityRoot, op.config.endpoint),
    material,
  );
}

async function mint(op: Operator, reservation: OriginalReservation, issuance: Issuance): Promise<WorkspaceProvisioningCapability> {
  let held = false;
  let verifying: Promise<string | null> | undefined;
  const current = () => !held && !heldRoots.has(op.config.authorityRoot) && verifying === undefined;
  const check = async (): Promise<string | null> => {
    if (held || heldRoots.has(op.config.authorityRoot)) return 'provisioning-lifetime-held';
    try {
      await verifyOriginalCustody(op.config, reservation, issuance, op.controlled, () => observe(op, issuance.id, issuance.material));
      return null;
    } catch {
      held = true;
      heldRoots.add(op.config.authorityRoot);
      // A failed write is still a refusal. Root custody/lifetime must also pass every future load.
      await holdOriginal(op.config.authorityRoot).catch(() => undefined);
      return 'provisioning-lifetime-held';
    }
  };
  const verify = (): Promise<string | null> => {
    verifying ??= check().finally(() => {
      verifying = undefined;
    });
    return verifying;
  };
  const capability = Object.freeze({ kind: 'workspace-provisioning' as const });
  capabilities.set(capability, { operator: op, reservation, issuance, verify, current });
  return capability;
}

/** One original attempt; unknown effect tails never retry or clean up. */
export async function provisionWorkspace(handle: WorkspaceProvisioner): Promise<WorkspaceProvisioningCapability | Refusal> {
  const op = authentic(handle) ? operators.get(handle) : undefined;
  if (!op || op.attempted) return refused('original-provisioning-required');
  op.attempted = true;
  const deadline = performance.now() + 300_000;
  try {
    const issuer = randomUUID();
    const reservation = await reserve(op.config, issuer, op.controlled);
    await op.transport.generateMaterial(op.config.authorityRoot, issuer);
    await custody(op.config.authorityRoot);
    const material = await materialRecord(op.config.authorityRoot, op.controlled);
    await append(op.config.authorityRoot, 1, issuer, material);
    const outer = await daemon(op, outerPrefix(op.config), deadline);
    const image = (await call(op, [...outerPrefix(op.config), 'image', 'inspect', op.config.provisioningImage, '--format', '{{.Id}}'], deadline)).trim();
    if (!/^sha256:[a-f0-9]{64}$/u.test(image)) fail();
    const args = createArgs(op.config, issuer);
    await append(op.config.authorityRoot, 2, issuer, { outer, image, args });
    const id = (await call(op, [...outerPrefix(op.config), ...args], deadline)).trim();
    if (!ID.test(id)) fail();
    const created = await inspect(op, id, false, deadline);
    if (field(created.configuration, 'image') !== image || field(field(field(created.configuration, 'config'), 'Labels'), 'uc03.issuer') !== issuer) fail();
    await append(op.config.authorityRoot, 3, issuer, { id, ...created });
    for (const name of ['ca.pem', 'server.pem', 'server-key.pem']) await call(op, [...outerPrefix(op.config), 'container', 'cp', join(op.config.authorityRoot, name), `${id}:/${name}`], deadline);
    await append(op.config.authorityRoot, 4, issuer, { id, material, load: { image: op.config.preparedImage, archive: op.config.preparedArchive } });
    const started = (await call(op, [...outerPrefix(op.config), 'container', 'start', id], deadline)).trim();
    if (started !== id) fail();
    await awaitTls(op, id, material, deadline);
    await call(op, [...prefix(op.config), 'image', 'load', '--input', op.config.preparedArchive], deadline);
    const issuance = await observe(op, id, material, deadline);
    if (issuance.outer !== outer || !same(issuance.configuration, created.configuration)) fail();
    await beforeDeadline(deadline, () => custody(op.config.authorityRoot));
    if (
      !same(await beforeDeadline(deadline, () => materialRecord(op.config.authorityRoot, op.controlled)), material) ||
      !(await beforeDeadline(deadline, () => reservationMatches(reservation, op.config)))
    )
      fail();
    await beforeDeadline(deadline, () => append(op.config.authorityRoot, 5, issuer, issuance));
    const capability = await beforeDeadline(deadline, () => mint(op, reservation, issuance));
    if (performance.now() >= deadline) fail();
    return capability;
  } catch (error) {
    heldRoots.add(op.config.authorityRoot);
    await holdOriginal(op.config.authorityRoot).catch(() => undefined);
    return refused(error instanceof Error && error.message === 'custody-platform-unsupported' ? error.message : undefined);
  }
}

/** Fresh-process load; never initializes records or adopts a daemon. */
export async function loadWorkspaceProvisioning(handle: WorkspaceProvisioner): Promise<WorkspaceProvisioningCapability | Refusal> {
  const op = authentic(handle) ? operators.get(handle) : undefined;
  if (!op) return refused('original-provisioning-required');
  try {
    const { original, issued } = await readOriginalIssuance(op.config, op.controlled);
    const capability = await mint(op, original, issued);
    const retained = capabilities.get(capability);
    if (!retained || (await retained.verify())) fail();
    return capability;
  } catch (error) {
    return refused(error instanceof Error && error.message === 'custody-platform-unsupported' ? error.message : undefined);
  }
}

/** Trusted composition: copies and foreign stores refuse. */
export async function workspaceProvisioningHost(value: unknown, selectedStore: string): Promise<PinnedDockerHost | null> {
  const retained = authentic(value) ? capabilities.get(value) : undefined;
  if (!retained || !same(await directoryIdentity(selectedStore).catch(() => null), retained.reservation.store) || (await retained.verify())) return null;
  const { operator: op, issuance } = retained;
  const startedAt = field(issuance.lifetime, 'startedAt');
  if (typeof startedAt !== 'string') return null;
  const host: PinnedDockerHost = Object.freeze({
    endpoint: op.config.endpoint,
    daemonIdentity: issuance.inner,
    namespace: op.config.namespace,
    tier: op.controlled ? 'controlled' : 'isolated',
    prefix: Object.freeze(prefix(op.config)),
    lifetime: provisioningReferenceOf({ endpoint: op.config.outerEndpoint, containerId: issuance.id, startedAt }),
    store: retained.reservation.store.path,
    verify: retained.verify,
  });
  capabilityHosts.set(host, value as WorkspaceProvisioningCapability);
  return host;
}

/** Private transport requires original host identity and B for effects. */
export async function invokeWorkspaceProvisioning(
  authority: WorkspaceProvisioningCapability,
  host: PinnedDockerHost,
  args: readonly string[],
  options: StructuredSpawnOptions,
  scope?: unknown,
): Promise<StructuredSpawnResult | null> {
  args = Object.freeze([...args]);
  const retained = authentic(authority) ? capabilities.get(authority) : undefined;
  if (
    !retained ||
    capabilityHosts.get(host) !== authority ||
    !(await pinnedCallAllowed(host, args, scope)) ||
    (await retained.verify()) !== null ||
    !retained.current() ||
    !pinnedCallCurrent(host, args, scope)
  )
    return null;
  return retained.operator.transport.spawn('docker', [...host.prefix, ...args], options);
}

/** Fixed B scope guard. Loading A/B is deferred until an actual effect supplies a scope. */
export async function pinnedCallAllowed(host: PinnedDockerHost, args: readonly string[], scope?: unknown): Promise<boolean> {
  if (!observation(args)) {
    if (!authentic(scope)) return false;
    scopeVerifier ??= (await import('./docker-owned-lifecycle.ts')).scopeOwnsPinnedHost;
  }
  if (observation(args) || scopeVerifier?.(scope, host) === true) return true;
  recoveryVerifier ??= await import('./docker-workspace-recovery.ts');
  return recoveryVerifier.recoveryCallAllowed(scope, host, args);
}
const observation = (args: readonly string[]): boolean =>
  (args[0] === 'info' && args.length === 1) || (args[0] === 'container' && ['inspect', 'ls'].includes(args[1] ?? '')) || (args[0] === 'volume' && ['inspect', 'ls'].includes(args[1] ?? ''));
/** Final synchronous scope check after the owner's registry check. */
export function pinnedCallCurrent(host: PinnedDockerHost, args: readonly string[], scope?: unknown): boolean {
  return observation(args) || scopeVerifier?.(scope, host) === true || recoveryVerifier?.recoveryCallCurrent(scope, host, args) === true;
}

/** Trusted bootstrap observes verified original store and container facts without granting enrollment or changing them. */
export async function originalWorkspaceProvisioning(value: unknown): Promise<Readonly<{ store: string; containerId: string }> | null> {
  const retained = authentic(value) ? capabilities.get(value) : undefined;
  if (!retained || (await retained.verify()) !== null || !retained.current()) return null;
  return { store: retained.reservation.store.path, containerId: retained.issuance.id };
}
