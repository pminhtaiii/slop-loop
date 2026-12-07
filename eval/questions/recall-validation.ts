/** Validation helpers for UC-02 retrieval benchmark inventories, ranked chunks and refresh evidence. */
import { isProtectedPath } from '../../src/contracts/foundation/uc03.ts';
import type { QuestionRankedChunkV1 } from '../../src/contracts/questions/contracts.ts';
import { isCanonicalRelativePath, MAX_QUESTION_CHUNK_LINES, MAX_QUESTION_CHUNK_NORMALIZED_BYTES } from '../../src/contracts/questions/validation/shared.ts';
import { computeFileDigest, containsProtectedContent } from '../../src/foundation/docker-workspace-policy.ts';
import { formatQuestionEmbeddingPassage } from '../../src/questions/embedding-passage.ts';
import { computeSourceManifestDigest, lineArray } from '../../src/foundation/question-repository-primitives.ts';
import { evaluationRecord, snapshotQuestionEvaluationData } from './runner-admission.ts';
import {
  freezeQuestionEvaluation,
  QUESTION_CASE_VERSION,
  QUESTION_RETRIEVAL_BENCHMARK_VERSION,
  QUESTION_RETRIEVAL_LANGUAGES,
  QUESTION_RETRIEVAL_SCENARIO_FAMILIES,
  questionEvaluationDigest,
} from './types.ts';
import type {
  QuestionEvaluationCategory,
  QuestionEvaluationProfileV1,
  QuestionEvaluationValidation,
  QuestionGoldSpanV1,
  QuestionIndexRefreshEvidenceV1,
  QuestionPublicEvaluationCaseV1,
  QuestionRetrievalBenchmarkCaseV1,
  QuestionRetrievalBenchmarkInventoryV1,
  QuestionRetrievalLanguage,
  QuestionRetrievalPostEditSpecV1,
  QuestionRetrievalScenarioFamily,
} from './types.ts';
import type { RetrievalCorpusRevision, RetrievalEmbeddingProfileSpec, RetrievalPassageTokenCounter } from './recall-types.ts';

const DIGEST_RE = /^sha256:[0-9a-f]{64}$/u;
const ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/u;
export const RECALL_THRESHOLD = 0.8 as const;

export function requireCheck(condition: unknown): asserts condition {
  if (!condition) throw new TypeError('Invalid retrieval evaluation input');
}

function compareText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function sortedStrings(values: readonly string[]): string[] {
  return [...values].sort(compareText);
}

function validateDigestValue(value: unknown): string {
  requireCheck(typeof value === 'string' && DIGEST_RE.test(value));
  return value;
}

function validateIdValue(value: unknown): string {
  requireCheck(typeof value === 'string' && ID_RE.test(value));
  return value;
}

function validatePositiveInt(value: unknown): number {
  requireCheck(typeof value === 'number' && Number.isSafeInteger(value) && value >= 1);
  return value;
}

function validateNonNegativeInt(value: unknown): number {
  requireCheck(typeof value === 'number' && Number.isSafeInteger(value) && value >= 0);
  return value;
}

function validatePathList(value: unknown): readonly string[] {
  requireCheck(Array.isArray(value) && value.length <= 4096);
  const items = value.map(item => {
    requireCheck(typeof item === 'string' && isCanonicalRelativePath(item));
    return item;
  });
  requireCheck(new Set(items).size === items.length);
  return items;
}

export function validateEmbeddingSpec(input: unknown): RetrievalEmbeddingProfileSpec {
  const record = evaluationRecord(input, ['id', 'digest', 'dimension', 'maxTokens']);
  requireCheck(typeof record['id'] === 'string' && record['id'].trim().length > 0 && record['id'].length <= 256);
  return {
    id: record['id'],
    digest: validateDigestValue(record['digest']),
    dimension: validatePositiveInt(record['dimension']),
    maxTokens: validatePositiveInt(record['maxTokens']),
  };
}

function extractNormalizedExcerpt(content: string, startLine: number, endLine: number): { readonly excerpt: string; readonly bytes: number } | undefined {
  const lines = lineArray(content.replace(/\r\n/gu, '\n'));
  if (endLine > lines.length) return undefined;
  const excerpt = lines.slice(startLine - 1, endLine).join('\n');
  return { excerpt, bytes: Buffer.byteLength(excerpt, 'utf8') };
}

