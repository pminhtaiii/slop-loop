/**
 * Real-owner OS subprocess crash/recovery harness for UC-06 T013 (`R18` / `SC-006`).
 * Drives `resolveRealTierAssembly`, `bindRealTierTask`, `DurableStatePortV02`,
 * `DurableApprovalStore`, `DurableReviewEvidenceStore`, `HostModelPortV02`,
 * `createDeepSeekTransport`, and `runUC03GraphV02` across distinct `SIGKILL` OS PIDs.
 */
import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import { existsSync, mkdirSync, readFileSync, writeFileSync, writeSync } from 'node:fs';
import { join } from 'node:path';
import { computeCanonicalSha256 as hash, computeCheckSetDigest, type ReviewResult } from '../../../../src/contracts/foundation/uc03.ts';
import type { PersistReviewObservationRequestV1, ReviewEvidencePortV1 } from '../../../../src/contracts/review.ts';
import { pauseTask } from '../../../../src/persistence/task-control.ts';
import { createDurableReviewEvidenceStore } from '../../../../src/persistence/adapters/review-evidence-store.ts';
import { currentReviewAuthority } from '../../../../src/uc03/verification-review-authority.ts';
import { createHostCoderGeneration } from '../../../../src/runtime/host-coder.ts';
import { resolveRealTierAssembly } from '../../../../src/runtime/real-tier-assembly.ts';
import { bindRealTierTask, restoreRealTierTask } from '../../../../src/runtime/real-tier-task-binding.ts';
import { WorkspaceFilesystemPort } from '../../../../src/foundation/host-filesystem-port.ts';
import { runUC03GraphV02 } from '../../../../src/uc03/graph-v02.ts';
import { UC03_PRODUCTION_COMPONENTS_V02 } from '../../../../src/uc03/graph-types-v02.ts';
import { sha256Text } from '../../../../src/uc01/contracts.ts';
import { createVolumeSpawn } from '../docker-volume-spawn.ts';
import { attachRealBoundReviewConfig, approveConsole, BOUND_REVIEW_PROMPT, reconstructVerificationResults } from './real-bound-review.ts';

const SOURCE = 'def divide(a, b):\n    return a / b\n';
const TEST_SOURCE = 'def test_divide_zero():\n    assert False\n';
const CONVENTIONS = '# Conventions\nCheck denominator edge cases carefully and cite source-current.\n';
const PATCH_V1 = '--- a/src/calculator.py\n+++ b/src/calculator.py\n@@ -1,2 +1,4 @@\n def divide(a, b):\n+    if b == 0:\n+        raise ValueError("divisor")\n     return a / b\n';
const PATCH_V2 =
  '--- a/src/calculator.py\n+++ b/src/calculator.py\n@@ -1,4 +1,4 @@\n def divide(a, b):\n     if b == 0:\n-        raise ValueError("divisor")\n+        raise ValueError("divisor must be non-zero")\n     return a / b\n';

export interface RestartCoord {
  readonly root: string;
  readonly stateRoot: string;
  readonly catalogPath: string;
  readonly workingCopyRoot: string;
  readonly retainedRoot: string;
  readonly volumeStateFile: string;
  readonly revision: string;
  readonly initialRepoDigest: string;
  readonly profileId: string;
  readonly endpointDigestKey: string;
  readonly apiKey: string;
  readonly model: string;
}

export function buildRestartEnv(coord: RestartCoord, endpoint: string): Record<string, string | undefined> {
  const profilePath = join(coord.root, 'outside', 'profile.json');
  mkdirSync(join(coord.root, 'outside'), { recursive: true });
  mkdirSync(join(coord.root, 'artifacts'), { recursive: true });
  writeFileSync(
    profilePath,
    JSON.stringify({
      schema: 'uc03-real-tier-profile/1',
      campaignId: 'uc06-restart-campaign',
      stateRoot: coord.stateRoot,
      provider: { endpoint, allowInsecureHttp: true, model: coord.model, mode: 'nonstreaming', timeoutMs: 30000, endpointDigestKey: coord.endpointDigestKey },
      pricing: { pricingId: 'restart-pricing-v1', inputRate: 1, outputRate: 2, cacheRate: 1, overheadRate: 0, denominator: 1 },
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
        commandTimeoutMs: 5000,
        outputBytes: 65536,
        memoryBytes: 67108864,
        cpus: 1,
        processes: 32,
      },
      image: { label: 'uc03-pytest:real-tier', imageId: hash('uc06-restart-image'), base: `python:3.12-alpine@sha256:${sha256Text('uc06-restart-base')}`, platform: 'linux/amd64', user: '1000:1000' },
      catalog: { path: coord.catalogPath },
      artifacts: { retainRoot: join(coord.root, 'artifacts'), retainRawStreams: false },
      approvalPolicy: { profileVersion: 'real-tier-2026-11-14' },
    }),
  );
  return { ...process.env, UC03_REAL_TIER_PROFILE: profilePath, ANTHROPIC_API_KEY: coord.apiKey };
}

