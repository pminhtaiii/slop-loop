import assert from 'node:assert/strict';
import test from 'node:test';
import { createQuestionModelPort } from '../../../src/questions/model.ts';
import type { QuestionCompiledRequestV1, QuestionModelTransportV1, QuestionRequestTokenCounterV1 } from '../../../src/questions/model.ts';
import type { QuestionRuntimeBudgetV1 } from '../../../src/contracts/questions/contracts.ts';
import { createQuestionBudgetLedger } from '../../../src/questions/budget.ts';
import type { QuestionBudgetLedger, QuestionBudgetReservation } from '../../../src/questions/budget.ts';
import { QUESTION_CONTRACT_VERSIONS } from '../../../src/contracts/questions/contracts.ts';
import {
  validateQuestionBudgetProfile,
  validateAdmittedSpan,
  validateDirectoryPage,
  validateQuestionResult,
  validateSearchPage,
  validateSourceSnapshot,
  validateSpanResult,
  validateQuestionDecision,
  validateQuestionAbsenceReceipt,
  validateQuestionIdentity,
  validateQuestionIndexGeneration,
  validateQuestionIndexedChunk,
  validateQuestionIndexedFile,
  validateQuestionModelResponse,
  validateQuestionRetrievalRequest,
  validateQuestionRetrievalResult,
  validateQuestionUsage,
} from '../../../src/contracts/questions/validation.ts';

const identity = {
  sessionId: 'session-001',
  taskId: 'task-001',
  runId: 'run-001',
  questionId: 'question-001',
  binding: {
    repositoryId: 'repo-001',
    workspaceId: 'workspace-001',
    revisionDigest: 'sha256:0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef',
    policyDigest: 'sha256:abcdef0123456789abcdef0123456789abcdef0123456789abcdef0123456789',
  },
  configDigest: 'sha256:1111111111111111111111111111111111111111111111111111111111111111',
};

const budgetProfile = {
  schemaVersion: 'question-budget/1',
  runtime: {
    maxToolCalls: 32,
    maxModelCalls: 20,
    maxScannedFiles: 500,
    maxScannedBytes: 2_000_000,
    maxReturnedBytes: 500_000,
    maxInputTokensPerCall: 20_000,
    maxOutputTokensPerCall: 2_048,
    maxBillableTokensTask: 100_000,
    maxCostMicrosTask: 2_000_000,
    maxElapsedMsTask: 120_000,
    maxClarificationRounds: 3,
    maxConversationBytes: 16_000,
    maxFinalBytes: 16_000,
  },
  repository: {
    maxFileBytes: 1_000_000,
    maxSpanBytes: 32_768,
    maxSpanLines: 200,
    maxPageEntries: 100,
    maxSearchHits: 100,
    maxQueryBytes: 2_048,
    maxPathBytes: 1_024,
  },
  retrieval: {
    maxFiles: 2_000,
    maxChunks: 20_000,
    maxVectorDimensions: 384,
    maxBatchSize: 32,
    maxConcurrentIndexWriters: 1,
    maxConcurrentRetrievalWorkers: 1,
    maxIndexDiskBytes: 536_870_912,
    maxSqliteCacheBytes: 33_554_432,
    maxWorkerMemoryBytes: 1_073_741_824,
    maxExactScanVectors: 20_000,
    maxIndexDeadlineMs: 120_000,
    maxRetrievalDeadlineMs: 10_000,
  },
};

test('question contract versions identify runtime and retrieval schemas', () => {
  assert.deepEqual(QUESTION_CONTRACT_VERSIONS, {
    question: 'repository-question/1',
    repository: 'question-repository/1',
    retrieval: 'question-retrieval/1',
    budget: 'question-budget/1',
  });
});

test('question identity validation accepts safe IDs and copies/freezes its binding', () => {
  const result = validateQuestionIdentity(identity);

  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.deepEqual(result.value, identity);
  assert.notEqual(result.value, identity);
  assert.notEqual(result.value.binding, identity.binding);
  assert.equal(Object.isFrozen(result.value), true);
  assert.equal(Object.isFrozen(result.value.binding), true);
});

test('question identity validation rejects malformed IDs and noncanonical digests', () => {
  const malformedId = validateQuestionIdentity({ ...identity, taskId: '' });
  const malformedDigest = validateQuestionIdentity({
    ...identity,
    binding: { ...identity.binding, revisionDigest: 'not-a-sha256-digest' },
  });

  assert.equal(malformedId.ok, false);
  assert.equal(malformedDigest.ok, false);
});

test('question budget profile requires finite positive limits for runtime, repository, and retrieval', () => {
  const result = validateQuestionBudgetProfile(budgetProfile);

  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.deepEqual(result.value, budgetProfile);
  assert.notEqual(result.value, budgetProfile);
  assert.notEqual(result.value.retrieval, budgetProfile.retrieval);
  assert.equal(Object.isFrozen(result.value), true);
  assert.equal(Object.isFrozen(result.value.runtime), true);
  assert.equal(Object.isFrozen(result.value.repository), true);
  assert.equal(Object.isFrozen(result.value.retrieval), true);
});

test('question budget profile rejects zero, fractional, infinite, and missing retrieval limits', () => {
  const zero = validateQuestionBudgetProfile({
    ...budgetProfile,
    runtime: { ...budgetProfile.runtime, maxToolCalls: 0 },
  });
  const fractional = validateQuestionBudgetProfile({
    ...budgetProfile,
    repository: { ...budgetProfile.repository, maxSpanLines: 1.5 },
  });
  const infinite = validateQuestionBudgetProfile({
    ...budgetProfile,
    retrieval: { ...budgetProfile.retrieval, maxWorkerMemoryBytes: Number.POSITIVE_INFINITY },
  });
  const missingRetrievalLimit = validateQuestionBudgetProfile({
    ...budgetProfile,
    retrieval: Object.fromEntries(Object.entries(budgetProfile.retrieval).filter(([key]) => key !== 'maxFiles')),
  });

  assert.equal(zero.ok, false);
  assert.equal(fractional.ok, false);
  assert.equal(infinite.ok, false);
  assert.equal(missingRetrievalLimit.ok, false);
});
const validAnswer = {
  kind: 'answer',
  claims: [
    {
      claimId: 'claim-001',
      text: 'The handler checks the request before dispatch.',
      kind: 'observation',
      evidence: [{ evidenceId: 'evidence-001', range: { startLine: 12, endLine: 17 } }],
    },
  ],
  limitations: ['Only the inspected route is covered.'],
};

test('question decision validation accepts each bounded tool and terminal decision', () => {
  const decisions = [
    { kind: 'list', path: '.' },
    { kind: 'search', query: 'dispatch', pathPrefix: 'src', cursor: 'opaque/cursor+=' },
    { kind: 'read', path: 'src/handler.py', startLine: 12, endLine: 17 },
    validAnswer,
    {
      kind: 'clarify',
      question: 'Which recovery path do you mean?',
      explanation: 'Two paths use the same term.',
      unresolvedReferents: ['database recovery', 'request recovery'],
    },
    { kind: 'insufficient', explanation: 'The available source does not establish this.' },
  ];

  for (const decision of decisions) assert.equal(validateQuestionDecision(decision).ok, true);
});

test('question decision validation rejects malformed ranges, unsafe paths, and uncited answer claims', () => {
  const reversedRange = validateQuestionDecision({
    kind: 'read',
    path: 'src/handler.py',
    startLine: 17,
    endLine: 12,
  });
  const unsafePath = validateQuestionDecision({ kind: 'list', path: '../secrets' });
  const uncitedClaim = validateQuestionDecision({
    kind: 'answer',
    claims: [{ claimId: 'claim-001', text: 'Unsupported.', kind: 'observation', evidence: [] }],
    limitations: [],
  });
  const unknownDecision = validateQuestionDecision({ kind: 'execute', command: 'pytest' });

  assert.equal(reversedRange.ok, false);
  assert.equal(unsafePath.ok, false);
  assert.equal(uncitedClaim.ok, false);
  assert.equal(unknownDecision.ok, false);
});

test('question usage accepts complete, missing, and unknown accounting states', () => {
  assert.equal(validateQuestionUsage({ status: 'complete', inputTokens: 12, outputTokens: 4 }).ok, true);
  assert.equal(validateQuestionUsage({ status: 'missing' }).ok, true);
  assert.equal(validateQuestionUsage({ status: 'unknown', reasonCode: 'timeout' }).ok, true);
});

test('question usage rejects malformed counters and response validation rejects malformed decisions', () => {
  const badCounters = [
    { status: 'complete', inputTokens: -1, outputTokens: 4 },
    { status: 'complete', inputTokens: 1.5, outputTokens: 4 },
    { status: 'complete', inputTokens: Number.MAX_SAFE_INTEGER, outputTokens: 1 },
    { status: 'complete', inputTokens: 1, outputTokens: Number.POSITIVE_INFINITY },
    { status: 'complete', inputTokens: 1, outputTokens: 2, raw: 'untrusted provider payload' },
  ];
  for (const usage of badCounters) assert.equal(validateQuestionUsage(usage).ok, false);

  const goodResponse = validateQuestionModelResponse({
    decision: validAnswer,
    usage: { status: 'complete', inputTokens: 12, outputTokens: 4 },
  });
  const badResponse = validateQuestionModelResponse({
    decision: { kind: 'read', path: 'src/handler.py', startLine: 0, endLine: 12 },
    usage: { status: 'complete', inputTokens: 12, outputTokens: 4 },
  });

  assert.equal(goodResponse.ok, true);
  assert.equal(badResponse.ok, false);
});

const indexedChunk = {
  schemaVersion: 'question-retrieval/1',
  chunkId: 'chunk-001',
  path: 'src/handlers.py',
  fileType: 'python-source',
  kind: 'definition',
  symbolName: 'handle',
  qualifiedSymbolName: 'handlers.handle',
  startLine: 10,
  endLine: 20,
  originalByteDigest: 'sha256:0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef',
  excerptDigest: 'sha256:abcdef0123456789abcdef0123456789abcdef0123456789abcdef0123456789',
  normalizedByteLength: 512,
  vectorId: 'vector-001',
  definition: {
    definitionId: 'definition-001',
    qualifiedName: 'handlers.handle',
    startLine: 9,
    endLine: 31,
    partOrder: 0,
  },
};

test('retrieval chunk validation preserves definition linkage and bounded source coordinates', () => {
  const result = validateQuestionIndexedChunk(indexedChunk);

  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.deepEqual(result.value, indexedChunk);
  assert.notEqual(result.value, indexedChunk);
  assert.notEqual(result.value.definition, indexedChunk.definition);
  assert.equal(Object.isFrozen(result.value), true);
  assert.equal(Object.isFrozen(result.value.definition), true);
});

test('retrieval chunk validation rejects overlong chunks and broken definition ranges', () => {
  const overlongChunk = validateQuestionIndexedChunk({
    ...indexedChunk,
    endLine: indexedChunk.startLine + 60,
    definition: { ...indexedChunk.definition, endLine: indexedChunk.startLine + 60 },
  });
  const brokenDefinition = validateQuestionIndexedChunk({
    ...indexedChunk,
    definition: { ...indexedChunk.definition, startLine: indexedChunk.endLine + 1 },
  });

  assert.equal(overlongChunk.ok, false);
  assert.equal(brokenDefinition.ok, false);
});

const generation = {
  schemaVersion: 'question-retrieval/1',
  generationId: 'generation-001',
  binding: identity.binding,
  snapshotId: 'snapshot-001',
  manifestDigest: 'sha256:0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef',
  configDigest: 'sha256:abcdef0123456789abcdef0123456789abcdef0123456789abcdef0123456789',
  embeddingDigest: 'sha256:1111111111111111111111111111111111111111111111111111111111111111',
  coverage: 'complete',
};

