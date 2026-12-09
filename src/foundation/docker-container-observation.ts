import { posix } from 'node:path';
import { assertVolumeName } from './docker-controller-argv.ts';
import type { StructuredSpawn, StructuredSpawnOptions } from './docker-controller.ts';
import { SHA256_HEX_REGEX } from './docker-workspace-policy.ts';

/*
 * Host-only, read-only observation of one exact Docker container incarnation.
 * The result is a point-in-time projection: a stopped or unavailable observation never proves
 * absence, quiescence, safe resumption, ownership or takeover authority.
 */

export type ContainerLifecycleStatus = 'created' | 'running' | 'paused' | 'restarting' | 'removing' | 'exited' | 'dead';

export interface ObservedContainerState {
  readonly status: ContainerLifecycleStatus;
  readonly running: boolean;
  readonly paused: boolean;
  readonly restarting: boolean;
  readonly oomKilled: boolean;
  readonly dead: boolean;
}

export type ObservedContainerMount =
  | { readonly type: 'volume'; readonly volumeName: string; readonly destination: string; readonly readWrite: boolean }
  | { readonly type: 'tmpfs'; readonly destination: string; readonly readWrite: boolean };

export type ContainerObservationUnavailableReason =
  'invalid-id' | 'spawn-failed' | 'inspect-failed' | 'timeout' | 'cancelled' | 'output-too-large' | 'malformed' | 'ambiguous' | 'identity-mismatch' | 'unsupported-state' | 'unsupported-mount';

export type ContainerObservation =
  | {
      readonly outcome: 'observed';
      readonly containerId: string;
      readonly imageId: string;
      readonly state: ObservedContainerState;
      readonly mounts: readonly ObservedContainerMount[];
    }
  | { readonly outcome: 'unavailable'; readonly reason: ContainerObservationUnavailableReason };

const CONTAINER_ID_RE = /^[a-f0-9]{64}$/;
const MAX_MOUNTS = 32;
const MAX_DESTINATION_LENGTH = 4096;

type FlagName = 'running' | 'paused' | 'restarting' | 'dead';
/** Flags Docker's state string implies (moby container.State.StateString); omitted flags are unconstrained. */
const COHERENT_FLAGS: Readonly<Record<ContainerLifecycleStatus, Readonly<Partial<Record<FlagName, boolean>>>>> = {
  created: { running: false, paused: false, restarting: false, dead: false },
  running: { running: true, paused: false, restarting: false },
  paused: { running: true, paused: true, restarting: false },
  restarting: { running: true, paused: false, restarting: true },
  removing: { running: false, paused: false, restarting: false },
  exited: { running: false, paused: false, restarting: false, dead: false },
  dead: { running: false, paused: false, restarting: false, dead: true },
};

