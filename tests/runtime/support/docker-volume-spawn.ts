import { SNAPSHOT_SCRIPT } from '../../../src/foundation/docker-controller-argv.ts';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
/** Controlled Docker volume substrate; never starts a process. */
import type { StructuredSpawn, StructuredSpawnOptions, StructuredSpawnResult } from '../../../src/foundation/docker-controller.ts';
import { createControlledDockerHost, declareControlledWorkspaceSpawn, type TrustedDockerHost } from '../../../src/foundation/docker-workspace-host.ts';
import { computeFileDigest } from '../../../src/foundation/docker-workspace-policy.ts';
import { isPythonReadinessObservation, PYTHON_READINESS_VERSION } from '../../../src/foundation/docker-python-readiness.ts';
import { randomBytes } from 'node:crypto';

export type VolumeSpawnExecHook = (
  args: readonly string[],
  options: StructuredSpawnOptions,
  volumes: Map<string, Map<string, Buffer>>,
) => Promise<Partial<StructuredSpawnResult> | undefined> | Partial<StructuredSpawnResult> | undefined;

export function controlledDockerHost(spawn: StructuredSpawn, namespace = 'uc03-rt'): TrustedDockerHost {
  return createControlledDockerHost({ endpoint: 'unix:///run/uc03-controlled-runtime.sock', daemonIdentity: 'controlled-runtime-daemon-01', namespace, spawn });
}

