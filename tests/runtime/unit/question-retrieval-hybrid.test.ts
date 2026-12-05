import assert from 'node:assert/strict';
import test from 'node:test';
import type { QuestionIndexedFileV1, QuestionRetrievalLaneV1, SourceSnapshotV1 } from '../../../src/contracts/questions/contracts.ts';
import { computeFileDigest } from '../../../src/foundation/docker-workspace-policy.ts';
import { computeSourceManifestDigest } from '../../../src/foundation/question-repository-primitives.ts';
import { createQuestionBudgetLedger } from '../../../src/questions/budget.ts';
import { createControlledQuestionEmbedding } from '../../../src/questions/embedding.ts';
import { QUESTION_EMBEDDING_PASSAGE_FORMAT_VERSION } from '../../../src/questions/embedding-passage.ts';
import type { QuestionIndex, QuestionIndexLexicalResult, QuestionIndexRow } from '../../../src/questions/index.ts';
import { createQuestionRetrieval } from '../../../src/questions/retrieval.ts';
import { recognizeQuestionPaths } from '../../../src/questions/retrieval-paths.ts';
import { rankQuestionChunks } from '../../../src/questions/retrieval-ranking.ts';
import { QUESTION_FIXTURE_PROFILES } from '../../../eval/questions/cases.ts';

const control = () => ({ signal: new AbortController().signal, deadlineEpochMs: Date.now() + 10_000 });
const baseProfile = QUESTION_FIXTURE_PROFILES.find(item => item.profileId === 'medium');
assert.ok(baseProfile);
const profile = { ...baseProfile.profile, retrieval: { ...baseProfile.profile.retrieval, maxVectorDimensions: 2 } };
const limits = profile.retrieval;

function makeRow(path: string, vector: readonly number[], symbolName: string | null = null, qualifiedSymbolName: string | null = null): QuestionIndexRow {
  const digest = computeFileDigest(path);
  const chunkId = computeFileDigest(`${path}:${symbolName ?? 'text'}`);
  const isDef = symbolName !== null;
  return {
    metadata: {
      schemaVersion: 'question-retrieval/1',
      chunkId,
      path,
      fileType: path.endsWith('.md') ? 'documentation' : 'python-source',
      kind: isDef ? 'definition' : path.endsWith('.md') ? 'documentation' : 'module-text',
      symbolName,
      qualifiedSymbolName,
      startLine: 1,
      endLine: 4,
      originalByteDigest: digest,
      excerptDigest: computeFileDigest(`${path}:excerpt`),
      normalizedByteLength: 40,
      vectorId: computeFileDigest(JSON.stringify([chunkId, 'hybrid-test/1'])),
      definition: isDef && qualifiedSymbolName ? { definitionId: chunkId + '-def', qualifiedName: qualifiedSymbolName, startLine: 1, endLine: 4, partOrder: 0 } : null,
    },
    embeddingInputTokens: 6,
    vector,
  };
}

