/**
 * Private host capability registry. Controlled issuers validate synthetic lifetime facts without production trust.
 * Production issuance refuses until an authorized provisioner enforces selected-store namespace exclusion.
 * Host verification is repeated before each operation; copied configuration never grants authority.
 */
import { realpath } from 'node:fs/promises';
import { isAbsolute, resolve } from 'node:path';
import type { DurableStore } from '../persistence/store.ts';
import type { StructuredSpawn, StructuredSpawnOptions, StructuredSpawnResult } from './docker-controller.ts';
import { pinnedDockerSpawn, spawnSucceeded, structuredSpawn } from './docker-spawn.ts';
import { invokeWorkspaceProvisioning, pinnedCallAllowed, pinnedCallCurrent, workspaceProvisioningHost, type WorkspaceProvisioningCapability } from './docker-workspace-provisioning.ts';
import { provisioningReferenceOf } from './docker-workspace-provisioning-records.ts';
export { provisioningReferenceOf } from './docker-workspace-provisioning-records.ts';

const ENDPOINT = /^(?:unix:\/\/\/[A-Za-z0-9._/-]{1,512}|npipe:\/\/\/\/\.\/pipe\/[A-Za-z0-9._-]{1,128}|tcp:\/\/[A-Za-z0-9.-]{1,253}:[0-9]{1,5})$/u;
const LOCAL_ENDPOINT = /^(?:unix:\/\/\/[A-Za-z0-9._/-]{1,512}|npipe:\/\/\/\/\.\/pipe\/[A-Za-z0-9._-]{1,128})$/u;
const LOOPBACK_TCP = /^tcp:\/\/127\.0\.0\.1:([1-9][0-9]{0,4})$/u;
const DAEMON_ID = /^[A-Za-z0-9:-]{8,128}$/u;
const NAMESPACE = /^[a-z][a-z0-9-]{2,31}$/u;
const DIGEST = /^sha256:[a-f0-9]{64}$/u;
const FULL_ID = /^[a-f0-9]{64}$/u;
const OP: StructuredSpawnOptions = Object.freeze({ timeoutMs: 30_000, maxOutputBytes: 64 * 1024 });

/** Client TLS material for a `tcp://` endpoint: absolute paths passed as explicit CLI arguments, never via environment. */
export type WorkspaceLifecycleTls = Readonly<{ caCert: string; clientCert: string; clientKey: string }>;
/** The outer daemon (local socket/pipe only) and full ID of the owned privileged container running the isolated daemon. */
export type WorkspaceProvisioning = Readonly<{ endpoint: string; containerId: string }>;
/** Pinned operational host inputs. Validation proves shape only: none of these facts grants namespace or daemon trust. */
export type WorkspaceLifecycleHostConfig = Readonly<{
  endpoint: string;
  daemonIdentity: string;
  namespace: string;
  selectedStore: string;
  provisioningReference: string;
  tls?: WorkspaceLifecycleTls;
  provisioning?: WorkspaceProvisioning;
}>;
export type WorkspaceLifecycleRefusal = Readonly<{ status: 'refused' | 'unavailable'; reason: string }>;
export type DockerHostTier = 'controlled' | 'isolated';
/** The pinned call surface of an authentic host: every lifecycle call is prefixed with {@link PinnedDockerHost.prefix}. */
export type PinnedDockerHost = Readonly<{
  endpoint: string;
  daemonIdentity: string;
  namespace: string;
  tier: DockerHostTier;
  prefix: readonly string[];
  /** Digest of the exact daemon lifetime the host was issued for; bound into every lifecycle journal. */
  lifetime: string;
  /** Real path of the selected store the host was issued for; null only for controlled substrates. */
  store: string | null;
  /** Null while the issued lifetime still holds; otherwise a refusal reason. */
  verify: () => Promise<string | null>;
}>;

/** A Docker host whose namespace/daemon trust was established by an issuer in this module. */
export interface TrustedDockerHost {
  readonly tier: DockerHostTier;
}
/** Lazily issues the host for one selected store; refusals carry no host. */
export type WorkspaceHostProvider = (store: DurableStore) => Promise<TrustedDockerHost | WorkspaceLifecycleRefusal>;
type ControlledHostOptions = Readonly<{ endpoint: string; daemonIdentity: string; namespace: string; spawn: StructuredSpawn; tls?: WorkspaceLifecycleTls }>;

const hosts = new WeakMap<object, PinnedDockerHost>();
const transports = new WeakMap<object, StructuredSpawn | WorkspaceProvisioningCapability>();
const controlledSpawns = new WeakMap<StructuredSpawn, Omit<ControlledHostOptions, 'spawn'>>();
const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const safePath = (v: unknown): v is string => typeof v === 'string' && isAbsolute(v) && v.length <= 1024 && !/[\p{Cc},=]/u.test(v);
const refusal = (status: 'refused' | 'unavailable', reason: string): WorkspaceLifecycleRefusal => Object.freeze({ status, reason });
const realSpawn = (spawn: unknown) => spawn === structuredSpawn || spawn === pinnedDockerSpawn;

