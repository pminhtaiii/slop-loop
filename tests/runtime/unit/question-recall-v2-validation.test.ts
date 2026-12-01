import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import type { QuestionAbsenceReceiptV1, QuestionRankedChunkV1, QuestionRetrievalResultV1 } from '../../../src/contracts/questions/contracts.ts';
import { computeFileDigest } from '../../../src/foundation/docker-workspace-policy.ts';
import { lineArray } from '../../../src/foundation/question-repository-primitives.ts';
import { createQuestionBudgetLedger } from '../../../src/questions/budget.ts';
import { computeAbsenceQueryDigest } from '../../../src/questions/retrieval-absence.ts';
import {
  BENCHMARK_V2_INVENTORY_ID,
  createFlightAgentBenchmarkInventory,
  createQuestionRetrievalBenchmarkV2Corpora,
  createQuestionRetrievalBenchmarkV2Inventory,
  projectRetrievalBenchmarkPublicCase,
  QUESTION_FIXTURE_PROFILES,
  type RetrievalBenchmarkCorpusSnapshot,
} from '../../../eval/questions/cases.ts';
import { loadFlightAgentBenchmarkCorpus, loadFlightAgentCorpusFixture, loadPinnedFlightAgentCorpus } from '../../../eval/questions/recall-v2-real-repo.ts';
import { evaluateRetrievalBenchmarkV2, toV1BenchmarkCase, validateRetrievalBenchmarkInventoryV2 } from '../../../eval/questions/recall-v2.ts';
import { questionEvaluationDigest } from '../../../eval/questions/types.ts';
import type {
  QuestionEvaluationObservationV1,
  QuestionEvaluationReportV1,
  QuestionIndexRefreshEvidenceV1,
  QuestionRetrievalBenchmarkCaseV2,
  QuestionRetrievalBenchmarkInventoryV2,
} from '../../../eval/questions/types.ts';

const embedding384 = { id: 'controlled-e5-small/1', digest: computeFileDigest('controlled-e5-small/1'), dimension: 384, maxTokens: 512 } as const;
const embedding768 = { id: 'controlled-e5-base/1', digest: computeFileDigest('controlled-e5-base/1'), dimension: 768, maxTokens: 512 } as const;

const corpora = createQuestionRetrievalBenchmarkV2Corpora();
const mediumProfile = QUESTION_FIXTURE_PROFILES.find(item => item.profileId === 'medium');
assert.ok(mediumProfile);
const profile = mediumProfile;
const configDigest = computeFileDigest('v2-validation-config');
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

function buildSyntheticCorpusMap(): Map<string, { readonly manifestDigest: string; readonly files: RetrievalBenchmarkCorpusSnapshot['files'] }> {
  const map = new Map<string, { readonly manifestDigest: string; readonly files: RetrievalBenchmarkCorpusSnapshot['files'] }>();
  for (const band of [corpora.small, corpora.medium, corpora.large]) {
    map.set(band.v1.revisionDigest, { manifestDigest: band.v1.manifestDigest, files: band.v1.files });
    map.set(band.v2.revisionDigest, { manifestDigest: band.v2.manifestDigest, files: band.v2.files });
  }
  return map;
}

function buildSnapshotMap(): Map<string, RetrievalBenchmarkCorpusSnapshot> {
  const map = new Map<string, RetrievalBenchmarkCorpusSnapshot>();
  for (const band of [corpora.small, corpora.medium, corpora.large]) {
    map.set(band.v1.revisionDigest, band.v1);
    map.set(band.v2.revisionDigest, band.v2);
  }
  return map;
}

function rebuildInventoryCase(inv: QuestionRetrievalBenchmarkInventoryV2, caseId: string, patch: Partial<Omit<QuestionRetrievalBenchmarkCaseV2, 'caseDigest'>>): QuestionRetrievalBenchmarkInventoryV2 {
  const cases = inv.cases.map(item => {
    if (item.caseId !== caseId) return item;
    const updated: QuestionRetrievalBenchmarkCaseV2 = { ...item, ...patch };
    return { ...updated, caseDigest: projectRetrievalBenchmarkPublicCase(toV1BenchmarkCase(updated), inv.inventoryId).caseDigest };
  });
  const body = Object.fromEntries(Object.entries({ ...inv, cases }).filter(([key]) => key !== 'inventoryDigest'));
  return { ...body, inventoryDigest: questionEvaluationDigest(body) } as unknown as QuestionRetrievalBenchmarkInventoryV2;
}