function makeRetrievalHarness(rows: readonly QuestionIndexRow[], options: { readonly queryVector?: readonly number[]; readonly lexical?: QuestionIndexLexicalResult } = {}) {
  const uniquePaths = [...new Set(rows.map(r => r.metadata.path))].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  const files: QuestionIndexedFileV1[] = uniquePaths.map(path => ({
    path,
    originalByteDigest: computeFileDigest(path),
    fileType: path.endsWith('.md') ? 'documentation' : 'python-source',
    coverage: 'complete',
    omissionReasons: [],
  }));
  const manifest = files.map(f => ({ path: f.path, originalByteDigest: f.originalByteDigest }));
  const manifestDigest = computeSourceManifestDigest(manifest);
  const binding = {
    repositoryId: 'repo-hybrid',
    workspaceId: 'ws-hybrid',
    revisionDigest: computeFileDigest('rev-hybrid'),
    policyDigest: computeFileDigest('pol-hybrid'),
  };
  const identity = { sessionId: 's', taskId: 't', runId: 'r', questionId: 'q', binding, configDigest: computeFileDigest('cfg') };
  const snapshot: SourceSnapshotV1 = {
    snapshotId: 'snap',
    binding,
    manifest,
    manifestDigest,
    acquisitionId: 'acq-hybrid',
    admissionLimits: { maxFiles: 30, maxBytes: 100_000, maxElapsedMs: 60_000 },
  };
  const embedding = createControlledQuestionEmbedding(
    { id: 'hybrid-test/1', dimension: 2, maxTokens: 512 },
    () => [1, 2, 3, 4],
    () => [...(options.queryVector ?? [1, 0])],
  );
  const embeddingDigest = computeFileDigest(embedding.profile.id);
  const budget = createQuestionBudgetLedger(profile, { pricing: { inputMicrosPerMillionTokens: 0, outputMicrosPerMillionTokens: 0 } });
  assert.ok(budget.ok);
  const generation = {
    schemaVersion: 'question-retrieval/1' as const,
    generationId: 'gen-1',
    binding,
    snapshotId: snapshot.snapshotId,
    manifestDigest,
    configDigest: identity.configDigest,
    embeddingDigest,
    passageFormatVersion: QUESTION_EMBEDDING_PASSAGE_FORMAT_VERSION,
    coverage: 'complete' as const,
  };
  const lexicalResult = options.lexical;
  const index: QuestionIndex = {
    async synchronize() {
      return { status: 'unavailable', reasonCode: 'store-unavailable' };
    },
    async read() {
      return { status: 'ok', generation, files, chunks: rows };
    },
    ...(lexicalResult
      ? {
          async searchLexical() {
            return lexicalResult;
          },
        }
      : {}),
    async validateCurrent() {
      return { status: 'ok' };
    },
    revoke: async () => undefined,
    close: async () => undefined,
  };
  const retrieval = createQuestionRetrieval({
    identity,
    snapshot,
    generationId: 'gen-1',
    embeddingDigest,
    limits,
    repositoryLimits: profile.repository,
    budget: budget.value,
    embedding,
    index,
    repository: {
      async checkBinding() {
        return { status: 'ok', binding };
      },
      async readSpan() {
        return { status: 'invalid', reasonCode: 'out-of-range' };
      },
      async searchLiteral() {
        return { status: 'invalid', reasonCode: 'invalid-request' };
      },
      async listDirectory() {
        return { status: 'invalid', reasonCode: 'invalid-request' };
      },
    },
  });
  return { retrieval, identity };
}

test('recognizeQuestionPaths matches exact relative paths and basenames with extensions without matching bare words', () => {
  const indexed = ['main.py', 'flight_agent/hybrid_agent.py', 'docs/README.md', 'src/utils.py', 'tests/utils.py'];
  assert.deepEqual([...recognizeQuestionPaths('File hybrid_agent.py này dùng làm gì?', indexed)].sort(), ['flight_agent/hybrid_agent.py']);
  assert.deepEqual([...recognizeQuestionPaths('Explain readme.md and main and hybrid_agent', indexed)].sort(), ['docs/README.md']);
  assert.deepEqual([...recognizeQuestionPaths('Check `utils.py` implementations', indexed)].sort(), ['src/utils.py', 'tests/utils.py']);
});

test('5-lane priority ranks exact-symbol-path > exact-qualified > exact-simple > exact-path > semantic', () => {
  const rows = [
    makeRow('z_semantic.py', [1, 0], null, null),
    makeRow('docs/path_only.py', [0, 1], null, null),
    makeRow('agent.py', [0, 1], 'create_agent', 'Agent.create_agent'),
    makeRow('qualified.py', [-1, 0], 'create_agent', 'Runner.create_agent'),
    makeRow('main.py', [-1, 0], 'create_agent', 'create_agent'),
  ];
  const ranked = rankQuestionChunks({
    chunks: rows,
    queryVector: [1, 0],
    symbols: { simple: new Set(['create_agent']), qualified: new Set(['Runner.create_agent']) },
    matchedPaths: new Set(['main.py', 'docs/path_only.py']),
    lexicalMatches: new Map(),
    revisionDigest: computeFileDigest('rev'),
  });
  assert.deepEqual(
    ranked.ranked.map(h => [h.path, h.lane] as [string, QuestionRetrievalLaneV1]),
    [
      ['main.py', 'exact-symbol-path'],
      ['qualified.py', 'exact-qualified'],
      ['agent.py', 'exact-simple'],
      ['docs/path_only.py', 'exact-path'],
      ['z_semantic.py', 'semantic'],
    ],
  );
});

