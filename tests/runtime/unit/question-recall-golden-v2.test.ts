import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import type { QuestionIndexedChunkV1, QuestionRetrievalResultV1, SpanResultV1 } from '../../../src/contracts/questions/contracts.ts';
import { computeFileDigest, containsProtectedContent } from '../../../src/foundation/docker-workspace-policy.ts';
import { createQuestionBudgetLedger } from '../../../src/questions/budget.ts';
import { buildQuestionChunks } from '../../../src/questions/chunks.ts';
import { createControlledQuestionEmbedding } from '../../../src/questions/embedding.ts';
import { formatQuestionEmbeddingPassage } from '../../../src/questions/embedding-passage.ts';
import { extractLexicalQueryTokens } from '../../../src/questions/lexical.ts';
import { recognizeQuestionPaths } from '../../../src/questions/retrieval-paths.ts';
import { recognizeQuestionSymbols } from '../../../src/questions/retrieval-symbols.ts';
import type { RetrievalBenchmarkCorpusSnapshot } from '../../../eval/questions/recall-cases.ts';
import { createRetrievalExtensionInventory } from '../../../eval/questions/recall-extension-cases.ts';
import { createRetrievalGoldenInventory } from '../../../eval/questions/recall-golden-cases.ts';
import { evaluateRetrievalGoldenSuite } from '../../../eval/questions/recall-golden-eval.ts';
import { buildFlightAgentGoldenV2Pair, createRetrievalGoldenV2Inventory, GOLDEN_V2_DATASET_ROLE, GOLDEN_V2_INVENTORY_ID } from '../../../eval/questions/recall-golden-v2-cases.ts';
import { stripKeys } from '../../../eval/questions/recall-v2-corpus.ts';
import { createFlightAgentBenchmarkInventory, loadFlightAgentCorpusFixture } from '../../../eval/questions/recall-v2-real-repo.ts';
import { projectRetrievalBenchmarkPublicCase } from '../../../eval/questions/recall-validation.ts';
import { questionEvaluationDigest, type QuestionEvaluationObservationV1, type QuestionEvaluationReportV1, type QuestionIndexRefreshEvidenceV1 } from '../../../eval/questions/types.ts';
import { QUESTION_FIXTURE_PROFILES } from '../../../eval/questions/cases.ts';

const control = () => ({ signal: new AbortController().signal, deadlineEpochMs: Date.now() + 10_000 });
const embeddingSpec = { id: 'gold-v2-test/1', digest: computeFileDigest('gold-v2-test/1'), dimension: 2, maxTokens: 512 } as const;
const countTokens = ({ text }: { readonly kind: 'passage'; readonly text: string }) => Math.max(1, Math.ceil(Buffer.byteLength(text, 'utf8') / 12));

function buildSyntheticMatchingFlightAgentDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'flight-agent-gold-v2-'));
  for (const sub of ['flight_agent', 'evaluation', 'report', 'tests']) {
    mkdirSync(join(dir, sub), { recursive: true });
  }
  const writeLines = (rel: string, count: number, overrides: Record<number, string>) => {
    const prefix = rel.endsWith('.md') ? 'Text line ' : '# line ';
    const lines = Array.from({ length: count }, (_, idx) => overrides[idx + 1] ?? `${prefix}${idx + 1}`);
    writeFileSync(join(dir, rel), lines.join('\n') + '\n', 'utf8');
  };

  writeFileSync(join(dir, 'tests', 'test_models.py'), 'def test_ok():\n    assert True\n', 'utf8');
  writeLines('flight_agent/config.py', 45, { 1: 'import os', 19: 'def load_config():', 20: '    return {}' });
  writeLines('flight_agent/harness.py', 202, {
    19: 'class FlightAgentHarness:',
    22: '    def __init__(self, c, p):',
    30: '    def _find_flight(self, f):',
    38: '    def check_constraints(self, f):',
    60: '        return {"status": "satisfied"}',
    62: '    def check_permission(self, a):',
    85: '    def execute_book_seat(self, f):',
    99: '    def execute_pay(self, b):',
    121: '    def check_completion(self, b):',
    159: '    def create_handoff(self, r):',
    187: '    def format_handoff(self, h):',
  });
  writeLines('flight_agent/failure_modes.py', 70, {
    8: 'class LoopDetector:',
    11: '    def __init__(self, repeat_limit=3, window=6):',
    24: '        self.recent_calls = []',
    26: '    def check(self, t, a):',
    46: '        return False',
    49: 'def validate_tool_result(t, r):',
    70: '    return r',
  });
  writeLines('flight_agent/react_agent.py', 294, {
    23: 'class ReActFlightAgent:',
    26: '    def __init__(self, m, h, max_steps=7, loop_repeat_limit=3):',
    46: '        self.model = m',
    113: '    def _execute_tool(self, t, a):',
    140: '    def run(self):',
  });
  writeLines('flight_agent/plan_execute_agent.py', 313, {
    55: 'class PlanThenExecuteFlightAgent:',
    58: '    def __init__(self, m, h):',
    88: '    def _validate_plan(self, p, s):',
    138: '    def _resolve_args(self, a, b):',
    291: '    def run(self):',
    312: '        return {}',
  });
  writeLines('flight_agent/hybrid_agent.py', 326, { 56: 'class HybridFlightAgent:', 76: '    def _create_replan(self):', 106: '    def _should_replan(self):' });
  writeLines('flight_agent/tools.py', 179, {
    10: 'FLIGHTS = ()',
    67: 'def _booking_count_for_flight(f):',
    73: '    return 0',
    76: 'def _next_booking_code(f):',
    82: 'def _next_seat(f):',
    88: 'def reset_booking_store():',
    90: '    pass',
    94: 'def search_flights(o, d, dt):',
    116: 'def book_seat(f):',
    143: 'def pay(b):',
    163: 'def get_booking(b):',
  });
  writeLines('flight_agent/models.py', 65, {
    31: 'class FlightConstraints:',
    40: '    def to_prompt(self):',
    46: '        return ""',
    48: '    def is_satisfied_by(self, f):',
  });
  writeLines('evaluation/evaluate.py', 596, {
    225: 'def first_failure_location(trace):',
    243: '    return None',
    246: 'def count_constraint_violations(trace):',
    261: '    return 0',
    264: 'def has_clear_trace(pattern, trace):',
    294: '    return True',
    297: 'def adapted_after_failure(s, t):',
    334: 'def count_tool_calls(pattern, result):',
    352: '    return 0',
    429: 'def evaluate_pattern(pattern, scenario):',
    486: '        return None',
    492: 'def run_evaluation():',
    505: '    return []',
    535: 'def summarize_runs(runs):',
  });
  writeLines('evaluation/scenarios.py', 77, { 12: 'class EvaluationScenario:', 21: '    expects_recovery: bool = False', 24: 'def default_constraints():' });
  writeLines('main.py', 111, {
    15: 'def create_model(c):',
    21: '    return None',
    24: 'def create_harness():',
    44: 'def create_agent(p, m, h):',
    70: 'def parse_args():',
    86: 'def main():',
    106: '    pass',
  });
  writeLines('tests/test_harness.py', 70, {
    46: 'def test_check_constraints_accepts_valid_flight(harness):',
    51: '    assert True',
    54: 'def test_check_constraints_rejects_invalid_flight(harness):',
    59: '    assert True',
  });
  writeFileSync(join(dir, 'requirements.txt'), 'langchain>=1.0,<2.0\npydantic>=2.0,<3.0\npython-dotenv>=1.0,<2.0\n', 'utf8');
  writeLines('README.md', 196, {
    8: '# FLIGHT AGENT',
    29: '## 2. KIEN TRUC HE THONG:',
    62: '## 4. CONG NGHE SU DUNG:',
    143: '## 7. CAU HINH MOI TRUONG:',
    151: '## 8. KHOI CHAY FLIGHT AGENT:',
    183: '## 9. FAILURE MODES & SAFEGUARDS:',
  });
  writeLines('report/report.md', 921, {
    1: '# REPORT',
    157: '### 3.3. LangChain va LangGraph trong bai lam',
    274: '#### Kiem tra Permission',
    287: '#### Completion Criteria',
    468: '### 6.3. Goal Drift',
    474: '### 6.4. State Corruption',
    557: '### 8.1. Ly do dung Scripted Model',
    601: '### 8.3. Metric',
    707: '### 9.4. Trade-off',
    709: '#### ReAct',
    739: '#### Hybrid',
    858: '## 12. Gioi han hien tai',
    902: '### 12.4. Success Rate',
    908: '### 12.5. LangGraph',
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
  const metadata: QuestionIndexedChunkV1[] = [];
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
    metadata.push(...built.chunks.map(c => c.metadata));
  }
  return { byPath, metadata };
}