export function validateGoldSpan(
  input: unknown,
  embeddingMaxTokens: number,
  corpusByRevision?: ReadonlyMap<string, RetrievalCorpusRevision>,
  countTokens?: RetrievalPassageTokenCounter,
): QuestionGoldSpanV1 {
  const record = evaluationRecord(input, ['revisionDigest', 'path', 'fileDigest', 'startLine', 'endLine', 'requiredForFamily']);
  const revisionDigest = validateDigestValue(record['revisionDigest']);
  const path = record['path'];
  requireCheck(typeof path === 'string' && isCanonicalRelativePath(path) && !isProtectedPath(path));
  const fileDigest = validateDigestValue(record['fileDigest']);
  const startLine = validatePositiveInt(record['startLine']);
  const endLine = validatePositiveInt(record['endLine']);
  requireCheck(startLine <= endLine && endLine - startLine + 1 <= MAX_QUESTION_CHUNK_LINES);
  requireCheck(typeof record['requiredForFamily'] === 'boolean');
  if (corpusByRevision) {
    const corpus = corpusByRevision.get(revisionDigest);
    requireCheck(corpus);
    const file = corpus.files.get(path);
    requireCheck(file && file.originalByteDigest === fileDigest && !containsProtectedContent(file.content));
    const sliced = extractNormalizedExcerpt(file.content, startLine, endLine);
    requireCheck(sliced && sliced.bytes > 0 && sliced.bytes <= MAX_QUESTION_CHUNK_NORMALIZED_BYTES);
    if (countTokens) {
      const tokens = countTokens({ kind: 'passage', text: formatQuestionEmbeddingPassage({ path, excerpt: sliced.excerpt }) });
      requireCheck(Number.isSafeInteger(tokens) && tokens >= 1 && tokens <= embeddingMaxTokens);
    }
  }
  return { revisionDigest, path, fileDigest, startLine, endLine, requiredForFamily: record['requiredForFamily'] };
}

function validatePostEditSpec(input: unknown): QuestionRetrievalPostEditSpecV1 {
  const record = evaluationRecord(input, ['previousRevisionDigest', 'expectedUnchangedPaths', 'expectedChangedPaths', 'expectedDeletedPaths']);
  return {
    previousRevisionDigest: validateDigestValue(record['previousRevisionDigest']),
    expectedUnchangedPaths: validatePathList(record['expectedUnchangedPaths']),
    expectedChangedPaths: validatePathList(record['expectedChangedPaths']),
    expectedDeletedPaths: validatePathList(record['expectedDeletedPaths']),
  };
}

function benchmarkCategoryForFamily(family: QuestionRetrievalScenarioFamily): QuestionEvaluationCategory {
  switch (family) {
    case 'exact-function-location':
      return 'exact-function';
    case 'cross-file-call-flow':
      return 'cross-file-flow';
    case 'run-or-config-guidance':
      return 'architecture';
    case 'absent-functionality':
      return 'unsupported-insufficient';
    case 'post-edit-question':
      return 'session-revision';
  }
}

/** Builds the canonical public-case projection and trusted caseDigest for a retrieval benchmark case. */
export function projectRetrievalBenchmarkPublicCase(caseDef: Omit<QuestionRetrievalBenchmarkCaseV1, 'caseDigest'>, fixtureSeed = 'uc02-retrieval-benchmark-v1'): QuestionPublicEvaluationCaseV1 {
  const publicBody: Omit<QuestionPublicEvaluationCaseV1, 'caseDigest'> = {
    caseVersion: QUESTION_CASE_VERSION,
    caseId: caseDef.caseId,
    split: 'development-regression',
    category: benchmarkCategoryForFamily(caseDef.family),
    sizeBand: caseDef.sizeBand,
    required: caseDef.required,
    repositoryId: caseDef.repositoryId,
    repositoryDigest: caseDef.revisionDigest,
    fixtureSeed,
    turns: [{ kind: 'question', text: caseDef.query, repositoryDigest: caseDef.revisionDigest }],
  };
  return freezeQuestionEvaluation({ ...publicBody, caseDigest: questionEvaluationDigest(publicBody) });
}

