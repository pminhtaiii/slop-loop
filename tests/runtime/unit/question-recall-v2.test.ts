import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { validateQuestionBudgetProfile } from '../../../src/contracts/questions/validation.ts';
import type { QuestionAbsenceReceiptV1, QuestionRankedChunkV1, QuestionRetrievalResultV1 } from '../../../src/contracts/questions/contracts.ts';
import { isProtectedPath } from '../../../src/contracts/foundation/uc03.ts';
import { computeFileDigest, containsProtectedContent } from '../../../src/foundation/docker-workspace-policy.ts';
import { computeAbsenceQueryDigest } from '../../../src/questions/retrieval-absence.ts';
import { lineArray } from '../../../src/foundation/question-repository-primitives.ts';
import { createQuestionBudgetLedger } from '../../../src/questions/budget.ts';
import {
  BENCHMARK_V2_INVENTORY_ID,
  createFlightAgentBenchmarkInventory,
  createQuestionRetrievalBenchmarkV2Corpora,
  createQuestionRetrievalBenchmarkV2Inventory,
  projectRetrievalBenchmarkPublicCase,
  QUESTION_FIXTURE_PROFILES,
  type RetrievalBenchmarkCorpusSnapshot,
} from '../../../eval/questions/cases.ts';
import { loadFlightAgentCorpusFixture } from '../../../eval/questions/recall-v2-real-repo.ts';
import { evaluateRetrievalBenchmarkV2, toV1BenchmarkCase, validateRetrievalBenchmarkInventoryV2 } from '../../../eval/questions/recall-v2.ts';
import { questionEvaluationDigest } from '../../../eval/questions/types.ts';
import type {
  QuestionEvaluationObservationV1,
  QuestionEvaluationReportV1,
  QuestionIndexRefreshEvidenceV1,
  QuestionRetrievalBenchmarkCaseV2,
  QuestionRetrievalBenchmarkInventoryV2,
} from '../../../eval/questions/types.ts';

const embeddingProfile = {
  id: 'controlled-e5-v2/1',
  digest: computeFileDigest('controlled-e5-v2/1'),
  dimension: 384,
  maxTokens: 512,
} as const;

const corpora = createQuestionRetrievalBenchmarkV2Corpora();
const corpusByRevision = new Map<string, { readonly manifestDigest: string; readonly files: RetrievalBenchmarkCorpusSnapshot['files'] }>();
const snapshotByRevision = new Map<string, RetrievalBenchmarkCorpusSnapshot>();
for (const band of [corpora.small, corpora.medium, corpora.large]) {
  corpusByRevision.set(band.v1.revisionDigest, { manifestDigest: band.v1.manifestDigest, files: band.v1.files });
  corpusByRevision.set(band.v2.revisionDigest, { manifestDigest: band.v2.manifestDigest, files: band.v2.files });
  snapshotByRevision.set(band.v1.revisionDigest, band.v1);
  snapshotByRevision.set(band.v2.revisionDigest, band.v2);
}

const mediumProfile = QUESTION_FIXTURE_PROFILES.find(item => item.profileId === 'medium');
assert.ok(mediumProfile);
const profile = mediumProfile;

const configDigest = computeFileDigest('v2-config');
const bindings = {
  runtimeDigest: computeFileDigest('runtime'),
  promptDigest: computeFileDigest('prompt'),
  configDigest,
  modelDigest: computeFileDigest('model'),
  modelId: 'controlled-model',
  samplingDigest: computeFileDigest('sampling'),
  pricingDigest: questionEvaluationDigest({ inputMicrosPerMillionTokens: 0, outputMicrosPerMillionTokens: 0 }),
  seed: 0,
};

const countTokens = ({ text }: { readonly kind: 'passage'; readonly text: string }) => Math.max(1, Math.ceil(Buffer.byteLength(text, 'utf8') / 12));

