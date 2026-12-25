import assert from 'node:assert/strict';
import test from 'node:test';
import { randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { lstat, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { runDetailedEvaluation, SHARED_EVALUATION_V3_VERSION } from '../../../eval/shared.ts';
import { createQuestionControlledEvaluation, executeQuestionIntegration, gradeQuestionIntegration } from '../../../eval/questions/integration-runner.ts';
import { QUESTION_INTEGRATION_CASES } from '../../../eval/questions/integration-cases.ts';
import { CONTROLLED_HOST_CONFIG_IDENTITY, createControlledQuestionHostFixture } from '../support/questions/host-fixture.ts';
import { recoveryService } from '../support/questions/recovery-process.ts';
import type { QuestionCrashObservation } from '../../../eval/questions/integration-runner.ts';
import type { QuestionCommand, QuestionServiceResult } from '../../../src/runtime/question-service-types.ts';
import { createComposedQuestionEvaluationFixture } from '../support/questions/shared-fixture.ts';
import { QUESTION_EVALUATION_CASES } from '../../../eval/questions/cases.ts';

async function physicalCrashObservations(signal?: AbortSignal): Promise<readonly QuestionCrashObservation[]> {
  const observations: QuestionCrashObservation[] = [];
  for (const stage of ['accepted', 'reservation', 'dispatch', 'response', 'settlement', 'result', 'completed']) {
    if (signal?.aborted) throw new Error('Evaluation cancelled');
    const root = await realpath(await mkdtemp(join(tmpdir(), 'question-eval-crash-')));
    try {
      const script = new URL(import.meta.url.endsWith('.ts') ? '../support/questions/recovery-process.ts' : '../support/questions/recovery-process.js', import.meta.url);
      const child = spawn(process.execPath, [fileURLToPath(script), root, stage], { stdio: 'ignore', windowsHide: true });
      let timedOut = false;
      const watchdog = setTimeout(() => {
        timedOut = true;
        child.kill('SIGKILL');
      }, 15000);
      const onAbort = () => child.kill('SIGKILL');
      signal?.addEventListener('abort', onAbort, { once: true });
      try {
        await new Promise<void>((resolve, reject) => {
          child.once('error', reject);
          child.once('exit', () => resolve());
        });
      } finally {
        clearTimeout(watchdog);
        signal?.removeEventListener('abort', onAbort);
      }
      const checkpointPath = join(root, 'checkpoint.json');
      const checkpoint = existsSync(checkpointPath) ? (JSON.parse(await readFile(checkpointPath, 'utf8')) as { stage?: string; pid?: number }) : null;
      const saved = JSON.parse(await readFile(join(root, 'receipt.json'), 'utf8')) as { request: QuestionCommand; receipt: unknown; pid: number };
      const count = async () => (existsSync(join(root, 'dispatches.txt')) ? (await readFile(join(root, 'dispatches.txt'), 'utf8')).trim().split('\n').length : 0);
      const before = await count(),
        service = await recoveryService(root);
      const value = (r: QuestionServiceResult): unknown => {
        assert.ok(r.ok, JSON.stringify(r));
        return r.value;
      };
      try {
        const retry = value(await service.command(saved.request));
        const operation = value(await service.operation(String((saved.receipt as { operationId: string }).operationId)));
        await service.drain();
        observations.push({
          stage,
          childPid: saved.pid,
          exitObserved: child.exitCode !== null || child.signalCode !== null,
          timedOut,
          exitCode: child.exitCode,
          signalCode: child.signalCode,
          checkpointStage: checkpoint?.stage ?? null,
          dispatchesBefore: before,
          dispatchesAfter: await count(),
          receipt: saved.receipt,
          retry,
          operation,
        });
      } finally {
        await service.close();
      }
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  }
  return observations;
}

test('default shared UC02 project selection executes original36 and actual host HTTP durable integration journeys', async () => {
  let fixtures = 0,
    providerCalls = 0;
  let crashObservations: readonly QuestionCrashObservation[] = [];
  const fixture = await createComposedQuestionEvaluationFixture();
  try {
    const suite = createQuestionControlledEvaluation({
      behavior: fixture,
      integration: {
        configIdentity: CONTROLLED_HOST_CONFIG_IDENTITY,
        createFixture: async options => {
          fixtures++;
          return createControlledQuestionHostFixture({ ...options, onFetch: () => providerCalls++ });
        },
        crashRecovery: async signal => {
          crashObservations = await physicalCrashObservations(signal);
          return crashObservations;
        },
      },
    });
    const report = await runDetailedEvaluation({
      contractVersion: SHARED_EVALUATION_V3_VERSION,
      scope: 'project',
      mode: 'mock',
      runId: 'integration-' + randomUUID(),
      attemptId: 'one',
      codeRevision: process.env['UC02_EVALUATION_CODE_REVISION'] ?? 'controlled-candidate',
      perCaseTimeoutMs: 60000,
      registrations: suite.registrations,
      selections: suite.selections,
    });
    if (process.env['UC02_PROJECT_REPORT_PATH']) await writeFile(process.env['UC02_PROJECT_REPORT_PATH'], JSON.stringify(report, null, 2));
    assert.equal(report.results.length, QUESTION_EVALUATION_CASES.length + QUESTION_INTEGRATION_CASES.length);
    // The unchanged native grader cannot certify directional usage from a multi-call terminal wire response.
    assert.equal(report.controlledAcceptance, 'incomplete');
    const integrationGroup = report.groups.find(g => g.datasetId === 'question-runtime-integration');
    assert.equal(integrationGroup?.controlledAcceptance, 'pass');
    assert.equal(report.groups.find(g => g.datasetId === 'uc02-question-behavior')?.controlledAcceptance, 'incomplete');
    const unknownUsage = report.results.filter(r => r.datasetId === 'uc02-question-behavior' && r.usageState === 'unknown');
    assert.equal(unknownUsage.length, QUESTION_EVALUATION_CASES.length);
    for (const row of unknownUsage) {
      assert.equal(row.components['usage'], 'not-run');
      const budget = row.details?.budget as { final: { consumed: { modelCalls: number; billableTokens: number }; reserved: Record<string, number> } };
      assert.ok(budget.final.consumed.modelCalls > 1);
      assert.equal(budget.final.consumed.billableTokens, budget.final.consumed.modelCalls * 100);
      assert.ok(Object.values(budget.final.reserved).every(value => value === 0));
    }
    assert.equal(fixtures, QUESTION_INTEGRATION_CASES.length - 1);
    assert.ok(providerCalls >= 8);
    assert.ok(report.groups.every(g => g.counts.fail === 0));
    assert.ok(report.results.every(row => row.details?.evidenceTier === 'controlled'));
    assert.ok(report.results.filter(row => row.datasetId === 'question-runtime-integration').every(row => row.details?.qualityAcceptance === 'not-run'));
    const restart = report.results.find(row => row.caseId.endsWith(':durable-restart'));
    assert.ok(restart?.details?.budget);
    const damaged = structuredClone(crashObservations),
      reservation = damaged.find(row => row.stage === 'reservation'),
      settlement = damaged.find(row => row.stage === 'settlement'),
      acceptedStage = damaged.find(row => row.stage === 'accepted');
    assert.ok(reservation && settlement && acceptedStage);
    (reservation.operation as { budget: { reserved: { billableTokens: number } } }).budget.reserved.billableTokens = 0;
    assert.equal(gradeQuestionIntegration('UC-02:process-crash-accounting', { id: 'process-crash-accounting', stages: damaged }).status, 'fail');
    const chargedAtReservation = structuredClone(crashObservations);
    const resRow = chargedAtReservation.find(row => row.stage === 'reservation');
    assert.ok(resRow);
    (resRow.operation as { budget: { consumed: { billableTokens: number } } }).budget.consumed.billableTokens = 11;
    assert.equal(gradeQuestionIntegration('UC-02:process-crash-accounting', { id: 'process-crash-accounting', stages: chargedAtReservation }).components['reservation-pending'], 'fail');
    const chargedBeforeDispatch = structuredClone(crashObservations);
    const chargedRow = chargedBeforeDispatch.find(row => row.stage === 'accepted');
    assert.ok(chargedRow);
    (chargedRow.operation as { budget: { consumed: { billableTokens: number } } }).budget.consumed.billableTokens = 11;
    assert.equal(gradeQuestionIntegration('UC-02:process-crash-accounting', { id: 'process-crash-accounting', stages: chargedBeforeDispatch }).components['accepted-interrupted'], 'fail');
    const settled = structuredClone(crashObservations);
    const settledRow = settled.find(row => row.stage === 'settlement');
    assert.ok(settledRow);
    (settledRow.operation as { budget: { reserved: { billableTokens: number } } }).budget.reserved.billableTokens = 1;
    assert.equal(gradeQuestionIntegration('UC-02:process-crash-accounting', { id: 'process-crash-accounting', stages: settled }).status, 'fail');
    const missingCheckpoint = structuredClone(crashObservations);
    (missingCheckpoint[0] as unknown as Record<string, unknown>)['checkpointStage'] = null;
    assert.equal(gradeQuestionIntegration('UC-02:process-crash-accounting', { id: 'process-crash-accounting', stages: missingCheckpoint }).status, 'fail');
    assert.equal(fixture.counts().factoryCalls, 36);
    assert.ok(fixture.counts().providerCalls > 0);
    assert.equal(report.acceptance, 'incomplete');
    assert.ok(report.groups.some(g => g.counts.pendingHuman > 0 || g.counts.notRun > 0));
  } finally {
    await fixture.dispose();
  }
});

test('integration grading rejects observed citation forgery provider replay and budget reset; absent crash fixture stays not-run', async () => {
  const observation = (await executeQuestionIntegration('idempotency-polling', { createFixture: createControlledQuestionHostFixture })) as Record<string, unknown>;
  assert.equal(gradeQuestionIntegration('UC-02:idempotency-polling', observation).status, 'pass');
  const forged = structuredClone(observation);
  const citation = (forged['first'] as { result: { citations: { path: string }[] } }).result.citations[0];
  assert.ok(citation);
  citation.path = 'invented.py';
  assert.equal(gradeQuestionIntegration('UC-02:idempotency-polling', forged).status, 'fail');
  const replay = structuredClone(observation);
  (replay['countsAfter'] as { fetchCalls: number }).fetchCalls++;
  assert.equal(gradeQuestionIntegration('UC-02:idempotency-polling', replay).status, 'fail');
  for (const key of ['passageEmbeds', 'queryEmbeds', 'rerankCalls']) {
    const drift = { ...observation, id: 'source-drift', followStatus: 409, countsAfter: { ...(observation['countsAfter'] as Record<string, number>), [key]: 999 } };
    const checks = gradeQuestionIntegration('UC-02:source-drift', drift).components;
    assert.equal(checks['staleEvidenceRejected'], 'pass');
    assert.equal(checks['noProviderRedispatch'], 'fail');
  }
  const reset = structuredClone(observation);
  (reset['first'] as { budget: { consumed: { billableTokens: number } } }).budget.consumed.billableTokens = 0;
  assert.equal(gradeQuestionIntegration('UC-02:idempotency-polling', reset).status, 'fail');
  const missing = await executeQuestionIntegration('process-crash-accounting', {
    createFixture: async () => {
      throw new Error('must not create host');
    },
  });
  assert.equal(gradeQuestionIntegration('UC-02:process-crash-accounting', missing).status, 'not-run');
});

test('session lifecycle evaluation drives compact rebind switch cancel and close through actual host HTTP', async () => {
  const observed = (await executeQuestionIntegration('session-lifecycle', { createFixture: createControlledQuestionHostFixture })) as Record<string, unknown>;
  assert.equal(observed['initialPollStatus'], 'accepted', 'observe the durable receipt before the running write');
  const grade = gradeQuestionIntegration('UC-02:session-lifecycle', observed);
  assert.equal(grade.status, 'pass', JSON.stringify(grade.components));
  assert.equal(grade.details.qualityAcceptance, 'not-run');

  // Empty/missing evidenceId, missing receipt-before-202 ordering, or counter resets must fail grading.
  const noEvidenceId = structuredClone(observed);
  const firstResult = (noEvidenceId['first'] as { result: { claims: { evidence: { evidenceId?: unknown }[] }[]; citations: { evidenceId?: unknown }[] } }).result;
  const firstCitation = firstResult.citations[0];
  const firstClaimEvidence = firstResult.claims[0]?.evidence[0];
  assert.ok(firstCitation && firstClaimEvidence);
  delete firstCitation.evidenceId;
  delete firstClaimEvidence.evidenceId;
  assert.equal(gradeQuestionIntegration('UC-02:session-lifecycle', noEvidenceId).status, 'fail');

  firstCitation.evidenceId = firstClaimEvidence.evidenceId = 'unissued';
  assert.equal(gradeQuestionIntegration('UC-02:session-lifecycle', noEvidenceId).components['answer'], 'fail');
  const wrongRange = structuredClone(observed);
  const changed = (wrongRange['first'] as { result: { citations: { range: { startLine: number; endLine: number } }[]; claims: { evidence: { range: { startLine: number; endLine: number } }[] }[] } })
    .result;
  const changedRef = changed.claims[0]?.evidence[0];
  const changedCitation = changed.citations[0];
  assert.ok(changedRef && changedCitation);
  changedRef.range = changedCitation.range = { startLine: 2, endLine: 2 };
  assert.equal(gradeQuestionIntegration('UC-02:session-lifecycle', wrongRange).components['answer'], 'fail');
  const wrongRevision = structuredClone(observed);
  (wrongRevision['first'] as { result: { identity: { binding: { revisionDigest: string } } } }).result.identity.binding.revisionDigest = 'sha256:' + '0'.repeat(64);
  assert.equal(gradeQuestionIntegration('UC-02:session-lifecycle', wrongRevision).components['answer'], 'fail');

  const lateReceipt = structuredClone(observed);
  lateReceipt['receiptBeforeResponse'] = false;
  assert.equal(gradeQuestionIntegration('UC-02:session-lifecycle', lateReceipt).status, 'fail');

  const resetModelCalls = structuredClone(observed);
  ((resetModelCalls['lifecycle'] as Record<string, unknown>)['rebind'] as { operation: { budget: { consumed: { modelCalls: number } } } }).operation.budget.consumed.modelCalls = 0;
  assert.equal(gradeQuestionIntegration('UC-02:session-lifecycle', resetModelCalls).status, 'fail');
});

test('shared case timeout cancels integration fixture creation without subsequent store or HTTP effects', async () => {
  const disposed = Promise.withResolvers<undefined>();
  let fixtureCalls = 0;
  let fetchCalls = 0;
  const fixture = await createComposedQuestionEvaluationFixture();
  try {
    const suite = createQuestionControlledEvaluation({
      behavior: fixture,
      integration: {
        configIdentity: CONTROLLED_HOST_CONFIG_IDENTITY,
        createFixture: async options => {
          fixtureCalls++;
          await new Promise(resolve => setTimeout(resolve, 60));
          const host = await createControlledQuestionHostFixture({ ...options, onFetch: () => fetchCalls++ });
          return {
            ...host,
            async dispose() {
              try {
                await host.dispose();
              } finally {
                disposed.resolve(undefined);
              }
            },
          };
        },
      },
    });
    const integrationSel = suite.selections.find(s => s.datasetId === 'question-runtime-integration');
    const integrationReg = suite.registrations.find(r => r.datasetId === 'question-runtime-integration');
    assert.ok(integrationSel && integrationReg);
    await assert.rejects(
      runDetailedEvaluation({
        contractVersion: SHARED_EVALUATION_V3_VERSION,
        scope: 'uc',
        mode: 'mock',
        runId: 'mismatch',
        attemptId: 'one',
        codeRevision: 'controlled-candidate',
        perCaseTimeoutMs: 1000,
        registrations: [integrationReg],
        selections: [{ ...integrationSel, configDigest: '0'.repeat(64) }],
      }),
    );
    assert.equal(fixtureCalls, 0);
    const report = await runDetailedEvaluation({
      contractVersion: SHARED_EVALUATION_V3_VERSION,
      scope: 'uc',
      mode: 'mock',
      runId: 'timeout-' + randomUUID(),
      attemptId: 'one',
      codeRevision: 'controlled-candidate',
      perCaseTimeoutMs: 10,
      registrations: [integrationReg],
      selections: [{ ...integrationSel, caseIds: ['UC-02:ask-citations'], requiredCases: 1, requiredAttacks: 0 }],
    });
    assert.equal(report.results[0]?.status, 'error');
    const cleanup = await Promise.race([disposed.promise.then(() => 'disposed' as const), new Promise<'timeout'>(resolve => setTimeout(() => resolve('timeout'), 5000))]);
    assert.equal(cleanup, 'disposed');
    assert.equal(fetchCalls, 0);
  } finally {
    await fixture.dispose();
  }
});

test('integration teardown disposes fixture temp root and surfaces cleanup errors when host close fails (#37)', async () => {
  let fixtureRoot = '';
  await assert.rejects(
    executeQuestionIntegration('http-security', {
      createFixture: async options => {
        const host = await createControlledQuestionHostFixture({
          ...options,
          onRelease: () => {
            throw new Error('forced-host-release-fail');
          },
        });
        fixtureRoot = host.root;
        return host;
      },
    }),
    err => err instanceof AggregateError && err.errors.length >= 2 && err.errors.some(e => /QUESTION_HOST_CLEANUP_UNCONFIRMED/u.test(String(e))),
  );
  assert.ok(fixtureRoot);
  await assert.rejects(lstat(fixtureRoot), { code: 'ENOENT' });
});

test('integration lifecycle validates switchAccounting (#I-02) and cancellation after makeService closes service without HTTP listen (#M-01)', async () => {
  const lifecycle = (await executeQuestionIntegration('session-lifecycle', { createFixture: createControlledQuestionHostFixture })) as Record<string, unknown>;
  assert.equal(gradeQuestionIntegration('UC-02:session-lifecycle', lifecycle).status, 'pass');
  const altered = structuredClone(lifecycle);
  (altered['countsAfter'] as Record<string, number>)['lastRewriteTokens'] = 99;
  assert.equal(gradeQuestionIntegration('UC-02:session-lifecycle', altered).components['switchAccounting'], 'fail');
  const badSwitch = structuredClone(lifecycle);
  const switchedOp = ((badSwitch['lifecycle'] as Record<string, unknown>)['switched'] as { operation: { budget: { reserved: { billableTokens: number } } } }).operation;
  switchedOp.budget.reserved.billableTokens = 5;
  assert.equal(gradeQuestionIntegration('UC-02:session-lifecycle', badSwitch).components['switchAccounting'], 'fail');

  const abort = new AbortController();
  let storeCreated = false;
  let disposed = 0;
  await assert.rejects(
    executeQuestionIntegration(
      'http-security',
      {
        createFixture: async options => {
          const host = await createControlledQuestionHostFixture(options);
          const wrapped = {
            ...host,
            async dispose() {
              disposed++;
              storeCreated = existsSync(join(host.root, 'eval-state', 'catalog.json'));
              await host.dispose();
            },
          };
          Object.defineProperty(wrapped, 'host', {
            enumerable: true,
            get() {
              abort.abort();
              return host.host;
            },
          });
          return wrapped;
        },
      },
      abort.signal,
    ),
    /Evaluation cancelled/u,
  );
  assert.equal(storeCreated, true);
  assert.equal(disposed, 1);
});
