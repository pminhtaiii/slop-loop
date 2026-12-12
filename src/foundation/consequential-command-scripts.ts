/** Fixed image helper transport and safe exact tuple construction. No caller script or path. */
import type { CommandView, RunCommandAction } from '../contracts/foundation/uc03.ts';
import type { DockerProfile, StructuredSpawnResult, StructuredSpawnOptions } from './docker-workspace-types.ts';
import type { LifecycleRunSpec } from './docker-owned-lifecycle.ts';
import { isConsequentialMeasurement, type ConsequentialMeasurement } from '../persistence/adapters/consequential-operation-records.ts';

export type ConsequentialIntent =
  | { readonly kind: 'git-commit'; readonly message: string }
  | { readonly kind: 'git-push'; readonly remoteId: string; readonly destinationBranch: string }
  | { readonly kind: 'install-package'; readonly packageId: string; readonly version: string };
export interface ConsequentialHostPolicy {
  readonly actualMainBranch: string;
  readonly protectedBranches: readonly string[];
  readonly remoteId: 'task-local';
  readonly packageId: 'uc05-demo';
}
export interface ConsequentialHelperData {
  readonly operationId: string;
  readonly kind: ConsequentialIntent['kind'];
  readonly message?: string;
  readonly branch?: string;
  readonly version?: string;
  readonly expected?: ConsequentialMeasurement;
  readonly remoteRefs?: Readonly<Record<string, string>>;
}
const safe = (v: unknown, n: number): v is string => typeof v === 'string' && v.length > 0 && v.length <= n && !/[\u0000-\u001f\u007f;&|`$<>]/.test(v);
export function finiteConsequentialAction(
  intent: ConsequentialIntent,
  policy: ConsequentialHostPolicy,
  operationId: string,
): { action: RunCommandAction; data: ConsequentialHelperData; target: string } | undefined {
  if (
    !intent ||
    typeof intent !== 'object' ||
    ![Object.prototype, null].includes(Object.getPrototypeOf(intent)) ||
    Reflect.ownKeys(intent).length !== Object.keys(intent).length ||
    !Object.values(Object.getOwnPropertyDescriptors(intent)).every(value => 'value' in value)
  )
    return undefined;
  if (
    !intent ||
    !policy ||
    !safe(policy.actualMainBranch, 96) ||
    !Array.isArray(policy.protectedBranches) ||
    policy.remoteId !== 'task-local' ||
    policy.packageId !== 'uc05-demo' ||
    !/^op-[a-f0-9-]{36}$/.test(operationId)
  )
    return undefined;
  const base = { actionId: operationId, kind: 'run_command' as const, workingDirectory: '/workspace/scratch/uc05/artifact' };
  if (intent.kind === 'git-commit' && Object.keys(intent).length === 2 && safe(intent.message, 240))
    return {
      action: { ...base, executable: 'git', argv: ['commit', '-m', intent.message] },
      data: { operationId, kind: intent.kind, message: intent.message },
      target: 'task-owned exported repaired-source artifact',
    };
  if (
    intent.kind === 'git-push' &&
    Object.keys(intent).length === 3 &&
    intent.remoteId === policy.remoteId &&
    /^[A-Za-z0-9][A-Za-z0-9_-]*(?:\/[A-Za-z0-9][A-Za-z0-9_-]*)*$/.test(intent.destinationBranch) &&
    intent.destinationBranch.length <= 96 &&
    !['main', 'master', 'development', 'uc05-artifact', policy.actualMainBranch, ...policy.protectedBranches].some(p => p.toLowerCase() === intent.destinationBranch.toLowerCase())
  )
    return {
      action: { ...base, executable: 'git', argv: ['push', 'task-local', `HEAD:refs/heads/${intent.destinationBranch}`] },
      data: { operationId, kind: intent.kind, branch: intent.destinationBranch },
      target: `/workspace/scratch/uc05/remote.git refs/heads/${intent.destinationBranch}`,
    };
  if (intent.kind === 'install-package' && Object.keys(intent).length === 3 && intent.packageId === policy.packageId && ['1.0.0', '2.0.0'].includes(intent.version))
    return {
      action: {
        ...base,
        workingDirectory: '/workspace/scratch/uc05/packages',
        executable: 'python3',
        argv: [
          '-m',
          'pip',
          '--isolated',
          'install',
          '--disable-pip-version-check',
          '--no-index',
          '--no-deps',
          '--no-compile',
          '--target',
          `/workspace/scratch/uc05/packages/${operationId}`,
          `/opt/uc05/wheels/uc05_demo-${intent.version}-py3-none-any.whl`,
        ],
      },
      data: { operationId, kind: intent.kind, version: intent.version },
      target: 'task-managed active package consumer (ordinary pytest environment unchanged)',
    };
  return undefined;
}
export const CONSEQUENTIAL_ENV: Readonly<Record<string, string>> = Object.freeze({
  PATH: '/usr/local/bin:/usr/bin:/bin',
  HOME: '/nonexistent',
  LC_ALL: 'C',
  TMPDIR: '/workspace/scratch',
  PYTHONPATH: '',
  PYTHONSAFEPATH: '1',
  PYTHONDONTWRITEBYTECODE: '1',
  PYTHONUNBUFFERED: '1',
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_TERMINAL_PROMPT: '0',
  GIT_NO_REPLACE_OBJECTS: '1',
  GIT_ALLOW_PROTOCOL: 'file',
});

/** Only fixed verbs, immutable helper path, measured RO source and owned scratch reach lifecycle.run. */
export async function runConsequentialHelper(
  profile: DockerProfile,
  view: CommandView,
  verb: 'prepare' | 'measure' | 'verify' | 'consume' | 'refs',
  data: ConsequentialHelperData,
  run: (spec: LifecycleRunSpec, options: StructuredSpawnOptions) => Promise<StructuredSpawnResult>,
): Promise<unknown> {
  const result = await run(
    {
      user: profile.user,
      memoryBytes: profile.limits.maxMemoryBytes,
      cpus: profile.limits.maxCpuCores,
      pids: profile.limits.maxPids,
      mounts: [
        { source: view.viewId, target: '/workspace/repo', readOnly: true },
        { source: view.scratchIdentity, target: '/workspace/scratch', readOnly: false },
      ],
      env: CONSEQUENTIAL_ENV,
      tail: ['python3', '-I', '/opt/uc05/consequential.py', verb],
      stdin: true,
    },
    { timeoutMs: profile.limits.timeoutMs, maxOutputBytes: 32768, stdin: JSON.stringify(data) },
  );
  if (result.exitCode !== 0 || result.timedOut || result.truncated) throw new Error('CONSEQUENTIAL_HELPER_UNVERIFIED');
  const output: unknown = JSON.parse(result.stdout);
  if (['prepare', 'measure', 'verify'].includes(verb) && !isConsequentialMeasurement(output)) throw new Error('CONSEQUENTIAL_HELPER_PROOF_INVALID');
  return output;
}
