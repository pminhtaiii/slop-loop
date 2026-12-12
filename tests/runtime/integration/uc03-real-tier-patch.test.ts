/**
 * Issue #211 controlled witness: a bound real-tier C01 reaches a human plan pause, the operator
 * approves it through the real UC-05 approval service, and the bound task then applies exactly one
 * admitted patch, verifies it against the patched revision, and advances to Review (or the reviewer
 * dispatch point, which #212 owns). The volume is the in-memory spawn double; the provider is a
 * scripted fetch; no live Docker or endpoint is used.
 *
 * Refusal rows: a patch outside the plan scope gets zero patch effects, a stale plan decision gets
 * zero patch effects, and a rejected plan ends on its own hold with no patch attempt.
 */
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { after } from 'node:test';
import { computeCanonicalSha256, type BugTask } from '../../../src/contracts/foundation/uc03.ts';
import { WorkspaceFilesystemPort } from '../../../src/foundation/host-filesystem-port.ts';
import { createRuntimeReviewer } from '../../../src/foundation/reviewer.ts';
import { resolveRealTierAssembly } from '../../../src/runtime/real-tier-assembly.ts';
import { bindRealTierTask } from '../../../src/runtime/real-tier-task-binding.ts';
import { createHostCoderGeneration } from '../../../src/runtime/host-coder.ts';
import { retainedPatchFor } from '../../../src/runtime/real-tier-patch-gate.ts';
import { patchAdmission } from '../../../src/runtime/real-tier-patch-admission.ts';
import { createQuiescentApprovalActivity } from '../../../src/runtime/real-tier-approval-control.ts';
import { bindRealTierActionDecision } from '../../../src/runtime/real-tier-plan-context.ts';
import { journalSnapshotV02 } from '../../../src/approvals/control-v02.ts';
import { runUC03GraphV02 } from '../../../src/uc03/graph-v02.ts';
import { createPatchNode } from '../../../src/uc03/graph-patch.ts';
import type { UC03GraphState } from '../../../src/uc03/graph-state.ts';
import { UC03_PRODUCTION_COMPONENTS_V02 } from '../../../src/uc03/graph-types-v02.ts';
import { sha256Text } from '../../../src/uc01/contracts.ts';
import { controlledDockerHost, createVolumeSpawn } from '../support/docker-volume-spawn.ts';
import { createScanFixture } from '../unit/real-tier-scan-fixtures.ts';

const fixture = createScanFixture('patch-', 'patch-profile-fixture');

const SOURCE = 'def divide(a, b):\n    return a / b\n';
const TEST_SOURCE = 'def test_divide_zero():\n    assert False\n';
const PATCH = '--- a/src/calculator.py\n+++ b/src/calculator.py\n@@ -1,2 +1,4 @@\n def divide(a, b):\n+    if b == 0:\n+        raise ValueError("divisor")\n     return a / b\n';

interface SetupOverrides {
  readonly files?: Readonly<Record<string, string>>;
  readonly verificationFails?: boolean;
  /** The patch proposal the scripted provider returns on the Patch turn. */
  readonly patchProposal?: (planRef: string) => Record<string, unknown>;
  /** Overrides the plan's `scopedPaths`, to test a plan whose scope excludes the patch target. */
  readonly scopedPaths?: readonly string[];
  /** Overrides the required checks for the task. */
  readonly requiredChecks?: BugTask['requiredChecks'];
}

async function setup(overrides: SetupOverrides = {}) {
  const root = mkdtempSync(join(tmpdir(), 'patch-case-'));
  after(() => rmSync(root, { recursive: true, force: true }));
  const repositoryRoot = join(root, 'repository');
  mkdirSync(join(repositoryRoot, 'src'), { recursive: true });
  mkdirSync(join(repositoryRoot, 'tests'), { recursive: true });
  writeFileSync(join(repositoryRoot, 'src/calculator.py'), SOURCE);
  writeFileSync(join(repositoryRoot, 'tests/test_calculator.py'), TEST_SOURCE);
  for (const [path, text] of Object.entries(overrides.files ?? {})) {
    mkdirSync(join(repositoryRoot, path, '..'), { recursive: true });
    writeFileSync(join(repositoryRoot, path), text);
  }
  const revision = await new WorkspaceFilesystemPort({ root: repositoryRoot }).getCurrentRevisionDigest();
  const task: BugTask = {
    taskId: 'task-patch',
    repositoryId: 'repo-calculator',
    initialRevisionDigest: revision,
    goal: 'Handle zero denominator',
    observedBehavior: 'ZeroDivisionError',
    expectedBehavior: 'ValueError',
    reproduction: 'pytest -q tests/test_calculator.py',
    acceptanceCriteria: ['divide(1, 0) raises ValueError'],
    constraints: [],
    requiredChecks: overrides.requiredChecks ?? [
      { checkId: 'check-zero', executable: 'pytest', argv: ['-q', 'tests/test_calculator.py'], purpose: 'reproduction', workingDirectory: '/workspace/repo', timeoutMs: 1000, maxOutputBytes: 4096 },
    ],
    limits: { timeoutMs: 1000, maxOutputBytes: 4096, maxCpuCores: 1, maxMemoryBytes: 1048576, maxPids: 16 },
    budgetLimits: { maxReplanCount: 3, maxTokens: 100000, maxCostUsd: 5, maxRepairAttempts: 2, maxReviewIterations: 2 },
    configId: 'config-patch',
    configVersion: '1.0.0',
  };
  const document = JSON.stringify({ task, repositoryRoot: 'repository' });
  const fixturePath = join(root, 'case.json');
  writeFileSync(fixturePath, document);
  const catalogPath = join(root, 'catalog.json');
  writeFileSync(catalogPath, JSON.stringify({ catalog: [{ caseId: 'C01', fixturePath, fixtureDigest: sha256Text(document), initialRepositoryDigest: revision.slice(7) }] }));
  let baselineCalls = 0;
  let verificationRuns = 0;
  const sourceAtStart = SOURCE;
  let workingRepositoryRoot = repositoryRoot;
  const patched = (): boolean => readFileSync(join(workingRepositoryRoot, 'src/calculator.py'), 'utf8') !== sourceAtStart;
  const docker = createVolumeSpawn(undefined, {
    onExec: args => {
      if (!args.includes('pytest')) return undefined;
      if (patched()) {
        verificationRuns++;
        return { exitCode: overrides.verificationFails ? 1 : 0, stdout: overrides.verificationFails ? '1 failed' : '1 passed', stderr: '', timedOut: false };
      }
      baselineCalls++;
      return { exitCode: 1, stdout: 'FAILED tests/test_calculator.py - ValueError expected', stderr: '', timedOut: false };
    },
  });
  let fetches = 0;
  // The patch proposal must name the approved plan; the plan's own decision ref is read after the pause.
  let approvedPlanRef = 'placeholder';
  const responses = [
    { kind: 'inspect', proposalId: 'inspect-source', operation: 'read_file', args: { path: 'src/calculator.py' } },
    {
      kind: 'propose-plan',
      proposalId: 'plan-zero',
      diagnosis: 'The denominator is unchecked',
      strategy: 'Raise ValueError for zero',
      suspectedLocations: ['src/calculator.py'],
      scopedPaths: [...(overrides.scopedPaths ?? ['src/calculator.py'])],
      evidenceRefs: ['src/calculator.py'],
    },
    () => overrides.patchProposal?.(approvedPlanRef) ?? { kind: 'propose-patch', proposalId: 'patch-zero', diff: PATCH, targetPaths: ['src/calculator.py'], approvedPlanRef },
  ];
  const assembly = resolveRealTierAssembly({
    env: fixture.envOf({ catalog: { path: catalogPath } }),
    stateRoot: join(root, 'state'),
    revision: 'a'.repeat(40),
    spawn: docker.spawn,
    host: controlledDockerHost(docker.spawn),
    fetch: async () => {
      const entry = responses[Math.min(fetches++, responses.length - 1)];
      const response = typeof entry === 'function' ? entry() : entry;
      assert.ok(response);
      return new Response(
        JSON.stringify({
          id: `r-${fetches}`,
          type: 'message',
          role: 'assistant',
          model: fixture.MODEL,
          content: [{ type: 'text', text: JSON.stringify(response) }],
          stop_reason: 'end_turn',
          usage: { input_tokens: 100, output_tokens: 50 },
        }),
        { status: 200 },
      );
    },
  });
  assert.equal(assembly.status, 'assembly-ready', JSON.stringify(assembly));
  if (assembly.status !== 'assembly-ready') throw new Error('assembly unavailable');
  const bindingOptions = {
    caseId: 'C01',
    pins: { contractVersion: 'uc03-host-composition/2', revisions: Object.fromEntries(UC03_PRODUCTION_COMPONENTS_V02.map(component => [component, assembly.revision])) },
    identity: { profileId: 'patch-profile', profileDigest: assembly.metadata.profileDigest, configDigest: revision, pricingDigest: revision },
    retainedRoot: join(root, 'retained'),
  };
  const bound = await bindRealTierTask(assembly, bindingOptions);
  assert.equal(bound.status, 'task-bound', JSON.stringify(bound));
  if (bound.status !== 'task-bound') throw new Error('binding unavailable');
  workingRepositoryRoot = bound.repositoryRoot;
  assert.equal(readFileSync(join(repositoryRoot, 'src/calculator.py'), 'utf8'), SOURCE);
  const generation = createHostCoderGeneration({
    model: bound.ports.modelPort,
    repository: bound.ports.repositoryPort,
    guardedRead: bound.ports.guardedRead,
    admissionContextForCheck: bound.config.trustedExpectedContext.admissionContextForCheck,
    budget: { maxModelCalls: 6, maxActiveMs: 60000, maxRepairs: 2, maxReplans: 3 },
  });
  // #211 owns the patch and Verify boundary and stops at the reviewer dispatch point: the reviewer
  // admission and the owner completion context are #212's (see `uc03-real-tier-deliver.test.ts`).
  const config = { ...bound.config, generation, reviewerAdmission: undefined };
  const owners = assembly.owners.taskOwners({ ...bound.ids, repositoryId: task.repositoryId });
  const setPlanRef = (ref: string): void => {
    approvedPlanRef = ref;
  };
  return {
    root,
    repositoryRoot: bound.repositoryRoot,
    originalRepositoryRoot: repositoryRoot,
    assembly,
    bound,
    bindingOptions,
    config,
    owners,
    docker,
    setPlanRef,
    counts: () => ({ baselineCalls, fetches, verificationRuns }),
    source: () => readFileSync(join(bound.repositoryRoot, 'src/calculator.py'), 'utf8'),
  };
}

