/** Fixed held observation of original bytes: no ordinary scope, activation, fill or caller-selected command. */
import { randomUUID } from 'node:crypto';
import { realpath } from 'node:fs/promises';
import { computeCanonicalSha256 } from '../contracts/foundation/uc03.ts';
import type { WorkspaceRecipientHandle, WorkspaceAuthorityBinding, WorkspaceRecoveryObservationHandle } from '../persistence/adapters/workspace-operation-authority.ts';
import { StatePortStore } from '../persistence/adapters/state-port-v02-storage.ts';
import { anchorRunSpec, createArguments, inspectMatchesIntent, snapshotDockerProfile } from './docker-controller-argv.ts';
import { LIFECYCLE_PROTOCOL, prepareLifecycleClosure, commitLifecycleClosure, lifecycleSettled, openLifecycleJournal, sealLifecycleJournal } from './docker-lifecycle-records.ts';
import { measureRepositoryVolume } from './docker-repository-measurement.ts';
import { callPinnedHost, spawnSucceeded, spawnSettled } from './docker-spawn.ts';
import { pinnedHostOf, type PinnedDockerHost, type WorkspaceLifecycleRefusal } from './docker-workspace-host.ts';
import type {
  CanonicalRepositorySnapshot,
  CreateLifecycleOptions,
  DockerProfile,
  LifecycleJournal,
  LifecycleContainerEntry,
  StructuredSpawnOptions,
  StructuredSpawnResult,
} from './docker-workspace-types.ts';
const OP = Object.freeze({ timeoutMs: 30_000, maxOutputBytes: 64 * 1024 });
interface Permit {
  host: PinnedDockerHost;
  args: readonly string[];
  open: boolean;
  verify: () => Promise<boolean>;
}
const permits = new WeakMap<object, Permit>();
/** Internal exact-command transport check; no public constructor grants a permit. */
export function recoveryCallCurrent(scope: unknown, host: PinnedDockerHost, args: readonly string[]): boolean {
  const permit = typeof scope === 'object' && scope !== null ? permits.get(scope) : undefined;
  return !!permit?.open && permit.host === host && JSON.stringify(permit.args) === JSON.stringify(args);
}
export async function recoveryCallAllowed(scope: unknown, host: PinnedDockerHost, args: readonly string[]): Promise<boolean> {
  if (!recoveryCallCurrent(scope, host, args)) return false;
  const permit = permits.get(scope as object);
  return !!permit && (await permit.verify()) && recoveryCallCurrent(scope, host, args);
}
/** Returns measured facts only after exact helper closure and A observation terminal settlement. */
export async function observeHeldDockerWorkspace(
  options: CreateLifecycleOptions & { readonly observation: WorkspaceRecoveryObservationHandle },
): Promise<Readonly<{ status: 'observed'; snapshot: CanonicalRepositorySnapshot; evidenceDigest: string }> | WorkspaceLifecycleRefusal> {
  const host = pinnedHostOf(options?.host);
  const profile = snapshotDockerProfile(options?.profile);
  if (!host || !profile) return { status: 'refused' as const, reason: 'observation-input-unavailable' };
  const { store, recipient, observation } = options;
  const binding = structuredClone(options.binding);
  const { inspectWorkspaceEffectRecipient, readWorkspaceRecoveryObservation, endWorkspaceRecoveryObservation } = await import('../persistence/adapters/workspace-operation-authority.ts');
  const selected = await realpath(store.baseDir);
  if (host.store !== null && host.store !== selected) return { status: 'refused' as const, reason: 'foreign-store' };
  const verify = async (): Promise<boolean> => {
    const identity = await inspectWorkspaceEffectRecipient(recipient, store, binding);
    const observed = await readWorkspaceRecoveryObservation(observation);
    const image = { label: profile.profileId, imageId: profile.imageDigest, base: profile.image, platform: binding.platform, user: profile.user };
    return (
      identity.status === 'observed' &&
      identity.identity.origin === 'eligible-successor' &&
      identity.identity.mode === 'attached-held' &&
      identity.identity.profileDigest === binding.profile &&
      computeCanonicalSha256(identity.identity.image) === binding.image &&
      computeCanonicalSha256(image) === binding.image &&
      observed.status === 'observed' &&
      computeCanonicalSha256(observed.binding) === computeCanonicalSha256(binding) &&
      observed.operation.kind === 'recovery-observation' &&
      computeCanonicalSha256([...observed.operation.resources].sort()) === computeCanonicalSha256(Object.values(binding.resources).sort()) &&
      binding.daemon.endpoint === host.endpoint &&
      binding.daemon.identity === host.daemonIdentity &&
      (await host.verify()) === null
    );
  };
  if (!(await verify())) return { status: 'refused' as const, reason: 'observation-authority-unavailable' };
  const resources = binding.resources;
  const repo = resources['repoVolumeId'];
  const scratch = resources['scratchVolumeId'];
  if (Object.keys(resources).length !== 2 || !repo || !scratch) return { status: 'refused' as const, reason: 'observation-resources-invalid' };
  const volumes = { repo, scratch };
  const { endpoint, daemonIdentity: daemon, namespace, tier, lifetime } = host;
  const bound = computeCanonicalSha256({ protocol: LIFECYCLE_PROTOCOL, store: selected, binding, host: { endpoint, daemon, namespace, tier, lifetime } });
  const storage = new StatePortStore(store, binding.taskId);
  const path = storage.statePath(binding.taskId, 'docker-lifecycle.json');
  const read = async () => {
    const raw = await storage.readText(path);
    return raw === null ? null : openLifecycleJournal(raw, bound, tier);
  };
  let journal = await read();
  if (!journal || !lifecycleSettled(journal, volumes)) return { status: 'refused' as const, reason: 'observation-journal-unsettled' };
  const call = async (args: readonly string[], limits: StructuredSpawnOptions = OP) => {
    const token = Object.freeze({});
    const permit = { host, args: Object.freeze([...args]), open: true, verify };
    permits.set(token, permit);
    try {
      return await callPinnedHost(host, permit.args, limits, token);
    } finally {
      permit.open = false;
    }
  };
  const anchorName = journal.anchor;
  const anchor = anchorName === null ? undefined : journal.containers[anchorName];
  if (anchorName === null || !anchor?.id) return { status: 'refused', reason: 'observation-anchor-invalid' };
  const anchorId = anchor.id;
  const anchorValid = async () => {
    const inspected = await call(['container', 'inspect', anchorId]);
    return (
      spawnSucceeded(inspected) &&
      inspectMatchesIntent(inspected.stdout, {
        id: anchorId,
        name: anchorName,
        imageDigest: profile.imageDigest,
        mounts: anchorRunSpec(profile, volumes.repo, volumes.scratch).mounts,
        labels: [`uc03.lifecycle=${bound.slice(7, 39)}`, `uc03.operation=${anchor.operationId}`, 'uc03.role=anchor'],
        status: 'created',
        neverStarted: true,
      })
    );
  };
  if (!(await anchorValid())) return { status: 'refused' as const, reason: 'observation-anchor-invalid' };
  const mutate = async (change: (value: LifecycleJournal) => void) =>
    storage.locked(binding.taskId, async () => {
      const current = await read();
      if (!current || computeCanonicalSha256(current) !== computeCanonicalSha256(journal)) throw new Error('OBSERVATION_JOURNAL_DRIFT');
      change(current);
      await storage.writeJson(path, sealLifecycleJournal(bound, tier, current));
      journal = current;
    });
  try {
    const snapshot = await measureRepositoryVolume(
      volumes.repo,
      profile,
      async (_command, args, limits) => {
        if (args.length !== 3 || args[0] !== 'volume' || args[1] !== 'inspect' || args[2] !== volumes.repo) throw new Error('OBSERVATION_INSPECT_ONLY');
        const result = await call(args, limits);
        if (!result) throw new Error('OBSERVATION_INSPECT_UNKNOWN');
        return result;
      },
      async (spec, limits) => {
        const name = `${namespace}-helper-${randomUUID()}`;
        const labels = [`uc03.lifecycle=${bound.slice(7, 39)}`, `uc03.operation=${observation.operationId}`, 'uc03.role=helper'];
        const args = createArguments({ ...spec, name }, binding.platform, profile.imageDigest, labels);
        await mutate(j => {
          j.containers[name] = { kind: 'helper', operationId: observation.operationId, intent: computeCanonicalSha256(args), id: null, state: 'create-intent', exitCode: null };
        });
        const created = await call(args);
        const id = spawnSucceeded(created) ? created.stdout.replace(/\n$/u, '') : '';
        if (!/^[a-f0-9]{64}$/u.test(id)) throw new Error('OBSERVATION_CREATE_UNKNOWN');
        const inspected = await call(['container', 'inspect', id]);
        if (!spawnSucceeded(inspected) || !inspectMatchesIntent(inspected.stdout, { id, name, imageDigest: profile.imageDigest, mounts: spec.mounts, labels, status: 'created', neverStarted: true }))
          throw new Error('OBSERVATION_INSPECT_UNKNOWN');
        await mutate(j => {
          j.containers[name] = { ...requireContainer(j, name), id, state: 'start-intent' };
        });
        // The fixed runner receives a private exact-command permit for each transport step.
        const start = await call(['container', 'start', '--attach', id], limits);
        const wait = spawnSettled(start) ? await call(['container', 'wait', id]) : null;
        const code = spawnSucceeded(wait) && /^[0-9]{1,3}\s*$/u.test(wait.stdout) ? Number(wait.stdout.trim()) : null;
        if (!spawnSettled(start) || start.exitCode !== code || code === null || code > 255) throw new Error('OBSERVATION_START_UNKNOWN');
        await mutate(j => {
          j.containers[name] = { ...requireContainer(j, name), state: 'remove-intent', exitCode: code };
        });
        const removed = await call(['container', 'rm', '--force', id]);
        const absent = await call(['container', 'inspect', id]);
        if (
          !spawnSucceeded(removed) ||
          removed.stdout.trim() !== id ||
          !spawnSettled(absent) ||
          absent.exitCode === 0 ||
          !new RegExp(`^Error(?: response from daemon)?: No such (?:object|container): ${id}$`, 'u').test(absent.stderr.trim())
        )
          throw new Error('OBSERVATION_REMOVE_UNKNOWN');
        await mutate(j => {
          j.containers[name] = { ...requireContainer(j, name), state: 'removed' };
        });
        return { ...start, exitCode: code };
      },
    );
    if (!(await verify()) || !(await anchorValid())) throw new Error('OBSERVATION_CONTINUITY_UNKNOWN');
    const prepared = prepareLifecycleClosure(journal, bound, observation.operationId);
    if (!prepared || !lifecycleSettled(prepared.after, volumes)) throw new Error('OBSERVATION_CLOSURE_UNKNOWN');
    const { evidenceDigest } = prepared;
    const ended = await endWorkspaceRecoveryObservation(observation, { status: 'succeeded', evidenceDigest });
    if (ended.status !== 'committed' && ended.status !== 'replayed') throw new Error('OBSERVATION_END_UNKNOWN');
    await commitLifecycleClosure(
      storage,
      binding.taskId,
      async () => {
        const current = await read();
        if (!current) throw new Error('OBSERVATION_JOURNAL_UNAVAILABLE');
        return current;
      },
      prepared,
      bound,
      tier,
    );
    return { status: 'observed', snapshot, evidenceDigest };
  } catch {
    return { status: 'refused', reason: 'observation-remains-held' }; /* Unknown effects never clear A pending. */
  }
}