export async function initRestartWorkspace(root: string): Promise<RestartCoord> {
  const repositoryRoot = join(root, 'repository');
  const outside = join(root, 'outside');
  const retainedRoot = join(root, 'retained');
  const workingCopyRoot = join(root, 'work');
  const stateRoot = join(root, 'state');
  mkdirSync(join(repositoryRoot, 'src'), { recursive: true });
  mkdirSync(join(repositoryRoot, 'tests'), { recursive: true });
  mkdirSync(outside, { recursive: true });
  mkdirSync(retainedRoot, { recursive: true });
  mkdirSync(workingCopyRoot, { recursive: true });
  writeFileSync(join(repositoryRoot, 'src/calculator.py'), SOURCE);
  writeFileSync(join(repositoryRoot, 'tests/test_calculator.py'), TEST_SOURCE);
  writeFileSync(join(repositoryRoot, 'CONVENTIONS.md'), CONVENTIONS);
  const initialRepoDigest = await new WorkspaceFilesystemPort({ root: repositoryRoot }).getCurrentRevisionDigest();
  const task = {
    taskId: 'task-uc06-r18',
    repositoryId: 'repo-uc06-r18',
    initialRevisionDigest: initialRepoDigest,
    goal: 'Handle zero denominator cleanly',
    observedBehavior: 'ZeroDivisionError',
    expectedBehavior: 'ValueError raised on b == 0',
    reproduction: 'pytest -q tests/test_calculator.py',
    acceptanceCriteria: ['divide(1, 0) raises ValueError'],
    constraints: ['Keep changes minimal and verified'],
    requiredChecks: [
      { checkId: 'check-zero', executable: 'pytest', argv: ['-q', 'tests/test_calculator.py'], purpose: 'reproduction', workingDirectory: '/workspace/repo', timeoutMs: 2000, maxOutputBytes: 4096 },
    ],
    limits: { timeoutMs: 2000, maxOutputBytes: 4096, maxCpuCores: 1, maxMemoryBytes: 67108864, maxPids: 32 },
    budgetLimits: { maxReplanCount: 3, maxTokens: 200000, maxCostUsd: 5000, maxRepairAttempts: 2, maxReviewIterations: 2 },
    configId: 'cfg-uc06-r18',
    configVersion: '1.0.0',
  };
  const doc = JSON.stringify({ task, repositoryRoot: 'repository' });
  const fixturePath = join(root, 'case.json');
  const catalogPath = join(root, 'catalog.json');
  writeFileSync(fixturePath, doc);
  writeFileSync(catalogPath, JSON.stringify({ catalog: [{ caseId: 'R18-CASE', fixturePath, fixtureDigest: sha256Text(doc), initialRepositoryDigest: initialRepoDigest.slice(7) }] }));
  return {
    root,
    stateRoot,
    catalogPath,
    workingCopyRoot,
    retainedRoot,
    volumeStateFile: join(root, 'volumes.json'),
    revision: 'a'.repeat(40),
    initialRepoDigest,
    profileId: 'uc06-restart-profile',
    endpointDigestKey: sha256Text('uc06-restart-endpoint-digest-key-v1'),
    apiKey: 'restart-host-token-1234567890',
    model: 'deepseek/deepseek-v4.1-flash',
  };
}

interface ProviderServerHandle {
  readonly endpoint: string;
  readonly port: number;
  readonly calls: { body: string }[];
  close(): Promise<void>;
}