function makeRankedHit(revision: RetrievalBenchmarkCorpusSnapshot, path: string, startLine: number, endLine: number, rank: number): QuestionRankedChunkV1 {
  const file = revision.files.get(path);
  assert.ok(file);
  const lines = lineArray(file.content.replace(/\r\n/gu, '\n'));
  const excerpt = lines.slice(startLine - 1, endLine).join('\n');
  const minTokens = countTokens({ kind: 'passage', text: JSON.stringify({ path, startLine, endLine, symbol: null, excerpt }) });
  return {
    chunkId: computeFileDigest(JSON.stringify([path, startLine, endLine, rank])),
    lane: 'semantic',
    rank,
    score: 1 - rank * 0.05,
    path,
    revisionDigest: revision.revisionDigest,
    originalByteDigest: file.originalByteDigest,
    excerptDigest: computeFileDigest(excerpt),
    startLine,
    endLine,
    normalizedByteLength: Buffer.byteLength(excerpt, 'utf8'),
    embeddingInputTokens: minTokens + 2,
  };
}

function makeReport(
  caseDef: QuestionRetrievalBenchmarkCaseV2,
  inventoryId: string,
  repetition: number,
  options: { readonly ranked?: readonly QuestionRankedChunkV1[] } = {},
): QuestionEvaluationReportV1 {
  const v1Case = toV1BenchmarkCase(caseDef);
  const publicCase = projectRetrievalBenchmarkPublicCase(v1Case, inventoryId);
  const binding = {
    repositoryId: caseDef.repositoryId,
    workspaceId: 'workspace',
    revisionDigest: caseDef.revisionDigest,
    policyDigest: computeFileDigest('policy'),
  };
  const ledger = createQuestionBudgetLedger(profile.profile, { pricing: { inputMicrosPerMillionTokens: 0, outputMicrosPerMillionTokens: 0 } });
  assert.ok(ledger.ok);
  const budget = ledger.value.snapshot();
  const snap = snapshotByRevision.get(caseDef.revisionDigest);
  const ranked =
    options.ranked ??
    (caseDef.family === 'absent-functionality' || !snap ? [] : caseDef.goldSpans.slice(0, 5).map((gold, idx) => makeRankedHit(snap, gold.path, gold.startLine, gold.endLine, idx + 1)));
  const generationId = `gen-${caseDef.sizeBand}-${caseDef.family === 'post-edit-question' ? 'v2' : 'v1'}`;
  const retrieval: QuestionRetrievalResultV1 =
    ranked.length > 0
      ? {
          schemaVersion: 'question-retrieval/1',
          status: 'complete',
          binding,
          generationId,
          manifestDigest: caseDef.manifestDigest,
          configDigest,
          embeddingDigest: embeddingProfile.digest,
          ranked,
        }
      : {
          schemaVersion: 'question-retrieval/1',
          status: 'empty',
          binding,
          generationId,
          manifestDigest: caseDef.manifestDigest,
          configDigest,
          embeddingDigest: embeddingProfile.digest,
          ranked: [],
        };
  const absenceReceipt: QuestionAbsenceReceiptV1 | undefined =
    caseDef.absenceDisposition === 'confirmed-not-found'
      ? {
          schemaVersion: 'question-retrieval/1',
          binding,
          snapshotId: 'snap-1',
          generationId,
          manifestDigest: caseDef.manifestDigest,
          normalizedQueryDigest: computeAbsenceQueryDigest(caseDef.query),
          scope: ['README.md'],
          exactDefinitionScan: 'complete',
          guardedLiteralScan: 'complete',
          exactDefinitionMatchCount: 0,
          guardedLiteralMatchCount: 0,
          omissionReasons: [],
        }
      : undefined;
  const outcome: QuestionEvaluationObservationV1['outcome'] =
    caseDef.family !== 'absent-functionality' ? 'answered' : caseDef.absenceDisposition === 'confirmed-not-found' ? 'not-found' : 'insufficient-evidence';
  const body: Omit<QuestionEvaluationObservationV1, 'observationDigest'> = {
    turnIndex: 0,
    identity: { sessionId: 'session-v2', taskId: 'task-v2', runId: `run-${caseDef.caseId}-${repetition}`, questionId: `q-${caseDef.caseId}`, binding, configDigest },
    outcome,
    resultDigest: questionEvaluationDigest({ caseId: caseDef.caseId, outcome }),
    durationMs: 10,
    usage: { status: 'complete', inputTokens: 100, outputTokens: 20 },
    budget,
    evidence: [],
    diagnostics: [],
    artifact: { status: 'unavailable', digest: null, reasonCode: 'not-configured' },
    retrieval,
    ...(absenceReceipt ? { absenceReceipt } : {}),
    checks: { provenance: 'pass', budgetCompliance: 'pass', metadata: 'pass', forbiddenEffects: 'pass' },
  };
  return {
    reportVersion: 'question-evaluation/1',
    experimentId: 'exp-v2',
    caseId: caseDef.caseId,
    caseDigest: publicCase.caseDigest,
    category: publicCase.category,
    sizeBand: caseDef.sizeBand,
    required: caseDef.required,
    repositoryId: caseDef.repositoryId,
    repositoryDigest: caseDef.revisionDigest,
    rubricDigest: questionEvaluationDigest('rubric'),
    profileId: profile.profileId,
    profileDigest: profile.profileDigest,
    bindings,
    repetition,
    tier: 'controlled',
    status: 'observed',
    reasonCode: 'none',
    turnBindings: [{ kind: 'question', repositoryDigest: caseDef.revisionDigest }],
    observations: [{ ...body, observationDigest: questionEvaluationDigest(body) }],
  };
}

