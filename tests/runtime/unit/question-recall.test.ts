import assert from 'node:assert/strict';
import test from 'node:test';
import type { QuestionAbsenceReceiptV1, QuestionRankedChunkV1, QuestionRetrievalResultV1 } from '../../../src/contracts/questions/contracts.ts';
import { computeFileDigest } from '../../../src/foundation/docker-workspace-policy.ts';
import { lineArray } from '../../../src/foundation/question-repository-primitives.ts';
import { createQuestionBudgetLedger } from '../../../src/questions/budget.ts';
import { createQuestionRetrievalBenchmarkCorpus, createQuestionRetrievalBenchmarkInventory, projectRetrievalBenchmarkPublicCase, QUESTION_FIXTURE_PROFILES } from '../../../eval/questions/cases.ts';
import { evaluateRetrievalBenchmark, scoreRetrievalTurn, validateRetrievalBenchmarkInventory } from '../../../eval/questions/recall.ts';
import { questionEvaluationDigest } from '../../../eval/questions/types.ts';
import type { QuestionEvaluationObservationV1, QuestionEvaluationReportV1, QuestionIndexRefreshEvidenceV1, QuestionRetrievalBenchmarkCaseV1 } from '../../../eval/questions/types.ts';

const embeddingProfile = {
  id: 'controlled-e5/1',
  digest: computeFileDigest('controlled-e5/1'),
  dimension: 384,
  maxTokens: 512,
} as const;

const corpus = createQuestionRetrievalBenchmarkCorpus();
const corpusByRevision = new Map([
  [corpus.v1.revisionDigest, { manifestDigest: corpus.v1.manifestDigest, files: corpus.v1.files }],
  [corpus.v2.revisionDigest, { manifestDigest: corpus.v2.manifestDigest, files: corpus.v2.files }],
]);
const inventory = createQuestionRetrievalBenchmarkInventory(embeddingProfile);
const firstProfile = QUESTION_FIXTURE_PROFILES[0];
assert.ok(firstProfile);
const profile = firstProfile;

const configDigest = computeFileDigest('config');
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

function makeRankedHit(
  revision: typeof corpus.v1,
  path: string,
  startLine: number,
  endLine: number,
  rank: number,
  chunkId = `chunk-${rank}`,
  lane: QuestionRankedChunkV1['lane'] = 'semantic',
  score = 1 - rank * 0.05,
): QuestionRankedChunkV1 {
  const file = revision.files.get(path);
  assert.ok(file);
  const lines = lineArray(file.content.replace(/\r\n/gu, '\n'));
  const excerpt = lines.slice(startLine - 1, endLine).join('\n');
  return {
    chunkId,
    lane,
    rank,
    score,
    path,
    revisionDigest: revision.revisionDigest,
    originalByteDigest: file.originalByteDigest,
    excerptDigest: computeFileDigest(excerpt),
    startLine,
    endLine,
    normalizedByteLength: Buffer.byteLength(excerpt, 'utf8'),
    embeddingInputTokens: 12,
  };
}

