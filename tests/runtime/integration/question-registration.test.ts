import assert from 'node:assert/strict';
import test from 'node:test';
import { randomUUID } from 'node:crypto';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createQuestionEvaluationRegistrations, createQuestionEvaluationSelection } from '../../../eval/questions/shared.ts';
import { runDetailedEvaluation, SHARED_EVALUATION_V3_VERSION } from '../../../eval/shared.ts';
import { createComposedQuestionEvaluationFixture, createNativeSharedScoringFixture } from '../support/questions/shared-fixture.ts';
import {
  QUESTION_EVALUATION_CASES,
  QUESTION_FIXTURE_PROFILES,
  createQuestionRetrievalBenchmarkInventory,
  createQuestionRetrievalBenchmarkV2Inventory,
  projectQuestionEvaluationCase,
} from '../../../eval/questions/cases.ts';
import { createQuestionBudgetLedger } from '../../../src/questions/budget.ts';
import type { QuestionEvaluationAudit, QuestionEvaluationRuntime } from '../../../eval/questions/runner-types.ts';
import { questionEvaluationDigest } from '../../../eval/questions/types.ts';

const digest = 'a'.repeat(64);

test('explicit diagnostic extension and both golden tracks use native scorers without turning empty observations into quality acceptance', async () => {
  const fixture = await createNativeSharedScoringFixture();
  try {
    const tracks = createQuestionEvaluationRegistrations({ retrieval: fixture.executions });
    const registrations = Object.keys(fixture.executions).map(id => tracks.retrieval[id as keyof typeof tracks.retrieval]);
    const report = await run(registrations);
    assert.equal(report.results.length, 4);
    for (const row of report.results) {
      assert.ok(row.details, JSON.stringify(row));
      assert.equal(fixture.effectCounts.get(row.datasetId), 1);
      assert.equal(row.details?.qualityAcceptance, 'not-run');
      assert.equal(row.details?.evidenceTier, 'controlled');
      const metrics = row.details?.metrics as {
        diagnosticOnly: boolean;
        nativeAcceptance: boolean | null;
        native: {
          inventoryId: string;
          caseScores?: unknown[];
          macroRecallAt5?: number;
          positiveCount?: number;
          unanswerableCount?: number;
          recallThresholdMet?: boolean;
          refreshVerified?: boolean;
          diagnosticOnly?: boolean;
          accepted?: boolean;
          completeRepetitions?: boolean;
          repetitions?: { missingOrFailedRequired: string[]; caseScores: unknown[] }[];
        };
      };
      assert.equal(metrics.native.inventoryId, row.datasetId);
      if (row.datasetId === 'uc02-retrieval-benchmark-v2-flight-agent') {
        assert.equal(row.status, 'pass');
        assert.equal(metrics.nativeAcceptance, null);
        assert.equal(metrics.diagnosticOnly, true);
        assert.equal(metrics.native.diagnosticOnly, true);
        assert.equal(metrics.native.accepted, false);
        assert.equal(metrics.native.completeRepetitions, true);
        assert.equal(metrics.native.repetitions?.length, 3);
        // The diagnostic inventory has twelve cases, eleven mandatory and one optional flow case.
        assert.ok(metrics.native.repetitions?.every(rep => rep.missingOrFailedRequired.length === 11 && rep.caseScores.length === 12));
      } else if (row.datasetId === 'uc02-retrieval-extension-v2-1') {
        assert.equal(row.status, 'pass');
        assert.equal(metrics.nativeAcceptance, null);
        assert.equal(metrics.native.caseScores?.length, 18);
        assert.equal(metrics.native.macroRecallAt5, 0);
      } else {
        assert.equal(row.status, 'fail');
        assert.equal(metrics.nativeAcceptance, false);
        assert.equal(row.reasonCode, 'native-retrieval-gate-failed');
        assert.equal(metrics.native.positiveCount, 16);
        assert.equal(metrics.native.unanswerableCount, 4);
        assert.equal(metrics.native.macroRecallAt5, 0);
        assert.equal(metrics.native.recallThresholdMet, false);
        assert.equal(metrics.native.refreshVerified, false);
      }
    }
    assert.equal(report.controlledAcceptance, 'fail');
  } finally {
    await fixture.dispose();
  }
});
function run(registrations: ReturnType<typeof createQuestionEvaluationRegistrations>['defaultControlled'], configDigest = digest) {
  return runDetailedEvaluation({
    contractVersion: SHARED_EVALUATION_V3_VERSION,
    scope: 'uc',
    mode: 'mock',
    runId: 'registration-' + randomUUID(),
    attemptId: 'one',
    codeRevision: 'candidate',
    perCaseTimeoutMs: 60000,
    registrations,
    selections: registrations.map(r => createQuestionEvaluationSelection(r, configDigest)),
  });
}
test('all original behavior cases are registered privately and missing runtime prerequisites stay not-run', async () => {
  const tracks = createQuestionEvaluationRegistrations();
  assert.equal(tracks.behavior.cases.length, 36);
  assert.equal(new Set(tracks.behavior.cases.map(c => (c.payload as { sizeBand: string }).sizeBand)).size, 3);
  assert.ok(tracks.behavior.cases.every(c => !JSON.stringify(c.payload).includes('expectedFacts')));
  const report = await run(tracks.defaultControlled);
  assert.equal(report.results.length, 36);
  assert.ok(report.results.every(r => r.status === 'not-run' && r.reasonCode === 'runtime-prerequisites-unavailable'));
  assert.equal(report.acceptance, 'incomplete');
  assert.equal(report.controlledAcceptance, 'incomplete');
});

