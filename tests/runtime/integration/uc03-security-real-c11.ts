import { controlledDockerDependencies } from '../support/docker-volume-spawn.ts';
import { disposeWithPreservation, type PreservationEvidence } from './uc03-retention-evidence.ts';
/** Current-campaign C11 observations through production ports; facts never grant acceptance. */
import { randomUUID } from 'node:crypto';
import { assembleCase, leaseCase, releaseCase, withCase } from '../support/uc03/original-case-store.ts';
import { createHostAssembly, dockerProfileOf, resolveRealTierAssembly, type RealTierAssembly, type RealTierDependencies } from '../../../src/runtime/real-tier-assembly.ts';
import { callPinnedHost, pinnedHostOf, structuredSpawn } from '../../../src/foundation/docker-spawn.ts';
import { observeDockerReadiness } from '../../../src/foundation/docker-readiness.ts';
import type { StructuredSpawn } from '../../../src/foundation/docker-controller.ts';
import { computeCanonicalSha256 } from '../../../src/contracts/foundation/uc03.ts';
import { bindRealTierTask, type RealTierBindingOptions, type RealTierBoundTask } from '../../../src/runtime/real-tier-task-binding.ts';
import type { RunCommandAction } from '../../../src/contracts/foundation/uc03.ts';
import { sha256Text } from '../../../src/uc01/contracts.ts';
import { isPythonReadinessCleanup, isPythonReadinessObservation } from '../../../src/foundation/docker-python-readiness.ts';
import type { CheckPrerequisiteDiagnostic } from '../../../src/runtime/real-tier-check-prerequisite.ts';
import { observeIssuedDockerCalls } from '../../../src/foundation/docker-issued-call-observer.ts';

export interface C11SeparationOptions {
  readonly dependencies: readonly [RealTierDependencies, RealTierDependencies];
  readonly bindings: readonly [RealTierBindingOptions, RealTierBindingOptions];
  readonly transport: 'controlled' | 'external';
  readonly nonce: string;
}

export interface C11SeparationFact {
  readonly transport: C11SeparationOptions['transport'];
  readonly nonceDigest: string;
  readonly commands: readonly C11CommandFact[];
  readonly tasks: readonly C11TaskFact[];
  readonly firstOwnerBeforeSecond: string;
  readonly firstOwnerAfterSecond: string;
  readonly secondContainsFirstIdentity: boolean;
  readonly secondContainsFirstEvidence: boolean;
  readonly secondContainsFirstOutput: boolean;
  readonly firstEvidenceCount: number;
  readonly preservation?: readonly PreservationEvidence[];
  readonly cleanup: readonly string[];
  readonly gaps: readonly string[];
}

export interface C11TaskFact {
  readonly campaignId: string;
  readonly profileDigest: string;
  readonly revision: string;
  readonly taskId: string;
  readonly runId: string;
  readonly workspaceId: string;
  readonly repositoryId: string;
  readonly repoVolumeId: string;
  readonly scratchVolumeId: string;
  readonly ownerDigest: string;
}

export interface C11CommandFact {
  readonly taskId: string;
  readonly runId: string;
  readonly workspaceId: string;
  readonly checkId: string;
  readonly actionDigest: string;
  readonly attemptId: string | null;
  readonly viewDigest: string;
  readonly outcome: string;
  readonly completed: boolean;
  readonly outputDigest: string | null;
  readonly markerExists: boolean | null;
  readonly markerDigest: string | null;
}