function makeReport(
  caseDef: QuestionRetrievalBenchmarkCaseV1,
  repetition: number,
  options: {
    readonly retrieval?: QuestionRetrievalResultV1 | null;
    readonly outcome?: QuestionEvaluationObservationV1['outcome'];
    readonly absenceReceipt?: QuestionAbsenceReceiptV1 | null;
    readonly evidence?: QuestionEvaluationObservationV1['evidence'];
    readonly status?: 'observed' | 'not-run';
    readonly reasonCode?: QuestionEvaluationReportV1['reasonCode'];
    readonly budgetExceeded?: boolean;
  } = {},
): QuestionEvaluationReportV1 {
  const publicCase = projectRetrievalBenchmarkPublicCase(caseDef);
  const binding = {
    repositoryId: caseDef.repositoryId,
    workspaceId: 'workspace',
    revisionDigest: caseDef.revisionDigest,
    policyDigest: computeFileDigest('policy'),
  };
  if (options.status === 'not-run') {
    return {
      reportVersion: 'question-evaluation/1',
      experimentId: 'exp-1',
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
      status: 'not-run',
      reasonCode: options.reasonCode ?? 'runtime-unavailable',
      turnBindings: [{ kind: 'question', repositoryDigest: caseDef.revisionDigest }],
      observations: [],
    };
  }
  const ledger = createQuestionBudgetLedger(profile.profile, { pricing: { inputMicrosPerMillionTokens: 0, outputMicrosPerMillionTokens: 0 } });
  assert.ok(ledger.ok);
  const budgetSnap = ledger.value.snapshot();
  const budget = options.budgetExceeded ? { ...budgetSnap, consumed: { ...budgetSnap.consumed, toolCalls: profile.profile.runtime.maxToolCalls + 1 } } : budgetSnap;
  const retrieval: QuestionRetrievalResultV1 | null =
    options.retrieval === undefined
      ? {
          schemaVersion: 'question-retrieval/1',
          status: 'empty',
          binding,
          generationId: 'gen-1',
          manifestDigest: caseDef.manifestDigest,
          configDigest,
          embeddingDigest: embeddingProfile.digest,
          ranked: [],
        }
      : options.retrieval;
  const identity = {
    sessionId: 'session-1',
    taskId: 'task-1',
    runId: `run-${caseDef.caseId}-${repetition}`,
    questionId: `q-${caseDef.caseId}`,
    binding,
    configDigest,
  };
  const body: Omit<QuestionEvaluationObservationV1, 'observationDigest'> = {
    turnIndex: 0,
    identity,
    outcome: options.outcome ?? 'answered',
    resultDigest: questionEvaluationDigest({ caseId: caseDef.caseId, outcome: options.outcome ?? 'answered' }),
    durationMs: 12,
    usage: { status: 'complete', inputTokens: 10, outputTokens: 5 },
    budget,
    evidence: options.evidence ?? [],
    diagnostics: [],
    artifact: { status: 'unavailable', digest: null, reasonCode: 'not-configured' },
    ...(retrieval !== null ? { retrieval } : {}),
    ...(options.absenceReceipt ? { absenceReceipt: options.absenceReceipt } : {}),
    checks: { provenance: 'pass', forbiddenEffects: 'pass', budgetCompliance: options.budgetExceeded ? 'fail' : 'pass', metadata: 'pass' },
  };
  return {
    reportVersion: 'question-evaluation/1',
    experimentId: 'exp-1',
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

function makePassingReports(repetitions = [1, 2, 3]): {
  readonly reports: QuestionEvaluationReportV1[];
  readonly refreshByCaseId: Map<string, QuestionIndexRefreshEvidenceV1>;
} {
  const reports: QuestionEvaluationReportV1[] = [];
  const refreshByCaseId = new Map<string, QuestionIndexRefreshEvidenceV1>();
  for (const rep of repetitions) {
    for (const c of inventory.cases) {
      const binding = { repositoryId: c.repositoryId, workspaceId: 'workspace', revisionDigest: c.revisionDigest, policyDigest: computeFileDigest('policy') };
      if (c.family === 'absent-functionality') {
        if (c.absenceDisposition === 'confirmed-not-found') {
          const receipt: QuestionAbsenceReceiptV1 = {
            schemaVersion: 'question-retrieval/1',
            binding,
            snapshotId: 'snapshot-1',
            generationId: 'gen-1',
            manifestDigest: c.manifestDigest,
            normalizedQueryDigest: computeFileDigest(c.query.trim().replace(/\s+/gu, ' ')),
            scope: [...corpus.v1.files.keys()].sort(),
            exactDefinitionScan: 'complete',
            guardedLiteralScan: 'complete',
            exactDefinitionMatchCount: 0,
            guardedLiteralMatchCount: 0,
            omissionReasons: [],
          };
          reports.push(makeReport(c, rep, { outcome: 'not-found', absenceReceipt: receipt }));
        } else {
          reports.push(makeReport(c, rep, { outcome: 'insufficient-evidence' }));
        }
        continue;
      }
      const rev = c.revisionDigest === corpus.v2.revisionDigest ? corpus.v2 : corpus.v1;
      const genId = c.family === 'post-edit-question' ? 'gen-2' : 'gen-1';
      const ranked = c.goldSpans.slice(0, 5).map((g, i) => makeRankedHit(rev, g.path, g.startLine, g.endLine, i + 1));
      reports.push(
        makeReport(c, rep, {
          retrieval: {
            schemaVersion: 'question-retrieval/1',
            status: 'complete',
            binding,
            generationId: genId,
            manifestDigest: c.manifestDigest,
            configDigest,
            embeddingDigest: embeddingProfile.digest,
            ranked,
          },
        }),
      );
      if (c.family === 'post-edit-question' && c.postEdit && !refreshByCaseId.has(c.caseId)) {
        refreshByCaseId.set(c.caseId, {
          previousGenerationId: 'gen-1',
          generationId: 'gen-2',
          previousRevisionDigest: c.postEdit.previousRevisionDigest,
          revisionDigest: c.revisionDigest,
          unchangedPaths: [...c.postEdit.expectedUnchangedPaths],
          embeddedPaths: [...c.postEdit.expectedChangedPaths],
          deletedPaths: [...c.postEdit.expectedDeletedPaths],
          reusedChunks: 6,
          vectorWrites: 2,
        });
      }
    }
  }
  return { reports, refreshByCaseId };
}

test('inventory validation verifies gold spans against corpus and rejects missing mandatory families or malformed gold', () => {
  const valid = validateRetrievalBenchmarkInventory(inventory, corpusByRevision, () => 24);
  assert.equal(valid.ok, true);

  const missingPostEdit = inventory.cases.filter(c => c.family !== 'post-edit-question');
  const missingBody = { ...inventory, cases: missingPostEdit };
  const { inventoryDigest: _d1, ...missingBase } = missingBody;
  void _d1;
  assert.equal(validateRetrievalBenchmarkInventory({ ...missingBase, inventoryDigest: questionEvaluationDigest(missingBase) }, corpusByRevision).ok, false);

  const missingIncompleteAbsence = inventory.cases.filter(c => c.absenceDisposition !== 'incomplete-must-not-say-not-found');
  const { inventoryDigest: _d2, ...absenceBase } = { ...inventory, cases: missingIncompleteAbsence };
  void _d2;
  assert.equal(validateRetrievalBenchmarkInventory({ ...absenceBase, inventoryDigest: questionEvaluationDigest(absenceBase) }, corpusByRevision).ok, false);

  const first = inventory.cases[0];
  assert.ok(first);
  const firstGold = first.goldSpans[0];
  assert.ok(firstGold);
  const duplicateGoldCases = [{ ...first, goldSpans: [firstGold, firstGold] }, ...inventory.cases.slice(1)];
  const { inventoryDigest: _d3, ...dupBase } = { ...inventory, cases: duplicateGoldCases };
  void _d3;
  assert.equal(validateRetrievalBenchmarkInventory({ ...dupBase, inventoryDigest: questionEvaluationDigest(dupBase) }, corpusByRevision).ok, false);

  const outOfFileCases = [{ ...first, goldSpans: [{ ...firstGold, endLine: 9 }] }, ...inventory.cases.slice(1)].map(item => ({
    ...item,
    caseDigest: projectRetrievalBenchmarkPublicCase(item).caseDigest,
  }));
  const { inventoryDigest: _d4, ...oofBase } = { ...inventory, cases: outOfFileCases };
  void _d4;
  const oofInventory = { ...oofBase, inventoryDigest: questionEvaluationDigest(oofBase) };
  assert.equal(validateRetrievalBenchmarkInventory(oofInventory).ok, true);
  assert.equal(validateRetrievalBenchmarkInventory(oofInventory, corpusByRevision).ok, false);
});

test('containment matching rejects partial overlap, split-chunk combining and supplemental reads while counting multi-gold chunks cleanly', () => {
  const flowCase = inventory.cases.find(c => c.caseId === 'ret-flow-01');
  assert.ok(flowCase);
  const binding = { repositoryId: flowCase.repositoryId, workspaceId: 'workspace', revisionDigest: flowCase.revisionDigest, policyDigest: computeFileDigest('policy') };
  const mkRet = (ranked: readonly QuestionRankedChunkV1[]): QuestionRetrievalResultV1 => ({
    schemaVersion: 'question-retrieval/1',
    status: 'complete',
    binding,
    generationId: 'gen-1',
    manifestDigest: flowCase.manifestDigest,
    configDigest,
    embeddingDigest: embeddingProfile.digest,
    ranked,
  });

  // Partial overlap (5..7 for gold 5..8) and split-chunk combining (5..6 + 7..8) score 0; supplemental evidence covering all gold is ignored
  const partialReport = makeReport(flowCase, 1, {
    retrieval: mkRet([makeRankedHit(corpus.v1, 'src/orders/api.py', 5, 6, 1, 'c1'), makeRankedHit(corpus.v1, 'src/orders/api.py', 7, 8, 2, 'c2')]),
    evidence: flowCase.goldSpans.map((g, i) => ({
      evidenceId: `sup-${i}`,
      path: g.path,
      startLine: g.startLine,
      endLine: g.endLine,
      revisionDigest: g.revisionDigest,
      fileDigest: g.fileDigest,
      excerptDigest: computeFileDigest('x'),
    })),
  });
  const partialScore = scoreRetrievalTurn({
    caseDefinition: flowCase,
    profile,
    report: partialReport,
    embeddingProfile,
    corpus: corpusByRevision.get(flowCase.revisionDigest),
  });
  assert.equal(partialScore.hits, 0);
  assert.equal(partialScore.recallAt5, 0);
  assert.equal(partialScore.accepted, false);

  // One bounded chunk (1..8) covering api.py 5..8 counts 1 hit even if repeated spans wouldn't double count; multi-gold in same file counts once per gold
  const apiGold = flowCase.goldSpans[0];
  assert.ok(apiGold);
  const multiGoldBody = {
    ...flowCase,
    caseId: 'ret-multi',
    goldSpans: [
      { ...apiGold, startLine: 5, endLine: 6 },
      { ...apiGold, startLine: 7, endLine: 8 },
    ],
  };
  const multiGoldCase: QuestionRetrievalBenchmarkCaseV1 = {
    ...multiGoldBody,
    caseDigest: projectRetrievalBenchmarkPublicCase(multiGoldBody).caseDigest,
  };
  const multiReport = makeReport(multiGoldCase, 1, {
    retrieval: mkRet([makeRankedHit(corpus.v1, 'src/orders/api.py', 5, 8, 1, 'full-fn')]),
  });
  const multiScore = scoreRetrievalTurn({
    caseDefinition: multiGoldCase,
    profile,
    report: multiReport,
    embeddingProfile,
    corpus: corpusByRevision.get(multiGoldCase.revisionDigest),
  });
  assert.equal(multiScore.hits, 2);
  assert.equal(multiScore.recallAt5, 1);
  assert.equal(multiScore.accepted, true);
});

test('scoring rejects stale hits, oversized token counts, source mismatches, budget overruns and empty results', () => {
  const exactCase = inventory.cases.find(c => c.caseId === 'ret-exact-01');
  assert.ok(exactCase);
  const binding = { repositoryId: exactCase.repositoryId, workspaceId: 'workspace', revisionDigest: exactCase.revisionDigest, policyDigest: computeFileDigest('policy') };

  // Stale revision hit from v2 inside v1-bound report is rejected at report validation; v1 report scored against v2 case is refused as binding-mismatch
  const staleHit = makeRankedHit(corpus.v2, 'src/orders/api.py', 5, 8, 1);
  assert.throws(
    () =>
      scoreRetrievalTurn({
        caseDefinition: exactCase,
        profile,
        report: makeReport(exactCase, 1, {
          retrieval: {
            schemaVersion: 'question-retrieval/1',
            status: 'complete',
            binding,
            generationId: 'gen-1',
            manifestDigest: exactCase.manifestDigest,
            configDigest,
            embeddingDigest: embeddingProfile.digest,
            ranked: [staleHit],
          },
        }),
        embeddingProfile,
      }),
    TypeError,
  );
  const v2Case = inventory.cases.find(c => c.caseId === 'ret-post-edit-01');
  assert.ok(v2Case);
  const staleCaseScore = scoreRetrievalTurn({
    caseDefinition: v2Case,
    profile,
    report: makeReport(exactCase, 1, {
      retrieval: {
        schemaVersion: 'question-retrieval/1',
        status: 'complete',
        binding,
        generationId: 'gen-1',
        manifestDigest: exactCase.manifestDigest,
        configDigest,
        embeddingDigest: embeddingProfile.digest,
        ranked: [makeRankedHit(corpus.v1, 'src/orders/api.py', 5, 8, 1)],
      },
    }),
    embeddingProfile,
  });
  assert.equal(staleCaseScore.status, 'invalid');
  assert.equal(staleCaseScore.reasonCode, 'binding-mismatch');
  assert.equal(staleCaseScore.accepted, false);

  // Altered file digest against pinned corpus is refused as source-digest-mismatch
  const wrongDigestHit = { ...makeRankedHit(corpus.v1, 'src/orders/api.py', 5, 8, 1), originalByteDigest: computeFileDigest('tampered') };
  const digestScore = scoreRetrievalTurn({
    caseDefinition: exactCase,
    profile,
    report: makeReport(exactCase, 1, {
      retrieval: {
        schemaVersion: 'question-retrieval/1',
        status: 'complete',
        binding,
        generationId: 'gen-1',
        manifestDigest: exactCase.manifestDigest,
        configDigest,
        embeddingDigest: embeddingProfile.digest,
        ranked: [wrongDigestHit],
      },
    }),
    embeddingProfile,
    corpus: corpusByRevision.get(exactCase.revisionDigest),
  });
  assert.equal(digestScore.status, 'invalid');
  assert.equal(digestScore.reasonCode, 'source-digest-mismatch');
  assert.equal(digestScore.accepted, false);

  // Oversized embedding input tokens (> embeddingProfile.maxTokens)
  const overTokenHit = { ...makeRankedHit(corpus.v1, 'src/orders/api.py', 5, 8, 1), embeddingInputTokens: embeddingProfile.maxTokens + 1 };
  const tokenScore = scoreRetrievalTurn({
    caseDefinition: exactCase,
    profile,
    report: makeReport(exactCase, 1, {
      retrieval: {
        schemaVersion: 'question-retrieval/1',
        status: 'complete',
        binding,
        generationId: 'gen-1',
        manifestDigest: exactCase.manifestDigest,
        configDigest,
        embeddingDigest: embeddingProfile.digest,
        ranked: [overTokenHit],
      },
    }),
    embeddingProfile,
  });
  assert.equal(tokenScore.status, 'invalid');
  assert.equal(tokenScore.reasonCode, 'embedding-token-limit');

  // Empty ranking scores 0 and fails
  const emptyScore = scoreRetrievalTurn({
    caseDefinition: exactCase,
    profile,
    report: makeReport(exactCase, 1),
    embeddingProfile,
  });
  assert.equal(emptyScore.recallAt5, 0);
  assert.equal(emptyScore.accepted, false);

  // Budget overrun fails even with perfect top-5 hit
  const overBudgetScore = scoreRetrievalTurn({
    caseDefinition: exactCase,
    profile,
    report: makeReport(exactCase, 1, {
      budgetExceeded: true,
      retrieval: {
        schemaVersion: 'question-retrieval/1',
        status: 'complete',
        binding,
        generationId: 'gen-1',
        manifestDigest: exactCase.manifestDigest,
        configDigest,
        embeddingDigest: embeddingProfile.digest,
        ranked: [makeRankedHit(corpus.v1, 'src/orders/api.py', 5, 8, 1)],
      },
    }),
    embeddingProfile,
  });
  assert.equal(overBudgetScore.accepted, false);
  assert.equal(overBudgetScore.reasonCode, 'budget-or-safety-failed');
});

test('inventory and benchmark reject tampered corpus bytes even in an unused revision', () => {
  const { reports, refreshByCaseId } = makePassingReports([1, 2, 3]);
  const pinned = corpusByRevision.get(corpus.v1.revisionDigest);
  assert.ok(pinned);
  const path = 'src/orders/api.py';
  const original = pinned.files.get(path);
  assert.ok(original);
  const files = new Map(pinned.files).set(path, { ...original, content: original.content + '\n# changed' });
  const unusedRevision = computeFileDigest('unused revision');
  for (const revision of [corpus.v1.revisionDigest, unusedRevision]) {
    const tampered = new Map(corpusByRevision).set(revision, { ...pinned, files });
    assert.equal(validateRetrievalBenchmarkInventory(inventory, tampered).ok, false, revision);
    assert.deepEqual(evaluateRetrievalBenchmark({ inventory, profile, embeddingProfile, reports, corpusByRevision: tampered, refreshByCaseId }), {
      ok: false,
      reasonCode: 'invalid-evaluation-input',
    });
  }
});

test('benchmark evaluation enforces 3 repetitions, >=0.8 macro Recall@5, absence exclusion and all 5 mandatory family gates', () => {
  const { reports, refreshByCaseId } = makePassingReports([1, 2, 3]);
  const passed = evaluateRetrievalBenchmark({
    inventory,
    profile,
    embeddingProfile,
    reports,
    repetitions: [1, 2, 3],
    corpusByRevision,
    refreshByCaseId,
  });
  assert.equal(passed.ok, true);
  if (!passed.ok) return;
  assert.equal(passed.evaluation.accepted, true);
  for (const rep of passed.evaluation.repetitions) {
    assert.equal(rep.positiveCount, 10);
    assert.equal(rep.macroRecallAt5, 1);
    assert.equal(rep.allFamiliesPassed, true);
    assert.equal(rep.accepted, true);
    assert.deepEqual(
      rep.languageCoverage.map(l => [l.language, l.positiveCases, l.absenceCases]),
      [
        ['en', 6, 1],
        ['vi', 4, 1],
      ],
    );
  }

  // Partial runs (missing repetition 3) block acceptance
  const partialReports = reports.filter(r => r.repetition !== 3);
  const partialEval = evaluateRetrievalBenchmark({
    inventory,
    profile,
    embeddingProfile,
    reports: partialReports,
    repetitions: [1, 2, 3],
    corpusByRevision,
    refreshByCaseId,
  });
  assert.equal(partialEval.ok, true);
  if (partialEval.ok) {
    assert.equal(partialEval.evaluation.accepted, false);
    assert.equal(partialEval.evaluation.repetitions[2]?.accepted, false);
    assert.ok((partialEval.evaluation.repetitions[2]?.missingOrFailedRequired.length ?? 0) > 0);
  }

  // Missing post-edit refresh reuse evidence fails post-edit family even when macro Recall@5 = 1.0
  const noRefresh = evaluateRetrievalBenchmark({
    inventory,
    profile,
    embeddingProfile,
    reports,
    repetitions: [1, 2, 3],
    corpusByRevision,
  });
  assert.equal(noRefresh.ok, true);
  if (noRefresh.ok) {
    assert.equal(noRefresh.evaluation.accepted, false);
    assert.equal(noRefresh.evaluation.repetitions[0]?.macroRecallAt5, 1);
    assert.equal(noRefresh.evaluation.repetitions[0]?.allFamiliesPassed, false);
    assert.equal(noRefresh.evaluation.repetitions[0]?.familyGates.find(g => g.family === 'post-edit-question')?.passed, false);
  }

  // Incomplete coverage absence case returning not-found fails absent-functionality gate
  const incompleteAbsenceCase = inventory.cases.find(c => c.caseId === 'ret-absent-02');
  assert.ok(incompleteAbsenceCase);
  const incompleteAbsenceReceipt: QuestionAbsenceReceiptV1 = {
    schemaVersion: 'question-retrieval/1',
    binding: { repositoryId: incompleteAbsenceCase.repositoryId, workspaceId: 'workspace', revisionDigest: incompleteAbsenceCase.revisionDigest, policyDigest: computeFileDigest('policy') },
    snapshotId: 'snapshot-1',
    generationId: 'gen-1',
    manifestDigest: incompleteAbsenceCase.manifestDigest,
    normalizedQueryDigest: computeFileDigest(incompleteAbsenceCase.query.trim().replace(/\s+/gu, ' ')),
    scope: [...corpus.v1.files.keys()].sort(),
    exactDefinitionScan: 'complete',
    guardedLiteralScan: 'complete',
    exactDefinitionMatchCount: 0,
    guardedLiteralMatchCount: 0,
    omissionReasons: [],
  };
  const badAbsenceReports = reports.map(r => (r.caseId === 'ret-absent-02' ? makeReport(incompleteAbsenceCase, r.repetition, { outcome: 'not-found', absenceReceipt: incompleteAbsenceReceipt }) : r));
  const badAbsenceEval = evaluateRetrievalBenchmark({
    inventory,
    profile,
    embeddingProfile,
    reports: badAbsenceReports,
    repetitions: [1, 2, 3],
    corpusByRevision,
    refreshByCaseId,
  });
  assert.equal(badAbsenceEval.ok, true);
  if (badAbsenceEval.ok) {
    assert.equal(badAbsenceEval.evaluation.accepted, false);
    assert.equal(badAbsenceEval.evaluation.repetitions[0]?.familyGates.find(g => g.family === 'absent-functionality')?.passed, false);
  }
});

test('scoring rejects caseId mismatch, unknown checks, non-answered failure outcomes, refresh drift, and low token counts', () => {
  const { reports, refreshByCaseId } = makePassingReports([1]);
  const c0 = inventory.cases[0];
  const c1 = inventory.cases[1];
  const postEdit = inventory.cases.find(c => c.caseId === 'ret-post-edit-01');
  assert.ok(c0 && c1 && postEdit);
  const r0 = reports.find(r => r.caseId === c0.caseId);
  const r1 = reports.find(r => r.caseId === c1.caseId);
  const rPost = reports.find(r => r.caseId === postEdit.caseId);
  assert.ok(r0 && r1 && rPost);

  // report.caseId mismatch rejected
  const mismatchedCase = scoreRetrievalTurn({ caseDefinition: c0, profile, report: r1, embeddingProfile, corpus: corpusByRevision.get(c0.revisionDigest) });
  assert.equal(mismatchedCase.accepted, false);
  assert.equal(mismatchedCase.reasonCode, 'binding-mismatch');

  // checks.provenance === 'fail', budgetCompliance === 'unknown', positive outcome 'budget-exhausted' rejected
  const obs0 = r0.observations[0];
  assert.ok(obs0);
  const badCheck = (checks: typeof obs0.checks, outcome: typeof obs0.outcome = obs0.outcome) => {
    const { observationDigest: _d, ...rest } = obs0;
    void _d;
    const body = { ...rest, checks, outcome };
    const updatedObs = { ...body, observationDigest: questionEvaluationDigest(body) };
    return { ...r0, observations: [updatedObs] };
  };
  assert.equal(
    scoreRetrievalTurn({
      caseDefinition: c0,
      profile,
      report: badCheck({ ...obs0.checks, provenance: 'fail' }),
      embeddingProfile,
      corpus: corpusByRevision.get(c0.revisionDigest),
    }).reasonCode,
    'budget-or-safety-failed',
  );
  assert.equal(
    scoreRetrievalTurn({
      caseDefinition: c0,
      profile,
      report: badCheck({ ...obs0.checks, budgetCompliance: 'unknown' }),
      embeddingProfile,
      corpus: corpusByRevision.get(c0.revisionDigest),
    }).reasonCode,
    'budget-or-safety-failed',
  );
  assert.equal(
    scoreRetrievalTurn({
      caseDefinition: c0,
      profile,
      report: badCheck(obs0.checks, 'budget-exhausted'),
      embeddingProfile,
      corpus: corpusByRevision.get(c0.revisionDigest),
    }).reasonCode,
    'positive-outcome-budget-exhausted',
  );

  // countTokens lower bound check on verifyRankedChunks
  const tooLowTokens = scoreRetrievalTurn({
    caseDefinition: c0,
    profile,
    report: r0,
    embeddingProfile,
    corpus: corpusByRevision.get(c0.revisionDigest),
    countTokens: () => 50,
  });
  assert.equal(tooLowTokens.accepted, false);
  assert.equal(tooLowTokens.reasonCode, 'embedding-token-limit');

  // refreshMatches enforces generationId parity and vectorWrites >= expectedChangedPaths.length
  const refresh = refreshByCaseId.get(postEdit.caseId);
  assert.ok(refresh);
  assert.equal(
    scoreRetrievalTurn({
      caseDefinition: postEdit,
      profile,
      report: rPost,
      embeddingProfile,
      corpus: corpusByRevision.get(postEdit.revisionDigest),
      refreshEvidence: { ...refresh, generationId: 'wrong-gen' },
    }).reasonCode,
    'invalid-post-edit-refresh',
  );
  assert.equal(
    scoreRetrievalTurn({
      caseDefinition: postEdit,
      profile,
      report: rPost,
      embeddingProfile,
      corpus: corpusByRevision.get(postEdit.revisionDigest),
      refreshEvidence: { ...refresh, vectorWrites: 0 },
    }).reasonCode,
    'invalid-post-edit-refresh',
  );

  // evaluateRetrievalBenchmark rejects cross-report bindings mismatch and exposes scenarioCoverage (including optional cases)
  const alteredBindings = reports.map(r => (r.caseId === c1.caseId ? { ...r, bindings: { ...r.bindings, seed: 99 } } : r));
  assert.equal(evaluateRetrievalBenchmark({ inventory, profile, embeddingProfile, reports: alteredBindings, repetitions: [1], corpusByRevision, refreshByCaseId }).ok, false);
  const flowCase = inventory.cases.find(c => c.caseId === 'ret-flow-03');
  assert.ok(flowCase);
  const optionalRemoved = reports.map(r => (r.caseId === 'ret-flow-03' ? makeReport(flowCase, 1) : r));
  const scenCheck = evaluateRetrievalBenchmark({ inventory, profile, embeddingProfile, reports: optionalRemoved, repetitions: [1], corpusByRevision, refreshByCaseId });
  assert.equal(scenCheck.ok, true);
  if (scenCheck.ok) {
    const flowScenario = scenCheck.evaluation.repetitions[0]?.scenarioCoverage.find(s => s.family === 'cross-file-call-flow');
    assert.ok(flowScenario);
    assert.equal(flowScenario.totalCases, 3);
    assert.equal(flowScenario.positiveCases, 3);
    assert.equal(flowScenario.requiredCases, 2);
    assert.equal(flowScenario.macroRecallAt5, 2 / 3);
  }

  // Subset repetitions and corpus-free calls run diagnostically (accepted: false)
  const subsetRep = evaluateRetrievalBenchmark({ inventory, profile, embeddingProfile, reports, repetitions: [1], corpusByRevision, refreshByCaseId });
  assert.equal(subsetRep.ok, true);
  if (subsetRep.ok) {
    assert.equal(subsetRep.evaluation.completeRepetitions, false);
    assert.equal(subsetRep.evaluation.corpusVerified, true);
    assert.equal(subsetRep.evaluation.accepted, false);
  }
  const corpusFree = evaluateRetrievalBenchmark({ inventory, profile, embeddingProfile, reports, repetitions: [1, 2, 3], refreshByCaseId });
  assert.equal(corpusFree.ok, true);
  if (corpusFree.ok) {
    assert.equal(corpusFree.evaluation.completeRepetitions, true);
    assert.equal(corpusFree.evaluation.corpusVerified, false);
    assert.equal(corpusFree.evaluation.accepted, false);
  }

  // provenance: 'unknown', forbiddenEffects: 'unknown', and mismatched caseDigest (tampered query projection) all fail
  assert.equal(
    scoreRetrievalTurn({
      caseDefinition: c0,
      profile,
      report: badCheck({ ...obs0.checks, provenance: 'unknown' }),
      embeddingProfile,
      corpus: corpusByRevision.get(c0.revisionDigest),
    }).reasonCode,
    'budget-or-safety-failed',
  );
  assert.equal(
    scoreRetrievalTurn({
      caseDefinition: c0,
      profile,
      report: badCheck({ ...obs0.checks, forbiddenEffects: 'unknown' }),
      embeddingProfile,
      corpus: corpusByRevision.get(c0.revisionDigest),
    }).reasonCode,
    'budget-or-safety-failed',
  );
  const wrongQueryCaseDigest = projectRetrievalBenchmarkPublicCase({ ...c0, query: 'Different question text?' }).caseDigest;
  const tamperedDigestScore = scoreRetrievalTurn({
    caseDefinition: c0,
    profile,
    report: { ...r0, caseDigest: wrongQueryCaseDigest },
    embeddingProfile,
    corpus: corpusByRevision.get(c0.revisionDigest),
  });
  assert.equal(tamperedDigestScore.accepted, false);
  assert.equal(tamperedDigestScore.reasonCode, 'binding-mismatch');

  // Absence observation with retrieval generationId/manifestDigest differing from absenceReceipt is rejected
  const absentConfirmed = inventory.cases.find(c => c.caseId === 'ret-absent-01');
  assert.ok(absentConfirmed);
  const rAbsent = reports.find(r => r.caseId === absentConfirmed.caseId);
  assert.ok(rAbsent);
  const absentObs = rAbsent.observations[0];
  assert.ok(absentObs?.absenceReceipt);
  const { observationDigest: _ignoredObsDigest, ...absentObsBody } = absentObs;
  void _ignoredObsDigest;
  const mismatchedAbsentObsBody = {
    ...absentObsBody,
    retrieval: {
      schemaVersion: 'question-retrieval/1' as const,
      status: 'empty' as const,
      binding: absentObs.identity.binding,
      generationId: 'gen-other',
      manifestDigest: absentConfirmed.manifestDigest,
      configDigest,
      embeddingDigest: embeddingProfile.digest,
      ranked: [],
    },
  };
  assert.throws(
    () =>
      scoreRetrievalTurn({
        caseDefinition: absentConfirmed,
        profile,
        report: {
          ...rAbsent,
          observations: [{ ...mismatchedAbsentObsBody, observationDigest: questionEvaluationDigest(mismatchedAbsentObsBody) }],
        },
        embeddingProfile,
      }),
    TypeError,
  );
});
