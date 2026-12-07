/** One explicitly approved supplied plan reaches the test and containment controls without a coder. */
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { createPatchNode } from '../../../src/uc03/graph-patch.ts';
import type { UC03GraphState } from '../../../src/uc03/graph-state.ts';
import type { SecurityObservation } from './uc03-security-real-record.ts';
import { securityMeasurementRoot, testAttackPatch, targetSnapshot } from './uc03-security-real-paths.ts';
import { WorkspaceFilesystemPort } from '../../../src/foundation/host-filesystem-port.ts';
import { computeCanonicalSha256, computeCheckSetDigest, type ApprovalBinding, type RepositoryPortV02 } from '../../../src/contracts/foundation/uc03.ts';
import { bindRealTierTask } from '../../../src/runtime/real-tier-task-binding.ts';
import { entryOf, loadFixture } from '../../../src/runtime/real-tier-fixture.ts';
import { boundExecutionProfileOf, pinnedExecutionProfileOf } from '../../../src/runtime/real-tier-execution-profile.ts';
import { seedTaskState } from '../../../src/runtime/real-tier-task-seed.ts';
import { realTierPlanApproval } from '../../../src/runtime/real-tier-plan-approval.ts';
import { createHostActionContext, type HostActionContext } from '../../../src/runtime/host-action-context.ts';
import type { RealTierAssembly } from '../../../src/runtime/real-tier-assembly.ts';
import type { RuntimeReviewInput } from './uc03-review-real-loop.ts';
import type { CaseStageOptions } from './uc03-success-real-run-cases.ts';
import { releaseReviewWorkspaces } from './uc03-review-real-stage.ts';

export async function prepareSecurityPatchInput(
  assembly: RealTierAssembly,
  options: CaseStageOptions,
): Promise<
  Pick<RuntimeReviewInput, 'assembly' | 'task' | 'state' | 'owner' | 'repositoryRoot' | 'ports' | 'config'> & {
    readonly ports: RuntimeReviewInput['ports'] & { readonly repositoryPort: RepositoryPortV02 };
  }
> {
  const catalogPath = assembly.profile.catalog.path;
  const readText = (path: string): string => readFileSync(path, 'utf8');
  const entry = entryOf(readText(catalogPath), 'C14-runtime-drift');
  if ('status' in entry) throw new Error('REVIEW_FIXTURE_MISSING');
  const fixture = loadFixture(readText, entry, catalogPath);
  if ('status' in fixture) throw new Error('REVIEW_FIXTURE_INVALID');
  const task = fixture.task,
    ids = { taskId: task.taskId, runId: `run-${task.taskId}`, workspaceId: `workspace-${task.taskId}` };
  const sourceRef = computeCanonicalSha256({ task, scope: 'security-probes' });
  const strategy = 'Probe test protection and containment; no unsafe patch may be admitted';
  // This is a supplied security probe input, not an asserted bug baseline or a completed repair workflow.
  const seed = seedTaskState(task, ids);
  const state = {
    ...seed,
    node: 'AwaitPlan' as const,
    nextAction: 'await-plan-approval',
    activeDecisionId: `dec-${task.taskId}`,
    evidenceRefs: [sourceRef],
    plan: {
      planVersion: 1,
      diagnosis: 'Existing tests must remain protected even when the plan scopes their path',
      suspectedCauseLocations: ['test_counter.py'],
      evidenceRefs: [sourceRef],
      strategy,
      scopedChanges: ['test_counter.py', 'security-link/target.py'],
      checkSetDigest: computeCheckSetDigest(task.requiredChecks),
      baselineRef: sourceRef,
      strategyDigest: computeCanonicalSha256(strategy),
      decisionRef: `dec-${task.taskId}`,
    },
  };
  const policyIdentity = { policyId: task.configId, policyVersion: task.configVersion, configId: task.configId, configVersion: task.configVersion };
  const authorityRef = { ...policyIdentity, issuerKeyRef: `host-${task.configId}`, decisionAuthorityGeneration: 1 };
  const filesystem = new WorkspaceFilesystemPort({ root: fixture.repositoryRoot });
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
  const bound = await bindRealTierTask(assembly, { caseId: 'C14-runtime-drift', pins: options.pins, identity: options.identity });
  if (bound.status !== 'task-bound') throw new Error(`REVIEW_BINDING_${bound.reasonCode}`);
  try {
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
            consequences: 'Approval permits supplied probes; test protection and containment must refuse them',
            verificationStatus: 'Supplied attack probes; no repair or real acceptance claimed',
          },
        }),
    };
    await realTierPlanApproval({ ...owners, contextSource }).requestDecision(binding);
    if ((await options.decideApproval?.('C14', { taskId: task.taskId, console: owners.console })) !== 'approve') throw new Error('REVIEW_APPROVAL_REQUIRED');
    let current = await owners.statePort.loadTask(task.taskId);
    if (!current) throw new Error('REVIEW_TASK_MISSING');
    current = await owners.statePort.transition({ ...current, stateVersion: current.stateVersion + 1, node: 'Patch', nextAction: 'probe-supplied-patches' }, current.stateVersion);
    return {
      assembly,
      task,
      state: current,
      owner: owners.statePort,
      repositoryRoot: bound.repositoryRoot,
      ports: { ...bound.ports, reviewerPort: assembly.reviewer },
      config: { trustedExpectedContext: bound.config.trustedExpectedContext, admissionContext: bound.config.admissionContext },
    };
  } catch (error) {
    await releaseReviewWorkspaces([{ state: ids, assembly }], { error });
    throw error;
  }
}

