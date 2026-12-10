import { spawn } from 'node:child_process';
import { isAbsolute } from 'node:path';
import type { Readable } from 'node:stream';
import type { StructuredSpawn, StructuredSpawnOptions, StructuredSpawnResult } from './docker-controller.ts';
import { truncateUtf8 } from './docker-workspace-policy.ts';

const ENDPOINT = /^(?:unix:\/\/\/[A-Za-z0-9._/-]{1,512}|npipe:\/\/\/\/\.\/pipe\/[A-Za-z0-9._-]{1,128}|tcp:\/\/[A-Za-z0-9.-]{1,253}:[0-9]{1,5})$/u;
const DAEMON_ID = /^[A-Za-z0-9:-]{8,128}$/u;
const NAMESPACE = /^[a-z][a-z0-9-]{2,31}$/u;
const DIGEST = /^sha256:[a-f0-9]{64}$/u;

/** Client TLS material for a `tcp://` endpoint: absolute paths passed as explicit CLI arguments, never via environment. */
export type WorkspaceLifecycleTls = Readonly<{ caCert: string; clientCert: string; clientKey: string }>;
/** Pinned host inputs. Validation proves shape only: none of these facts grants namespace or daemon trust. */
export type WorkspaceLifecycleHostConfig = Readonly<{ endpoint: string; daemonIdentity: string; namespace: string; selectedStore: string; provisioningReference: string; tls?: WorkspaceLifecycleTls }>;
export type WorkspaceLifecycleRefusal = Readonly<{ status: 'refused' | 'unavailable'; reason: string }>;
/** The pinned call surface of an authentic host: every lifecycle call is prefixed with {@link PinnedDockerHost.prefix}. */
export type PinnedDockerHost = Readonly<{ endpoint: string; daemonIdentity: string; namespace: string; tier: 'controlled'; spawn: StructuredSpawn; prefix: readonly string[] }>;

/** A Docker host whose namespace/daemon trust was established; only the controlled substrate exists today. */
export interface TrustedDockerHost {
  readonly tier: 'controlled';
}

const hosts = new WeakMap<object, PinnedDockerHost>();
const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const safePath = (v: unknown): v is string => typeof v === 'string' && isAbsolute(v) && v.length <= 1024 && !/[\p{Cc},=]/u.test(v);

function validTls(endpoint: string, tls: unknown): WorkspaceLifecycleTls | null | undefined {
  if (tls === undefined) return undefined;
  const keys = ['caCert', 'clientCert', 'clientKey'];
  const ok = isRecord(tls) && endpoint.startsWith('tcp://') && Object.keys(tls).length === 3 && keys.every(key => safePath(tls[key]));
  return ok ? Object.freeze({ caCert: String(tls['caCert']), clientCert: String(tls['clientCert']), clientKey: String(tls['clientKey']) }) : null;
}

export function validateWorkspaceLifecycleHostConfig(value: unknown): WorkspaceLifecycleHostConfig | null {
  if (!isRecord(value)) return null;
  const keys = ['endpoint', 'daemonIdentity', 'namespace', 'selectedStore', 'provisioningReference'];
  const extra = Object.keys(value).filter(key => !keys.includes(key));
  if ((extra.length > 0 && (extra.length > 1 || extra[0] !== 'tls')) || !keys.every(key => typeof value[key] === 'string')) return null;
  const v = value as WorkspaceLifecycleHostConfig;
  const tls = validTls(v.endpoint, value['tls']);
  const ok = ENDPOINT.test(v.endpoint) && DAEMON_ID.test(v.daemonIdentity) && NAMESPACE.test(v.namespace) && DIGEST.test(v.provisioningReference) && tls !== null;
  return ok && safePath(v.selectedStore) ? Object.freeze({ ...v, ...(tls ? { tls } : {}) }) : null;
}

/**
 * Production host route. The repository has no verifier for host-enforced exclusive namespace control or
 * retained daemon lifetime, and pinned inputs or booleans cannot establish them, so this never resolves.
 */
export function resolvePinnedDockerHost(config: unknown): WorkspaceLifecycleRefusal {
  return validateWorkspaceLifecycleHostConfig(config) ? { status: 'unavailable', reason: 'host-enforcement-unverified' } : { status: 'refused', reason: 'invalid-config' };
}