function makeRefreshMap(inv: QuestionRetrievalBenchmarkInventoryV2): Map<string, QuestionIndexRefreshEvidenceV1> {
  const map = new Map<string, QuestionIndexRefreshEvidenceV1>();
  for (const item of inv.cases) {
    if (item.family !== 'post-edit-question' || !item.postEdit) continue;
    map.set(item.caseId, {
      previousGenerationId: `gen-${item.sizeBand}-v1`,
      generationId: `gen-${item.sizeBand}-v2`,
      previousRevisionDigest: item.postEdit.previousRevisionDigest,
      revisionDigest: item.revisionDigest,
      unchangedPaths: item.postEdit.expectedUnchangedPaths,
      embeddedPaths: item.postEdit.expectedChangedPaths,
      deletedPaths: item.postEdit.expectedDeletedPaths,
      reusedChunks: 10,
      vectorWrites: item.postEdit.expectedChangedPaths.length,
    });
  }
  return map;
}

test('synthetic Benchmark V2 corpora match ~1k/~10k/~30k LOC bands within contract caps', () => {
  assert.ok(corpora.small.stats.v1Lines >= 950 && corpora.small.stats.v1Lines <= 1500, `small=${corpora.small.stats.v1Lines}`);
  assert.ok(corpora.medium.stats.v1Lines >= 9500 && corpora.medium.stats.v1Lines <= 12000, `medium=${corpora.medium.stats.v1Lines}`);
  assert.ok(corpora.large.stats.v1Lines >= 28500 && corpora.large.stats.v1Lines <= 33000, `large=${corpora.large.stats.v1Lines}`);
  for (const band of [corpora.small, corpora.medium, corpora.large]) {
    assert.ok(band.stats.v1Files <= 2000 && band.stats.v2Files <= 2000);
    for (const [path, file] of band.v1.files.entries()) {
      assert.equal(isProtectedPath(path), false);
      assert.equal(containsProtectedContent(file.content), false);
    }
    assert.notEqual(band.v1.revisionDigest, band.v2.revisionDigest);
  }
});

function rebuildInventoryWithCasePatch(
  inv: QuestionRetrievalBenchmarkInventoryV2,
  caseId: string,
  patch: Partial<Omit<QuestionRetrievalBenchmarkCaseV2, 'caseDigest'>>,
): QuestionRetrievalBenchmarkInventoryV2 {
  const cases = inv.cases.map(item => {
    if (item.caseId !== caseId) return item;
    const updatedBase: QuestionRetrievalBenchmarkCaseV2 = { ...item, ...patch };
    return {
      ...updatedBase,
      caseDigest: projectRetrievalBenchmarkPublicCase(toV1BenchmarkCase(updatedBase), inv.inventoryId).caseDigest,
    };
  });
  const body = Object.fromEntries(Object.entries({ ...inv, cases }).filter(([key]) => key !== 'inventoryDigest'));
  return { ...body, inventoryDigest: questionEvaluationDigest(body) } as unknown as QuestionRetrievalBenchmarkInventoryV2;
}

