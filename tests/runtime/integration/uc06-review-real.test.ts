/**
 * UC-06 T011 integrated review verification (`SC-001`–`SC-004`).
 * - Offline tests verify pre-flight credential/endpoint pinning, `realTierReviewerAdmission` context binding,
 *   and real durable owner (`DurableStatePortV02`, `DurableApprovalStore`, `DurableReviewEvidenceStore`)
 *   routing through Repair -> Deliver without mock fallback.
 * - Real-tier test (`UC06_RUN_REAL_INTEGRATION=1` + `UC03_REAL_TIER_PROFILE` + `ANTHROPIC_API_KEY`) runs
 *   actual `resolveRealTierAssembly`, real Docker container verification, real owners, and live LLM provider.
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createServer } from 'node:http';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createServer as createNetServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { computeCanonicalSha256 as hash, type ReviewResult } from '../../../src/contracts/foundation/uc03.ts';
import { createDeepSeekTransport } from '../../../src/foundation/deepseek-transport.ts';
import { observeDockerReadiness } from '../../../src/foundation/docker-readiness.ts';
import { structuredSpawn } from '../../../src/foundation/docker-spawn.ts';
import { createWorkspaceProvisioner, provisionWorkspace, type WorkspaceProvisioningCapability } from '../../../src/foundation/docker-workspace-provisioning.ts';
import { WorkspaceFilesystemPort } from '../../../src/foundation/host-filesystem-port.ts';
import { reviewerContextDigest } from '../../../src/foundation/reviewer.ts';
import { createDurableReviewEvidenceStore } from '../../../src/persistence/adapters/review-evidence-store.ts';
import { gitHead } from '../../../src/runtime/git-head.ts';
import { createHostCoderGeneration } from '../../../src/runtime/host-coder.ts';
import { resolveRealTierAssembly } from '../../../src/runtime/real-tier-assembly.ts';
import { HOST_OPERATOR_ENV, lifecycleSectionOf, loadOperatorProvisioning } from '../../../src/runtime/real-tier-host-operator.ts';
import { bindRealTierTask } from '../../../src/runtime/real-tier-task-binding.ts';
import { currentReviewAuthority } from '../../../src/uc03/verification-review-authority.ts';
import { UC03_PRODUCTION_COMPONENTS_V02 } from '../../../src/uc03/graph-types-v02.ts';
import { runUC03GraphV02 } from '../../../src/uc03/graph-v02.ts';
import { sha256Text } from '../../../src/uc01/contracts.ts';
import { createVolumeSpawn } from '../support/docker-volume-spawn.ts';
import { createGroqCompatFetch } from '../support/review/groq-compat-fetch.ts';
import { attachRealBoundReviewConfig, approveConsole } from '../support/review/real-bound-review.ts';
import { judgeC16Report } from './uc03-success-real-c16.ts';

const SOURCE = 'def divide(a, b):\n    return a / b\n';
const TEST_SOURCE = ['import pytest', 'from src.calculator import divide', '', 'def test_divide_zero():', '    with pytest.raises(ValueError):', '        divide(1, 0)', ''].join('\n');
const CONVENTIONS = [
  '# Repository Conventions',
  '1. Return "accepted" with empty findings once divide(a, b) raises ValueError for zero divisor and pytest passes.',
  '2. Required checks already ran and passed against head; do not speculate about external callers.',
  '3. Cite only valid evidenceRef ("source-current" or "convention-current") and changed "+" lines when reporting findings.',
].join('\n');
const PATCH_V1 = '--- a/src/calculator.py\n+++ b/src/calculator.py\n@@ -1,2 +1,4 @@\n def divide(a, b):\n+    if b == 0:\n+        raise ValueError("divisor")\n     return a / b\n';
const PATCH_V2 =
  '--- a/src/calculator.py\n+++ b/src/calculator.py\n@@ -1,4 +1,4 @@\n def divide(a, b):\n     if b == 0:\n-        raise ValueError("divisor")\n+        raise ValueError("divisor must be non-zero")\n     return a / b\n';

async function seedPythonCase(root: string, caseId: string) {
  const repositoryRoot = join(root, 'repository');
  const retainedRoot = join(root, 'retained');
  const workingCopyRoot = join(root, 'work');
  const stateRoot = join(root, 'state');
  mkdirSync(join(repositoryRoot, 'src'), { recursive: true });
  mkdirSync(join(repositoryRoot, 'tests'), { recursive: true });
  mkdirSync(join(root, 'outside'), { recursive: true });
  mkdirSync(join(root, 'artifacts'), { recursive: true });
  mkdirSync(retainedRoot, { recursive: true });
  mkdirSync(workingCopyRoot, { recursive: true });
  writeFileSync(join(repositoryRoot, 'src/calculator.py'), SOURCE);
  writeFileSync(join(repositoryRoot, 'tests/test_calculator.py'), TEST_SOURCE);
  writeFileSync(join(repositoryRoot, 'CONVENTIONS.md'), CONVENTIONS);
  const initialRepoDigest = await new WorkspaceFilesystemPort({ root: repositoryRoot }).getCurrentRevisionDigest();
  const task = {
    taskId: `task-${caseId.toLowerCase()}`,
    repositoryId: `repo-${caseId.toLowerCase()}`,
    initialRevisionDigest: initialRepoDigest,
    goal: 'Fix divide(a, b) in src/calculator.py so b == 0 raises ValueError',
    observedBehavior: 'ZeroDivisionError when b == 0',
    expectedBehavior: 'ValueError raised when b == 0; division preserved for non-zero b',
    reproduction: 'pytest -q tests/test_calculator.py',
    acceptanceCriteria: ['divide(1, 0) raises ValueError', 'pytest -q tests/test_calculator.py exits 0'],
    constraints: ['Only edit src/calculator.py; keep changes minimal and clean'],
    requiredChecks: [
      { checkId: 'check-zero', executable: 'pytest', argv: ['-q', 'tests/test_calculator.py'], purpose: 'reproduction', workingDirectory: '/workspace/repo', timeoutMs: 15000, maxOutputBytes: 16384 },
    ],
    limits: { timeoutMs: 15000, maxOutputBytes: 16384, maxCpuCores: 1, maxMemoryBytes: 536870912, maxPids: 64 },
    budgetLimits: { maxReplanCount: 3, maxTokens: 200000, maxCostUsd: 5000, maxRepairAttempts: 2, maxReviewIterations: 2 },
    configId: `cfg-${caseId.toLowerCase()}`,
    configVersion: '1.0.0',
  };
  const doc = JSON.stringify({ task, repositoryRoot: 'repository' });
  const fixturePath = join(root, 'case.json');
  const catalogPath = join(root, 'catalog.json');
  writeFileSync(fixturePath, doc);
  writeFileSync(catalogPath, JSON.stringify({ catalog: [{ caseId, fixturePath, fixtureDigest: sha256Text(doc), initialRepositoryDigest: initialRepoDigest.slice(7) }] }));
  return { repositoryRoot, retainedRoot, workingCopyRoot, stateRoot, initialRepoDigest, catalogPath };
}

test('T011 prerequisite gate: missing API key or unpinned endpoint refuses before network dispatch', async () => {
  assert.throws(
    () =>
      createDeepSeekTransport({
        apiKey: '',
        endpoint: 'https://api.groq.com/openai/v1/messages',
        pricing: { inputRate: 0, outputRate: 0, cacheRate: 0, overheadRate: 0, denominator: 1 },
      }),
    /INVALID_CREDENTIAL/,
  );

  assert.throws(
    () =>
      createDeepSeekTransport({
        apiKey: 'valid-key-format-token-1234567890',
        endpoint: 'https://api.groq.com/openai/v1/chat',
        pricing: { inputRate: 0, outputRate: 0, cacheRate: 0, overheadRate: 0, denominator: 1 },
      }),
    /INVALID_ENDPOINT/,
  );
});

test('T011 real-owner bound review: realTierReviewerAdmission binds reviewContext and repairs route cleanly to Deliver', async () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'uc06-t011-owner-')));
  let approvedPlanRef = 'placeholder';
  let cursor = 0;
  let reviews = 0;
  const server = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    const body = Buffer.concat(chunks).toString('utf8');
    let payload: Record<string, unknown>;
    if (body.includes('Review the supplied candidate') || body.includes('final-review')) {
      reviews += 1;
      const finding: ReviewResult['findings'][number] = {
        file: 'src/calculator.py',
        line: 3,
        side: 'new',
        severity: 'warning',
        message: 'Clarify zero-divisor message',
        evidenceRef: 'source-current',
      };
      payload = reviews === 1 ? { status: 'findings', findings: [finding] } : { status: 'accepted', findings: [] };
    } else {
      cursor += 1;
      if (cursor === 1) payload = { kind: 'inspect', proposalId: 'ins-1', operation: 'read_file', args: { path: 'src/calculator.py' } };
      else if (cursor === 2)
        payload = {
          kind: 'propose-plan',
          proposalId: 'plan-1',
          diagnosis: 'Unchecked zero divisor',
          strategy: 'Raise ValueError on b == 0',
          suspectedLocations: ['src/calculator.py'],
          scopedPaths: ['src/calculator.py'],
          evidenceRefs: ['src/calculator.py'],
        };
      else if (cursor === 3) payload = { kind: 'propose-patch', proposalId: 'patch-1', diff: PATCH_V1, targetPaths: ['src/calculator.py'], approvedPlanRef };
      else payload = { kind: 'propose-patch', proposalId: 'repair-1', diff: PATCH_V2, targetPaths: ['src/calculator.py'], approvedPlanRef };
    }
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(
      JSON.stringify({
        id: `msg-t011-${cursor}-${reviews}`,
        type: 'message',
        role: 'assistant',
        model: 'deepseek/deepseek-v4.1-flash',
        content: [{ type: 'text', text: JSON.stringify(payload) }],
        stop_reason: 'end_turn',
        usage: { input_tokens: 100, output_tokens: 45 },
      }),
    );
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  const endpoint = `http://127.0.0.1:${address.port}/v1/messages`;

  try {
    const caseId = 'T011-OWNER';
    const seeded = await seedPythonCase(dir, caseId);
    const profilePath = join(dir, 'outside', 'profile.json');
    writeFileSync(
      profilePath,
      JSON.stringify({
        schema: 'uc03-real-tier-profile/1',
        campaignId: 'uc06-t011-campaign',
        stateRoot: seeded.stateRoot,
        provider: { endpoint, allowInsecureHttp: true, model: 'deepseek/deepseek-v4.1-flash', mode: 'nonstreaming', timeoutMs: 30000, endpointDigestKey: sha256Text('t011-endpoint-key') },
        pricing: { pricingId: 't011-pricing', inputRate: 1, outputRate: 2, cacheRate: 1, overheadRate: 0, denominator: 1 },
        runLimits: { perRunInputTokens: 200000, perRunOutputTokens: 50000 },
        limits: {
          totalModelCalls: 16,
          inputTokensPerRequest: 32768,
          outputTokensPerRequest: 8192,
          providerTimeoutMs: 30000,
          activeExecutionMs: 120000,
          repairs: 2,
          reviewerIterations: 2,
          materialReplans: 3,
          commandTimeoutMs: 60000,
          outputBytes: 65536,
          memoryBytes: 536870912,
          cpus: 1,
          processes: 64,
        },
        image: { label: 'uc03-pytest:real-tier', imageId: hash('uc06-t011-image'), base: `python:3.12-alpine@sha256:${sha256Text('uc06-t011-base')}`, platform: 'linux/amd64', user: '1000:1000' },
        catalog: { path: seeded.catalogPath },
        artifacts: { retainRoot: join(dir, 'artifacts'), retainRawStreams: false },
        approvalPolicy: { profileVersion: 'real-tier-2026-11-14' },
      }),
    );

    const repoState: { root?: string } = {};
    const docker = createVolumeSpawn(undefined, {
      onExec: async args => {
        if (args.includes('pytest')) {
          const calc = repoState.root && existsSync(join(repoState.root, 'src/calculator.py')) ? readFileSync(join(repoState.root, 'src/calculator.py'), 'utf8') : SOURCE;
          return calc !== SOURCE ? { exitCode: 0, stdout: '1 passed', stderr: '', timedOut: false } : { exitCode: 1, stdout: 'FAILED', stderr: '', timedOut: false };
        }
        return undefined;
      },
    });
    const assembly = resolveRealTierAssembly({
      env: { ...process.env, UC03_REAL_TIER_PROFILE: profilePath, ANTHROPIC_API_KEY: 't011-test-token-1234567890' },
      stateRoot: seeded.stateRoot,
      revision: 'a'.repeat(40),
      spawn: docker.spawn,
      host: docker.host,
    });
    assert.equal(assembly.status, 'assembly-ready', JSON.stringify(assembly));
    if (assembly.status !== 'assembly-ready') throw new Error('assembly unavailable');
    const pins = { contractVersion: 'uc03-host-composition/2', revisions: Object.fromEntries(UC03_PRODUCTION_COMPONENTS_V02.map(c => [c, assembly.revision])) };
    const identity = { profileId: 't011-owner-profile', profileDigest: assembly.metadata.profileDigest, configDigest: seeded.initialRepoDigest, pricingDigest: seeded.initialRepoDigest };
    const bound = await bindRealTierTask(assembly, { caseId, pins, identity, workingCopyRoot: seeded.workingCopyRoot, retainedRoot: seeded.retainedRoot });
    assert.equal(bound.status, 'task-bound', JSON.stringify(bound));
    if (bound.status !== 'task-bound') throw new Error('task bind failed');
    repoState.root = bound.repositoryRoot;

    const owners = assembly.owners.taskOwners({ ...bound.ids, repositoryId: bound.task.repositoryId });
    const evidenceStore = createDurableReviewEvidenceStore(assembly.owners.store.baseDir);
    const baseConfig = {
      ...bound.config,
      generation: createHostCoderGeneration({
        model: bound.ports.modelPort,
        repository: bound.ports.repositoryPort,
        guardedRead: bound.ports.guardedRead,
        admissionContextForCheck: bound.config.trustedExpectedContext.admissionContextForCheck,
        budget: { maxModelCalls: 12, maxActiveMs: 120000, maxRepairs: 2, maxReplans: 2 },
      }),
    };
    const cfg = attachRealBoundReviewConfig({ assembly, bound, owners, reviewEvidence: evidenceStore, sourcePaths: ['src/calculator.py'], baseConfig });

    // Intercept bound admission once to verify `realTierReviewerAdmission` forwarded `reviewContext` into `contextDigest`.
    let verifiedContextDigest = false;
    const baseAdm = cfg.reviewerAdmission;
    assert.ok(baseAdm);
    const wrappedCfg = {
      ...cfg,
      reviewerAdmission: async (input: Parameters<typeof baseAdm>[0]) => {
        const adm = await baseAdm(input);
        if (adm && input.reviewContext && !verifiedContextDigest) {
          const expectedDigest = reviewerContextDigest(
            input.task,
            input.diff.diff,
            input.evidence ?? [],
            input.state.repositoryRevisionDigest,
            { runId: input.state.runId, expectedTaskStateVersion: input.state.stateVersion, clarification: input.state.clarification },
            input.reviewContext,
          );
          assert.equal(adm.request.contextDigest, expectedDigest);
          verifiedContextDigest = true;
        }
        return adm;
      },
    };

    const pausedPlan = await runUC03GraphV02(bound.task, bound.ports, wrappedCfg);
    assert.equal(pausedPlan.outcome, 'pending-approval', JSON.stringify(pausedPlan.reasons));
    approvedPlanRef = pausedPlan.state?.plan?.decisionRef ?? '';
    await approveConsole(owners.console, caseId);

    const verified1 = await runUC03GraphV02(bound.task, bound.ports, wrappedCfg, pausedPlan.state ?? undefined);
    assert.equal(verified1.outcome, 'pending-approval');
    assert.equal(verified1.state?.node, 'Verify');
    approvedPlanRef = await approveConsole(owners.console, caseId);

    const verified2 = await runUC03GraphV02(bound.task, bound.ports, wrappedCfg, verified1.state ?? undefined);
    assert.equal(verified2.outcome, 'pending-approval', JSON.stringify(verified2.reasons));
    assert.equal(verified2.state?.node, 'Verify');
    approvedPlanRef = await approveConsole(owners.console, caseId);

    const delivered = await runUC03GraphV02(bound.task, bound.ports, wrappedCfg, verified2.state ?? undefined);
    assert.equal(delivered.outcome, 'COMPLETED', JSON.stringify(delivered.reasons));
    assert.equal(delivered.state?.node, 'Deliver');
    assert.equal(verifiedContextDigest, true);
    assert.equal(reviews, 2);

    const c16 = judgeC16Report(delivered.finalReport);
    assert.equal(c16.ok, true, c16.reasonCode);
    assert.equal(c16.facts.isComplete, true);

    const finalState = await owners.statePort.loadTask(bound.task.taskId);
    assert.ok(finalState && finalState.node === 'Deliver');
    const diffInfo = await bound.ports.repositoryPort.inspectDiff(bound.task.initialRevisionDigest);
    const authority = await currentReviewAuthority(owners.statePort, bound.task, finalState);
    assert.ok(authority);
    const recovered = await evidenceStore.recoverObservation({
      taskId: bound.task.taskId,
      workspaceId: bound.ids.workspaceId,
      repositoryId: bound.task.repositoryId,
      headRevisionDigest: finalState.repositoryRevisionDigest,
      diffDigest: diffInfo.diffDigest,
      expectedAuthority: { ...authority, taskStateVersion: finalState.stateVersion - 1 },
    });
    assert.equal(recovered.outcome, 'found');
    if (recovered.outcome === 'found') {
      assert.equal(recovered.observation.evidenceTier, 'real-integration');
      assert.equal(recovered.observation.status, 'accepted');
    }
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()));
    rmSync(dir, { recursive: true, force: true });
  }
});

test(
  'T011 real integrated review: live provider, durable owners and isolated Docker target complete Deliver',
  { timeout: process.env['UC06_REAL_RETAIN_STATE'] === '1' ? 900_000 : 300_000 },
  async t => {
    const rawProfilePath = process.env['UC03_REAL_TIER_PROFILE'];
    const apiKey = process.env['GEMINI_API_KEY'] ?? process.env['GOOGLE_API_KEY'] ?? process.env['ANTHROPIC_API_KEY'];
    if (process.env['UC06_RUN_REAL_INTEGRATION'] !== '1' || !rawProfilePath || !apiKey) {
      t.skip('Real T011 requires UC06_RUN_REAL_INTEGRATION=1, UC03_REAL_TIER_PROFILE, provider credentials, and running Docker daemon');
      return;
    }

    const hostProfile = JSON.parse(readFileSync(rawProfilePath, 'utf8')) as Record<string, unknown>;
    const dir = realpathSync(mkdtempSync(join(tmpdir(), 'uc06-t011-real-')));
    const retainState = process.env['UC06_REAL_RETAIN_STATE'] === '1';
    if (retainState && process.env['UC06_REAL_REPORT_OUT']) {
      writeFileSync(process.env['UC06_REAL_REPORT_OUT'], JSON.stringify({ outcome: 'started', runRoot: dir, storeRoot: join(dir, 'state', 'store') }, null, 2));
    }
    const compatFetch = createGroqCompatFetch();
    let provisionedContainerId: string | undefined;

    try {
      const caseId = 'T011-REAL';
      const seeded = await seedPythonCase(dir, caseId);
      const profilePath = join(dir, 'outside', 'profile.json');
      let workspaceProvisioning: WorkspaceProvisioningCapability | undefined;
      let workspaceLifecycle = hostProfile['workspaceLifecycle'] as Record<string, unknown> | undefined;

      if (process.env[HOST_OPERATOR_ENV]) {
        const loaded = await loadOperatorProvisioning(process.env);
        assert.equal(loaded.refusal, undefined, `Host operator provisioning refused: ${loaded.refusal}`);
        workspaceProvisioning = loaded.workspaceProvisioning;
      } else if (!workspaceLifecycle) {
        const imageSpec = hostProfile['image'] as { readonly imageId?: string; readonly label?: string } | undefined;
        const preparedImage = imageSpec?.imageId ?? execFileSync('docker', ['image', 'inspect', imageSpec?.label ?? 'uc03-pytest:real-tier', '--format', '{{.Id}}'], { encoding: 'utf8' }).trim();
        const provisioningImage = execFileSync('docker', ['image', 'inspect', 'docker:29-dind', '--format', '{{index .RepoDigests 0}}'], { encoding: 'utf8' }).trim();
        const preparedArchive = join(dir, 'prepared.tar');
        execFileSync('docker', ['image', 'save', '--output', preparedArchive, preparedImage], { stdio: ['ignore', 'ignore', 'pipe'] });
        const port = await new Promise<number>((resolve, reject) => {
          const srv = createNetServer();
          srv.on('error', reject);
          srv.listen(0, '127.0.0.1', () => {
            const addr = srv.address();
            const chosen = typeof addr === 'object' && addr ? addr.port : 0;
            srv.close(() => resolve(chosen));
          });
        });
        const opensslExecutable = ['C:\\Program Files\\Git\\usr\\bin\\openssl.exe', 'C:\\msys64\\ucrt64\\bin\\openssl.exe', '/usr/bin/openssl'].find(candidate => existsSync(candidate)) ?? 'openssl';
        const authorityParent = join(dir, 'custody');
        mkdirSync(authorityParent, { recursive: true });
        if (process.platform === 'win32') {
          const user = process.env['USERNAME'];
          assert.ok(user);
          execFileSync('icacls', [authorityParent, '/inheritance:r', '/grant:r', `${user}:(OI)(CI)F`, '/grant:r', '*S-1-5-18:(OI)(CI)F', '/grant:r', '*S-1-5-32-544:(OI)(CI)F'], { stdio: 'ignore' });
        }
        const opConfig = {
          authorityRoot: join(authorityParent, 'authority'),
          selectedStore: join(seeded.stateRoot, 'store'),
          namespace: `uc06-t011-${Date.now().toString(36).slice(-8)}`,
          outerEndpoint: process.env['DOCKER_HOST'] ?? (process.platform === 'win32' ? 'npipe:////./pipe/dockerDesktopLinuxEngine' : 'unix:///var/run/docker.sock'),
          endpoint: `tcp://127.0.0.1:${port}`,
          provisioningImage,
          preparedImage,
          preparedArchive,
          opensslExecutable,
          limits: { memoryBytes: 2_147_483_648, cpus: 2, pids: 512 },
        };
        mkdirSync(opConfig.selectedStore, { recursive: true });
        const cap = await provisionWorkspace(createWorkspaceProvisioner(opConfig));
        assert.ok('kind' in cap, `Ephemeral DinD workspace provisioning failed: ${JSON.stringify(cap)}`);
        const section = await lifecycleSectionOf(cap, opConfig);
        assert.ok(section, 'Expected verified lifecycle section after provisioning');
        provisionedContainerId = section.provisioning?.containerId;
        workspaceProvisioning = cap;
        workspaceLifecycle = section as unknown as Record<string, unknown>;
      }

      writeFileSync(
        profilePath,
        JSON.stringify({
          ...hostProfile,
          stateRoot: seeded.stateRoot,
          catalog: { path: seeded.catalogPath },
          artifacts: { retainRoot: join(dir, 'artifacts'), retainRawStreams: false },
          ...(workspaceLifecycle ? { workspaceLifecycle } : {}),
        }),
      );

      const assembly = resolveRealTierAssembly({
        env: { ...process.env, UC03_REAL_TIER_PROFILE: profilePath, ANTHROPIC_API_KEY: apiKey },
        stateRoot: seeded.stateRoot,
        revision: gitHead(process.cwd()),
        fetch: compatFetch,
        ...(workspaceProvisioning ? { workspaceProvisioning } : {}),
      });
      assert.equal(assembly.status, 'assembly-ready', JSON.stringify(assembly));
      if (assembly.status !== 'assembly-ready') throw new Error('real assembly unavailable');

      const readiness = await observeDockerReadiness(structuredSpawn, assembly.profile.image.imageId);
      assert.equal(readiness.ok, true, `Real Docker readiness failed: ${JSON.stringify(readiness)}`);

      const pins = { contractVersion: 'uc03-host-composition/2', revisions: Object.fromEntries(UC03_PRODUCTION_COMPONENTS_V02.map(c => [c, assembly.revision])) };
      const identity = { profileId: 'uc06-t011-real', profileDigest: assembly.metadata.profileDigest, configDigest: seeded.initialRepoDigest, pricingDigest: seeded.initialRepoDigest };
      const bound = await bindRealTierTask(assembly, { caseId, pins, identity, workingCopyRoot: seeded.workingCopyRoot, retainedRoot: seeded.retainedRoot });
      assert.equal(bound.status, 'task-bound', JSON.stringify(bound));
      if (bound.status !== 'task-bound') throw new Error('real task bind failed');

      const owners = assembly.owners.taskOwners({ ...bound.ids, repositoryId: bound.task.repositoryId });
      const evidenceStore = createDurableReviewEvidenceStore(assembly.owners.store.baseDir);
      const baseConfig = {
        ...bound.config,
        generation: createHostCoderGeneration({
          model: bound.ports.modelPort,
          repository: bound.ports.repositoryPort,
          guardedRead: bound.ports.guardedRead,
          admissionContextForCheck: bound.config.trustedExpectedContext.admissionContextForCheck,
          budget: { maxModelCalls: 12, maxActiveMs: 180000, maxRepairs: 2, maxReplans: 2 },
        }),
      };
      const cfg = attachRealBoundReviewConfig({
        assembly,
        bound,
        owners,
        reviewEvidence: evidenceStore,
        sourcePaths: ['src/calculator.py'],
        baseConfig,
        numberSourceLines: true,
      });

      let currentResult = await runUC03GraphV02(bound.task, bound.ports, cfg);
      for (let step = 0; step < 6 && currentResult.outcome === 'pending-approval' && currentResult.state; step++) {
        await approveConsole(owners.console, caseId);
        currentResult = await runUC03GraphV02(bound.task, bound.ports, cfg, currentResult.state);
      }

      assert.equal(currentResult.outcome, 'COMPLETED', JSON.stringify({ outcome: currentResult.outcome, node: currentResult.state?.node, reasons: currentResult.reasons }));
      assert.equal(currentResult.state?.node, 'Deliver');

      const c16 = judgeC16Report(currentResult.finalReport);
      assert.equal(c16.ok, true, c16.reasonCode);
      assert.equal(c16.facts.isComplete, true);

      const finalState = await owners.statePort.loadTask(bound.task.taskId);
      assert.ok(finalState && finalState.node === 'Deliver');
      const diffInfo = await bound.ports.repositoryPort.inspectDiff(bound.task.initialRevisionDigest);
      const authority = await currentReviewAuthority(owners.statePort, bound.task, finalState);
      assert.ok(authority);
      const recovered = await evidenceStore.recoverObservation({
        taskId: bound.task.taskId,
        workspaceId: bound.ids.workspaceId,
        repositoryId: bound.task.repositoryId,
        headRevisionDigest: finalState.repositoryRevisionDigest,
        diffDigest: diffInfo.diffDigest,
        expectedAuthority: { ...authority, taskStateVersion: finalState.stateVersion - 1 },
      });
      assert.equal(recovered.outcome, 'found');
      if (recovered.outcome === 'found') {
        assert.equal(recovered.observation.evidenceTier, 'real-integration');
        assert.ok(recovered.observation.providerRequestId?.startsWith('reviewer-'));
      }
      const tokenLedger = finalState.budgetLedgers?.find(l => l.scope === 'task' && l.kind === 'tokens');
      assert.ok((tokenLedger?.consumed ?? 0) > 0, 'Expected real token usage recorded');

      if (process.env['UC06_REAL_REPORT_OUT']) {
        writeFileSync(
          process.env['UC06_REAL_REPORT_OUT'],
          JSON.stringify(
            {
              profileDigest: assembly.metadata.profileDigest,
              runRoot: dir,
              storeRoot: assembly.owners.store.baseDir,
              model: assembly.providerIdentity.modelId,
              dockerImageId: assembly.profile.image.imageId,
              dockerServerVersion: readiness.ok ? readiness.dockerServerVersion : null,
              outcome: currentResult.outcome,
              node: finalState.node,
              c16ReportDigest: c16.facts.reportDigest,
              tokensConsumed: tokenLedger?.consumed ?? 0,
              reviewId: recovered.outcome === 'found' ? recovered.observation.reviewId : null,
            },
            null,
            2,
          ),
        );
      }
    } finally {
      if (provisionedContainerId) {
        execFileSync('docker', ['rm', '-f', provisionedContainerId], { stdio: 'ignore' });
      }
      if (!retainState) rmSync(dir, { recursive: true, force: true });
    }
  },
);