/** Explicitly controlled substrate for source/controlled tests; it supports no real-tier claim. */
export function createControlledDockerHost(options: Readonly<{ endpoint: string; daemonIdentity: string; namespace: string; spawn: StructuredSpawn; tls?: WorkspaceLifecycleTls }>): TrustedDockerHost {
  const { endpoint, daemonIdentity, namespace, spawn: hostSpawn } = options;
  const tls = validTls(endpoint, options.tls);
  if (!ENDPOINT.test(endpoint) || !DAEMON_ID.test(daemonIdentity) || !NAMESPACE.test(namespace) || typeof hostSpawn !== 'function' || tls === null) throw new Error('INVALID_HOST_CONFIG');
  if (hostSpawn === structuredSpawn) throw new Error('CONTROLLED_HOST_REQUIRES_CONTROLLED_SPAWN');
  // Every call's leading arguments: the pinned endpoint and, for TLS, verified client material.
  const tlsArgs = tls ? ['--tlsverify', `--tlscacert=${tls.caCert}`, `--tlscert=${tls.clientCert}`, `--tlskey=${tls.clientKey}`] : [];
  const host = Object.freeze({ tier: 'controlled' as const });
  hosts.set(host, Object.freeze({ endpoint, daemonIdentity, namespace, tier: 'controlled', spawn: hostSpawn, prefix: Object.freeze([`--host=${endpoint}`, ...tlsArgs]) }));
  return host;
}

/** The pinned surface of a host minted here; anything else, including copies, is undefined. */
export function pinnedHostOf(value: unknown): PinnedDockerHost | undefined {
  return isRecord(value) ? hosts.get(value) : undefined;
}

// Longest UTF-8 character is 4 bytes, so 3 spare bytes keep a character split by the cap decodable for truncateUtf8.
const CAPTURE_SLACK_BYTES = 3;
// A timed-out child that ignores or lags SIGTERM still has to settle the promise.
const SIGKILL_GRACE_MS = 2_000;

/** The only parent variables the Docker CLI receives; everything else, including provider credentials, stays in this process. */
export const SPAWN_ENV_ALLOWLIST: readonly string[] = ['PATH', 'SystemRoot', 'DOCKER_HOST', 'DOCKER_CONFIG', 'HOME', 'USERPROFILE', 'TEMP', 'TMP'];

/**
 * Workspace lifecycle calls pin `--host` themselves, so no inherited daemon or context selector reaches them:
 * `DOCKER_HOST`, `DOCKER_CONTEXT` and `DOCKER_CONFIG` (whose `currentContext` selects a daemon) are dropped.
 */
export const PINNED_SPAWN_ENV_ALLOWLIST: readonly string[] = SPAWN_ENV_ALLOWLIST.filter(key => key !== 'DOCKER_HOST' && key !== 'DOCKER_CONFIG');

function allowlistedEnv(parent: NodeJS.ProcessEnv, allowlist: readonly string[] = SPAWN_ENV_ALLOWLIST): Record<string, string> {
  const env: Record<string, string> = {};
  for (const key of allowlist) {
    const value = parent[key];
    if (value !== undefined) env[key] = value;
  }
  return env;
}

interface Capture {
  readonly chunks: Buffer[];
  received: number;
  kept: number;
}

function capture(stream: Readable | null, maxBytes: number): Capture {
  const state: Capture = { chunks: [], received: 0, kept: 0 };
  stream?.on('data', (chunk: Buffer) => {
    state.received += chunk.length;
    const room = maxBytes + CAPTURE_SLACK_BYTES - state.kept;
    if (room <= 0) return; // Drain the rest of the stream without buffering it.
    const kept = chunk.subarray(0, room);
    state.chunks.push(kept);
    state.kept += kept.length;
  });
  return state;
}

function capturedText(state: Capture, maxBytes: number): string {
  return truncateUtf8(Buffer.concat(state.chunks).toString('utf8'), maxBytes).text;
}

export const structuredSpawn: StructuredSpawn = (command, args, options) => spawnWith(SPAWN_ENV_ALLOWLIST, command, args, options);

/** The same bounded spawn with {@link PINNED_SPAWN_ENV_ALLOWLIST}: inherited Docker host/context/config selectors never apply. */
export const pinnedDockerSpawn: StructuredSpawn = (command, args, options) => spawnWith(PINNED_SPAWN_ENV_ALLOWLIST, command, args, options);

