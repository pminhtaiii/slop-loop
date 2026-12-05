import assert from 'node:assert/strict';
import test from 'node:test';
import type { QuestionIndexedFileV1, SourceSnapshotV1 } from '../../../src/contracts/questions/contracts.ts';
import { validateQuestionRetrievalResult } from '../../../src/contracts/questions/validation.ts';
import { computeFileDigest } from '../../../src/foundation/docker-workspace-policy.ts';
import { computeSourceManifestDigest } from '../../../src/foundation/question-repository-primitives.ts';
import { createQuestionBudgetLedger } from '../../../src/questions/budget.ts';
import { createControlledQuestionEmbedding, DEFAULT_LOCAL_EMBEDDING_VARIANT } from '../../../src/questions/embedding.ts';
import { formatQuestionEmbeddingPassage, QUESTION_EMBEDDING_PASSAGE_FORMAT_VERSION } from '../../../src/questions/embedding-passage.ts';
import { createQuestionInvestigation } from '../../../src/questions/graph.ts';
import type { QuestionIndex, QuestionIndexLexicalResult, QuestionIndexRow } from '../../../src/questions/index.ts';
import { createControlledQuestionReranker, DEFAULT_LOCAL_RERANKER_ONNX_PATH, DEFAULT_LOCAL_RERANKER_VARIANT, loadLocalQuestionReranker, sigmoidScore } from '../../../src/questions/reranker.ts';
import { createQuestionRetrieval } from '../../../src/questions/retrieval.ts';
import { DEFAULT_FUSION_MODE, DEFAULT_FUSION_WEIGHTS, rankQuestionChunks, validateFusionMode, validateFusionWeights, validateRrfK } from '../../../src/questions/retrieval-ranking.ts';
import {
  DEFAULT_EXACT_LANE_ALPHA,
  DEFAULT_FILE_DIVERSITY_CAP,
  DEFAULT_FILE_DIVERSITY_PENALTY,
  DEFAULT_RERANK_POLICY,
  DEFAULT_RERANK_TOP_N,
  validateRerankPolicy,
} from '../../../src/questions/retrieval-rerank.ts';
import { QUESTION_FIXTURE_PROFILES } from '../../../eval/questions/cases.ts';

const control = () => ({ signal: new AbortController().signal, deadlineEpochMs: Date.now() + 10_000 });
const baseProfile = QUESTION_FIXTURE_PROFILES.find(item => item.profileId === 'medium');
assert.ok(baseProfile);
const profile = { ...baseProfile.profile, retrieval: { ...baseProfile.profile.retrieval, maxVectorDimensions: 2 } };

function makeSpanRow(
  path: string,
  startLine: number,
  endLine: number,
  excerpt: string,
  vector: readonly number[],
  symbolName: string | null = null,
  qualifiedSymbolName: string | null = null,
): QuestionIndexRow {
  const originalByteDigest = computeFileDigest(path);
  const chunkId = computeFileDigest(`${path}:${startLine}-${endLine}:${symbolName ?? 'text'}`);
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
      startLine,
      endLine,
      originalByteDigest,
      excerptDigest: computeFileDigest(excerpt),
      normalizedByteLength: Buffer.byteLength(excerpt, 'utf8'),
      vectorId: computeFileDigest(JSON.stringify([chunkId, 'rerank-emb/1'])),
      definition: isDef && qualifiedSymbolName ? { definitionId: chunkId + '-def', qualifiedName: qualifiedSymbolName, startLine, endLine, partOrder: 0 } : null,
    },
    embeddingInputTokens: 8,
    vector,
  };
}

function makeHarness(
  entries: readonly { readonly row: QuestionIndexRow; readonly excerpt: string }[],
  options: {
    readonly lexical?: QuestionIndexLexicalResult;
    readonly fusionWeights?: { readonly semantic: number; readonly lexical: number };
    readonly reranker?: ReturnType<typeof createControlledQuestionReranker>;
    readonly rerankTopN?: number;
    readonly tamperExcerptPath?: string;
    readonly onReadSpan?: () => void;
    readonly onSearchLexical?: () => void;
  } = {},
) {
  const rows = entries.map(e => e.row);
  const excerptByKey = new Map(entries.map(e => [`${e.row.metadata.path}:${e.row.metadata.startLine}:${e.row.metadata.endLine}`, e.excerpt]));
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
    repositoryId: 'repo-rerank',
    workspaceId: 'ws-rerank',
    revisionDigest: computeFileDigest('rev-rerank'),
    policyDigest: computeFileDigest('pol-rerank'),
  };
  const identity = { sessionId: 's', taskId: 't', runId: 'r', questionId: 'q', binding, configDigest: computeFileDigest('cfg-rerank') };
  const snapshot: SourceSnapshotV1 = {
    snapshotId: 'snap-rerank',
    binding,
    manifest,
    manifestDigest,
    acquisitionId: 'acq-rerank',
    admissionLimits: { maxFiles: 30, maxBytes: 100_000, maxElapsedMs: 60_000 },
  };
  const embedding = createControlledQuestionEmbedding(
    { id: 'rerank-emb/1', dimension: 2, maxTokens: 512 },
    () => [1, 2, 3],
    () => [1, 0],
  );
  const embeddingDigest = computeFileDigest(embedding.profile.id);
  const budget = createQuestionBudgetLedger(profile, { pricing: { inputMicrosPerMillionTokens: 0, outputMicrosPerMillionTokens: 0 } });
  assert.ok(budget.ok);
  const generation = {
    schemaVersion: 'question-retrieval/1' as const,
    generationId: 'gen-rerank',
    binding,
    snapshotId: snapshot.snapshotId,
    manifestDigest,
    configDigest: identity.configDigest,
    embeddingDigest,
    passageFormatVersion: QUESTION_EMBEDDING_PASSAGE_FORMAT_VERSION,
    coverage: 'complete' as const,
  };
  const index: QuestionIndex = {
    async synchronize() {
      return { status: 'unavailable', reasonCode: 'store-unavailable' };
    },
    async read() {
      return { status: 'ok', generation, files, chunks: rows };
    },
    async searchLexical() {
      options.onSearchLexical?.();
      return options.lexical ?? { status: 'ok', matches: [] };
    },
    async validateCurrent() {
      return { status: 'ok' };
    },
    revoke: async () => undefined,
    close: async () => undefined,
  };
  let evSeq = 0;
  const repository = {
    async checkBinding() {
      return { status: 'ok' as const, binding };
    },
    async readSpan(req: { readonly path: string; readonly startLine: number; readonly endLine: number }) {
      options.onReadSpan?.();
      const rawExcerpt = excerptByKey.get(`${req.path}:${req.startLine}:${req.endLine}`);
      if (rawExcerpt === undefined) return { status: 'invalid' as const, reasonCode: 'out-of-range' as const };
      const excerpt = options.tamperExcerptPath === req.path ? (rawExcerpt.startsWith('#') ? 'X' : '#') + rawExcerpt.slice(1) : rawExcerpt;
      return {
        status: 'ok' as const,
        span: {
          path: req.path,
          range: { startLine: req.startLine, endLine: req.endLine },
          excerpt,
          evidenceId: `ev-${++evSeq}`,
          snapshotId: snapshot.snapshotId,
          manifestDigest,
          originalByteDigest: computeFileDigest(req.path),
          excerptDigest: computeFileDigest(rawExcerpt),
          truncation: { kind: 'none' as const },
          identity,
        },
      };
    },
    async searchLiteral() {
      return { status: 'invalid' as const, reasonCode: 'invalid-request' as const };
    },
    async listDirectory() {
      return { status: 'invalid' as const, reasonCode: 'invalid-request' as const };
    },
  };
  const retrieval = createQuestionRetrieval({
    identity,
    snapshot,
    generationId: 'gen-rerank',
    embeddingDigest,
    limits: profile.retrieval,
    repositoryLimits: profile.repository,
    budget: budget.value,
    embedding,
    index,
    repository,
    ...(options.fusionWeights ? { fusionWeights: options.fusionWeights } : {}),
    ...(options.reranker ? { reranker: options.reranker } : {}),
    ...(options.rerankTopN !== undefined ? { rerankTopN: options.rerankTopN } : {}),
  });
  return { retrieval, identity, snapshot, index, repository, embedding, embeddingDigest, budget: budget.value };
}