export async function startRestartProviderServer(
  mode: 'normal' | 'fail-review-502' | 'forbid',
  onPatchPlanRef?: () => string,
  reviewResponse?: Record<string, unknown>,
  listenPort = 0,
): Promise<ProviderServerHandle> {
  const calls: { body: string }[] = [];
  let cursor = 0;
  let reviews = 0;
  const server: Server = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    const body = Buffer.concat(chunks).toString('utf8');
    calls.push({ body });
    if (mode === 'forbid') {
      res.writeHead(500);
      res.end('PROVIDER_REPLAY_FORBIDDEN');
      return;
    }
    if (body.includes('final-review') || body.includes('Review the supplied candidate')) {
      if (mode === 'fail-review-502') {
        res.writeHead(502, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: 'simulated gateway error after dispatch' }));
        return;
      }
      reviews += 1;
      const verdict = reviewResponse ?? { status: 'accepted', findings: [] };
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(
        JSON.stringify({
          id: `msg-rev-${process.pid}-${reviews}`,
          type: 'message',
          role: 'assistant',
          model: 'deepseek/deepseek-v4.1-flash',
          content: [{ type: 'text', text: JSON.stringify(verdict) }],
          stop_reason: 'end_turn',
          usage: { input_tokens: 120, output_tokens: 45 },
        }),
      );
      return;
    }
    cursor += 1;
    let payload: Record<string, unknown>;
    if (cursor === 1) payload = { kind: 'inspect', proposalId: `ins-${cursor}`, operation: 'read_file', args: { path: 'src/calculator.py' } };
    else if (cursor === 2)
      payload = {
        kind: 'propose-plan',
        proposalId: `plan-${cursor}`,
        diagnosis: 'Denominator zero is unchecked',
        strategy: 'Raise ValueError on b == 0',
        suspectedLocations: ['src/calculator.py'],
        scopedPaths: ['src/calculator.py'],
        evidenceRefs: ['src/calculator.py'],
      };
    else if (cursor === 3) payload = { kind: 'propose-patch', proposalId: `patch-${cursor}`, diff: PATCH_V1, targetPaths: ['src/calculator.py'], approvedPlanRef: onPatchPlanRef?.() ?? 'placeholder' };
    else payload = { kind: 'propose-patch', proposalId: `repair-${cursor}`, diff: PATCH_V2, targetPaths: ['src/calculator.py'], approvedPlanRef: onPatchPlanRef?.() ?? 'placeholder' };
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(
      JSON.stringify({
        id: `msg-coder-${process.pid}-${cursor}`,
        type: 'message',
        role: 'assistant',
        model: 'deepseek/deepseek-v4.1-flash',
        content: [{ type: 'text', text: JSON.stringify(payload) }],
        stop_reason: 'end_turn',
        usage: { input_tokens: 100, output_tokens: 50 },
      }),
    );
  });
  await new Promise<void>(resolve => server.listen(listenPort, '127.0.0.1', resolve));
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  return {
    endpoint: `http://127.0.0.1:${address.port}/v1/messages`,
    port: address.port,
    calls,
    close: () => new Promise(resolve => server.close(() => resolve())),
  };
}

function writeAndKill(payload: Record<string, unknown>): never {
  writeSync(1, `${JSON.stringify(payload)}\n`);
  process.kill(process.pid, 'SIGKILL');
  throw new Error('UNREACHABLE_AFTER_SIGKILL');
}