function validTls(endpoint: string, tls: unknown): WorkspaceLifecycleTls | null | undefined {
  if (tls === undefined) return undefined;
  const keys = ['caCert', 'clientCert', 'clientKey'];
  const ok = isRecord(tls) && endpoint.startsWith('tcp://') && Object.keys(tls).length === 3 && keys.every(key => safePath(tls[key]));
  return ok ? Object.freeze({ caCert: String(tls['caCert']), clientCert: String(tls['clientCert']), clientKey: String(tls['clientKey']) }) : null;
}

function validProvisioning(value: unknown): WorkspaceProvisioning | null | undefined {
  if (value === undefined) return undefined;
  if (!isRecord(value) || Object.keys(value).length !== 2 || typeof value['endpoint'] !== 'string' || !LOCAL_ENDPOINT.test(value['endpoint'])) return null;
  return typeof value['containerId'] === 'string' && FULL_ID.test(value['containerId']) ? Object.freeze({ endpoint: value['endpoint'], containerId: value['containerId'] }) : null;
}

/** Exact shape of the pinned host section; it grants nothing. */
export function validateWorkspaceLifecycleHostConfig(value: unknown): WorkspaceLifecycleHostConfig | null {
  if (!isRecord(value)) return null;
  const keys = ['endpoint', 'daemonIdentity', 'namespace', 'selectedStore', 'provisioningReference'];
  if (Object.keys(value).some(key => !keys.includes(key) && key !== 'tls' && key !== 'provisioning') || !keys.every(key => typeof value[key] === 'string')) return null;
  const v = value as WorkspaceLifecycleHostConfig;
  const tls = validTls(v.endpoint, value['tls']);
  const provisioning = validProvisioning(value['provisioning']);
  const ok = ENDPOINT.test(v.endpoint) && DAEMON_ID.test(v.daemonIdentity) && NAMESPACE.test(v.namespace) && DIGEST.test(v.provisioningReference) && tls !== null && provisioning !== null;
  return ok && safePath(v.selectedStore) ? Object.freeze({ ...v, ...(tls ? { tls } : {}), ...(provisioning ? { provisioning } : {}) }) : null;
}

function prefixOf(endpoint: string, tls: WorkspaceLifecycleTls | undefined): readonly string[] {
  // Every call's leading arguments: the pinned endpoint and, for TLS, verified client material.
  const tlsArgs = tls ? ['--tlsverify', `--tlscacert=${tls.caCert}`, `--tlscert=${tls.clientCert}`, `--tlskey=${tls.clientKey}`] : [];
  return Object.freeze([`--host=${endpoint}`, ...tlsArgs]);
}

function register(facts: PinnedDockerHost, transport: StructuredSpawn | WorkspaceProvisioningCapability): TrustedDockerHost {
  const host = Object.freeze({ tier: facts.tier });
  const pinned = Object.freeze(facts);
  hosts.set(host, pinned);
  transports.set(pinned, transport);
  return host;
}

/** Internal transport boundary: facts are authenticated by identity; effects also require B's genuine open scope. */
export async function invokePinnedHost(host: PinnedDockerHost, args: readonly string[], options: StructuredSpawnOptions, scope?: unknown): Promise<StructuredSpawnResult | null> {
  args = Object.freeze([...args]);
  const transport = isRecord(host) ? transports.get(host) : undefined;
  if (!transport || !(await pinnedCallAllowed(host, args, scope)) || !pinnedCallCurrent(host, args, scope)) return null;
  return typeof transport === 'function' ? transport('docker', [...host.prefix, ...args], options) : invokeWorkspaceProvisioning(transport, host, args, options, scope);
}

async function call(spawn: StructuredSpawn, args: readonly string[]): Promise<string | null> {
  try {
    const result = await spawn('docker', args, OP);
    return spawnSucceeded(result) ? result.stdout : null;
  } catch {
    // Recover: a thrown client is an unknown outcome, never a confirmation.
    return null;
  }
}

async function daemonIs(spawn: StructuredSpawn, prefix: readonly string[], identity: string): Promise<string | null> {
  return (await call(spawn, [...prefix, 'info', '--format', '{{.ID}}']))?.trim() === identity ? null : 'daemon-identity-unverified';
}