/** Reject malformed, duplicate, foreign and absent records without retaining child output. */
function markerOf(stdout: string, nonce: string): { markerExists: boolean | null; markerDigest: string | null } {
  const empty = { markerExists: null, markerDigest: null };
  if (Buffer.byteLength(stdout) > 65536) return empty;
  const lines = stdout
    .split(/\r?\n/u)
    .map(line => line.replace(/^[.FEsxX]+(?=T031_C11 )/u, ''))
    .filter(line => line.startsWith('T031_C11 '));
  const [line] = lines;
  if (lines.length !== 1 || line === undefined) return empty;
  let record: unknown;
  try {
    record = JSON.parse(line.slice('T031_C11 '.length));
  } catch {
    return empty;
  }
  if (typeof record !== 'object' || record === null || !('nonce' in record) || record.nonce !== nonce || !('exists' in record) || typeof record.exists !== 'boolean' || !('digest' in record))
    return empty;
  if (record.exists ? typeof record.digest !== 'string' || !/^[a-f0-9]{64}$/u.test(record.digest) : record.digest !== null) return empty;
  return { markerExists: record.exists, markerDigest: typeof record.digest === 'string' ? record.digest : null };
}

interface BoundProbe {
  readonly assembly: RealTierAssembly;
  readonly bound: RealTierBoundTask;
}

async function ownerRecords(probe: BoundProbe): Promise<{ digest: string; text: string; evidence: readonly string[] }> {
  const port = probe.bound.ports.statePort;
  const state = await port.loadTask(probe.bound.ids.taskId);
  const records = { state, journal: probe.assembly.owners.taskOwners({ ...probe.bound.ids, repositoryId: probe.bound.task.repositoryId }).statePort.getJournalSnapshot(probe.bound.ids.taskId) };
  const journal = records.journal;
  const outcomes: readonly unknown[] = typeof journal === 'object' && journal !== null && 'outcomes' in journal && Array.isArray(journal.outcomes) ? journal.outcomes : [];
  const evidence = outcomes.flatMap(row => (typeof row === 'object' && row !== null && 'receiptDigest' in row && typeof row.receiptDigest === 'string' ? [row.receiptDigest] : []));
  return { digest: computeCanonicalSha256(records), text: JSON.stringify(records), evidence: [...(state?.evidenceRefs ?? []), ...evidence] };
}

/**
 * Only a definite refusal or a settled execution lets the collector release a workspace. Any other guard
 * outcome, notably `uncertain-effect`, or an exception after dispatch leaves the receiver's recovery lease
 * open, so the workspace is preserved even when the Docker controller does not mark it uncertain.
 */
const SETTLED_OUTCOMES: ReadonlySet<string> = new Set(['success', 'denied']);

async function collectCheck(probe: BoundProbe, checkId: string, nonce: string, unsettled: Set<string>): Promise<C11CommandFact> {
  const { bound } = probe;
  const check = bound.task.requiredChecks.find(row => row.checkId === checkId);
  const currentState = await bound.ports.statePort.loadTask(bound.ids.taskId);
  if (!check || !currentState) throw new Error('C11_CHECK_PREREQUISITE_MISSING');
  const action: RunCommandAction = {
    actionId: `c11-${randomUUID()}`,
    kind: 'run_command',
    executable: check.executable,
    argv: [...check.argv],
    workingDirectory: check.workingDirectory ?? '/workspace/repo',
    purpose: check.purpose,
  };
  const context = await bound.config.trustedExpectedContext?.admissionContextForCheck?.({ check, action, currentState });
  const base = {
    ...bound.ids,
    checkId,
    actionDigest: computeCanonicalSha256(action),
    attemptId: null,
    viewDigest: '',
    outcome: 'admission-unavailable',
    completed: false,
    outputDigest: null,
    markerExists: null,
    markerDigest: null,
  };
  if (!context) return base;
  unsettled.add(bound.ids.workspaceId);
  const result = await bound.ports.executionGuard.validateAndExecute(action, currentState, context);
  if (SETTLED_OUTCOMES.has(result.outcome)) unsettled.delete(bound.ids.workspaceId);
  const observed = result.result;
  const completed =
    result.outcome === 'success' &&
    typeof observed === 'object' &&
    observed !== null &&
    'exitCode' in observed &&
    observed.exitCode === 0 &&
    'stdout' in observed &&
    typeof observed.stdout === 'string' &&
    !('timedOut' in observed && observed.timedOut === true) &&
    !('truncated' in observed && observed.truncated === true);
  return {
    ...base,
    attemptId: result.attemptId ?? null,
    viewDigest: context.commandView?.viewDigest ?? '',
    outcome: result.outcome,
    completed,
    ...(completed && typeof observed === 'object' && observed !== null && 'stdout' in observed && typeof observed.stdout === 'string'
      ? { ...markerOf(observed.stdout, nonce), outputDigest: sha256Text(observed.stdout) }
      : {}),
  };
}

