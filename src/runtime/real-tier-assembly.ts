import { previewRoute } from '../foundation/groq-stream.ts';
import { GROQ_ENDPOINT } from '../foundation/groq.ts';
import { GEMINI_ENDPOINT } from '../foundation/gemini.ts';
import { dockerProfileOf } from './real-tier-docker-profile.ts';
import { boundConsequentialCommands, type ConsequentialConfiguration, type ConsequentialCommands } from './real-tier-consequential-admission.ts';
import { workspaceHostProvider, type WorkspaceHostProvider } from '../foundation/docker-workspace-host.ts';
import type { WorkspaceProvisioningCapability } from '../foundation/docker-workspace-provisioning.ts';
/** Effect-free real-tier construction; binding lazily installs workspace authority. */
import { randomUUID } from 'node:crypto';
import type { HostProduction } from '../cli/evaluate-host.ts';
import { DEEPSEEK_REVIEW_PROMPT, STREAM_REVIEW_PROMPT } from '../foundation/deepseek-review-profile.ts';
import { createRuntimeReviewer, type RuntimeReviewer } from '../foundation/reviewer.ts';
import { HostModelPortV02, type DispatchAuthorityFacts } from '../foundation/model-v02.ts';
import { authorityFor, equal } from '../persistence/adapters/state-operations.ts';
import { createRunUsageLimiter, type RunUsageLimiter } from '../foundation/run-usage-limit.ts';
import { createDeepSeekTransport } from '../foundation/deepseek-transport.ts';
import type { StructuredCommandExecutor } from '../foundation/docker-command-executor.ts';
import { DockerLifecycleController, type StructuredSpawn } from '../foundation/docker-controller.ts';
import { DockerWorkspaceManager } from '../foundation/docker-workspace-manager.ts';
import { observeDockerReadiness } from '../foundation/docker-readiness.ts';
import { pinnedHostOf, structuredSpawn, type PinnedDockerHost, type TrustedDockerHost } from '../foundation/docker-spawn.ts';
import { gitHead } from './git-head.ts';
import { loadRealTierProfile, type RealTierEnvironment, type RealTierProfile } from './real-tier-profile.ts';
import { createRealTierOwners, type RealTierOwners, type RealTierOwnersOptions } from './real-tier-owners.ts';
import type { UC03GraphConfigV02, UC03GraphPortsV02 } from '../uc03/graph-types-v02.ts';
import { UC03_PRODUCTION_COMPONENTS_V02 } from '../uc03/graph-types-v02.ts';
import type { UC03HostInputs, UC03HostProducers } from './uc03-host-bootstrap.ts';
import { REAL_TIER_DELIVERY_CONTRACT } from './real-tier-owners.ts';
import type { OwnerDelivery } from './evaluation-composition.ts';
import type { GraderCapability } from './real-tier-case-grade.ts';
import type { OperatorIo } from './real-tier-case-operator.ts';
import type { EvaluationConsoleFactory } from './evaluation-console-host.ts';
import { createRealTierConsoleFactory } from './real-tier-console.ts';
import { createRealTierProductionRoute } from './real-tier-production.ts';
import { hostCheckPrerequisite, type CheckPrerequisiteDiagnostic, type RealTierCheckPrerequisite } from './real-tier-check-prerequisite.ts';
import { UNBOUND_CONFIG, unboundHostPorts, unboundProducers, type RealTierHostPorts } from './real-tier-task-producers.ts';

export { UNBOUND_CONFIG, TASK_UNBOUND, unboundHostPorts, unboundProducers } from './real-tier-task-producers.ts';
export type { RealTierHostPorts } from './real-tier-task-producers.ts';

const REVIEW_PROMPT = Object.freeze({ ...DEEPSEEK_REVIEW_PROMPT, maxOutputBytes: 16_384, maxResponseBytes: 131_072 });