function populateMinimalFlightAgentRepo(dir: string): void {
  mkdirSync(join(dir, 'flight_agent'), { recursive: true });
  mkdirSync(join(dir, 'tests'), { recursive: true });
  writeFileSync(join(dir, 'tests', 'test_models.py'), 'def test_ok():\n    assert True\n', 'utf8');
  writeFileSync(join(dir, 'requirements.txt'), 'langchain>=1.0\nlanggraph>=1.0\ngoogle>=1.0\npydantic>=2.0\ndotenv>=1.0\npytest>=8.0\n', 'utf8');
  writeFileSync(join(dir, 'README.md'), Array.from({ length: 175 }, (_, i) => (i === 150 ? 'python main.py react' : `line ${i + 1}`)).join('\n') + '\n', 'utf8');
  writeFileSync(join(dir, 'main.py'), Array.from({ length: 70 }, (_, i) => (i === 43 ? 'def create_agent():\n    return None' : `# l ${i + 1}`)).join('\n') + '\n', 'utf8');
  writeFileSync(join(dir, 'flight_agent', 'config.py'), Array.from({ length: 44 }, (_, i) => (i === 18 ? 'def load_config():\n    return {}' : `# c ${i + 1}`)).join('\n') + '\n', 'utf8');
  writeFileSync(
    join(dir, 'flight_agent', 'models.py'),
    Array.from({ length: 66 }, (_, i) => (i === 0 ? 'TIMEOUT = 30' : i === 47 ? 'def is_satisfied_by():\n    return True' : `# m ${i + 1}`)).join('\n') + '\n',
    'utf8',
  );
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
  writeFileSync(join(dir, 'flight_agent', 'hybrid_agent.py'), Array.from({ length: 110 }, (_, i) => (i === 75 ? 'def _create_replan():\n    return None' : `# hy ${i + 1}`)).join('\n') + '\n', 'utf8');
  writeFileSync(
    join(dir, 'flight_agent', 'plan_execute_agent.py'),
    Array.from({ length: 70 }, (_, i) => (i === 57 ? 'class PlanThenExecuteFlightAgent:\n    pass' : `# p ${i + 1}`)).join('\n') + '\n',
    'utf8',
  );
}