test('Golden Dataset v2 locks 20 independent bilingual cases, true cross-file flows, Lane-5 BM25 lexical queries, and evaluates cleanly', async () => {
  const dir = buildSyntheticMatchingFlightAgentDir();
  try {
    const basePair = loadFlightAgentCorpusFixture(dir);
    const goldenPair = buildFlightAgentGoldenV2Pair(basePair);
    const goldenV2 = createRetrievalGoldenV2Inventory(goldenPair, embeddingSpec);
    const devV1 = createRetrievalGoldenInventory(basePair, embeddingSpec);
    const v2Real = createFlightAgentBenchmarkInventory(basePair, embeddingSpec);
    const extV21 = createRetrievalExtensionInventory(basePair, embeddingSpec);

    assert.equal(GOLDEN_V2_DATASET_ROLE, 'golden');
    assert.equal(goldenV2.inventoryId, GOLDEN_V2_INVENTORY_ID);
    assert.equal(goldenV2.cases.length, 20);
    assert.equal(goldenV2.cases.filter(c => c.goldenGroup !== 'unanswerable').length, 16);
    assert.equal(goldenV2.cases.filter(c => c.goldenGroup === 'unanswerable').length, 4);
    assert.equal(goldenV2.cases.filter(c => c.language === 'en').length, 10);
    assert.equal(goldenV2.cases.filter(c => c.language === 'vi').length, 10);

    // Independent v2 overlay adds classify_tool_timeout at lines 72..84 and pricing.py
    const modifiedFm = goldenPair.v2.files.get('flight_agent/failure_modes.py')?.content;
    assert.ok(modifiedFm);
    const fmLines = modifiedFm.replace(/\r\n/gu, '\n').trimEnd().split('\n');
    assert.equal(fmLines[71], 'def classify_tool_timeout(');
    assert.equal(fmLines[83], '    }');
    assert.ok(goldenPair.v2.files.has('flight_agent/pricing.py'));
    assert.equal(goldenPair.v2.files.has('tests/test_models.py'), false);

    // Zero caseId or goldSpan overlap with Dev v1, V2 Real, or Extension V2.1
    const existingIds = new Set([...devV1.cases.map(c => c.caseId), ...v2Real.cases.map(c => c.caseId), ...extV21.cases.map(c => c.caseId)]);
    const existingSpans = new Set(
      [...devV1.cases, ...v2Real.cases, ...extV21.cases.filter(c => c.extensionTrack === 'real-repo-extension')].flatMap(c => c.goldSpans.map(s => `${s.path}:${s.startLine}-${s.endLine}`)),
    );
    for (const c of goldenV2.cases) {
      assert.equal(existingIds.has(c.caseId), false, `Duplicate caseId ${c.caseId}`);
      assert.equal(containsProtectedContent(c.query), false, `Protected content in ${c.caseId}`);
      for (const s of c.goldSpans) {
        assert.equal(existingSpans.has(`${s.path}:${s.startLine}-${s.endLine}`), false, `Reused gold span in ${c.caseId}`);
      }
    }

    // Every cross-file-flow case spans >= 2 distinct files
    for (const c of goldenV2.cases.filter(item => item.goldenGroup === 'cross-file-flow')) {
      const distinctFiles = new Set(c.goldSpans.map(s => s.path));
      assert.ok(distinctFiles.size >= 2, `${c.caseId} must span >= 2 distinct files`);
    }

    // Emit all chunks for v1 and v2Golden first so symbol checks inspect full corpus metadata
    const chunksV1 = await emitChunksForSnapshot(goldenPair.v1);
    const chunksV2 = await emitChunksForSnapshot(goldenPair.v2);

    // #12 (g2-lex-01) and #13 (g2-lex-02) bypass exact lanes 1-4 against all fixture chunks and keep exact BM25 token normalization
    const repoPaths = [...goldenPair.v1.files.keys()];
    const expectedLexTokens = {
      'g2-lex-01': [
        'where',
        'trace',
        'observation',
        'entries',
        'scanned',
        'to',
        'format',
        'earliest',
        'non',
        'success',
        'plan',
        'number',
        'step',
        'failure',
        'string',
        'tally',
        'constraint',
        'violation',
        'occurrences',
      ],
      'g2-lex-02': [
        'chỗ',
        'nào',
        'kiểm',
        'tra',
        'khóa',
        'step',
        'action',
        'args',
        'observation',
        'plan',
        'number',
        'của',
        'hybrid',
        'và',
        'cộng',
        'replan',
        'count',
        'cho',
        'nhánh',
        'này',
        'thay',
        'vì',
        'then',
        'execute',
      ],
    } as const;
    for (const lexId of ['g2-lex-01', 'g2-lex-02'] as const) {
      const lexCase = goldenV2.cases.find(c => c.caseId === lexId);
      assert.ok(lexCase);
      const syms = await recognizeQuestionSymbols(lexCase.query, chunksV1.metadata, control());
      assert.equal(syms.status, 'ok');
      if (syms.status !== 'ok') throw new Error('Expected ok symbols');
      assert.equal(syms.simple.size, 0);
      assert.equal(syms.qualified.size, 0);
      assert.equal(recognizeQuestionPaths(lexCase.query, repoPaths).size, 0);
      assert.deepEqual(extractLexicalQueryTokens(lexCase.query), expectedLexTokens[lexId]);
    }
    // Control check: an external definition named `replan_count` outside evaluation/evaluate.py is detected cleanly
    const g2Lex02 = goldenV2.cases.find(c => c.caseId === 'g2-lex-02');
    const sampleChunk = chunksV1.metadata[0];
    assert.ok(g2Lex02 && sampleChunk);
    const controlSyms = await recognizeQuestionSymbols(
      g2Lex02.query,
      [
        ...chunksV1.metadata,
        {
          ...sampleChunk,
          chunkId: computeFileDigest('ctrl:replan_count'),
          path: 'flight_agent/hybrid_agent.py',
          kind: 'definition',
          symbolName: 'replan_count',
          qualifiedSymbolName: 'replan_count',
          definition: { definitionId: computeFileDigest('ctrl:def:replan_count'), qualifiedName: 'replan_count', startLine: 1, endLine: 2, partOrder: 0 },
        },
      ],
      control(),
    );
    assert.equal(controlSyms.status, 'ok');
    assert.ok(controlSyms.status === 'ok' && controlSyms.simple.has('replan_count'));

    // Every gold span fits inside a single chunk on v1 / v2Golden
    for (const c of goldenV2.cases) {
      if (c.goldenGroup === 'unanswerable') continue;
      const map = c.postEdit ? chunksV2.byPath : chunksV1.byPath;
      for (const g of c.goldSpans) {
        const ranges = map.get(g.path) ?? [];
        assert.ok(
          ranges.some(r => r.startLine <= g.startLine && r.endLine >= g.endLine),
          `gold span ${c.caseId} ${g.path}:${g.startLine}-${g.endLine} not contained in any chunk`,
        );
      }
    }

    // Evaluate cleanly through evaluateRetrievalGoldenSuite
    const mediumProfile = QUESTION_FIXTURE_PROFILES.find(p => p.profileId === 'medium');
    assert.ok(mediumProfile);
    const corpusByRevision = new Map([
      [goldenPair.v1.revisionDigest, { manifestDigest: goldenPair.v1.manifestDigest, files: goldenPair.v1.files }],
      [goldenPair.v2.revisionDigest, { manifestDigest: goldenPair.v2.manifestDigest, files: goldenPair.v2.files }],
    ]);
    const configDigest = computeFileDigest('gold-v2-cfg');
    const policyDigest = computeFileDigest('gold-v2-pol');
    const refreshEvidence: QuestionIndexRefreshEvidenceV1 = {
      previousGenerationId: 'gen-g2-v1',
      generationId: 'gen-g2-v2',
      previousRevisionDigest: goldenPair.v1.revisionDigest,
      revisionDigest: goldenPair.v2.revisionDigest,
      unchangedPaths: goldenPair.postEditSpec.expectedUnchangedPaths,
      embeddedPaths: goldenPair.postEditSpec.expectedChangedPaths,
      deletedPaths: goldenPair.postEditSpec.expectedDeletedPaths,
      reusedChunks: 10,
      vectorWrites: 2,
    };
    const refreshMap = new Map<string, QuestionIndexRefreshEvidenceV1>();
    const reports: QuestionEvaluationReportV1[] = goldenV2.cases.map(caseDef => {
      const binding = { repositoryId: caseDef.repositoryId, workspaceId: 'ws', revisionDigest: caseDef.revisionDigest, policyDigest };
      const generationId = caseDef.postEdit ? 'gen-g2-v2' : 'gen-g2-v1';
      if (caseDef.postEdit) refreshMap.set(caseDef.caseId, refreshEvidence);
      const corpus = corpusByRevision.get(caseDef.revisionDigest);
      assert.ok(corpus);
      const fallbackFile = corpus.files.get('README.md');
      assert.ok(fallbackFile);
      const ranked = (
        caseDef.goldSpans.length > 0
          ? caseDef.goldSpans
          : [{ path: 'README.md', startLine: 1, endLine: 2, fileDigest: fallbackFile.originalByteDigest, revisionDigest: caseDef.revisionDigest, requiredForFamily: true }]
      ).map((gs, idx) => {
        const gf = corpus.files.get(gs.path);
        assert.ok(gf);
        const gEx = gf.content
          .replace(/\r\n/gu, '\n')
          .split('\n')
          .slice(gs.startLine - 1, gs.endLine)
          .join('\n');
        return {
          chunkId: computeFileDigest(`g2-hit:${caseDef.caseId}:${idx}`),
          lane: 'semantic' as const,
          rank: idx + 1,
          score: (caseDef.goldenGroup === 'unanswerable' ? 0.15 : 0.9) - idx * 0.01,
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
      const publicCase = projectRetrievalBenchmarkPublicCase(stripKeys(caseDef, 'goldenGroup', 'unanswerableKind', 'queryStyle', 'corpusTrack'), GOLDEN_V2_INVENTORY_ID);
      return {
        reportVersion: 'question-evaluation/1',
        experimentId: 'exp-gold-v2',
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
      inventory: goldenV2,
      profile: mediumProfile,
      embeddingProfile: embeddingSpec,
      reports,
      corpusByRevision,
      refreshEvidenceByCaseId: refreshMap,
      repetition: 1,
      countTokens,
    });
    assert.equal(summary.inventoryId, GOLDEN_V2_INVENTORY_ID);
    assert.equal(summary.macroRecallAt5, 1);
    assert.equal(summary.unanswerablePassCount, 4);
    assert.equal(summary.refreshVerified, true);

    const firstReport = reports[0];
    const firstObs = firstReport?.observations[0];
    assert.ok(firstReport && firstObs);
    const { observationDigest: _unusedObs, ...obsWithoutDigest } = firstObs;
    void _unusedObs;
    const unknownBudgetBody = { ...obsWithoutDigest, budget: { ...firstObs.budget, reasonCode: 'accounting-unknown' as const } };
    const badBudgetReport: QuestionEvaluationReportV1 = {
      ...firstReport,
      observations: [{ ...unknownBudgetBody, observationDigest: questionEvaluationDigest(unknownBudgetBody) }],
    };
    assert.throws(() =>
      evaluateRetrievalGoldenSuite({
        inventory: goldenV2,
        profile: mediumProfile,
        embeddingProfile: embeddingSpec,
        reports: [badBudgetReport, ...reports.slice(1)],
        corpusByRevision,
        refreshEvidenceByCaseId: refreshMap,
        repetition: 1,
        countTokens,
      }),
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