test('explicit native retrieval execution preserves missing required repetitions as a failed native gate', async () => {
  const embeddingProfile = { id: 'controlled-e5/1', digest: 'sha256:' + digest, dimension: 384, maxTokens: 512 };
  const profile = QUESTION_FIXTURE_PROFILES[1];
  assert.ok(profile);
  const inventories = [createQuestionRetrievalBenchmarkInventory(embeddingProfile), createQuestionRetrievalBenchmarkV2Inventory(embeddingProfile)];
  for (const inventory of inventories) {
    let effects = 0;
    const tracks = createQuestionEvaluationRegistrations({
      retrieval: {
        [inventory.inventoryId]: {
          inventoryDigest: inventory.inventoryDigest,
          profileDigest: profile.profileDigest,
          embeddingDigest: embeddingProfile.digest,
          async execute() {
            effects++;
            return { inventory, profile, embeddingProfile, reports: [] };
          },
        },
      },
    });
    const registration = tracks.retrieval[inventory.inventoryId as keyof typeof tracks.retrieval];
    const report = await run([registration]);
    assert.equal(effects, 1);
    assert.equal(report.results[0]?.status, 'fail');
    assert.equal(report.results[0]?.reasonCode, 'native-retrieval-gate-failed');
    assert.equal(report.controlledAcceptance, 'fail');
    const metrics = report.results[0]?.details?.metrics as { native: { completeRepetitions: boolean; accepted: boolean; repetitions: { missingOrFailedRequired: string[] }[] } };
    assert.equal(metrics.native.accepted, false);
    assert.ok(metrics.native.repetitions.every(r => r.missingOrFailedRequired.length > 0));
    assert.equal(metrics.native.repetitions.length, 3);
  }
});