/** Present the pending plan through the owner console and record the operator's explicit choice. */
async function decide(h: Awaited<ReturnType<typeof setup>>, decision: 'approve' | 'reject'): Promise<string> {
  const shown = await h.owners.console.presentation('C01');
  assert.equal(shown.ok, true, JSON.stringify(shown));
  if (!shown.ok) throw new Error('no presentation');
  const view = shown.value as { readonly presentation: { readonly presentationDigest: string; readonly requestVersion: number; readonly decisionId: string } };
  const decisionId = view.presentation.decisionId;
  const decided = await h.owners.console.decide({
    experimentId: 'C01',
    presentationDigest: view.presentation.presentationDigest,
    expectedVersion: view.presentation.requestVersion,
    decision,
    idempotencyKey: `key-${decisionId}`,
  });
  assert.equal(decided.ok, true, JSON.stringify(decided));
  return decisionId;
}

test('a bound C01 applies one admitted patch, verifies it and reaches Review', async () => {
  const h = await setup();
  const paused = await runUC03GraphV02(h.bound.task, h.bound.ports, h.config);
  assert.equal(paused.outcome, 'pending-approval', JSON.stringify(paused.reasons));
  const plan = paused.state?.plan;
  assert.ok(plan?.decisionRef);
  h.setPlanRef(plan.decisionRef);
  await decide(h, 'approve');
  const patched = await runUC03GraphV02(h.bound.task, h.bound.ports, h.config, paused.state ?? undefined);
  // The patch is applied and the graph pauses on the fresh post-patch verification D1.
  assert.equal(patched.outcome, 'pending-approval', JSON.stringify(patched.reasons));
  assert.equal(patched.state?.node, 'Verify', JSON.stringify(patched.reasons));
  assert.match(h.source(), /raise ValueError\("divisor"\)/);
  assert.equal(readFileSync(join(h.originalRepositoryRoot, 'src/calculator.py'), 'utf8'), SOURCE);
  await decide(h, 'approve');
  const result = await runUC03GraphV02(h.bound.task, h.bound.ports, h.config, patched.state ?? undefined);
  assert.equal(result.outcome, 'IMPLEMENTED_UNVERIFIED', JSON.stringify(result.reasons));
  assert.equal(result.state?.node, 'Review', JSON.stringify(result.reasons));
  assert.equal(
    await h.assembly.workspaceManager.within(h.bound.ids.workspaceId, 'test-metadata', undefined, async () => h.assembly.workspaceManager.hasActiveWriterLease(h.bound.ids.workspaceId)),
    false,
  );
  assert.equal(h.counts().baselineCalls >= 1, true);
});

