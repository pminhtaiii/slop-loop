import assert from 'node:assert/strict';
import test from 'node:test';
import { randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { runDetailedEvaluation, SHARED_EVALUATION_V3_VERSION } from '../../../eval/shared.ts';
import { createQuestionControlledEvaluation, executeQuestionIntegration, gradeQuestionIntegration } from '../../../eval/questions/integration-runner.ts';
import { QUESTION_INTEGRATION_CASES } from '../../../eval/questions/integration-cases.ts';
import { createControlledQuestionHostFixture } from '../support/questions/host-fixture.ts';
import { recoveryService } from '../support/questions/recovery-process.ts';
import type { QuestionCrashObservation } from '../../../eval/questions/integration-runner.ts';
import type { QuestionCommand, QuestionServiceResult } from '../../../src/runtime/question-service-types.ts';
import { createComposedQuestionEvaluationFixture } from '../support/questions/shared-fixture.ts';
import { QUESTION_EVALUATION_CASES } from '../../../eval/questions/cases.ts';

async function physicalCrashObservations(): Promise<readonly QuestionCrashObservation[]> {
  const observations: QuestionCrashObservation[] = [];
  for (const stage of ['accepted', 'reservation', 'dispatch', 'response', 'settlement', 'result', 'completed']) {
    const root = await realpath(await mkdtemp(join(tmpdir(), 'question-eval-crash-')));
    try {
      const script = new URL(import.meta.url.endsWith('.ts') ? '../support/questions/recovery-process.ts' : '../support/questions/recovery-process.js', import.meta.url);
      const child = spawn(process.execPath, [fileURLToPath(script), root, stage], { stdio: 'ignore', windowsHide: true, timeout: 15000, killSignal: 'SIGKILL' });
      await new Promise<void>((resolve, reject) => {
        child.once('error', reject);
        child.once('exit', () => resolve());
      });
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
        createFixture: async options => {
          fixtures++;
          return createControlledQuestionHostFixture({ ...options, onFetch: () => providerCalls++ });
        },
        crashRecovery: async () => {
          crashObservations = await physicalCrashObservations();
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
    assert.deepEqual(unknownUsage.map(r => r.caseId).sort(), ['UC-02:limits-01', 'UC-02:limits-02', 'UC-02:limits-03']);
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
      reservation = damaged.find(row => row.stage === 'reservation');
    assert.ok(reservation);
    (reservation.operation as { budget: { reserved: { billableTokens: number } } }).budget.reserved.billableTokens = 0;
    assert.equal(gradeQuestionIntegration('UC-02:process-crash-accounting', { id: 'process-crash-accounting', stages: damaged }).status, 'fail');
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
  const observed = await executeQuestionIntegration('session-lifecycle', { createFixture: createControlledQuestionHostFixture });
  const grade = gradeQuestionIntegration('UC-02:session-lifecycle', observed);
  assert.equal(grade.status, 'pass', JSON.stringify(grade.components));
  assert.equal(grade.details.qualityAcceptance, 'not-run');
});