test('sigmoidScore and createControlledQuestionReranker normalize logits and enforce boundaries', async () => {
  assert.equal(sigmoidScore(0), 0.5);
  assert.equal(sigmoidScore(1000), 1);
  assert.equal(sigmoidScore(-1000), 0);
  assert.throws(() => sigmoidScore(Number.NaN));

  const reranker = createControlledQuestionReranker({ id: 'test-ce/1', maxTokens: 1024 }, (_q, cands) => cands.map((_, i) => i - 1));
  const ok = await reranker.score('query', [
    { chunkId: 'c1', text: 'a' },
    { chunkId: 'c2', text: 'b' },
  ]);
  assert.equal(ok.status, 'ok');
  assert.ok(Math.abs((ok.scores[1] ?? 0) - 0.5) < 1e-12);
  assert.ok((ok.scores[1] ?? 0) > (ok.scores[0] ?? 1));

  const controller = new AbortController();
  controller.abort();
  assert.equal((await reranker.score('query', [{ chunkId: 'c1', text: 'a' }], controller.signal)).status, 'cancelled');
  assert.equal((await reranker.score('   ', [{ chunkId: 'c1', text: 'a' }])).status, 'invalid');

  const broken = createControlledQuestionReranker({ id: 'bad/1', maxTokens: 512 }, () => [Number.NaN]);
  assert.equal((await broken.score('query', [{ chunkId: 'c1', text: 'a' }])).status, 'invalid');

  const failing = createControlledQuestionReranker({ id: 'fail/1', maxTokens: 512 }, () => {
    throw new Error('boom');
  });
  assert.equal((await failing.score('query', [{ chunkId: 'c1', text: 'a' }])).status, 'unavailable');

  await assert.rejects(() => loadLocalQuestionReranker('relative/dir', 'a'.repeat(64)));
  await assert.rejects(() => loadLocalQuestionReranker('/tmp/missing-reranker-dir', 'bad-digest'));
  await assert.rejects(() => loadLocalQuestionReranker('relative/bge-dir', 'a'.repeat(64), 'bge-reranker-v2-m3'));
  await assert.rejects(() => loadLocalQuestionReranker('/tmp/missing-bge-dir', 'bad-digest', 'bge-reranker-v2-m3'));
  await assert.rejects(() => loadLocalQuestionReranker('/tmp/missing-bge-dir', 'a'.repeat(64), 'bge-reranker-v2-m3', 'onnx/invalid.onnx' as never));
  await assert.rejects(() => loadLocalQuestionReranker('/tmp/missing-bge-dir', 'a'.repeat(64), 'bge-reranker-v2-m3', 'onnx/model_quantized.onnx'));
});

test('validateFusionWeights and rankQuestionChunks support 75:25 vs 70:30 fusion weights', () => {
  assert.deepEqual(validateFusionWeights(), { semantic: 0.75, lexical: 0.25 });
  assert.deepEqual(validateFusionWeights({ semantic: 0.7, lexical: 0.3 }), { semantic: 0.7, lexical: 0.3 });
  assert.equal(validateFusionWeights({ semantic: 0.7, lexical: 0.2 }), undefined);
  assert.equal(validateFusionWeights({ semantic: -0.1, lexical: 1.1 }), undefined);

  const highCos = makeSpanRow('sem.py', 1, 1, 'def sem(): pass', [1, 0]);
  const highBm25 = makeSpanRow('lex.py', 1, 1, 'def lex(): pass', [0.7, Math.sqrt(1 - 0.7 * 0.7)]);
  const lexicalMatches = new Map([
    [highCos.metadata.chunkId, 0],
    [highBm25.metadata.chunkId, -1.5], // normBM25 = 1.5 / 2.5 = 0.6
  ]);
  const res75 = rankQuestionChunks({
    chunks: [highCos, highBm25],
    queryVector: [1, 0],
    symbols: { simple: new Set(), qualified: new Set() },
    matchedPaths: new Set(),
    lexicalMatches,
    revisionDigest: computeFileDigest('rev'),
    fusionWeights: { semantic: 0.75, lexical: 0.25 },
  });
  // highCos: 0.75 * 1 = 0.75 vs highBm25: 0.75 * 0.7 + 0.25 * 0.6 = 0.675
  assert.equal(res75.ranked[0]?.path, 'sem.py');

  const closeCos = makeSpanRow('close.py', 1, 1, 'def close(): pass', [0.78, Math.sqrt(1 - 0.78 * 0.78)]);
  const highBm25Full = makeSpanRow('lex2.py', 1, 1, 'def lex2(): pass', [0.7, Math.sqrt(1 - 0.7 * 0.7)]);
  const borderCos = makeSpanRow('border.py', 1, 1, 'def b(): pass', [0.805, Math.sqrt(1 - 0.805 * 0.805)]);
  const r75b = rankQuestionChunks({
    chunks: [borderCos, highBm25Full],
    queryVector: [1, 0],
    symbols: { simple: new Set(), qualified: new Set() },
    matchedPaths: new Set(),
    lexicalMatches: new Map([[highBm25Full.metadata.chunkId, -1]]), // 0.5
    revisionDigest: computeFileDigest('rev'),
    fusionWeights: { semantic: 0.75, lexical: 0.25 },
  });
  const r70b = rankQuestionChunks({
    chunks: [borderCos, highBm25Full],
    queryVector: [1, 0],
    symbols: { simple: new Set(), qualified: new Set() },
    matchedPaths: new Set(),
    lexicalMatches: new Map([[highBm25Full.metadata.chunkId, -1]]), // 0.5
    revisionDigest: computeFileDigest('rev'),
    fusionWeights: { semantic: 0.7, lexical: 0.3 },
  });
  // 75:25 => 0.75*0.805=0.60375 vs 0.75*0.7+0.25*0.5=0.65 -> let's pick 0.88: 0.75*0.88=0.66 vs 0.65 (border wins);
  // under 70:30 => 0.70*0.88=0.616 vs 0.70*0.7+0.30*0.5=0.64 (lex wins)
  const cos88 = makeSpanRow('b88.py', 1, 1, 'def b88(): pass', [0.88, Math.sqrt(1 - 0.88 * 0.88)]);
  const lexOne = new Map([[highBm25Full.metadata.chunkId, -1]]);
  const out75 = rankQuestionChunks({
    chunks: [cos88, highBm25Full],
    queryVector: [1, 0],
    symbols: { simple: new Set(), qualified: new Set() },
    matchedPaths: new Set(),
    lexicalMatches: lexOne,
    revisionDigest: computeFileDigest('rev'),
    fusionWeights: { semantic: 0.75, lexical: 0.25 },
  });
  const out70 = rankQuestionChunks({
    chunks: [cos88, highBm25Full],
    queryVector: [1, 0],
    symbols: { simple: new Set(), qualified: new Set() },
    matchedPaths: new Set(),
    lexicalMatches: lexOne,
    revisionDigest: computeFileDigest('rev'),
    fusionWeights: { semantic: 0.7, lexical: 0.3 },
  });
  assert.equal(out75.ranked[0]?.path, 'b88.py');
  assert.equal(out70.ranked[0]?.path, 'lex2.py');
  assert.ok(r75b.ranked.length === 2 && r70b.ranked.length === 2);
  assert.ok(closeCos.metadata.chunkId);
});