test('createQuestionRetrieval resolves file-purpose and symbol+path disambiguation plus BM25 weighted fusion', async () => {
  // 1. "Hàm create_agent trong main.py làm gì?" -> main.py beats agent.py even with lower cosine
  const symPathRows = [makeRow('agent.py', [1, 0], 'create_agent', 'create_agent'), makeRow('main.py', [0.2, Math.sqrt(0.96)], 'create_agent', 'create_agent')];
  const symPath = makeRetrievalHarness(symPathRows);
  const resSymPath = await symPath.retrieval.rank(
    { schemaVersion: 'question-retrieval/1', identity: symPath.identity, generationId: 'gen-1', queryText: 'Hàm create_agent trong main.py làm gì?', limits },
    control(),
  );
  assert.equal(resSymPath.status, 'complete');
  if (resSymPath.status === 'complete') {
    assert.deepEqual(
      resSymPath.ranked.map(h => [h.path, h.lane]),
      [
        ['main.py', 'exact-symbol-path'],
        ['agent.py', 'exact-simple'],
      ],
    );
  }

  // 2. "File hybrid_agent.py này được sử dụng để làm gì?" -> hybrid_agent.py promoted to exact-path
  const fileRows = [makeRow('other.py', [1, 0], null, null), makeRow('flight_agent/hybrid_agent.py', [0.1, Math.sqrt(0.99)], null, null)];
  const fileHarness = makeRetrievalHarness(fileRows);
  const resFile = await fileHarness.retrieval.rank(
    { schemaVersion: 'question-retrieval/1', identity: fileHarness.identity, generationId: 'gen-1', queryText: 'File hybrid_agent.py này được sử dụng để làm gì?', limits },
    control(),
  );
  assert.equal(resFile.status, 'complete');
  if (resFile.status === 'complete') {
    assert.equal(resFile.ranked[0]?.path, 'flight_agent/hybrid_agent.py');
    assert.equal(resFile.ranked[0]?.lane, 'exact-path');
  }

  // 3. Weighted BM25 fusion boosts exact lexical hit without changing relative cosine order when no lexical matches exist
  const bm25Rows = [makeRow('semantic_a.py', [0.85, Math.sqrt(1 - 0.85 * 0.85)], null, null), makeRow('lexical_b.py', [0.8, 0.6], null, null)];
  const lexHitRow = bm25Rows[1];
  assert.ok(lexHitRow);
  const bm25Harness = makeRetrievalHarness(bm25Rows, { lexical: { status: 'ok', matches: [{ chunkId: lexHitRow.metadata.chunkId, bm25: -1.0 }] } });
  const resBm25 = await bm25Harness.retrieval.rank(
    { schemaVersion: 'question-retrieval/1', identity: bm25Harness.identity, generationId: 'gen-1', queryText: 'Where is LeaseConflict raised?', limits },
    control(),
  );
  assert.equal(resBm25.status, 'complete');
  if (resBm25.status === 'complete') {
    const first = resBm25.ranked[0];
    const second = resBm25.ranked[1];
    assert.ok(first && second);
    assert.equal(first.path, 'lexical_b.py');
    assert.ok(Math.abs(first.score - 0.725) < 1e-6);
    assert.ok(Math.abs(second.score - 0.6375) < 1e-6);
  }

  // 4. Empty lexical matches preserves pure cosine order
  const emptyLexHarness = makeRetrievalHarness(bm25Rows, { lexical: { status: 'ok', matches: [] } });
  const resEmptyLex = await emptyLexHarness.retrieval.rank(
    { schemaVersion: 'question-retrieval/1', identity: emptyLexHarness.identity, generationId: 'gen-1', queryText: 'Quy trình xử lý nằm ở đâu?', limits },
    control(),
  );
  assert.equal(resEmptyLex.status, 'complete');
  if (resEmptyLex.status === 'complete') {
    const first = resEmptyLex.ranked[0];
    assert.ok(first);
    assert.equal(first.path, 'semantic_a.py');
    assert.ok(Math.abs(first.score - 0.85) < 1e-6);
  }
});