/** Capture caller facts before awaits, then authenticate A's immutable full image and provenance. */
export async function prepareDockerLifecycle(options: CreateLifecycleOptions): Promise<
  | WorkspaceLifecycleRefusal
  | {
      host: PinnedDockerHost;
      store: CreateLifecycleOptions['store'];
      binding: WorkspaceAuthorityBinding;
      recipient: WorkspaceRecipientHandle;
      bound: string;
      profile: DockerProfile;
      origin: 'initial' | 'eligible-successor' | 'state-only-successor';
    }
> {
  const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
  const host = pinnedHostOf(options?.host);
  if (!host) return { status: 'refused' as const, reason: 'unauthentic-host' };
  const { store, recipient } = options;
  const profile = snapshotDockerProfile(options.profile);
  if (!profile) return { status: 'refused' as const, reason: 'invalid-launch-profile' };
  const binding = structuredClone(options.binding);
  if (!isRecord(binding) || !isRecord(binding.daemon) || binding.daemon.endpoint !== host.endpoint || binding.daemon.identity !== host.daemonIdentity)
    return { status: 'refused' as const, reason: 'daemon-binding-mismatch' };
  if (!isRecord(recipient) || recipient.taskId !== binding.taskId) return { status: 'refused' as const, reason: 'foreign-recipient' };
  const { inspectWorkspaceEffectRecipient, readWorkspaceAuthority } = await import('../persistence/adapters/workspace-operation-authority.ts');
  const selectedRecipient = await inspectWorkspaceEffectRecipient(recipient, store, binding);
  if (selectedRecipient.status !== 'observed') return { status: 'refused' as const, reason: 'recipient-identity-unavailable' };
  const { identity } = selectedRecipient;
  const image = { label: profile.profileId, imageId: profile.imageDigest, base: profile.image, platform: binding.platform, user: profile.user };
  if (
    identity.origin === 'state-only-successor' ||
    (identity.mode !== 'active' && !(identity.origin === 'eligible-successor' && identity.mode === 'attached-held')) ||
    identity.profileDigest !== binding.profile ||
    computeCanonicalSha256(identity.image) !== binding.image ||
    computeCanonicalSha256(image) !== binding.image
  )
    return { status: 'refused' as const, reason: 'launch-identity-mismatch' };
  const view = await readWorkspaceAuthority(store, binding);
  if (view.status !== 'observed') return { status: 'refused' as const, reason: `authority-${view.reason}` };
  if (view.view.generation !== recipient.generation) return { status: 'refused' as const, reason: 'stale-recipient' };
  const { repoVolumeId: repo, scratchVolumeId: scratch, ...rest } = binding.resources as Readonly<Record<string, string>>;
  if (!repo || !scratch || Object.keys(rest).length) return { status: 'refused' as const, reason: 'resources-unsupported' };
  const selected = await realpath(store.baseDir);
  if (host.store !== null && host.store !== selected) return { status: 'refused' as const, reason: 'foreign-store' };
  const { endpoint, daemonIdentity: daemon, namespace, tier, lifetime } = host;
  const bound = computeCanonicalSha256({ protocol: LIFECYCLE_PROTOCOL, store: selected, binding, host: { endpoint, daemon, namespace, tier, lifetime } });
  return { host, store, binding, recipient, bound, profile, origin: identity.origin };
}