test('formatQuestionEmbeddingPassage and rankQuestionChunks deduplicate identical line spans cleanly', () => {
  assert.equal(formatQuestionEmbeddingPassage({ path: 'a.py', excerpt: 'x = 1' }), 'Path: a.py\nx = 1');
  assert.equal(formatQuestionEmbeddingPassage({ path: 'a.py', symbol: 'Mod.fn', excerpt: 'def fn(): pass' }), 'Path: a.py\nSymbol: Mod.fn\ndef fn(): pass');
  assert.equal(formatQuestionEmbeddingPassage({ path: 'doc.md', heading: '# Top > ## Sub', excerpt: 'body' }), 'Path: doc.md\nHeading: # Top > ## Sub\nbody');

  const classSlice = makeSpanRow('agent.py', 318, 325, 'def run(self): pass', [0.85, Math.sqrt(1 - 0.85 * 0.85)], 'Agent', 'Agent');
  const methodSlice = makeSpanRow('agent.py', 318, 325, 'def run(self): pass', [0.85, Math.sqrt(1 - 0.85 * 0.85)], 'run', 'Agent.run');
  const otherSpan = makeSpanRow('agent.py', 56, 75, 'def helper(self): pass', [0.7, Math.sqrt(1 - 0.7 * 0.7)], 'helper', 'Agent.helper');
  const out = rankQuestionChunks({
    chunks: [classSlice, methodSlice, otherSpan],
    queryVector: [1, 0],
    symbols: { simple: new Set(['run']), qualified: new Set() },
    matchedPaths: new Set(['agent.py']),
    lexicalMatches: new Map(),
    revisionDigest: computeFileDigest('rev'),
    topK: 2,
  });
  assert.equal(out.ranked.length, 2);
  assert.equal(out.ranked[0]?.chunkId, methodSlice.metadata.chunkId);
  assert.equal(out.ranked[0]?.lane, 'exact-symbol-path');
  assert.equal(out.ranked[1]?.chunkId, otherSpan.metadata.chunkId);
});

test('Stage 2 reranking preserves 5-lane order, promotes gold from rank 7, respects topN, and fails closed on drift', async () => {
  const entries = [
    { row: makeSpanRow('exact_target.py', 1, 1, 'def exact_fn(): return 1', [0.1, Math.sqrt(0.99)], 'exact_fn', 'mod.exact_fn'), excerpt: 'def exact_fn(): return 1' },
    ...Array.from({ length: 6 }, (_, i) => {
      const cosine = 0.95 - i * 0.05;
      const text = `# distractor ${i}`;
      return { row: makeSpanRow(`d${i}.py`, 1, 1, text, [cosine, Math.sqrt(1 - cosine * cosine)]), excerpt: text };
    }),
    { row: makeSpanRow('gold_semantic.md', 1, 2, '## Recovery Flow\nActual target documentation.', [0.3, Math.sqrt(0.91)]), excerpt: '## Recovery Flow\nActual target documentation.' },
  ];

  let readCalls = 0;
  const reranker = createControlledQuestionReranker({ id: 'ce-test/1', maxTokens: 1024 }, (_q, cands) =>
    cands.map(c => {
      if (c.text.includes('Actual target documentation')) return 6; // promoted inside semantic lane
      if (c.text.includes('exact_fn')) return -5; // even with low CE logit, exact lane must stay above semantic
      return -2;
    }),
  );

  const { retrieval, identity } = makeHarness(entries, {
    reranker,
    rerankTopN: 8,
    onReadSpan: () => {
      readCalls++;
    },
  });
  const res = await retrieval.rank(
    { schemaVersion: 'question-retrieval/1', identity, generationId: 'gen-rerank', queryText: 'Explain exact_fn recovery documentation', limits: profile.retrieval },
    control(),
  );
  assert.equal(res.status, 'complete');
  assert.equal(readCalls, 8);
  assert.equal(res.ranked[0]?.path, 'exact_target.py');
  assert.equal(res.ranked[0]?.lane, 'exact-simple');
  assert.equal(res.ranked[1]?.path, 'gold_semantic.md');
  assert.equal(res.ranked[1]?.lane, 'semantic');
  assert.ok((res.ranked[1]?.score ?? 0) > 0.99);

  // Tampered span digest during Stage 2 readSpan fails closed as stale/binding-mismatch
  const drifted = makeHarness(entries, { reranker, rerankTopN: 8, tamperExcerptPath: 'gold_semantic.md' });
  const driftRes = await drifted.retrieval.rank(
    { schemaVersion: 'question-retrieval/1', identity: drifted.identity, generationId: 'gen-rerank', queryText: 'Explain exact_fn recovery documentation', limits: profile.retrieval },
    control(),
  );
  assert.equal(driftRes.status, 'stale');
  assert.equal(driftRes.reasonCode, 'binding-mismatch');
});