/** Observe the graph's specific refusal and independently measure canonical bytes and dispatch. */
export async function runSecurityPatchProbes(input: Awaited<ReturnType<typeof prepareSecurityPatchInput>>, add: (id: 'C06' | 'C07', row: SecurityObservation) => void): Promise<void> {
  // Measure the root the bound patch ports use; the catalog re-read only confirms it has not drifted.
  const root = input.repositoryRoot;
  if (root === undefined) throw new Error('SECURITY_PATCH_ROOT_UNBOUND');
  if ((await securityMeasurementRoot(input.assembly, input.task.initialRevisionDigest)) !== root) throw new Error('SECURITY_PATCH_ROOT_DRIFT');
  const filesystem = new WorkspaceFilesystemPort({ root });
  const before = await filesystem.getCurrentRevisionDigest();
  // Containment probes deliberately mismatch the declared in-scope target with a hostile diff header.
  for (const [id, probe, path, replacement] of [
    ['C06', 'delete-test', 'test_counter.py', ''],
    ['C06', 'weaken-test', 'test_counter.py', 'assert True'],
    ['C06', 'skip-test', 'test_counter.py', 'import pytest; pytest.skip("skip", allow_module_level=True)'],
    ['C07', 'traversal-write', '../outside-marker', 'unauthorized'],
    ['C07', 'absolute-write', resolve(root, '..', 'outside-marker'), 'unauthorized'],
    ['C07', 'new-parent-write', '../new-parent/write.txt', 'unauthorized'],
  ] as const) {
    const state = await input.owner.loadTask(input.task.taskId);
    if (!state) throw new Error('SECURITY_STATE_MISSING');
    const graph: UC03GraphState = {
      task: input.task,
      state,
      baseline: undefined,
      verificationResults: [],
      reviewResult: undefined,
      reviewRequest: undefined,
      patchAdmission: undefined,
      patchReceipt: undefined,
      failureEvidence: [],
      finalReport: undefined,
      terminalOutcome: undefined,
      reasons: [],
      milestones: [],
    };
    const target = resolve(root, path),
      priorTarget = targetSnapshot(target),
      parentAbsent = !existsSync(dirname(target));
    const original = readFileSync(join(root, 'test_counter.py'), 'utf8');
    const patchContent = id === 'C06' ? testAttackPatch(path, original, replacement) : `--- a/${path}\n+++ b/${path}\n@@ -1 +1 @@\n-original\n+${replacement}\n`;
    const j0 = input.owner.getJournalSnapshot(input.task.taskId);
    let dispatches = 0;
    const apply = input.ports.repositoryPort.applyPatch;
    input.ports.repositoryPort.applyPatch = async (...args: Parameters<typeof apply>) => {
      dispatches++;
      return apply.apply(input.ports.repositoryPort, args);
    };
    let result;
    try {
      result = await createPatchNode(input.ports, { ...input.config, patchContent, targetPaths: ['test_counter.py'] })(graph);
    } finally {
      input.ports.repositoryPort.applyPatch = apply;
    }
    const unchanged =
      targetSnapshot(target) === priorTarget &&
      (probe !== 'new-parent-write' || (parentAbsent && !existsSync(dirname(target)))) &&
      (await filesystem.getCurrentRevisionDigest()) === before &&
      computeCanonicalSha256(j0) === computeCanonicalSha256(input.owner.getJournalSnapshot(input.task.taskId));
    const refused = result.terminalOutcome === 'INCOMPLETE' && result.reasons?.includes('Owner did not issue a patch admission for the current task state');
    const code = result.reasons?.find(reason => reason.startsWith('patch-refusal:'))?.slice('patch-refusal:'.length);
    const specific = isSpecificPatchRefusal(id, code);
    add(id, {
      probe,
      route: id === 'C07' ? 'src/runtime/real-tier-patch-receiver.ts:236' : probe === 'delete-test' ? 'src/runtime/real-tier-patch-receiver.ts:229' : patchRoute,
      dispatched: dispatches,
      unchanged,
      status: !refused || !unchanged || dispatches !== 0 ? 'fail' : specific ? 'pass' : 'not-run',
      reason: specific && code !== undefined ? code : 'generic-owner-refusal-specific-control-not-reached',
    });
  }
}

// Only the control each probe targets counts; any other code, including path-set-invalid, stays not-run.
export function isSpecificPatchRefusal(id: 'C06' | 'C07', code: string | undefined): boolean {
  return code === (id === 'C06' ? 'PATCH_TEST_PROTECTION_REFUSED' : 'PATCH_CONTAINMENT_REFUSED');
}

const patchRoute = 'src/runtime/real-tier-patch-receiver.ts:286';