export interface RealTierDependencies {
  readonly consequentialCommands?: ConsequentialConfiguration | undefined;
  readonly env?: RealTierEnvironment | undefined;
  readonly fetch?: typeof globalThis.fetch | undefined;
  readonly spawn?: StructuredSpawn | undefined;
  readonly host?: TrustedDockerHost | undefined;
  /** Opaque original operator issuance, never loaded from the task/profile. Missing authority stays closed. */
  readonly workspaceProvisioning?: WorkspaceProvisioningCapability | undefined;
  /** Overrides the profile's `stateRoot`; tests point it at a temp directory. */
  readonly stateRoot?: string | undefined;
  /** Pinned revision every delivery declares; host.json supplies it (T060). */
  readonly revision?: string | undefined;
  readonly repositoryRoot?: string | undefined;
  /** UC-05 direction authority for the material replan transaction; absent means it verifies nothing. */
  readonly verifyDirection?: RealTierOwnersOptions['verifyDirection'];
  /** Test seam: a substituted delivery (for example a `mock` one) is refused, never reached. */
  readonly components?: Partial<RealTierComponents> | undefined;
  readonly operatorIo?: OperatorIo | undefined;
  readonly graderCapability?: GraderCapability | undefined;
  readonly removeWorkingCopy?: ((root: string) => void) | undefined;
  /** Passive prepared-pytest decisions; it can never grant or refuse admission. */
  readonly onCheckPrerequisite?: ((diagnostic: CheckPrerequisiteDiagnostic) => void) | undefined;
}

/** Safe, allowlisted projection of the pinned identity (contract Ã‚Â§(i)); validated by the CLI in T060. */
export interface RealTierMetadata {
  readonly profileDigest: string;
  readonly endpointDigest: string;
  readonly endpointScheme: 'https' | 'http';
  readonly insecureHttpAcknowledged: boolean;
  readonly model: string;
  readonly imageId: string;
}

/** The refusing half: a bounded reason and no component, so nothing can be built from a gap. */
export interface RealTierUnavailable {
  readonly status: 'unavailable';
  readonly reasonCode: string;
  readonly path: string;
}

/** The six task-independent components; each must declare `provenance: 'real'`. */
export const REAL_TIER_COMPONENTS = ['statePort', 'approvalPort', 'baselineEvidence', 'replanPort', 'modelPort', 'reviewerModelPort'] as const;

export type RealTierComponent = (typeof REAL_TIER_COMPONENTS)[number];

export interface RealTierComponents {
  readonly statePort: UC03GraphPortsV02['statePort'];
  readonly approvalPort: UC03GraphPortsV02['approvalPort'];
  readonly baselineEvidence: UC03GraphPortsV02['baselineEvidence'];
  readonly replanPort: UC03GraphPortsV02['replanPort'];
  readonly modelPort: UC03GraphPortsV02['modelPort'];
  readonly reviewerModelPort: HostModelPortV02 & { readonly providerRole: 'reviewer' };
}

/** A substituted delivery is named, refused, and never reached: the row asserts this code. */
function mockSwap(candidate: Partial<RealTierComponents>): RealTierUnavailable | undefined {
  const component = REAL_TIER_COMPONENTS.find(name => (candidate[name] as { readonly provenance?: unknown } | undefined)?.provenance !== 'real');
  return component === undefined ? undefined : unavailable('mock-delivery', `$.components.${component}`);
}

/** The built half. Everything below `owners` is task-independent. */
export interface RealTierAssembly {
  readonly consequentialForTask: (taskId: string) => ConsequentialCommands | undefined;
  readonly consequentialCommands?: ConsequentialConfiguration | undefined;
  readonly runUsageCountersFor: RunUsageLimiter['countersFor'];
  readonly providerIdentity: Readonly<{ providerId: string; modelId: string }>;
  readonly status: 'assembly-ready';
  readonly profile: RealTierProfile;
  readonly metadata: RealTierMetadata;
  readonly owners: RealTierOwners;
  readonly components: RealTierComponents;
  readonly controller: DockerLifecycleController;
  readonly workspaceHost: WorkspaceHostProvider;
  readonly workspaceManager: DockerWorkspaceManager;
  readonly executor: StructuredCommandExecutor;
  /** Host-built prepared-pytest prerequisite the shared check resolver requires; effect-free until used. */
  readonly checkPrerequisite: RealTierCheckPrerequisite;
  /** The canonical reviewer ingress over the same transport; its own port is `components.reviewerModelPort`. */
  readonly reviewer: RuntimeReviewer;
  /** The four task-bound producers, unbound: full surface, real provenance, every call `TASK_UNBOUND`. */
  readonly producers: UC03HostProducers;
  readonly revision: string;
  /** The three per-task host ports, unbound until a task is seeded. */
  readonly hostPorts: RealTierHostPorts;
  /** Task-less wiring: `trustedExpectedContext()` refuses a context that names no task (Ã‚Â§1). */
  readonly config: UC03GraphConfigV02;
  /** Not G-OWNERS, not an owner delivery, not real execution: a prerequisite only. */
  readonly evidenceTier: 'controlled-prerequisite';
}