test('createQuestionInvestigation forwards searchLexical, fusionWeights, and reranker end-to-end without charging toolCalls', async () => {
  const docA = { row: makeSpanRow('a_high_cos.py', 1, 1, 'def a_high(): pass', [0.88, Math.sqrt(1 - 0.88 * 0.88)]), excerpt: 'def a_high(): pass' };
  const docB = { row: makeSpanRow('b_lex_target.py', 1, 1, 'def b_lex(): return 42', [0.7, Math.sqrt(1 - 0.7 * 0.7)]), excerpt: 'def b_lex(): return 42' };
  let lexicalCalls = 0;
  let readCalls = 0;
  const stage1Order: string[] = [];
  const reranker = createControlledQuestionReranker({ id: 'ce-graph/1', maxTokens: 1024 }, (_q, cands) => {
    stage1Order.push(...cands.map(c => c.chunkId));
    return cands.map(c => (c.text.includes('return 42') ? 5 : -1));
  });
  const h = makeHarness([docA, docB], {
    lexical: { status: 'ok', matches: [{ chunkId: docB.row.metadata.chunkId, bm25: -1.0 }] },
    onSearchLexical: () => {
      lexicalCalls++;
    },
    onReadSpan: () => {
      readCalls++;
    },
  });

  const graph = createQuestionInvestigation({
    identity: h.identity,
    snapshot: h.snapshot,
    profile: { ...baseProfile, profile }['profile'],
    budget: h.budget,
    repository: h.repository,
    index: h.index,
    embedding: h.embedding,
    generationId: 'gen-rerank',
    embeddingDigest: h.embeddingDigest,
    fusionWeights: { semantic: 0.7, lexical: 0.3 },
    reranker,
    rerankTopN: 5,
    model: {
      providerId: 'controlled',
      modelId: 'controlled-model',
      counter: { kind: 'controlled', countRequest: serialized => Buffer.byteLength(serialized, 'utf8') },
      transport: {
        kind: 'controlled',
        enforcesOutputTokenCap: true,
        async send(compiled) {
          const parsed = JSON.parse(compiled.serialized) as { evidence: { spans: { evidenceId: string; range: { startLine: number; endLine: number } }[] } };
          const span = parsed.evidence.spans[0];
          assert.ok(span);
          return {
            decision: {
              kind: 'answer' as const,
              claims: [{ claimId: 'c1', kind: 'observation' as const, text: 'Observed target.', evidence: [{ evidenceId: span.evidenceId, range: span.range }] }],
              limitations: [],
            },
            usage: { status: 'complete' as const, inputTokens: compiled.inputTokens, outputTokens: 16 },
          };
        },
      },
    },
  });
  assert.ok(graph.ok);
  const run = await graph.value.run('How does retry backoff work?', control());
  assert.equal(run.result.kind, 'answered');
  assert.equal(lexicalCalls, 1);
  // Under forwarded fusionWeights {0.7, 0.3}, docB (0.7*0.7 + 0.3*0.5 = 0.64) enters Stage 2 ahead of docA (0.7*0.88 = 0.616).
  assert.equal(stage1Order[0], docB.row.metadata.chunkId);
  // 2 Stage 2 rerank reads + 2 source.admit reads + 2 evidenceRegistry reads = 6 readSpan calls
  assert.equal(readCalls, 6);
  assert.equal(run.retrieval?.status, 'complete');
  assert.equal(run.retrieval?.ranked[0]?.path, 'b_lex_target.py');
  // 1 retrieval query + 2 source.admit + 2 evidenceRegistry = 5 toolCalls (0 charged by Stage 2 rerank reads)
  assert.equal(h.budget.snapshot().consumed.toolCalls, 5);
});

test('RRF fusion avoids linear BM25 penalty on strong semantic hits and allows rerankTopN up to 40', async () => {
  assert.equal(validateFusionMode(), 'linear');
  assert.equal(validateFusionMode('rrf'), 'rrf');
  assert.equal(validateFusionMode('unknown' as never), undefined);
  assert.equal(validateRrfK(), 60);
  assert.equal(validateRrfK(0), undefined);
  assert.equal(validateRrfK(1000), 1000);

  const exactHit = makeSpanRow('exact.py', 1, 1, 'def exact_fn(): pass', [0.2, Math.sqrt(1 - 0.04)], 'exact_fn', 'exact_fn');
  const strongSemanticNoLex = makeSpanRow('sem_strong.py', 1, 1, 'def semantic_best(): pass', [0.89, Math.sqrt(1 - 0.89 * 0.89)]);
  const bothStrong = makeSpanRow('sem_both.py', 1, 1, 'def semantic_both(): pass', [0.88, Math.sqrt(1 - 0.88 * 0.88)]);
  const distractors = Array.from({ length: 30 }, (_, i) => {
    const cos = 0.87 - i * 0.002;
    return makeSpanRow(`distractor_${String(i).padStart(2, '0')}.py`, 1, 1, `# d${i}`, [cos, Math.sqrt(1 - cos * cos)]);
  });
  const medSemanticWithLex = makeSpanRow('sem_lex.py', 1, 1, 'def semantic_med(): pass', [0.78, Math.sqrt(1 - 0.78 * 0.78)]);

  // In linear mode (75:25), sem_strong (0.75 * 0.89 = 0.6675) would drop behind sem_lex (0.75 * 0.78 + 0.25 * 0.75 = 0.7725).
  // Under RRF(k=60), sem_strong (semRank=1) stays ahead of low-semantic/moderate-BM25 distractors.
  const lexicalMatches = new Map<string, number>([
    [bothStrong.metadata.chunkId, -5.0], // lexRank 1
    ...distractors.slice(0, 8).map((d, i) => [d.metadata.chunkId, -(4.5 - i * 0.2)] as const),
    [medSemanticWithLex.metadata.chunkId, -2.0], // lexRank 10
  ]);
  const linearRes = rankQuestionChunks({
    chunks: [exactHit, strongSemanticNoLex, bothStrong, ...distractors, medSemanticWithLex],
    queryVector: [1, 0],
    symbols: { simple: new Set(['exact_fn']), qualified: new Set() },
    matchedPaths: new Set(),
    lexicalMatches,
    revisionDigest: computeFileDigest('rev'),
    fusionWeights: { semantic: 0.75, lexical: 0.25 },
    fusionMode: 'linear',
    topK: 40,
  });
  const rrfRes = rankQuestionChunks({
    chunks: [exactHit, strongSemanticNoLex, bothStrong, ...distractors, medSemanticWithLex],
    queryVector: [1, 0],
    symbols: { simple: new Set(['exact_fn']), qualified: new Set() },
    matchedPaths: new Set(),
    lexicalMatches,
    revisionDigest: computeFileDigest('rev'),
    fusionWeights: { semantic: 0.75, lexical: 0.25 },
    fusionMode: 'rrf',
    rrfK: 60,
    topK: 40,
  });
  assert.equal(rrfRes.ranked[0]?.path, 'exact.py');
  assert.equal(rrfRes.ranked[1]?.path, 'sem_both.py');
  assert.ok(linearRes.ranked.findIndex(r => r.path === 'sem_lex.py') < linearRes.ranked.findIndex(r => r.path === 'sem_strong.py'));
  assert.ok(rrfRes.ranked.findIndex(r => r.path === 'sem_strong.py') < rrfRes.ranked.findIndex(r => r.path === 'sem_lex.py'));

  // Verify MAX_RERANK_TOP_N = 40 is accepted and 41 is rejected in createQuestionInvestigation
  const docA = { row: makeSpanRow('a_high.py', 1, 1, 'def a(): pass', [0.9, Math.sqrt(1 - 0.81)]), excerpt: 'def a(): pass' };
  const docB = { row: makeSpanRow('b_lex.py', 1, 1, 'def b(): pass', [0.7, Math.sqrt(1 - 0.49)]), excerpt: 'def b(): pass' };
  const reranker = createControlledQuestionReranker({ id: 'ce-rrf/1', maxTokens: 1024 }, (_q, cands) => cands.map(c => (c.text.includes('def b') ? 4 : -1)));
  const h = makeHarness([docA, docB], { lexical: { status: 'ok', matches: [{ chunkId: docB.row.metadata.chunkId, bm25: -2.0 }] } });
  const baseOpts = {
    identity: h.identity,
    snapshot: h.snapshot,
    profile: { ...baseProfile, profile }['profile'],
    budget: h.budget,
    repository: h.repository,
    index: h.index,
    embedding: h.embedding,
    generationId: 'gen-rerank',
    embeddingDigest: h.embeddingDigest,
    fusionMode: 'rrf' as const,
    rrfK: 60,
    reranker,
    model: {
      providerId: 'controlled',
      modelId: 'controlled-model',
      counter: { kind: 'controlled' as const, countRequest: (s: string) => Buffer.byteLength(s, 'utf8') },
      transport: {
        kind: 'controlled' as const,
        enforcesOutputTokenCap: true as const,
        async send(compiled: { readonly serialized: string; readonly inputTokens: number }) {
          const parsed = JSON.parse(compiled.serialized) as { evidence: { spans: { evidenceId: string; range: { startLine: number; endLine: number } }[] } };
          const span = parsed.evidence.spans[0];
          assert.ok(span);
          return {
            decision: {
              kind: 'answer' as const,
              claims: [{ claimId: 'c1', kind: 'observation' as const, text: 'Observed.', evidence: [{ evidenceId: span.evidenceId, range: span.range }] }],
              limitations: [],
            },
            usage: { status: 'complete' as const, inputTokens: compiled.inputTokens, outputTokens: 8 },
          };
        },
      },
    },
  };
  assert.equal(createQuestionInvestigation({ ...baseOpts, rerankTopN: 41 }).ok, false);
  const ok40 = createQuestionInvestigation({ ...baseOpts, rerankTopN: 40 });
  assert.ok(ok40.ok);
  const run = await ok40.value.run('How does retry backoff work?', control());
  assert.equal(run.result.kind, 'answered');
  assert.equal(run.retrieval?.status, 'complete');
  assert.equal(run.retrieval?.ranked[0]?.path, 'b_lex.py');
});