function makeReportForCase(
  caseDef: QuestionRetrievalBenchmarkCaseV2,
  inventoryId: string,
  repetition: number,
  snapshots: ReadonlyMap<string, RetrievalBenchmarkCorpusSnapshot>,
  experimentId = 'exp-v2',
): QuestionEvaluationReportV1 {
  const publicCase = projectRetrievalBenchmarkPublicCase(toV1BenchmarkCase(caseDef), inventoryId);
  const binding = { repositoryId: caseDef.repositoryId, workspaceId: 'workspace', revisionDigest: caseDef.revisionDigest, policyDigest: computeFileDigest('policy') };
  const ledger = createQuestionBudgetLedger(profile.profile, { pricing: { inputMicrosPerMillionTokens: 0, outputMicrosPerMillionTokens: 0 } });
  assert.ok(ledger.ok);
  const snap = snapshots.get(caseDef.revisionDigest);
  const ranked: QuestionRankedChunkV1[] =
    caseDef.family === 'absent-functionality' || !snap
      ? []
      : caseDef.goldSpans.slice(0, 5).map((gold, idx) => {
          const file = snap.files.get(gold.path);
          assert.ok(file);
          const excerpt = lineArray(file.content.replace(/\r\n/gu, '\n'))
            .slice(gold.startLine - 1, gold.endLine)
            .join('\n');
          const tokens = countTokens({ kind: 'passage', text: JSON.stringify({ path: gold.path, startLine: gold.startLine, endLine: gold.endLine, symbol: null, excerpt }) });
          return {
            chunkId: computeFileDigest(JSON.stringify([gold.path, gold.startLine, gold.endLine, idx + 1])),
            lane: 'semantic',
            rank: idx + 1,
            score: 1 - (idx + 1) * 0.05,
            path: gold.path,
            revisionDigest: snap.revisionDigest,
            originalByteDigest: file.originalByteDigest,
            excerptDigest: computeFileDigest(excerpt),
            startLine: gold.startLine,
            endLine: gold.endLine,
            normalizedByteLength: Buffer.byteLength(excerpt, 'utf8'),
            embeddingInputTokens: tokens + 2,
          };
        });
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
          embeddingDigest: embedding384.digest,
          ranked,
        }
      : {
          schemaVersion: 'question-retrieval/1',
          status: 'empty',
          binding,
          generationId,
          manifestDigest: caseDef.manifestDigest,
          configDigest,
          embeddingDigest: embedding384.digest,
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
    budget: ledger.value.snapshot(),
    evidence: [],
    diagnostics: [],
    artifact: { status: 'unavailable', digest: null, reasonCode: 'not-configured' },
    retrieval,
    ...(absenceReceipt ? { absenceReceipt } : {}),
    checks: { provenance: 'pass', budgetCompliance: 'pass', metadata: 'pass', forbiddenEffects: 'pass' },
  };
  return {
    reportVersion: 'question-evaluation/1',
    experimentId,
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

test('pinned real-repo loader requires .git, enforces commit SHA, and reads committed blobs instead of dirty working tree', () => {
  const dir = mkdtempSync(join(tmpdir(), 'flight-agent-pin-'));
  try {
    populateMinimalFlightAgentRepo(dir);
    assert.throws(() => loadFlightAgentBenchmarkCorpus(dir), /Missing \.git/u);

    execFileSync('git', ['-C', dir, 'init'], { windowsHide: true });
    execFileSync('git', ['-C', dir, 'config', 'user.email', 'test@example.com'], { windowsHide: true });
    execFileSync('git', ['-C', dir, 'config', 'user.name', 'Test User'], { windowsHide: true });
    execFileSync('git', ['-C', dir, 'add', '.'], { windowsHide: true });
    execFileSync('git', ['-C', dir, 'commit', '-m', 'pinned baseline'], { windowsHide: true });
    const commitSha = execFileSync('git', ['-C', dir, 'rev-parse', '--verify', 'HEAD'], { encoding: 'utf8', windowsHide: true }).trim();

    assert.throws(() => loadFlightAgentBenchmarkCorpus(dir), /commit mismatch/u);

    const cleanPair = loadPinnedFlightAgentCorpus(dir, commitSha);
    // Dirty working tree modification + untracked file must be ignored by pinned commit loader
    writeFileSync(join(dir, 'main.py'), 'def dirty_uncommitted_change():\n    return 42\n', 'utf8');
    writeFileSync(join(dir, 'flight_agent', 'untracked_extra.py'), 'EXTRA = True\n', 'utf8');

    const dirtyWorkspacePair = loadPinnedFlightAgentCorpus(dir, commitSha);
    assert.equal(dirtyWorkspacePair.v1.revisionDigest, cleanPair.v1.revisionDigest);
    assert.equal(dirtyWorkspacePair.v1.files.has('flight_agent/untracked_extra.py'), false);
    assert.match(dirtyWorkspacePair.v1.files.get('main.py')?.content ?? '', /def create_agent/u);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('validateRetrievalBenchmarkInventoryV2 binds synthetic-gate to trusted baseline across 384/768 profiles and rejects corpus/query edits', () => {
  const corpusByRevision = buildSyntheticCorpusMap();
  const inv384 = createQuestionRetrievalBenchmarkV2Inventory(embedding384);
  const inv768 = createQuestionRetrievalBenchmarkV2Inventory(embedding768);
  assert.equal(validateRetrievalBenchmarkInventoryV2(inv384, corpusByRevision, countTokens).ok, true);
  assert.equal(validateRetrievalBenchmarkInventoryV2(inv768, corpusByRevision, countTokens).ok, true);

  const modifiedQuery = rebuildInventoryCase(inv384, 'v2-sm-exact-01', {
    query: 'Explain what prescription registration does in the intake workflow.',
  });
  assert.equal(validateRetrievalBenchmarkInventoryV2(modifiedQuery, corpusByRevision, countTokens).ok, false);

  const tamperedCorpus = buildSyntheticCorpusMap();
  const smallFiles = new Map(corpora.small.v1.files.entries());
  const original = smallFiles.get('src/pharmacy/intake.py');
  assert.ok(original);
  const tamperedContent = original.content + '# tampered comment\n';
  smallFiles.set('src/pharmacy/intake.py', { ...original, content: tamperedContent, originalByteDigest: computeFileDigest(tamperedContent) });
  tamperedCorpus.set(corpora.small.v1.revisionDigest, { manifestDigest: corpora.small.v1.manifestDigest, files: smallFiles });
  assert.equal(validateRetrievalBenchmarkInventoryV2(inv384, tamperedCorpus, countTokens).ok, false);
});

test('validateRetrievalBenchmarkInventoryV2 enforces real-repo sourcePin digest binding and case-agnostic/source identifier paraphrase leak checks', () => {
  const dir = mkdtempSync(join(tmpdir(), 'flight-agent-leak-'));
  try {
    populateMinimalFlightAgentRepo(dir);
    const pair = loadFlightAgentCorpusFixture(dir);
    const inv = createFlightAgentBenchmarkInventory(pair, embedding384);
    const realCorpus = new Map([
      [pair.v1.revisionDigest, { manifestDigest: pair.v1.manifestDigest, files: pair.v1.files }],
      [pair.v2.revisionDigest, { manifestDigest: pair.v2.manifestDigest, files: pair.v2.files }],
    ]);

    const cleanParaphrase = rebuildInventoryCase(inv, 'v2-real-exact-02', {
      query: 'Logic kiểm tra điều kiện giá và lịch trình chuyến bay nằm ở đâu?',
    });
    assert.equal(validateRetrievalBenchmarkInventoryV2(cleanParaphrase, realCorpus, countTokens).ok, true);

    // Uppercase snake identifier leak
    const upperSnakeLeak = rebuildInventoryCase(inv, 'v2-real-exact-02', {
      query: 'Hàng đợi DISPENSE_QUEUE kiểm tra chuyến bay ở đâu?',
    });
    assert.equal(validateRetrievalBenchmarkInventoryV2(upperSnakeLeak, realCorpus, countTokens).ok, false);

    // Target source constant (no underscores) declared in gold file (flight_agent/models.py line 1: TIMEOUT)
    const targetConstLeak = rebuildInventoryCase(inv, 'v2-real-exact-02', {
      query: 'Quy định giá trị TIMEOUT của chuyến bay nằm ở đâu?',
    });
    assert.equal(validateRetrievalBenchmarkInventoryV2(targetConstLeak, realCorpus, countTokens).ok, false);

    // Target source function/snake leak
    const snakeLeak = rebuildInventoryCase(inv, 'v2-real-exact-02', {
      query: 'Quy trình kiểm tra với verify_formulary nằm ở đâu?',
    });
    assert.equal(validateRetrievalBenchmarkInventoryV2(snakeLeak, realCorpus, countTokens).ok, false);

    // Source pin manifestDigest mismatch
    const wrongPinBody = Object.fromEntries(
      Object.entries({ ...inv, sourcePin: { ...inv.sourcePin, manifestDigest: computeFileDigest('wrong-pin-manifest') } }).filter(([k]) => k !== 'inventoryDigest'),
    );
    const wrongPinInv = { ...wrongPinBody, inventoryDigest: questionEvaluationDigest(wrongPinBody) };
    assert.equal(validateRetrievalBenchmarkInventoryV2(wrongPinInv, realCorpus, countTokens).ok, false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('evaluateRetrievalBenchmarkV2 rejects mixed experimentId reports and shallow-copies corpusByRevision once without freezing it', () => {
  const inventory = createQuestionRetrievalBenchmarkV2Inventory(embedding384);
  const snapshots = buildSnapshotMap();
  const refreshByCaseId = makeRefreshMap(inventory);

  const mixedReports = [1, 2, 3].flatMap(rep =>
    inventory.cases.map((item, idx) => makeReportForCase(item, BENCHMARK_V2_INVENTORY_ID, rep, snapshots, rep === 2 && idx === 0 ? 'exp-other' : 'exp-v2')),
  );
  const mixedResult = evaluateRetrievalBenchmarkV2({
    inventory,
    profile,
    embeddingProfile: embedding384,
    reports: mixedReports,
    corpusByRevision: buildSyntheticCorpusMap(),
    refreshByCaseId,
    countTokens,
  });
  assert.equal(mixedResult.ok, false);

  const callerCorpus = buildSyntheticCorpusMap();
  let reads = 0;
  const consistentReports = [1, 2, 3].flatMap(rep => inventory.cases.map(item => makeReportForCase(item, BENCHMARK_V2_INVENTORY_ID, rep, snapshots, 'exp-v2')));
  const getterInput = {
    inventory,
    profile,
    embeddingProfile: embedding384,
    reports: consistentReports,
    get corpusByRevision() {
      reads += 1;
      return reads === 1 ? callerCorpus : new Map();
    },
    refreshByCaseId,
    countTokens,
  };
  const getterResult = evaluateRetrievalBenchmarkV2(getterInput);
  assert.equal(getterResult.ok, true);
  assert.equal(getterResult.evaluation.corpusVerified, true);
  assert.equal(getterResult.evaluation.accepted, true);
  assert.equal(reads, 1);
  assert.equal(Object.isFrozen(callerCorpus), false);
});