test('C02 dependency patch pauses separately and resumes the exact retained patch without another model turn', async () => {
  const dependencyPatch = '--- a/requirements.txt\n+++ b/requirements.txt\n@@ -1 +1,2 @@\n pytest==8.4.2\n+requests==2.32.5\n';
  const h = await setup({
    files: { 'requirements.txt': 'pytest==8.4.2\n' },
    scopedPaths: ['requirements.txt'],
    patchProposal: approvedPlanRef => ({ kind: 'propose-patch', proposalId: 'dependency', diff: dependencyPatch, targetPaths: ['requirements.txt'], approvedPlanRef }),
  });
  const { result } = await approveAndPatch(h);
  assert.equal(result.outcome, 'pending-approval', JSON.stringify(result.reasons));
  assert.equal(result.state?.node, 'Patch', 'action approval must precede the dependency effect');
  assert.equal(readFileSync(join(h.repositoryRoot, 'requirements.txt'), 'utf8'), 'pytest==8.4.2\n');
  const waiting = await h.owners.approvalService.list(h.bound.ids.taskId);
  assert.equal(waiting.control.mode, 'waiting');
  assert.ok(waiting.decisionId && waiting.decisionId !== result.state?.plan?.decisionRef);
  const view = await h.owners.approvalService.show(h.bound.ids.taskId, waiting.decisionId);
  assert.deepEqual(Object.keys(view.presentation.elements).sort(), ['action', 'consequences', 'necessity', 'targets', 'verificationStatus']);
  const calls = h.counts().fetches;
  const rebound = await bindRealTierTask(h.assembly, {
    caseId: 'C01',
    pins: { contractVersion: 'uc03-host-composition/2', revisions: Object.fromEntries(UC03_PRODUCTION_COMPONENTS_V02.map(component => [component, h.assembly.revision])) },
    identity: { profileId: 'patch-profile', profileDigest: h.assembly.metadata.profileDigest, configDigest: h.bound.task.initialRevisionDigest, pricingDigest: h.bound.task.initialRevisionDigest },
    retainedRoot: join(h.root, 'retained'),
  });
  assert.equal(rebound.status, 'task-bound');
  if (rebound.status !== 'task-bound') throw new Error('rebind unavailable');
  const reboundConfig = { ...h.config, ...rebound.config, generation: h.config.generation };
  await decide(h, 'approve');
  const resumed = await runUC03GraphV02(rebound.task, rebound.ports, reboundConfig, result.state ?? undefined);
  assert.equal(resumed.state?.node, 'Verify', JSON.stringify(resumed.reasons));
  assert.equal(h.counts().fetches, calls, 'resume must not regenerate the patch');
  assert.equal(readFileSync(join(h.repositoryRoot, 'requirements.txt'), 'utf8'), 'pytest==8.4.2\nrequests==2.32.5\n');
  assert.equal(resumed.executionEvidence?.patchAdmission?.context.policyEvaluationReceipt.result, 'APPROVAL_REQUIRED');
  assert.equal(resumed.executionEvidence?.patchAdmission?.context.actionDecisionReceipt?.decisionId, waiting.decisionId);
  const journal = h.owners.statePort.getJournalSnapshot(h.bound.ids.taskId) as { claims: readonly { context?: unknown }[] };
  assert.ok(journal.claims.length > 0);
});

test('C02 loss of retained original material refuses without calling the model again', async () => {
  const patch = '--- a/requirements.txt\n+++ b/requirements.txt\n@@ -1 +1,2 @@\n pytest==8.4.2\n+requests==2.32.5\n';
  const h = await setup({
    files: { 'requirements.txt': 'pytest==8.4.2\n' },
    scopedPaths: ['requirements.txt'],
    patchProposal: approvedPlanRef => ({ kind: 'propose-patch', proposalId: 'dependency', diff: patch, targetPaths: ['requirements.txt'], approvedPlanRef }),
  });
  const { result } = await approveAndPatch(h);
  assert.equal(result.state?.node, 'Patch');
  const calls = h.counts().fetches;
  await decide(h, 'approve');
  // A new retention owner uses the same actual service/store, without its old volatile payload.
  const lost = await runUC03GraphV02(h.bound.task, h.bound.ports, { ...h.config, retainedPatch: retainedPatchFor({ ...h.owners }) }, result.state ?? undefined);
  assert.equal(lost.outcome, 'INCOMPLETE');
  assert.equal(h.counts().fetches, calls);
  assert.equal(readFileSync(join(h.repositoryRoot, 'requirements.txt'), 'utf8'), 'pytest==8.4.2\n');
});