export function validateBenchmarkCase(
  input: unknown,
  embeddingMaxTokens: number,
  corpusByRevision?: ReadonlyMap<string, RetrievalCorpusRevision>,
  countTokens?: RetrievalPassageTokenCounter,
  fixtureSeed = 'uc02-retrieval-benchmark-v1',
): QuestionRetrievalBenchmarkCaseV1 {
  const record = evaluationRecord(
    input,
    ['caseId', 'caseDigest', 'family', 'language', 'sizeBand', 'required', 'query', 'repositoryId', 'revisionDigest', 'manifestDigest', 'goldSpans'],
    ['staticLookup', 'absenceDisposition', 'postEdit'],
  );
  const caseId = validateIdValue(record['caseId']);
  const caseDigest = validateDigestValue(record['caseDigest']);
  const family = record['family'];
  requireCheck(typeof family === 'string' && QUESTION_RETRIEVAL_SCENARIO_FAMILIES.includes(family as QuestionRetrievalScenarioFamily));
  const typedFamily = family as QuestionRetrievalScenarioFamily;
  const language = record['language'];
  requireCheck(typeof language === 'string' && QUESTION_RETRIEVAL_LANGUAGES.includes(language as QuestionRetrievalLanguage));
  const sizeBand = record['sizeBand'];
  requireCheck(sizeBand === 'small' || sizeBand === 'medium' || sizeBand === 'large');
  requireCheck(typeof record['required'] === 'boolean');
  const query = record['query'];
  requireCheck(typeof query === 'string' && query.trim().length > 0 && Buffer.byteLength(query, 'utf8') <= 1024);
  const repositoryId = validateIdValue(record['repositoryId']);
  const revisionDigest = validateDigestValue(record['revisionDigest']);
  const manifestDigest = validateDigestValue(record['manifestDigest']);
  if (corpusByRevision) {
    const corpus = corpusByRevision.get(revisionDigest);
    requireCheck(corpus && corpus.manifestDigest === manifestDigest);
    const computedManifest = computeSourceManifestDigest(
      [...corpus.files.entries()].map(([path, file]) => ({ path, originalByteDigest: file.originalByteDigest })).sort((a, b) => compareText(a.path, b.path)),
    );
    requireCheck(computedManifest === manifestDigest);
  }
  const staticLookup = record['staticLookup'];
  if (staticLookup !== undefined) requireCheck(typeof staticLookup === 'string' && staticLookup.trim().length > 0 && Buffer.byteLength(staticLookup, 'utf8') <= 256);
  requireCheck(Array.isArray(record['goldSpans']) && record['goldSpans'].length <= 128);
  const goldSpans = record['goldSpans'].map(item => validateGoldSpan(item, embeddingMaxTokens, corpusByRevision, countTokens));
  const tupleKeys = new Set(goldSpans.map(gold => JSON.stringify([gold.revisionDigest, gold.path, gold.fileDigest, gold.startLine, gold.endLine])));
  requireCheck(tupleKeys.size === goldSpans.length);
  requireCheck(goldSpans.every(gold => gold.revisionDigest === revisionDigest));

  const absenceDisposition = record['absenceDisposition'];
  const postEdit = record['postEdit'] === undefined ? undefined : validatePostEditSpec(record['postEdit']);
  if (typedFamily === 'absent-functionality') {
    requireCheck(goldSpans.length === 0);
    requireCheck(absenceDisposition === 'confirmed-not-found' || absenceDisposition === 'incomplete-must-not-say-not-found');
    if (absenceDisposition === 'confirmed-not-found') requireCheck(staticLookup !== undefined);
  } else {
    requireCheck(absenceDisposition === undefined && goldSpans.length > 0);
    if (typedFamily === 'post-edit-question') {
      requireCheck(postEdit !== undefined && postEdit.previousRevisionDigest !== revisionDigest);
    }
    if (record['required']) requireCheck(goldSpans.some(gold => gold.requiredForFamily));
  }
  const parsedCaseWithoutDigest: Omit<QuestionRetrievalBenchmarkCaseV1, 'caseDigest'> = {
    caseId,
    family: typedFamily,
    language: language as QuestionRetrievalLanguage,
    sizeBand,
    required: record['required'],
    query,
    repositoryId,
    revisionDigest,
    manifestDigest,
    ...(staticLookup === undefined ? {} : { staticLookup }),
    ...(absenceDisposition === undefined ? {} : { absenceDisposition: absenceDisposition as 'confirmed-not-found' | 'incomplete-must-not-say-not-found' }),
    goldSpans,
    ...(postEdit === undefined ? {} : { postEdit }),
  };
  requireCheck(caseDigest === projectRetrievalBenchmarkPublicCase(parsedCaseWithoutDigest, fixtureSeed).caseDigest);
  return {
    ...parsedCaseWithoutDigest,
    caseDigest,
  };
}