/** Exact original never-started anchor; no reconstruction or substitute primitive is accepted. */
export async function originalDockerAnchorMatches(
  journal: LifecycleJournal,
  profile: DockerProfile,
  volumes: Readonly<{ repo: string; scratch: string }>,
  bound: string,
  inspect: (id: string) => Promise<StructuredSpawnResult | null>,
): Promise<boolean> {
  if (journal.anchor === null) return false;
  const entry = journal.containers[journal.anchor];
  if (entry?.kind !== 'anchor' || entry.state !== 'created' || entry.id === null) return false;
  const result = await inspect(entry.id);
  return (
    spawnSucceeded(result) &&
    inspectMatchesIntent(result.stdout, {
      id: entry.id,
      name: journal.anchor,
      imageDigest: profile.imageDigest,
      mounts: anchorRunSpec(profile, volumes.repo, volumes.scratch).mounts,
      labels: [`uc03.lifecycle=${bound.slice(7, 39)}`, `uc03.operation=${entry.operationId}`, 'uc03.role=anchor'],
      status: 'created',
      neverStarted: true,
    })
  );
}

function requireContainer(j: LifecycleJournal, name: string): LifecycleContainerEntry {
  const entry = j.containers[name];
  if (!entry) throw new Error('OBSERVATION_JOURNAL_CORRUPT');
  return entry;
}

/** Only the genuine initial bootstrap may resume a confirmed allocation with no prior anchor. */
export async function verifyDockerLifecycleAnchor(
  journal: LifecycleJournal,
  profile: DockerProfile,
  volumes: Readonly<{ repo: string; scratch: string }>,
  bound: string,
  initialBootstrap: boolean,
  inspect: (id: string) => Promise<StructuredSpawnResult | null>,
): Promise<void> {
  const allocated = journal.volumes[volumes.repo]?.state === 'created' || journal.volumes[volumes.scratch]?.state === 'created';
  if (journal.anchor === null) {
    if (allocated && !(initialBootstrap && !Object.values(journal.containers).some(c => c.kind === 'anchor'))) throw new Error('ANCHOR_MISSING: allocated original volumes have no journalled anchor');
    return;
  }
  if (!(await originalDockerAnchorMatches(journal, profile, volumes, bound, inspect))) throw new Error('ANCHOR_INVALID: the original-volume anchor is missing, replaced or was started');
}