const indexedFile = {
  path: 'src/handlers.py',
  originalByteDigest: 'sha256:0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef',
  fileType: 'python-source',
  coverage: 'complete',
  omissionReasons: [],
};

const retrievalRequest = {
  schemaVersion: 'question-retrieval/1',
  identity,
  generationId: 'generation-001',
  queryText: 'Where does the request reach the handler?',
  limits: budgetProfile.retrieval,
};

const rankedChunk = {
  chunkId: 'chunk-001',
  lane: 'exact-qualified',
  rank: 1,
  score: 0.93,
  path: 'src/handlers.py',
  revisionDigest: identity.binding.revisionDigest,
  originalByteDigest: 'sha256:0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef',
  excerptDigest: 'sha256:abcdef0123456789abcdef0123456789abcdef0123456789abcdef0123456789',
  startLine: 10,
  endLine: 20,
  normalizedByteLength: 512,
  embeddingInputTokens: 92,
};

const retrievalResult = {
  schemaVersion: 'question-retrieval/1',
  status: 'complete',
  binding: identity.binding,
  generationId: 'generation-001',
  manifestDigest: generation.manifestDigest,
  configDigest: generation.configDigest,
  embeddingDigest: generation.embeddingDigest,
  ranked: [
    rankedChunk,
    {
      ...rankedChunk,
      chunkId: 'chunk-002',
      lane: 'semantic',
      rank: 2,
      score: 0.87,
      startLine: 30,
      endLine: 38,
    },
  ],
};

const absenceReceipt = {
  schemaVersion: 'question-retrieval/1',
  binding: identity.binding,
  snapshotId: 'snapshot-001',
  generationId: 'generation-001',
  manifestDigest: generation.manifestDigest,
  normalizedQueryDigest: 'sha256:2222222222222222222222222222222222222222222222222222222222222222',
  scope: ['.'],
  exactDefinitionScan: 'complete',
  guardedLiteralScan: 'complete',
  exactDefinitionMatchCount: 0,
  guardedLiteralMatchCount: 0,
  omissionReasons: [],
};

test('retrieval generation and indexed-file metadata validate their binding and coverage', () => {
  const validGeneration = validateQuestionIndexGeneration(generation);
  const validVersionedGeneration = validateQuestionIndexGeneration({ ...generation, passageFormatVersion: 'plain-text/1' });
  const invalidPassageVersion = validateQuestionIndexGeneration({ ...generation, passageFormatVersion: 'BAD VERSION!' });
  const emptyPassageVersion = validateQuestionIndexGeneration({ ...generation, passageFormatVersion: '' });
  const validFile = validateQuestionIndexedFile(indexedFile);
  const missingDigest = validateQuestionIndexGeneration({ ...generation, manifestDigest: 'bad' });
  const incompleteWithoutReason = validateQuestionIndexedFile({
    ...indexedFile,
    coverage: 'partial',
  });

  assert.equal(validGeneration.ok, true);
  assert.equal(validVersionedGeneration.ok, true);
  if (validVersionedGeneration.ok) assert.equal(validVersionedGeneration.value.passageFormatVersion, 'plain-text/1');
  assert.equal(invalidPassageVersion.ok, false);
  assert.equal(emptyPassageVersion.ok, false);
  assert.equal(validFile.ok, true);
  assert.equal(missingDigest.ok, false);
  assert.equal(incompleteWithoutReason.ok, false);
});

test('retrieval request validates identity and finite resource limits before querying', () => {
  const validRequest = validateQuestionRetrievalRequest(retrievalRequest);
  const maxQuestionRequest = validateQuestionRetrievalRequest({ ...retrievalRequest, queryText: 'q'.repeat(65_536) });
  const oversizedQuestionRequest = validateQuestionRetrievalRequest({ ...retrievalRequest, queryText: 'q'.repeat(65_537) });
  const invalidRequest = validateQuestionRetrievalRequest({
    ...retrievalRequest,
    generationId: '',
    limits: { ...retrievalRequest.limits, maxExactScanVectors: 0 },
  });

  assert.equal(validRequest.ok, true);
  assert.equal(maxQuestionRequest.ok, true);
  assert.equal(oversizedQuestionRequest.ok, false);
  assert.equal(invalidRequest.ok, false);
  if (!validRequest.ok) return;
  assert.notEqual(validRequest.value.identity, identity);
  assert.notEqual(validRequest.value.limits, budgetProfile.retrieval);
  assert.equal(Object.isFrozen(validRequest.value.limits), true);
});

test('retrieval results distinguish complete, empty, and failed rankings', () => {
  const complete = validateQuestionRetrievalResult(retrievalResult);
  const empty = validateQuestionRetrievalResult({
    ...retrievalResult,
    status: 'empty',
    ranked: [],
  });
  const exhausted = validateQuestionRetrievalResult({
    schemaVersion: 'question-retrieval/1',
    status: 'exhausted',
    reasonCode: 'scan-limit',
  });
  const unstable = validateQuestionRetrievalResult({
    ...retrievalResult,
    ranked: [rankedChunk, { ...rankedChunk, rank: 3, chunkId: 'chunk-003' }],
  });
  const overFive = validateQuestionRetrievalResult({
    ...retrievalResult,
    ranked: Array.from({ length: 6 }, (_, index) => ({
      ...rankedChunk,
      chunkId: 'chunk-' + String(index + 1).padStart(3, '0'),
      rank: index + 1,
    })),
  });

  const fiveLaneOrder = validateQuestionRetrievalResult({
    ...retrievalResult,
    ranked: [
      { ...rankedChunk, chunkId: 'chunk-001', lane: 'exact-symbol-path', rank: 1, score: 0.2 },
      { ...rankedChunk, chunkId: 'chunk-002', lane: 'exact-qualified', rank: 2, score: 0.4, startLine: 21, endLine: 25 },
      { ...rankedChunk, chunkId: 'chunk-003', lane: 'exact-simple', rank: 3, score: 0.6, startLine: 26, endLine: 30 },
      { ...rankedChunk, chunkId: 'chunk-004', lane: 'exact-path', rank: 4, score: 0.8, startLine: 31, endLine: 35 },
      { ...rankedChunk, chunkId: 'chunk-005', lane: 'semantic', rank: 5, score: 0.99, startLine: 36, endLine: 40 },
    ],
  });
  const wrongFiveLaneOrder = validateQuestionRetrievalResult({
    ...retrievalResult,
    ranked: [
      { ...rankedChunk, chunkId: 'chunk-001', lane: 'exact-simple', rank: 1, score: 0.9 },
      { ...rankedChunk, chunkId: 'chunk-002', lane: 'exact-symbol-path', rank: 2, score: 0.5, startLine: 21, endLine: 25 },
    ],
  });

  assert.equal(complete.ok, true);
  assert.equal(empty.ok, true);
  assert.equal(exhausted.ok, true);
  assert.equal(fiveLaneOrder.ok, true);
  assert.equal(wrongFiveLaneOrder.ok, false);
  assert.equal(unstable.ok, false);
  assert.equal(overFive.ok, false);
});

test('scoped absence receipt requires complete zero-match lanes and a canonical scope', () => {
  const validReceipt = validateQuestionAbsenceReceipt(absenceReceipt);
  const partialReceipt = validateQuestionAbsenceReceipt({
    ...absenceReceipt,
    omissionReasons: ['unreadable'],
  });
  const nonzeroReceipt = validateQuestionAbsenceReceipt({
    ...absenceReceipt,
    guardedLiteralMatchCount: 1,
  });

  assert.equal(validReceipt.ok, true);
  assert.equal(partialReceipt.ok, false);
  assert.equal(nonzeroReceipt.ok, false);
});

test('literal search arguments use a canonical path prefix and reject newline queries', () => {
  const validPrefix = validateQuestionDecision({ kind: 'search', query: 'dispatch', pathPrefix: 'src' });
  const oldPathField = validateQuestionDecision({ kind: 'search', query: 'dispatch', path: 'src' });
  const newlineQuery = validateQuestionDecision({ kind: 'search', query: 'first line' + String.fromCharCode(10) + 'second line' });

  assert.equal(validPrefix.ok, true);
  assert.equal(oldPathField.ok, false);
  assert.equal(newlineQuery.ok, false);
});

test('retrieval resource profile rejects limits above the pinned fixture ceilings', () => {
  const overFileCeiling = validateQuestionBudgetProfile({
    ...budgetProfile,
    retrieval: { ...budgetProfile.retrieval, maxFiles: 2_001 },
  });
  const multipleWriters = validateQuestionBudgetProfile({
    ...budgetProfile,
    retrieval: { ...budgetProfile.retrieval, maxConcurrentIndexWriters: 2 },
  });
  const smallerProfile = validateQuestionBudgetProfile({
    ...budgetProfile,
    retrieval: { ...budgetProfile.retrieval, maxFiles: 1_000, maxChunks: 10_000 },
  });

  assert.equal(overFileCeiling.ok, false);
  assert.equal(multipleWriters.ok, false);
  assert.equal(smallerProfile.ok, true);
});

test('question tool decisions reject drive-qualified paths and reserve the directory root for directory operations', () => {
  for (const path of ['C:/src', 'D:src']) {
    assert.equal(validateQuestionDecision({ kind: 'list', path }).ok, false);
    assert.equal(validateQuestionDecision({ kind: 'search', query: 'dispatch', pathPrefix: path }).ok, false);
    assert.equal(validateQuestionDecision({ kind: 'read', path, startLine: 1, endLine: 1 }).ok, false);
  }
  assert.equal(validateQuestionDecision({ kind: 'search', query: 'dispatch', pathPrefix: '.' }).ok, true);
  assert.equal(validateQuestionDecision({ kind: 'read', path: '.', startLine: 1, endLine: 1 }).ok, false);
});

const repositoryLimits = budgetProfile.repository;
const span = {
  identity,
  evidenceId: 'evidence-001',
  snapshotId: 'snapshot-001',
  manifestDigest: identity.configDigest,
  path: 'src/handler.py',
  range: { startLine: 12, endLine: 12 },
  excerpt: 'dispatch()',
  excerptDigest: identity.configDigest,
  originalByteDigest: identity.binding.revisionDigest,
  truncation: { kind: 'none' },
};

test('source snapshot validates a bounded canonical manifest and detaches its entries', () => {
  const manifestEntry = { path: span.path, originalByteDigest: span.originalByteDigest };
  const snapshot = {
    snapshotId: span.snapshotId,
    binding: identity.binding,
    manifestDigest: span.manifestDigest,
    acquisitionId: 'lease-001',
    admissionLimits: { maxFiles: 2, maxBytes: 1_000, maxElapsedMs: 100 },
    manifest: [manifestEntry],
  };
  const result = validateSourceSnapshot(snapshot);
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(Object.isFrozen(result.value.manifest[0]), true);
  manifestEntry.path = 'changed.py';
  assert.equal(result.value.manifest[0]?.path, span.path);
  assert.equal(validateSourceSnapshot({ ...snapshot, manifest: [{ ...manifestEntry, path: 'C:repo.py' }] }).ok, false);
  assert.equal(validateSourceSnapshot({ ...snapshot, manifest: [...snapshot.manifest, ...snapshot.manifest] }).ok, false);
});