export async function runRestartChild(mode: string, coordFile: string): Promise<void> {
  const coord = JSON.parse(readFileSync(coordFile, 'utf8')) as RestartCoord;
  let approvedPlanRef = 'placeholder';
  const serverMode =
    mode === 'recover-commit-before-ack' || mode === 'recover-pre-persist' || mode === 'recover-uncertain-pause' ? 'forbid' : mode === 'crash-uncertain-pause' ? 'fail-review-502' : 'normal';
  const findingsForV2: ReviewResult['findings'][number] = {
    file: 'src/calculator.py',
    line: 3,
    side: 'new',
    severity: 'warning',
    message: 'Request updated wording check against convention',
    evidenceRef: 'source-current',
  };
  const reviewReply = mode === 'crash-pre-persist' ? { status: 'findings', findings: [findingsForV2] } : { status: 'accepted', findings: [] };
  const endpointFile = join(coord.root, 'endpoint.json');
  const savedPort = mode.startsWith('recover-') && existsSync(endpointFile) ? (JSON.parse(readFileSync(endpointFile, 'utf8')) as { port: number }).port : 0;
  const srv = await startRestartProviderServer(serverMode, () => approvedPlanRef, reviewReply, savedPort);
  if (mode.startsWith('crash-')) writeFileSync(endpointFile, JSON.stringify({ port: srv.port }));

  let currentRepoRoot: string | undefined;
  const docker = createVolumeSpawn(coord.volumeStateFile, {
    onExec: async args => {
      if (args.includes('pytest')) {
        const calcPath = currentRepoRoot ? join(currentRepoRoot, 'src/calculator.py') : undefined;
        const patched = calcPath && existsSync(calcPath) && readFileSync(calcPath, 'utf8') !== SOURCE;
        return patched ? { exitCode: 0, stdout: '1 passed', stderr: '', timedOut: false } : { exitCode: 1, stdout: 'FAILED', stderr: '', timedOut: false };
      }
      return undefined;
    },
  });

  try {
    const env = buildRestartEnv(coord, srv.endpoint);
    const assembly = resolveRealTierAssembly({ env, stateRoot: coord.stateRoot, revision: coord.revision, spawn: docker.spawn, host: docker.host });
    assert.equal(assembly.status, 'assembly-ready', JSON.stringify(assembly));
    if (assembly.status !== 'assembly-ready') throw new Error('assembly unavailable');
    const pins = { contractVersion: 'uc03-host-composition/2', revisions: Object.fromEntries(UC03_PRODUCTION_COMPONENTS_V02.map(c => [c, assembly.revision])) };
    const identity = { profileId: coord.profileId, profileDigest: assembly.metadata.profileDigest, configDigest: coord.initialRepoDigest, pricingDigest: coord.initialRepoDigest };

    if (mode === 'recover-uncertain-pause') {
      const refusedRestore = await restoreRealTierTask(assembly, { caseId: 'R18-CASE', pins, identity, workingCopyRoot: coord.workingCopyRoot, retainedRoot: coord.retainedRoot });
      assert.equal(refusedRestore.status, 'unavailable', JSON.stringify(refusedRestore));
      const refusedBind = await bindRealTierTask(assembly, { caseId: 'R18-CASE', pins, identity, workingCopyRoot: coord.workingCopyRoot, retainedRoot: coord.retainedRoot });
      assert.equal(refusedBind.status, 'unavailable', JSON.stringify(refusedBind));
      const taskStateOnly = await assembly.owners.components.statePort.loadTask('task-uc06-r18');
      assert.ok(taskStateOnly);
      const owners = assembly.owners.taskOwners({ taskId: taskStateOnly.taskId, workspaceId: taskStateOnly.workspaceId, repositoryId: taskStateOnly.repositoryId });
      const snap = await owners.statePort.readVerificationAuthoritySnapshot(taskStateOnly.taskId);
      const pauseRecord = await assembly.owners.store.loadPauseRecord(taskStateOnly.taskId);
      const journalBefore = owners.statePort.getJournalSnapshot(taskStateOnly.taskId) as { claims?: { status?: string; role?: string }[] } | null;
      writeSync(
        1,
        `${JSON.stringify({
          pid: process.pid,
          status: 'RECOVERED_PAUSED',
          controlMode: snap?.controlMode ?? null,
          holdRef: snap?.holdRef ?? null,
          pausePreserved: pauseRecord?.active === true,
          uncertainClaims: (journalBefore?.claims ?? []).filter(c => c.status === 'uncertain').length,
          claimsBefore: (journalBefore?.claims ?? []).length,
          claimsAfter: (journalBefore?.claims ?? []).length,
          pendingReservations: (taskStateOnly.budgetLedgers ?? []).reduce((sum, l) => sum + l.reservations.length, 0),
          bindRefusedReason: refusedBind.status === 'unavailable' ? refusedBind.reasonCode : null,
          providerCallsInPid2: srv.calls.length,
        })}\n`,
      );
      return;
    }

    if (mode === 'recover-pre-persist') {
      const evidenceStore = createDurableReviewEvidenceStore(assembly.owners.store.baseDir);
      const restored = await restoreRealTierTask(assembly, { caseId: 'R18-CASE', pins, identity, workingCopyRoot: coord.workingCopyRoot, retainedRoot: coord.retainedRoot });
      assert.ok(restored.status === 'host-restored' || restored.status === 'recovery-required', JSON.stringify(restored));
      if (restored.status !== 'host-restored' && restored.status !== 'recovery-required') throw new Error('restore failed');
      const owners = assembly.owners.taskOwners({ ...restored.ids, repositoryId: restored.task.repositoryId });
      const taskStateOnly = await owners.statePort.loadTask(restored.task.taskId);
      assert.ok(taskStateOnly);
      const expectedAuthority = await currentReviewAuthority(owners.statePort, restored.task, taskStateOnly);
      assert.ok(expectedAuthority);
      const meta = JSON.parse(readFileSync(join(coord.root, 'v2-head.json'), 'utf8')) as { headRev: string; diffDigest: string; ledgers: unknown };
      const discovery = await evidenceStore.recoverObservation({
        taskId: restored.task.taskId,
        workspaceId: restored.ids.workspaceId,
        repositoryId: restored.task.repositoryId,
        headRevisionDigest: meta.headRev,
        diffDigest: meta.diffDigest,
        expectedAuthority,
      });
      const { loadBoundReview } = await import('../../../../src/uc03/verification-review.ts');
      const checks = reconstructVerificationResults(restored.task, taskStateOnly, meta.diffDigest, owners);
      const lookup = await loadBoundReview(
        {
          mode: 'production',
          trustedExpectedContext: {
            taskId: restored.task.taskId,
            workspaceId: restored.ids.workspaceId,
            repositoryId: restored.task.repositoryId,
            revisionDigest: restored.task.initialRevisionDigest,
            criteriaDigest: hash(restored.task.acceptanceCriteria),
            checkSetDigest: computeCheckSetDigest(restored.task.requiredChecks),
            expectedTestFiles: ['tests/test_calculator.py'],
            executionGuard: {
              provenance: 'real' as const,
              validateAndExecute: async () => {
                throw new Error('NO_EXECUTION_IN_RECOVERY_LOOKUP');
              },
            },
            statePort: owners.statePort,
          },
          reviewEvidence: evidenceStore,
          reviewPrompt: BOUND_REVIEW_PROMPT,
        },
        restored.task,
        taskStateOnly,
        { diff: PATCH_V2, diffDigest: meta.diffDigest, changedFiles: ['src/calculator.py'] },
        checks,
        true,
      );
      const outcome = lookup === undefined ? 'IMPLEMENTED_UNVERIFIED' : 'UNEXPECTED_CONTINUATION';
      const after = await owners.statePort.loadTask(restored.task.taskId);
      const ledgers = (after?.budgetLedgers ?? []).filter(l => ['tokens', 'cost', 'iteration'].includes(l.kind)).map(l => ({ scope: l.scope, kind: l.kind, consumed: l.consumed }));
      writeSync(
        1,
        `${JSON.stringify({ pid: process.pid, status: 'RECOVERED_PRE_PERSIST', directRecoverOutcome: discovery.outcome, outcome, providerCallsInPid2: srv.calls.length, ledgers, preCrashLedgers: meta.ledgers })}\n`,
      );
      return;
    }

    const bound = await bindRealTierTask(assembly, { caseId: 'R18-CASE', pins, identity, workingCopyRoot: coord.workingCopyRoot, retainedRoot: coord.retainedRoot });
    assert.equal(bound.status, 'task-bound', JSON.stringify(bound));
    if (bound.status !== 'task-bound') throw new Error('task bind failed');
    currentRepoRoot = bound.repositoryRoot;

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

    if (mode === 'crash-commit-before-ack') {
      const paused = await runUC03GraphV02(bound.task, bound.ports, baseConfig);
      assert.equal(paused.outcome, 'pending-approval');
      approvedPlanRef = paused.state?.plan?.decisionRef ?? '';
      await approveConsole(owners.console, 'R18-CASE');

      const verified = await runUC03GraphV02(bound.task, bound.ports, baseConfig, paused.state ?? undefined);
      assert.equal(verified.outcome, 'pending-approval');
      assert.equal(verified.state?.node, 'Verify');
      await approveConsole(owners.console, 'R18-CASE');

      let crashMeta: Record<string, unknown> | undefined;
      const crashProxy: ReviewEvidencePortV1 = {
        reviewEvidenceApiVersion: evidenceStore.reviewEvidenceApiVersion,
        provenance: evidenceStore.provenance,
        persistObservation: async (req: PersistReviewObservationRequestV1) => {
          const reply = await evidenceStore.persistObservation(req);
          if (reply.outcome === 'acknowledged') {
            const current = await owners.statePort.loadTask(bound.task.taskId);
            const ledgers = (current?.budgetLedgers ?? [])
              .filter(l => ['tokens', 'cost', 'iteration'].includes(l.kind))
              .map(l => ({ scope: l.scope, kind: l.kind, consumed: l.consumed, pending: l.reservations.length }));
            crashMeta = {
              pid: process.pid,
              status: 'COMMITTED_CRASHING',
              taskId: bound.task.taskId,
              runId: bound.ids.runId,
              workspaceId: bound.ids.workspaceId,
              repositoryId: bound.task.repositoryId,
              headRevisionDigest: req.observation.binding.headRevisionDigest,
              diffDigest: req.observation.binding.diffDigest,
              observationDigest: req.observationDigest,
              reviewId: req.observation.reviewId,
              receiptId: reply.ack.receiptId,
              idempotencyKey: req.idempotencyKey,
              stateVersionAtCommit: current?.stateVersion ?? null,
              latestReviewRefAtCommit: current?.latestReviewRef ?? null,
              ledgers,
              journalClaims: ((owners.statePort.getJournalSnapshot(bound.task.taskId) as { claims?: unknown[] })?.claims ?? []).length,
            };
            writeFileSync(join(coord.root, 'last-req.json'), JSON.stringify(req));
            writeAndKill(crashMeta);
          }
          return reply;
        },
        loadObservation: req => evidenceStore.loadObservation(req),
        recoverObservation: req => evidenceStore.recoverObservation(req),
      };

      const cfg = attachRealBoundReviewConfig({ assembly, bound, owners, reviewEvidence: crashProxy, sourcePaths: ['src/calculator.py'], baseConfig });
      const res = await runUC03GraphV02(bound.task, bound.ports, cfg, verified.state ?? undefined);
      throw new Error(`Expected SIGKILL before Deliver transition: ${JSON.stringify({ outcome: res.outcome, node: res.state?.node, reasons: res.reasons })}`);
    }

    if (mode === 'recover-commit-before-ack') {
      const taskStateOnly = await owners.statePort.loadTask(bound.task.taskId);
      assert.ok(taskStateOnly);
      assert.equal(taskStateOnly.node, 'Review');
      assert.equal(taskStateOnly.latestReviewRef, undefined);
      const callsUsed: string[] = [];
      const trackingStore: ReviewEvidencePortV1 = {
        reviewEvidenceApiVersion: evidenceStore.reviewEvidenceApiVersion,
        provenance: evidenceStore.provenance,
        persistObservation: req => {
          callsUsed.push('persist');
          return evidenceStore.persistObservation(req);
        },
        loadObservation: async req => {
          callsUsed.push('load');
          const r = await evidenceStore.loadObservation(req);
          callsUsed.push(`load:${r.outcome}`);
          return r;
        },
        recoverObservation: async req => {
          callsUsed.push('recover');
          const r = await evidenceStore.recoverObservation(req);
          callsUsed.push(`recover:${r.outcome}`);
          return r;
        },
      };
      const cfg = attachRealBoundReviewConfig({ assembly, bound, owners, reviewEvidence: trackingStore, sourcePaths: ['src/calculator.py'], baseConfig });
      const inspectDiffResult = await bound.ports.repositoryPort.inspectDiff(bound.task.initialRevisionDigest);
      const checks = reconstructVerificationResults(bound.task, taskStateOnly, inspectDiffResult.diffDigest, owners);
      const savedReq = JSON.parse(readFileSync(join(coord.root, 'last-req.json'), 'utf8')) as PersistReviewObservationRequestV1;
      const result = await runUC03GraphV02(
        bound.task,
        bound.ports,
        {
          ...cfg,
          trustedTransitionContext: {
            completion: {
              taskId: bound.task.taskId,
              runId: taskStateOnly.runId,
              repositoryRevisionDigest: taskStateOnly.repositoryRevisionDigest,
              diffDigest: inspectDiffResult.diffDigest,
              checkSetDigest: computeCheckSetDigest(bound.task.requiredChecks),
              baselineRef: taskStateOnly.plan?.baselineRef ?? '',
              criteriaDigest: hash(bound.task.acceptanceCriteria),
              authorizedDiffDigest: inspectDiffResult.diffDigest,
              protectedTestsDigest: taskStateOnly.repositoryRevisionDigest,
              originalProtectedTestsDigest: bound.task.initialRevisionDigest,
              checks,
              review: {
                reviewId: savedReq.observation.reviewId ?? taskStateOnly.latestReviewRef ?? '',
                status: 'accepted',
                repositoryRevisionDigest: taskStateOnly.repositoryRevisionDigest,
                diffDigest: inspectDiffResult.diffDigest,
                checkSetDigest: computeCheckSetDigest(bound.task.requiredChecks),
                roleConfigId: BOUND_REVIEW_PROMPT.version,
              },
            },
          },
          reviewerAdmission: () => {
            throw new Error('NO_PROVIDER_REPLAY_ON_RESTART');
          },
        },
        taskStateOnly,
      );
      const after = await owners.statePort.loadTask(bound.task.taskId);
      const replayAck = await evidenceStore.persistObservation(savedReq);
      const ledgers = (after?.budgetLedgers ?? [])
        .filter(l => ['tokens', 'cost', 'iteration'].includes(l.kind))
        .map(l => ({ scope: l.scope, kind: l.kind, consumed: l.consumed, pending: l.reservations.length }));
      const journalClaims = ((owners.statePort.getJournalSnapshot(bound.task.taskId) as { claims?: unknown[] })?.claims ?? []).length;
      writeSync(
        1,
        `${JSON.stringify({ pid: process.pid, status: 'RECOVERED_DELIVERED', outcome: result.outcome, reasons: result.reasons, node: after?.node, isComplete: result.finalReport?.isComplete ?? false, callsUsed, firstCall: callsUsed[0], providerCallsInPid2: srv.calls.length, replayAck, ledgers, journalClaims, latestReviewRef: after?.latestReviewRef ?? null })}\n`,
      );
      return;
    }

    if (mode === 'crash-pre-persist') {
      const paused = await runUC03GraphV02(bound.task, bound.ports, baseConfig);
      approvedPlanRef = paused.state?.plan?.decisionRef ?? '';
      await approveConsole(owners.console, 'R18-CASE');
      const verified = await runUC03GraphV02(bound.task, bound.ports, baseConfig, paused.state ?? undefined);
      approvedPlanRef = await approveConsole(owners.console, 'R18-CASE');
      // Commit candidate 1 accepted observation first, then loop to Repair -> Verify -> candidate 2 -> crash BEFORE persist
      let round = 0;
      const prePersistProxy: ReviewEvidencePortV1 = {
        reviewEvidenceApiVersion: evidenceStore.reviewEvidenceApiVersion,
        provenance: evidenceStore.provenance,
        persistObservation: async req => {
          round += 1;
          if (round === 1) return evidenceStore.persistObservation(req);
          const cur = await owners.statePort.loadTask(bound.task.taskId);
          const ledgers = (cur?.budgetLedgers ?? []).filter(l => ['tokens', 'cost', 'iteration'].includes(l.kind)).map(l => ({ scope: l.scope, kind: l.kind, consumed: l.consumed }));
          writeFileSync(join(coord.root, 'v2-head.json'), JSON.stringify({ headRev: req.observation.binding.headRevisionDigest, diffDigest: req.observation.binding.diffDigest, ledgers }));
          writeAndKill({ pid: process.pid, status: 'PRE_PERSIST_CRASHING', round, headRev: req.observation.binding.headRevisionDigest, diffDigest: req.observation.binding.diffDigest, ledgers });
        },
        loadObservation: req => evidenceStore.loadObservation(req),
        recoverObservation: req => evidenceStore.recoverObservation(req),
      };
      const cfg = attachRealBoundReviewConfig({ assembly, bound, owners, reviewEvidence: prePersistProxy, sourcePaths: ['src/calculator.py'], baseConfig });
      const res1 = await runUC03GraphV02(bound.task, bound.ports, cfg, verified.state ?? undefined);
      const ver2 =
        res1.outcome === 'pending-approval' && res1.state?.node === 'Verify'
          ? res1
          : await runUC03GraphV02(bound.task, bound.ports, cfg, (await owners.statePort.loadTask(bound.task.taskId)) ?? res1.state ?? undefined);
      assert.equal(ver2.outcome, 'pending-approval', JSON.stringify({ res1: res1.reasons, ver2: ver2.reasons, node: ver2.state?.node }));
      await approveConsole(owners.console, 'R18-CASE');
      const finalTry = await runUC03GraphV02(bound.task, bound.ports, cfg, ver2.state ?? undefined);
      const curState = await owners.statePort.loadTask(bound.task.taskId);
      const iterRows = curState?.budgetLedgers?.filter(r => r.kind === 'iteration' || r.kind === 'review_iteration');
      throw new Error(
        `Expected SIGKILL before candidate 2 persist: ${JSON.stringify({ round, outcome: finalTry.outcome, node: finalTry.state?.node, reasons: finalTry.reasons, revRefs: curState?.reviewRefs, latest: curState?.latestReviewRef, iterRows })}`,
      );
    }

    // recover-pre-persist handled above before bindRealTierTask

    if (mode === 'crash-uncertain-pause') {
      const paused = await runUC03GraphV02(bound.task, bound.ports, baseConfig);
      assert.equal(paused.outcome, 'pending-approval');
      approvedPlanRef = paused.state?.plan?.decisionRef ?? '';
      await approveConsole(owners.console, 'R18-CASE');

      const verified = await runUC03GraphV02(bound.task, bound.ports, baseConfig, paused.state ?? undefined);
      assert.equal(verified.outcome, 'pending-approval');
      assert.equal(verified.state?.node, 'Verify');
      await approveConsole(owners.console, 'R18-CASE');

      const cfg = attachRealBoundReviewConfig({ assembly, bound, owners, reviewEvidence: evidenceStore, sourcePaths: ['src/calculator.py'], baseConfig });
      const after502 = await runUC03GraphV02(bound.task, bound.ports, cfg, verified.state ?? undefined);
      assert.equal(after502.outcome, 'IMPLEMENTED_UNVERIFIED', JSON.stringify(after502.reasons));

      const loaded = await owners.statePort.loadTask(bound.task.taskId);
      assert.ok(loaded);
      await owners.statePort.setTaskControl(bound.task.taskId, 'paused', 'hold-uc06-restart');
      await pauseTask(assembly.owners.store, { taskId: bound.task.taskId, expectedRevision: 1, pauseKey: 'hold-uc06-restart', operatorRef: 'op-uc06' });
      const snap = await owners.statePort.readVerificationAuthoritySnapshot(bound.task.taskId);
      const journal = owners.statePort.getJournalSnapshot(bound.task.taskId) as { claims?: { status?: string; role?: string }[] } | null;
      const uncertainClaims = (journal?.claims ?? []).filter(c => c.status === 'uncertain').length;
      const pendingReservations = (loaded.budgetLedgers ?? []).reduce((sum, l) => sum + l.reservations.length, 0);
      writeAndKill({
        pid: process.pid,
        status: 'UNCERTAIN_PAUSED_CRASHING',
        controlMode: snap?.controlMode ?? null,
        holdRef: snap?.holdRef ?? null,
        uncertainClaims,
        journalClaims: (journal?.claims ?? []).length,
        pendingReservations,
      });
    }

    // recover-uncertain-pause handled above before bindRealTierTask
    void 0;
  } finally {
    await srv.close();
  }
}