/** Explicitly controlled substrate for source/controlled tests; it supports no real-tier claim. */
export function createControlledDockerHost(options: ControlledHostOptions): TrustedDockerHost {
  const { endpoint, daemonIdentity, namespace, spawn: hostSpawn } = options;
  const tls = validTls(endpoint, options.tls);
  if (!ENDPOINT.test(endpoint) || !DAEMON_ID.test(daemonIdentity) || !NAMESPACE.test(namespace) || typeof hostSpawn !== 'function' || tls === null) throw new Error('INVALID_HOST_CONFIG');
  if (realSpawn(hostSpawn)) throw new Error('CONTROLLED_HOST_REQUIRES_CONTROLLED_SPAWN');
  const prefix = prefixOf(endpoint, tls);
  const verify = () => daemonIs(hostSpawn, prefix, daemonIdentity);
  return register({ endpoint, daemonIdentity, namespace, tier: 'controlled', prefix, lifetime: `controlled:${daemonIdentity}`, store: null, verify }, hostSpawn);
}

/** Declares a controlled substrate spawn for runtime composition; an undeclared injected spawn never receives a host. */
export function declareControlledWorkspaceSpawn<T extends StructuredSpawn>(spawn: T, options: Omit<ControlledHostOptions, 'spawn'>): T {
  createControlledDockerHost({ ...options, spawn });
  controlledSpawns.set(spawn, Object.freeze({ ...options }));
  return spawn;
}

/** The pinned surface of a host minted here; anything else, including copies, is undefined. */
export function pinnedHostOf(value: unknown): PinnedDockerHost | undefined {
  return isRecord(value) ? hosts.get(value) : undefined;
}

type Inspected = Readonly<{ startedAt: string } | { reason: string }>;
const field = (value: unknown, key: string): unknown => (isRecord(value) ? value[key] : undefined);

/** Validates the outer provisioning container; Env is read for the TLS flag only and never retained. */
function provisioningFacts(stdout: string | null, config: WorkspaceLifecycleHostConfig, provisioning: WorkspaceProvisioning, port: string): Inspected {
  let parsed: unknown;
  try {
    parsed = JSON.parse(stdout ?? '');
  } catch {
    // Translate: malformed inspect output is an unverified provisioning, never absence.
    return { reason: 'provisioning-unverified' };
  }
  const item: unknown = Array.isArray(parsed) && parsed.length === 1 ? parsed[0] : undefined;
  const state = field(item, 'State');
  const hostConfig = field(item, 'HostConfig');
  const startedAt = field(state, 'StartedAt');
  const running = field(state, 'Running') === true && field(state, 'Status') === 'running' && field(state, 'Restarting') === false && field(state, 'Paused') === false;
  if (field(item, 'Id') !== provisioning.containerId || !running || typeof startedAt !== 'string' || !/^\d{4}-\d{2}-\d{2}T[0-9:.]+Z$/u.test(startedAt)) return { reason: 'provisioning-not-running' };
  const mounts = field(item, 'Mounts');
  const binds = field(hostConfig, 'Binds');
  const isolated = Array.isArray(mounts) && mounts.every(mount => field(mount, 'Type') === 'volume') && (binds === null || (Array.isArray(binds) && binds.length === 0));
  if (field(hostConfig, 'Privileged') !== true || !isolated) return { reason: 'provisioning-not-isolated' };
  const ports = field(hostConfig, 'PortBindings');
  const bindings = isRecord(ports) ? Object.values(ports) : [];
  const exposed = bindings.length === 1 && Array.isArray(bindings[0]) && bindings[0].length === 1 && field(bindings[0][0], 'HostIp') === '127.0.0.1' && field(bindings[0][0], 'HostPort') === port;
  if (!exposed || !['no', ''].includes(String(field(field(hostConfig, 'RestartPolicy'), 'Name')))) return { reason: 'provisioning-endpoint-unpinned' };
  const config_ = field(item, 'Config');
  const env = field(config_, 'Env');
  const mtls = Array.isArray(env) && env.some(entry => typeof entry === 'string' && /^DOCKER_TLS_CERTDIR=\S+$/u.test(entry));
  if (field(field(config_, 'Labels'), 'uc03.namespace') !== config.namespace || !mtls) return { reason: 'provisioning-identity-mismatch' };
  return provisioningReferenceOf({ ...provisioning, startedAt }) === config.provisioningReference ? { startedAt } : { reason: 'provisioning-lifetime-mismatch' };
}

function lines(stdout: string | null): readonly string[] | null {
  return stdout === null ? null : stdout.split('\n').filter(line => line.trim() !== '');
}