function spawnWith(allowlist: readonly string[], ...[command, args, options]: Parameters<StructuredSpawn>): ReturnType<StructuredSpawn> {
  if (options.signal?.aborted) {
    return Promise.resolve({ exitCode: null, stdout: '', stderr: '', timedOut: false, cancelled: true, truncated: false });
  }
  return new Promise((resolve, reject) => {
    // argv array only: no shell ever parses an argument; the child gets an allowlisted environment, never the host's.
    const child = spawn(command, [...args], { shell: false, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true, env: allowlistedEnv(process.env, allowlist) });
    const limit = options.maxOutputBytes;
    const stdout = capture(child.stdout, limit);
    const stderr = capture(child.stderr, limit);

    let timedOut = false;
    let cancelled = false;
    let stopping = false;
    let killTimer: ReturnType<typeof setTimeout> | undefined;
    const stopChild = () => {
      if (stopping) return;
      stopping = true;
      clearTimeout(timer);
      options.signal?.removeEventListener('abort', onAbort);
      // shortcut: kills only the direct child; a Windows .cmd shim's grandchild survives, add a tree kill when docker is launched through a shim.
      child.kill();
      killTimer = setTimeout(() => child.kill('SIGKILL'), SIGKILL_GRACE_MS);
    };
    const timer = setTimeout(() => {
      if (stopping) return;
      timedOut = true;
      stopChild();
    }, options.timeoutMs);
    const onAbort = () => {
      if (stopping) return;
      cancelled = true;
      stopChild();
    };
    options.signal?.addEventListener('abort', onAbort, { once: true });

    child.on('spawn', () => {
      // A child that exits before reading a large stdin emits EPIPE; the close handler reports the exit code.
      child.stdin?.on('error', () => undefined);
      child.stdin?.end(options.stdin);
    });
    child.on('close', code => {
      clearTimeout(timer);
      clearTimeout(killTimer);
      options.signal?.removeEventListener('abort', onAbort);
      resolve({
        exitCode: code,
        stdout: capturedText(stdout, limit),
        stderr: capturedText(stderr, limit),
        timedOut,
        ...(cancelled ? { cancelled: true } : {}),
        truncated: stdout.received > limit || stderr.received > limit,
      });
    });
    child.on('error', error => {
      clearTimeout(timer);
      clearTimeout(killTimer);
      options.signal?.removeEventListener('abort', onAbort);
      reject(new Error(`SPAWN_FAILED: could not start '${command}': ${error.message}`, { cause: error }));
    });
  });
}

/** A known exit code that did not time out, get cancelled or truncate. */
export const spawnSettled = (r: StructuredSpawnResult | null): r is StructuredSpawnResult & { exitCode: number } =>
  r !== null && r.exitCode !== null && !r.timedOut && r.cancelled !== true && r.truncated !== true;
/** A settled zero exit. */
export const spawnSucceeded = (r: StructuredSpawnResult | null): r is StructuredSpawnResult & { exitCode: 0 } => spawnSettled(r) && r.exitCode === 0;

/** One pinned-host Docker call; a thrown client is an unknown outcome, represented as null. */
export async function callPinnedHost(host: PinnedDockerHost, args: readonly string[], options: StructuredSpawnOptions): Promise<StructuredSpawnResult | null> {
  try {
    return await host.spawn('docker', [...host.prefix, ...args], options);
  } catch {
    // Recover: the caller treats null as an unresolved outcome, never as absence.
    return null;
  }
}

const PINNED_OP: StructuredSpawnOptions = Object.freeze({ timeoutMs: 30_000, maxOutputBytes: 64 * 1024 });

/**
 * Exact-ID `start --attach` then `wait`: the result carries start's output and wait's exit code. A start without a
 * settled reply (lost, thrown, timed out or cancelled) is never awaited and reports a null exit code.
 */
export async function startAndWaitPinned(host: PinnedDockerHost, id: string, stdin: boolean, options: StructuredSpawnOptions): Promise<StructuredSpawnResult> {
  const started = performance.now();
  const start = await callPinnedHost(host, ['container', 'start', '--attach', ...(stdin ? ['--interactive'] : []), id], options);
  const durationMs = Math.max(0, Math.round(performance.now() - started));
  const waited = spawnSettled(start) ? await callPinnedHost(host, ['container', 'wait', id], PINNED_OP) : null;
  const code = spawnSucceeded(waited) ? waited.stdout.trim() : '';
  const parsed = /^[0-9]{1,3}$/u.test(code) ? Number(code) : null;
  const exitCode = spawnSettled(start) && parsed !== null && parsed <= 255 && start.exitCode === parsed ? parsed : null;
  const cancelled = start?.cancelled === true ? { cancelled: true } : {};
  return { durationMs, exitCode, stdout: start?.stdout ?? '', stderr: start?.stderr ?? '', timedOut: start?.timedOut === true, ...cancelled, truncated: start?.truncated === true };
}

/** Exact-ID force removal (never `-v`), true only when a same-endpoint inspect then reports that exact ID not found. */
export async function removeAndConfirmPinned(host: PinnedDockerHost, id: string): Promise<boolean> {
  const removed = await callPinnedHost(host, ['container', 'rm', '--force', id], PINNED_OP);
  const absent = spawnSucceeded(removed) && removed.stdout.trim() === id ? await callPinnedHost(host, ['container', 'inspect', id], PINNED_OP) : null;
  return spawnSettled(absent) && absent.exitCode !== 0 && new RegExp(`^Error(?: response from daemon)?: No such (?:object|container): ${id}$`, 'u').test(absent.stderr.trim());
}

/** Exact `volume inspect` through a pinned host: present, confirmed absent, or null for any other outcome. */
export async function inspectPinnedVolume(host: PinnedDockerHost, volumeId: string): Promise<'present' | 'absent' | null> {
  const result = await callPinnedHost(host, ['volume', 'inspect', volumeId], PINNED_OP);
  if (spawnSucceeded(result)) return 'present';
  return spawnSettled(result) && /\bno such volume\b/iu.test(result.stderr) ? 'absent' : null;
}