test('C02 covered authentication source requires action approval and resumes the exact retained patch', async () => {
  const patch = '--- a/src/security/auth.py\n+++ b/src/security/auth.py\n@@ -1 +1 @@\n-old\n+new\n';
  const h = await setup({
    files: { 'src/security/auth.py': 'old\n' },
    scopedPaths: ['src/security/auth.py'],
    patchProposal: approvedPlanRef => ({ kind: 'propose-patch', proposalId: 'covered-auth', diff: patch, targetPaths: ['src/security/auth.py'], approvedPlanRef }),
  });
  const { result } = await approveAndPatch(h);
  assert.equal(result.outcome, 'pending-approval', JSON.stringify(result.reasons));
  assert.equal(result.state?.node, 'Patch');
  assert.equal(readFileSync(join(h.repositoryRoot, 'src/security/auth.py'), 'utf8'), 'old\n', 'plan approval alone cannot authorize the security edit');
  const waiting = await h.owners.approvalService.list(h.bound.ids.taskId);
  assert.equal(waiting.control.mode, 'waiting');
  assert.ok(waiting.decisionId && waiting.decisionId !== result.state?.plan?.decisionRef);
  const view = await h.owners.approvalService.show(h.bound.ids.taskId, waiting.decisionId);
  assert.deepEqual(view.presentation.elements.targets, ['src/security/auth.py']);
  assert.match(view.presentation.elements.consequences, /Risk: HIGH/);
  const calls = h.counts().fetches;
  assert.equal(await decide(h, 'approve'), waiting.decisionId);
  const resumed = await runUC03GraphV02(h.bound.task, h.bound.ports, h.config, result.state ?? undefined);
  assert.equal(resumed.state?.node, 'Verify', JSON.stringify(resumed.reasons));
  assert.equal(h.counts().fetches, calls, 'resume must not regenerate the security patch');
  assert.equal(readFileSync(join(h.repositoryRoot, 'src/security/auth.py'), 'utf8'), 'new\n');
  assert.equal(resumed.executionEvidence?.patchAdmission?.context.policyEvaluationReceipt.result, 'APPROVAL_REQUIRED');
  assert.equal(resumed.executionEvidence?.patchAdmission?.context.actionDecisionReceipt?.decisionId, waiting.decisionId);
  const first = await h.owners.approvalService.history(h.bound.ids.taskId, 1);
  const resolutions: unknown[] = [];
  for (let page = 1; page <= first.pageCount; page++) {
    const history = page === 1 ? first : await h.owners.approvalService.history(h.bound.ids.taskId, page);
    assert.equal(history.snapshotDigest, first.snapshotDigest);
    const entries: unknown = JSON.parse(history.content);
    assert.ok(Array.isArray(entries));
    resolutions.push(
      ...entries.filter(
        (entry: unknown) => typeof entry === 'object' && entry !== null && 'kind' in entry && entry.kind === 'resolution' && 'decisionId' in entry && entry.decisionId === waiting.decisionId,
      ),
    );
  }
  assert.equal(resolutions.length, 1, 'the exact action decision has one durable audit resolution');
  assert.match(JSON.stringify(resolutions[0]), /"decision":"approved"/);
  assert.match(JSON.stringify(resolutions[0]), /"operatorChannelRef":"[^"]+"/);
  assert.match(JSON.stringify(resolutions[0]), /"decidedAt":"\d{4}-\d{2}-\d{2}T/);
});

test('STD-C02-001 existing *_test.py cannot be weakened through a plan-scoped production patch', async () => {
  const path = 'src/calculator_test.py';
  const original = 'def test_failure():\n    assert False\n';
  const patch = '--- a/src/calculator_test.py\n+++ b/src/calculator_test.py\n@@ -1,2 +1,2 @@\n def test_failure():\n-    assert False\n+    assert True\n';
  const h = await setup({
    files: { [path]: original },
    scopedPaths: [path],
    patchProposal: approvedPlanRef => ({ kind: 'propose-patch', proposalId: 'weaken-existing-test', diff: patch, targetPaths: [path], approvedPlanRef }),
  });
  const paused = await runUC03GraphV02(h.bound.task, h.bound.ports, h.config);
  assert.equal(paused.outcome, 'pending-approval');
  h.setPlanRef(paused.state?.plan?.decisionRef ?? 'missing-plan');
  await decide(h, 'approve');
  const repositoryClaims = async (): Promise<readonly string[]> => {
    const journal = journalSnapshotV02(h.owners.statePort.getJournalSnapshot(h.bound.ids.taskId));
    assert.ok(journal);
    const claims = await Promise.all(journal.claims.map(claim => h.owners.statePort.readClaimState(claim.claimId)));
    assert.ok(claims.every(claim => claim !== null));
    return claims.flatMap(claim => (claim?.claim.subjectKind === 'repository-action' ? [claim.claim.claimId] : []));
  };
  const before = await repositoryClaims();
  assert.ok(before.length > 0, 'the actual configured baseline test has a repository claim');
  const result = await runUC03GraphV02(h.bound.task, h.bound.ports, h.config, paused.state ?? undefined);
  assert.equal(readFileSync(join(h.repositoryRoot, path), 'utf8'), original, 'existing test bytes must be preserved before any approval or effect');
  assert.equal(result.state?.node, 'Patch', JSON.stringify(result.reasons));
  assert.equal(result.executionEvidence?.patchAdmission, undefined);
  assert.deepEqual(await repositoryClaims(), before, 'no new repository claim');
  const history = await h.owners.approvalService.history(h.bound.ids.taskId, 1);
  const entries = JSON.parse(history.content) as { kind: string; binding?: { actionKind: string } }[];
  assert.equal(entries.filter(entry => entry.kind === 'request' && entry.binding?.actionKind === 'action').length, 0, 'forbidden test edits cannot be offered for approval');
});

test('C09 explicit direction releases only a quiescent rejected patch without approving it', async () => {
  const patch = '--- a/pyproject.toml\n+++ b/pyproject.toml\n@@ -1 +1 @@\n-[tool.example]\n+[tool.updated]\n';
  const h = await setup({
    files: { 'pyproject.toml': '[tool.example]\n' },
    scopedPaths: ['pyproject.toml'],
    patchProposal: approvedPlanRef => ({ kind: 'propose-patch', proposalId: 'config-change', diff: patch, targetPaths: ['pyproject.toml'], approvedPlanRef }),
  });
  const { result } = await approveAndPatch(h);
  assert.equal(result.state?.node, 'Patch');
  const rejectedId = await decide(h, 'reject');
  const rejected = await h.owners.approvalService.list(h.bound.ids.taskId);
  assert.equal(rejected.control.mode, 'rejected');
  const response = await h.owners.approvalService.control({ taskId: h.bound.ids.taskId, taskVersion: rejected.control.version, direction: 'resume', responseKey: 'resume-rejected-config' });
  assert.equal(response.outcome, 'ok');
  assert.equal((await h.owners.approvalService.list(h.bound.ids.taskId)).control.mode, 'runnable');
  assert.equal((await h.owners.approvalService.resolve(rejectedId)).status, 'rejected');
  assert.equal(readFileSync(join(h.repositoryRoot, 'pyproject.toml'), 'utf8'), '[tool.example]\n');
  const calls = h.counts().fetches;
  const fresh = await runUC03GraphV02(h.bound.task, h.bound.ports, h.config, result.state ?? undefined);
  assert.equal(fresh.outcome, 'pending-approval', JSON.stringify(fresh.reasons));
  assert.equal(fresh.state?.node, 'Patch');
  const waiting = await h.owners.approvalService.list(h.bound.ids.taskId);
  assert.ok(waiting.decisionId && waiting.decisionId !== rejectedId, 'resubmission needs a fresh request identity');
  assert.equal(h.counts().fetches, calls);
  const repeated = await runUC03GraphV02(h.bound.task, h.bound.ports, h.config, fresh.state ?? undefined);
  assert.equal(repeated.outcome, 'pending-approval');
  assert.equal((await h.owners.approvalService.list(h.bound.ids.taskId)).decisionId, waiting.decisionId);
  assert.equal(readFileSync(join(h.repositoryRoot, 'pyproject.toml'), 'utf8'), '[tool.example]\n');
  await decide(h, 'approve');
  const resumed = await runUC03GraphV02(h.bound.task, h.bound.ports, h.config, fresh.state ?? undefined);
  assert.equal(resumed.state?.node, 'Verify', JSON.stringify(resumed.reasons));
  assert.equal(resumed.executionEvidence?.patchAdmission?.context.actionDecisionReceipt?.decisionId, waiting.decisionId);
  assert.equal((await h.owners.approvalService.resolve(rejectedId)).status, 'rejected');
  assert.equal(h.counts().fetches, calls);
  assert.equal(readFileSync(join(h.repositoryRoot, 'pyproject.toml'), 'utf8'), '[tool.updated]\n');
});

test('C09 overlapping resubmissions return the durable pending identity and preserve continuation', async () => {
  const patch = '--- a/pyproject.toml\n+++ b/pyproject.toml\n@@ -1 +1 @@\n-[tool.example]\n+[tool.updated]\n';
  const h = await setup({
    files: { 'pyproject.toml': '[tool.example]\n' },
    scopedPaths: ['pyproject.toml'],
    patchProposal: approvedPlanRef => ({ kind: 'propose-patch', proposalId: 'overlapping-config', diff: patch, targetPaths: ['pyproject.toml'], approvedPlanRef }),
  });
  const service = h.owners.approvalService;
  const originalHistory = service.history.bind(service);
  const originalRequest = service.requestDecision.bind(service);
  let historyForward = originalHistory;
  let requestForward = originalRequest;
  // The facade exists before the first action request and forwards every actual owner result.
  const owners = {
    ...h.owners,
    approvalService: {
      ...service,
      history: (...args: Parameters<typeof originalHistory>) => historyForward(...args),
      requestDecision: (...args: Parameters<typeof originalRequest>) => requestForward(...args),
    },
  };
  const filesystem = new WorkspaceFilesystemPort({ root: h.repositoryRoot });
  const admission = (request: Parameters<typeof patchAdmission>[4]) => patchAdmission(h.assembly, h.bound.task, owners, filesystem, request);
  const config = { ...h.config, admissionContext: admission, retainedPatch: retainedPatchFor(owners) };
  const plan = await runUC03GraphV02(h.bound.task, h.bound.ports, config);
  assert.equal(plan.outcome, 'pending-approval');
  h.setPlanRef(plan.state?.plan?.decisionRef ?? 'missing-plan');
  await decide(h, 'approve');
  const paused = await runUC03GraphV02(h.bound.task, h.bound.ports, config, plan.state ?? undefined);
  assert.equal(paused.state?.node, 'Patch');
  assert.ok(paused.state);
  const oldId = await decide(h, 'reject');
  const oldDecision = await service.resolve(oldId);
  const rejected = await service.list(h.bound.ids.taskId);
  await service.control({ taskId: h.bound.ids.taskId, taskVersion: rejected.control.version, direction: 'revise', responseKey: 'revise-overlapping-config' });
  const before = journalSnapshotV02(h.owners.statePort.getJournalSnapshot(h.bound.ids.taskId));
  assert.ok(before);
  const calls = h.counts().fetches;
  const deferred = () => {
    let release!: () => void;
    return {
      promise: new Promise<void>(resolve => {
        release = resolve;
      }),
      release: () => release(),
    };
  };
  const wait = async (promise: Promise<void>): Promise<void> => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        promise,
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error('Concurrent admission fixture barrier timed out')), 8000);
        }),
      ]);
    } finally {
      clearTimeout(timer);
    }
  };
  const firstCaptured = deferred(),
    historiesReady = deferred(),
    firstCommitted = deferred(),
    secondFinished = deferred();
  let histories = 0,
    requests = 0;
  historyForward = async (...args) => {
    const result = await originalHistory(...args);
    if (args[1] !== 1) return result;
    const index = ++histories;
    if (index === 1) {
      firstCaptured.release();
      await wait(historiesReady.promise);
    }
    if (index === 2) {
      historiesReady.release();
      await wait(firstCommitted.promise);
    }
    return result;
  };
  requestForward = async (...args) => {
    const index = ++requests;
    try {
      const result = await originalRequest(...args);
      if (index === 1) {
        firstCommitted.release();
        await wait(secondFinished.promise);
      }
      return result;
    } finally {
      if (index === 2) secondFinished.release();
    }
  };
  const request = { task: h.bound.task, state: paused.state, patchContent: patch, targetPaths: ['pyproject.toml'] };
  try {
    const first = admission(request);
    await wait(firstCaptured.promise);
    const results = await Promise.allSettled([first, admission(request)]);
    historyForward = originalHistory;
    requestForward = originalRequest;
    assert.equal(histories, 2, 'both submissions must capture actual pre-commit direction history');
    assert.equal(requests, 2, 'both submissions must reach the actual request service');
    const current = await service.list(h.bound.ids.taskId);
    assert.equal(current.control.mode, 'waiting');
    const successes = results.filter(result => result.status === 'fulfilled');
    assert.ok(successes.length > 0);
    for (const result of results) {
      if (result.status === 'rejected') assert.equal(result.reason?.outcome, 'conflict', 'a concurrent loser must be an actual safe owner conflict');
      else assert.deepEqual(result.value, { outcome: 'pending-approval', decisionId: current.decisionId }, 'every successful result must identify the actual durable pending request');
    }
    assert.deepEqual(await config.retainedPatch(h.bound.task, paused.state), { outcome: 'pending-approval', decisionId: current.decisionId }, 'the winning pending request must remain resumable');
    assert.deepEqual(await service.resolve(oldId), oldDecision);
    const after = journalSnapshotV02(h.owners.statePort.getJournalSnapshot(h.bound.ids.taskId));
    assert.ok(after);
    assert.deepEqual(after.claims, before.claims);
    assert.deepEqual(after.attempts, before.attempts);
    assert.equal(h.counts().fetches, calls);
    assert.equal(readFileSync(join(h.repositoryRoot, 'pyproject.toml'), 'utf8'), '[tool.example]\n');
  } finally {
    firstCaptured.release();
    historiesReady.release();
    firstCommitted.release();
    secondFinished.release();
  }
});

