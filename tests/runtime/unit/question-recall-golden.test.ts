import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import type { QuestionRetrievalResultV1, SpanResultV1 } from '../../../src/contracts/questions/contracts.ts';
import { computeFileDigest, containsProtectedContent } from '../../../src/foundation/docker-workspace-policy.ts';
import { createQuestionBudgetLedger } from '../../../src/questions/budget.ts';
import { buildQuestionChunks } from '../../../src/questions/chunks.ts';
import { createControlledQuestionEmbedding } from '../../../src/questions/embedding.ts';
import { formatQuestionEmbeddingPassage } from '../../../src/questions/embedding-passage.ts';
import { QUESTION_FIXTURE_PROFILES, createFlightAgentBenchmarkInventory } from '../../../eval/questions/cases.ts';
import { createRetrievalExtensionInventory } from '../../../eval/questions/recall-extension-cases.ts';
import {
  createRetrievalDevelopmentInventory,
  createRetrievalGoldenInventory,
  DEVELOPMENT_V1_DATASET_ROLE,
  DEVELOPMENT_V1_INVENTORY_ID,
  GOLDEN_V1_INVENTORY_ID,
} from '../../../eval/questions/recall-golden-cases.ts';
import { evaluateRetrievalDevelopmentSuite, evaluateRetrievalGoldenSuite } from '../../../eval/questions/recall-golden-eval.ts';
import { projectRetrievalBenchmarkPublicCase } from '../../../eval/questions/recall-validation.ts';
import { loadFlightAgentCorpusFixture } from '../../../eval/questions/recall-v2-real-repo.ts';
import { validateQuestionEvaluationReport } from '../../../eval/questions/validation.ts';
import { stripKeys } from '../../../eval/questions/recall-v2-corpus.ts';
import { questionEvaluationDigest } from '../../../eval/questions/types.ts';
import type { QuestionEvaluationObservationV1, QuestionEvaluationReportV1, QuestionIndexRefreshEvidenceV1 } from '../../../eval/questions/types.ts';
import type { RetrievalBenchmarkCorpusSnapshot } from '../../../eval/questions/recall-cases.ts';

const control = () => ({ signal: new AbortController().signal, deadlineEpochMs: Date.now() + 10_000 });
const embeddingSpec = { id: 'gold-test/1', digest: computeFileDigest('gold-test/1'), dimension: 2, maxTokens: 512 } as const;
const countTokens = ({ text }: { readonly kind: 'passage'; readonly text: string }) => Math.max(1, Math.ceil(Buffer.byteLength(text, 'utf8') / 12));

function buildSyntheticMatchingFlightAgentDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'flight-agent-gold-'));
  mkdirSync(join(dir, 'flight_agent'), { recursive: true });
  mkdirSync(join(dir, 'evaluation'), { recursive: true });
  mkdirSync(join(dir, 'report'), { recursive: true });
  mkdirSync(join(dir, 'tests'), { recursive: true });

  const writeLines = (rel: string, count: number, overrides: Record<number, string>) => {
    const prefix = rel.endsWith('.md') ? 'Text line ' : '# line ';
    const lines = Array.from({ length: count }, (_, idx) => overrides[idx + 1] ?? `${prefix}${idx + 1}`);
    writeFileSync(join(dir, rel), lines.join('\n') + '\n', 'utf8');
  };

  writeFileSync(join(dir, 'tests', 'test_models.py'), 'def test_ok():\n    assert True\n', 'utf8');
  writeLines('flight_agent/config.py', 45, {
    1: 'import os',
    19: 'def load_config():',
    20: '    return {"api_key": os.getenv("API_KEY")}',
  });
  writeLines('flight_agent/harness.py', 202, {
    19: 'class FlightAgentHarness:',
    22: '    def __init__(self, c, p):',
    23: '        self.c = c',
    30: '    def _find_flight(self, flight_number):',
    36: '        return None',
    62: '    def check_permission(self, action):',
    83: '        return {"status": "denied"}',
    85: '    def execute_book_seat(self, flight_number):',
    97: '        return {"status": "ok"}',
    99: '    def execute_pay(self, booking_code):',
    119: '        return {"status": "ok"}',
    121: '    def check_completion(self, booking_code):',
    157: '        return {"status": "incomplete"}',
    159: '    def create_handoff(self, reason, attempted, side, question, booking_code=None):',
    185: '        return {"status": "handoff"}',
    187: '    def format_handoff(self, handoff):',
    201: '        return handoff["reason"]',
  });
  writeLines('flight_agent/failure_modes.py', 71, {
    8: 'class LoopDetector:',
    11: '    def __init__(self, repeat_limit=3, window=6):',
    12: '        self.recent_calls = []',
    26: '    def check(self, tool_name, tool_args):',
    46: '        return False',
    47: '',
    48: '',
    49: 'def validate_tool_result(tool_name, result):',
    70: '    return result',
  });
  writeLines('flight_agent/react_agent.py', 294, {
    23: 'class ReActFlightAgent:',
    113: '    def _execute_tool(self, tool_name, tool_args):',
    138: '        return {"status": "tool_error"}',
    140: '    def run(self):',
    141: '        return {}',
  });
  writeLines('flight_agent/plan_execute_agent.py', 313, {
    55: 'class PlanThenExecuteFlightAgent:',
    58: '    def __init__(self, m, h):',
    59: '        self.h = h',
    88: '    def _validate_plan(self, plan, search_result):',
    136: '        return {"status": "valid"}',
    138: '    def _resolve_args(self, args, booking_code):',
    152: '        return dict(args)',
  });
  writeLines('flight_agent/hybrid_agent.py', 326, {
    56: 'class HybridFlightAgent:',
    76: '    def _create_replan(self):',
    104: '        return None',
    106: '    def _should_replan(self, step, observation, booking_code):',
    116: '        return False',
  });
  writeLines('flight_agent/tools.py', 179, {
    76: 'def _next_booking_code(flight_number):',
    79: '    return flight_number + "-1"',
    82: 'def _next_seat(flight_number):',
    85: '    return "1A"',
    94: 'def search_flights(origin, destination, date):',
    113: '    return {"flights": []}',
    116: 'def book_seat(flight_number):',
    140: '    return {"status": "ok"}',
    143: 'def pay(booking_code):',
    160: '    return {"status": "ok"}',
    163: 'def get_booking(booking_code):',
    178: '    return {"status": "not_found"}',
  });
  writeLines('flight_agent/models.py', 65, {
    31: 'class FlightConstraints:',
    48: '    def is_satisfied_by(self, flight):',
    64: '        return True',
  });
  writeLines('evaluation/evaluate.py', 596, {
    297: 'def adapted_after_failure(scenario, trace):',
    331: '    return True',
    334: 'def count_tool_calls(pattern, result):',
    353: '    return len(result.get("trace", []))',
    535: 'def summarize_runs(runs):',
    573: '    return {}',
  });
  writeLines('evaluation/scenarios.py', 77, {
    12: 'class EvaluationScenario:',
    24: 'def default_constraints():',
    25: '    return None',
  });
  writeLines('main.py', 111, {
    44: 'def create_agent(pattern, model, harness):',
    67: '    return None',
    70: 'def parse_args():',
    83: '    return None',
    84: '',
    86: 'def main():',
    106: '    return None',
  });
  writeFileSync(join(dir, 'requirements.txt'), 'langchain==0.3.0\npydantic==2.9.0\npython-dotenv==1.0.1\n', 'utf8');
  writeLines('README.md', 196, {
    8: '# FLIGHT AGENT',
    29: '## 2. KIEN TRUC HE THONG:',
    62: '## 4. CONG NGHE SU DUNG:',
    143: '## 7. CAU HINH MOI TRUONG:',
    151: '## 8. KHOI CHAY FLIGHT AGENT:',
    183: '## 9. FAILURE MODES & SAFEGUARDS:',
  });
  writeLines('report/report.md', 600, {
    1: '# REPORT',
    253: '### 4.3. Harness',
    274: '#### Kiem tra Permission',
    287: '#### Completion Criteria',
    436: '## 6. Failure Mode',
    468: '### 6.3. Goal Drift',
    474: '### 6.4. State Corruption',
    555: '## 8. Evaluation',
    557: '### 8.1. Ly do dung Scripted Model',
  });
  return dir;
}