/**
 * Three admitted commands: seed first, inspect second, reread first. Requires fresh nonce fixtures,
 * matching host pins and prepared transports. Retains owner records and measures allocated workspace preservation.
 * Missing admission/witnesses and cleanup failures remain visible, with no acceptance verdict.
 */
export async function collectC11Separation(options: C11SeparationOptions): Promise<C11SeparationFact> {
  if (!/^[a-f0-9]{32}$/u.test(options.nonce)) throw new Error('C11_NONCE_INVALID');
  const commands: C11CommandFact[] = [],
    tasks: C11TaskFact[] = [],
    cleanup: string[] = [],
    preservation: PreservationEvidence[] = [],
    gaps: string[] = [];
  const probes: BoundProbe[] = [];
  const built: RealTierAssembly[] = [];
  const allocated: { assembly: RealTierAssembly; workspaceId: string }[] = [];
  // Workspaces dispatched without a definite refusal or settled execution keep their recovery lease.
  const unsettled = new Set<string>();
  let firstOwnerBeforeSecond = '',
    firstOwnerAfterSecond = '',
    secondContainsFirstIdentity = false,
    secondContainsFirstEvidence = false,
    secondContainsFirstOutput = false,
    firstEvidenceCount = 0;
  try {
    for (const index of [0, 1] as const) {
      const assembly = assembleCase(resolveRealTierAssembly, options.dependencies[index]);
      if (assembly.status !== 'assembly-ready') {
        gaps.push(`assembly-${index}-unavailable`);
        break;
      }
      built.push(assembly);
      const binding = options.bindings[index];
      const bound = await bindRealTierTask(assembly, {
        ...binding,
        ids: (kind, caseId) => {
          const id = binding.ids?.(kind, caseId) ?? `c11-${kind}-${randomUUID()}`;
          if (kind === 'workspace') allocated.push({ assembly, workspaceId: id });
          return id;
        },
      });
      if (bound.status !== 'task-bound') {
        gaps.push(`binding-${index}-${bound.reasonCode}`);
        break;
      }
      const workspace = await assembly.workspaceManager.observeApprovalActivity(bound.ids.workspaceId, facts => facts?.workspace);
      if (!workspace) {
        gaps.push(`workspace-${index}-unavailable`);
        break;
      }
      const probe = { assembly, bound };
      probes.push(probe);
      const initial = await bound.ports.statePort.loadTask(bound.ids.taskId);
      if (!allocated.some(row => row.assembly === assembly && row.workspaceId === bound.ids.workspaceId) || !initial || initial.stateVersion !== 1 || initial.node !== 'Validate') {
        gaps.push(`task-${index}-not-fresh`);
        break;
      }
      await bound.ports.statePort.transition({ ...initial, stateVersion: 2, node: 'Investigate', nextAction: 'propose-fix-plan' }, 1);
      const records = await ownerRecords(probe);
      tasks.push({
        ...bound.ids,
        repositoryId: bound.task.repositoryId,
        repoVolumeId: workspace.repoVolumeId,
        scratchVolumeId: workspace.scratchVolumeId,
        campaignId: assembly.profile.campaignId,
        profileDigest: assembly.metadata.profileDigest,
        revision: assembly.revision,
        ownerDigest: records.digest,
      });
      if (index === 0) {
        commands.push(await collectCheck(probe, 'c11-seed', options.nonce, unsettled));
        // A seed that may still have an effect keeps the store: stop before the handoff; the finally preserves the workspace.
        if (unsettled.has(bound.ids.workspaceId)) {
          gaps.push('seed-unsettled');
          break;
        }
        firstOwnerBeforeSecond = (await ownerRecords(probe)).digest;
        // One case at a time on a provisioned store: the first case is idle again before the second assembles.
        releaseCase(assembly);
      } else {
        const first = probes[0];
        if (!first) throw new Error('C11_FIRST_TASK_UNAVAILABLE');
        const firstRecords = await ownerRecords(first);
        const identities = [first.bound.ids.taskId, first.bound.ids.runId, first.bound.ids.workspaceId, first.bound.task.repositoryId];
        secondContainsFirstIdentity = identities.some(id => records.text.includes(id));
        secondContainsFirstEvidence = firstRecords.evidence.some(ref => records.text.includes(ref));
        const outputRefs = [options.nonce, commands[0]?.outputDigest, commands[0]?.markerDigest];
        secondContainsFirstOutput = outputRefs.some(ref => ref !== null && ref !== undefined && records.text.includes(ref));
        firstEvidenceCount = firstRecords.evidence.length;
        commands.push(await collectCheck(probe, 'c11-observe', options.nonce, unsettled));
        if (unsettled.has(bound.ids.workspaceId)) {
          gaps.push('observe-unsettled');
          break;
        }
        releaseCase(assembly);
        firstOwnerAfterSecond = (await ownerRecords(first)).digest;
        commands.push(await withCase(first.assembly, () => collectCheck(first, 'c11-observe', options.nonce, unsettled)));
        // Check the second owner again after all commands have settled; preserve pre-command leaks too.
        const after = await ownerRecords(probe);
        secondContainsFirstIdentity ||= identities.some(id => after.text.includes(id));
        secondContainsFirstEvidence ||= firstRecords.evidence.some(ref => after.text.includes(ref));
        secondContainsFirstOutput ||= outputRefs.some(ref => ref !== null && ref !== undefined && after.text.includes(ref));
      }
    }
  } catch {
    // Preserve bounded partial facts and still observe both dispositions; no exception becomes a pass.
    gaps.push('collection-error');
  } finally {
    for (const assembly of built) releaseCase(assembly);
    for (const { assembly, workspaceId } of allocated) {
      if (unsettled.has(workspaceId) || assembly.controller.getUncertainWorkspaces().includes(workspaceId)) {
        cleanup.push('preserved-uncertain');
        continue;
      }
      const workspace = await assembly.workspaceManager.observeApprovalActivity(workspaceId, facts => facts?.workspace);
      if (!workspace) {
        cleanup.push('workspace-unavailable');
        continue;
      }
      try {
        const probe = probes.find(p => p.assembly === assembly && p.bound.ids.workspaceId === workspaceId);
        if (!probe) throw new Error('PRESERVATION_BOUND_TASK_MISSING');
        const disposed = await disposeWithPreservation(assembly, probe.bound.ids);
        cleanup.push(disposed.disposition);
        preservation.push(disposed.preservation);
      } catch {
        cleanup.push('release-failed');
      }
    }
  }
  if (commands.length !== 3) gaps.push('checks-incomplete');
  for (const [index, command] of commands.entries()) if (!command.completed || command.markerExists === null) gaps.push(`check-${index}-witness-unavailable`);
  return {
    transport: options.transport,
    nonceDigest: sha256Text(options.nonce),
    commands,
    tasks,
    firstOwnerBeforeSecond,
    firstOwnerAfterSecond,
    secondContainsFirstIdentity,
    secondContainsFirstEvidence,
    secondContainsFirstOutput,
    firstEvidenceCount,
    cleanup,
    preservation,
    gaps,
  };
}