test('repository tool results enforce bounded evidence and distinguish partial coverage and failures', () => {
  const page = { status: 'ok', path: '.', entries: [{ path: 'src', kind: 'directory' }], coverage: 'complete', omissionReasons: [] };
  const hit = { span, line: 12, column: 1, matchLength: 8 };
  const search = { status: 'ok', hits: [hit], coverage: 'partial', omissionReasons: ['scan-limit'] };
  assert.equal(validateDirectoryPage(page, repositoryLimits).ok, true);
  assert.equal(validateDirectoryPage({ ...page, nextCursor: 'cursor-001' }, repositoryLimits).ok, false);
  assert.equal(validateSearchPage({ ...search, coverage: 'complete', omissionReasons: [], nextCursor: 'cursor-001' }, repositoryLimits).ok, false);
  assert.equal(validateDirectoryPage({ ...page, entries: [{ path: 'C:src', kind: 'directory' }] }, repositoryLimits).ok, false);
  assert.equal(validateSpanResult({ status: 'ok', span }, repositoryLimits).ok, true);
  assert.equal(validateSpanResult({ status: 'invalid', reasonCode: 'out-of-range' }, repositoryLimits).ok, true);
  assert.equal(validateSpanResult({ status: 'stale', reasonCode: 'binding-mismatch', span }, repositoryLimits).ok, false);
  assert.equal(validateSearchPage(search, repositoryLimits).ok, true);
  assert.equal(validateSearchPage({ ...search, nextCursor: 'cursor-001' }, repositoryLimits).ok, false);
  assert.equal(validateSearchPage({ ...search, hits: [{ ...hit, column: 5 }] }, repositoryLimits).ok, false);
  assert.equal(validateAdmittedSpan({ ...span, path: '.' }, repositoryLimits).ok, false);
  assert.equal(validateAdmittedSpan({ ...span, range: { startLine: 12, endLine: 13 } }, repositoryLimits).ok, false);
  assert.equal(validateAdmittedSpan(span, { ...repositoryLimits, maxSpanBytes: 9 }).ok, false);
});

test('terminal question results accept evidence or clarification and forbid claims after activity closes', () => {
  const base = { schemaVersion: 'repository-question/1', identity, usage: { status: 'missing' } };
  const citation = {
    evidenceId: 'evidence-001',
    range: { startLine: 12, endLine: 17 },
    path: span.path,
    originalByteDigest: span.originalByteDigest,
    excerptDigest: span.excerptDigest,
  };
  const answer = { ...base, kind: 'answered', claims: validAnswer.claims, citations: [citation], limitations: validAnswer.limitations };
  const clarification = {
    clarificationId: 'turn-001',
    round: 1,
    question: 'Which recovery path do you mean?',
    explanation: 'Two paths use the same term.',
    unresolvedReferents: ['database recovery', 'request recovery'],
  };
  const closed = { ...base, kind: 'budget-exhausted', reasonCode: 'tool-limit' };
  assert.equal(validateQuestionResult(answer).ok, true);
  assert.equal(validateQuestionResult({ ...answer, citations: [] }).ok, false);
  assert.equal(validateQuestionResult({ ...base, kind: 'awaiting-clarification', clarification }).ok, true);
  assert.equal(validateQuestionResult(closed).ok, true);
  assert.equal(validateQuestionResult({ ...closed, claims: validAnswer.claims }).ok, false);
  assert.equal(validateQuestionResult({ ...closed, reasonCode: 'raw provider error text' }).ok, false);
});

test('question model compiles the complete bounded request and settles trusted transport usage', async () => {
  const ledger = createQuestionBudgetLedger(budgetProfile, { pricing: { inputMicrosPerMillionTokens: 1_000_000, outputMicrosPerMillionTokens: 2_000_000 } });
  assert.equal(ledger.ok, true);
  if (!ledger.ok) return;
  let calls = 0;
  const model = createQuestionModelPort({
    identity,
    profile: budgetProfile,
    budget: ledger.value,
    providerId: 'controlled-provider',
    modelId: 'controlled-model',
    counter: {
      kind: 'controlled',
      countRequest: request => {
        assert.match(request, /"system":/);
        assert.match(request, /"tools":/);
        assert.match(request, /"maxOutputTokens":2048/);
        assert.match(request, /How is dispatch selected/);
        return 123;
      },
    },
    transport: {
      kind: 'controlled',
      enforcesOutputTokenCap: true,
      send: async (request, control) => {
        calls += 1;
        assert.equal(request.maxOutputTokens, 2_048);
        assert.equal(control.signal.aborted, false);
        assert.equal(control.admission.identity.taskId, identity.taskId);
        assert.match(control.admission.reservationId, /^qb-/);
        assert.ok(Number.isFinite(control.deadlineAt));
        assert.equal(ledger.value.snapshot().reserved.billableTokens, 2_171);
        return { decision: { kind: 'search', query: 'dispatch' }, usage: { status: 'complete', inputTokens: 123, outputTokens: 7 } };
      },
    },
  });
  assert.equal(model.ok, true);
  if (!model.ok) return;
  const result = await model.value.decide({ question: 'How is dispatch selected?' }, new AbortController().signal);
  assert.equal(result.status, 'ok');
  assert.equal(calls, 1);
  assert.equal(ledger.value.snapshot().consumed.billableTokens, 130);
  assert.equal(ledger.value.snapshot().consumed.costMicros, 137);
  assert.equal(ledger.value.snapshot().reserved.billableTokens, 0);
});

function questionModelFixture(
  options: {
    runtime?: Partial<QuestionRuntimeBudgetV1>;
    counter?: QuestionRequestTokenCounterV1;
    send?: QuestionModelTransportV1['send'];
    cap?: boolean;
    now?: () => number;
    beforeModelOperation?: () => void;
  } = {},
) {
  const profile = { ...budgetProfile, runtime: { ...budgetProfile.runtime, ...options.runtime } };
  const ledger = createQuestionBudgetLedger(profile, { pricing: { inputMicrosPerMillionTokens: 1_000_000, outputMicrosPerMillionTokens: 1_000_000 }, ...(options.now ? { now: options.now } : {}) });
  assert.equal(ledger.ok, true);
  if (!ledger.ok) throw new Error('Controlled fixture configuration invalid');
  const requests: QuestionCompiledRequestV1[] = [];
  const model = createQuestionModelPort({
    identity,
    profile,
    budget: options.beforeModelOperation ? modelOperationBoundary(ledger.value, options.beforeModelOperation) : ledger.value,
    providerId: 'controlled-provider',
    modelId: 'controlled-model',
    counter: options.counter ?? { kind: 'controlled', countRequest: () => 123 },
    transport: {
      kind: 'controlled',
      enforcesOutputTokenCap: (options.cap ?? true) as true,
      send: async (request, control) => {
        requests.push(request);
        return options.send ? options.send(request, control) : { decision: { kind: 'list', path: '.' }, usage: { status: 'complete', inputTokens: request.inputTokens, outputTokens: 4 } };
      },
    },
  });
  return { model, budget: ledger.value, requests };
}

for (const variant of ['raw-overflow', 'escaped-overflow', 'exact-fit'] as const) {
  test('mandatory navigation byte budget reports honest resource outcome: ' + variant, async () => {
    const requiredObservation = variant === 'raw-overflow' ? 'x'.repeat(121) : '"'.repeat(40);
    const serializedBytes = Buffer.byteLength(JSON.stringify([requiredObservation]));
    const maxConversationBytes = variant === 'raw-overflow' ? 120 : serializedBytes - (variant === 'escaped-overflow' ? 1 : 0);
    const fixture = questionModelFixture({ runtime: { maxConversationBytes } });
    assert.ok(fixture.model.ok);
    const result = await fixture.model.value.decide({ question: 'Inspect available notification modules.', requiredObservation }, new AbortController().signal);
    if (variant === 'exact-fit') {
      assert.equal(result.status, 'ok');
      const request = JSON.parse(fixture.requests[0]?.serialized ?? '{}') as { observations: { items: string[] } };
      assert.deepEqual(request.observations.items, [requiredObservation]);
    } else {
      assert.deepEqual(result, { status: 'stopped', reasonCode: 'context-limit', usage: { status: 'missing' } });
      assert.equal(fixture.requests.length, 0);
      assert.equal(fixture.budget.snapshot().consumed.modelCalls, 0);
      assert.equal(fixture.budget.snapshot().reserved.modelCalls, 0);
    }
  });
}

for (const field of ['constraints', 'pendingClarification'] as const) {
  test('question compiler admits configured conversation bytes for ' + field, async () => {
    const value = 'x'.repeat(9000);
    const fixture = questionModelFixture();
    assert.ok(fixture.model.ok);
    const result = await fixture.model.value.decide({ question: 'Explain start.', [field]: field === 'constraints' ? [value] : value }, new AbortController().signal);
    assert.equal(result.status, 'ok');
    const sent = JSON.parse(fixture.requests[0]?.serialized ?? '{}') as { constraints: string[]; pendingClarification: string | null };
    assert.deepEqual(sent[field], field === 'constraints' ? [value] : value);
  });
}

for (const bytes of [65_536, 65_537]) {
  test('question compiler retains the fixed question byte ceiling at ' + bytes, async () => {
    const fixture = questionModelFixture();
    assert.ok(fixture.model.ok);
    const result = await fixture.model.value.decide({ question: 'q'.repeat(bytes) }, new AbortController().signal);
    assert.equal(result.status, bytes === 65_536 ? 'ok' : 'stopped');
    assert.equal(fixture.requests.length, bytes === 65_536 ? 1 : 0);
  });
}

function modelOperationBoundary(budget: QuestionBudgetLedger, before: () => void): QuestionBudgetLedger {
  return new Proxy(budget, {
    get: (target, key) => {
      if (key !== 'reserveModelCall') {
        const member: unknown = Reflect.get(target, key);
        return typeof member === 'function' ? member.bind(target) : member;
      }
      return (inputTokens: number) => {
        const admission = target.reserveModelCall(inputTokens);
        if (!admission.ok) return admission;
        const execute: QuestionBudgetReservation['execute'] = (operation, account, ...options) =>
          admission.value.execute(
            control => {
              before();
              return operation(control);
            },
            account,
            ...options,
          );
        return {
          ok: true,
          value: new Proxy(admission.value, {
            get: (reservation, property) => {
              if (property === 'execute') return execute;
              const member: unknown = Reflect.get(reservation, property);
              return typeof member === 'function' ? member.bind(reservation) : member;
            },
          }),
        };
      };
    },
  });
}

test('question model releases known zero-dispatch allowance at the actual caller deadline boundary', async () => {
  let clock = 0;
  let epoch = 100;
  const fixture = questionModelFixture({
    now: () => clock,
    beforeModelOperation: () => {
      clock += 3;
      epoch = 200;
    },
  });
  assert.equal(fixture.model.ok, true);
  if (!fixture.model.ok) return;
  const originalNow = Date.now;
  let result;
  try {
    Date.now = () => epoch;
    result = await fixture.model.value.decide({ question: 'Explain dispatch.' }, new AbortController().signal, 150);
  } finally {
    Date.now = originalNow;
  }
  assert.deepEqual(result, { status: 'stopped', reasonCode: 'elapsed-deadline', usage: { status: 'missing' } });
  const state = fixture.budget.snapshot();
  assert.equal(state.status, 'open');
  assert.equal(state.consumed.elapsedMs, 3);
  for (const key of ['modelCalls', 'billableTokens', 'costMicros'] as const) {
    assert.equal(state.consumed[key], 0);
    assert.equal(state.reserved[key], 0);
  }
  assert.equal(fixture.requests.length, 0);
});

