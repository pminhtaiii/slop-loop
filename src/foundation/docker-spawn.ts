import { timeDocker } from './docker-operation-timing.ts';
export { createControlledDockerHost, pinnedHostOf } from './docker-workspace-host.ts';
export type { TrustedDockerHost, PinnedDockerHost, WorkspaceLifecycleRefusal } from './docker-workspace-host.ts';
import { spawn } from 'node:child_process';
import type { Readable } from 'node:stream';
import type { StructuredSpawn, StructuredSpawnOptions, StructuredSpawnResult } from './docker-controller.ts';
import type { PinnedDockerHost } from './docker-workspace-host.ts';
import { truncateUtf8 } from './docker-workspace-policy.ts';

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
export async function callPinnedHost(host: PinnedDockerHost, args: readonly string[], options: StructuredSpawnOptions, scope?: unknown): Promise<StructuredSpawnResult | null> {
  try {
    const { invokePinnedHost } = await import('./docker-workspace-host.ts');
    const verb = args[1];
    const invoke = () => invokePinnedHost(host, args, options, scope);
    return await (verb === 'create' || verb === 'start' || verb === 'wait' || verb === 'inspect' || verb === 'rm' ? timeDocker(verb, invoke) : invoke());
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
export async function startAndWaitPinned(host: PinnedDockerHost, id: string, stdin: boolean, options: StructuredSpawnOptions, scope?: unknown): Promise<StructuredSpawnResult> {
  const started = performance.now();
  const start = await callPinnedHost(host, ['container', 'start', '--attach', ...(stdin ? ['--interactive'] : []), id], options, scope);
  const durationMs = Math.round(performance.now() - started);
  const waited = start !== null && start.exitCode !== null && !start.timedOut && start.cancelled !== true ? await callPinnedHost(host, ['container', 'wait', id], PINNED_OP, scope) : null;
  return pinnedExecutionResult(start, waited, durationMs);
}

/** Exact-ID force removal (never `-v`), true only when a same-endpoint inspect then reports that exact ID not found. */
export async function removeAndConfirmPinned(host: PinnedDockerHost, id: string, scope?: unknown): Promise<boolean> {
  const removed = await callPinnedHost(host, ['container', 'rm', '--force', id], PINNED_OP, scope);
  const absent = spawnSucceeded(removed) && removed.stdout.trim() === id ? await callPinnedHost(host, ['container', 'inspect', id], PINNED_OP) : null;
  return spawnSettled(absent) && absent.exitCode !== 0 && new RegExp(`^Error(?: response from daemon)?: No such (?:object|container): ${id}$`, 'u').test(absent.stderr.trim());
}

/** Exact `volume inspect` through a pinned host: present, confirmed absent, or null for any other outcome. */
export async function inspectPinnedVolume(host: PinnedDockerHost, volumeId: string): Promise<'present' | 'absent' | null> {
  const result = await callPinnedHost(host, ['volume', 'inspect', volumeId], PINNED_OP);
  if (spawnSucceeded(result)) return 'present';
  return spawnSettled(result) && /\bno such volume\b/iu.test(result.stderr) ? 'absent' : null;
}

/** Combine independently observed launch and wait facts without turning a rejected start into success. */
export function pinnedExecutionResult(start: StructuredSpawnResult | null, waited: StructuredSpawnResult | null, durationMs: number): StructuredSpawnResult {
  const code = spawnSucceeded(waited) ? waited.stdout.trim() : '';
  const known = start !== null && start.exitCode !== null && !start.timedOut && start.cancelled !== true;
  const waitedCode = /^[0-9]{1,3}$/u.test(code) && Number(code) <= 255 ? Number(code) : null;
  const exitCode = !known || waitedCode === null ? null : waitedCode === 0 && start.exitCode !== 0 ? start.exitCode : waitedCode;
  const cancelled = start?.cancelled === true ? { cancelled: true } : {};
  return { exitCode, stdout: start?.stdout ?? '', stderr: start?.stderr ?? '', timedOut: start?.timedOut === true, ...cancelled, truncated: start?.truncated === true, durationMs };
}