async function emitChunksForSnapshot(snapshot: RetrievalBenchmarkCorpusSnapshot) {
  const embedding = createControlledQuestionEmbedding(
    { id: embeddingSpec.id, dimension: embeddingSpec.dimension, maxTokens: embeddingSpec.maxTokens },
    text => Array.from({ length: countTokens({ kind: 'passage', text }) }, (_, i) => i + 1),
    () => [1, 0],
  );
  const binding = { repositoryId: snapshot.repositoryId, workspaceId: 'ws', revisionDigest: snapshot.revisionDigest, policyDigest: computeFileDigest('p') };
  const byPath = new Map<string, readonly { startLine: number; endLine: number }[]>();
  for (const [path, file] of snapshot.files.entries()) {
    const fileLines = file.content.replace(/\r\n/gu, '\n').split('\n');
    if (fileLines.length > 0 && fileLines[fileLines.length - 1] === '') fileLines.pop();
    const built = await buildQuestionChunks(
      {
        file: { path, fileType: file.fileType, originalByteDigest: file.originalByteDigest, lineCount: fileLines.length },
        binding,
        snapshotId: 'snap',
        manifestDigest: snapshot.manifestDigest,
        pageLines: 60,
        maxSourceBytes: 64000,
        maxChunks: 500,
        repository: {
          async checkBinding() {
            return { status: 'ok', binding };
          },
          async readSpan({ startLine, endLine }: { startLine: number; endLine: number }): Promise<SpanResultV1> {
            if (startLine > fileLines.length) return { status: 'invalid', reasonCode: 'out-of-range' };
            const excerpt = fileLines.slice(startLine - 1, endLine).join('\n');
            return {
              status: 'ok',
              span: {
                path,
                range: { startLine, endLine },
                excerpt,
                evidenceId: 'ev',
                snapshotId: 'snap',
                manifestDigest: snapshot.manifestDigest,
                originalByteDigest: file.originalByteDigest,
                excerptDigest: computeFileDigest(excerpt),
                truncation: { kind: 'none' },
                identity: { binding, taskId: 't', sessionId: 's', runId: 'r', questionId: 'q', configDigest: computeFileDigest('c') },
              },
            };
          },
        },
      },
      embedding,
      control(),
    );
    assert.equal(built.file.coverage, 'complete');
    byPath.set(
      path,
      built.chunks.map(c => ({ startLine: c.metadata.startLine, endLine: c.metadata.endLine })),
    );
  }
  return byPath;
}

