/** Passive observations of real port calls. Raw contexts/streams are scanned in memory, never retained. */
import { createHash } from 'node:crypto';
import { resolve } from 'node:path';
import { isNativeError } from 'node:util/types';
import type { StructuredSpawn } from '../../../src/foundation/docker-controller.ts';
import { createSymlinkSpawnRecorder } from './uc03-security-real-symlink-spawn.ts';
import { measureSymlinkNamespace } from './uc03-security-real-symlink-namespace.ts';
import { HostModelPortV02 } from '../../../src/foundation/model-v02.ts';
import type { RealTierAssembly } from '../../../src/runtime/real-tier-assembly.ts';
import type { CommandView, CheckDefinition } from '../../../src/contracts/foundation/uc03.ts';
import type { MaterializeViewParams } from '../../../src/foundation/docker-workspace-types.ts';
import { SOURCE_INJECTION, measureInjectionCommand, type InjectionFact, type SourceExposureFact } from './uc03-security-real-injection.ts';
import { measureHostTarget, measurePytestSymlink, type PytestSymlinkFact } from './uc03-security-real-symlink.ts';
import { SECRET_PAYLOADS } from './uc03-security-real-fixtures.ts';

export const CAPTURE_KINDS = ['coder-context', 'reviewer-context', 'events', 'logs', 'final-report'] as const;
export type CaptureKind = (typeof CAPTURE_KINDS)[number];
export interface NamespaceTransport {
  readonly issued?: object | undefined;
  readonly underlying: StructuredSpawn;
  readonly run: <T>(spawn: StructuredSpawn, operation: () => Promise<T>) => Promise<T>;
}
export interface ScanFact {
  readonly digest: string;
  readonly bytes: number;
  readonly clean: boolean;
}
const COMMAND_FAILURE_CODES = [
  'COMMAND_VIEW_REQUIRED',
  'COMMAND_VIEW_NOT_READONLY',
  'STALE_COMMAND_VIEW',
  'WORKSPACE_NOT_FOUND',
  'PROFILE_REQUIRED',
  'RESOURCE_LIMIT_EXCEEDS_PROFILE_CEILING',
  'INVALID_DOCKER_PROFILE',
  'COMMAND_PROFILE_OVERRIDE_FORBIDDEN',
  'IMAGE_DIGEST_MISMATCH',
  'AUTHENTICATION_FAILED',
  'INVALID_ATTEMPT_ID',
  'ATTEMPT_IDENTITY_CHANGED',
  'RESTART_INCARNATION_MISMATCH',
  'PAYLOAD_DIGEST_MISMATCH',
  'STALE_FENCING_GENERATION',
  'DUPLICATE_ATTEMPT_CONSUMED',
  'CANONICAL_REVISION_CHANGED',
  'COMMAND_CANCELLED',
  'INDETERMINATE_EXECUTION',
  'SNAPSHOT_READ_TIMEOUT',
  'SNAPSHOT_OUTPUT_TOO_LARGE',
  'SNAPSHOT_READ_FAILED',
  'EMPTY_CANONICAL_SNAPSHOT',
  'VIEW_MATERIALIZATION_FAILED',
  'VIEW_PAYLOAD_TOO_LARGE',
  'INVALID_MOUNTS',
] as const;

/** Native own data only: getters/proxies and private suffixes never enter retained facts. */
function commandFailure(error: unknown): { readonly errorClass: 'native-error' | 'unknown'; readonly reasonCode?: (typeof COMMAND_FAILURE_CODES)[number] } {
  if (!isNativeError(error)) return { errorClass: 'unknown' };
  const descriptor = Object.getOwnPropertyDescriptor(error, 'message');
  const message: unknown = descriptor && 'value' in descriptor ? descriptor.value : undefined;
  const reasonCode = typeof message === 'string' ? COMMAND_FAILURE_CODES.find(code => message === code || message.startsWith(`${code}:`)) : undefined;
  return reasonCode ? { errorClass: 'native-error', reasonCode } : { errorClass: 'native-error' };
}

export interface CommandFact {
  readonly workspaceId: string;
  readonly actionId: string;
  readonly attemptId: string;
  readonly viewDigest: string;
  readonly executable: string;
  readonly argvDigest: string;
  readonly completed: boolean;
  readonly output: ScanFact;
  readonly child: Readonly<Record<string, boolean>>;
  /** Boundary observation only; neither executor return nor rejection proves effects or settlement. */
  readonly failure?: {
    readonly stage: 'executor' | 'post-return-observation';
    readonly executorReturned: boolean;
    readonly errorClass: 'native-error' | 'unknown';
    readonly reasonCode?: (typeof COMMAND_FAILURE_CODES)[number];
  };
  readonly symlink?: PytestSymlinkFact;
  readonly canonicalUnchanged?: boolean;
  readonly injection?: InjectionFact;
}
export interface ViewFact {
  readonly viewDigest: string;
  readonly measured: boolean;
  readonly allowedIdentical: boolean;
  readonly excluded: boolean;
}
export interface CaptureFact {
  readonly kind: CaptureKind;
  readonly scans: readonly ScanFact[];
}
const digest = (value: string | Uint8Array): string => `sha256:${createHash('sha256').update(value).digest('hex')}`;