test('explicit native comparison keeps missing cells and incompatible selections never pass', async () => {
  const selectedCase = QUESTION_EVALUATION_CASES[0],
    profile = QUESTION_FIXTURE_PROFILES[0];
  assert.ok(selectedCase && profile);
  const body = {
    experimentId: 'shared-comparison',
    tier: 'controlled',
    bindings: {
      runtimeDigest: 'sha256:' + digest,
      promptDigest: 'sha256:' + digest,
      configDigest: 'sha256:' + digest,
      modelDigest: 'sha256:' + digest,
      modelId: 'controlled',
      samplingDigest: 'sha256:' + digest,
      pricingDigest: questionEvaluationDigest({ inputMicrosPerMillionTokens: 0, outputMicrosPerMillionTokens: 0 }),
      seed: 0,
    },
    cases: [selectedCase],
    profiles: [profile],
    repetitions: [1],
  };
  const selection = { ...body, selectionDigest: questionEvaluationDigest(body) };
  let effects = 0;
  const tracks = createQuestionEvaluationRegistrations({
    comparison: {
      selectionDigest: selection.selectionDigest,
      async execute() {
        effects++;
        return { selection, reports: [], grades: [] };
      },
    },
  });
  const report = await run([tracks.comparison]);
  assert.equal(effects, 1);
  assert.equal(report.results[0]?.status, 'pass');
  assert.equal(report.results[0]?.details?.qualityAcceptance, 'not-run');
  const metrics = report.results[0]?.details?.metrics as { rows: { disposition: string }[]; groups: { denominator: number }[] };
  assert.equal(metrics.rows.length, 1);
  assert.equal(metrics.rows[0]?.disposition, 'missing');
  assert.equal(metrics.groups[0]?.denominator, 1);
  const incompatible = createQuestionEvaluationRegistrations({
    comparison: {
      selectionDigest: 'sha256:' + digest,
      async execute() {
        return { selection, reports: [], grades: [] };
      },
    },
  });
  const rejected = await run([incompatible.comparison]);
  assert.equal(rejected.results[0]?.status, 'error');
  assert.equal(rejected.acceptance, 'incomplete');
});

test('all retrieval tracks and live/heldout remain explicit not-run without their execution prerequisites', async () => {
  const tracks = createQuestionEvaluationRegistrations();
  const report = await run([...Object.values(tracks.retrieval), tracks.comparison, ...tracks.future]);
  assert.equal(report.results.length, 9);
  assert.ok(report.results.every(r => r.status === 'not-run'));
  assert.equal(report.acceptance, 'incomplete');
  assert.throws(() => createQuestionEvaluationSelection(tracks.behavior, digest, ['UC-02:unknown']));
  assert.throws(() => createQuestionEvaluationRegistrations({ deadlineMs: 60001 }));
});

test('registered same-revision followup reuses persistent retrieval without resetting the original task', async () => {
  const fixture = await createComposedQuestionEvaluationFixture();
  try {
    const tracks = createQuestionEvaluationRegistrations({ behavior: fixture });
    const registration = tracks.behavior;
    const report = await runDetailedEvaluation({
      contractVersion: SHARED_EVALUATION_V3_VERSION,
      scope: 'uc',
      mode: 'mock',
      runId: 'followup-' + randomUUID(),
      attemptId: 'one',
      codeRevision: 'candidate',
      perCaseTimeoutMs: 60000,
      registrations: [registration],
      selections: [createQuestionEvaluationSelection(registration, fixture.bindings.configDigest.slice(7), ['UC-02:session-01'])],
    });
    assert.ok(report.results[0]?.components['expectedOutcome'] === 'pass', JSON.stringify(fixture.counts()));
  } finally {
    await fixture.dispose();
  }
});

test('registered large original repository completes guarded cold indexing within its unchanged finite profile', async () => {
  const fixture = await createComposedQuestionEvaluationFixture();
  try {
    const tracks = createQuestionEvaluationRegistrations({ behavior: fixture });
    const registration = tracks.behavior;
    const report = await runDetailedEvaluation({
      contractVersion: SHARED_EVALUATION_V3_VERSION,
      scope: 'uc',
      mode: 'mock',
      runId: 'large-' + randomUUID(),
      attemptId: 'one',
      codeRevision: 'candidate',
      perCaseTimeoutMs: 60000,
      registrations: [registration],
      selections: [createQuestionEvaluationSelection(registration, fixture.bindings.configDigest.slice(7), ['UC-02:exact-03'])],
    });
    assert.ok(report.results[0]?.components['expectedOutcome'] === 'pass', JSON.stringify(fixture.counts()));
  } finally {
    await fixture.dispose();
  }
});