const UNAVAILABLE = new Map<ContainerObservationUnavailableReason, ContainerObservation>();
function unavailable(reason: ContainerObservationUnavailableReason): ContainerObservation {
  let result = UNAVAILABLE.get(reason);
  if (result === undefined) UNAVAILABLE.set(reason, (result = Object.freeze({ outcome: 'unavailable', reason })));
  return result;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function projectState(raw: unknown): ObservedContainerState | undefined {
  if (!isRecord(raw)) return undefined;
  const status = raw['Status'];
  if (typeof status !== 'string' || !Object.hasOwn(COHERENT_FLAGS, status)) return undefined;
  const flags = { running: raw['Running'], paused: raw['Paused'], restarting: raw['Restarting'], oomKilled: raw['OOMKilled'], dead: raw['Dead'] };
  if (!Object.values(flags).every(flag => typeof flag === 'boolean')) return undefined;
  const required = COHERENT_FLAGS[status as ContainerLifecycleStatus];
  if (!Object.entries(required).every(([name, value]) => flags[name as FlagName] === value)) return undefined;
  return Object.freeze({ status: status as ContainerLifecycleStatus, ...(flags as Omit<ObservedContainerState, 'status'>) });
}

function isVolumeName(name: unknown): name is string {
  try {
    assertVolumeName(name as string);
    return true;
  } catch {
    // Translate the existing volume-name constraint into an unsupported mount fact.
    return false;
  }
}

function isSafeDestination(destination: unknown): destination is string {
  return (
    typeof destination === 'string' &&
    destination.length > 1 &&
    destination.length <= MAX_DESTINATION_LENGTH &&
    destination.startsWith('/') &&
    !/[\u0000-\u001f\u007f]/u.test(destination) &&
    posix.normalize(destination) === destination &&
    !destination.endsWith('/')
  );
}

function projectMounts(raw: unknown): readonly ObservedContainerMount[] | undefined {
  if (!Array.isArray(raw) || raw.length > MAX_MOUNTS) return undefined;
  const destinations = new Set<string>();
  const mounts: ObservedContainerMount[] = [];
  for (const mount of raw) {
    if (!isRecord(mount)) return undefined;
    const { Type: type, Name: name, Destination: destination, RW: readWrite } = mount;
    if (!isSafeDestination(destination) || typeof readWrite !== 'boolean' || destinations.has(destination)) return undefined;
    destinations.add(destination);
    if (type === 'tmpfs') mounts.push(Object.freeze({ type, destination, readWrite }));
    else if (type === 'volume' && isVolumeName(name)) mounts.push(Object.freeze({ type, volumeName: name, destination, readWrite }));
    else return undefined;
  }
  return Object.freeze(mounts);
}

function project(id: string, stdout: string): ContainerObservation {
  let parsed: unknown;
  try {
    parsed = JSON.parse(stdout);
  } catch {
    // Recover: unparseable inspect output is an unavailable fact, never forwarded.
    return unavailable('malformed');
  }
  if (!Array.isArray(parsed)) return unavailable('malformed');
  if (parsed.length !== 1) return unavailable('ambiguous');
  const record: unknown = parsed[0];
  if (!isRecord(record)) return unavailable('malformed');
  const imageId = record['Image'];
  if (record['Id'] !== id || typeof imageId !== 'string' || !SHA256_HEX_REGEX.test(imageId)) return unavailable('identity-mismatch');
  const state = projectState(record['State']);
  if (state === undefined) return unavailable('unsupported-state');
  const mounts = projectMounts(record['Mounts']);
  if (mounts === undefined) return unavailable('unsupported-mount');
  return Object.freeze({ outcome: 'observed', containerId: id, imageId, state, mounts });
}

/**
 * Runs exactly one structured `docker container inspect <id>` for a full lowercase 64-hex ID.
 * Invalid IDs spawn nothing; every failure is a fixed unavailable reason without process text.
 */
export async function observeContainer(id: string, spawn: StructuredSpawn, options: StructuredSpawnOptions): Promise<ContainerObservation> {
  if (typeof id !== 'string' || !CONTAINER_ID_RE.test(id)) return unavailable('invalid-id');
  let exitCode: unknown, stdout: unknown, timedOut: unknown, cancelled: unknown, truncated: unknown;
  try {
    ({ exitCode, stdout, timedOut, cancelled, truncated } = await spawn('docker', ['container', 'inspect', id], options));
  } catch {
    // Recover: a thrown spawn or hostile result accessor is unavailable; its error text is dropped.
    return unavailable('spawn-failed');
  }
  if (timedOut !== false) return unavailable(timedOut === true ? 'timeout' : 'malformed');
  if ((cancelled !== undefined && typeof cancelled !== 'boolean') || (truncated !== undefined && typeof truncated !== 'boolean')) return unavailable('malformed');
  if (cancelled === true) return unavailable('cancelled');
  if (truncated === true) return unavailable('output-too-large');
  if (exitCode !== 0) return unavailable('inspect-failed');
  if (typeof stdout !== 'string') return unavailable('malformed');
  if (Buffer.byteLength(stdout, 'utf8') > options.maxOutputBytes) return unavailable('output-too-large');
  return project(id, stdout);
}