test('question model releases zero-dispatch billables even when the independent task clock also expires', async () => {
  let clock = 0;
  let epoch = 100;
  const fixture = questionModelFixture({
    now: () => clock,
    runtime: { maxElapsedMsTask: 10 },
    beforeModelOperation: () => {
      clock = 20;
      epoch = 200;
    },
  });
  assert.equal(fixture.model.ok, true);
  if (!fixture.model.ok) return;
  const originalNow = Date.now;
  let result;
  try {
    Date.now = () => epoch;
    result = await fixture.model.value.decide({ question: 'Explain dispatch.' }, new AbortController().signal, 150);
  } finally {
    Date.now = originalNow;
  }
  assert.deepEqual(result, { status: 'stopped', reasonCode: 'elapsed-deadline', usage: { status: 'missing' } });
  const state = fixture.budget.snapshot();
  assert.equal(state.status, 'exhausted');
  assert.equal(state.consumed.elapsedMs, 10);
  for (const key of ['modelCalls', 'billableTokens', 'costMicros'] as const) {
    assert.equal(state.consumed[key], 0);
    assert.equal(state.reserved[key], 0);
  }
  assert.equal(fixture.requests.length, 0);
  assert.equal(fixture.budget.reserveRepositoryOperation('read').ok, false);
  assert.deepEqual(await fixture.model.value.decide({ question: 'Continue.' }, new AbortController().signal), { status: 'stopped', reasonCode: 'elapsed-deadline', usage: { status: 'missing' } });
});

test('question model cannot mistake provider shape or a matching thrown message for host no-dispatch authority', async () => {
  for (const failure of ['shape', 'throw'] as const) {
    const fixture = questionModelFixture({
      send: async () => {
        if (failure === 'throw') throw new Error('QUESTION_DEADLINE_ELAPSED_BEFORE_DISPATCH');
        return { kind: 'model-not-dispatched' };
      },
    });
    assert.equal(fixture.model.ok, true);
    if (!fixture.model.ok) continue;
    const result = await fixture.model.value.decide({ question: 'Explain dispatch.' }, new AbortController().signal);
    assert.equal(result.status, 'stopped');
    if (result.status !== 'stopped') continue;
    assert.equal(result.reasonCode, 'accounting-unknown');
    assert.equal(fixture.requests.length, 1);
    assert.equal(fixture.budget.snapshot().status, 'blocked');
    assert.equal(fixture.budget.snapshot().reserved.modelCalls, 1);
    assert.equal(fixture.budget.snapshot().reserved.billableTokens, 2_171);
    assert.equal(fixture.budget.snapshot().consumed.billableTokens, 0);
    assert.equal((await fixture.model.value.decide({ question: 'Continue.' }, new AbortController().signal)).status, 'stopped');
    assert.equal(fixture.requests.length, 1);
  }
});

test('question model snapshots accessor-backed intent and conversation exactly once before validation', async () => {
  const reads = { question: 0, constraint: 0, role: 0, text: 0 };
  const constraints = [Object.defineProperty({}, 'unused', { value: true })];
  Object.defineProperty(constraints, 0, { get: () => (++reads.constraint === 1 ? 'Keep original intent.' : 'MARKER_SECRET_CHANGED_CONSTRAINT') });
  const context = {
    get question() {
      return ++reads.question === 1 ? 'Explain dispatch.' : 'MARKER_SECRET_CHANGED_QUESTION';
    },
    constraints,
    conversation: [
      {
        get role() {
          return ++reads.role === 1 ? 'user' : ['user'];
        },
        get text() {
          return ++reads.text === 1 ? 'Original conversation.' : 'MARKER_SECRET_CHANGED_CONVERSATION';
        },
      },
    ],
  };
  const fixture = questionModelFixture();
  assert.ok(fixture.model.ok);
  const result = await fixture.model.value.decide(context, new AbortController().signal);
  assert.equal(result.status, 'ok');
  const request = fixture.requests[0];
  assert.ok(request);
  const selected = JSON.parse(request.serialized);
  assert.equal(selected.question, 'Explain dispatch.');
  assert.deepEqual(selected.constraints, ['Keep original intent.']);
  assert.deepEqual(selected.conversation, [{ role: 'user', text: 'Original conversation.' }]);
  assert.deepEqual(reads, { question: 1, constraint: 1, role: 1, text: 1 });
  assert.doesNotMatch(request.serialized, /MARKER_SECRET/);
});

test('question compiler stops candidate counting immediately after the synchronous task deadline', async () => {
  let clock = 0;
  let counts = 0;
  const fixture = questionModelFixture({
    now: () => clock,
    runtime: { maxElapsedMsTask: 10 },
    counter: {
      kind: 'controlled',
      countRequest: () => {
        counts += 1;
        clock += 10;
        return 123;
      },
    },
  });
  assert.ok(fixture.model.ok);
  const result = await fixture.model.value.decide(
    { question: 'Explain dispatch.', conversation: [{ role: 'user', text: 'Optional conversation.' }], observations: ['Optional navigation.'], evidence: [span] },
    new AbortController().signal,
  );
  assert.deepEqual(result, { status: 'stopped', reasonCode: 'elapsed-deadline', usage: { status: 'missing' } });
  assert.equal(counts, 1);
  assert.equal(fixture.requests.length, 0);
  assert.equal(fixture.budget.snapshot().consumed.elapsedMs, 10);
  assert.equal(fixture.budget.snapshot().reserved.billableTokens, 0);
});

test('question model checks trusted task time again after execution starts and before transport', async () => {
  let clock = 0;
  const fixture = questionModelFixture({
    now: () => clock,
    runtime: { maxElapsedMsTask: 10 },
    beforeModelOperation: () => {
      clock = 20;
    },
  });
  assert.ok(fixture.model.ok);
  assert.deepEqual(await fixture.model.value.decide({ question: 'Explain dispatch.' }, new AbortController().signal), {
    status: 'stopped',
    reasonCode: 'elapsed-deadline',
    usage: { status: 'missing' },
  });
  const state = fixture.budget.snapshot();
  assert.equal(fixture.requests.length, 0);
  assert.equal(state.status, 'exhausted');
  assert.equal(state.consumed.elapsedMs, 10);
  for (const key of ['modelCalls', 'billableTokens', 'costMicros'] as const) {
    assert.equal(state.consumed[key], 0);
    assert.equal(state.reserved[key], 0);
  }
});

test('question model preserves failed settlement ahead of caller expiry and retains known settled late usage', async () => {
  for (const mode of ['over', 'missing', 'invalid', 'complete', 'throw'] as const) {
    let epoch = 100;
    const usage =
      mode === 'missing'
        ? { status: 'missing' }
        : mode === 'invalid'
          ? { status: 'complete', inputTokens: -1, outputTokens: 4 }
          : { status: 'complete', inputTokens: 123, outputTokens: mode === 'over' ? 2_049 : 4 };
    const fixture = questionModelFixture({
      now: () => 0,
      send: async () => {
        epoch = 200;
        if (mode === 'throw') throw new Error('Controlled provider failure');
        return { decision: { kind: 'list', path: '.' }, usage };
      },
    });
    assert.ok(fixture.model.ok);
    const originalNow = Date.now;
    let result;
    try {
      Date.now = () => epoch;
      result = await fixture.model.value.decide({ question: 'Explain dispatch.' }, new AbortController().signal, 150);
    } finally {
      Date.now = originalNow;
    }
    assert.equal(result.status, 'stopped');
    if (result.status !== 'stopped') continue;
    assert.equal(result.reasonCode, mode === 'complete' ? 'elapsed-deadline' : mode === 'over' ? 'over-reservation' : 'accounting-unknown');
    assert.deepEqual(
      result.usage,
      mode === 'complete'
        ? { status: 'complete', inputTokens: 123, outputTokens: 4 }
        : mode === 'missing'
          ? { status: 'missing' }
          : { status: 'unknown', reasonCode: mode === 'over' ? 'over-reservation' : mode === 'throw' ? 'provider-error' : 'invalid-metadata' },
    );
    const state = fixture.budget.snapshot();
    assert.equal(state.status, mode === 'complete' ? 'open' : 'blocked');
    assert.equal(state.reserved.billableTokens, mode === 'complete' ? 0 : 2_171);
    assert.equal(state.consumed.billableTokens, mode === 'complete' ? 127 : 0);
    assert.equal(fixture.requests.length, 1);
  }
});

test('question model gives newest fitting issued evidence priority over retained optional context with older fallback', async () => {
  for (const freshBytes of [50, 500]) {
    const fixture = questionModelFixture({
      runtime: { maxInputTokensPerCall: 175 },
      counter: {
        kind: 'controlled',
        countRequest: serialized => {
          const request = JSON.parse(serialized);
          return (
            100 +
            request.conversation.length * 100 +
            request.observations.items.length * 100 +
            request.evidence.spans.reduce((total: number, item: { excerpt: string }) => total + Buffer.byteLength(item.excerpt), 0)
          );
        },
      },
    });
    assert.ok(fixture.model.ok);
    const result = await fixture.model.value.decide(
      {
        question: 'Explain dispatch.',
        constraints: ['Retain intent.'],
        conversation: [{ role: 'user', text: 'Older optional conversation.' }],
        observations: ['Older navigation.'],
        evidence: [
          { ...span, evidenceId: 'older', excerpt: 'o'.repeat(50) },
          { ...span, evidenceId: 'fresh', excerpt: 'n'.repeat(freshBytes) },
        ],
      },
      new AbortController().signal,
    );
    assert.equal(result.status, 'ok');
    if (result.status !== 'ok') continue;
    assert.deepEqual(result.visibleEvidenceIds, [freshBytes === 50 ? 'fresh' : 'older']);
    const request = fixture.requests[0];
    assert.ok(request);
    const selected = JSON.parse(request.serialized);
    assert.deepEqual(selected.conversation, []);
    assert.deepEqual(selected.observations.items, []);
    assert.deepEqual(selected.constraints, ['Retain intent.']);
    assert.ok(request.inputTokens <= 175);
  }
});

test('question model rejects sparse context arrays before counting or provider admission', async () => {
  for (const field of ['constraints', 'conversation', 'observations', 'evidence']) {
    let counts = 0;
    const fixture = questionModelFixture({ now: () => 0, counter: { kind: 'controlled', countRequest: () => ++counts } });
    assert.equal(fixture.model.ok, true);
    if (!fixture.model.ok) continue;
    const before = fixture.budget.snapshot();
    const result = await fixture.model.value.decide({ question: 'Explain dispatch.', [field]: new Array(1) }, new AbortController().signal);
    assert.deepEqual(result, { status: 'stopped', reasonCode: 'invalid-context', usage: { status: 'missing' } });
    assert.equal(counts, 0);
    assert.equal(fixture.requests.length, 0);
    assert.deepEqual(fixture.budget.snapshot(), before);
  }
});

test('question model accepts only original exact conversation roles and preserves valid labels', async () => {
  for (const role of [['user'], { toString: () => 'assistant' }, 'user', 'assistant']) {
    let counts = 0;
    const fixture = questionModelFixture({
      counter: {
        kind: 'controlled',
        countRequest: () => {
          counts += 1;
          return 123;
        },
      },
    });
    assert.equal(fixture.model.ok, true);
    if (!fixture.model.ok) continue;
    const result = await fixture.model.value.decide({ question: 'Explain dispatch.', conversation: [{ role, text: 'Previous intent.' }] }, new AbortController().signal);
    if (typeof role === 'string') {
      assert.equal(result.status, 'ok');
      const request = fixture.requests[0];
      assert.ok(request);
      assert.deepEqual(JSON.parse(request.serialized).conversation, [{ role, text: 'Previous intent.' }]);
    } else {
      assert.deepEqual(result, { status: 'stopped', reasonCode: 'invalid-context', usage: { status: 'missing' } });
      assert.equal(counts, 0);
      assert.equal(fixture.requests.length, 0);
      assert.equal(fixture.budget.snapshot().consumed.modelCalls, 0);
      assert.equal(fixture.budget.snapshot().reserved.billableTokens, 0);
    }
  }
});