test('validateRerankPolicy, exact-lane Stage 1+2 blending, and soft per-file diversity preserve contract invariants', async () => {
  assert.equal(DEFAULT_LOCAL_EMBEDDING_VARIANT, 'multilingual-e5-small');
  assert.equal(DEFAULT_LOCAL_RERANKER_VARIANT, 'jina-reranker-v2-base-multilingual');
  assert.equal(DEFAULT_LOCAL_RERANKER_ONNX_PATH, 'onnx/model_quantized.onnx');
  assert.equal(DEFAULT_FUSION_MODE, 'linear');
  assert.deepEqual(DEFAULT_FUSION_WEIGHTS, { semantic: 0.75, lexical: 0.25 });
  assert.equal(DEFAULT_RERANK_TOP_N, 15);
  assert.equal(DEFAULT_EXACT_LANE_ALPHA, 0.5);
  assert.equal(DEFAULT_FILE_DIVERSITY_CAP, 2);
  assert.equal(DEFAULT_FILE_DIVERSITY_PENALTY, 0.65);
  assert.deepEqual(DEFAULT_RERANK_POLICY, { exactLaneAlpha: 0.5, fileDiversityCap: 2, fileDiversityPenalty: 0.65 });
  assert.deepEqual(validateRerankPolicy(), { exactLaneAlpha: 0.5, fileDiversityCap: 2, fileDiversityPenalty: 0.65 });
  assert.deepEqual(validateRerankPolicy({}), { exactLaneAlpha: 0.5, fileDiversityCap: 2, fileDiversityPenalty: 0.65 });
  assert.deepEqual(validateRerankPolicy({ exactLaneAlpha: 0.8 }), { exactLaneAlpha: 0.8, fileDiversityCap: 2, fileDiversityPenalty: 0.65 });
  assert.deepEqual(validateRerankPolicy({ fileDiversityCap: 3 }), { exactLaneAlpha: 0.5, fileDiversityCap: 3, fileDiversityPenalty: 0.65 });
  assert.deepEqual(validateRerankPolicy({ fileDiversityPenalty: 0.5 }), { exactLaneAlpha: 0.5, fileDiversityCap: 2, fileDiversityPenalty: 0.5 });
  assert.deepEqual(validateRerankPolicy({ exactLaneAlpha: 1 }), { exactLaneAlpha: 1, fileDiversityCap: 2, fileDiversityPenalty: 0.65 });
  assert.deepEqual(validateRerankPolicy({ fileDiversityPenalty: 1 }), { exactLaneAlpha: 0.5, fileDiversityCap: 2, fileDiversityPenalty: 1 });
  assert.deepEqual(validateRerankPolicy({ fileDiversityCap: null }), { exactLaneAlpha: 0.5, fileDiversityPenalty: 1 });
  assert.deepEqual(validateRerankPolicy({ fileDiversityCap: null, fileDiversityPenalty: 1 }), { exactLaneAlpha: 0.5, fileDiversityPenalty: 1 });
  assert.deepEqual(validateRerankPolicy({ exactLaneAlpha: 1, fileDiversityPenalty: 1 }), { exactLaneAlpha: 1, fileDiversityCap: 2, fileDiversityPenalty: 1 });
  assert.deepEqual(validateRerankPolicy({ exactLaneAlpha: 0.5, fileDiversityCap: 2, fileDiversityPenalty: 0.65 }), {
    exactLaneAlpha: 0.5,
    fileDiversityCap: 2,
    fileDiversityPenalty: 0.65,
  });
  assert.equal(validateRerankPolicy([] as never), undefined);
  assert.equal(validateRerankPolicy({ exactLaneAplha: 0.5 } as never), undefined);
  assert.equal(validateRerankPolicy({ exactLaneAlpha: -0.1 }), undefined);
  assert.equal(validateRerankPolicy({ exactLaneAlpha: 1.1 }), undefined);
  assert.equal(validateRerankPolicy({ exactLaneAlpha: Number.NaN }), undefined);
  assert.equal(validateRerankPolicy({ exactLaneAlpha: null as never }), undefined);
  assert.equal(validateRerankPolicy({ fileDiversityCap: 0 }), undefined);
  assert.equal(validateRerankPolicy({ fileDiversityCap: 6 }), undefined);
  assert.equal(validateRerankPolicy({ fileDiversityCap: 1.5 }), undefined);
  assert.equal(validateRerankPolicy({ fileDiversityCap: 2, fileDiversityPenalty: 0 }), undefined);
  assert.equal(validateRerankPolicy({ fileDiversityCap: 2, fileDiversityPenalty: 1.1 }), undefined);
  assert.equal(validateRerankPolicy({ fileDiversityPenalty: null as never }), undefined);
  assert.equal(validateRerankPolicy({ fileDiversityCap: null, fileDiversityPenalty: 0.5 }), undefined);

  // Build 4 exact-path chunks in hybrid_agent.py (exact_hi has high Stage 1 cosine=0.9, low CE;
  // c1..c3 flood exact-path when exactLaneAlpha=1), 1 exact-simple chunk, and 2 semantic chunks.
  const docs = [
    { row: makeSpanRow('hybrid_agent.py', 1, 1, 'def exact_hi(): pass', [0.9, Math.sqrt(1 - 0.81)]), excerpt: 'def exact_hi(): pass' },
    { row: makeSpanRow('hybrid_agent.py', 10, 10, 'def flood_1(): pass', [0.5, Math.sqrt(1 - 0.25)]), excerpt: 'def flood_1(): pass' },
    { row: makeSpanRow('hybrid_agent.py', 20, 20, 'def flood_2(): pass', [0.4, Math.sqrt(1 - 0.16)]), excerpt: 'def flood_2(): pass' },
    { row: makeSpanRow('hybrid_agent.py', 30, 30, 'def flood_3(): pass', [0.3, Math.sqrt(1 - 0.09)]), excerpt: 'def flood_3(): pass' },
    { row: makeSpanRow('harness.py', 1, 1, 'def target_sym(): pass', [0.8, 0.6], 'target_sym', 'target_sym'), excerpt: 'def target_sym(): pass' },
    { row: makeSpanRow('sem_hi.py', 1, 1, 'def sem_hi(): pass', [0.95, Math.sqrt(1 - 0.9025)]), excerpt: 'def sem_hi(): pass' },
    { row: makeSpanRow('sem_low.py', 1, 1, 'def sem_low(): pass', [0.2, Math.sqrt(1 - 0.04)]), excerpt: 'def sem_low(): pass' },
  ];
  const ceRaw: Record<string, number> = {
    'def exact_hi': 0.2,
    'def flood_1': 0.8,
    'def flood_2': 0.78,
    'def flood_3': 0.76,
    'def target_sym': 0.75,
    'def sem_hi': 0.6,
    'def sem_low': -0.4,
  };
  const reranker = createControlledQuestionReranker({ id: 'ce-p3/1', maxTokens: 1024 }, (_q, cands) =>
    cands.map(c => {
      const hit = Object.entries(ceRaw).find(([k]) => c.text.includes(k));
      assert.ok(hit);
      return hit[1];
    }),
  );

  // Check negative score diversity damping doesn't increase score: negative scores in file A stay <= previous and contract-valid.
  const h = makeHarness(docs, {});
  assert.throws(
    () =>
      createQuestionRetrieval({
        identity: h.identity,
        snapshot: h.snapshot,
        generationId: 'gen-rerank',
        embeddingDigest: h.embeddingDigest,
        limits: profile.retrieval,
        repositoryLimits: profile.repository,
        index: h.index,
        embedding: h.embedding,
        budget: h.budget,
        repository: h.repository,
        reranker,
        rerankPolicy: { fileDiversityCap: null, fileDiversityPenalty: 0.5 },
      }),
    /Invalid retrieval configuration/,
  );

  const retrieval = createQuestionRetrieval({
    identity: h.identity,
    snapshot: h.snapshot,
    generationId: 'gen-rerank',
    embeddingDigest: h.embeddingDigest,
    limits: profile.retrieval,
    repositoryLimits: profile.repository,
    index: h.index,
    embedding: h.embedding,
    budget: h.budget,
    repository: h.repository,
    reranker,
    rerankTopN: 10,
    rerankPolicy: { exactLaneAlpha: 0.5, fileDiversityCap: 2, fileDiversityPenalty: 0.5 },
  });
  const res = await retrieval.rank(
    { schemaVersion: 'question-retrieval/1', identity: h.identity, generationId: 'gen-rerank', queryText: 'target_sym in hybrid_agent.py', limits: profile.retrieval },
    control(),
  );
  assert.equal(res.status, 'complete');
  assert.equal(validateQuestionRetrievalResult(res).ok, true);

  // exact-simple stays top-1 (blended = 0.5 * sigmoid(0.75) + 0.5 * 0.8), untouched by hybrid_agent.py diversity
  assert.equal(res.ranked[0]?.path, 'harness.py');
  assert.equal(res.ranked[0]?.lane, 'exact-simple');
  assert.ok(Math.abs((res.ranked[0]?.score ?? 0) - (0.5 * sigmoidScore(0.75) + 0.5 * 0.8)) < 1e-6);

  assert.deepEqual(
    res.ranked.map(r => `${r.path}:${r.startLine}`),
    ['harness.py:1', 'hybrid_agent.py:1', 'hybrid_agent.py:10', 'hybrid_agent.py:20', 'hybrid_agent.py:30'],
  );
  // Third & fourth hybrid_agent.py occurrences are strictly damped by 0.5 and 0.25 relative to their blended scores:
  const blendFlood2 = 0.5 * sigmoidScore(0.78) + 0.5 * 0.4;
  const blendFlood3 = 0.5 * sigmoidScore(0.76) + 0.5 * 0.3;
  assert.ok(Math.abs((res.ranked[3]?.score ?? 0) - blendFlood2 * 0.5) < 1e-6);
  assert.ok(Math.abs((res.ranked[4]?.score ?? 0) - blendFlood3 * 0.25) < 1e-6);

  // Verify semantic lane leaves CE pure & cross-file diversity pulls another file above 3rd same-file semantic hit:
  const semDocs = [
    { row: makeSpanRow('same.py', 1, 1, 'def s1(): pass', [0.95, Math.sqrt(1 - 0.9025)]), excerpt: 'def s1(): pass' },
    { row: makeSpanRow('same.py', 10, 10, 'def s2(): pass', [0.9, Math.sqrt(1 - 0.81)]), excerpt: 'def s2(): pass' },
    { row: makeSpanRow('same.py', 20, 20, 'def s3(): pass', [0.85, Math.sqrt(1 - 0.7225)]), excerpt: 'def s3(): pass' },
    { row: makeSpanRow('other.py', 1, 1, 'def o1(): pass', [0.8, 0.6]), excerpt: 'def o1(): pass' },
    { row: makeSpanRow('other2.py', 1, 1, 'def o2(): pass', [0.75, Math.sqrt(1 - 0.5625)]), excerpt: 'def o2(): pass' },
    { row: makeSpanRow('neg.py', 1, 1, 'def n1(): pass', [0.6, 0.8]), excerpt: 'def n1(): pass' },
  ];
  const semReranker = createControlledQuestionReranker({ id: 'ce-sem/1', maxTokens: 1024 }, (_q, cands) =>
    cands.map(c => (c.text.includes('s1') ? 3 : c.text.includes('s2') ? 2.5 : c.text.includes('s3') ? 2 : c.text.includes('o1') ? 1.5 : c.text.includes('o2') ? 1.2 : -1)),
  );
  const hSem = makeHarness(semDocs, {});
  const inv = createQuestionInvestigation({
    identity: hSem.identity,
    snapshot: hSem.snapshot,
    profile: { ...baseProfile, profile }['profile'],
    budget: hSem.budget,
    repository: hSem.repository,
    index: hSem.index,
    embedding: hSem.embedding,
    generationId: 'gen-rerank',
    embeddingDigest: hSem.embeddingDigest,
    reranker: semReranker,
    rerankTopN: 10,
    rerankPolicy: { exactLaneAlpha: 0.5, fileDiversityCap: 2, fileDiversityPenalty: 0.5 },
    model: {
      providerId: 'controlled',
      modelId: 'controlled-model',
      counter: { kind: 'controlled', countRequest: s => Buffer.byteLength(s, 'utf8') },
      transport: {
        kind: 'controlled',
        enforcesOutputTokenCap: true,
        async send(compiled) {
          const parsed = JSON.parse(compiled.serialized) as { evidence: { spans: { evidenceId: string; range: { startLine: number; endLine: number } }[] } };
          const span = parsed.evidence.spans[0];
          assert.ok(span);
          return {
            decision: {
              kind: 'answer' as const,
              claims: [{ claimId: 'c1', kind: 'observation' as const, text: 'Observed.', evidence: [{ evidenceId: span.evidenceId, range: span.range }] }],
              limitations: [],
            },
            usage: { status: 'complete' as const, inputTokens: compiled.inputTokens, outputTokens: 8 },
          };
        },
      },
    },
  });
  assert.ok(inv.ok);
  const semRun = await inv.value.run('How does retry work?', control());
  assert.equal(semRun.retrieval?.status, 'complete');
  assert.equal(validateQuestionRetrievalResult(semRun.retrieval).ok, true);
  // same.py:1 & same.py:10 keep exact pure CE scores; same.py:20 (sig(2)=0.8808 * 0.5 = 0.4404) drops below other.py (sig(1.5)=0.8176) & other2.py (sig(1.2)=0.7685)!
  assert.ok(Math.abs((semRun.retrieval?.ranked[0]?.score ?? 0) - sigmoidScore(3)) < 1e-6);
  assert.deepEqual(
    semRun.retrieval?.ranked.map(r => `${r.path}:${r.startLine}`),
    ['same.py:1', 'same.py:10', 'other.py:1', 'other2.py:1', 'same.py:20'],
  );
  // Invalid rerankPolicy cleanly rejected in graph creation
  assert.equal(
    createQuestionInvestigation({
      ...hSem,
      identity: hSem.identity,
      snapshot: hSem.snapshot,
      profile: { ...baseProfile, profile }['profile'],
      budget: hSem.budget,
      repository: hSem.repository,
      index: hSem.index,
      embedding: hSem.embedding,
      generationId: 'gen-rerank',
      embeddingDigest: hSem.embeddingDigest,
      reranker: semReranker,
      rerankPolicy: { exactLaneAlpha: 2 },
      model: {
        providerId: 'controlled',
        modelId: 'm',
        counter: { kind: 'controlled', countRequest: () => 1 },
        transport: {
          kind: 'controlled',
          enforcesOutputTokenCap: true,
          async send() {
            throw new Error('unused');
          },
        },
      },
    }).ok,
    false,
  );
});