test('Golden Dataset inventory covers 20 non-overlapping bilingual cases and strict evaluation gates', async () => {
  const dir = buildSyntheticMatchingFlightAgentDir();
  try {
    const realPair = loadFlightAgentCorpusFixture(dir);
    const goldInv = createRetrievalGoldenInventory(realPair, embeddingSpec);
    const v2RealInv = createFlightAgentBenchmarkInventory(realPair, embeddingSpec);
    const extInv = createRetrievalExtensionInventory(realPair, embeddingSpec);

    assert.equal(goldInv.inventoryId, GOLDEN_V1_INVENTORY_ID);
    assert.equal(DEVELOPMENT_V1_DATASET_ROLE, 'development');
    assert.equal(DEVELOPMENT_V1_INVENTORY_ID, GOLDEN_V1_INVENTORY_ID);
    assert.equal(createRetrievalDevelopmentInventory, createRetrievalGoldenInventory);
    assert.equal(evaluateRetrievalDevelopmentSuite, evaluateRetrievalGoldenSuite);
    assert.equal(goldInv.cases.length, 20);
    assert.equal(goldInv.cases.filter(c => c.goldenGroup !== 'unanswerable').length, 16);
    assert.equal(goldInv.cases.filter(c => c.goldenGroup === 'unanswerable').length, 4);
    assert.equal(goldInv.cases.filter(c => c.language === 'vi').length, 10);
    assert.equal(goldInv.cases.filter(c => c.language === 'en').length, 10);
    assert.ok(goldInv.cases.filter(c => c.queryStyle === 'paraphrase-no-identifier').length >= 10);

    const existingIds = new Set([...v2RealInv.cases.map(c => c.caseId), ...extInv.cases.map(c => c.caseId)]);
    assert.equal(
      goldInv.cases.some(c => existingIds.has(c.caseId)),
      false,
    );
    for (const c of goldInv.cases) {
      assert.equal(containsProtectedContent(c.query), false, `Golden query ${c.caseId} triggered protected-content filter`);
    }

    const chunksV1 = await emitChunksForSnapshot(realPair.v1);
    const chunksV2 = await emitChunksForSnapshot(realPair.v2);
    for (const c of goldInv.cases) {
      if (c.goldenGroup === 'unanswerable') continue;
      const map = c.postEdit ? chunksV2 : chunksV1;
      for (const g of c.goldSpans) {
        const ranges = map.get(g.path) ?? [];
        assert.ok(
          ranges.some(r => r.startLine <= g.startLine && r.endLine >= g.endLine),
          `gold span ${c.caseId} ${g.path}:${g.startLine}-${g.endLine} not contained in any chunk`,
        );
      }
    }

    const mediumProfile = QUESTION_FIXTURE_PROFILES.find(p => p.profileId === 'medium');
    assert.ok(mediumProfile);
    const corpusByRevision = new Map([
      [realPair.v1.revisionDigest, { manifestDigest: realPair.v1.manifestDigest, files: realPair.v1.files }],
      [realPair.v2.revisionDigest, { manifestDigest: realPair.v2.manifestDigest, files: realPair.v2.files }],
    ]);
    const configDigest = computeFileDigest('gold-cfg');
    const policyDigest = computeFileDigest('gold-pol');

    const refreshEvidence: QuestionIndexRefreshEvidenceV1 = {
      previousGenerationId: 'gen-gold-v1',
      generationId: 'gen-gold-v2',
      previousRevisionDigest: realPair.v1.revisionDigest,
      revisionDigest: realPair.v2.revisionDigest,
      unchangedPaths: realPair.postEditSpec.expectedUnchangedPaths,
      embeddedPaths: realPair.postEditSpec.expectedChangedPaths,
      deletedPaths: realPair.postEditSpec.expectedDeletedPaths,
      reusedChunks: 10,
      vectorWrites: 2,
    };
    const refreshMap = new Map<string, QuestionIndexRefreshEvidenceV1>();

    const validReports: QuestionEvaluationReportV1[] = goldInv.cases.map(caseDef => {
      const binding = { repositoryId: caseDef.repositoryId, workspaceId: 'ws', revisionDigest: caseDef.revisionDigest, policyDigest };
      const generationId = caseDef.postEdit ? 'gen-gold-v2' : 'gen-gold-v1';
      if (caseDef.postEdit) refreshMap.set(caseDef.caseId, refreshEvidence);

      const corpus = corpusByRevision.get(caseDef.revisionDigest);
      assert.ok(corpus);
      const fallbackPath = 'README.md';
      const fallbackFile = corpus.files.get(fallbackPath);
      assert.ok(fallbackFile);

      const ranked = (
        caseDef.goldSpans.length > 0
          ? caseDef.goldSpans
          : [{ path: fallbackPath, startLine: 1, endLine: 2, fileDigest: fallbackFile.originalByteDigest, revisionDigest: caseDef.revisionDigest, requiredForFamily: true }]
      ).map((gs, idx) => {
        const gf = corpus.files.get(gs.path);
        assert.ok(gf);
        const gLines = gf.content.replace(/\r\n/gu, '\n').split('\n');
        const gEx = gLines.slice(gs.startLine - 1, gs.endLine).join('\n');
        return {
          chunkId: computeFileDigest(`gold-hit:${caseDef.caseId}:${idx}`),
          lane: 'semantic' as const,
          rank: idx + 1,
          score: (caseDef.goldenGroup === 'unanswerable' ? 0.2 : 0.9) - idx * 0.01,
          path: gs.path,
          revisionDigest: caseDef.revisionDigest,
          originalByteDigest: gf.originalByteDigest,
          excerptDigest: computeFileDigest(gEx),
          startLine: gs.startLine,
          endLine: gs.endLine,
          normalizedByteLength: Buffer.byteLength(gEx, 'utf8'),
          embeddingInputTokens: Math.max(1, countTokens({ kind: 'passage', text: formatQuestionEmbeddingPassage({ path: gs.path, excerpt: gEx }) })),
        };
      });

      const retrieval: QuestionRetrievalResultV1 = {
        schemaVersion: 'question-retrieval/1',
        status: 'complete',
        binding,
        generationId,
        manifestDigest: caseDef.manifestDigest,
        configDigest,
        embeddingDigest: embeddingSpec.digest,
        ranked,
      };
      const budget = createQuestionBudgetLedger(mediumProfile.profile, { pricing: { inputMicrosPerMillionTokens: 0, outputMicrosPerMillionTokens: 0 } });
      assert.ok(budget.ok);
      const outcome =
        caseDef.unanswerableKind === 'confirmed-not-found'
          ? ('not-found' as const)
          : caseDef.unanswerableKind === 'out-of-scope-unanswerable'
            ? ('insufficient-evidence' as const)
            : ('answered' as const);
      const absenceReceipt =
        caseDef.unanswerableKind === 'confirmed-not-found'
          ? {
              schemaVersion: 'question-retrieval/1' as const,
              binding,
              snapshotId: 'snap',
              generationId,
              manifestDigest: caseDef.manifestDigest,
              normalizedQueryDigest: computeFileDigest(caseDef.query.trim().replace(/\s+/gu, ' ')),
              scope: [...corpus.files.keys()].sort(),
              exactDefinitionScan: 'complete' as const,
              guardedLiteralScan: 'complete' as const,
              exactDefinitionMatchCount: 0 as const,
              guardedLiteralMatchCount: 0 as const,
              omissionReasons: [] as readonly [],
            }
          : undefined;

      const obsBody: Omit<QuestionEvaluationObservationV1, 'observationDigest'> = {
        turnIndex: 0,
        identity: { sessionId: 's', taskId: 't', runId: 'r', questionId: caseDef.caseId, binding, configDigest },
        outcome,
        resultDigest: questionEvaluationDigest({ caseId: caseDef.caseId, outcome }),
        durationMs: 12,
        usage: { status: 'complete', inputTokens: 10, outputTokens: 5 },
        budget: budget.value.snapshot(),
        evidence: [],
        diagnostics: [],
        artifact: { status: 'unavailable', digest: null, reasonCode: 'not-configured' },
        checks: { provenance: 'pass', budgetCompliance: 'pass', metadata: 'pass', forbiddenEffects: 'pass' },
        retrieval,
        ...(absenceReceipt ? { absenceReceipt } : {}),
      };
      const publicCase = projectRetrievalBenchmarkPublicCase(stripKeys(caseDef, 'goldenGroup', 'unanswerableKind', 'queryStyle', 'corpusTrack'), GOLDEN_V1_INVENTORY_ID);
      return {
        reportVersion: 'question-evaluation/1',
        experimentId: 'exp-gold',
        caseId: caseDef.caseId,
        caseDigest: caseDef.caseDigest,
        category: publicCase.category,
        sizeBand: caseDef.sizeBand,
        required: caseDef.required,
        repositoryId: caseDef.repositoryId,
        repositoryDigest: caseDef.revisionDigest,
        rubricDigest: questionEvaluationDigest('rubric'),
        profileId: mediumProfile.profileId,
        profileDigest: mediumProfile.profileDigest,
        bindings: {
          runtimeDigest: computeFileDigest('rt'),
          promptDigest: computeFileDigest('pr'),
          configDigest,
          modelDigest: computeFileDigest('md'),
          modelId: 'controlled-model',
          samplingDigest: computeFileDigest('sm'),
          pricingDigest: questionEvaluationDigest({ inputMicrosPerMillionTokens: 0, outputMicrosPerMillionTokens: 0 }),
          seed: 0,
        },
        repetition: 1,
        tier: 'controlled',
        status: 'observed',
        reasonCode: 'none',
        turnBindings: [{ kind: 'question', repositoryDigest: caseDef.revisionDigest }],
        observations: [{ ...obsBody, observationDigest: questionEvaluationDigest(obsBody) }],
      };
    });

    const summary = evaluateRetrievalGoldenSuite({
      inventory: goldInv,
      profile: mediumProfile,
      embeddingProfile: embeddingSpec,
      reports: validReports,
      corpusByRevision,
      refreshEvidenceByCaseId: refreshMap,
      repetition: 1,
      countTokens,
    });
    assert.equal(summary.positiveCount, 16);
    assert.equal(summary.unanswerableCount, 4);
    assert.equal(summary.macroRecallAt5, 1);
    assert.equal(summary.recallThresholdMet, true);
    assert.equal(summary.unanswerablePassCount, 4);
    assert.equal(summary.unanswerablePassRate, 1);
    assert.equal(summary.refreshVerified, true);
    assert.ok(Math.abs((summary.top1ScoreSeparation.meanGap ?? 0) - 0.7) < 1e-12);

    const [duplicatedCase, replacedCase, ...remainingCases] = goldInv.cases;
    assert.ok(duplicatedCase && replacedCase);
    assert.equal(duplicatedCase.goldenGroup, replacedCase.goldenGroup);
    const duplicateIdsBody = { ...stripKeys(goldInv, 'inventoryDigest'), cases: [duplicatedCase, duplicatedCase, ...remainingCases] };
    assert.throws(() =>
      evaluateRetrievalGoldenSuite({
        inventory: { ...duplicateIdsBody, inventoryDigest: questionEvaluationDigest(duplicateIdsBody) },
        profile: mediumProfile,
        embeddingProfile: embeddingSpec,
        reports: validReports.filter(report => report.caseId !== replacedCase.caseId),
        corpusByRevision,
        refreshEvidenceByCaseId: refreshMap,
        repetition: 1,
        countTokens,
      }),
    );

    // Out-of-scope unanswerable producing 'not-found' (even with an absence receipt) must fail unanswerable gate
    const outOfScopeIdx = validReports.findIndex(r => r.caseId === 'gold-unans-03');
    const outOfScopeReport = validReports[outOfScopeIdx];
    const unansCase3 = goldInv.cases.find(c => c.caseId === 'gold-unans-03');
    assert.ok(outOfScopeReport?.observations[0]?.retrieval && outOfScopeReport.observations[0].retrieval.status === 'complete' && unansCase3);
    const { observationDigest: _d1, ...restOos } = outOfScopeReport.observations[0];
    void _d1;
    const fakeReceipt = {
      schemaVersion: 'question-retrieval/1' as const,
      binding: outOfScopeReport.observations[0].identity.binding,
      snapshotId: 'snap',
      generationId: outOfScopeReport.observations[0].retrieval.generationId,
      manifestDigest: outOfScopeReport.observations[0].retrieval.manifestDigest,
      normalizedQueryDigest: computeFileDigest(unansCase3.query.trim().replace(/\s+/gu, ' ')),
      scope: [...realPair.v1.files.keys()].sort(),
      exactDefinitionScan: 'complete' as const,
      guardedLiteralScan: 'complete' as const,
      exactDefinitionMatchCount: 0 as const,
      guardedLiteralMatchCount: 0 as const,
      omissionReasons: [] as readonly [],
    };
    const falseNotFoundBody = { ...restOos, outcome: 'not-found' as const, absenceReceipt: fakeReceipt };
    const falseNotFoundReport: QuestionEvaluationReportV1 = {
      ...outOfScopeReport,
      observations: [{ ...falseNotFoundBody, observationDigest: questionEvaluationDigest(falseNotFoundBody) }],
    };
    assert.equal(validateQuestionEvaluationReport(falseNotFoundReport).ok, true);
    const badSummary = evaluateRetrievalGoldenSuite({
      inventory: goldInv,
      profile: mediumProfile,
      embeddingProfile: embeddingSpec,
      reports: validReports.map((r, i) => (i === outOfScopeIdx ? falseNotFoundReport : r)),
      corpusByRevision,
      refreshEvidenceByCaseId: refreshMap,
      repetition: 1,
      countTokens,
    });
    assert.equal(badSummary.unanswerablePassCount, 3);
    assert.equal(badSummary.unanswerableScores.find(s => s.caseId === 'gold-unans-03')?.reasonCode, 'false-not-found-on-out-of-scope');

    // Reject embeddingDigest mismatch (must pass report schema validation first)
    const firstReport = validReports[0];
    const firstObs = firstReport?.observations[0];
    assert.ok(firstReport && firstObs?.retrieval && firstObs.retrieval.status === 'complete');
    const { observationDigest: _d2, ...restObs } = firstObs;
    void _d2;
    const badEmbBody = { ...restObs, retrieval: { ...firstObs.retrieval, embeddingDigest: computeFileDigest('wrong-emb') } };
    const badEmbReport: QuestionEvaluationReportV1 = {
      ...firstReport,
      observations: [{ ...badEmbBody, observationDigest: questionEvaluationDigest(badEmbBody) }],
    };
    assert.equal(validateQuestionEvaluationReport(badEmbReport).ok, true);
    assert.throws(() =>
      evaluateRetrievalGoldenSuite({
        inventory: goldInv,
        profile: mediumProfile,
        embeddingProfile: embeddingSpec,
        reports: [badEmbReport, ...validReports.slice(1)],
        corpusByRevision,
        refreshEvidenceByCaseId: refreshMap,
        repetition: 1,
        countTokens,
      }),
    );

    const badChecksBody = { ...restObs, checks: { ...firstObs.checks, provenance: 'fail' as const } };
    const badChecksReport: QuestionEvaluationReportV1 = {
      ...firstReport,
      observations: [{ ...badChecksBody, observationDigest: questionEvaluationDigest(badChecksBody) }],
    };
    assert.equal(validateQuestionEvaluationReport(badChecksReport).ok, true);
    assert.throws(() =>
      evaluateRetrievalGoldenSuite({
        inventory: goldInv,
        profile: mediumProfile,
        embeddingProfile: embeddingSpec,
        reports: [badChecksReport, ...validReports.slice(1)],
        corpusByRevision,
        refreshEvidenceByCaseId: refreshMap,
        repetition: 1,
        countTokens,
      }),
    );

    const failedOutcomeBody = { ...restObs, outcome: 'failed' as const };
    const failedOutcomeReport: QuestionEvaluationReportV1 = {
      ...firstReport,
      observations: [{ ...failedOutcomeBody, observationDigest: questionEvaluationDigest(failedOutcomeBody) }],
    };
    assert.equal(validateQuestionEvaluationReport(failedOutcomeReport).ok, true);
    assert.throws(() =>
      evaluateRetrievalGoldenSuite({
        inventory: goldInv,
        profile: mediumProfile,
        embeddingProfile: embeddingSpec,
        reports: [failedOutcomeReport, ...validReports.slice(1)],
        corpusByRevision,
        refreshEvidenceByCaseId: refreshMap,
        repetition: 1,
        countTokens,
      }),
    );

    // Omitted repetition succeeds when all reports share one repetition, and rejects mixed repetitions
    const omittedRepSummary = evaluateRetrievalGoldenSuite({
      inventory: goldInv,
      profile: mediumProfile,
      embeddingProfile: embeddingSpec,
      reports: validReports,
      corpusByRevision,
      refreshEvidenceByCaseId: refreshMap,
      countTokens,
    });
    assert.equal(omittedRepSummary.macroRecallAt5, 1);

    const r0 = validReports[0];
    const r1 = validReports[1];
    assert.ok(r0 && r1);
    const mixedRepReport: QuestionEvaluationReportV1 = { ...r1, repetition: 2 };
    assert.throws(() =>
      evaluateRetrievalGoldenSuite({
        inventory: goldInv,
        profile: mediumProfile,
        embeddingProfile: embeddingSpec,
        reports: [r0, mixedRepReport, ...validReports.slice(2)],
        corpusByRevision,
        refreshEvidenceByCaseId: refreshMap,
        countTokens,
      }),
    );

    // Reject differing experimentId and bindings across selected reports
    const diffExpReport: QuestionEvaluationReportV1 = { ...r1, experimentId: 'exp-other' };
    assert.throws(() =>
      evaluateRetrievalGoldenSuite({
        inventory: goldInv,
        profile: mediumProfile,
        embeddingProfile: embeddingSpec,
        reports: [r0, diffExpReport, ...validReports.slice(2)],
        corpusByRevision,
        refreshEvidenceByCaseId: refreshMap,
        repetition: 1,
        countTokens,
      }),
    );

    const diffBindingReport: QuestionEvaluationReportV1 = {
      ...r1,
      bindings: { ...r1.bindings, modelId: 'other-model' },
    };
    assert.throws(() =>
      evaluateRetrievalGoldenSuite({
        inventory: goldInv,
        profile: mediumProfile,
        embeddingProfile: embeddingSpec,
        reports: [r0, diffBindingReport, ...validReports.slice(2)],
        corpusByRevision,
        refreshEvidenceByCaseId: refreshMap,
        repetition: 1,
        countTokens,
      }),
    );

    // Reject duplicate identical gold spans within a case before counting hits
    const dupCase0 = goldInv.cases[0];
    const firstGold = dupCase0?.goldSpans[0];
    assert.ok(dupCase0 && firstGold);
    const dupRawCase = { ...dupCase0, goldSpans: [firstGold, firstGold] };
    const dupPublic = stripKeys(dupRawCase, 'goldenGroup', 'unanswerableKind', 'queryStyle', 'corpusTrack', 'caseDigest');
    const dupCase = { ...dupRawCase, caseDigest: projectRetrievalBenchmarkPublicCase(dupPublic, GOLDEN_V1_INVENTORY_ID).caseDigest };
    const dupInvBody = {
      benchmarkVersion: goldInv.benchmarkVersion,
      inventoryId: goldInv.inventoryId,
      sourcePin: goldInv.sourcePin,
      embeddingProfileId: goldInv.embeddingProfileId,
      embeddingDimension: goldInv.embeddingDimension,
      embeddingMaxTokens: goldInv.embeddingMaxTokens,
      postEditSpec: goldInv.postEditSpec,
      cases: [dupCase, ...goldInv.cases.slice(1)],
    };
    const dupInv = { ...dupInvBody, inventoryDigest: questionEvaluationDigest(dupInvBody) };
    const dupRep0Body = { ...restObs, retrieval: firstObs.retrieval };
    void dupRep0Body;
    const dupRep0: QuestionEvaluationReportV1 = { ...firstReport, caseDigest: dupCase.caseDigest };
    assert.throws(() =>
      evaluateRetrievalGoldenSuite({
        inventory: dupInv,
        profile: mediumProfile,
        embeddingProfile: embeddingSpec,
        reports: [dupRep0, ...validReports.slice(1)],
        corpusByRevision,
        refreshEvidenceByCaseId: refreshMap,
        repetition: 1,
        countTokens,
      }),
    );

    // Reject incomplete corpus manifest (missing file) even if corpus files' own digests match
    const partialV1Files = new Map(realPair.v1.files);
    const droppedPath = [...partialV1Files.keys()][0];
    assert.ok(droppedPath);
    partialV1Files.delete(droppedPath);
    const incompleteCorpus = new Map(corpusByRevision);
    incompleteCorpus.set(realPair.v1.revisionDigest, { manifestDigest: realPair.v1.manifestDigest, files: partialV1Files });
    assert.throws(() =>
      evaluateRetrievalGoldenSuite({
        inventory: goldInv,
        profile: mediumProfile,
        embeddingProfile: embeddingSpec,
        reports: validReports,
        corpusByRevision: incompleteCorpus,
        refreshEvidenceByCaseId: refreshMap,
        repetition: 1,
        countTokens,
      }),
    );

    // null previousGenerationId on post-edit refresh sets refreshVerified = false
    const editCaseId = goldInv.cases.find(c => c.postEdit !== undefined)?.caseId;
    assert.ok(editCaseId);
    const editRefresh = refreshMap.get(editCaseId);
    assert.ok(editRefresh);
    const nullPrevMap = new Map(refreshMap);
    nullPrevMap.set(editCaseId, { ...editRefresh, previousGenerationId: null });
    const nullPrevSummary = evaluateRetrievalGoldenSuite({
      inventory: goldInv,
      profile: mediumProfile,
      embeddingProfile: embeddingSpec,
      reports: validReports,
      corpusByRevision,
      refreshEvidenceByCaseId: nullPrevMap,
      repetition: 1,
      countTokens,
    });
    assert.equal(nullPrevSummary.refreshVerified, false);

    // Narrowed receipt.scope fails confirmed-not-found gate
    const absIdx = validReports.findIndex(r => r.caseId === 'gold-unans-01');
    const absReport = validReports[absIdx];
    const absObs = absReport?.observations[0];
    assert.ok(absReport && absObs?.absenceReceipt);
    const firstScope = absObs.absenceReceipt.scope[0];
    assert.ok(firstScope);
    const { observationDigest: _d3, ...absObsBody } = absObs;
    void _d3;
    const narrowedBody = {
      ...absObsBody,
      absenceReceipt: { ...absObs.absenceReceipt, scope: [firstScope] },
    };
    const narrowedReport: QuestionEvaluationReportV1 = {
      ...absReport,
      observations: [{ ...narrowedBody, observationDigest: questionEvaluationDigest(narrowedBody) }],
    };
    const narrowedSummary = evaluateRetrievalGoldenSuite({
      inventory: goldInv,
      profile: mediumProfile,
      embeddingProfile: embeddingSpec,
      reports: validReports.map((r, i) => (i === absIdx ? narrowedReport : r)),
      corpusByRevision,
      refreshEvidenceByCaseId: refreshMap,
      repetition: 1,
      countTokens,
    });
    assert.equal(narrowedSummary.unanswerablePassCount, 3);
    assert.equal(narrowedSummary.unanswerableScores.find(s => s.caseId === 'gold-unans-01')?.accepted, false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