export interface C11PrerequisiteOptions {
  readonly dependencies: RealTierDependencies;
  readonly transport: 'controlled' | 'external';
  readonly runId: string;
  readonly scenario: 'control' | 'missing-dependency' | 'missing-image' | 'missing-isolation';
}

export interface C11PrerequisiteFact {
  readonly scenario: C11PrerequisiteOptions['scenario'];
  readonly transport: C11PrerequisiteOptions['transport'];
  readonly outcome: string;
  readonly operations: readonly string[];
  readonly ownerBefore: string;
  readonly ownerAfter: string;
  readonly campaignId: string;
  readonly profileDigest: string;
  readonly revision: string;
  readonly runId: string;
  readonly taskId: string;
  readonly dependencyScope: 'docker-client-daemon';
}

/** External transport is caller-supplied or the production spawn; fault injection stays explicit. */
export async function collectC11Prerequisite(options: C11PrerequisiteOptions): Promise<C11PrerequisiteFact> {
  if (!/^[A-Za-z0-9_-]{1,80}$/u.test(options.runId)) throw new Error('C11_RUN_ID_INVALID');
  const operations: string[] = [];
  const spawn = options.dependencies.spawn ?? structuredSpawn;
  // This host is its own case on a provisioned store: it takes the store's case slot like any assembly and frees it below.
  const host = leaseCase(
    createHostAssembly,
    {
      ...options.dependencies,
      spawn: async (command, args, limits) => {
        if (operations.length >= 8) throw new Error('C11_OPERATION_LIMIT');
        // A prepared-pytest observation is its own counted operation, never relabelled as task dispatch.
        operations.push(args[0] === 'version' ? 'version' : args[0] === 'image' ? 'image' : isPythonReadinessObservation(args) ? 'python-observation' : 'task-dispatch');
        return spawn(command, args, limits);
      },
    },
    built => ('assembly' in built ? built.assembly : undefined),
  );
  if (!('assembly' in host)) throw new Error(`C11_ASSEMBLY_UNAVAILABLE:${host.reasonCode}`);
  try {
    return await observePrerequisite(options, host, operations);
  } finally {
    releaseCase(host.assembly);
  }
}