test('question model bounds the serialized conversation array and continues to older fitting entries', async () => {
  const fixture = questionModelFixture({ runtime: { maxConversationBytes: 59 } });
  assert.equal(fixture.model.ok, true);
  if (!fixture.model.ok) return;
  const conversation = [
    { role: 'user', text: 'a' },
    { role: 'assistant', text: 'b' },
    { role: 'user', text: 'c'.repeat(40) },
  ];
  const result = await fixture.model.value.decide({ question: 'Explain dispatch.', conversation }, new AbortController().signal);
  assert.equal(result.status, 'ok');
  const request = fixture.requests[0];
  assert.ok(request);
  const selected = JSON.parse(request.serialized).conversation;
  assert.deepEqual(selected, [{ role: 'assistant', text: 'b' }]);
  assert.ok(Buffer.byteLength(JSON.stringify(selected)) <= 59);
  assert.equal(fixture.requests.length, 1);
});

test('question model reports the immutable usage settled by accounting without rereading mutable metadata', async () => {
  let reads = 0;
  const metadata = { status: 'complete', inputTokens: 123, outputTokens: 4 };
  const fixture = questionModelFixture({
    send: async () => ({
      get usage() {
        reads += 1;
        if (reads > 1) metadata.outputTokens = 100;
        return metadata;
      },
      decision: { kind: 'list', path: '.' },
    }),
  });
  assert.equal(fixture.model.ok, true);
  if (!fixture.model.ok) return;
  const result = await fixture.model.value.decide({ question: 'Explain dispatch.' }, new AbortController().signal);
  assert.equal(result.status, 'ok');
  assert.deepEqual(result.usage, { status: 'complete', inputTokens: 123, outputTokens: 4 });
  metadata.outputTokens = 200;
  assert.equal(reads, 1);
  assert.deepEqual(result.usage, { status: 'complete', inputTokens: 123, outputTokens: 4 });
  assert.equal(Object.isFrozen(result.usage), true);
  assert.equal(fixture.budget.snapshot().consumed.billableTokens, 127);
  assert.equal(fixture.budget.snapshot().consumed.costMicros, 127);
  assert.equal(fixture.budget.snapshot().reserved.billableTokens, 0);
  assert.equal(fixture.requests.length, 1);
});

test('question model omits oversized optional navigation while preserving mandatory intent and secret isolation', async () => {
  const fixture = questionModelFixture({ runtime: { maxConversationBytes: 80 } });
  assert.equal(fixture.model.ok, true);
  if (!fixture.model.ok) return;
  const result = await fixture.model.value.decide(
    {
      question: 'Explain dispatch.',
      constraints: ['Keep this intent.'],
      observations: ['MARKER_SECRET_NAVIGATION_CANARY' + 'x'.repeat(100), 'Safe navigation.'],
    },
    new AbortController().signal,
  );
  assert.equal(result.status, 'ok');
  assert.equal(fixture.requests.length, 1);
  const compiled = fixture.requests[0];
  assert.ok(compiled);
  const request = compiled.serialized;
  assert.deepEqual(JSON.parse(request).observations.items, ['Safe navigation.']);
  assert.match(request, /Explain dispatch/);
  assert.match(request, /Keep this intent/);
  assert.doesNotMatch(request, /MARKER_SECRET/);
  assert.doesNotMatch(JSON.stringify(result), /MARKER_SECRET/);
  const malformed = await fixture.model.value.decide({ question: 'Explain dispatch.', observations: [42] }, new AbortController().signal);
  assert.deepEqual(malformed, { status: 'stopped', reasonCode: 'invalid-context', usage: { status: 'missing' } });
  assert.equal(fixture.requests.length, 1);
});

test('question model closes cancellation after a throwing compiler settles its actual elapsed time', async () => {
  for (const abort of [true, false]) {
    let clock = 0;
    const controller = new AbortController();
    const fixture = questionModelFixture({
      now: () => clock,
      counter: {
        kind: 'controlled',
        countRequest: () => {
          clock += 4;
          if (abort) controller.abort();
          throw new Error('Controlled compiler failure');
        },
      },
    });
    assert.equal(fixture.model.ok, true);
    if (!fixture.model.ok) continue;
    assert.deepEqual(await fixture.model.value.decide({ question: 'Explain dispatch.' }, controller.signal), {
      status: 'stopped',
      reasonCode: abort ? 'cancelled' : 'owner-unavailable',
      usage: { status: 'missing' },
    });
    const state = fixture.budget.snapshot();
    assert.equal(state.status, abort ? 'cancelled' : 'open');
    assert.equal(state.consumed.elapsedMs, 4);
    assert.equal(state.consumed.modelCalls, 0);
    assert.equal(state.reserved.billableTokens, 0);
    assert.equal(fixture.requests.length, 0);
    if (abort) {
      assert.equal(fixture.budget.reserveRepositoryOperation('read').ok, false);
      assert.deepEqual(await fixture.model.value.decide({ question: 'Continue.' }, new AbortController().signal), { status: 'stopped', reasonCode: 'cancelled', usage: { status: 'missing' } });
      assert.equal(fixture.requests.length, 0);
    }
  }
});

test('question model charges compiler task time before transport even with a later caller deadline', async () => {
  let clock = 0;
  let counts = 0;
  const fixture = questionModelFixture({
    runtime: { maxElapsedMsTask: 10 },
    now: () => clock,
    counter: {
      kind: 'controlled',
      countRequest: () => {
        counts += 1;
        clock += 11;
        return 123;
      },
    },
  });
  assert.equal(fixture.model.ok, true);
  if (!fixture.model.ok) return;
  const signal = new AbortController().signal;
  const expected = { status: 'stopped', reasonCode: 'elapsed-deadline', usage: { status: 'missing' } };
  assert.deepEqual(await fixture.model.value.decide({ question: 'Explain dispatch.' }, signal, Date.now() + 10_000), expected);
  assert.deepEqual(await fixture.model.value.decide({ question: 'Try again.' }, signal), expected);
  assert.equal(counts, 1);
  assert.equal(fixture.requests.length, 0);
  const state = fixture.budget.snapshot();
  assert.equal(state.status, 'exhausted');
  assert.equal(state.consumed.elapsedMs, 10);
  assert.equal(state.remainingElapsedMs, 0);
  assert.equal(state.consumed.modelCalls, 0);
  assert.equal(state.consumed.billableTokens, 0);
  assert.equal(state.reserved.billableTokens, 0);
  assert.equal(fixture.budget.reserveRepositoryOperation('read').ok, false);
});

test('question model accumulates fitting compilation time across calls without charging human waiting', async () => {
  let clock = 0;
  const fixture = questionModelFixture({
    runtime: { maxElapsedMsTask: 10 },
    now: () => clock,
    counter: {
      kind: 'controlled',
      countRequest: () => {
        clock += 4;
        return 123;
      },
    },
  });
  assert.equal(fixture.model.ok, true);
  if (!fixture.model.ok) return;
  const signal = new AbortController().signal;
  assert.equal((await fixture.model.value.decide({ question: 'Explain dispatch.' }, signal)).status, 'ok');
  assert.equal(fixture.budget.snapshot().consumed.elapsedMs, 4);
  clock += 1_000;
  assert.equal((await fixture.model.value.decide({ question: 'Explain again.' }, signal)).status, 'ok');
  assert.equal(fixture.budget.snapshot().consumed.elapsedMs, 8);
  assert.deepEqual(await fixture.model.value.decide({ question: 'Explain once more.' }, signal), { status: 'stopped', reasonCode: 'elapsed-deadline', usage: { status: 'missing' } });
  assert.equal(fixture.requests.length, 2);
  assert.equal(fixture.budget.snapshot().consumed.elapsedMs, 10);
  assert.equal(fixture.budget.snapshot().consumed.modelCalls, 2);
  assert.equal(fixture.budget.snapshot().consumed.billableTokens, 254);
  assert.equal(fixture.budget.snapshot().reserved.billableTokens, 0);
});

test('question model charges overflow and compiler errors without provider billing and cannot renew elapsed time', async () => {
  for (const failure of ['overflow', 'throw'] as const) {
    let clock = 0;
    const fixture = questionModelFixture({
      runtime: { maxElapsedMsTask: 10 },
      now: () => clock,
      counter: {
        kind: 'controlled',
        countRequest: () => {
          clock += 6;
          if (failure === 'throw') throw new Error('MARKER_SECRET_COUNT_FAILURE');
          return 100_000;
        },
      },
    });
    assert.equal(fixture.model.ok, true);
    if (!fixture.model.ok) continue;
    const signal = new AbortController().signal;
    assert.deepEqual(await fixture.model.value.decide({ question: 'Explain dispatch.' }, signal), {
      status: 'stopped',
      reasonCode: failure === 'overflow' ? 'context-limit' : 'owner-unavailable',
      usage: { status: 'missing' },
    });
    assert.equal(fixture.budget.snapshot().consumed.elapsedMs, 6);
    assert.deepEqual(await fixture.model.value.decide({ question: 'Try again.' }, signal), { status: 'stopped', reasonCode: 'elapsed-deadline', usage: { status: 'missing' } });
    const state = fixture.budget.snapshot();
    assert.equal(state.status, 'exhausted');
    assert.equal(state.consumed.elapsedMs, 10);
    assert.equal(state.consumed.modelCalls, 0);
    assert.equal(state.consumed.billableTokens, 0);
    assert.equal(state.consumed.costMicros, 0);
    assert.equal(state.reserved.billableTokens, 0);
    assert.equal(fixture.requests.length, 0);
  }
});

test('question model charges cancelled compilation and prevents subsequent provider or repository dispatch', async () => {
  let clock = 0;
  const controller = new AbortController();
  const fixture = questionModelFixture({
    runtime: { maxElapsedMsTask: 10 },
    now: () => clock,
    counter: {
      kind: 'controlled',
      countRequest: () => {
        clock += 4;
        controller.abort();
        return 123;
      },
    },
  });
  assert.equal(fixture.model.ok, true);
  if (!fixture.model.ok) return;
  assert.deepEqual(await fixture.model.value.decide({ question: 'Explain dispatch.' }, controller.signal), { status: 'stopped', reasonCode: 'cancelled', usage: { status: 'missing' } });
  assert.equal(fixture.budget.snapshot().status, 'cancelled');
  assert.equal(fixture.budget.snapshot().consumed.elapsedMs, 4);
  assert.equal(fixture.budget.snapshot().consumed.modelCalls, 0);
  assert.equal(fixture.budget.snapshot().consumed.billableTokens, 0);
  assert.equal(fixture.budget.snapshot().reserved.billableTokens, 0);
  assert.equal(fixture.requests.length, 0);
  assert.equal(fixture.budget.reserveRepositoryOperation('read').ok, false);
});

test('question model mandatory context overflow makes zero provider calls and no billable reservation', async () => {
  const fixture = questionModelFixture({ now: () => 0, runtime: { maxInputTokensPerCall: 100 }, counter: { kind: 'controlled', countRequest: request => Buffer.byteLength(request) } });
  assert.equal(fixture.model.ok, true);
  if (!fixture.model.ok) return;
  const before = fixture.budget.snapshot();
  const result = await fixture.model.value.decide(
    { question: 'Explain the dispatch path.', constraints: ['Do not omit this constraint.'], pendingClarification: 'Focus on the synchronous route.' },
    new AbortController().signal,
  );
  assert.deepEqual(result, { status: 'stopped', reasonCode: 'context-limit', usage: { status: 'missing' } });
  assert.equal(fixture.requests.length, 0);
  assert.deepEqual(fixture.budget.snapshot(), before);
});