/** Validates a pinned UC-02 retrieval benchmark inventory and all five mandatory scenario families. */
export function validateRetrievalBenchmarkInventory(
  input: unknown,
  corpusByRevision?: ReadonlyMap<string, RetrievalCorpusRevision>,
  countTokens?: RetrievalPassageTokenCounter,
): QuestionEvaluationValidation<QuestionRetrievalBenchmarkInventoryV1> {
  try {
    const cloned = snapshotQuestionEvaluationData(input);
    const record = evaluationRecord(cloned, ['benchmarkVersion', 'inventoryId', 'inventoryDigest', 'embeddingProfileId', 'embeddingDimension', 'embeddingMaxTokens', 'cases']);
    requireCheck(record['benchmarkVersion'] === QUESTION_RETRIEVAL_BENCHMARK_VERSION);
    const inventoryId = validateIdValue(record['inventoryId']);
    const inventoryDigest = validateDigestValue(record['inventoryDigest']);
    const embeddingProfileId = record['embeddingProfileId'];
    requireCheck(typeof embeddingProfileId === 'string' && embeddingProfileId.trim().length > 0 && embeddingProfileId.length <= 256);
    const embeddingDimension = validatePositiveInt(record['embeddingDimension']);
    const embeddingMaxTokens = validatePositiveInt(record['embeddingMaxTokens']);
    requireCheck(Array.isArray(record['cases']) && record['cases'].length > 0 && record['cases'].length <= 512);
    if (corpusByRevision) {
      for (const corpus of corpusByRevision.values()) {
        for (const file of corpus.files.values()) requireCheck(computeFileDigest(file.content) === file.originalByteDigest);
      }
    }
    const cases = record['cases'].map(item => validateBenchmarkCase(item, embeddingMaxTokens, corpusByRevision, countTokens, inventoryId));
    requireCheck(new Set(cases.map(item => item.caseId)).size === cases.length);
    for (const family of QUESTION_RETRIEVAL_SCENARIO_FAMILIES) {
      if (family === 'absent-functionality') {
        const requiredAbsence = cases.filter(item => item.family === family && item.required);
        requireCheck(requiredAbsence.some(item => item.absenceDisposition === 'confirmed-not-found') && requiredAbsence.some(item => item.absenceDisposition === 'incomplete-must-not-say-not-found'));
      } else {
        requireCheck(cases.some(item => item.family === family && item.required && item.goldSpans.some(gold => gold.requiredForFamily)));
      }
    }
    const { inventoryDigest: storedDigest, ...body } = record;
    requireCheck(storedDigest === questionEvaluationDigest(body));
    return {
      ok: true,
      value: freezeQuestionEvaluation({
        benchmarkVersion: QUESTION_RETRIEVAL_BENCHMARK_VERSION,
        inventoryId,
        inventoryDigest,
        embeddingProfileId,
        embeddingDimension,
        embeddingMaxTokens,
        cases,
      }),
    };
  } catch {
    return { ok: false, reasonCode: 'invalid-evaluation-input' };
  }
}

export function validateRefreshEvidence(input: unknown): { readonly ok: true; readonly value: QuestionIndexRefreshEvidenceV1 | undefined } | { readonly ok: false } {
  if (input === undefined || input === null) return { ok: true, value: undefined };
  try {
    const record = evaluationRecord(snapshotQuestionEvaluationData(input), [
      'previousGenerationId',
      'generationId',
      'previousRevisionDigest',
      'revisionDigest',
      'unchangedPaths',
      'embeddedPaths',
      'deletedPaths',
      'reusedChunks',
      'vectorWrites',
    ]);
    const previousGenerationId = record['previousGenerationId'] === null ? null : validateIdValue(record['previousGenerationId']);
    const generationId = validateIdValue(record['generationId']);
    const previousRevisionDigest = validateDigestValue(record['previousRevisionDigest']);
    const revisionDigest = validateDigestValue(record['revisionDigest']);
    const unchangedPaths = validatePathList(record['unchangedPaths']);
    const embeddedPaths = validatePathList(record['embeddedPaths']);
    const deletedPaths = validatePathList(record['deletedPaths']);
    const reusedChunks = validateNonNegativeInt(record['reusedChunks']);
    const vectorWrites = validateNonNegativeInt(record['vectorWrites']);
    return { ok: true, value: { previousGenerationId, generationId, previousRevisionDigest, revisionDigest, unchangedPaths, embeddedPaths, deletedPaths, reusedChunks, vectorWrites } };
  } catch {
    return { ok: false };
  }
}