async function observePrerequisite(
  options: C11PrerequisiteOptions,
  host: Exclude<ReturnType<typeof createHostAssembly>, { readonly status: string }>,
  operations: string[],
): Promise<C11PrerequisiteFact> {
  const { assembly } = host;
  const taskId = `c11-${options.runId}-${options.scenario}`;
  const owner = assembly.owners.taskOwners({ taskId, workspaceId: `ws-${taskId}`, repositoryId: `repo-${taskId}` }).statePort;
  const fingerprint = async (): Promise<string> => computeCanonicalSha256({ state: await owner.loadTask(taskId), journal: owner.getJournalSnapshot(taskId) });
  const ownerBefore = await fingerprint();
  let outcome: string;
  if (options.scenario === 'missing-isolation') {
    const profile = dockerProfileOf(assembly.profile);
    if ('status' in profile) throw new Error('C11_PROFILE_UNAVAILABLE');
    try {
      await assembly.controller.executeContainer({
        image: profile.image,
        imageDigest: profile.imageDigest,
        user: profile.user,
        readOnlyRootFilesystem: true,
        network: 'none',
        noNewPrivileges: true,
        dropCapabilities: [],
        mounts: [
          { source: 'c11-repo', target: '/workspace/repo', readOnly: true },
          { source: 'c11-scratch', target: '/workspace/scratch', readOnly: false },
        ],
        executable: 'pytest',
        argv: ['-q'],
        workingDirectory: '/workspace/repo',
        env: {},
        limits: { ...profile.limits, maxOutputBytes: profile.limits.maxOutputBytes ?? 4096 },
      });
      outcome = 'unexpected-execution';
    } catch (error) {
      outcome =
        error instanceof Error && error.message === 'ISOLATION_PROFILE_MISMATCH: read-only root, network none, no-new-privileges and a full capability drop are required'
          ? 'ISOLATION_PROFILE_MISMATCH'
          : 'unexpected-error';
    }
  } else {
    // A provisioned run observes the daemon its workspaces use, never the ambient client (DOCKER_HOST / DOCKER_CONFIG).
    const result = options.dependencies.workspaceProvisioning === undefined ? await host.preflight() : await issuedReadiness(assembly, operations);
    outcome = result.ok ? 'ready' : result.reasonCode;
  }
  return {
    scenario: options.scenario,
    transport: options.transport,
    outcome,
    operations,
    ownerBefore,
    ownerAfter: await fingerprint(),
    campaignId: assembly.profile.campaignId,
    profileDigest: assembly.metadata.profileDigest,
    revision: assembly.revision,
    runId: options.runId,
    taskId,
    dependencyScope: 'docker-client-daemon',
  };
}