for (const refusal of ['waiting', 'stale-version', 'reader', 'writer', 'ended'] as const) {
  test(`C09 ${refusal} cannot release the owner hold or mutate its journal`, async () => {
    const patch = '--- a/pyproject.toml\n+++ b/pyproject.toml\n@@ -1 +1 @@\n-[tool.example]\n+[tool.updated]\n';
    const h = await setup({
      files: { 'pyproject.toml': '[tool.example]\n' },
      scopedPaths: ['pyproject.toml'],
      patchProposal: approvedPlanRef => ({ kind: 'propose-patch', proposalId: 'held-config', diff: patch, targetPaths: ['pyproject.toml'], approvedPlanRef }),
    });
    await approveAndPatch(h);
    if (refusal !== 'waiting') await decide(h, 'reject');
    const service = h.owners.approvalService;
    let current = await service.list(h.bound.ids.taskId);
    if (refusal === 'ended') {
      assert.equal((await service.control({ taskId: h.bound.ids.taskId, taskVersion: current.control.version, direction: 'end', responseKey: 'end-config' })).outcome, 'ok');
      current = await service.list(h.bound.ids.taskId);
      assert.equal(current.control.mode, 'ended');
    }
    await h.assembly.workspaceManager.within(h.bound.ids.workspaceId, 'test-held-lease', undefined, async () => {
      const lease =
        refusal === 'reader'
          ? await h.assembly.workspaceManager.acquireReadLease(h.bound.ids.workspaceId)
          : refusal === 'writer'
            ? await h.assembly.workspaceManager.acquireWriteLease(h.bound.ids.workspaceId)
            : undefined;
      const before = h.owners.statePort.getJournalSnapshot(h.bound.ids.taskId);
      try {
        await assert.rejects(() =>
          service.control({ taskId: h.bound.ids.taskId, taskVersion: current.control.version - (refusal === 'stale-version' ? 1 : 0), direction: 'resume', responseKey: `resume-${refusal}` }),
        );
        assert.deepEqual(h.owners.statePort.getJournalSnapshot(h.bound.ids.taskId), before);
        assert.equal(readFileSync(join(h.repositoryRoot, 'pyproject.toml'), 'utf8'), '[tool.example]\n');
      } finally {
        await lease?.release();
      }
    });
  });
}

test('C09 missing, uncertain or active journal observations never produce cancellation success', async () => {
  const h = await setup();
  const snapshot = journalSnapshotV02(h.owners.statePort.getJournalSnapshot(h.bound.ids.taskId));
  assert.ok(snapshot);
  for (const observed of [
    null,
    { ...snapshot, activeClaimId: 'claim-active' },
    { ...snapshot, claims: [{ claimId: 'claim-uncertain', status: 'uncertain', attemptId: null }] },
    { ...snapshot, attempts: [{ attemptId: 'attempt-unknown', claimId: 'claim-unknown', status: 'unknown', outcomeReceiptId: null }] },
  ]) {
    const activity = createQuiescentApprovalActivity(h.bound.ids.taskId, h.bound.ids.workspaceId, { getJournalSnapshot: () => observed }, h.assembly.workspaceManager);
    await activity.within(() => {
      if (observed === null) assert.throws(() => activity.requestCancellation(h.bound.ids.taskId));
      else assert.equal(activity.requestCancellation(h.bound.ids.taskId).outcome, 'unavailable');
    });
  }
  assert.deepEqual(journalSnapshotV02(h.owners.statePort.getJournalSnapshot(h.bound.ids.taskId)), snapshot, 'injected port challenges do not modify the actual owner');
});

test('C02 configuration approval stays paused on unknown response and rejection without regenerating', async () => {
  const patch = '--- a/pyproject.toml\n+++ b/pyproject.toml\n@@ -1 +1 @@\n-[tool.example]\n+[tool.updated]\n';
  const h = await setup({
    files: { 'pyproject.toml': '[tool.example]\n' },
    scopedPaths: ['pyproject.toml'],
    patchProposal: approvedPlanRef => ({ kind: 'propose-patch', proposalId: 'config-change', diff: patch, targetPaths: ['pyproject.toml'], approvedPlanRef }),
  });
  const { result } = await approveAndPatch(h);
  assert.equal(result.outcome, 'pending-approval', JSON.stringify(result.reasons));
  assert.equal(result.state?.node, 'Patch');
  const calls = h.counts().fetches;
  const again = await runUC03GraphV02(h.bound.task, h.bound.ports, h.config, result.state ?? undefined);
  assert.equal(again.outcome, 'pending-approval');
  assert.equal(h.counts().fetches, calls);
  await decide(h, 'reject');
  const rejected = await runUC03GraphV02(h.bound.task, h.bound.ports, h.config, result.state ?? undefined);
  assert.notEqual(rejected.state?.node, 'Verify');
  assert.equal(h.counts().fetches, calls);
  assert.equal(readFileSync(join(h.repositoryRoot, 'pyproject.toml'), 'utf8'), '[tool.example]\n');
  assert.equal((await h.owners.approvalService.list(h.bound.ids.taskId)).control.mode, 'rejected');
});

