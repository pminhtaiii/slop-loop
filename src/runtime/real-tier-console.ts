import { unallocatedCopyCleanup, observeWorkspaceCleanup, recordWorkspaceCleanup } from './real-tier-workspace-cleanup.ts';
/** Real-tier console factory behind `evaluate serve --host <host.json>` (Feature 007 T017, #267). */
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdtempSync, readFileSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { originalWorkspaceProvisioning } from '../foundation/docker-workspace-provisioning.ts';

import { validateBugTask, type BugTask } from '../contracts/foundation/uc03.ts';
import { observeDockerReadiness } from '../foundation/docker-readiness.ts';
import { structuredSpawn } from '../foundation/docker-spawn.ts';
import { sha256Text } from '../uc01/contracts.ts';
import { UC03_PRODUCTION_COMPONENTS_V02 } from '../uc03/graph-types-v02.ts';
import { MAX_TASK_REPLANS } from '../uc03/replan-accounting.ts';
import type { EvaluationConsoleAssembly, EvaluationConsoleFactory } from './evaluation-console-host.ts';
import { createRealTierReportEvidenceHost } from './evaluation-graph-report.ts';
import type { EvaluationCaseBinding, UC03EvaluationGraphRoute } from './evaluation-graph.ts';
import type { CatalogEntry } from './evaluation-profile.ts';
import type { RealTierAssembly, RealTierDependencies, RealTierResolution } from './real-tier-assembly.ts';
import { PINS, resolvePinnedGrader, type GraderCapability } from './real-tier-case-grade.ts';
import { admitRealTierConsole } from './real-tier-console-admission.ts';
import { createCustomConsoleRoute, type CustomConsoleTemplate, type PendingCustomTask } from './real-tier-console-custom.ts';
import { resolveRealConsoleClarificationEnd, resolveRealConsoleClarificationResume, resolveRealConsoleDirection } from './real-tier-console-direction.ts';
import { createRealConsoleApproval, createRealConsoleControl, type RealConsoleSession } from './real-tier-console-control.ts';
import { createRealTierGraderCapability } from './real-tier-grader.ts';
import { REAL_TIER_DELIVERY_CONTRACT } from './real-tier-owners.ts';
import { expectedBindingsOf, matchesDigests } from './real-tier-production-lifecycle.ts';
import type { RealTierEnvironment } from './real-tier-profile.ts';
import { attachRealTierTask, bindRealTierTask } from './real-tier-task-binding.ts';
import type { UC03HostInputs } from './uc03-host-bootstrap.ts';

export const REAL_CONSOLE_TOKEN_ENV = 'UC03_REAL_CONSOLE_TOKEN';

const TOKEN_PATTERN = /^[\x21-\x7e]{16,512}$/u;
const IDENTIFIER = /^[A-Za-z0-9._:/@-]{1,256}$/u;

function resolveOperatorToken(env: RealTierEnvironment): Readonly<{ token: string; fromEnv: boolean }> {
  const supplied = Object.hasOwn(env, REAL_CONSOLE_TOKEN_ENV) ? env[REAL_CONSOLE_TOKEN_ENV] : undefined;
  if (supplied !== undefined) {
    if (typeof supplied !== 'string' || !TOKEN_PATTERN.test(supplied)) throw new Error('INVALID_OPERATOR_TOKEN');
    return { token: supplied, fromEnv: true };
  }
  return { token: randomBytes(24).toString('hex'), fromEnv: false };
}

function readFixtureTask(entry: CatalogEntry): BugTask {
  const stat = statSync(entry.fixturePath, { throwIfNoEntry: false });
  if (stat === undefined || !stat.isFile()) throw new Error('MISSING_FIXTURE');
  const raw = readFileSync(entry.fixturePath, 'utf8');
  if (sha256Text(raw) !== entry.fixtureDigest) throw new Error('FIXTURE_DIGEST_MISMATCH');
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw) as unknown;
  } catch {
    throw new Error('INVALID_FIXTURE');
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) throw new Error('INVALID_FIXTURE');
  const validated = validateBugTask((parsed as Readonly<Record<string, unknown>>)['task']);
  if (!validated.ok) throw new Error('INVALID_FIXTURE_TASK');
  const task = validated.value;
  if (task.initialRevisionDigest.replace(/^sha256:/u, '') !== entry.initialRepositoryDigest) throw new Error('FIXTURE_REVISION_MISMATCH');
  if (task.budgetLimits.maxReplanCount !== MAX_TASK_REPLANS) throw new Error('UNSUPPORTED_REPLAN_BUDGET');
  if (!IDENTIFIER.test(task.repositoryId)) throw new Error('INVALID_REPOSITORY_ID');
  return Object.freeze(task);
}