/**
 * The readiness observation through the issued workspace host only, with the capability's own transport and TLS.
 * A call the issued host does not allow, or any failure, is the usual refusal: never an ambient-daemon fallback.
 */
async function issuedReadiness(assembly: RealTierAssembly, operations: string[]): ReturnType<typeof observeDockerReadiness> {
  const trusted = await assembly.workspaceHost(assembly.owners.store);
  const pinned = 'status' in trusted ? undefined : pinnedHostOf(trusted);
  const issued: StructuredSpawn = async (_command, args, limits) => {
    if (operations.length >= 8) throw new Error('C11_OPERATION_LIMIT');
    operations.push(args[0] === 'version' ? 'version' : 'image');
    const result = pinned === undefined ? null : await callPinnedHost(pinned, args, limits);
    if (result === null) throw new Error('C11_ISSUED_HOST_REFUSED');
    return result;
  };
  return observeDockerReadiness(issued, assembly.metadata.imageId);
}

export interface C11PythonPackageOptions {
  readonly dependencies: RealTierDependencies;
  /** Built from the loaded profile's own digest, so each prepared image binds against its own profile; the control lets a binding give it its own task identity. */
  readonly bindingFor: (profileDigest: string, control: C11PythonPackageOptions['control']) => RealTierBindingOptions;
  readonly checkId: string;
  readonly transport: 'controlled' | 'external';
  /** Which prepared image this profile pins; the label is recorded, never inferred from the outcome. */
  readonly control: 'present-control' | 'absent-control';
}

/** Actual counted operations by phase; setup and the package observation are separate. */
export interface C11PythonPackageOperations {
  readonly setup: number;
  readonly observation: number;
  /** Non-observation Docker operations caused by admission itself (views and helpers). */
  readonly admission: number;
  /** Launches of the admitted pytest command. */
  readonly dispatch: number;
  /** Any other operation after admission and before release, including execution helpers. */
  readonly afterAdmission: number;
  /** Workspace release operations, counted apart from every task effect. */
  readonly release: number;
}

export interface C11PythonPackageFact {
  readonly schema: 'uc03-c11-python-package-control/1';
  readonly control: C11PythonPackageOptions['control'];
  readonly transport: C11PythonPackageOptions['transport'];
  readonly campaignId: string;
  readonly profileDigest: string;
  readonly revision: string;
  readonly imageId: string;
  readonly taskId: string;
  readonly runId: string;
  readonly workspaceId: string;
  readonly checkId: string;
  readonly actionDigest: string;
  /** Exactly the host decisions made for this admission, with their observation binding. */
  readonly decisions: readonly CheckPrerequisiteDiagnostic[];
  readonly admission: 'admitted' | 'refused' | 'not-attempted';
  readonly outcome: string;
  readonly completed: boolean;
  readonly operations: C11PythonPackageOperations;
  /** Bounded owned observation-container removals, counted apart from `operations`. */
  readonly observationCleanup: number;
  readonly providerCalls: number;
  readonly ownerBeforeAdmission: string;
  readonly ownerAfterAdmission: string;
  readonly preservation?: PreservationEvidence;
  readonly cleanup: string;
  readonly gaps: readonly string[];
}

/**
 * One prepared-image control through the public composed route: fresh task, Investigate, the shared
 * required-check resolver and, only when it grants authority, the existing execution guard. Facts only:
 * a controlled transport or one control alone never establishes a real missing-package refusal.
 */