export function createVolumeSpawn(
  stateFile?: string,
  hook?: { readonly onExec?: VolumeSpawnExecHook },
): {
  readonly spawn: StructuredSpawn;
  readonly host: TrustedDockerHost;
  readonly volumes: Map<string, Map<string, Buffer>>;
  readonly containers: Map<string, { args: readonly string[]; started: boolean; exit: number }>;
  readonly calls: { readonly args: readonly string[]; readonly options: StructuredSpawnOptions }[];
} {
  const volumes = new Map<string, Map<string, Buffer>>();
  const containers = new Map<string, { args: readonly string[]; started: boolean; exit: number }>();
  const calls: { readonly args: readonly string[]; readonly options: StructuredSpawnOptions }[] = [];
  if (stateFile && existsSync(stateFile)) {
    const saved = JSON.parse(readFileSync(stateFile, 'utf8')) as { volumes: [string, [string, string][]][]; containers: [string, { args: string[]; started: boolean; exit: number }][] };
    for (const [id, files] of saved.volumes) volumes.set(id, new Map(files.map(([path, content]) => [path, Buffer.from(content, 'base64')])));
    for (const [id, container] of saved.containers) containers.set(id, container);
  }
  const persist = () => {
    if (stateFile)
      writeFileSync(stateFile, JSON.stringify({ volumes: [...volumes].map(([id, files]) => [id, [...files].map(([path, bytes]) => [path, bytes.toString('base64')])]), containers: [...containers] }));
  };

  const program = async (args: readonly string[], options: StructuredSpawnOptions): Promise<{ exit: number; result: { exitCode: number; stdout: string; stderr: string; timedOut: boolean } }> => {
    if (hook?.onExec) {
      const override = await hook.onExec(args, options, volumes);
      if (override !== undefined) {
        const exit = override.exitCode ?? 1;
        return { exit, result: { stdout: '', stderr: '', timedOut: false, ...override, exitCode: exit } };
      }
    }
    const ok = (stdout = '') => ({ exitCode: 0, stdout, stderr: '', timedOut: false });
    const mount = args.find(arg => arg.startsWith('--mount=') && arg.includes('target=/workspace/repo'));
    const source = mount?.match(/source=([^,]+)/u)?.[1];
    const volume = source === undefined ? undefined : volumes.get(source);
    if (!volume) throw new Error('controlled volume missing');
    const script = args.at(-1) ?? '';
    if (options.stdin !== undefined) {
      const payload = JSON.parse(options.stdin) as { files: { path: string; b64: string }[] };
      if (script.includes('wanted=')) volume.clear();
      for (const item of payload.files) volume.set(item.path, Buffer.from(item.b64, 'base64'));
      persist();
      if (script.includes('wanted=')) return { exit: 0, result: ok(JSON.stringify({ entries: [...volume].map(([path, content]) => ({ path, digest: computeFileDigest(content) })) })) };
      return { exit: 0, result: ok(JSON.stringify({ written: payload.files.length })) };
    }
    if (script === SNAPSHOT_SCRIPT) return { exit: 0, result: ok(JSON.stringify({ entries: [...volume].map(([path, content]) => ({ path, content: content.toString('base64') })) })) };
    const entries: ({ path: string; kind: 'directory' } | { path: string; kind: 'regular'; content: string })[] = [];
    const directories = new Set<string>();
    for (const [path, content] of volume) {
      const segments = path.split('/');
      for (let end = 1; end < segments.length; end++) {
        const directory = segments.slice(0, end).join('/');
        if (directories.has(directory)) continue;
        directories.add(directory);
        entries.push({ path: directory, kind: 'directory' });
      }
      entries.push({ path, kind: 'regular', content: content.toString('base64') });
    }
    return { exit: 0, result: ok(JSON.stringify({ version: 1, complete: true, entries })) };
  };
  const spawn: StructuredSpawn = async (_command, all, options) => {
    calls.push({ args: all, options });
    const args = all.slice(all.findIndex(arg => !arg.startsWith('--')));
    const ok = (stdout = '') => ({ exitCode: 0, stdout, stderr: '', timedOut: false });
    if (isPythonReadinessObservation(args)) return ok(JSON.stringify({ v: PYTHON_READINESS_VERSION, python: '3.12.4', module: true, version: '8.3.2', script: true, scriptInterpreter: true }));
    if (args[0] === 'info') return ok('controlled-runtime-daemon-01\n');
    const volumeId = args[1] === 'create' ? (args.at(-1) ?? '') : (args[2] ?? '');
    if (args[0] === 'volume') {
      if (args[1] === 'create') volumes.set(volumeId, new Map());
      if (args[1] === 'rm') volumes.delete(volumeId);
      if (args[1] === 'create' || args[1] === 'rm') persist();
      if (args[1] === 'inspect' && !volumes.has(volumeId)) {
        return { exitCode: 1, stdout: '', stderr: `Error response from daemon: no such volume: ${volumeId}`, timedOut: false };
      }
      return ok(args[1] === 'inspect' ? JSON.stringify([{ Name: volumeId }]) : volumeId + '\n');
    }
    if (args[0] === 'container') {
      const id = args.at(-1) ?? '';
      const container = containers.get(id);
      if (args[1] === 'create') {
        const created = randomBytes(32).toString('hex');
        containers.set(created, { args, started: false, exit: 0 });
        persist();
        return ok(created + '\n');
      }
      if (!container) return { ...ok(), exitCode: 1, stderr: `Error: No such object: ${id}` };
      if (args[1] === 'rm') {
        containers.delete(id);
        persist();
        return ok(id + '\n');
      }
      if (args[1] === 'wait') return ok(container.exit + '\n');
      if (args[1] === 'start') {
        container.started = true;
        const ran = await program(container.args, options);
        container.exit = ran.exit;
        persist();
        return ran.result;
      }
      if (args[1] === 'inspect') {
        const labelArgs = container.args.filter(arg => arg.startsWith('--label=')).map(arg => arg.slice(8));
        const labels = Object.fromEntries(labelArgs.map(arg => [arg.slice(0, arg.indexOf('=')), arg.slice(arg.indexOf('=') + 1)]));
        const mounts = container.args
          .filter(arg => arg.startsWith('--mount='))
          .map(arg => {
            const parts = arg.slice(8).split(',');
            const field = (key: string) => parts.find(part => part.startsWith(key + '='))?.slice(key.length + 1);
            return {
              Type: field('type'),
              Source: field('source'),
              Target: field('target'),
              ReadOnly: parts.includes('readonly'),
              ...(parts.includes('volume-nocopy') ? { VolumeOptions: { NoCopy: true } } : {}),
            };
          });
        return ok(
          JSON.stringify([
            {
              Id: id,
              Name: '/' + container.args.find(arg => arg.startsWith('--name='))?.slice(7),
              Image: container.args.find(arg => /^sha256:[a-f0-9]{64}$/u.test(arg)),
              Config: { Labels: labels },
              HostConfig: { AutoRemove: false, RestartPolicy: { Name: 'no' }, Mounts: mounts },
              Mounts: mounts.map(mount => ({ Type: mount.Type, Name: mount.Source, Destination: mount.Target, RW: !mount.ReadOnly })),
              State: {
                Status: container.started ? 'exited' : 'created',
                StartedAt: container.started ? '2026-12-09T00:00:00Z' : '0001-01-01T00:00:00Z',
                Running: false,
                Paused: false,
                Restarting: false,
                OOMKilled: false,
                Dead: false,
              },
            },
          ]),
        );
      }
      throw new Error('unsupported controlled container operation');
    }
    if (args[0] !== 'run') return ok();
    const mount = args.find(arg => arg.startsWith('--mount=') && arg.includes('target=/workspace/repo'));
    const source = mount?.match(/source=([^,]+)/u)?.[1];
    const volume = source === undefined ? undefined : volumes.get(source);
    if (!volume) throw new Error('controlled volume missing');
    const script = args.at(-1) ?? '';
    if (options.stdin !== undefined) {
      const payload = JSON.parse(options.stdin) as { files: { path: string; b64: string }[] };
      if (script.includes('wanted=')) volume.clear();
      for (const item of payload.files) volume.set(item.path, Buffer.from(item.b64, 'base64'));
      if (script.includes('wanted=')) return ok(JSON.stringify({ entries: [...volume].map(([path, content]) => ({ path, digest: computeFileDigest(content) })) }));
      return ok(JSON.stringify({ written: payload.files.length }));
    }
    return ok(JSON.stringify({ entries: [...volume].map(([path, content]) => ({ path, content: content.toString('base64') })) }));
  };
  declareControlledWorkspaceSpawn(spawn, { endpoint: 'unix:///run/uc03-controlled-runtime.sock', daemonIdentity: 'controlled-runtime-daemon-01', namespace: 'uc03runtime' });
  return { spawn, host: controlledDockerHost(spawn), volumes, calls, containers };
}

/** Preserve the exact controlled transport through real-tier assembly wrappers. */
export function controlledDockerDependencies(spawn: StructuredSpawn): { spawn: StructuredSpawn; host: TrustedDockerHost } {
  return { spawn, host: controlledDockerHost(spawn) };
}
