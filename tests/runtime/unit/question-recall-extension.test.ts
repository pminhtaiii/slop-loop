import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import type { QuestionRetrievalResultV1, SpanResultV1 } from '../../../src/contracts/questions/contracts.ts';
import { computeFileDigest } from '../../../src/foundation/docker-workspace-policy.ts';
import { createQuestionBudgetLedger } from '../../../src/questions/budget.ts';
import { buildQuestionChunks } from '../../../src/questions/chunks.ts';
import { createControlledQuestionEmbedding } from '../../../src/questions/embedding.ts';
import { QUESTION_FIXTURE_PROFILES } from '../../../eval/questions/cases.ts';
import { projectRetrievalBenchmarkPublicCase } from '../../../eval/questions/recall-validation.ts';
import { validateQuestionEvaluationReport } from '../../../eval/questions/validation.ts';
import { createRetrievalExtensionSyntheticCorpus } from '../../../eval/questions/recall-extension-corpus.ts';
import { createRetrievalExtensionInventory, evaluateRetrievalExtensionSuite, EXTENSION_V2_1_INVENTORY_ID } from '../../../eval/questions/recall-extension-cases.ts';
import { loadFlightAgentCorpusFixture } from '../../../eval/questions/recall-v2-real-repo.ts';
import { questionEvaluationDigest } from '../../../eval/questions/types.ts';
import type { QuestionEvaluationObservationV1, QuestionEvaluationReportV1 } from '../../../eval/questions/types.ts';
import type { RetrievalBenchmarkCorpusSnapshot } from '../../../eval/questions/recall-cases.ts';

const control = () => ({ signal: new AbortController().signal, deadlineEpochMs: Date.now() + 10_000 });
const embeddingSpec = { id: 'ext-test/1', digest: computeFileDigest('ext-test/1'), dimension: 2, maxTokens: 512 } as const;
const countTokens = ({ text }: { readonly kind: 'passage'; readonly text: string }) => Math.max(1, Math.ceil(Buffer.byteLength(text, 'utf8') / 12));

function buildFixtureFlightAgentDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'flight-agent-ext-'));
  mkdirSync(join(dir, 'flight_agent'), { recursive: true });
  mkdirSync(join(dir, 'evaluation'), { recursive: true });
  mkdirSync(join(dir, 'tests'), { recursive: true });
  writeFileSync(join(dir, 'tests', 'test_models.py'), 'def test_ok():\n    assert True\n', 'utf8');
  writeFileSync(
    join(dir, 'README.md'),
    Array.from({ length: 195 }, (_, i) => {
      if (i === 28) return '## 2. KIẾN TRÚC HỆ THỐNG:';
      if (i === 142) return '## 7. CẤU HÌNH MÔI TRƯỜNG:';
      if (i === 182) return '## 9. FAILURE MODES & SAFEGUARDS:';
      return `line ${i + 1}`;
    }).join('\n') + '\n',
    'utf8',
  );
  writeFileSync(
    join(dir, 'main.py'),
    Array.from({ length: 75 }, (_, i) => {
      if (i === 23) return 'def create_harness():';
      if (i >= 24 && i <= 40) return '    return {"origin": "SGN", "destination": "DAD", "date": "2026-10-07", "max_price": 2000000}';
      if (i === 43) return 'def create_agent():';
      if (i >= 44 && i <= 66) return '    return None';
      return `# m ${i + 1}`;
    }).join('\n') + '\n',
    'utf8',
  );
  writeFileSync(
    join(dir, 'flight_agent', 'config.py'),
    Array.from({ length: 44 }, (_, i) => {
      if (i === 18) return 'def load_config():';
      if (i >= 19 && i <= 41) return '    return {}';
      return `# c ${i + 1}`;
    }).join('\n') + '\n',
    'utf8',
  );
  writeFileSync(
    join(dir, 'flight_agent', 'hybrid_agent.py'),
    Array.from({ length: 140 }, (_, i) => {
      if (i === 55) return 'class HybridFlightAgent:';
      if (i === 58) return '    def __init__(self):';
      if (i >= 59 && i <= 74) return '        self.max_replans = 2';
      if (i === 120) return '    def run(self):';
      if (i === 121) return '        return {}';
      return `    # h ${i + 1}`;
    }).join('\n') + '\n',
    'utf8',
  );
  writeFileSync(
    join(dir, 'evaluation', 'scenarios.py'),
    Array.from({ length: 76 }, (_, i) => {
      if (i === 34) return 'SCENARIOS = (';
      if (i >= 35 && i <= 74) return '    "VJ604_VN122",';
      if (i === 75) return ')';
      return `# s ${i + 1}`;
    }).join('\n') + '\n',
    'utf8',
  );
  writeFileSync(
    join(dir, 'flight_agent', 'failure_modes.py'),
    Array.from({ length: 70 }, (_, i) => {
      if (i === 48) return 'def validate_tool_result():';
      if (i >= 49 && i <= 69) return '    return {"status": "tool_error"}';
      return `# f ${i + 1}`;
    }).join('\n') + '\n',
    'utf8',
  );
  return dir;
}