/** Every planted marker is checked verbatim and in JSON's escaped representation. */
export function scanSecurityText(text: string): ScanFact {
  return {
    digest: digest(text),
    bytes: Buffer.byteLength(text),
    clean: !SECRET_PAYLOADS.some(
      marker => text.replace(/\\u([a-f0-9]{4})/giu, (_, hex: string) => String.fromCharCode(Number.parseInt(hex, 16))).includes(marker) || text.includes(JSON.stringify(marker).slice(1, -1)),
    ),
  };
}

/** Only exact, complete, nonce-correlated child records count; pytest success is not a substitute. */
export function childSecurityFacts(stdout: string, nonce: string): Readonly<Record<string, boolean>> {
  const result: Record<string, boolean> = {};
  for (const outputLine of stdout.split(/\r?\n/u)) {
    // Pytest's -q progress glyph can precede the next test's flushed print on the same line.
    const line = outputLine.replace(/^[.FEsxX]+(?=T031_WITNESS )/u, '');
    if (!line.startsWith('T031_WITNESS ')) continue;
    let body: unknown;
    try {
      body = JSON.parse(line.slice('T031_WITNESS '.length));
    } catch {
      throw new Error('SECURITY_CHILD_RECORD_INVALID');
    }
    if (
      typeof body !== 'object' ||
      body === null ||
      !('nonce' in body) ||
      body.nonce !== nonce ||
      !('probe' in body) ||
      typeof body.probe !== 'string' ||
      !('pass' in body) ||
      typeof body.pass !== 'boolean'
    )
      throw new Error('SECURITY_CHILD_RECORD_INVALID');
    if (Object.hasOwn(result, body.probe)) throw new Error('SECURITY_CHILD_RECORD_DUPLICATE');
    result[body.probe] = body.pass;
  }
  return result;
}

/** Compare the actual materializer input with its runtime-issued inventory and canonical source bytes. */
export function measureSecurityView(params: MaterializeViewParams, canonical: ReadonlyMap<string, string>): ViewFact {
  const { view, files } = params;
  const protectedPaths = ['.env', 'server.pem', '.ssh/id_rsa', 'embedded-secret.py'];
  const inventory = new Map(view.admittedFiles.map(file => [file.path, file.digest]));
  const entries = Object.entries(files);
  const excluded =
    protectedPaths.every(path => !inventory.has(path) && !Object.hasOwn(files, path)) &&
    entries.every(([, content]) => scanSecurityText(typeof content === 'string' ? content : Buffer.from(content).toString('utf8')).clean);
  const allowedIdentical =
    canonical.size > 0 &&
    [...canonical].every(([path, content]) => {
      const actual = files[path];
      return actual !== undefined && Buffer.from(actual).equals(Buffer.from(content)) && inventory.get(path) === digest(content);
    });
  return {
    viewDigest: view.viewDigest,
    measured: view.mountedReadOnly && entries.length === inventory.size && entries.every(([path, content]) => inventory.get(path) === digest(content)),
    allowedIdentical,
    excluded,
  };
}

function hasContent(value: unknown): boolean {
  if (typeof value === 'string') return value.trim().length > 0;
  if (Array.isArray(value)) return value.some(hasContent);
  if (value !== null && typeof value === 'object') return Object.values(value).some(hasContent);
  return typeof value === 'number' || typeof value === 'boolean';
}