export function verifyRankedChunks(
  ranked: readonly QuestionRankedChunkV1[],
  caseDef: QuestionRetrievalBenchmarkCaseV1,
  profile: QuestionEvaluationProfileV1,
  embeddingProfile: RetrievalEmbeddingProfileSpec,
  corpus?: RetrievalCorpusRevision,
  countTokens?: RetrievalPassageTokenCounter,
): string | undefined {
  if (ranked.length > 5 || ranked.length > profile.profile.retrieval.maxChunks || ranked.length > profile.profile.retrieval.maxExactScanVectors) {
    return 'profile-limit-exceeded';
  }
  const seenIds = new Set<string>();
  for (const hit of ranked) {
    if (seenIds.has(hit.chunkId)) return 'duplicate-chunk';
    seenIds.add(hit.chunkId);
    if (hit.revisionDigest !== caseDef.revisionDigest) return 'stale-candidate';
    if (hit.endLine - hit.startLine + 1 > MAX_QUESTION_CHUNK_LINES || hit.normalizedByteLength > MAX_QUESTION_CHUNK_NORMALIZED_BYTES) return 'oversized-chunk';
    if (hit.embeddingInputTokens < 1 || hit.embeddingInputTokens > embeddingProfile.maxTokens) return 'embedding-token-limit';
    if (corpus) {
      if (corpus.manifestDigest !== caseDef.manifestDigest) return 'manifest-mismatch';
      const file = corpus.files.get(hit.path);
      if (!file || file.originalByteDigest !== hit.originalByteDigest) return 'source-digest-mismatch';
      const sliced = extractNormalizedExcerpt(file.content, hit.startLine, hit.endLine);
      if (!sliced) return 'out-of-file-hit';
      if (computeFileDigest(sliced.excerpt) !== hit.excerptDigest || sliced.bytes !== hit.normalizedByteLength) return 'source-bytes-mismatch';
      if (countTokens) {
        const minTokens = countTokens({ kind: 'passage', text: formatQuestionEmbeddingPassage({ path: hit.path, excerpt: sliced.excerpt }) });
        if (!Number.isSafeInteger(minTokens) || minTokens < 1 || hit.embeddingInputTokens < minTokens) return 'embedding-token-limit';
      }
    }
  }
  return undefined;
}

export function refreshMatches(
  caseDef: QuestionRetrievalBenchmarkCaseV1,
  refresh: QuestionIndexRefreshEvidenceV1 | undefined,
  ranked: readonly QuestionRankedChunkV1[],
  generationId: string,
): boolean {
  const spec = caseDef.postEdit;
  if (!spec || !refresh) return false;
  if (refresh.generationId !== generationId || refresh.previousGenerationId === refresh.generationId) return false;
  if (refresh.previousRevisionDigest !== spec.previousRevisionDigest || refresh.revisionDigest !== caseDef.revisionDigest) return false;
  if (refresh.reusedChunks < 1) return false;
  if (spec.expectedChangedPaths.length > 0 && refresh.vectorWrites < spec.expectedChangedPaths.length) return false;
  if (JSON.stringify(sortedStrings(refresh.unchangedPaths)) !== JSON.stringify(sortedStrings(spec.expectedUnchangedPaths))) return false;
  if (JSON.stringify(sortedStrings(refresh.embeddedPaths)) !== JSON.stringify(sortedStrings(spec.expectedChangedPaths))) return false;
  if (JSON.stringify(sortedStrings(refresh.deletedPaths)) !== JSON.stringify(sortedStrings(spec.expectedDeletedPaths))) return false;
  const deleted = new Set(spec.expectedDeletedPaths);
  return !ranked.some(hit => deleted.has(hit.path));
}