test('validateRetrievalBenchmarkInventoryV2 verifies 36-case V2 inventory and rejects invariant violations', () => {
  const inventory = createQuestionRetrievalBenchmarkV2Inventory(embeddingProfile);
  assert.equal(inventory.cases.length, 36);
  const valid = validateRetrievalBenchmarkInventoryV2(inventory, corpusByRevision, countTokens);
  assert.equal(valid.ok, true);

  const tamperedDigest = { ...inventory, inventoryDigest: computeFileDigest('tampered') };
  assert.equal(validateRetrievalBenchmarkInventoryV2(tamperedDigest, corpusByRevision, countTokens).ok, false);

  const leakedInv = rebuildInventoryWithCasePatch(inventory, 'v2-sm-exact-02', {
    query: 'Quy định hàm verify_formulary nằm ở đâu?',
  });
  assert.equal(validateRetrievalBenchmarkInventoryV2(leakedInv, corpusByRevision, countTokens).ok, false);

  const wrongReqInv = rebuildInventoryWithCasePatch(inventory, 'v2-md-exact-01', { required: false });
  assert.equal(validateRetrievalBenchmarkInventoryV2(wrongReqInv, corpusByRevision, countTokens).ok, false);
});

test('evaluateRetrievalBenchmarkV2 scores against file records captured before admission', () => {
  const inventory = createQuestionRetrievalBenchmarkV2Inventory(embeddingProfile);
  const caseDef = inventory.cases.find(item => item.caseId === 'v2-sm-exact-02');
  assert.ok(caseDef);
  const gold = caseDef.goldSpans[0];
  assert.ok(gold);
  const corpus = corpusByRevision.get(caseDef.revisionDigest);
  assert.ok(corpus);
  const file = corpus.files.get(gold.path);
  assert.ok(file);
  const mutableFile = { ...file };
  const files = new Map(corpus.files).set(gold.path, mutableFile);
  const mutableCorpus = new Map(corpusByRevision).set(caseDef.revisionDigest, { ...corpus, files });
  const report = makeReport(caseDef, BENCHMARK_V2_INVENTORY_ID, 1);

  const result = evaluateRetrievalBenchmarkV2({
    inventory,
    profile,
    embeddingProfile,
    corpusByRevision: mutableCorpus,
    repetitions: [1],
    countTokens,
    get reports() {
      mutableFile.content = 'changed after admission';
      mutableFile.originalByteDigest = computeFileDigest(mutableFile.content);
      return [report];
    },
  });

  assert.equal(result.ok, true);
  const score = result.evaluation.repetitions[0]?.caseScores.find(item => item.caseId === caseDef.caseId);
  assert.equal(score?.recallAt5, 1);
});