/** Only this namespace's journalled lifecycle may exist on the isolated daemon when a host is issued. */
async function foreignFree(spawn: StructuredSpawn, prefix: readonly string[], namespace: string): Promise<boolean> {
  const containers = lines(await call(spawn, [...prefix, 'container', 'ls', '--all', '--no-trunc', '--format', '{{.Names}}']));
  const volumes = lines(await call(spawn, [...prefix, 'volume', 'ls', '--format', '{{.Name}}']));
  const labelled = lines(await call(spawn, [...prefix, 'volume', 'ls', '--filter', 'label=uc03.lifecycle', '--format', '{{.Name}}']));
  const owned = new RegExp(`^${namespace}-(?:anchor|helper|execution)-[0-9a-f-]{36}$`, 'u');
  return !!containers && !!volumes && !!labelled && containers.every(name => owned.test(name)) && volumes.length === labelled.length && volumes.every(name => labelled.includes(name));
}

async function issue(configValue: unknown, store: DurableStore, spawn: StructuredSpawn, tier: DockerHostTier): Promise<TrustedDockerHost | WorkspaceLifecycleRefusal> {
  const config = validateWorkspaceLifecycleHostConfig(configValue);
  const port = config ? LOOPBACK_TCP.exec(config.endpoint)?.[1] : undefined;
  if (!config || !config.tls || !config.provisioning || port === undefined) return refusal('refused', 'isolated-config-invalid');
  const selected = await realpath(store.baseDir).catch(() => null);
  if (selected === null || selected !== (await realpath(resolve(config.selectedStore)).catch(() => null))) return refusal('refused', 'selected-store-mismatch');
  const { provisioning, endpoint, daemonIdentity, namespace } = config;
  const prefix = prefixOf(endpoint, config.tls);
  const verify = async (): Promise<string | null> => {
    const outer = provisioningFacts(await call(spawn, [`--host=${provisioning.endpoint}`, 'container', 'inspect', provisioning.containerId]), config, provisioning, port);
    return 'reason' in outer ? outer.reason : daemonIs(spawn, prefix, daemonIdentity);
  };
  const failed = await verify();
  if (failed) return refusal('unavailable', failed);
  if (!(await foreignFree(spawn, prefix, namespace))) return refusal('unavailable', 'foreign-resources');
  return register({ endpoint, daemonIdentity, namespace, tier, prefix, lifetime: config.provisioningReference, store: selected, verify }, spawn);
}

/** Production issuance stays closed until an authorized provisioning issuer enforces namespace exclusion. Configuration and observational checks alone cannot grant this capability. */
export async function issueIsolatedDockerHost(config: unknown, store: DurableStore, authority?: WorkspaceProvisioningCapability): Promise<TrustedDockerHost | WorkspaceLifecycleRefusal> {
  const selected = config === undefined ? undefined : validateWorkspaceLifecycleHostConfig(config);
  if (selected === null || (selected && !selected.provisioning)) return refusal('refused', 'isolated-config-invalid');
  if (!authority) return refusal('unavailable', 'trusted-provisioning-required');
  const facts = await workspaceProvisioningHost(authority, store.baseDir);
  if (!facts) return refusal('unavailable', 'trusted-provisioning-required');
  if (
    selected &&
    (selected.endpoint !== facts.endpoint ||
      selected.daemonIdentity !== facts.daemonIdentity ||
      selected.namespace !== facts.namespace ||
      selected.provisioningReference !== facts.lifetime ||
      (await realpath(selected.selectedStore).catch(() => null)) !== facts.store ||
      !selected.tls ||
      !prefixOf(selected.endpoint, selected.tls).every((arg, index) => arg === facts.prefix[index]))
  )
    return refusal('refused', 'provisioning-config-mismatch');
  return register(facts, authority);
}

/** The same verification over a controlled substrate; the host stays `controlled` and grants no production trust. */
export function issueControlledIsolatedHost(config: unknown, store: DurableStore, spawn: StructuredSpawn): Promise<TrustedDockerHost | WorkspaceLifecycleRefusal> {
  if (typeof spawn !== 'function' || realSpawn(spawn)) return Promise.resolve(refusal('refused', 'controlled-spawn-required'));
  return issue(config, store, spawn, 'controlled');
}

/**
 * Runtime host selection: a declared controlled spawn yields its controlled host; the default spawn uses the
 * production issuer for the pinned config (refusing when none is pinned); any other injected spawn refuses.
 */
export function workspaceHostProvider(spawn: StructuredSpawn | undefined, config: WorkspaceLifecycleHostConfig | undefined, authority?: WorkspaceProvisioningCapability): WorkspaceHostProvider {
  const controlled = spawn === undefined ? undefined : controlledSpawns.get(spawn);
  if (controlled && spawn) return async () => createControlledDockerHost({ ...controlled, spawn });
  // A genuine provisioning capability carries its own private transport; a campaign's observing spawn wrapper never reaches it.
  if (spawn !== undefined && !realSpawn(spawn) && authority === undefined) return async () => refusal('refused', 'undeclared-controlled-spawn');
  return async store => (config || authority ? issueIsolatedDockerHost(config, store, authority) : refusal('unavailable', 'host-unconfigured'));
}