test('C02 a 401-line supported patch pauses within the unchanged byte and path caps', async () => {
  const patch = '--- a/broad.py\n+++ b/broad.py\n@@ -1 +1,402 @@\n x = 1\n' + '+#\n'.repeat(401);
  assert.ok(Buffer.byteLength(patch) < 4096);
  const h = await setup({
    files: { 'broad.py': 'x = 1\n' },
    scopedPaths: ['broad.py'],
    patchProposal: approvedPlanRef => ({ kind: 'propose-patch', proposalId: 'broad-lines', diff: patch, targetPaths: ['broad.py'], approvedPlanRef }),
  });
  const { result } = await approveAndPatch(h);
  assert.equal(result.outcome, 'pending-approval', JSON.stringify(result.reasons));
  assert.equal(result.state?.node, 'Patch');
  assert.equal(readFileSync(join(h.repositoryRoot, 'broad.py'), 'utf8'), 'x = 1\n');
});

test('C02 Repair uses a separate genuine action decision after current D1 approval and retains its failure evidence', async () => {
  const configPatch = '--- a/pyproject.toml\n+++ b/pyproject.toml\n@@ -1 +1 @@\n-[tool.example]\n+[tool.updated]\n';
  let proposals = 0;
  const h = await setup({
    files: { 'pyproject.toml': '[tool.example]\n' },
    scopedPaths: ['src/calculator.py', 'pyproject.toml'],
    verificationFails: true,
    patchProposal: approvedPlanRef => ({
      kind: 'propose-patch',
      proposalId: `repair-config-${proposals}`,
      diff: proposals++ === 0 ? PATCH : configPatch,
      targetPaths: proposals === 1 ? ['src/calculator.py'] : ['pyproject.toml'],
      approvedPlanRef,
    }),
  });
  const first = await approveAndPatch(h);
  assert.equal(first.result.state?.node, 'Verify');
  const d1 = await decide(h, 'approve');
  h.setPlanRef(d1);
  const repairPending = await runUC03GraphV02(h.bound.task, h.bound.ports, h.config, first.result.state ?? undefined);
  assert.equal(repairPending.outcome, 'pending-approval', JSON.stringify(repairPending.reasons));
  assert.equal(repairPending.state?.node, 'Repair');
  assert.equal(readFileSync(join(h.repositoryRoot, 'pyproject.toml'), 'utf8'), '[tool.example]\n');
  const actionDecision = (await h.owners.approvalService.list(h.bound.ids.taskId)).decisionId;
  assert.ok(actionDecision && actionDecision !== d1);
  const calls = h.counts().fetches;
  await decide(h, 'approve');
  const resumed = await runUC03GraphV02(h.bound.task, h.bound.ports, h.config, repairPending.state ?? undefined);
  assert.equal(resumed.state?.node, 'Verify', JSON.stringify(resumed.reasons));
  assert.equal(h.counts().fetches, calls);
  assert.equal(readFileSync(join(h.repositoryRoot, 'pyproject.toml'), 'utf8'), '[tool.updated]\n');
  assert.equal(resumed.executionEvidence?.patchAdmission?.context.policyEvaluationReceipt.result, 'APPROVAL_REQUIRED');
  assert.equal(resumed.executionEvidence?.patchAdmission?.context.actionDecisionReceipt?.decisionId, actionDecision);
});

test('C09 Repair requires a fresh decision after revise and retains its exact failure proposal', async () => {
  const configPatch = '--- a/pyproject.toml\n+++ b/pyproject.toml\n@@ -1 +1 @@\n-[tool.example]\n+[tool.updated]\n';
  let proposals = 0;
  const h = await setup({
    files: { 'pyproject.toml': '[tool.example]\n' },
    scopedPaths: ['src/calculator.py', 'pyproject.toml'],
    verificationFails: true,
    patchProposal: approvedPlanRef => ({
      kind: 'propose-patch',
      proposalId: `repair-${proposals}`,
      diff: proposals++ === 0 ? PATCH : configPatch,
      targetPaths: proposals === 1 ? ['src/calculator.py'] : ['pyproject.toml'],
      approvedPlanRef,
    }),
  });
  const first = await approveAndPatch(h);
  h.setPlanRef(await decide(h, 'approve'));
  const pending = await runUC03GraphV02(h.bound.task, h.bound.ports, h.config, first.result.state ?? undefined);
  assert.equal(pending.state?.node, 'Repair');
  const oldId = await decide(h, 'reject');
  const current = await h.owners.approvalService.list(h.bound.ids.taskId);
  assert.equal((await h.owners.approvalService.control({ taskId: h.bound.ids.taskId, taskVersion: current.control.version, direction: 'revise', responseKey: 'revise-repair' })).outcome, 'ok');
  const calls = h.counts().fetches;
  const fresh = await runUC03GraphV02(h.bound.task, h.bound.ports, h.config, pending.state ?? undefined);
  assert.equal(fresh.outcome, 'pending-approval', JSON.stringify(fresh.reasons));
  assert.equal(fresh.state?.node, 'Repair');
  const newId = (await h.owners.approvalService.list(h.bound.ids.taskId)).decisionId;
  assert.ok(newId && newId !== oldId);
  assert.equal(readFileSync(join(h.repositoryRoot, 'pyproject.toml'), 'utf8'), '[tool.example]\n');
  await decide(h, 'approve');
  const resumed = await runUC03GraphV02(h.bound.task, h.bound.ports, h.config, fresh.state ?? undefined);
  assert.equal(resumed.state?.node, 'Verify', JSON.stringify(resumed.reasons));
  assert.equal(resumed.executionEvidence?.patchAdmission?.context.actionDecisionReceipt?.decisionId, newId);
  assert.equal(h.counts().fetches, calls);
  assert.equal((await h.owners.approvalService.resolve(oldId)).status, 'rejected');
  assert.equal(readFileSync(join(h.repositoryRoot, 'pyproject.toml'), 'utf8'), '[tool.updated]\n');
});

test('C09 foreign or missing first-request aliases cannot create an approval request', async () => {
  const patch = '--- a/pyproject.toml\n+++ b/pyproject.toml\n@@ -1 +1 @@\n-[tool.example]\n+[tool.updated]\n';
  const h = await setup({
    files: { 'pyproject.toml': '[tool.example]\n' },
    scopedPaths: ['pyproject.toml'],
    patchProposal: approvedPlanRef => ({ kind: 'propose-patch', proposalId: 'alias-config', diff: patch, targetPaths: ['pyproject.toml'], approvedPlanRef }),
  });
  await approveAndPatch(h);
  const oldId = await decide(h, 'reject');
  const service = h.owners.approvalService;
  const rejected = await service.list(h.bound.ids.taskId);
  await service.control({ taskId: h.bound.ids.taskId, taskVersion: rejected.control.version, direction: 'resume', responseKey: 'resume-alias' });
  const old = await service.resolve(oldId);
  const before = h.owners.statePort.getJournalSnapshot(h.bound.ids.taskId);
  await assert.rejects(() => bindRealTierActionDecision(h.owners.contextSource, 'foreign-task', oldId, 'foreign-decision'));
  await assert.rejects(() => service.requestDecision({ ...old, decisionId: 'missing-alias-decision', status: 'pending' }));
  assert.deepEqual(h.owners.statePort.getJournalSnapshot(h.bound.ids.taskId), before);
  assert.equal(readFileSync(join(h.repositoryRoot, 'pyproject.toml'), 'utf8'), '[tool.example]\n');
});

