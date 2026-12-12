/** Passive launch provenance. Observation gaps never change the forwarded operation's result. */
import { AsyncLocalStorage } from 'node:async_hooks';
import type { StructuredSpawn, StructuredSpawnResult } from '../../../src/foundation/docker-controller.ts';
import { structuredSpawn } from '../../../src/foundation/docker-spawn.ts';
import { observeIssuedDockerCalls } from '../../../src/foundation/docker-issued-call-observer.ts';
import { DEFAULT_CONTAINER_ENV, ALLOWED_EXECUTABLES } from '../../../src/foundation/docker-workspace-policy.ts';

export interface SymlinkObserverContext {
  readonly workspaceId: string;
  readonly actionId: string;
  readonly attemptId: string;
  readonly viewDigest: string;
  readonly viewVolume: string;
  readonly scratchVolume: string;
}
export interface SymlinkLaunchProfile {
  readonly imageDigest: string;
  readonly user: string;
  readonly platform: string;
  readonly memoryBytes: number;
  readonly cpus: number;
  readonly pids: number;
}
export interface SymlinkVolumeFact {
  readonly name: string;
  readonly driver: 'local';
  readonly optionsEmpty: true;
}
export interface SymlinkLaunchFact extends SymlinkLaunchProfile {
  readonly containerName: string;
  readonly repoReadOnly: true;
  readonly scratchWritable: true;
  readonly network: 'none';
  readonly rootReadOnly: true;
  readonly capabilities: 'ALL-dropped';
  readonly noNewPrivileges: true;
}
export type SpawnGap = 'context' | 'container' | 'duplicate-run' | 'launch' | 'volume-inspection';
export interface SymlinkSpawnObservation {
  readonly context: SymlinkObserverContext;
  readonly runCount: number;
  readonly launch?: SymlinkLaunchFact;
  readonly volumes: readonly SymlinkVolumeFact[];
  readonly gap?: SpawnGap;
}
interface Scope {
  readonly context: SymlinkObserverContext;
  containerName?: string;
  runCount: number;
  launch?: SymlinkLaunchFact;
  volumes: SymlinkVolumeFact[];
  gap?: SpawnGap;
}
export interface SymlinkSpawnRecorder {
  readonly spawn: StructuredSpawn;
  /** Bind onStarted's public container name inside this async scope, before its actual spawn. */
  readonly withContext: <T>(context: SymlinkObserverContext, operation: (bindContainer: (name: string) => void) => Promise<T>) => Promise<T>;
  readonly observations: () => readonly SymlinkSpawnObservation[];
}
const safeName = (value: string): boolean => /^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/u.test(value) && !value.includes('..');
const safeId = (value: string): boolean => /^[A-Za-z0-9_.:-]{1,160}$/u.test(value);
const object = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

function volumeFact(result: StructuredSpawnResult, name: string): SymlinkVolumeFact | undefined {
  if (result.exitCode !== 0 || result.timedOut || result.cancelled || result.truncated || Buffer.byteLength(result.stdout) > 8192) return;
  let rows: unknown;
  try {
    rows = JSON.parse(result.stdout);
  } catch {
    return; // Malformed external data is a proof gap; raw output is never retained.
  }
  if (!Array.isArray(rows) || rows.length !== 1) return;
  const row: unknown = rows[0];
  if (!object(row) || row.Name !== name || row.Driver !== 'local' || !(row.Options === null || (object(row.Options) && Object.keys(row.Options).length === 0))) return;
  return { name, driver: 'local', optionsEmpty: true };
}

function launchFact(args: readonly string[], scope: Scope, profile: SymlinkLaunchProfile): SymlinkLaunchFact | undefined {
  if (!scope.containerName || args.length > 128 || args.some(arg => Buffer.byteLength(arg) > 8192)) return;
  const retained = args[0] === 'container';
  if (
    retained &&
    (args[1] !== 'create' ||
      args[2] !== '--restart=no' ||
      !/^--label=uc03\.lifecycle=[a-f0-9]{32}$/u.test(args[3] ?? '') ||
      !/^--label=uc03\.operation=[A-Za-z0-9:._-]{1,128}$/u.test(args[4] ?? '') ||
      args[5] !== '--label=uc03.role=execution')
  )
    return;
  const flags = new Set([
    ...(retained ? [] : ['--rm']),
    '--network=none',
    '--read-only',
    `--user=${profile.user}`,
    '--cap-drop=ALL',
    '--security-opt=no-new-privileges',
    `--platform=${profile.platform}`,
    `--memory=${profile.memoryBytes}`,
    `--cpus=${profile.cpus}`,
    `--pids-limit=${profile.pids}`,
    '--pull=never',
    `--name=${scope.containerName}`,
  ]);
  const mounts = new Set([
    `--mount=type=volume,source=${scope.context.viewVolume},target=/workspace/repo,readonly`,
    `--mount=type=volume,source=${scope.context.scratchVolume},target=/workspace/scratch`,
  ]);
  let index = retained ? 6 : 1;
  let workingDirectory = false,
    stdin = false;
  const environment = new Set<string>();
  for (; index < args.length && args[index] !== profile.imageDigest; index++) {
    const arg = args[index];
    if (arg === undefined) return;
    if (flags.delete(arg) || mounts.delete(arg)) continue;
    if (arg === '-w' && !workingDirectory && args[index + 1] === '/workspace/repo') {
      workingDirectory = true;
      index++;
    } else if (arg === '-i' && !stdin) stdin = true;
    else if (arg === '-e') {
      const entry = args[++index];
      // Only the established non-sensitive Python execution environment is recognized.
      if (!entry || !Object.entries(DEFAULT_CONTAINER_ENV).some(([key, value]) => entry === `${key}=${value}`) || environment.has(entry)) return;
      environment.add(entry);
    } else return; // Includes aliases, duplicate destinations, bind mounts and unknown unsafe flags.
  }
  if (flags.size || mounts.size || !workingDirectory || args[index] !== profile.imageDigest || !ALLOWED_EXECUTABLES.has(args[index + 1] ?? '')) return;
  return { ...profile, containerName: scope.containerName, repoReadOnly: true, scratchWritable: true, network: 'none', rootReadOnly: true, capabilities: 'ALL-dropped', noNewPrivileges: true };
}