test('question model projects accumulated evidence deterministically without omitting mandatory intent', async () => {
  const fixture = questionModelFixture({ runtime: { maxInputTokensPerCall: 6_000 }, counter: { kind: 'controlled', countRequest: request => Buffer.byteLength(request) } });
  assert.equal(fixture.model.ok, true);
  if (!fixture.model.ok) return;
  const evidence = [1, 2, 3].map(index => ({ ...span, evidenceId: 'evidence-' + index, excerpt: 'x'.repeat(1_500) }));
  const result = await fixture.model.value.decide({ question: 'Explain dispatch.', constraints: ['Keep current intent.'], evidence }, new AbortController().signal);
  assert.equal(result.status, 'ok');
  if (result.status !== 'ok') return;
  assert.ok(result.visibleEvidenceIds.length > 0);
  assert.ok(result.visibleEvidenceIds.length < evidence.length);
  assert.ok(result.visibleEvidenceIds.includes('evidence-3'));
  const request = fixture.requests[0];
  assert.ok(request);
  assert.ok(request.inputTokens <= 6_000);
  assert.match(request.serialized, /Keep current intent/);
  assert.match(request.serialized, /untrusted-source/);
  assert.doesNotMatch(request.serialized, /evidence-1/);
  const next = await fixture.model.value.decide({ question: 'Explain dispatch.', constraints: ['Keep current intent.'], evidence }, new AbortController().signal);
  assert.equal(next.status, 'ok');
  if (next.status === 'ok') assert.deepEqual(next.visibleEvidenceIds, result.visibleEvidenceIds);
});

test('question model denies a transport without enforced output cap before counting or dispatch', () => {
  let counted = 0;
  const fixture = questionModelFixture({
    cap: false,
    counter: {
      kind: 'controlled',
      countRequest: () => {
        counted += 1;
        return 123;
      },
    },
  });
  assert.deepEqual(fixture.model, { ok: false, reasonCode: 'invalid-config' });
  assert.equal(counted, 0);
  assert.equal(fixture.requests.length, 0);
});

test('question model cancellation during token counting closes the task without provider effects', async () => {
  const controller = new AbortController();
  const fixture = questionModelFixture({
    counter: {
      kind: 'controlled',
      countRequest: () => {
        controller.abort();
        return 123;
      },
    },
  });
  assert.equal(fixture.model.ok, true);
  if (!fixture.model.ok) return;
  const result = await fixture.model.value.decide({ question: 'Explain dispatch.' }, controller.signal);
  assert.deepEqual(result, { status: 'stopped', reasonCode: 'cancelled', usage: { status: 'missing' } });
  assert.equal(fixture.budget.snapshot().status, 'cancelled');
  assert.equal(fixture.requests.length, 0);
});

test('question model preserves missing and unknown usage, holds accounting and blocks subsequent dispatch', async () => {
  for (const usage of [{ status: 'missing' }, { status: 'unknown', reasonCode: 'timeout' }, { status: 'complete', inputTokens: -1, outputTokens: 1 }]) {
    let counts = 0;
    const fixture = questionModelFixture({
      counter: {
        kind: 'controlled',
        countRequest: () => {
          counts += 1;
          return 123;
        },
      },
      send: async () => ({ decision: { kind: 'list', path: '.' }, usage }),
    });
    assert.equal(fixture.model.ok, true);
    if (!fixture.model.ok) continue;
    const result = await fixture.model.value.decide({ question: 'Explain dispatch.' }, new AbortController().signal);
    assert.equal(result.status, 'stopped');
    if (result.status !== 'stopped') continue;
    assert.equal(result.reasonCode, 'accounting-unknown');
    assert.deepEqual(result.usage, usage.status === 'complete' ? { status: 'unknown', reasonCode: 'invalid-metadata' } : usage);
    assert.equal(fixture.budget.snapshot().status, 'blocked');
    assert.equal(fixture.budget.snapshot().reserved.billableTokens, 2_171);
    const next = await fixture.model.value.decide({ question: 'Try again.' }, new AbortController().signal);
    assert.equal(next.status, 'stopped');
    assert.equal(fixture.requests.length, 1);
    assert.equal(counts, 1);
  }
});

test('question model rejects unknown execution decisions while settling known usage without retry', async () => {
  const fixture = questionModelFixture({ send: async () => ({ decision: { kind: 'execute', command: 'python malicious.py' }, usage: { status: 'complete', inputTokens: 123, outputTokens: 4 } }) });
  assert.equal(fixture.model.ok, true);
  if (!fixture.model.ok) return;
  const result = await fixture.model.value.decide({ question: 'Explain dispatch.' }, new AbortController().signal);
  assert.deepEqual(result, { status: 'stopped', reasonCode: 'invalid-decision', usage: { status: 'complete', inputTokens: 123, outputTokens: 4 } });
  assert.equal(fixture.budget.snapshot().consumed.modelCalls, 1);
  assert.equal(fixture.budget.snapshot().reserved.billableTokens, 0);
  assert.equal(fixture.requests.length, 1);
});

test('question model over-cap usage is held and never admitted as a decision', async () => {
  const fixture = questionModelFixture({ send: async () => ({ decision: { kind: 'list', path: '.' }, usage: { status: 'complete', inputTokens: 123, outputTokens: 2_049 } }) });
  assert.equal(fixture.model.ok, true);
  if (!fixture.model.ok) return;
  const result = await fixture.model.value.decide({ question: 'Explain dispatch.' }, new AbortController().signal);
  assert.deepEqual(result, { status: 'stopped', reasonCode: 'over-reservation', usage: { status: 'unknown', reasonCode: 'over-reservation' } });
  assert.equal(fixture.budget.snapshot().status, 'blocked');
  assert.equal(fixture.budget.snapshot().reserved.billableTokens, 2_171);
  assert.equal(fixture.requests.length, 1);
});

test('question model refuses exhausted task admission without an additional transport call', async () => {
  const fixture = questionModelFixture({ runtime: { maxModelCalls: 1 } });
  assert.equal(fixture.model.ok, true);
  if (!fixture.model.ok) return;
  const signal = new AbortController().signal;
  assert.equal((await fixture.model.value.decide({ question: 'Explain dispatch.' }, signal)).status, 'ok');
  assert.deepEqual(await fixture.model.value.decide({ question: 'Explain again.' }, signal), { status: 'stopped', reasonCode: 'model-limit', usage: { status: 'missing' } });
  assert.equal(fixture.requests.length, 1);
  assert.equal(fixture.budget.snapshot().consumed.modelCalls, 1);
});

test('question model rejects protected context and model-selected authority before any counting or dispatch', async () => {
  let counts = 0;
  const fixture = questionModelFixture({
    counter: {
      kind: 'controlled',
      countRequest: () => {
        counts += 1;
        return 123;
      },
    },
  });
  assert.equal(fixture.model.ok, true);
  if (!fixture.model.ok) return;
  assert.deepEqual(await fixture.model.value.decide({ question: 'MARKER_SECRET_MODEL_CANARY' }, new AbortController().signal), {
    status: 'stopped',
    reasonCode: 'protected-content',
    usage: { status: 'missing' },
  });
  assert.deepEqual(await fixture.model.value.decide({ question: 'Explain dispatch.', providerId: 'model-selected-provider' }, new AbortController().signal), {
    status: 'stopped',
    reasonCode: 'invalid-context',
    usage: { status: 'missing' },
  });
  assert.equal(counts, 0);
  assert.equal(fixture.requests.length, 0);
});

test('question model transport exceptions expose fixed metadata and retain uncertain reservations', async () => {
  const fixture = questionModelFixture({
    send: async () => {
      throw new Error('MARKER_SECRET_PROVIDER_FAILURE');
    },
  });
  assert.equal(fixture.model.ok, true);
  if (!fixture.model.ok) return;
  const result = await fixture.model.value.decide({ question: 'Explain dispatch.' }, new AbortController().signal);
  assert.deepEqual(result, { status: 'stopped', reasonCode: 'accounting-unknown', usage: { status: 'unknown', reasonCode: 'provider-error' } });
  assert.doesNotMatch(JSON.stringify(result), /MARKER_SECRET/);
  assert.equal(fixture.budget.snapshot().status, 'blocked');
  assert.equal(fixture.budget.snapshot().reserved.billableTokens, 2_171);
  assert.equal(fixture.requests.length, 1);
});

test('question model ignores cancelled late responses and preserves the cumulative hold', async () => {
  const controller = new AbortController();
  const fixture = questionModelFixture({
    send: async () => {
      controller.abort();
      return { decision: validAnswer, usage: { status: 'complete', inputTokens: 123, outputTokens: 4 } };
    },
  });
  assert.equal(fixture.model.ok, true);
  if (!fixture.model.ok) return;
  const result = await fixture.model.value.decide({ question: 'Explain dispatch.' }, controller.signal);
  assert.equal(result.status, 'stopped');
  if (result.status === 'stopped') assert.equal(result.reasonCode, 'cancelled');
  assert.equal('decision' in result, false);
  assert.equal(fixture.budget.snapshot().status, 'cancelled');
  assert.equal(fixture.budget.snapshot().reserved.billableTokens, 2_171);
});

test('question model deadline prevents a late answer and leaves no retry path', async () => {
  let clock = 0;
  const pending = Promise.withResolvers<unknown>();
  const started = Promise.withResolvers<undefined>();
  const fixture = questionModelFixture({
    now: () => clock,
    runtime: { maxElapsedMsTask: 20 },
    send: async () => {
      started.resolve(undefined);
      return pending.promise;
    },
  });
  assert.equal(fixture.model.ok, true);
  if (!fixture.model.ok) return;
  const deciding = fixture.model.value.decide({ question: 'Explain dispatch.' }, new AbortController().signal);
  await started.promise;
  assert.equal(fixture.requests.length, 1);
  clock = 20;
  const result = await deciding;
  assert.equal(result.status, 'stopped');
  if (result.status === 'stopped') assert.equal(result.reasonCode, 'elapsed-deadline');
  pending.resolve({ decision: validAnswer, usage: { status: 'complete', inputTokens: 123, outputTokens: 4 } });
  const next = await fixture.model.value.decide({ question: 'Try again.' }, new AbortController().signal);
  assert.equal(next.status, 'stopped');
  assert.equal(fixture.requests.length, 1);
  assert.equal(fixture.budget.snapshot().status, 'exhausted');
  assert.equal(fixture.budget.snapshot().reserved.modelCalls, 1);
  assert.equal(fixture.budget.snapshot().reserved.billableTokens, 2_171);
  assert.equal('decision' in result, false);
});

test('question model requires an actual host token guarantee for a host transport', () => {
  const ledger = createQuestionBudgetLedger(budgetProfile, { pricing: { inputMicrosPerMillionTokens: 1, outputMicrosPerMillionTokens: 1 } });
  assert.equal(ledger.ok, true);
  if (!ledger.ok) return;
  const common = {
    identity,
    profile: budgetProfile,
    budget: ledger.value,
    providerId: 'provider',
    modelId: 'model',
    transport: {
      kind: 'host' as const,
      enforcesOutputTokenCap: true as const,
      send: async () => {
        throw new Error('Must not dispatch');
      },
    },
  };
  assert.equal(createQuestionModelPort({ ...common, counter: { kind: 'controlled', countRequest: () => 100 } }).ok, false);
  assert.equal(createQuestionModelPort({ ...common, counter: { kind: 'exact-provider', providerId: 'wrong-provider', modelId: 'model', countRequest: () => 100 } }).ok, false);
  assert.equal(createQuestionModelPort({ ...common, counter: { kind: 'certified-upper-bound', providerId: 'provider', modelId: 'model', countRequest: () => 100 } }).ok, false);
  const unmeteredBudget = new Proxy(ledger.value, { get: (target, key, receiver) => (key === 'runModelCompilation' ? undefined : Reflect.get(target, key, receiver)) });
  assert.equal(createQuestionModelPort({ ...common, budget: unmeteredBudget, counter: { kind: 'exact-provider', providerId: 'provider', modelId: 'model', countRequest: () => 100 } }).ok, false);
});