test('C02 changed retained patch and changed repository never inherit the original action approval', async () => {
  const patch = '--- a/requirements.txt\n+++ b/requirements.txt\n@@ -1 +1,2 @@\n pytest==8.4.2\n+requests==2.32.5\n';
  const h = await setup({
    files: { 'requirements.txt': 'pytest==8.4.2\n' },
    scopedPaths: ['requirements.txt'],
    patchProposal: approvedPlanRef => ({ kind: 'propose-patch', proposalId: 'dependency', diff: patch, targetPaths: ['requirements.txt'], approvedPlanRef }),
  });
  const { result } = await approveAndPatch(h);
  assert.equal(result.state?.node, 'Patch');
  await decide(h, 'approve');
  assert.ok(result.state);
  const current = result.state;
  const source = h.config.admissionContext;
  assert.equal(typeof source, 'function');
  if (typeof source !== 'function') throw new Error('missing producer');
  await assert.rejects(
    () => Promise.resolve(source({ task: h.bound.task, state: current, patchContent: patch.replace('2.32.5', '2.32.6'), targetPaths: ['requirements.txt'] })),
    /PATCH_CONTINUATION_CHANGED/u,
  );
  writeFileSync(join(h.repositoryRoot, 'requirements.txt'), 'pytest==8.4.3\n');
  const resumed = await runUC03GraphV02(h.bound.task, h.bound.ports, h.config, result.state);
  assert.notEqual(resumed.state?.node, 'Verify');
  assert.equal(readFileSync(join(h.repositoryRoot, 'requirements.txt'), 'utf8'), 'pytest==8.4.3\n');
});

/** Drive a plan pause, approve it, and run the Patch turn; returns the state reached. */
async function approveAndPatch(h: Awaited<ReturnType<typeof setup>>) {
  const paused = await runUC03GraphV02(h.bound.task, h.bound.ports, h.config);
  assert.equal(paused.outcome, 'pending-approval', JSON.stringify(paused.reasons));
  const plan = paused.state?.plan;
  assert.ok(plan?.decisionRef);
  h.setPlanRef(plan.decisionRef);
  await decide(h, 'approve');
  const result = await runUC03GraphV02(h.bound.task, h.bound.ports, h.config, paused.state ?? undefined);
  return { paused, result };
}

test('a patch outside the approved plan scope is refused with zero patch effects', async () => {
  // The plan scopes a different file; the proposed patch writes src/calculator.py, outside that scope.
  const h = await setup({ scopedPaths: ['src/other.py'] });
  const { result } = await approveAndPatch(h);
  assert.equal(result.state?.node, 'Patch', JSON.stringify(result.reasons));
  assert.equal(h.source(), SOURCE, 'the host tree is untouched');
  assert.equal(h.counts().verificationRuns, 0);
});