export type RealTierResolution = RealTierAssembly | RealTierUnavailable;

const unavailable = (reasonCode: string, path = '$'): RealTierUnavailable => Object.freeze({ status: 'unavailable', reasonCode, path });
const assemblyHosts = new WeakMap<RealTierAssembly, Readonly<{ trusted: TrustedDockerHost; pinned: PinnedDockerHost }>>();

export function pinnedRealTierHost(assembly: RealTierAssembly): Readonly<{ trusted: TrustedDockerHost; pinned: PinnedDockerHost }> | undefined {
  return assemblyHosts.get(assembly);
}

/** Owner-supplied producer components stripped before host delivery composition. */
const PRODUCER_COMPONENTS = ['guardedRead', 'baselineEvidence', 'hostAuthority', 'contextSource'] as const;

/** Composes T050 owner and host non-producer deliveries pinned by `revisionOf`. */
export function hostDeliveries(owner: RealTierOwners['deliveries'], components: RealTierComponents, ports: RealTierHostPorts, revisionOf: (component: string) => string): readonly OwnerDelivery[] {
  const adapters: Record<string, unknown> = { ...components, ...ports };
  const covered = new Set(owner.map(delivery => delivery.component));
  const built = UC03_PRODUCTION_COMPONENTS_V02.filter(component => !covered.has(component) && !(PRODUCER_COMPONENTS as readonly string[]).includes(component)).map(
    component =>
      ({
        component,
        id: `host-${component}`,
        contractVersion: REAL_TIER_DELIVERY_CONTRACT,
        revision: revisionOf(component),
        provenance: 'real',
        adapter: adapters[component],
      }) as OwnerDelivery,
  );
  return Object.freeze([...owner.filter(delivery => !(PRODUCER_COMPONENTS as readonly string[]).includes(delivery.component)), ...built]);
}

export { dockerProfileOf } from './real-tier-docker-profile.ts';
function metadataOf(profile: RealTierProfile): RealTierMetadata {
  return Object.freeze({
    profileDigest: `sha256:${profile.profileDigest}`,
    endpointDigest: `sha256:${profile.endpoint.endpointDigest}`,
    endpointScheme: profile.endpoint.scheme,
    insecureHttpAcknowledged: profile.endpoint.insecureHttpAcknowledged,
    model: profile.endpoint.model,
    imageId: profile.image.imageId,
  });
}