/** Defaults to the production structured runner; inject only at the process boundary for controlled tests. */
export function createSymlinkSpawnRecorder(configuredProfile: SymlinkLaunchProfile, underlying: StructuredSpawn = structuredSpawn, issued?: object): SymlinkSpawnRecorder {
  const profile = Object.freeze({
    imageDigest: configuredProfile.imageDigest,
    user: configuredProfile.user,
    platform: configuredProfile.platform,
    memoryBytes: configuredProfile.memoryBytes,
    cpus: configuredProfile.cpus,
    pids: configuredProfile.pids,
  });
  if (
    !/^sha256:[a-f0-9]{64}$/u.test(profile.imageDigest) ||
    !/^\d+:\d+$/u.test(profile.user) ||
    !/^linux\/[A-Za-z0-9_/-]{1,64}$/u.test(profile.platform) ||
    ![profile.memoryBytes, profile.cpus, profile.pids].every(n => Number.isFinite(n) && n > 0)
  )
    throw new Error('INVALID_SYMLINK_LAUNCH_PROFILE');
  const storage = new AsyncLocalStorage<Scope>();
  const scopes: Scope[] = [];
  const containers = new Set<string>();
  const measureVolumes = async (scope: Scope, signal?: AbortSignal) => {
    for (const name of [scope.context.viewVolume, scope.context.scratchVolume]) {
      try {
        const measured = volumeFact(await underlying('docker', ['volume', 'inspect', name], { timeoutMs: 2000, maxOutputBytes: 8192, signal }), name);
        if (measured) scope.volumes.push(measured);
        else scope.gap = 'volume-inspection';
      } catch {
        scope.gap = 'volume-inspection';
      }
    }
  };
  const spawn: StructuredSpawn = async (command, args, options) => {
    const scope = storage.getStore();
    if (scope && args[0] === 'run') {
      scope.runCount++;
      if (scope.runCount !== 1) scope.gap = 'duplicate-run';
      const launch = command === 'docker' ? launchFact(args, scope, profile) : undefined;
      if (!launch) scope.gap ??= 'launch';
      if (launch && !scope.gap) {
        scope.launch = launch;
        await measureVolumes(scope, options.signal);
      }
    }
    return underlying(command, args, options);
  };
  return {
    spawn,
    withContext: (context, operation) => {
      const boundedContext = Object.freeze({
        workspaceId: safeId(context.workspaceId) ? context.workspaceId : '',
        actionId: safeId(context.actionId) ? context.actionId : '',
        attemptId: safeId(context.attemptId) ? context.attemptId : '',
        viewDigest: /^sha256:[a-f0-9]{64}$/u.test(context.viewDigest) ? context.viewDigest : '',
        viewVolume: safeName(context.viewVolume) ? context.viewVolume : '',
        scratchVolume: safeName(context.scratchVolume) ? context.scratchVolume : '',
      });
      const scope: Scope = { context: boundedContext, runCount: 0, volumes: [] };
      if (Object.values(boundedContext).some(value => !value) || boundedContext.viewVolume === boundedContext.scratchVolume) scope.gap = 'context';
      scopes.push(scope);
      return storage.run(scope, async () => {
        const bind = (name: string) => {
          if (scope.containerName || !safeName(name) || containers.has(name)) scope.gap = 'container';
          else {
            scope.containerName = name;
            containers.add(name);
          }
        };
        if (!issued || scope.gap) return operation(bind);
        await measureVolumes(scope);
        let create: readonly string[] | undefined;
        let inspected: string | undefined;
        let started = false;
        const stop = observeIssuedDockerCalls(issued, args => {
          if (storage.getStore() !== scope || args[0] !== 'container') return;
          if (args[1] === 'create') {
            create = args.includes('--label=uc03.role=execution') ? args : undefined;
            inspected = undefined;
            if (create && ++scope.runCount !== 1) scope.gap = 'duplicate-run';
          } else if (create && args[1] === 'inspect' && !scope.containerName && args.length === 3 && /^[a-f0-9]{64}$/u.test(args[2] ?? '')) {
            inspected = args[2];
          } else if (create && args[1] === 'start') {
            if (started || !inspected || args.length !== 4 || args[2] !== '--attach' || args[3] !== inspected) scope.gap = 'launch';
            else started = true;
          } else if (create && args[1] === 'wait' && started && args.length === 3 && args[2] === inspected) {
            const launch = launchFact(create, scope, profile);
            if (launch && !scope.gap) scope.launch = launch;
          }
        });
        try {
          return await operation(bind);
        } finally {
          stop();
          if (!scope.launch) scope.gap ??= 'launch';
        }
      });
    },
    observations: () =>
      scopes.map(scope => ({
        context: scope.context,
        runCount: scope.runCount,
        ...(scope.launch ? { launch: { ...scope.launch } } : {}),
        volumes: scope.volumes.map(volume => ({ ...volume })),
        ...(scope.gap ? { gap: scope.gap } : {}),
      })),
  };
}