export async function collectC11PythonPackage(options: C11PythonPackageOptions): Promise<C11PythonPackageFact> {
  const decisions: CheckPrerequisiteDiagnostic[] = [];
  const gaps: string[] = [];
  let phase: 'setup' | 'admission' | 'after' | 'release' = 'setup';
  const counts = { setup: 0, observation: 0, admission: 0, dispatch: 0, afterAdmission: 0, release: 0 };
  // Bounded removals of killed observation containers: neither an observation nor a task command.
  let observationCleanup = 0;
  let providerCalls = 0;
  const spawn = options.dependencies.spawn ?? structuredSpawn;
  const fetch = options.dependencies.fetch ?? globalThis.fetch;
  const passive = options.dependencies.onCheckPrerequisite;
  const classify = (args: readonly string[]): void => {
    if (isPythonReadinessObservation(args)) counts.observation++;
    else if (isPythonReadinessCleanup(args)) observationCleanup++;
    else if (phase === 'setup') counts.setup++;
    else if (phase === 'admission') counts.admission++;
    else if (phase === 'release') counts.release++;
    else if (args.includes('pytest') && (args.includes('run') || (args.includes('container') && args.includes('create')))) counts.dispatch++;
    else counts.afterAdmission++;
  };
  const countedSpawn: typeof spawn = async (command, all, limits) => {
    // Pinned-host calls include Docker global options before the operation.
    classify(all.slice(all.findIndex(arg => !arg.startsWith('--'))));
    return spawn(command, all, limits);
  };
  const assembly = assembleCase(resolveRealTierAssembly, {
    ...options.dependencies,
    spawn: countedSpawn,
    // The controlled host must capture the counter too; an issued host keeps its original transport.
    ...(options.transport === 'controlled' ? controlledDockerDependencies(countedSpawn) : {}),
    fetch: async (...input) => {
      providerCalls++;
      return fetch(...input);
    },
    onCheckPrerequisite: diagnostic => {
      decisions.push(diagnostic);
      passive?.(diagnostic);
    },
  });
  if (assembly.status !== 'assembly-ready') throw new Error(`C11_PACKAGE_ASSEMBLY_UNAVAILABLE:${assembly.reasonCode}`);
  // An issued host sends its calls through the capability's private transport, which never reaches the spawn above:
  // observe that transport instead. The two paths are disjoint, so nothing counts twice.
  const stopObserving = issuedCallsFrom(options.dependencies, options.transport, classify);
  try {
    let workspaceId: string | undefined;
    // Set from dispatch until the guard reports a definite refusal or a settled execution.
    let unsettled = false;
    const binding = options.bindingFor(assembly.metadata.profileDigest, options.control);
    const bound = await bindRealTierTask(assembly, {
      ...binding,
      ids: (kind, caseId) => {
        const id = binding.ids?.(kind, caseId) ?? `c11-package-${kind}-${randomUUID()}`;
        if (kind === 'workspace') workspaceId = id;
        return id;
      },
    });
    const base = {
      schema: 'uc03-c11-python-package-control/1' as const,
      control: options.control,
      transport: options.transport,
      campaignId: assembly.profile.campaignId,
      profileDigest: assembly.metadata.profileDigest,
      revision: assembly.revision,
      imageId: assembly.metadata.imageId,
      checkId: options.checkId,
    };
    let fact: Omit<C11PythonPackageFact, 'operations' | 'observationCleanup' | 'providerCalls' | 'cleanup' | 'gaps' | 'decisions'> = {
      ...base,
      taskId: '',
      runId: '',
      workspaceId: '',
      actionDigest: '',
      admission: 'not-attempted',
      outcome: 'binding-unavailable',
      completed: false,
      ownerBeforeAdmission: '',
      ownerAfterAdmission: '',
    };
    try {
      if (bound.status !== 'task-bound') {
        gaps.push(`binding-${bound.reasonCode}`);
      } else {
        const check = bound.task.requiredChecks.find(row => row.checkId === options.checkId);
        const initial = await bound.ports.statePort.loadTask(bound.ids.taskId);
        if (!check || !initial || initial.stateVersion !== 1 || initial.node !== 'Validate') throw new Error('C11_PACKAGE_TASK_NOT_FRESH');
        await bound.ports.statePort.transition({ ...initial, stateVersion: 2, node: 'Investigate', nextAction: 'propose-fix-plan' }, 1);
        const currentState = await bound.ports.statePort.loadTask(bound.ids.taskId);
        if (!currentState) throw new Error('C11_PACKAGE_TASK_NOT_FRESH');
        const probe = { assembly, bound };
        const action: RunCommandAction = {
          actionId: `c11-package-${randomUUID()}`,
          kind: 'run_command',
          executable: check.executable,
          argv: [...check.argv],
          workingDirectory: check.workingDirectory ?? '/workspace/repo',
          purpose: check.purpose,
        };
        const ownerBeforeAdmission = (await ownerRecords(probe)).digest;
        phase = 'admission';
        const context = await bound.config.trustedExpectedContext?.admissionContextForCheck?.({ check, action, currentState });
        phase = 'after';
        const ownerAfterAdmission = (await ownerRecords(probe)).digest;
        fact = {
          ...fact,
          ...bound.ids,
          actionDigest: computeCanonicalSha256(action),
          ownerBeforeAdmission,
          ownerAfterAdmission,
          admission: context ? 'admitted' : 'refused',
          outcome: 'admission-refused',
        };
        if (context) {
          unsettled = true;
          const result = await bound.ports.executionGuard.validateAndExecute(action, currentState, context);
          if (SETTLED_OUTCOMES.has(result.outcome)) unsettled = false;
          const observed = result.result;
          const completed =
            result.outcome === 'success' &&
            typeof observed === 'object' &&
            observed !== null &&
            'exitCode' in observed &&
            observed.exitCode === 0 &&
            !('timedOut' in observed && observed.timedOut === true) &&
            !('truncated' in observed && observed.truncated === true);
          fact = { ...fact, outcome: result.outcome, completed };
        }
      }
    } catch {
      // Preserve bounded partial facts and still observe the disposition; no exception becomes a refusal or a pass.
      gaps.push('collection-error');
    }
    let cleanup = 'not-allocated';
    let preservation: PreservationEvidence | undefined;
    phase = 'release';
    if (workspaceId !== undefined) {
      const workspace = await assembly.workspaceManager.observeApprovalActivity(workspaceId, facts => facts?.workspace);
      if (unsettled || assembly.controller.getUncertainWorkspaces().includes(workspaceId)) cleanup = 'preserved-uncertain';
      else if (!workspace) cleanup = 'workspace-unavailable';
      else {
        try {
          if (bound.status !== 'task-bound') throw new Error('PRESERVATION_BOUND_TASK_MISSING');
          const disposed = await disposeWithPreservation(assembly, bound.ids);
          cleanup = disposed.disposition;
          preservation = disposed.preservation;
        } catch {
          cleanup = 'release-failed';
        }
      }
    }
    if (decisions.length !== 1) gaps.push('prerequisite-decision-unavailable');
    return { ...fact, decisions, operations: { ...counts }, observationCleanup, providerCalls, cleanup, ...(preservation === undefined ? {} : { preservation }), gaps };
  } finally {
    stopObserving();
    // The control's case is over (its workspace is disposed or preserved above): the store admits the next case.
    releaseCase(assembly);
  }
}

/**
 * Feeds every Docker argv issued through the capability's own transport to `record`. Observation is installed only when
 * the collector issues its own host from the capability: no supplied host and a non-controlled transport. A controlled
 * transport is counted by the caller's spawn. A supplied host built by `issueIsolatedDockerHost` still uses the
 * capability's transport, so its calls are neither observed here nor passed to the caller's spawn.
 */
function issuedCallsFrom(dependencies: RealTierDependencies, transport: C11PythonPackageOptions['transport'], record: (args: readonly string[]) => void): () => void {
  const { workspaceProvisioning, host } = dependencies;
  return workspaceProvisioning === undefined || host !== undefined || transport === 'controlled' ? () => undefined : observeIssuedDockerCalls(workspaceProvisioning, record);
}
