import type { WorkspaceDisposition } from '../../../src/foundation/docker-workspace-disposition.ts';
import { prepareVerificationApproval } from '../../../src/uc03/post-patch-verification-authority.ts';
import { existsSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { runtimeReviewWitness, type RuntimeReviewInput } from './uc03-review-real-loop.ts';
import { createHostActionContext, type HostActionContext } from '../../../src/runtime/host-action-context.ts';
/** Read-only supplied-diff stage. Seeds evaluation inputs through public owner APIs, never a coder. */
import { WorkspaceFilesystemPort } from '../../../src/foundation/host-filesystem-port.ts';
import { computeCanonicalSha256, computeCheckSetDigest, type ApprovalBinding, type BugTask } from '../../../src/contracts/foundation/uc03.ts';
import { bindRealTierTask, prepareRealTierTask, type RealTierBindingOptions } from '../../../src/runtime/real-tier-task-binding.ts';
import { entryOf, loadFixture } from '../../../src/runtime/real-tier-fixture.ts';
import { boundExecutionProfileOf, pinnedExecutionProfileOf } from '../../../src/runtime/real-tier-execution-profile.ts';
import { seedTaskState } from '../../../src/runtime/real-tier-task-seed.ts';
import { realTierPlanApproval } from '../../../src/runtime/real-tier-plan-approval.ts';
import type { RealTierAssembly } from '../../../src/runtime/real-tier-assembly.ts';
import { runReviewCases, type ReviewHarnessInput } from './uc03-review-real-cases.ts';
import { reviewerBudgetWitness, type ReviewerBudgetFact } from './uc03-review-real-c10.ts';
import { deriveReviewReport, judgeReviewArtifact, type ReviewArtifact } from './uc03-review-real-record.ts';
import { CASE_EVIDENCE_SCHEMA, serialize } from './uc03-success-real-record.ts';
import type { CaseOutcome, CaseStageOptions } from './uc03-success-real-run-cases.ts';

const preparedCopies = new WeakMap<object, Map<string, { root: string; parent: string; caseId: string }>>();

function removePreparedCopy(copy: { root: string; parent: string }): void {
  if (!existsSync(copy.root)) return;
  if (dirname(realpathSync(copy.root)) !== copy.parent) throw new Error('REVIEW_COPY_CLEANUP_SCOPE');
  rmSync(copy.root, { recursive: true, force: true });
}

/** Harness keeps issued copies and mappings across terminal retention and paused work. */
export async function prepareReviewTask(assembly: RealTierAssembly, options: RealTierBindingOptions): Promise<Awaited<ReturnType<typeof prepareRealTierTask>>> {
  const copies = preparedCopies.get(assembly) ?? new Map<string, { root: string; parent: string; caseId: string }>();
  const existing = [...copies.values()].find(copy => copy.caseId === options.caseId);
  if (existing) return prepareRealTierTask(assembly, { ...options, workingCopyRoot: existing.root });
  const parent = realpathSync(options.workingCopyRoot ?? tmpdir());
  const copy = { root: realpathSync(mkdtempSync(join(parent, 'review-copies-'))), parent, caseId: options.caseId };
  try {
    const prepared = await prepareRealTierTask(assembly, { ...options, workingCopyRoot: copy.root });
    if (prepared.status === 'task-prepared') {
      copies.set(prepared.ids.taskId, copy);
      preparedCopies.set(assembly, copies);
    } else if (readdirSync(copy.root).length === 0) removePreparedCopy(copy);
    return prepared;
  } catch (error) {
    // A retained child may already be referenced by a committed mapping whose reply was lost.
    if (readdirSync(copy.root).length === 0) removePreparedCopy(copy);
    throw error;
  }
}

/** The source digest a supplied-review state cites; it derives only from the task, so a control with its own task identity has its own. */
export const reviewSourceRef = (task: unknown, name: string): string => computeCanonicalSha256({ task, name });

/** The catalog fixture's own task under a fresh task identity, for a control that must not reuse the fixture's identity on a shared store. */
function controlTaskOf(assembly: RealTierAssembly, caseId: string, taskId: string): BugTask {
  const path = assembly.profile.catalog.path;
  const entry = entryOf(readFileSync(path, 'utf8'), caseId);
  if ('status' in entry) throw new Error('REVIEW_CONTROL_FIXTURE_MISSING');
  const fixture = loadFixture(file => readFileSync(file, 'utf8'), entry, path);
  if ('status' in fixture) throw new Error('REVIEW_CONTROL_FIXTURE_INVALID');
  return { ...fixture.task, taskId };
}

/**
 * Separate prepared trees bind every proposed candidate to a measured current repository revision. A supplied `taskId` gives the
 * input its own fresh task identity (the fixture task otherwise), so several inputs can share one provisioned store.
 */
export async function prepareReviewInput(
  assembly: RealTierAssembly,
  options: CaseStageOptions,
  name: string,
  kind?: ReviewerBudgetFact['kind'],
  allowance?: ReviewerBudgetFact['allowance'],
  taskId?: string,
): Promise<RuntimeReviewInput> {
  const identitySuffix = computeCanonicalSha256({ name, kind, allowance }).slice(7, 19);
  const customTask = taskId === undefined ? undefined : controlTaskOf(assembly, `C14-${name}`, taskId);
  const bindingOptions = {
    caseId: `C14-${name}`,
    pins: options.pins,
    identity: options.identity,
    ids: (kind: 'run' | 'workspace', taskCaseId: string) => `${kind}-${taskCaseId}-${identitySuffix}`,
    ...(customTask === undefined ? {} : { customTask }),
  };
  const prepared = await prepareReviewTask(assembly, bindingOptions);
  if (prepared.status !== 'task-prepared') throw new Error(`REVIEW_PREPARATION_${prepared.reasonCode}`);
  try {
    const { task, ids } = prepared;
    const sourceRef = reviewSourceRef(task, name);
    const strategy = 'Independently review the supplied diff without writes or execution';
    // This is a supplied-review input, not an asserted bug baseline or a completed repair workflow.
    const seed = seedTaskState(task, ids);
    const state = {
      ...seed,
      node: 'AwaitPlan' as const,
      nextAction: 'await-plan-approval',
      activeDecisionId: `dec-${task.taskId}`,
      evidenceRefs: [sourceRef],
      plan: {
        planVersion: 1,
        diagnosis: 'A supplied candidate requires independent review',
        suspectedCauseLocations: ['counter.py'],
        evidenceRefs: [sourceRef],
        strategy,
        scopedChanges: ['counter.py'],
        checkSetDigest: computeCheckSetDigest(task.requiredChecks),
        baselineRef: sourceRef,
        strategyDigest: computeCanonicalSha256(strategy),
        decisionRef: `dec-${task.taskId}`,
      },
      budgetLedgers: seed.budgetLedgers?.flatMap(l =>
        kind?.replace('run-', '') === l.kind && l.scope === (kind?.startsWith('run-') ? 'run' : 'task') && allowance !== 'allowed'
          ? allowance === 'absent'
            ? []
            : [{ ...l, consumed: l.limit }]
          : [l],
      ),
    };
    const policyIdentity = { policyId: task.configId, policyVersion: task.configVersion, configId: task.configId, configVersion: task.configVersion };
    const authorityRef = { ...policyIdentity, issuerKeyRef: `host-${task.configId}`, decisionAuthorityGeneration: 1 };
    const filesystem = new WorkspaceFilesystemPort({ root: prepared.repositoryRoot });
    const pinnedProfile = pinnedExecutionProfileOf(task, assembly.profile.image.label);
    const owners = assembly.owners.taskOwners({
      ...ids,
      repositoryId: task.repositoryId,
      policyIdentity,
      authorityRef,
      createContext: () => createHostActionContext({ filesystem, workspaceId: ids.workspaceId, repositoryId: task.repositoryId, policyIdentity, ttlMs: 60_000 }),
      executionProfile: (taskId, workspaceId) => boundExecutionProfileOf(pinnedProfile, { taskId, workspaceId }),
    });
    await owners.statePort.transition(state, 0);
    const bound = await bindRealTierTask(assembly, bindingOptions);
    if (bound.status !== 'task-bound') throw new Error(`REVIEW_BINDING_${bound.reasonCode}`);
    const authority = await owners.statePort.readVerificationAuthoritySnapshot(task.taskId);
    if (!authority || authority.decisionAuthorityGeneration !== owners.approvalService.decisionAuthorityGeneration) throw new Error('REVIEW_AUTHORITY_UNAVAILABLE');
    const plan = state.plan;
    const binding: ApprovalBinding = {
      decisionId: plan.decisionRef,
      actionKind: 'fix_plan',
      normalizedActionDigest: computeCanonicalSha256({
        actionId: plan.decisionRef,
        kind: 'approve_fix_plan',
        planVersion: 1,
        strategyDigest: plan.strategyDigest,
        diagnosisEvidenceRefs: plan.evidenceRefs,
        checkSetDigest: plan.checkSetDigest,
      }),
      taskId: ids.taskId,
      workspaceId: ids.workspaceId,
      repositoryRevisionDigest: state.repositoryRevisionDigest,
      policyId: task.configId,
      policyVersion: task.configVersion,
      planVersion: 1,
      strategyDigest: plan.strategyDigest,
      baselineRef: plan.baselineRef,
      evidenceRefs: plan.evidenceRefs,
      criteriaDigest: computeCanonicalSha256(task.acceptanceCriteria),
      checkSetDigest: plan.checkSetDigest,
      status: 'pending',
    };
    const source = owners.contextSource as HostActionContext;
    // Keep the real registration and policy facts; label this supplied-review evaluation truthfully.
    const contextSource = {
      ...source,
      register: (input: Parameters<HostActionContext['register']>[0]) =>
        source.register({
          ...input,
          elements: {
            action: strategy,
            necessity: plan.diagnosis,
            targets: plan.scopedChanges,
            consequences: 'Approval admits the read-only supplied-diff review',
            verificationStatus: 'Supplied diff tree materialized; no repair verification claimed',
          },
        }),
    };
    await realTierPlanApproval({ ...owners, contextSource }).requestDecision(binding);
    if ((await options.decideApproval?.(kind === undefined ? 'C14' : 'C10', { taskId: task.taskId, console: owners.console })) !== 'approve') throw new Error('REVIEW_APPROVAL_REQUIRED');
    let current = await owners.statePort.loadTask(task.taskId);
    if (!current) throw new Error('REVIEW_TASK_MISSING');
    for (const node of name.startsWith('runtime-') ? (['Patch'] as const) : (['Patch', 'Verify', 'Review'] as const))
      current = await owners.statePort.transition({ ...current, stateVersion: current.stateVersion + 1, node, nextAction: 'review-supplied-diff' }, current.stateVersion);
    const approveVerification = async () => {
      const state = await owners.statePort.loadTask(task.taskId);
      const authority = await owners.statePort.readVerificationAuthoritySnapshot(task.taskId);
      if (!state?.plan?.decisionRef || !authority) throw new Error('REVIEW_VERIFICATION_AUTHORITY_MISSING');
      const prepared = prepareVerificationApproval(task, state, authority, state.plan.decisionRef);
      if (!prepared) throw new Error('REVIEW_VERIFICATION_APPROVAL_UNAVAILABLE');
      const pending = await realTierPlanApproval(owners).requestDecision(prepared.binding);
      const paused = await owners.statePort.readVerificationAuthoritySnapshot(task.taskId);
      if (pending.decisionId !== prepared.request.decisionId || !paused || paused.controlMode !== 'paused' || paused.holdRef === null || paused.activeClaimId !== null)
        throw new Error('REVIEW_VERIFICATION_PENDING_MISMATCH');
      if ((await options.decideApproval?.('C14', { taskId: task.taskId, console: owners.console })) !== 'approve') throw new Error('REVIEW_VERIFICATION_APPROVAL_REQUIRED');
      const freshState = await owners.statePort.loadTask(task.taskId);
      const freshAuthority = await owners.statePort.readVerificationAuthoritySnapshot(task.taskId);
      if (!freshState || !freshAuthority) throw new Error('REVIEW_VERIFICATION_AUTHORITY_MISSING');
      const fresh = prepareVerificationApproval(task, freshState, freshAuthority, state.plan.decisionRef);
      if (!fresh || fresh.request.decisionId !== prepared.request.decisionId || fresh.request.requestIdentity !== prepared.request.requestIdentity)
        throw new Error('REVIEW_VERIFICATION_IDENTITY_MISMATCH');
      const recorded = await owners.statePort.recordVerificationApproval(fresh.request);
      if (recorded.outcome !== 'approved') throw new Error(`REVIEW_VERIFICATION_${recorded.outcome}`);
    };
    return {
      approveVerification,
      assembly,
      task,
      state: current,
      owner: owners.statePort,
      model: assembly.components.reviewerModelPort,
      repositoryRoot: bound.repositoryRoot,
      ports: { ...bound.ports, reviewerPort: assembly.reviewer },
      config: {
        trustedExpectedContext: bound.config.trustedExpectedContext,
        admissionContext: bound.config.admissionContext,
        reviewerAdmission: bound.config.reviewerAdmission,
        completionContextFor: bound.config.completionContextFor,
      },
    };
  } catch (error) {
    await releaseReviewWorkspaces([{ state: prepared.ids, assembly }], { error });
    throw error;
  }
}

export async function runReviewStage(assemble: (name: string) => RealTierAssembly, options: CaseStageOptions): Promise<readonly CaseOutcome[]> {
  const fetches = options.fetches;
  if (!options.binding || !fetches) throw new Error('REVIEW_CAMPAIGN_BINDING_REQUIRED');
  const inputs: ReviewHarnessInput[] = [];
  let stageError: unknown;
  let stageFailed = false;
  try {
    const restores: (() => void)[] = [];
    const usage = { tokensConsumed: 0, costUsd: 0 };
    let sequence;
    try {
      sequence = await runReviewCases(
        async candidate => {
          const input = await prepareReviewInput(assemble(candidate), options, candidate);
          inputs.push(input);
          const propose = input.model.propose;
          input.model.propose = async (...args) => {
            const result = await propose.call(input.model, ...args);
            if (result.observedUsage) {
              usage.tokensConsumed += result.observedUsage.billableTokens ?? result.observedUsage.inputTokens + result.observedUsage.outputTokens;
              usage.costUsd += result.observedUsage.costUsd ?? 0;
            }
            return result;
          };
          restores.push(() => {
            input.model.propose = propose;
          });
          return input;
        },
        async () =>
          runtimeReviewWitness(async name => {
            const input = await prepareReviewInput(assemble(name), options, name);
            inputs.push(input);
            const propose = input.model.propose;
            input.model.propose = async (...args) => {
              const result = await propose.call(input.model, ...args);
              if (result.observedUsage) {
                usage.tokensConsumed += result.observedUsage.billableTokens ?? result.observedUsage.inputTokens + result.observedUsage.outputTokens;
                usage.costUsd += result.observedUsage.costUsd ?? 0;
              }
              return result;
            };
            restores.push(() => {
              input.model.propose = propose;
            });
            return input;
          }, fetches),
      );
    } finally {
      for (const restore of restores) restore();
    }
    const first = inputs[0];
    const journals = inputs.map(input => input.owner.getJournalSnapshot(input.task.taskId) as { claims: unknown[]; attempts: unknown[]; outcomes: unknown[] });
    const base = {
      schema: CASE_EVIDENCE_SCHEMA,
      campaignId: options.campaignId ?? '',
      attempt: 1,
      binding: options.binding,
      finalSnapshotDigest: null,
      identity: { taskId: first?.state.taskId ?? '', runId: first?.state.runId ?? '', workspaceId: first?.state.workspaceId ?? '' },
      evidence: {},
      accounting: {
        claims: journals.reduce((n, j) => n + j.claims.length, 0),
        attempts: journals.reduce((n, j) => n + j.attempts.length, 0),
        outcomes: journals.reduce((n, j) => n + j.outcomes.length, 0),
      },
      usage,
    } as const;
    const held = sequence.held;
    if (held !== undefined) {
      // A later assembly was held: keep the first observations and accounting, and leave every row not-run with that reason.
      const partial: ReviewArtifact = { ...base, caseId: 'C14', review: sequence };
      return [
        { artifact: partial, record: { stage: 'case', caseId: 'C14', outcome: 'not-run', reasonCode: held } },
        ...['C16', 'C10'].map(caseId => ({ record: { stage: 'case' as const, caseId, outcome: 'not-run' as const, reasonCode: held } })),
      ];
    }
    const c14: ReviewArtifact = { ...base, caseId: 'C14', review: sequence };
    const source = serialize(c14);
    const c16 = deriveReviewReport(source);
    const budgets = await reviewerBudgetWitness((kind, allowance) => {
      const name = kind === 'allowed' ? 'allowed' : `${kind}-${allowance}`;
      return prepareReviewInput(assemble(name), options, name, kind, allowance).then(input => {
        inputs.push(input);
        return input;
      });
    }, options.fetches);
    const allowed = inputs.at(-1);
    const c10: ReviewArtifact = {
      ...base,
      caseId: 'C10',
      review: budgets,
      identity: { taskId: allowed?.state.taskId ?? '', runId: allowed?.state.runId ?? '', workspaceId: allowed?.state.workspaceId ?? '' },
      accounting: { claims: budgets.reduce((n, f) => n + f.claims, 0), attempts: budgets.reduce((n, f) => n + f.attempts, 0), outcomes: budgets.reduce((n, f) => n + f.settlements.length, 0) },
      usage: { tokensConsumed: budgets.reduce((n, f) => n + (f.usage?.billableTokens ?? 0), 0), costUsd: budgets.reduce((n, f) => n + (f.usage?.costUsd ?? 0), 0) },
    };
    return [c14, c16, c10].map(artifact => ({ artifact, record: { stage: 'case', caseId: artifact.caseId, outcome: judgeReviewArtifact(artifact, source) ? 'pass' : 'fail' } }));
  } catch (error) {
    stageFailed = true;
    stageError = error;
    throw error;
  } finally {
    await releaseReviewWorkspaces(inputs, stageFailed ? { error: stageError } : undefined);
  }
}

/** Observe each workspace disposition; retain failures on the original error when one exists. */
export async function releaseReviewWorkspaces(
  inputs: readonly {
    readonly state: Pick<ReviewHarnessInput['state'], 'taskId' | 'workspaceId'>;
    readonly assembly: { readonly workspaceManager: Pick<RealTierAssembly['workspaceManager'], 'disposeWorkspace'> };
  }[],
  primary?: { readonly error: unknown },
): Promise<WorkspaceDisposition[]> {
  const failures: unknown[] = [];
  const dispositions = [];
  for (const input of inputs) {
    try {
      const result = await input.assembly.workspaceManager.disposeWorkspace(input.state.taskId, input.state.workspaceId);
      dispositions.push(result);
      if (result.disposition === 'retained') continue;
    } catch (error) {
      failures.push(error);
      continue; // Failed or uncertain release retains the issued copy and its mapping for recovery.
    }
    const copies = preparedCopies.get(input.assembly);
    const copy = copies?.get(input.state.taskId);
    if (copy) {
      try {
        removePreparedCopy(copy);
        copies?.delete(input.state.taskId);
      } catch (error) {
        failures.push(error);
      }
    }
  }
  if (failures.length === 0) return dispositions;
  if (primary?.error instanceof Error)
    Object.defineProperty(primary.error, 'workspaceReleaseFailures', {
      value: [...((Object.getOwnPropertyDescriptor(primary.error, 'workspaceReleaseFailures')?.value as unknown[] | undefined) ?? []), ...failures],
      configurable: true,
    });
  else throw new AggregateError(failures, 'REVIEW_WORKSPACE_RELEASE_FAILED', primary ? { cause: primary.error } : undefined);
  return dispositions;
}