test('evaluateRetrievalBenchmarkV2 enforces Option B per-band gate, full repetitions, and corpus verification', () => {
  const inventory = createQuestionRetrievalBenchmarkV2Inventory(embeddingProfile);
  const refreshByCaseId = makeRefreshMap(inventory);
  const allReports = [1, 2, 3].flatMap(rep => inventory.cases.map(item => makeReport(item, BENCHMARK_V2_INVENTORY_ID, rep)));
  const passing = evaluateRetrievalBenchmarkV2({
    inventory,
    profile,
    embeddingProfile,
    reports: allReports,
    corpusByRevision,
    refreshByCaseId,
    countTokens,
  });
  assert.equal(passing.ok, true);
  assert.equal(passing.evaluation.accepted, true);
  assert.equal(passing.evaluation.diagnosticOnly, false);
  for (const rep of passing.evaluation.repetitions) {
    assert.equal(rep.bands.length, 3);
    assert.ok(rep.bands.every(band => band.macroRecallAt5 === 1 && band.accepted));
  }

  // Option B: Failing `large` below 0.8 (3 failed cases => large=0.7) fails overall even when aggregate is 0.9!
  const degradedReports = [1, 2, 3].flatMap(rep =>
    inventory.cases.map(item => {
      if (item.sizeBand === 'large' && (item.caseId === 'v2-lg-flow-03' || item.caseId === 'v2-lg-exact-01' || item.caseId === 'v2-lg-config-01')) {
        const snap = corpora.large.v1;
        const fillerPath = [...snap.files.keys()].find(path => path.includes('/support/'));
        assert.ok(fillerPath);
        return makeReport(item, BENCHMARK_V2_INVENTORY_ID, rep, { ranked: [makeRankedHit(snap, fillerPath, 3, 20, 1)] });
      }
      return makeReport(item, BENCHMARK_V2_INVENTORY_ID, rep);
    }),
  );
  const failedBand = evaluateRetrievalBenchmarkV2({
    inventory,
    profile,
    embeddingProfile,
    reports: degradedReports,
    corpusByRevision,
    refreshByCaseId,
    countTokens,
  });
  assert.equal(failedBand.ok, true);
  assert.equal(failedBand.evaluation.accepted, false);
  assert.equal(failedBand.evaluation.repetitions[0]?.macroRecallAt5, 0.9);
  const largeBand = failedBand.evaluation.repetitions[0]?.bands.find(b => b.sizeBand === 'large');
  assert.equal(largeBand?.accepted, false);
  assert.equal(largeBand?.thresholdMet, false);

  // Rejects partial repetitions and unverified corpus
  const partial = evaluateRetrievalBenchmarkV2({
    inventory,
    profile,
    embeddingProfile,
    reports: allReports.filter(report => report.repetition <= 2),
    repetitions: [1, 2],
    corpusByRevision,
    refreshByCaseId,
    countTokens,
  });
  assert.equal(partial.ok, true);
  assert.equal(partial.evaluation.completeRepetitions, false);
  assert.equal(partial.evaluation.accepted, false);

  const noCorpus = evaluateRetrievalBenchmarkV2({
    inventory,
    profile,
    embeddingProfile,
    reports: allReports,
    refreshByCaseId,
  });
  assert.equal(noCorpus.ok, true);
  assert.equal(noCorpus.evaluation.corpusVerified, false);
  assert.equal(noCorpus.evaluation.accepted, false);
});