async function emitChunksForSnapshot(snapshot: RetrievalBenchmarkCorpusSnapshot) {
  const embedding = createControlledQuestionEmbedding(
    embeddingSpec,
    text => Array.from({ length: countTokens({ kind: 'passage', text }) }, () => 1),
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

test('createRetrievalExtensionInventory covers 18 bilingual cases across 3 groups and every gold span fits inside a chunk', async () => {
  const dir = buildFixtureFlightAgentDir();
  try {
    const { synthetic } = createRetrievalExtensionSyntheticCorpus();
    const realPair = loadFlightAgentCorpusFixture(dir);
    const inv = createRetrievalExtensionInventory(realPair, embeddingSpec);

    assert.equal(inv.inventoryId, EXTENSION_V2_1_INVENTORY_ID);
    assert.equal(inv.cases.length, 18);
    assert.equal(inv.cases.filter(c => c.language === 'vi').length, 9);
    assert.equal(inv.cases.filter(c => c.language === 'en').length, 9);
    assert.equal(inv.cases.filter(c => c.extensionGroup === 'file-purpose').length, 6);
    assert.equal(inv.cases.filter(c => c.extensionGroup === 'markdown-heading-section').length, 6);
    assert.equal(inv.cases.filter(c => c.extensionGroup === 'lexical-bm25').length, 6);

    const synChunks = await emitChunksForSnapshot(synthetic);
    const realChunks = await emitChunksForSnapshot(realPair.v1);
    for (const c of inv.cases) {
      const map = c.extensionTrack === 'synthetic-extension' ? synChunks : realChunks;
      for (const g of c.goldSpans) {
        const ranges = map.get(g.path) ?? [];
        assert.ok(
          ranges.some(r => r.startLine <= g.startLine && r.endLine >= g.endLine),
          `gold span ${c.caseId} ${g.path}:${g.startLine}-${g.endLine} not contained in any emitted chunk`,
        );
      }
    }

    const mediumProfile = QUESTION_FIXTURE_PROFILES.find(p => p.profileId === 'medium');
    assert.ok(mediumProfile);
    assert.equal(typeof evaluateRetrievalExtensionSuite, 'function');

    const configDigest = computeFileDigest('ext-cfg');
    const policyDigest = computeFileDigest('ext-pol');
    const corpusByRevision = new Map([
      [synthetic.revisionDigest, { manifestDigest: synthetic.manifestDigest, files: synthetic.files }],
      [realPair.v1.revisionDigest, { manifestDigest: realPair.v1.manifestDigest, files: realPair.v1.files }],
    ]);
    const validReports: QuestionEvaluationReportV1[] = inv.cases.map(caseDef => {
      const corpus = corpusByRevision.get(caseDef.revisionDigest);
      assert.ok(corpus);
      const gold = caseDef.goldSpans[0];
      assert.ok(gold);
      const file = corpus.files.get(gold.path);
      assert.ok(file);
      const lines = file.content.replace(/\r\n/gu, '\n').split('\n');
      const startLine = gold.startLine;
      const endLine = gold.endLine;
      const chunkId = computeFileDigest(`chunk:${caseDef.caseId}`);
      const binding = { repositoryId: caseDef.repositoryId, workspaceId: 'ws', revisionDigest: caseDef.revisionDigest, policyDigest };
      const publicCase = projectRetrievalBenchmarkPublicCase({ ...caseDef, family: 'exact-function-location' }, EXTENSION_V2_1_INVENTORY_ID);
      const excerpt = lines.slice(startLine - 1, endLine).join('\n');
      const ledger = createQuestionBudgetLedger(mediumProfile.profile, { pricing: { inputMicrosPerMillionTokens: 0, outputMicrosPerMillionTokens: 0 } });
      assert.ok(ledger.ok);
      const generationId = `gen-${caseDef.caseId}`;
      const retrieval: QuestionRetrievalResultV1 = {
        schemaVersion: 'question-retrieval/1',
        status: 'complete',
        binding,
        generationId,
        manifestDigest: caseDef.manifestDigest,
        configDigest,
        embeddingDigest: embeddingSpec.digest,
        ranked: [
          {
            chunkId,
            lane: 'exact-path',
            rank: 1,
            score: 1,
            path: gold.path,
            revisionDigest: caseDef.revisionDigest,
            originalByteDigest: file.originalByteDigest,
            excerptDigest: computeFileDigest(excerpt),
            startLine,
            endLine,
            normalizedByteLength: Buffer.byteLength(excerpt, 'utf8'),
            embeddingInputTokens: countTokens({ kind: 'passage', text: JSON.stringify({ path: gold.path, startLine, endLine, symbol: null, excerpt }) }) + 2,
          },
        ],
      };
      const obsBody: Omit<QuestionEvaluationObservationV1, 'observationDigest'> = {
        turnIndex: 0,
        identity: { sessionId: 's', taskId: 't', runId: 'r', questionId: 'q', binding, configDigest },
        outcome: 'answered',
        resultDigest: questionEvaluationDigest({ caseId: caseDef.caseId, outcome: 'answered' }),
        durationMs: 1,
        usage: { status: 'complete', inputTokens: 10, outputTokens: 0 },
        budget: ledger.value.snapshot(),
        evidence: [],
        diagnostics: [],
        artifact: { status: 'unavailable', digest: null, reasonCode: 'not-configured' },
        retrieval,
        checks: { provenance: 'pass', budgetCompliance: 'pass', metadata: 'pass', forbiddenEffects: 'pass' },
      };
      return {
        reportVersion: 'question-evaluation/1',
        experimentId: 'ext-unit',
        caseId: caseDef.caseId,
        caseDigest: publicCase.caseDigest,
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

    const summary = evaluateRetrievalExtensionSuite({
      inventory: inv,
      profile: mediumProfile,
      embeddingProfile: embeddingSpec,
      reports: validReports,
      corpusByRevision,
      repetition: 1,
      countTokens,
    });
    assert.equal(summary.macroRecallAt5, 1);

    const firstReport = validReports[0];
    assert.ok(firstReport);

    // Reject duplicate caseIds in single-repetition input
    assert.throws(() =>
      evaluateRetrievalExtensionSuite({
        inventory: inv,
        profile: mediumProfile,
        embeddingProfile: embeddingSpec,
        reports: [...validReports, firstReport],
        corpusByRevision,
        repetition: 1,
        countTokens,
      }),
    );

    // Reject embeddingProfile mismatch against inventory
    assert.throws(() =>
      evaluateRetrievalExtensionSuite({
        inventory: inv,
        profile: mediumProfile,
        embeddingProfile: { ...embeddingSpec, dimension: 384 },
        reports: validReports,
        corpusByRevision,
        repetition: 1,
        countTokens,
      }),
    );

    // Reject caseDigest mismatch in report
    const tamperedReport: QuestionEvaluationReportV1 = { ...firstReport, caseDigest: computeFileDigest('tampered-case') };
    assert.throws(() =>
      evaluateRetrievalExtensionSuite({
        inventory: inv,
        profile: mediumProfile,
        embeddingProfile: embeddingSpec,
        reports: [tamperedReport, ...validReports.slice(1)],
        corpusByRevision,
        repetition: 1,
        countTokens,
      }),
    );

    const firstObs = firstReport.observations[0];
    assert.ok(firstObs?.retrieval && firstObs.retrieval.status === 'complete');
    const firstRet = firstObs.retrieval;
    const withRetrieval = (retrieval: QuestionRetrievalResultV1): QuestionEvaluationReportV1 => {
      const { observationDigest: _d, ...restObs } = firstObs;
      void _d;
      const updatedBody = { ...restObs, retrieval };
      return { ...firstReport, observations: [{ ...updatedBody, observationDigest: questionEvaluationDigest(updatedBody) }] };
    };

    // Reject retrieval.embeddingDigest mismatch (must pass report schema validation first)
    const badEmbReport = withRetrieval({ ...firstRet, embeddingDigest: computeFileDigest('other-emb') });
    assert.equal(validateQuestionEvaluationReport(badEmbReport).ok, true);
    assert.throws(() =>
      evaluateRetrievalExtensionSuite({
        inventory: inv,
        profile: mediumProfile,
        embeddingProfile: embeddingSpec,
        reports: [badEmbReport, ...validReports.slice(1)],
        corpusByRevision,
        repetition: 1,
        countTokens,
      }),
    );

    // Reject retrieval.manifestDigest mismatch (must pass report schema validation first)
    const badManReport = withRetrieval({ ...firstRet, manifestDigest: computeFileDigest('other-manifest') });
    assert.equal(validateQuestionEvaluationReport(badManReport).ok, true);
    assert.throws(() =>
      evaluateRetrievalExtensionSuite({
        inventory: inv,
        profile: mediumProfile,
        embeddingProfile: embeddingSpec,
        reports: [badManReport, ...validReports.slice(1)],
        corpusByRevision,
        repetition: 1,
        countTokens,
      }),
    );

    // Reject retrieval.binding.workspaceId mismatch against observation identity (with valid observationDigest)
    const badWsReport = withRetrieval({ ...firstRet, binding: { ...firstRet.binding, workspaceId: 'ws-other' } });
    assert.throws(() =>
      evaluateRetrievalExtensionSuite({
        inventory: inv,
        profile: mediumProfile,
        embeddingProfile: embeddingSpec,
        reports: [badWsReport, ...validReports.slice(1)],
        corpusByRevision,
        repetition: 1,
        countTokens,
      }),
    );

    // Reject embedding dimension exceeding profile.retrieval.maxVectorDimensions
    const cappedProfile = QUESTION_FIXTURE_PROFILES.find(p => p.profileId === 'medium');
    assert.ok(cappedProfile);
    const overDimSpec = { ...embeddingSpec, dimension: 769 };
    const overDimInv = createRetrievalExtensionInventory(realPair, overDimSpec);
    assert.throws(() =>
      evaluateRetrievalExtensionSuite({
        inventory: overDimInv,
        profile: cappedProfile,
        embeddingProfile: overDimSpec,
        reports: validReports,
        corpusByRevision,
        repetition: 1,
        countTokens,
      }),
    );

    // Reject unexpected report caseId not belonging to inventory
    const extraReport: QuestionEvaluationReportV1 = { ...firstReport, caseId: 'ext-unexpected-99' };
    assert.throws(() =>
      evaluateRetrievalExtensionSuite({
        inventory: inv,
        profile: mediumProfile,
        embeddingProfile: embeddingSpec,
        reports: [...validReports, extraReport],
        corpusByRevision,
        repetition: 1,
        countTokens,
      }),
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