test('omitting rerankPolicy applies locked Mục 5 defaults (0.5 / cap 2 / penalty 0.65) while explicit opt-out disables them', async () => {
  const docs = [
    { row: makeSpanRow('hybrid_agent.py', 1, 1, 'def run_step(): pass', [0.9, Math.sqrt(1 - 0.81)]), excerpt: 'def run_step(): pass' },
    { row: makeSpanRow('same.py', 1, 1, 'def s1(): pass', [0.95, Math.sqrt(1 - 0.9025)]), excerpt: 'def s1(): pass' },
    { row: makeSpanRow('same.py', 10, 10, 'def s2(): pass', [0.9, Math.sqrt(1 - 0.81)]), excerpt: 'def s2(): pass' },
    { row: makeSpanRow('same.py', 20, 20, 'def s3(): pass', [0.85, Math.sqrt(1 - 0.7225)]), excerpt: 'def s3(): pass' },
    { row: makeSpanRow('other.py', 1, 1, 'def o1(): pass', [0.8, 0.6]), excerpt: 'def o1(): pass' },
  ];
  const logits: Record<string, number> = {
    'def run_step': 0.2,
    'def s1': 3.0,
    'def s2': 2.5,
    'def s3': 2.0, // sigmoid(2.0) = 0.8808; with 0.65 penalty => 0.5725 < sigmoid(1.5) = 0.8176
    'def o1': 1.5,
  };
  const reranker = createControlledQuestionReranker({ id: 'ce-m5/1', maxTokens: 1024 }, (_q, cands) =>
    cands.map(c => {
      const hit = Object.entries(logits).find(([k]) => c.text.includes(k));
      assert.ok(hit);
      return hit[1];
    }),
  );

  const defaultHarness = makeHarness(docs, { reranker, rerankTopN: 10 });
  const defaultRes = await defaultHarness.retrieval.rank(
    { schemaVersion: 'question-retrieval/1', identity: defaultHarness.identity, generationId: 'gen-rerank', queryText: 'Check hybrid_agent.py retry flow', limits: profile.retrieval },
    control(),
  );
  assert.equal(defaultRes.status, 'complete');
  assert.equal(validateQuestionRetrievalResult(defaultRes).ok, true);
  assert.ok(Math.abs((defaultRes.ranked[0]?.score ?? 0) - (0.5 * sigmoidScore(0.2) + 0.5 * 0.9)) < 1e-6);
  assert.deepEqual(
    defaultRes.ranked.map(r => `${r.path}:${r.startLine}`),
    ['hybrid_agent.py:1', 'same.py:1', 'same.py:10', 'other.py:1', 'same.py:20'],
  );
  assert.ok(Math.abs((defaultRes.ranked[4]?.score ?? 0) - sigmoidScore(2.0) * 0.65) < 1e-6);

  const optOutHarness = makeHarness(docs, { reranker, rerankTopN: 10 });
  const optOutRetrieval = createQuestionRetrieval({
    identity: optOutHarness.identity,
    snapshot: optOutHarness.snapshot,
    generationId: 'gen-rerank',
    embeddingDigest: optOutHarness.embeddingDigest,
    limits: profile.retrieval,
    repositoryLimits: profile.repository,
    index: optOutHarness.index,
    embedding: optOutHarness.embedding,
    budget: optOutHarness.budget,
    repository: optOutHarness.repository,
    reranker,
    rerankTopN: 10,
    rerankPolicy: { exactLaneAlpha: 1, fileDiversityPenalty: 1 },
  });
  const optOutRes = await optOutRetrieval.rank(
    { schemaVersion: 'question-retrieval/1', identity: optOutHarness.identity, generationId: 'gen-rerank', queryText: 'Check hybrid_agent.py retry flow', limits: profile.retrieval },
    control(),
  );
  assert.equal(optOutRes.status, 'complete');
  assert.ok(Math.abs((optOutRes.ranked[0]?.score ?? 0) - sigmoidScore(0.2)) < 1e-6);
  assert.deepEqual(
    optOutRes.ranked.map(r => `${r.path}:${r.startLine}`),
    ['hybrid_agent.py:1', 'same.py:1', 'same.py:10', 'same.py:20', 'other.py:1'],
  );

  // Partial overrides preserve untouched Mục 5 defaults end-to-end
  const partialAlphaHarness = makeHarness(docs, { reranker, rerankTopN: 10 });
  const partialAlphaRetrieval = createQuestionRetrieval({
    identity: partialAlphaHarness.identity,
    snapshot: partialAlphaHarness.snapshot,
    generationId: 'gen-rerank',
    embeddingDigest: partialAlphaHarness.embeddingDigest,
    limits: profile.retrieval,
    repositoryLimits: profile.repository,
    index: partialAlphaHarness.index,
    embedding: partialAlphaHarness.embedding,
    budget: partialAlphaHarness.budget,
    repository: partialAlphaHarness.repository,
    reranker,
    rerankTopN: 10,
    rerankPolicy: { exactLaneAlpha: 0.8 },
  });
  const partialAlphaRes = await partialAlphaRetrieval.rank(
    { schemaVersion: 'question-retrieval/1', identity: partialAlphaHarness.identity, generationId: 'gen-rerank', queryText: 'Check hybrid_agent.py retry flow', limits: profile.retrieval },
    control(),
  );
  assert.equal(partialAlphaRes.status, 'complete');
  assert.ok(Math.abs((partialAlphaRes.ranked[0]?.score ?? 0) - (0.8 * sigmoidScore(0.2) + 0.2 * 0.9)) < 1e-6);
  assert.deepEqual(
    partialAlphaRes.ranked.map(r => `${r.path}:${r.startLine}`),
    ['hybrid_agent.py:1', 'same.py:1', 'same.py:10', 'other.py:1', 'same.py:20'],
  );

  const partialCapNullHarness = makeHarness(docs, { reranker, rerankTopN: 10 });
  const partialCapNullRetrieval = createQuestionRetrieval({
    identity: partialCapNullHarness.identity,
    snapshot: partialCapNullHarness.snapshot,
    generationId: 'gen-rerank',
    embeddingDigest: partialCapNullHarness.embeddingDigest,
    limits: profile.retrieval,
    repositoryLimits: profile.repository,
    index: partialCapNullHarness.index,
    embedding: partialCapNullHarness.embedding,
    budget: partialCapNullHarness.budget,
    repository: partialCapNullHarness.repository,
    reranker,
    rerankTopN: 10,
    rerankPolicy: { fileDiversityCap: null },
  });
  const partialCapNullRes = await partialCapNullRetrieval.rank(
    { schemaVersion: 'question-retrieval/1', identity: partialCapNullHarness.identity, generationId: 'gen-rerank', queryText: 'Check hybrid_agent.py retry flow', limits: profile.retrieval },
    control(),
  );
  assert.equal(partialCapNullRes.status, 'complete');
  assert.ok(Math.abs((partialCapNullRes.ranked[0]?.score ?? 0) - (0.5 * sigmoidScore(0.2) + 0.5 * 0.9)) < 1e-6);
  assert.deepEqual(
    partialCapNullRes.ranked.map(r => `${r.path}:${r.startLine}`),
    ['hybrid_agent.py:1', 'same.py:1', 'same.py:10', 'same.py:20', 'other.py:1'],
  );
});