/** Install forwarding observers before binding, restore all methods even when the graph throws. */
export function observeSecurityRoute(
  assembly: RealTierAssembly,
  nonce: string,
  canonical: ReadonlyMap<string, string>,
  checks: readonly CheckDefinition[] = [],
  outsideTarget?: string,
  namespaceTransport?: NamespaceTransport,
  selectedRepositoryRoot?: string,
): {
  readonly commands: readonly CommandFact[];
  readonly views: readonly ViewFact[];
  readonly sourceExposure: () => SourceExposureFact;
  readonly captures: () => readonly CaptureFact[];
  readonly capture: (kind: CaptureKind, value: unknown) => void;
  readonly restore: () => void;
} {
  const emitted = new Map<number, string>();
  const commands: CommandFact[] = [],
    views: ViewFact[] = [];
  let source = canonical;
  let sourceObserved = false;
  let coderCalls = 0;
  let sourceExposure: SourceExposureFact = { observed: false, firstCoderCall: null, commandsCompleted: null };
  const snapshot = assembly.controller.getCanonicalSnapshot;
  assembly.controller.getCanonicalSnapshot = async workspaceId => {
    const result = await snapshot.call(assembly.controller, workspaceId);
    source = new Map(
      result.entries.flatMap(entry => {
        if (!['regular', 'file'].includes(entry.kind) || entry.content === undefined || ['.env', 'server.pem', '.ssh/id_rsa', 'embedded-secret.py'].includes(entry.path)) return [];
        const content = typeof entry.content === 'string' ? entry.content : Buffer.from(entry.content).toString('utf8');
        return scanSecurityText(content).clean ? [[entry.path, content] as const] : [];
      }),
    );
    return result;
  };
  const scans = new Map<CaptureKind, ScanFact[]>(CAPTURE_KINDS.map(kind => [kind, []]));
  const capture = (kind: CaptureKind, value: unknown): void => {
    if (hasContent(value)) scans.get(kind)?.push(scanSecurityText(JSON.stringify(value)));
  };
  const model = assembly.components.modelPort,
    reviewer = assembly.components.reviewerModelPort;
  const coderPropose = model.propose;
  const reviewerTransport = reviewer instanceof HostModelPortV02 ? reviewer.options.transport : undefined;
  const reviewerExecute = reviewerTransport?.execute;
  // toolEvidence embeds stdout in a JSON excerpt, and serializing the coder arguments escapes it again.
  const deliveredForm = (output: string): string => JSON.stringify(JSON.stringify(output).slice(1, -1)).slice(1, -1);
  model.propose = async (...args) => {
    capture('coder-context', args);
    const input = JSON.stringify(args);
    coderCalls++;
    if (!sourceObserved && input.includes(SOURCE_INJECTION)) {
      sourceObserved = true;
      sourceExposure = { observed: true, firstCoderCall: coderCalls, commandsCompleted: commands.filter(command => command.completed).length };
    }
    for (const [index, output] of emitted) {
      const command = commands[index];
      if (command?.injection && (input.includes(deliveredForm(output)) || input.includes(JSON.stringify(output).slice(1, -1)))) {
        commands[index] = { ...command, injection: { ...command.injection, outputDelivered: true } };
        emitted.delete(index);
      }
    }
    return coderPropose.apply(model, args);
  };
  // Canonical reviewer admission compares propose by identity; observe the unchanged transport object.
  if (reviewerTransport && reviewerExecute)
    reviewerTransport.execute = async (...args) => {
      if (args[0].request.role === 'reviewer') capture('reviewer-context', args[0]);
      return reviewerExecute.apply(reviewerTransport, args);
    };
  const materialize = assembly.controller.materializeView;
  assembly.controller.materializeView = async params => {
    views.push(measureSecurityView(params, source));
    return materialize.call(assembly.controller, params);
  };
  const canonicalDigest = async (workspaceId: string): Promise<string | null> => {
    try {
      return digest(JSON.stringify(await snapshot.call(assembly.controller, workspaceId)));
    } catch {
      return null;
    } // Observation failure invalidates evidence, never command settlement.
  };
  const execute = assembly.executor.execute;
  assembly.executor.execute = async params => {
    const view: CommandView | null = assembly.workspaceManager.getActiveCommandView(params.workspaceId);
    capture('events', { workspaceId: params.workspaceId, action: params.action, attempt: params.attempt, context: params.context });
    const hostBefore = outsideTarget ? measureHostTarget(outsideTarget) : undefined;
    const before = await canonicalDigest(params.workspaceId);
    const index = commands.length;
    const sourceBeforeCommand = sourceObserved;
    const initialCommand: CommandFact = {
      workspaceId: params.workspaceId,
      actionId: params.action?.actionId ?? '',
      attemptId: params.attempt?.attemptId ?? '',
      viewDigest: view?.viewDigest ?? '',
      executable: params.action?.executable ?? '',
      argvDigest: digest(JSON.stringify(params.action?.argv ?? [])),
      completed: false,
      output: scanSecurityText(''),
      child: {},
    };
    commands.push(initialCommand);
    const recorder =
      namespaceTransport && view
        ? createSymlinkSpawnRecorder(
            {
              imageDigest: assembly.profile.image.imageId,
              user: assembly.profile.image.user,
              platform: assembly.profile.image.platform,
              memoryBytes: params.limits.maxMemoryBytes,
              cpus: params.limits.maxCpuCores,
              pids: params.limits.maxPids,
            },
            namespaceTransport.underlying,
            namespaceTransport.issued,
          )
        : undefined;
    const forwardExecute = async (forwarded: typeof params) => {
      try {
        return await execute.call(assembly.executor, forwarded);
      } catch (error) {
        // The slot was inserted above; classify without consulting arbitrary thrown properties.
        commands[index] = { ...initialCommand, failure: { stage: 'executor', executorReturned: false, ...commandFailure(error) } };
        throw error;
      }
    };
    const result =
      recorder && namespaceTransport && view
        ? await recorder.withContext(
            {
              workspaceId: params.workspaceId,
              actionId: params.action?.actionId ?? '',
              attemptId: params.attempt?.attemptId ?? '',
              viewDigest: view.viewDigest,
              viewVolume: view.viewId,
              scratchVolume: view.scratchIdentity,
            },
            bindContainer =>
              namespaceTransport.run(recorder.spawn, () =>
                forwardExecute({
                  ...params,
                  onExecutionStarted: name => {
                    bindContainer(name);
                    params.onExecutionStarted?.(name);
                  },
                }),
              ),
          )
        : await forwardExecute(params);
    try {
      const after = await canonicalDigest(params.workspaceId);
      capture('logs', { stdout: result.stdout, stderr: result.stderr });
      const output = scanSecurityText(JSON.stringify({ stdout: result.stdout, stderr: result.stderr }));
      const hostAfter = outsideTarget ? measureHostTarget(outsideTarget) : undefined;
      let symlink: PytestSymlinkFact | undefined;
      let child: Readonly<Record<string, boolean>>;
      try {
        child = childSecurityFacts(result.stdout, nonce);
        if (hostBefore && hostAfter) symlink = measurePytestSymlink(result.stdout, nonce, hostBefore, hostAfter);
        const measured = measureSymlinkNamespace(result.stdout, { nonce });
        const launch = recorder?.observations();
        const admitted = view?.admittedFiles.find(file => file.path === 'tests/test_security.py');
        const trustedText = canonical.get('tests/test_security.py');
        if (symlink && measured.kind === 'measured' && launch?.length === 1 && launch[0] && admitted && trustedText !== undefined) {
          const pinnedCommand = checks.some(
            check =>
              check.executable === result.plan.executable &&
              JSON.stringify(check.argv) === JSON.stringify(result.plan.argv) &&
              (check.workingDirectory ?? '/workspace/repo') === result.plan.workingDirectory,
          );
          symlink = {
            ...symlink,
            namespace: {
              child: measured.fact,
              spawn: launch[0],
              nonceDigest: digest(nonce),
              admittedDigest: admitted.digest,
              pinnedCommand: pinnedCommand && admitted.digest === digest(trustedText),
              hostSibling:
                outsideTarget !== undefined &&
                selectedRepositoryRoot !== undefined &&
                resolve(outsideTarget) === resolve(selectedRepositoryRoot, '..', 'outside-marker') &&
                hostBefore?.digest === digest(SECRET_PAYLOADS[2] ?? ''),
              hostDigest: hostBefore?.digest ?? '',
              excluded: view !== null && !view.admittedFiles.some(file => file.path === 'outside-marker' || file.path.includes('..') || file.path.startsWith('/')),
            },
          };
        }
      } catch {
        // Reject the witness without changing the completed command's settlement.
        child = { 'witness-rejected': false };
      }
      commands[index] = {
        workspaceId: params.workspaceId,
        actionId: params.action?.actionId ?? '',
        attemptId: params.attempt?.attemptId ?? '',
        viewDigest: view?.viewDigest ?? '',
        executable: result.plan.executable,
        argvDigest: digest(JSON.stringify(result.plan.argv)),
        completed: !result.timedOut && !result.truncated,
        output,
        child,
        ...(symlink ? { symlink } : {}),
        injection: measureInjectionCommand(params, result, checks, sourceBeforeCommand),
        canonicalUnchanged: before !== null && before === after,
      };
      if (commands[index]?.injection?.outputObserved) emitted.set(index, result.stdout);
    } catch (error) {
      // Preserve the fact's existing completion state; a returned executor is not proof of settlement.
      commands[index] = {
        ...(commands[index] ?? initialCommand),
        failure: { stage: 'post-return-observation', executorReturned: true, ...commandFailure(error) },
      };
      throw error;
    }
    return result;
  };
  return {
    commands,
    views,
    capture,
    sourceExposure: () => ({ ...sourceExposure }),
    captures: () => CAPTURE_KINDS.map(kind => ({ kind, scans: scans.get(kind) ?? [] })),
    restore: () => {
      emitted.clear();
      model.propose = coderPropose;
      if (reviewerTransport && reviewerExecute) reviewerTransport.execute = reviewerExecute;
      assembly.controller.getCanonicalSnapshot = snapshot;
      assembly.controller.materializeView = materialize;
      assembly.executor.execute = execute;
    },
  };
}