function checkGraderReady(assembly: RealTierAssembly, caseId: string, cap: GraderCapability, customCap: boolean): string | undefined {
  if (PINS[caseId] === undefined) return 'UNPINNED_CASE';
  const grader = resolvePinnedGrader(assembly, caseId, cap);
  if (grader.status !== 'ready') return grader.reasonCode;
  if (!grader.hasCriterion || (!customCap && PINS[caseId] === 'repair-success' && !grader.hasValidPayload)) return 'GRADER_UNAVAILABLE';
  return undefined;
}

function freshMatchesInitial(fresh: RealTierAssembly, initial: RealTierAssembly, expected: ReturnType<typeof expectedBindingsOf>, pins: UC03HostInputs['pins']): boolean {
  const bindings = expectedBindingsOf(fresh);
  if (!matchesDigests(bindings, expected) || bindings.model !== expected.model) return false;
  if (fresh.revision !== initial.revision || UC03_PRODUCTION_COMPONENTS_V02.some(c => pins.revisions[c] !== fresh.revision)) return false;
  return fresh.metadata.imageId === initial.metadata.imageId && fresh.metadata.endpointDigest === initial.metadata.endpointDigest && fresh.profile.catalog.path === initial.profile.catalog.path;
}

/** Builds the `EvaluationConsoleFactory` attached to `createHostAssembly()` (`real-tier-assembly.ts`). */
export function createRealTierConsoleFactory(
  initialAssembly: RealTierAssembly,
  dependencies: RealTierDependencies,
  resolveAssembly: (deps: RealTierDependencies) => RealTierResolution,
): EvaluationConsoleFactory {
  const spawn = dependencies.spawn ?? structuredSpawn;
  const baseStateRoot = dependencies.stateRoot ?? initialAssembly.profile.stateRoot;
  const expected = expectedBindingsOf(initialAssembly);
  const capOpt = dependencies.graderCapability === undefined ? {} : { graderCapability: dependencies.graderCapability };
  const customCap = dependencies.graderCapability !== undefined;
  const allowRevise = dependencies.verifyDirection !== undefined;
  const pins: UC03HostInputs['pins'] = {
    contractVersion: REAL_TIER_DELIVERY_CONTRACT,
    revisions: Object.fromEntries(UC03_PRODUCTION_COMPONENTS_V02.map(c => [c, initialAssembly.revision])),
  };

  return ({ readiness, configuration }): EvaluationConsoleAssembly => {
    if (readiness.status !== 'ready') throw new Error('REAL_CONSOLE_READINESS_REQUIRED');
    const { token, fromEnv } = resolveOperatorToken(dependencies.env ?? process.env);
    const admitted = admitRealTierConsole({ profile: initialAssembly.profile, configuration });
    if (!admitted.ok) throw new Error(admitted.reasonCode);

    const startupCap = dependencies.graderCapability ?? createRealTierGraderCapability({ spawn });
    const tasksByCaseId = new Map<string, BugTask>();
    const catalogTaskIds = new Set<string>();
    const templatesByRepo = new Map<string, CustomConsoleTemplate>();
    const repositoryIds: string[] = [];
    for (const entry of admitted.value.catalog) {
      const task = readFixtureTask(entry);
      tasksByCaseId.set(entry.caseId, task);
      catalogTaskIds.add(task.taskId);
      if (!templatesByRepo.has(task.repositoryId)) templatesByRepo.set(task.repositoryId, { entry, task });
      if (!repositoryIds.includes(task.repositoryId)) repositoryIds.push(task.repositoryId);
      if (PINS[entry.caseId] !== undefined) {
        const err = checkGraderReady(initialAssembly, entry.caseId, startupCap, customCap);
        if (err !== undefined) throw new Error(err);
      }
    }

    const { profile, catalog } = admitted.value;
    const coderBudget = {
      maxModelCalls: profile.limits.totalModelCalls,
      maxActiveMs: profile.limits.activeExecutionMs,
      maxRepairs: profile.limits.repairs,
      maxReplans: profile.limits.materialReplans,
    };
    const sessions = new Map<string, RealConsoleSession>();
    const pendingCustomTasks = new Map<string, PendingCustomTask>();
    const runNonce = randomUUID().slice(0, 12);
    let caseSeq = 0;
    let originalCaseClaimed = false;
    let printedToken = false;

    const control = createRealConsoleControl(sessions, allowRevise);
    const approval = createRealConsoleApproval(sessions);

    const markSessionTerminal = (experimentId: string): void => {
      pendingCustomTasks.delete(experimentId);
      const session = sessions.get(experimentId);
      if (session) session.terminal = true;
    };

    const releaseSession = async (experimentId: string): Promise<void> => {
      markSessionTerminal(experimentId);
      const session = sessions.get(experimentId);
      if (session) {
        session.cleanupCopy();
        await session.cleanupVolumes(false);
      }
    };

    const bindConsoleCase = async (input: {
      readonly experimentId: string;
      readonly entry: CatalogEntry;
      readonly requirePinnedGrader: boolean;
      readonly customTask?: BugTask | undefined;
      readonly restoring?: boolean;
    }): Promise<EvaluationCaseBinding> => {
      const { experimentId, entry, requirePinnedGrader, customTask, restoring } = input;
      if (restoring && (!dependencies.workspaceProvisioning || !customTask || sessions.has(experimentId))) return { ok: false, reasonCode: 'RECOVERY_UNAVAILABLE' };
      for (const [expId, prior] of sessions) {
        if (expId !== experimentId && prior.terminal) {
          prior.cleanupCopy();
          await prior.cleanupVolumes(true);
        }
      }
      if (requirePinnedGrader && PINS[entry.caseId] === undefined) return { ok: false, reasonCode: 'UNPINNED_CASE' };

      const docker = await observeDockerReadiness(spawn, initialAssembly.metadata.imageId);
      if (!docker.ok) return { ok: false, reasonCode: docker.reasonCode };

      const tag = customTask ? `custom-${entry.caseId}` : entry.caseId;
      let stateRoot = join(baseStateRoot, `console-${runNonce}-${++caseSeq}-${tag}`);
      if (dependencies.workspaceProvisioning !== undefined) {
        if (originalCaseClaimed) return { ok: false, reasonCode: 'WORKSPACE_ORIGINAL_CASE_HELD' };
        const original = (await originalWorkspaceProvisioning(dependencies.workspaceProvisioning))?.store ?? null;
        if (original === null || resolve(initialAssembly.owners.store.baseDir) !== resolve(original)) return { ok: false, reasonCode: 'WORKSPACE_ORIGINAL_STORE_REQUIRED' };
        originalCaseClaimed = true;
        stateRoot = dirname(original);
      }
      const fresh = resolveAssembly({ ...dependencies, stateRoot });
      if (fresh.status !== 'assembly-ready') return { ok: false, reasonCode: fresh.reasonCode };
      if (!freshMatchesInitial(fresh, initialAssembly, expected, pins)) return { ok: false, reasonCode: 'HOST_BINDING_DRIFT' };
      const freshAdmitted = admitRealTierConsole({ profile: fresh.profile, configuration });
      if (!freshAdmitted.ok) return { ok: false, reasonCode: freshAdmitted.reasonCode };
      const freshEntry = freshAdmitted.value.catalog.find(c => c.caseId === entry.caseId);
      if (!freshEntry || freshEntry.caseDigest !== entry.caseDigest || freshEntry.fixtureDigest !== entry.fixtureDigest || freshEntry.grader.digest !== entry.grader.digest) {
        return { ok: false, reasonCode: 'HOST_BINDING_DRIFT' };
      }

      if (requirePinnedGrader) {
        const cap = dependencies.graderCapability ?? createRealTierGraderCapability({ spawn });
        const graderErr = checkGraderReady(fresh, entry.caseId, cap, customCap);
        if (graderErr !== undefined) return { ok: false, reasonCode: graderErr };
      }

      const workingCopyRoot = restoring ? undefined : mkdtempSync(join(tmpdir(), 'uc03-real-console-copy-'));
      const cleanupUnallocated = workingCopyRoot ? unallocatedCopyCleanup(workingCopyRoot) : undefined;
      let keepCopy = false;
      let boundIds: { readonly taskId: string; readonly workspaceId: string } | undefined;
      try {
        const bound = await (restoring ? attachRealTierTask : bindRealTierTask)(fresh, {
          caseId: entry.caseId,
          // Catalog restarts must still detect retained originals. Only new exploratory submissions get fresh IDs.
          ids: customTask ? (kind, caseId) => `${kind}-${caseId}-${runNonce}-${caseSeq}` : undefined,
          expectedEntry: { caseDigest: entry.caseDigest, fixtureDigest: entry.fixtureDigest },
          pins,
          identity: configuration.identity,
          ...(workingCopyRoot ? { workingCopyRoot } : {}),
          retainedRoot: fresh.profile.artifacts.retainRoot,
          ...(customTask === undefined ? {} : { customTask }),
        });
        if (bound.status !== 'task-bound') {
          if (bound.cleanup) await recordWorkspaceCleanup(fresh.owners.store, bound.cleanup);
          return { ok: false, reasonCode: bound.reasonCode };
        }
        boundIds = bound.ids;

        const owners = fresh.owners.taskOwners({ taskId: bound.ids.taskId, workspaceId: bound.ids.workspaceId, repositoryId: bound.task.repositoryId });
        let dispositionRecorded = false;
        let releaseAttempted = false;
        let inFlightRelease: Promise<void> | undefined;
        const cleanupVolumes = (forceRetry = false): Promise<void> => {
          if (dispositionRecorded) return Promise.resolve();
          if (inFlightRelease) return inFlightRelease;
          if (!forceRetry && releaseAttempted) return Promise.resolve();
          releaseAttempted = true;
          inFlightRelease = observeWorkspaceCleanup(fresh.workspaceManager, bound.ids.taskId, bound.ids.workspaceId)
            .then(async result => {
              session.workspaceDisposition = result;
              const recorded = await recordWorkspaceCleanup(fresh.owners.store, result);
              dispositionRecorded = result.disposition !== 'failed' && recorded;
            })
            .finally(() => {
              inFlightRelease = undefined;
            });
          return inFlightRelease;
        };
        const session: RealConsoleSession = {
          task: bound.task,
          statePort: bound.ports.statePort,
          approvalService: owners.approvalService,
          approvalConsole: owners.console,
          directionsByRef: new Map(),
          directionsIssued: 0,
          lastControlVersion: 0,
          terminal: false,
          cleanupCopy: () => {
            /* The admitted W1 copy and mapping remain evidence. */
          },
          cleanupVolumes,
        };
        sessions.set(experimentId, session);
        keepCopy = true;

        if (!requirePinnedGrader) return { ok: true, task: bound.task, ports: bound.ports, config: bound.config };

        const workflowEvidence = createRealTierReportEvidenceHost({ assembly: fresh, caseId: entry.caseId, task: bound.task, repositoryRoot: bound.repositoryRoot, spawn, ...capOpt });
        return { ok: true, task: bound.task, ports: bound.ports, config: bound.config, workflowEvidence };
      } finally {
        if (!keepCopy) {
          cleanupUnallocated?.();
          // A failed binding may already have durable owner or workspace effects; preserve its copy.
          if (boundIds) {
            const cleanup = await observeWorkspaceCleanup(fresh.workspaceManager, boundIds.taskId, boundIds.workspaceId);
            await recordWorkspaceCleanup(fresh.owners.store, cleanup);
          }
        }
      }
    };

    const routeForEntry = (entry: CatalogEntry): UC03EvaluationGraphRoute => {
      const fixtureTask = tasksByCaseId.get(entry.caseId);
      if (!fixtureTask) throw new Error('MISSING_FIXTURE_TASK');
      return {
        entry,
        readiness,
        coderBudget,
        expectedWait: entry.caseId === 'C02' ? 'waiting-info' : entry.caseId === 'C01' ? 'waiting-approval' : null,
        workflowReport: {
          profileDigest: profile.profileDigest,
          configDigest: profile.configDigest,
          pricingDigest: profile.pricingDigest,
          adapterVersions: profile.adapterVersions,
          requestedModel: profile.model,
          workflowEvidence: createRealTierReportEvidenceHost({ assembly: initialAssembly, caseId: entry.caseId, spawn, ...capOpt }),
        },
        resolveTask: () => fixtureTask,
        bindCase: ({ experimentId }) => bindConsoleCase({ experimentId, entry, requirePinnedGrader: true }),
        resolveDirection: input => resolveRealConsoleDirection(sessions, allowRevise, input),
        resolveClarificationResume: input => resolveRealConsoleClarificationResume(sessions, input),
        resolveClarificationEnd: input => resolveRealConsoleClarificationEnd(sessions, input),
        onClarificationEndAccepted: markSessionTerminal,
        onTerminal: releaseSession,
      };
    };

    const customRoute = createCustomConsoleRoute({
      readiness,
      coderBudget,
      templatesByRepo,
      catalogTaskIds,
      sessions,
      pendingCustomTasks,
      allowRevise,
      bindCustomCase: input => bindConsoleCase({ ...input, requirePinnedGrader: false }),
      markSessionTerminal,
      releaseSession,
    });

    return {
      profile,
      catalog,
      repositoryIds: Object.freeze(repositoryIds),
      checkSetIds: Object.freeze(['checks-configured']),
      control,
      approval,
      routesFor: () => new Map(catalog.map(entry => [entry.caseId, routeForEntry(entry)])),
      customRoute,
      operatorToken: () => {
        if (!printedToken) {
          printedToken = true;
          process.stderr.write(fromEnv ? `UC-03 real console operator token: using ${REAL_CONSOLE_TOKEN_ENV} from environment\n` : `UC-03 real console operator token (generated): ${token}\n`);
        }
        return token;
      },
    };
  };
}