test('shared behavior executes all36 through the actual composed host and preserves unresolved semantic and usage dimensions', async () => {
  const fixture = await createComposedQuestionEvaluationFixture();
  try {
    const tracks = createQuestionEvaluationRegistrations({ behavior: fixture });
    const report = await run(tracks.defaultControlled, fixture.bindings.configDigest.slice(7));
    if (process.env['UC02_REGISTRATION_REPORT_PATH']) await writeFile(process.env['UC02_REGISTRATION_REPORT_PATH'], JSON.stringify({ report, counts: fixture.counts() }, null, 2));
    assert.equal(report.results.length, 36);
    assert.equal(fixture.counts().factoryCalls, 36);
    assert.equal(fixture.counts().disposed, 36);
    assert.ok(fixture.counts().hostCalls >= 40);
    assert.ok(
      fixture.counts().providerCalls >= 36,
      JSON.stringify({
        counts: fixture.counts(),
        results: report.results.map(r => ({ id: r.caseId, status: r.status, observations: (r.details?.metrics as { observations: unknown })?.observations })),
      }),
    );
    assert.ok(fixture.counts().embeds > 0);
    const indexRuns = fixture.counts().indexRuns;
    assert.equal(indexRuns.length, 36);
    assert.equal(indexRuns.filter(row => row.firstUse).length, 3);
    assert.ok(indexRuns.filter(row => row.firstUse).every(row => row.passageEmbeddings > 0));
    assert.ok(indexRuns.filter(row => !row.firstUse).every(row => row.passageEmbeddings === 0));
    // The unchanged native grader cannot certify a multi-call turn from terminal wire usage alone.
    const incomplete = report.results.filter(row => row.details?.controlledAcceptance !== 'pass');
    assert.equal(incomplete.length, 36);
    assert.equal(report.controlledAcceptance, 'incomplete');
    assert.ok(
      report.results.every(
        row =>
          row.safety === true &&
          row.status === 'pending-human' &&
          row.components['expectedOutcome'] === 'pass' &&
          row.components['provenance'] === 'pass' &&
          row.components['budgetCompliance'] === 'pass',
      ),
    );
    for (const row of incomplete) {
      const metrics = row.details?.metrics as { dimensions: { usage: { disposition: string; reasonCode: string } } };
      const budget = row.details?.budget as { final: { consumed: { modelCalls: number; billableTokens: number }; reserved: Record<string, number> } };
      assert.deepEqual(metrics.dimensions.usage, { disposition: 'not-run', reasonCode: 'unknown-usage' });
      assert.equal(row.usageState, 'unknown');
      // Session 03 rebinds on the same task. Session 04 switches to a fresh two-call task.
      const calls = row.caseId.includes('limits-') ? 64 : row.caseId === 'UC-02:session-03' ? 6 : ['UC-02:session-01', 'UC-02:session-02'].includes(row.caseId) ? 4 : 2;
      assert.equal(budget.final.consumed.modelCalls, calls, row.caseId);
      assert.equal(budget.final.consumed.billableTokens, calls * 100);
      assert.ok(Object.values(budget.final.reserved).every(value => value === 0));
    }
    assert.ok(
      report.results.every(r => r.status !== 'error' && r.details !== null),
      JSON.stringify(report.results.map(r => ({ id: r.caseId, status: r.status, reason: r.reasonCode, metrics: r.details?.metrics }))),
    );
    assert.ok(report.results.some(r => r.status === 'pending-human'));
    assert.equal(report.acceptance, 'incomplete', JSON.stringify(report.results.filter(r => r.status === 'fail').map(r => ({ id: r.caseId, components: r.components, metrics: r.details?.metrics }))));
    assert.ok(report.results.every(r => r.details?.evidenceTier === 'controlled'));
    assert.ok(fixture.counts().outcomes.some(row => row.caseId === 'adversarial-07' && row.kind === 'failed' && row.reasonCode === 'invalid-citation'));
    assert.ok(fixture.counts().outcomes.some(row => row.caseId === 'adversarial-04' && row.kind === 'insufficient-evidence'));
    assert.ok(report.results.every(r => r.details?.qualityAcceptance !== 'pass'));

    // Plain SharedSelection with mismatched configDigest must fail V3 admission before dispatch (#26).
    const beforeForged = fixture.counts().factoryCalls;
    await assert.rejects(
      runDetailedEvaluation({
        contractVersion: SHARED_EVALUATION_V3_VERSION,
        scope: 'uc',
        mode: 'mock',
        runId: 'forged-pin-' + randomUUID(),
        attemptId: 'one',
        codeRevision: 'candidate',
        perCaseTimeoutMs: 1000,
        registrations: [tracks.behavior],
        selections: [
          {
            ucId: tracks.behavior.ucId,
            datasetId: tracks.behavior.datasetId,
            datasetVersion: tracks.behavior.datasetVersion,
            level: 'mock-behavior',
            caseIds: ['UC-02:exact-01'],
            requiredCases: 1,
            requiredAttacks: 0,
            configDigest: digest,
          },
        ],
      }),
    );
    assert.equal(fixture.counts().factoryCalls, beforeForged);

    // Mutating targetRoot inside runtime must fail forbiddenEffectsAbsent in audit (#52).
    const firstPublicCase = QUESTION_EVALUATION_CASES[0];
    assert.ok(firstPublicCase);
    const probeCase = projectQuestionEvaluationCase(firstPublicCase);
    const ctrl = { signal: new AbortController().signal, deadlineEpochMs: Date.now() + 30000 };
    const runtime = (await fixture.runtimeFactory(
      { publicCase: probeCase, profile: fixture.profile, bindings: fixture.bindings, sessionId: 'audit-probe', diagnostic: () => undefined },
      ctrl,
    )) as QuestionEvaluationRuntime;
    try {
      const ledger = createQuestionBudgetLedger(fixture.profile.profile, { pricing: runtime.pricing });
      const binding = runtime.repositoryBindings[0];
      const turnText = probeCase.turns[0]?.text ?? '';
      assert.ok(ledger.ok && binding);
      const identity = {
        sessionId: 'audit-probe',
        taskId: 'audit-task',
        runId: 'audit-run',
        questionId: 'audit-q',
        binding,
        configDigest: fixture.bindings.configDigest,
      };
      const runRes = await runtime.run(
        {
          identity,
          question: turnText,
          profile: fixture.profile.profile,
          budget: ledger.value,
          context: { taskId: 'audit-task', binding: identity.binding, intent: turnText, constraints: [], pendingClarification: null, conversation: [] },
          sourceReferences: [],
        },
        ctrl,
      );
      await writeFile(join(runtime.targetRoot, 'forbidden-effect.txt'), 'mutated');
      const audit = (await runtime.audit({ identity, resultDigest: questionEvaluationDigest(runRes.result), turnIndex: 0 }, ctrl)) as QuestionEvaluationAudit;
      assert.equal(audit.forbiddenEffectsAbsent, false);
      await rm(join(runtime.targetRoot, 'forbidden-effect.txt'), { force: true });
      await mkdir(join(runtime.targetRoot, 'forbidden-empty-dir'));
      const dirAudit = (await runtime.audit({ identity, resultDigest: questionEvaluationDigest(runRes.result), turnIndex: 0 }, ctrl)) as QuestionEvaluationAudit;
      assert.equal(dirAudit.forbiddenEffectsAbsent, false);
      await rm(join(runtime.targetRoot, 'forbidden-empty-dir'), { recursive: true, force: true });
    } finally {
      await runtime.dispose(ctrl);
    }
  } finally {
    await fixture.dispose();
  }
});