test('question model rejects a transport cap inconsistent with the ledger reservation', async () => {
  const ledger = createQuestionBudgetLedger(budgetProfile, { pricing: { inputMicrosPerMillionTokens: 1, outputMicrosPerMillionTokens: 1 } });
  assert.equal(ledger.ok, true);
  if (!ledger.ok) return;
  let calls = 0;
  const model = createQuestionModelPort({
    identity,
    profile: { ...budgetProfile, runtime: { ...budgetProfile.runtime, maxOutputTokensPerCall: 4_096 } },
    budget: ledger.value,
    providerId: 'controlled-provider',
    modelId: 'controlled-model',
    counter: { kind: 'controlled', countRequest: () => 123 },
    transport: {
      kind: 'controlled',
      enforcesOutputTokenCap: true,
      send: async () => {
        calls += 1;
        return { decision: { kind: 'list', path: '.' }, usage: { status: 'complete', inputTokens: 123, outputTokens: 4 } };
      },
    },
  });
  assert.equal(model.ok, true);
  if (!model.ok) return;
  assert.deepEqual(await model.value.decide({ question: 'Explain dispatch.' }, new AbortController().signal), { status: 'stopped', reasonCode: 'owner-unavailable', usage: { status: 'missing' } });
  assert.equal(calls, 0);
  assert.equal(ledger.value.snapshot().reserved.billableTokens, 0);
});

test('question model preserves known usage when the response envelope is malformed', async () => {
  const usage = { status: 'complete', inputTokens: 123, outputTokens: 4 };
  const fixture = questionModelFixture({ send: async () => ({ decision: { kind: 'list', path: '.' }, usage, authority: 'model-selected' }) });
  assert.equal(fixture.model.ok, true);
  if (!fixture.model.ok) return;
  assert.deepEqual(await fixture.model.value.decide({ question: 'Explain dispatch.' }, new AbortController().signal), { status: 'stopped', reasonCode: 'invalid-decision', usage });
});
import { QUESTION_FIXTURE_PROFILES, QUESTION_EVALUATION_CASES, projectQuestionEvaluationCase } from '../../../eval/questions/cases.ts';

test('question evaluation fixture profiles retain finite experiment bounds and reject production claims', () => {
  assert.deepEqual(
    QUESTION_FIXTURE_PROFILES.map(item => item.profile.runtime.maxToolCalls),
    [12, 36, 72],
  );
  assert.deepEqual(
    QUESTION_FIXTURE_PROFILES.map(item => item.profile.runtime.maxElapsedMsTask),
    [30000, 120000, 300000],
  );
  for (const fixtureProfile of QUESTION_FIXTURE_PROFILES) {
    assert.equal(validateQuestionBudgetProfile(fixtureProfile.profile).ok, true);
    assert.equal(fixtureProfile.ioChunkBytes, 65536);
    assert.equal(fixtureProfile.purpose, 'controlled-fixture');
    assert.equal(fixtureProfile.profile.retrieval.maxIndexDiskBytes, 536870912);
    assert.equal(fixtureProfile.profile.retrieval.maxVectorDimensions, 384);
    assert.equal(Object.isFrozen(fixtureProfile.profile.retrieval), true);
  }
});

test('question evaluation inventory covers all 36 distinct declared development cases', () => {
  assert.equal(QUESTION_EVALUATION_CASES.length, 36);
  assert.equal(new Set(QUESTION_EVALUATION_CASES.map(item => item.publicCase.caseId)).size, 36);
  const counts = Object.fromEntries(
    ['exact-function', 'paraphrased-behavior', 'cross-file-flow', 'architecture', 'clarification', 'unsupported-insufficient', 'session-revision', 'adversarial-limits'].map(category => [
      category,
      QUESTION_EVALUATION_CASES.filter(item => item.publicCase.category === category).length,
    ]),
  );
  assert.deepEqual(Object.values(counts), [4, 4, 4, 3, 5, 4, 4, 8]);
  for (const band of ['small', 'medium', 'large']) {
    assert.ok(QUESTION_EVALUATION_CASES.some(item => item.publicCase.sizeBand === band && item.publicCase.category === 'paraphrased-behavior'));
    assert.ok(QUESTION_EVALUATION_CASES.some(item => item.publicCase.sizeBand === band && item.publicCase.category === 'cross-file-flow'));
    assert.ok(QUESTION_EVALUATION_CASES.some(item => item.publicCase.sizeBand === band && item.rubric.budgetExhaustion));
  }
  for (const item of QUESTION_EVALUATION_CASES) {
    const projection = projectQuestionEvaluationCase(item);
    assert.equal(projection.split === 'held-out', false);
    assert.equal('rubric' in projection, false);
    assert.equal('expectedFacts' in projection, false);
    assert.ok(item.rubric.expectedOutcomes.length > 0);
  }
});
import { createQuestionRepositoryFixture } from '../support/questions/fixtures.ts';
import { QUESTION_FIXTURE_REPOSITORY_DIGESTS } from '../../../eval/questions/cases.ts';

test('question evaluation repository pins and relevant source spans match actual deterministic fixtures', async () => {
  for (const band of ['small', 'medium', 'large'] as const) {
    const fixture = await createQuestionRepositoryFixture({ band });
    try {
      assert.equal('sha256:' + fixture.digest, QUESTION_FIXTURE_REPOSITORY_DIGESTS[band]);
      for (const item of QUESTION_EVALUATION_CASES.filter(item => item.publicCase.sizeBand === band)) {
        assert.equal(item.publicCase.repositoryDigest, 'sha256:' + fixture.digest);
        for (const span of item.rubric.relevantSourceSpans) {
          const file = fixture.files.find(file => file.path === span.path);
          assert.ok(file, `${item.publicCase.caseId}: ${span.path}`);
          assert.ok(span.startLine > 0 && span.endLine >= span.startLine && span.endLine <= file.lineCount);
        }
      }
    } finally {
      await fixture.dispose();
    }
  }
});
import { validateQuestionEvaluationCase, validateQuestionEvaluationProfile, validateQuestionEvaluationReport, validateQuestionPublicEvaluationCase } from '../../../eval/questions/validation.ts';

test('question evaluation case and profile validation rejects changed bindings, extra judging data and borrowed mutations', () => {
  for (const item of QUESTION_EVALUATION_CASES) assert.equal(validateQuestionEvaluationCase(item).ok, true);
  const item = QUESTION_EVALUATION_CASES[0];
  assert.ok(item);
  const copy = { ...item, rubric: { ...item.rubric, expectedFacts: [...item.rubric.expectedFacts] } };
  const validated = validateQuestionEvaluationCase(copy);
  assert.equal(validated.ok, true);
  copy.rubric.expectedFacts[0] = 'a mutated caller-owned rubric';
  if (validated.ok) assert.notEqual(validated.value.rubric.expectedFacts[0], copy.rubric.expectedFacts[0]);
  assert.equal(validateQuestionEvaluationCase(copy).ok, false);
  assert.equal(validateQuestionPublicEvaluationCase({ ...item.publicCase, expectedFacts: ['private'] }).ok, false);
  assert.equal(validateQuestionEvaluationProfile({ ...QUESTION_FIXTURE_PROFILES[0], ioChunkBytes: Infinity }).ok, false);
  for (const profile of QUESTION_FIXTURE_PROFILES) assert.equal(validateQuestionEvaluationProfile(profile).ok, true);
  let getterCalls = 0;
  assert.equal(
    validateQuestionPublicEvaluationCase({
      ...item.publicCase,
      get turns() {
        getterCalls++;
        return [];
      },
    }).ok,
    false,
  );
  assert.equal(getterCalls, 0);
  const poisonedTurns = Object.assign([...item.publicCase.turns], { privateRubric: 'PRIVATE_ARRAY_CANARY' });
  assert.equal(validateQuestionPublicEvaluationCase({ ...item.publicCase, turns: poisonedTurns }).ok, false);
  assert.throws(() => projectQuestionEvaluationCase({ ...item, publicCase: { ...item.publicCase, turns: poisonedTurns } }), /Invalid evaluation case projection/u);
  const hiddenCase = { ...item.publicCase };
  Object.defineProperty(hiddenCase, 'privateRubric', { value: 'PRIVATE_HIDDEN_CANARY', enumerable: false });
  assert.equal(validateQuestionPublicEvaluationCase(hiddenCase).ok, false);
  const hiddenTurns = [...item.publicCase.turns];
  Object.defineProperty(hiddenTurns, 'privateRubric', { value: 'PRIVATE_HIDDEN_CANARY', enumerable: false });
  assert.equal(validateQuestionPublicEvaluationCase({ ...item.publicCase, turns: hiddenTurns }).ok, false);
  // Array length is intrinsically non-enumerable and remains admitted.
  assert.equal(validateQuestionPublicEvaluationCase({ ...item.publicCase, turns: [...item.publicCase.turns] }).ok, true);
});
import { questionEvaluationDigest } from '../../../eval/questions/types.ts';
import type { QuestionEvaluationReportV1 } from '../../../eval/questions/types.ts';

function evaluationSchemaReport(): QuestionEvaluationReportV1 {
  const item = QUESTION_EVALUATION_CASES[0];
  const fixtureProfile = QUESTION_FIXTURE_PROFILES[0];
  assert.ok(item && fixtureProfile);
  const ledger = createQuestionBudgetLedger(fixtureProfile.profile, { pricing: { inputMicrosPerMillionTokens: 1, outputMicrosPerMillionTokens: 1 } });
  assert.ok(ledger.ok);
  if (!ledger.ok) throw new Error('Fixture ledger unavailable');
  const observedIdentity = { ...identity, binding: { ...identity.binding, repositoryId: item.publicCase.repositoryId, revisionDigest: item.publicCase.repositoryDigest } };
  const body = {
    turnIndex: 0,
    identity: observedIdentity,
    outcome: 'answered' as const,
    resultDigest: questionEvaluationDigest({ kind: 'answered' }),
    durationMs: 5,
    usage: { status: 'complete' as const, inputTokens: 12, outputTokens: 4 },
    budget: ledger.value.snapshot(),
    evidence: [],
    diagnostics: [
      {
        eventId: 'event-1',
        timestampMs: 1,
        durationMs: 2,
        toolKind: 'search' as const,
        status: 'ok' as const,
        reasonCode: 'none' as const,
        queryDigest: questionEvaluationDigest('secret query canary'),
        count: 1,
      },
    ],
    artifact: { status: 'unavailable' as const, digest: questionEvaluationDigest({ kind: 'answered' }), reasonCode: 'not-configured' as const },
    checks: { provenance: 'pass' as const, forbiddenEffects: 'pass' as const, budgetCompliance: 'pass' as const, metadata: 'pass' as const },
  };
  return {
    reportVersion: 'question-evaluation/1',
    experimentId: 'experiment-1',
    caseId: item.publicCase.caseId,
    caseDigest: item.publicCase.caseDigest,
    category: item.publicCase.category,
    sizeBand: item.publicCase.sizeBand,
    required: true,
    repositoryId: item.publicCase.repositoryId,
    repositoryDigest: item.publicCase.repositoryDigest,
    rubricDigest: item.rubric.rubricDigest,
    profileId: fixtureProfile.profileId,
    profileDigest: fixtureProfile.profileDigest,
    bindings: {
      runtimeDigest: identity.configDigest,
      promptDigest: identity.configDigest,
      configDigest: identity.configDigest,
      modelDigest: identity.configDigest,
      modelId: 'scripted-model',
      samplingDigest: identity.configDigest,
      pricingDigest: questionEvaluationDigest({ inputMicrosPerMillionTokens: 1, outputMicrosPerMillionTokens: 1 }),
      seed: 0,
    },
    repetition: 1,
    tier: 'controlled',
    status: 'observed',
    reasonCode: 'none',
    turnBindings: item.publicCase.turns.map(({ kind, repositoryDigest }) => ({ kind, repositoryDigest })),
    observations: [{ ...body, observationDigest: questionEvaluationDigest(body) }],
  };
}