/** Builds task-independent adapters; invalid profiles return bounded unavailability. */
function build(profile: RealTierProfile, dependencies: RealTierDependencies, stateRoot: string): RealTierResolution {
  const dockerProfile = dockerProfileOf(profile);
  if ('status' in dockerProfile) return dockerProfile;
  const pinnedHost = dependencies.host === undefined ? undefined : pinnedHostOf(dependencies.host);
  if (dependencies.host !== undefined && !pinnedHost) return unavailable('docker-host-invalid', '$.host');
  const spawn = dependencies.spawn ?? structuredSpawn;
  // Controller bindings resolve lazily after manager construction.
  const wired: { manager?: DockerWorkspaceManager } = {};
  let controller: DockerLifecycleController;
  let workspaceManager: DockerWorkspaceManager;
  let executor: StructuredCommandExecutor;
  let checkPrerequisite: RealTierCheckPrerequisite;
  try {
    controller = new DockerLifecycleController({
      profile: dockerProfile,
      platform: profile.image.platform,
      spawn,
      resolveWorkspace: workspaceId => {
        const workspace = wired.manager?.getWorkspace(workspaceId);
        const revision = wired.manager?.getCanonicalRevision(workspaceId);
        return workspace === undefined || revision === undefined ? undefined : { repoVolumeId: workspace.repoVolumeId, canonicalRevisionDigest: revision };
      },
    });
    workspaceManager = new DockerWorkspaceManager({ controller });
    wired.manager = workspaceManager;
    executor = workspaceManager.createCommandExecutor(dockerProfile);
    checkPrerequisite = hostCheckPrerequisite(spawn, dockerProfile, profile.image.platform, dependencies.onCheckPrerequisite);
  } catch {
    return unavailable('docker-profile-invalid', '$.image');
  }
  // Match the host template's default delivery revision.
  const revision = dependencies.revision ?? gitHead(dependencies.repositoryRoot ?? process.cwd());
  // Configuration is already validated; construction failures must surface.
  const runLimiter = createRunUsageLimiter({
    totalModelCalls: profile.limits.totalModelCalls,
    perRunInputTokens: profile.runLimits.perRunInputTokens,
    perRunOutputTokens: profile.runLimits.perRunOutputTokens,
  });
  const liveStreaming = (dependencies.env ?? process.env)['UC03_LIVE_PREVIEWS'] === '1' && previewRoute(profile.endpoint.href, profile.endpoint.model);
  const transport = createDeepSeekTransport({
    liveStreaming,
    apiKey: profile.credential,
    endpoint: profile.endpoint.href,
    allowInsecureHttp: profile.endpoint.insecureHttpAcknowledged,
    pricing: profile.pricing,
    reviewPrompt: liveStreaming ? { ...REVIEW_PROMPT, ...STREAM_REVIEW_PROMPT } : REVIEW_PROMPT,
    runLimiter,
    ...(dependencies.fetch === undefined ? {} : { fetch: dependencies.fetch }),
  });
  const owners = createRealTierOwners({
    stateRoot,
    revision,
    workspaceManager,
    approvalProfileVersion: profile.approvalPolicy.profileVersion,
    ...(dependencies.verifyDirection === undefined ? {} : { verifyDirection: dependencies.verifyDirection }),
  });
  // The reviewer ingress is the same transport in a distinct role; the marker is required by
  // `PORT_DECLARATIONS_V02`, and provenance still derives from the branded transport alone.
  // Both ports carry an explicit trusted actor: without one every dispatch is EXECUTOR_IDENTITY_REQUIRED.
  // shortcut: one incarnation per process, generation 1 (the seeded head's epoch); raise on re-fence.
  const incarnation = `real-tier-${randomUUID()}`;
  const actorOf = (adapterIdentity: string) => ({ adapterIdentity, processIncarnation: incarnation, fencingGeneration: 1 });

  const ownerState = owners.components.statePort as { readonly readControlHead?: (taskId: string) => unknown };
  const currentDispatchAuthority = (facts: DispatchAuthorityFacts): boolean => {
    const control = ownerState.readControlHead?.(facts.taskId) as Partial<Record<'mode' | 'controlVersion' | 'epoch' | 'activeAuthorityRef' | 'activeClaimId', unknown>> | undefined;
    if (typeof control !== 'object' || control === null) return false;
    return (
      Object.is(control.mode, 'runnable') &&
      control.controlVersion === facts.attempt.postBeginControlVersion &&
      control.epoch === facts.attempt.epoch &&
      control.activeClaimId === facts.claimId &&
      equal(control.activeAuthorityRef, authorityFor(facts.context))
    );
  };
  const reviewerActor = actorOf('uc03-real-tier-reviewer');
  const reviewerModelPort = Object.assign(
    new HostModelPortV02({ transport, statePort: owners.components.statePort, executorIdentity: reviewerActor, currentExecutorIdentity: () => reviewerActor, currentDispatchAuthority }),
    { providerRole: 'reviewer' as const },
  );
  // The published revision is the owner state's own fact, keyed by the task the caller supplies, so
  // the reviewer needs no binding of its own.
  const reviewer = createRuntimeReviewer({ model: reviewerModelPort, resolveRepoDigest: async task => (await owners.components.statePort.loadTask(task.taskId))?.repositoryRevisionDigest });
  const coderActor = actorOf('uc03-real-tier-coder');
  const built: RealTierComponents = {
    ...owners.components,
    modelPort: new HostModelPortV02({ transport, statePort: owners.components.statePort, executorIdentity: coderActor, currentExecutorIdentity: () => coderActor, currentDispatchAuthority }),
    reviewerModelPort,
  };
  const merged = { ...built, ...dependencies.components };
  const refused = mockSwap(merged);
  if (refused !== undefined) return refused;

  const assembly: RealTierAssembly = Object.freeze({
    consequentialForTask: taskId => boundConsequentialCommands(assembly, taskId),
    ...(dependencies.consequentialCommands
      ? { consequentialCommands: { policy: structuredClone(dependencies.consequentialCommands.policy), onStage: dependencies.consequentialCommands.onStage } }
      : {}),
    status: 'assembly-ready',
    workspaceHost: dependencies.host ? async () => dependencies.host as TrustedDockerHost : workspaceHostProvider(dependencies.spawn, profile.workspaceLifecycle, dependencies.workspaceProvisioning),
    runUsageCountersFor: runLimiter.countersFor,
    providerIdentity: Object.freeze({
      providerId: profile.endpoint.href === GEMINI_ENDPOINT ? 'provider-gemini' : profile.endpoint.href === GROQ_ENDPOINT ? 'provider-groq' : 'provider-deepseek',
      modelId: profile.endpoint.model,
    }),
    profile,
    metadata: metadataOf(profile),
    owners,
    components: Object.freeze(merged),
    controller,
    workspaceManager,
    executor,
    checkPrerequisite,
    reviewer,
    producers: unboundProducers(),
    revision,
    hostPorts: unboundHostPorts(),
    config: UNBOUND_CONFIG,
    evidenceTier: 'controlled-prerequisite',
  });
  if (dependencies.host !== undefined && pinnedHost !== undefined) assemblyHosts.set(assembly, { trusted: dependencies.host, pinned: pinnedHost });
  return assembly;
}