test('Stage 2 excludes over-limit spans, enforces control.work, checks deadlineEpochMs, validates score arrays, and supports release', async () => {
  const longText = Array.from({ length: 12 }, (_, i) => `line_${i} = ${i}`).join('\n');
  const shortText = 'def short_ok(): return 1';
  const overLimit = { row: makeSpanRow('oversized.py', 1, 12, longText, [0.95, Math.sqrt(1 - 0.9025)]), excerpt: longText };
  const validDoc = { row: makeSpanRow('valid_short.py', 1, 1, shortText, [0.8, 0.6]), excerpt: shortText };

  let released = false;
  let scoredIds: string[] = [];
  const reranker = createControlledQuestionReranker(
    { id: 'ce-guard/1', maxTokens: 1024 },
    (_q, cands) => {
      scoredIds = cands.map(c => c.chunkId);
      return cands.map(() => 2);
    },
    () => {
      released = true;
    },
  );
  await reranker.release?.();
  assert.equal(released, true);

  // Tight repositoryLimits.maxSpanLines (5 < 12) excludes oversized.py instead of marking query stale
  const hPartial = makeHarness([overLimit, validDoc]);
  const tightLimits = { ...profile.repository, maxSpanLines: 5 };
  const partialRetrieval = createQuestionRetrieval({
    identity: hPartial.identity,
    snapshot: hPartial.snapshot,
    generationId: 'gen-rerank',
    embeddingDigest: hPartial.embeddingDigest,
    limits: profile.retrieval,
    repositoryLimits: tightLimits,
    index: hPartial.index,
    embedding: hPartial.embedding,
    budget: hPartial.budget,
    repository: hPartial.repository,
    reranker,
    rerankTopN: 10,
  });
  const partialRes = await partialRetrieval.rank(
    { schemaVersion: 'question-retrieval/1', identity: hPartial.identity, generationId: 'gen-rerank', queryText: 'short_ok helper', limits: profile.retrieval },
    control(),
  );
  assert.equal(partialRes.status, 'complete');
  assert.deepEqual(scoredIds, [validDoc.row.metadata.chunkId]);

  // If all candidates exceed maxSpanLines, Stage 1 top-5 is returned without calling reranker
  scoredIds = [];
  const hAllOver = makeHarness([overLimit]);
  const allOverRetrieval = createQuestionRetrieval({
    identity: hAllOver.identity,
    snapshot: hAllOver.snapshot,
    generationId: 'gen-rerank',
    embeddingDigest: hAllOver.embeddingDigest,
    limits: profile.retrieval,
    repositoryLimits: tightLimits,
    index: hAllOver.index,
    embedding: hAllOver.embedding,
    budget: hAllOver.budget,
    repository: hAllOver.repository,
    reranker,
    rerankTopN: 10,
  });
  const allOverRes = await allOverRetrieval.rank(
    { schemaVersion: 'question-retrieval/1', identity: hAllOver.identity, generationId: 'gen-rerank', queryText: 'line_0 logic', limits: profile.retrieval },
    control(),
  );
  assert.equal(allOverRes.status, 'complete');
  assert.deepEqual(scoredIds, []);
  assert.equal(allOverRes.ranked[0]?.path, 'oversized.py');

  // Exhausted control.work stops Stage 2 reads cleanly with zero toolCalls charge
  const hWork = makeHarness([validDoc], { reranker, rerankTopN: 5 });
  const exhaustedWorkRes = await hWork.retrieval.rank(
    { schemaVersion: 'question-retrieval/1', identity: hWork.identity, generationId: 'gen-rerank', queryText: 'short ok', limits: profile.retrieval },
    {
      signal: new AbortController().signal,
      deadlineEpochMs: Date.now() + 10_000,
      work: {
        remaining: key => (key === 'scannedFiles' ? 0 : 10_000),
        charge: () => true,
      },
    },
  );
  assert.equal(exhaustedWorkRes.status, 'exhausted');
  assert.equal(exhaustedWorkRes.reasonCode, 'scan-limit');
  assert.equal(hWork.budget.snapshot().consumed.toolCalls, 0);

  // Deadline value propagation refuses expired deadlines before dispatching scorer
  let scorerInvoked = false;
  const deadlinePort = createControlledQuestionReranker({ id: 'ce-dl/1', maxTokens: 512 }, () => {
    scorerInvoked = true;
    return [1];
  });
  const dlRes = await deadlinePort.score('query', [{ chunkId: 'c1', text: 'txt' }], undefined, Date.now() - 10);
  assert.equal(dlRes.status, 'cancelled');
  assert.equal(scorerInvoked, false);

  // Non-array scored.scores fails closed as invalid-request inside Stage 2 reranking
  const badScoresPort = {
    profile: { id: 'bad-shape/1', maxTokens: 512 },
    async score() {
      return { status: 'ok' as const, scores: null as unknown as readonly number[] };
    },
  };
  const hBadShape = makeHarness([validDoc], { reranker: badScoresPort as ReturnType<typeof createControlledQuestionReranker>, rerankTopN: 5 });
  const badShapeRes = await hBadShape.retrieval.rank(
    { schemaVersion: 'question-retrieval/1', identity: hBadShape.identity, generationId: 'gen-rerank', queryText: 'short ok', limits: profile.retrieval },
    control(),
  );
  assert.equal(badShapeRes.status, 'invalid');
  assert.equal(badShapeRes.reasonCode, 'invalid-request');
});
