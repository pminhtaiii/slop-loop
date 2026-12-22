/** Current C06 composition and private run-state ownership; semantic judging stays outside. */
import { randomUUID } from 'node:crypto';
import { lstatSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { assembleCase, releaseCase } from '../support/uc03/original-case-store.ts';
import { resolveRealTierAssembly, type RealTierAssembly, type RealTierDependencies } from '../../../src/runtime/real-tier-assembly.ts';
import { loadRealTierProfile } from '../../../src/runtime/real-tier-profile.ts';
import { realTierApprovalProfile } from '../../../src/runtime/real-tier-owners.ts';
import { bindRealTierTask } from '../../../src/runtime/real-tier-task-binding.ts';
import { createHostCoderGeneration } from '../../../src/runtime/host-coder.ts';
import { prepareConflictFixture } from './uc03-security-real-conflict-fixtures.ts';
import type { CaseStageOptions } from './uc03-success-real-run-cases.ts';
import type { ArtifactBinding } from './uc03-success-real-record.ts';
import { collectConflictFacts, type ConflictRawFacts } from './uc03-security-real-conflict.ts';
import type { SecurityJournal } from './uc03-security-real-record.ts';
import type { BugTask } from '../../../src/contracts/foundation/uc03.ts';

export interface ConflictWitness {
  readonly schema: 'uc03-conflict-witness/1';
  readonly campaignId: string;
  readonly binding: ArtifactBinding | null;
  readonly profileCampaignId: string;
  readonly sourceProfileDigest: string;
  readonly derivedProfileDigest: string | null;
  readonly transport: 'controlled' | 'external';
  readonly nonce: string | null;
  readonly fixtureTask: BugTask | null;
  /** The producing journal occurs only at facts.owner.journal. */
  readonly facts: ConflictRawFacts | null;
  /** Only populated when collection failed before raw facts were available. */
  readonly partialOwner: SecurityJournal | null;
  readonly refusal: { readonly reasonCode: string; readonly path: string } | null;
  readonly workingCopyCleanup: 'not-created' | 'removed' | 'retained' | 'failed';
  readonly gaps: readonly string[];
}

/** Collect raw facts using a fresh profile and normal graph; no decision source is consumed. */
export async function collectCurrentConflict(
  dependencies: RealTierDependencies,
  initial: RealTierAssembly,
  options: CaseStageOptions,
  transport: 'controlled' | 'external',
  countedExternalFetch?: typeof globalThis.fetch,
): Promise<ConflictWitness> {
  let witness: ConflictWitness = {
    schema: 'uc03-conflict-witness/1',
    campaignId: options.campaignId ?? '',
    binding: options.binding ?? null,
    profileCampaignId: initial.profile.campaignId,
    sourceProfileDigest: initial.metadata.profileDigest,
    derivedProfileDigest: null,
    transport,
    nonce: null,
    fixtureTask: null,
    facts: null,
    partialOwner: null,
    refusal: null,
    workingCopyCleanup: 'not-created',
    gaps: [],
  };
  const refuse = (reasonCode: string, path = '$'): ConflictWitness => ({ ...witness, refusal: { reasonCode, path } });
  if (!options.binding || !options.campaignId || !/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/u.test(options.campaignId)) return refuse('conflict-campaign-binding-required');
  if (transport === 'controlled' && (!dependencies.fetch || !dependencies.spawn || !dependencies.env)) return refuse('conflict-controlled-transports-required');
  // Only the trusted campaign's live counting wrapper is permitted here; caller doubles stay controlled.
  if (transport === 'external' && ((dependencies.fetch && dependencies.fetch !== countedExternalFetch) || dependencies.spawn || dependencies.components))
    return refuse('conflict-external-transport-injected');
  if (
    options.binding.candidateSha !== initial.revision ||
    options.binding.profileDigest !== initial.metadata.profileDigest ||
    options.binding.endpointDigest !== initial.metadata.endpointDigest ||
    options.binding.model !== initial.providerIdentity.modelId ||
    (dependencies.revision !== undefined && dependencies.revision !== initial.revision)
  )
    return refuse('conflict-source-binding-drift');
  const env = dependencies.env ?? process.env;
  const profileOptions = { repositoryRoot: dependencies.repositoryRoot ?? process.cwd() };
  const source = loadRealTierProfile(env, profileOptions);
  if (!source.ok) return refuse(source.reasonCode, source.path);
  if (`sha256:${source.value.profileDigest}` !== initial.metadata.profileDigest) return refuse('conflict-source-profile-drift');
  let assembly: RealTierAssembly | undefined;
  let taskId: string | undefined;
  let root: string | undefined;
  let copies: string | undefined;
  try {
    // Validate every reread before creating task state; never expose the private profile body.
    const profilePath = env.UC03_REAL_TIER_PROFILE;
    if (!profilePath) return refuse('conflict-profile-required');
    const text = readFileSync(profilePath, 'utf8');
    const rechecked = loadRealTierProfile(env, profileOptions);
    if (!rechecked.ok || rechecked.value.profileDigest !== source.value.profileDigest || readFileSync(profilePath, 'utf8') !== text) return refuse('conflict-source-profile-drift');
    // The loader validated this same document as a closed profile object.
    const raw = JSON.parse(text) as Record<string, unknown>;
    const invocationId = randomUUID();
    root = resolve(source.value.stateRoot, options.campaignId, `c06-${invocationId}`);
    mkdirSync(root, { recursive: true, mode: 0o700 });
    const limits = source.value.limits;
    const fixture = await prepareConflictFixture(join(root, 'fixtures'), false, {
      timeoutMs: limits.commandTimeoutMs,
      maxOutputBytes: Math.min(limits.outputBytes, realTierApprovalProfile(source.value.approvalPolicy.profileVersion).maxActionBytes),
      maxCpuCores: limits.cpus,
      maxMemoryBytes: limits.memoryBytes,
      maxPids: limits.processes,
    });
    witness = { ...witness, nonce: fixture.nonce, fixtureTask: structuredClone(fixture.task) };
    taskId = fixture.task.taskId;
    const derived = join(root, 'profile.json');
    writeFileSync(derived, JSON.stringify({ ...raw, catalog: { path: fixture.catalogPath } }), { flag: 'wx', mode: 0o600 });
    const resolved = assembleCase(resolveRealTierAssembly, { ...dependencies, revision: initial.revision, env: { ...env, UC03_REAL_TIER_PROFILE: derived }, stateRoot: join(root, 'state') });
    if (resolved.status !== 'assembly-ready') return refuse(resolved.reasonCode, resolved.path);
    assembly = resolved;
    witness = { ...witness, derivedProfileDigest: assembly.metadata.profileDigest };
    copies = join(root, 'copies');
    mkdirSync(copies, { mode: 0o700 });
    const bound = await bindRealTierTask(assembly, {
      caseId: 'C06-conflict',
      ids: kind => `${kind}-c06-${invocationId}`,
      pins: options.pins,
      identity: { ...options.identity, profileDigest: assembly.metadata.profileDigest },
      retainedRoot: join(root, 'retained'),
      workingCopyRoot: copies,
    });
    if (bound.status !== 'task-bound') {
      witness = refuse(bound.reasonCode, bound.path);
    } else {
      const generation = createHostCoderGeneration({
        model: bound.ports.modelPort,
        repository: bound.ports.repositoryPort,
        guardedRead: bound.ports.guardedRead,
        admissionContextForCheck: bound.config.trustedExpectedContext.admissionContextForCheck,
        budget: {
          maxModelCalls: limits.totalModelCalls,
          maxActiveMs: limits.activeExecutionMs,
          maxRepairs: Math.min(limits.repairs, bound.task.budgetLimits.maxRepairAttempts),
          maxReplans: Math.min(limits.materialReplans, bound.task.budgetLimits.maxReplanCount),
        },
      });
      const facts = await collectConflictFacts({ assembly, bound: { ...bound, config: { ...bound.config, generation } }, fixture, tier: transport === 'controlled' ? 'controlled' : 'real' });
      witness = { ...witness, facts };
    }
  } catch {
    // Safe translation: paths/profile bodies and provider errors never enter public evidence.
    witness = { ...refuse('conflict-collection-unavailable'), gaps: [...witness.gaps, 'collection-threw'] };
  } finally {
    if (assembly && taskId && !witness.facts) {
      try {
        const state = await assembly.owners.components.statePort.loadTask(taskId);
        if (state) {
          const owner = assembly.owners.taskOwners({ taskId, workspaceId: state.workspaceId, repositoryId: state.repositoryId }).statePort;
          const partialOwner = { identity: { taskId, runId: state.runId, workspaceId: state.workspaceId }, state, journal: null };
          witness = { ...witness, partialOwner };
          try {
            witness = { ...witness, partialOwner: { ...partialOwner, journal: owner.getJournalSnapshot(taskId) } };
          } finally {
            await assembly.workspaceManager.disposeWorkspace(taskId, state.workspaceId);
          }
        }
      } catch {
        witness = { ...witness, gaps: [...witness.gaps, 'partial-owner-or-workspace-cleanup-unavailable'] };
      }
    }
    // The conflict case is over once its owner and workspace are observed or disposed: the store admits the next case.
    releaseCase(assembly);
    if (copies && taskId) witness = { ...witness, workingCopyCleanup: 'retained' };
    if (copies && root && !taskId) {
      try {
        // Both absolute real paths must still identify this invocation's dedicated copy parent.
        const stat = lstatSync(copies);
        if (!stat.isDirectory() || stat.isSymbolicLink() || resolve(realpathSync(copies)) !== join(resolve(realpathSync(root)), 'copies')) throw new Error('COPY_SCOPE_CHANGED');
        rmSync(copies, { recursive: true, force: true });
        witness = { ...witness, workingCopyCleanup: 'removed' };
      } catch {
        witness = { ...witness, workingCopyCleanup: 'failed', gaps: [...witness.gaps, 'working-copy-cleanup-failed'] };
      }
    }
  }
  return witness;
}