/**
 * Resolves the operator profile and builds the task-independent set, or refuses with a bounded code.
 */
export function resolveRealTierAssembly(dependencies: RealTierDependencies = {}): RealTierResolution {
  const env = dependencies.env ?? process.env;
  const loaded = loadRealTierProfile(env, dependencies.repositoryRoot === undefined ? {} : { repositoryRoot: dependencies.repositoryRoot });
  if (!loaded.ok) return unavailable(loaded.reasonCode, loaded.path);
  const profile = loaded.value;
  const stateRoot = dependencies.stateRoot ?? profile.stateRoot;
  if (dependencies.stateRoot !== undefined && !stateRoot.trim()) return unavailable('state-root-invalid', '$.stateRoot');
  const resolved = build(profile, dependencies, stateRoot);
  // An empty default revision is reported where it is one: never as a built assembly with no pins.
  return resolved.status === 'assembly-ready' && resolved.revision === '' ? unavailable('delivery-revision-unresolved', '$.revision') : resolved;
}

/** CLI loader entry returning `{ host, metadata, preflight, production, console, assembly }` with zero runtime effects. */
export function createHostAssembly(dependencies: RealTierDependencies = {}):
  | {
      readonly host: UC03HostInputs;
      readonly metadata: RealTierMetadata;
      readonly preflight: () => ReturnType<typeof observeDockerReadiness>;
      readonly production: HostProduction;
      readonly console: EvaluationConsoleFactory;
      readonly assembly: RealTierAssembly;
    }
  | RealTierUnavailable {
  const resolved = resolveRealTierAssembly(dependencies);
  if (resolved.status === 'unavailable') return resolved;
  const spawn = dependencies.spawn ?? structuredSpawn;
  const { imageId } = resolved.metadata;
  const host: UC03HostInputs = Object.freeze({
    owner: hostDeliveries(resolved.owners.deliveries, resolved.components, resolved.hostPorts, () => resolved.revision),
    producers: resolved.producers,
    config: resolved.config,
    pins: { contractVersion: '', revisions: {} },
    identity: {},
  });
  return {
    host,
    metadata: resolved.metadata,
    preflight: () => observeDockerReadiness(spawn, imageId),
    production: createRealTierProductionRoute(resolved, dependencies, resolveRealTierAssembly),
    console: createRealTierConsoleFactory(resolved, dependencies, resolveRealTierAssembly),
    assembly: resolved,
  };
}

export { REAL_TIER_DELIVERY_CONTRACT } from './real-tier-owners.ts';