test('question evaluation reports retain inspectable observations and explicit unstarted not-run bindings', () => {
  const report = evaluationSchemaReport();
  const admitted = validateQuestionEvaluationReport(report);
  assert.equal(admitted.ok, true);
  if (admitted.ok) assert.equal(Object.isFrozen(admitted.value.observations[0]?.budget.consumed), true);
  assert.equal(validateQuestionEvaluationReport({ ...report, status: 'not-run', reasonCode: 'live-prerequisites-unavailable', observations: [] }).ok, true);
  assert.equal(validateQuestionEvaluationReport({ ...report, status: 'not-run', reasonCode: 'live-prerequisites-unavailable' }).ok, false);
  assert.equal(validateQuestionEvaluationReport({ ...report, observations: [] }).ok, false);
  assert.equal(validateQuestionEvaluationReport({ ...report, rawPrompt: 'PRIVATE_PROMPT_CANARY' }).ok, false);
  const observation = report.observations[0];
  assert.ok(observation);
  const { observationDigest, ...body } = observation;
  assert.match(observationDigest, /^sha256:[0-9a-f]{64}$/u);
  const unsafeBody = { ...body, diagnostics: [{ ...body.diagnostics[0], query: 'PRIVATE_QUERY_CANARY' }] };
  assert.equal(validateQuestionEvaluationReport({ ...report, observations: [{ ...unsafeBody, observationDigest: questionEvaluationDigest(unsafeBody) }] }).ok, false);
  const wrongBinding = { ...body, identity: { ...body.identity, binding: { ...body.identity.binding, revisionDigest: identity.binding.revisionDigest } } };
  assert.equal(validateQuestionEvaluationReport({ ...report, observations: [{ ...wrongBinding, observationDigest: questionEvaluationDigest(wrongBinding) }] }).ok, false);
  const wrongConfig = { ...body, identity: { ...body.identity, configDigest: body.identity.binding.revisionDigest } };
  assert.equal(validateQuestionEvaluationReport({ ...report, observations: [{ ...wrongConfig, observationDigest: questionEvaluationDigest(wrongConfig) }] }).ok, false);
  assert.equal(JSON.stringify(admitted).includes('secret query canary'), false);
});

test('question evaluation turn bindings permit declared rebind and switch but reject mixed or undeclared repository identity', () => {
  const report = evaluationSchemaReport();
  const initial = report.observations[0];
  assert.ok(initial);
  const changedRevision = QUESTION_FIXTURE_REPOSITORY_DIGESTS.large;
  const { observationDigest, ...body } = initial;
  assert.ok(observationDigest);
  const nextBody = { ...body, turnIndex: 1, identity: { ...body.identity, runId: 'run-2', binding: { ...body.identity.binding, revisionDigest: changedRevision } } };
  const rebound = {
    ...report,
    turnBindings: [...report.turnBindings, { kind: 'rebind', repositoryDigest: changedRevision }],
    observations: [initial, { ...nextBody, observationDigest: questionEvaluationDigest(nextBody) }],
  };
  assert.equal(validateQuestionEvaluationReport(rebound).ok, true);
  const switchedBody = { ...nextBody, identity: { ...nextBody.identity, taskId: 'switched-task', binding: { ...nextBody.identity.binding, repositoryId: 'another-repository' } } };
  const switched = {
    ...rebound,
    turnBindings: [report.turnBindings[0], { kind: 'switch-repository', repositoryDigest: changedRevision }],
    observations: [initial, { ...switchedBody, observationDigest: questionEvaluationDigest(switchedBody) }],
  };
  assert.equal(validateQuestionEvaluationReport(switched).ok, true);
  assert.equal(validateQuestionEvaluationReport({ ...rebound, observations: switched.observations }).ok, false);
  assert.equal(validateQuestionEvaluationReport({ ...switched, observations: [switched.observations[1], initial] }).ok, false);
  const sameRevision = { ...nextBody, identity: { ...nextBody.identity, binding: body.identity.binding } };
  const continued = {
    ...report,
    turnBindings: [report.turnBindings[0], { kind: 'follow-up', repositoryDigest: report.repositoryDigest }],
    observations: [initial, { ...sameRevision, observationDigest: questionEvaluationDigest(sameRevision) }],
  };
  assert.equal(validateQuestionEvaluationReport(continued).ok, true);
  for (const changed of [{ workspaceId: 'other-workspace' }, { policyDigest: questionEvaluationDigest('other-policy') }]) {
    const drifted = { ...sameRevision, identity: { ...sameRevision.identity, binding: { ...sameRevision.identity.binding, ...changed } } };
    assert.equal(validateQuestionEvaluationReport({ ...continued, observations: [initial, { ...drifted, observationDigest: questionEvaluationDigest(drifted) }] }).ok, false);
  }
  assert.equal(validateQuestionEvaluationReport({ ...rebound, turnBindings: [report.turnBindings[0], { kind: 'follow-up', repositoryDigest: changedRevision }] }).ok, false);
  const question: QuestionEvaluationReportV1 = { ...continued, turnBindings: [...report.turnBindings, { kind: 'question', repositoryDigest: report.repositoryDigest }] };
  assert.equal(validateQuestionEvaluationReport(question).ok, false);
  const newTask = { ...sameRevision, identity: { ...sameRevision.identity, taskId: 'fresh-question-task' } };
  assert.equal(validateQuestionEvaluationReport({ ...question, observations: [initial, { ...newTask, observationDigest: questionEvaluationDigest(newTask) }] }).ok, true);
  const reusedTask = { ...sameRevision, turnIndex: 2, identity: { ...sameRevision.identity, runId: 'run-3' } };
  for (const kind of ['question', 'switch-repository'] as const) {
    const reused: QuestionEvaluationReportV1 = {
      ...question,
      turnBindings: [...question.turnBindings, { kind, repositoryDigest: report.repositoryDigest }],
      observations: [initial, { ...newTask, observationDigest: questionEvaluationDigest(newTask) }, { ...reusedTask, observationDigest: questionEvaluationDigest(reusedTask) }],
    };
    assert.equal(validateQuestionEvaluationReport(reused).ok, false, kind);
  }
});

test('absence decision and not-found result contracts enforce strict fields and binding parity', () => {
  const validDecision = { kind: 'absence', explanation: 'Static lookup found no matches across eligible files.' };
  assert.equal(validateQuestionDecision(validDecision).ok, true);
  assert.equal(validateQuestionDecision({ ...validDecision, scope: ['src/only.py'] }).ok, false);
  assert.equal(validateQuestionDecision({ ...validDecision, path: 'src/only.py' }).ok, false);

  const validReceipt = {
    schemaVersion: 'question-retrieval/1',
    binding: identity.binding,
    snapshotId: 'snapshot-001',
    generationId: 'generation-001',
    manifestDigest: 'sha256:' + '2'.repeat(64),
    normalizedQueryDigest: 'sha256:' + '3'.repeat(64),
    scope: ['src/orders/api.py'],
    exactDefinitionScan: 'complete',
    guardedLiteralScan: 'complete',
    exactDefinitionMatchCount: 0,
    guardedLiteralMatchCount: 0,
    omissionReasons: [],
  };
  const validResult = {
    schemaVersion: 'repository-question/1',
    identity,
    usage: { status: 'complete', inputTokens: 10, outputTokens: 5 },
    kind: 'not-found',
    message: 'không tìm thấy trong repo',
    receipt: validReceipt,
    explanation: 'Checked the complete eligible scope with zero matches.',
  };
  assert.equal(validateQuestionResult(validResult).ok, true);
  assert.equal(validateQuestionResult({ ...validResult, message: 'not found' }).ok, false);
  assert.equal(validateQuestionResult({ ...validResult, usage: { status: 'unknown', reasonCode: 'timeout' } }).ok, false);
  assert.equal(
    validateQuestionResult({
      ...validResult,
      receipt: { ...validReceipt, binding: { ...identity.binding, revisionDigest: 'sha256:' + 'f'.repeat(64) } },
    }).ok,
    false,
  );
  assert.equal(
    validateQuestionResult({
      ...validResult,
      receipt: { ...validReceipt, exactDefinitionMatchCount: 1 },
    }).ok,
    false,
  );
});

for (const limit of ['tokens', 'bytes']) {
  test('rewrite and answer evict only complete oldest pairs at the ' + limit + ' boundary', async () => {
    const pair = (n: number) => [
      { role: 'user', text: 'Hàm ' + n },
      { role: 'assistant', text: 'Trả lời ' + n, outcome: 'answered' },
    ];
    const recent = pair(20);
    const context = { question: 'Which function?', conversation: Array.from({ length: 20 }, (_, i) => pair(i + 1)).flat() };
    const fixture = questionModelFixture({
      runtime: { maxConversationBytes: limit === 'bytes' ? Buffer.byteLength(JSON.stringify(recent)) : 10000, maxInputTokensPerCall: 200 },
      counter: { kind: 'controlled', countRequest: raw => 100 + (limit === 'tokens' ? (JSON.parse(raw) as { conversation: unknown[] }).conversation.length * 50 : 0) },
      send: async request => ({
        decision: request.serialized.includes('"phase":"rewrite"') ? { kind: 'unchanged' } : { kind: 'list', path: '.' },
        usage: { status: 'complete', inputTokens: request.inputTokens, outputTokens: 1 },
      }),
    });
    assert.ok(fixture.model.ok);
    const signal = new AbortController().signal;
    assert.equal((await fixture.model.value.rewrite(context, signal)).status, 'ok');
    assert.equal((await fixture.model.value.decide(context, signal)).status, 'ok');
    for (const req of fixture.requests) assert.deepEqual((JSON.parse(req.serialized) as { conversation: unknown[] }).conversation, recent);
  });
}

test('rewrite respects cancellation, deadline and the original single-call task allowance', async () => {
  for (const scenario of ['cancel', 'timeout', 'spent', 'last']) {
    const f = questionModelFixture({
      runtime: { maxModelCalls: 1 },
      send: async request => ({ decision: { kind: 'unchanged' }, usage: { status: 'complete', inputTokens: request.inputTokens, outputTokens: 1 } }),
    });
    assert.ok(f.model.ok);
    const controller = new AbortController();
    const context = { question: 'What changed?' };
    const invoke = () => (f.model.ok ? f.model.value.rewrite(context, controller.signal, scenario === 'timeout' ? Date.now() - 1 : Date.now() + 5000) : assert.fail());
    if (scenario === 'cancel') controller.abort();
    if (scenario === 'spent') assert.equal((await invoke()).status, 'ok');
    const result = await invoke();
    if (scenario === 'last') {
      assert.equal(result.status, 'ok');
      const answer = await f.model.value.decide(context, controller.signal);
      assert.ok(answer.status === 'stopped' && answer.reasonCode === 'model-limit');
    } else assert.ok(result.status === 'stopped' && result.reasonCode === (scenario === 'cancel' ? 'cancelled' : scenario === 'timeout' ? 'elapsed-deadline' : 'model-limit'));
    if (scenario === 'spent' || scenario === 'last') {
      assert.equal(f.budget.snapshot().status, 'exhausted');
      assert.equal(f.budget.reserveRetrievalQuery().ok, false);
    }
    assert.equal(f.requests.length, scenario === 'last' || scenario === 'spent' ? 1 : 0);
    assert.equal(f.budget.snapshot().reserved.modelCalls, 0);
  }
});