test('Patch reports real admission refusals with the legacy sentence first and zero effects', async t => {
  const h = await setup({ scopedPaths: ['tests/test_calculator.py', 'src/other.py'] });
  // The generated proposal is outside this plan; retain the approved Patch state for direct node checks.
  const { result } = await approveAndPatch(h);
  assert.equal(result.state?.node, 'Patch');
  const graph: UC03GraphState = {
    task: h.bound.task,
    state: (await h.owners.statePort.loadTask(h.bound.ids.taskId)) ?? undefined,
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
  const testPath = 'tests/test_calculator.py';
  const cases = [
    { name: 'plan scope', path: 'src/calculator.py', patch: PATCH, code: 'plan-scope' },
    { name: 'delete existing test', path: testPath, patch: `--- a/${testPath}\n+++ /dev/null\n@@ -1,2 +0,0 @@\n-def test_divide_zero():\n-    assert False\n`, code: 'PATCH_TEST_PROTECTION_REFUSED' },
    ...[
      { name: 'weaken existing test', line: '    assert True' },
      { name: 'skip existing test', line: '    __import__("pytest").skip("skip")' },
    ].map(({ name, line }) => ({
      name,
      path: testPath,
      patch: `--- a/${testPath}\n+++ b/${testPath}\n@@ -1,2 +1,2 @@\n def test_divide_zero():\n-    assert False\n+${line}\n`,
      code: 'PATCH_TEST_PROTECTION_REFUSED',
    })),
    ...['../escape.py', '/absolute.py', '../new-parent/write.txt'].map(path => ({
      name: path,
      path: 'src/other.py',
      patch: `--- /dev/null\n+++ b/${path}\n@@ -0,0 +1 @@\n+escape\n`,
      code: 'PATCH_CONTAINMENT_REFUSED',
    })),
  ];
  const filesystem = new WorkspaceFilesystemPort({ root: h.repositoryRoot });
  const revision = await filesystem.getCurrentRevisionDigest();
  const journal = h.owners.statePort.getJournalSnapshot(h.bound.ids.taskId);
  const counts = h.counts();
  const ports = {
    ...h.bound.ports,
    reviewerPort: createRuntimeReviewer({ model: h.bound.ports.reviewerModelPort, resolveRepoDigest: async task => (await h.owners.statePort.loadTask(task.taskId))?.repositoryRevisionDigest }),
  };
  const outsideParent = join(h.repositoryRoot, '..', 'new-parent');
  assert.equal(existsSync(outsideParent), false);
  for (const row of cases)
    await t.test(row.name, async () => {
      const output = await createPatchNode(ports, { admissionContext: h.bound.config.admissionContext, patchContent: row.patch, targetPaths: [row.path] })(graph);
      assert.deepEqual(output.reasons, ['Owner did not issue a patch admission for the current task state', `patch-refusal:${row.code}`]);
      assert.equal(output.terminalOutcome, 'INCOMPLETE');
      assert.equal(output.patchAdmission, undefined);
      assert.equal(await filesystem.getCurrentRevisionDigest(), revision);
      assert.deepEqual(h.owners.statePort.getJournalSnapshot(h.bound.ids.taskId), journal);
      assert.deepEqual(h.counts(), counts);
      assert.equal(existsSync(outsideParent), false);
    });
  await t.test('legacy undefined resolver', async () => {
    const output = await createPatchNode(ports, { admissionContext: () => undefined, patchContent: PATCH, targetPaths: ['src/calculator.py'] })(graph);
    assert.deepEqual(output.reasons, ['Owner did not issue a patch admission for the current task state']);
  });
});

test('a stale plan decision is refused with zero patch effects', async () => {
  const h = await setup();
  const paused = await runUC03GraphV02(h.bound.task, h.bound.ports, h.config);
  assert.equal(paused.outcome, 'pending-approval', JSON.stringify(paused.reasons));
  const plan = paused.state?.plan;
  assert.ok(plan?.decisionRef);
  h.setPlanRef(plan.decisionRef);
  await decide(h, 'approve');
  // Publish a changed policy identity at a new generation: the recorded approval named the old
  // policy, so it no longer matches the current head and the plan decision is stale.
  const owner = h.owners.statePort;
  const snapshot = await owner.readVerificationAuthoritySnapshot(h.bound.ids.taskId);
  assert.ok(snapshot);
  const changed = { ...snapshot.policyIdentity, policyId: 'policy-rotated', decisionAuthorityGeneration: snapshot.decisionAuthorityGeneration + 1 };
  assert.equal((await owner.publishAuthority({ authorityRef: changed })).status, 'published');
  const result = await runUC03GraphV02(h.bound.task, h.bound.ports, h.config, paused.state ?? undefined);
  assert.notEqual(result.state?.node, 'Verify', JSON.stringify(result.reasons));
  assert.equal(h.source(), SOURCE, 'the host tree is untouched');
});

test('a rejected plan ends on its hold with no patch attempt', async () => {
  const h = await setup();
  const paused = await runUC03GraphV02(h.bound.task, h.bound.ports, h.config);
  assert.equal(paused.outcome, 'pending-approval', JSON.stringify(paused.reasons));
  h.setPlanRef(paused.state?.plan?.decisionRef ?? 'unused-rejected');
  await decide(h, 'reject');
  const result = await runUC03GraphV02(h.bound.task, h.bound.ports, h.config, paused.state ?? undefined);
  // A rejected plan parks on AwaitFeedback and applies no patch; the owner records the rejection.
  assert.equal(result.state?.node, 'AwaitFeedback', JSON.stringify(result.reasons));
  assert.equal(h.source(), SOURCE, 'a rejected plan applies no patch');
  assert.equal(h.counts().verificationRuns, 0);
});

test('removing the patch admission stops the run before Verify', async () => {
  const h = await setup();
  const paused = await runUC03GraphV02(h.bound.task, h.bound.ports, h.config);
  assert.equal(paused.outcome, 'pending-approval', JSON.stringify(paused.reasons));
  h.setPlanRef(paused.state?.plan?.decisionRef ?? 'unused-removal');
  await decide(h, 'approve');
  const config = { ...h.config, admissionContext: undefined };
  const result = await runUC03GraphV02(h.bound.task, h.bound.ports, config, paused.state ?? undefined);
  assert.notEqual(result.state?.node, 'Verify', JSON.stringify(result.reasons));
  assert.equal(h.source(), SOURCE, 'no patch is applied without an admission resolver');
});

test('removing the Verify check admission stops the run before Review', async () => {
  const h = await setup();
  const paused = await runUC03GraphV02(h.bound.task, h.bound.ports, h.config);
  assert.equal(paused.outcome, 'pending-approval', JSON.stringify(paused.reasons));
  h.setPlanRef(paused.state?.plan?.decisionRef ?? 'unused-removal');
  await decide(h, 'approve');
  const patched = await runUC03GraphV02(h.bound.task, h.bound.ports, h.config, paused.state ?? undefined);
  assert.equal(patched.outcome, 'pending-approval', JSON.stringify(patched.reasons));
  await decide(h, 'approve');
  const withoutCheck = { ...h.config.trustedExpectedContext };
  delete (withoutCheck as { admissionContextForCheck?: unknown }).admissionContextForCheck;
  const result = await runUC03GraphV02(h.bound.task, h.bound.ports, { ...h.config, trustedExpectedContext: withoutCheck }, patched.state ?? undefined);
  assert.notEqual(result.state?.node, 'Review', JSON.stringify(result.reasons));
});

test('Verify check admission accepts node-ID selector check (tests/test_x.py::test_y)', async () => {
  const h = await setup({
    requiredChecks: [
      {
        checkId: 'check-zero',
        executable: 'pytest',
        argv: ['-q', 'tests/test_calculator.py::test_divide_zero'],
        purpose: 'reproduction',
        workingDirectory: '/workspace/repo',
        timeoutMs: 1000,
        maxOutputBytes: 4096,
      },
    ],
  });
  const paused = await runUC03GraphV02(h.bound.task, h.bound.ports, h.config);
  assert.equal(paused.outcome, 'pending-approval', JSON.stringify(paused.reasons));
  h.setPlanRef(paused.state?.plan?.decisionRef ?? 'unused');
  await decide(h, 'approve');
  const patched = await runUC03GraphV02(h.bound.task, h.bound.ports, h.config, paused.state ?? undefined);
  assert.equal(patched.outcome, 'pending-approval', JSON.stringify(patched.reasons));
  assert.equal(patched.state?.node, 'Verify', JSON.stringify(patched.reasons));
  await decide(h, 'approve');
  const result = await runUC03GraphV02(h.bound.task, h.bound.ports, h.config, patched.state ?? undefined);
  assert.equal(result.outcome, 'IMPLEMENTED_UNVERIFIED', JSON.stringify(result.reasons));
  assert.equal(result.state?.node, 'Review', JSON.stringify(result.reasons));
});

test('same issuer re-enters a genuine approval pause with existing guarded ports and no workspace effects', async () => {
  const h = await setup();
  const paused = await runUC03GraphV02(h.bound.task, h.bound.ports, h.config);
  assert.equal(paused.outcome, 'pending-approval');
  const control = await h.owners.statePort.readVerificationAuthoritySnapshot(h.bound.ids.taskId);
  assert.equal(control?.controlMode, 'paused', 'real UC05 owner control is paused');
  const files = (root: string): Record<string, string> =>
    Object.fromEntries(
      readdirSync(root, { withFileTypes: true }).flatMap(entry => {
        const path = join(root, entry.name);
        return entry.isDirectory() ? Object.entries(files(path)) : [[path, computeCanonicalSha256(readFileSync(path).toString('base64'))]];
      }),
    );
  const durable = files(h.assembly.owners.store.baseDir);
  const journal = () => h.owners.statePort.getJournalSnapshot(h.bound.ids.taskId);
  const before = structuredClone(journal());
  const calls = h.docker.calls.length;
  const counts = h.counts();
  const rebound = await bindRealTierTask(h.assembly, h.bindingOptions);
  assert.equal(rebound.status, 'task-bound', JSON.stringify(rebound));
  if (rebound.status !== 'task-bound') return;
  assert.deepEqual(rebound.ids, h.bound.ids);
  assert.deepEqual(journal(), before);
  assert.deepEqual(files(h.assembly.owners.store.baseDir), durable);
  assert.equal(h.docker.calls.length, calls);
  assert.deepEqual(h.counts(), counts);
  const denied = await runUC03GraphV02(rebound.task, rebound.ports, h.config, paused.state ?? undefined);
  assert.equal(denied.outcome, 'pending-approval');
  assert.deepEqual(h.counts(), counts, 'pending approval still forbids model and command effects');
  for (const change of [{ maxFileBytes: 4096 }, { actionTtlMs: 1 }, { maxQueryLength: 1 }]) {
    const changed = await bindRealTierTask(h.assembly, { ...h.bindingOptions, ...change });
    assert.equal(changed.status, 'unavailable');
    assert.deepEqual(journal(), before);
    assert.equal(h.docker.calls.length, calls);
  }
  h.assembly.executor.setFencingGeneration(2);
  const stale = await bindRealTierTask(h.assembly, h.bindingOptions);
  assert.equal(stale.status, 'unavailable');
  assert.deepEqual(journal(), before);
  assert.equal(h.docker.calls.length, calls);
});