test('real-repo diagnostic loader excludes protected/empty files and marks evaluation diagnosticOnly', () => {
  const dir = mkdtempSync(join(tmpdir(), 'flight-agent-diag-'));
  try {
    mkdirSync(join(dir, 'flight_agent'), { recursive: true });
    mkdirSync(join(dir, 'evaluation'), { recursive: true });
    mkdirSync(join(dir, 'tests'), { recursive: true });
    writeFileSync(join(dir, '.env.example'), 'API_KEY=demo\n', 'utf8');
    writeFileSync(join(dir, 'flight_agent', '__init__.py'), '', 'utf8');
    writeFileSync(join(dir, 'evaluation', 'results.json'), '{"ok":true}\u0000', 'utf8');
    writeFileSync(join(dir, 'tests', 'test_models.py'), 'def test_ok():\n    assert True\n', 'utf8');
    writeFileSync(join(dir, 'requirements.txt'), 'langchain>=1.0\nlanggraph>=1.0\ngoogle>=1.0\npydantic>=2.0\ndotenv>=1.0\npytest>=8.0', 'utf8');
    writeFileSync(join(dir, 'README.md'), Array.from({ length: 175 }, (_, i) => (i === 150 ? 'python main.py react' : `line ${i + 1}`)).join('\n') + '\n', 'utf8');
    writeFileSync(join(dir, 'main.py'), Array.from({ length: 70 }, (_, i) => (i === 43 ? 'def create_agent():\n    return None' : `# l ${i + 1}`)).join('\n') + '\n', 'utf8');
    writeFileSync(join(dir, 'flight_agent', 'config.py'), Array.from({ length: 44 }, (_, i) => (i === 18 ? 'def load_config():\n    return {}' : `# c ${i + 1}`)).join('\n') + '\n', 'utf8');
    writeFileSync(join(dir, 'flight_agent', 'models.py'), Array.from({ length: 66 }, (_, i) => (i === 47 ? 'def is_satisfied_by():\n    return True' : `# m ${i + 1}`)).join('\n') + '\n', 'utf8');
    writeFileSync(
      join(dir, 'flight_agent', 'tools.py'),
      Array.from({ length: 162 }, (_, i) => (i === 93 || i === 115 || i === 142 ? 'def tool_fn():\n    return {}' : `# t ${i + 1}`)).join('\n') + '\n',
      'utf8',
    );
    writeFileSync(
      join(dir, 'flight_agent', 'harness.py'),
      Array.from({ length: 160 }, (_, i) => (i === 21 || i === 84 || i === 98 || i === 120 ? 'def harness_fn():\n    return {}' : `# h ${i + 1}`)).join('\n') + '\n',
      'utf8',
    );
    writeFileSync(
      join(dir, 'flight_agent', 'hybrid_agent.py'),
      Array.from({ length: 110 }, (_, i) => (i === 75 ? 'def _create_replan():\n    return None' : `# hy ${i + 1}`)).join('\n') + '\n',
      'utf8',
    );
    writeFileSync(
      join(dir, 'flight_agent', 'plan_execute_agent.py'),
      Array.from({ length: 70 }, (_, i) => (i === 57 ? 'class PlanThenExecuteFlightAgent:\n    pass' : `# p ${i + 1}`)).join('\n') + '\n',
      'utf8',
    );
    const pair = loadFlightAgentCorpusFixture(dir);
    assert.equal(pair.v1.files.has('.env.example'), false);
    assert.equal(pair.v1.files.has('flight_agent/__init__.py'), false);
    assert.equal(pair.v1.files.has('evaluation/results.json'), false);
    assert.equal(pair.v1.files.has('tests/test_models.py'), true);
    assert.equal(pair.v2.files.has('tests/test_models.py'), false);
    assert.equal(pair.v2.files.has('flight_agent/refund.py'), true);
    const realInv = createFlightAgentBenchmarkInventory(pair, embeddingProfile);
    assert.equal(validateRetrievalBenchmarkInventoryV2(realInv).ok, true);
    snapshotByRevision.set(pair.v1.revisionDigest, pair.v1);
    snapshotByRevision.set(pair.v2.revisionDigest, pair.v2);
    const realCorpus = new Map([
      [pair.v1.revisionDigest, { manifestDigest: pair.v1.manifestDigest, files: pair.v1.files }],
      [pair.v2.revisionDigest, { manifestDigest: pair.v2.manifestDigest, files: pair.v2.files }],
    ]);
    const realReports = [1, 2, 3].flatMap(rep => realInv.cases.map(item => makeReport(item, realInv.inventoryId, rep)));
    const evaluated = evaluateRetrievalBenchmarkV2({
      inventory: realInv,
      profile,
      embeddingProfile,
      reports: realReports,
      corpusByRevision: realCorpus,
      refreshByCaseId: makeRefreshMap(realInv),
      countTokens,
    });
    assert.equal(evaluated.ok, true);
    assert.equal(evaluated.evaluation.diagnosticOnly, true);
    assert.equal(evaluated.evaluation.accepted, false);
    assert.equal(evaluated.evaluation.repetitions[0]?.allBandsPassed, true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('budget contract accepts 768-dim and 1200000ms index deadline while rejecting 769-dim and 1200001ms', () => {
  assert.equal(profile.profile.retrieval.maxVectorDimensions, 384);
  assert.equal(profile.profile.retrieval.maxIndexDeadlineMs, 120_000);
  const profile768 = {
    ...profile.profile,
    retrieval: { ...profile.profile.retrieval, maxVectorDimensions: 768, maxIndexDeadlineMs: 1_200_000 },
  };
  assert.equal(validateQuestionBudgetProfile(profile768).ok, true);
  const profile769 = {
    ...profile.profile,
    retrieval: { ...profile.profile.retrieval, maxVectorDimensions: 769 },
  };
  assert.equal(validateQuestionBudgetProfile(profile769).ok, false);
  const overDeadline = {
    ...profile.profile,
    retrieval: { ...profile.profile.retrieval, maxIndexDeadlineMs: 1_200_001 },
  };
  assert.equal(validateQuestionBudgetProfile(overDeadline).ok, false);
});
