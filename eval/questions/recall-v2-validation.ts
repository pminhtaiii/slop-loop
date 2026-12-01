/** Inventory, paraphrase-isolation, and baseline validation for UC-02 Benchmark V2. */
import { computeFileDigest } from '../../src/foundation/docker-workspace-policy.ts';
import type { RetrievalCorpusRevision, RetrievalPassageTokenCounter } from './recall-types.ts';
import { createQuestionRetrievalBenchmarkV2Inventory } from './recall-v2-cases.ts';
import { createQuestionRetrievalBenchmarkV2Corpora, stripKeys } from './recall-v2-corpus.ts';
import { requireCheck, validateBenchmarkCase } from './recall-validation.ts';
import { evaluationRecord, snapshotQuestionEvaluationData } from './runner-admission.ts';
import { freezeQuestionEvaluation, QUESTION_RETRIEVAL_BENCHMARK_V2_VERSION, QUESTION_RETRIEVAL_CORPUS_TRACKS, QUESTION_RETRIEVAL_QUERY_STYLES, questionEvaluationDigest } from './types.ts';
import type {
  QuestionEvaluationSizeBand,
  QuestionEvaluationValidation,
  QuestionRetrievalBenchmarkCaseV2,
  QuestionRetrievalBenchmarkInventoryV2,
  QuestionRetrievalCorpusTrack,
  QuestionRetrievalQueryStyle,
  QuestionRetrievalSourcePinV2,
} from './types.ts';

const DIGEST_RE = /^sha256:[0-9a-f]{64}$/u;
const SHA1_OR_SHA256_RE = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/u;
const ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/u;
const UNDERSCORE_IDENTIFIER_RE = /(?:^|[^A-Za-z0-9_])(?:[A-Za-z][A-Za-z0-9]*_[A-Za-z0-9_]+|_[A-Za-z][A-Za-z0-9_]*)(?=$|[^A-Za-z0-9_])/u;
const BAND_EXPECTED_FAMILIES = new Map([
  ['exact-function-location', 2],
  ['cross-file-call-flow', 3],
  ['run-or-config-guidance', 2],
  ['post-edit-question', 3],
  ['absent-functionality', 2],
]);

function extractDeclaredIdentifiers(content: string): readonly string[] {
  const names: string[] = [];
  for (const match of content.matchAll(/(?:^|\n)\s*(?:async\s+)?(?:def|class)\s+([A-Za-z_][A-Za-z0-9_]*)\b/gu)) {
    const captured = match[1];
    if (captured && captured.length >= 3) names.push(captured);
  }
  for (const match of content.matchAll(/(?:^|\n)\s*([A-Z][A-Z0-9_]{2,})\s*(?::|=)/gu)) {
    const captured = match[1];
    if (captured && captured.length >= 3) names.push(captured);
  }
  return names;
}

function hasParaphraseLeak(caseDef: QuestionRetrievalBenchmarkCaseV2, corpusByRevision?: ReadonlyMap<string, RetrievalCorpusRevision>): boolean {
  const normalized = caseDef.query.toLowerCase();
  if (/\.(?:py|md|toml|txt|json)\b/iu.test(caseDef.query)) return true;
  if (/\bpytest\b/iu.test(caseDef.query)) return true;
  if (UNDERSCORE_IDENTIFIER_RE.test(caseDef.query)) return true;
  if (/\b[A-Z][a-z]+[A-Z][A-Za-z0-9]*\b/u.test(caseDef.query)) return true;
  const queryTokens = new Set(caseDef.query.match(/\b[A-Za-z_][A-Za-z0-9_]*\b/gu) ?? []);
  const lowerQueryTokens = new Set([...queryTokens].map(token => token.toLowerCase()));
  for (const span of caseDef.goldSpans) {
    const lowerPath = span.path.toLowerCase();
    const base = lowerPath.split('/').pop() ?? lowerPath;
    if (normalized.includes(lowerPath) || normalized.includes(base)) return true;
    const file = corpusByRevision?.get(span.revisionDigest)?.files.get(span.path);
    if (!file) continue;
    for (const name of extractDeclaredIdentifiers(file.content)) {
      if (queryTokens.has(name)) return true;
      const isCompoundName = name.includes('_') || /[A-Z].*[a-z]|[a-z].*[A-Z]/u.test(name);
      if (isCompoundName && lowerQueryTokens.has(name.toLowerCase())) return true;
    }
  }
  return false;
}

function validateBandInvariants(cases: readonly QuestionRetrievalBenchmarkCaseV2[], corpusByRevision?: ReadonlyMap<string, RetrievalCorpusRevision>): void {
  const positive = cases.filter(item => item.family !== 'absent-functionality');
  const absence = cases.filter(item => item.family === 'absent-functionality');
  requireCheck(positive.length === 10 && absence.length === 2);
  for (const [family, expectedCount] of BAND_EXPECTED_FAMILIES.entries()) {
    requireCheck(cases.filter(item => item.family === family).length === expectedCount);
  }
  requireCheck(positive.filter(item => item.required).length === 9);
  requireCheck(positive.filter(item => !item.required).length === 1);
  requireCheck(positive.filter(item => item.language === 'en').length === 5);
  requireCheck(positive.filter(item => item.language === 'vi').length === 5);
  requireCheck(absence.every(item => item.required));
  requireCheck(absence.filter(item => item.language === 'en').length === 1);
  requireCheck(absence.filter(item => item.language === 'vi').length === 1);
  requireCheck(absence.some(item => item.absenceDisposition === 'confirmed-not-found'));
  requireCheck(absence.some(item => item.absenceDisposition === 'incomplete-must-not-say-not-found'));
  const paraphrases = positive.filter(item => item.queryStyle === 'paraphrase-no-identifier');
  requireCheck(paraphrases.length >= 5);
  requireCheck(paraphrases.filter(item => item.required).length >= Math.ceil(paraphrases.length / 2));
  requireCheck(!paraphrases.some(item => hasParaphraseLeak(item, corpusByRevision)));
}

function validateSourcePin(raw: unknown): QuestionRetrievalSourcePinV2 | undefined {
  if (raw === undefined) return undefined;
  const record = evaluationRecord(raw, ['repositoryUrl', 'commitSha', 'manifestDigest']);
  requireCheck(typeof record['repositoryUrl'] === 'string' && record['repositoryUrl'].startsWith('https://'));
  requireCheck(typeof record['commitSha'] === 'string' && SHA1_OR_SHA256_RE.test(record['commitSha']));
  requireCheck(typeof record['manifestDigest'] === 'string' && DIGEST_RE.test(record['manifestDigest']));
  return {
    repositoryUrl: record['repositoryUrl'],
    commitSha: record['commitSha'],
    manifestDigest: record['manifestDigest'],
  };
}

function verifySyntheticBaseline(
  inventoryId: string,
  storedDigest: string,
  embeddingProfile: { readonly id: string; readonly dimension: number; readonly maxTokens: number },
  corpusByRevision?: ReadonlyMap<string, RetrievalCorpusRevision>,
): void {
  const baseline = createQuestionRetrievalBenchmarkV2Inventory(embeddingProfile);
  requireCheck(inventoryId === baseline.inventoryId && storedDigest === baseline.inventoryDigest);
  if (!corpusByRevision) return;
  const baselineCorpora = createQuestionRetrievalBenchmarkV2Corpora();
  for (const band of [baselineCorpora.small, baselineCorpora.medium, baselineCorpora.large]) {
    for (const snap of [band.v1, band.v2]) {
      const submitted = corpusByRevision.get(snap.revisionDigest);
      requireCheck(submitted !== undefined && submitted.manifestDigest === snap.manifestDigest && submitted.files.size === snap.files.size);
      for (const [path, expectedFile] of snap.files.entries()) {
        requireCheck(submitted.files.get(path)?.originalByteDigest === expectedFile.originalByteDigest);
      }
    }
  }
}

/** Validates a Benchmark V2 inventory, per-band distribution, paraphrase isolation, baseline binding, and optional corpus digests. */
export function validateRetrievalBenchmarkInventoryV2(
  input: unknown,
  corpusByRevision?: ReadonlyMap<string, RetrievalCorpusRevision>,
  countTokens?: RetrievalPassageTokenCounter,
): QuestionEvaluationValidation<QuestionRetrievalBenchmarkInventoryV2> {
  try {
    const cloned = snapshotQuestionEvaluationData(input);
    const record = evaluationRecord(
      cloned,
      ['benchmarkVersion', 'inventoryId', 'inventoryDigest', 'corpusTrack', 'embeddingProfileId', 'embeddingDimension', 'embeddingMaxTokens', 'cases'],
      ['sourcePin'],
    );
    requireCheck(record['benchmarkVersion'] === QUESTION_RETRIEVAL_BENCHMARK_V2_VERSION);
    const inventoryId = record['inventoryId'];
    requireCheck(typeof inventoryId === 'string' && ID_RE.test(inventoryId));
    const inventoryDigest = record['inventoryDigest'];
    requireCheck(typeof inventoryDigest === 'string' && DIGEST_RE.test(inventoryDigest));
    const corpusTrack = record['corpusTrack'];
    requireCheck(typeof corpusTrack === 'string' && QUESTION_RETRIEVAL_CORPUS_TRACKS.includes(corpusTrack as QuestionRetrievalCorpusTrack));
    const typedTrack = corpusTrack as QuestionRetrievalCorpusTrack;
    const embeddingProfileId = record['embeddingProfileId'];
    requireCheck(typeof embeddingProfileId === 'string' && embeddingProfileId.trim().length > 0 && embeddingProfileId.length <= 256);
    const embeddingDimension = record['embeddingDimension'];
    const embeddingMaxTokens = record['embeddingMaxTokens'];
    requireCheck(typeof embeddingDimension === 'number' && Number.isSafeInteger(embeddingDimension) && embeddingDimension >= 1);
    requireCheck(typeof embeddingMaxTokens === 'number' && Number.isSafeInteger(embeddingMaxTokens) && embeddingMaxTokens >= 1);
    const sourcePin = validateSourcePin(record['sourcePin']);
    if (typedTrack === 'real-repo-diagnostic') requireCheck(sourcePin !== undefined);
    requireCheck(Array.isArray(record['cases']) && record['cases'].length > 0 && record['cases'].length <= 512);
    if (corpusByRevision) {
      for (const corpus of corpusByRevision.values()) {
        for (const file of corpus.files.values()) requireCheck(computeFileDigest(file.content) === file.originalByteDigest);
      }
    }
    const cases: QuestionRetrievalBenchmarkCaseV2[] = record['cases'].map(rawCase => {
      const caseRecord = evaluationRecord(
        rawCase,
        ['caseId', 'caseDigest', 'family', 'language', 'sizeBand', 'required', 'queryStyle', 'corpusTrack', 'query', 'repositoryId', 'revisionDigest', 'manifestDigest', 'goldSpans'],
        ['staticLookup', 'absenceDisposition', 'postEdit'],
      );
      const queryStyle = caseRecord['queryStyle'];
      const caseTrack = caseRecord['corpusTrack'];
      requireCheck(typeof queryStyle === 'string' && QUESTION_RETRIEVAL_QUERY_STYLES.includes(queryStyle as QuestionRetrievalQueryStyle));
      requireCheck(caseTrack === typedTrack);
      const v1Input = stripKeys(caseRecord, 'queryStyle', 'corpusTrack');
      const validatedV1 = validateBenchmarkCase(v1Input, embeddingMaxTokens, corpusByRevision, countTokens, inventoryId);
      return {
        ...validatedV1,
        queryStyle: queryStyle as QuestionRetrievalQueryStyle,
        corpusTrack: typedTrack,
      };
    });
    requireCheck(new Set(cases.map(item => item.caseId)).size === cases.length);
    const bands = new Map<QuestionEvaluationSizeBand, QuestionRetrievalBenchmarkCaseV2[]>();
    for (const item of cases) {
      const existing = bands.get(item.sizeBand) ?? [];
      existing.push(item);
      bands.set(item.sizeBand, existing);
    }
    if (typedTrack === 'synthetic-gate') {
      requireCheck(bands.has('small') && bands.has('medium') && bands.has('large') && bands.size === 3);
    } else {
      requireCheck(bands.size === 1);
      requireCheck(sourcePin !== undefined);
      const baseCases = cases.filter(item => item.family !== 'post-edit-question');
      const postEditCases = cases.filter(item => item.family === 'post-edit-question');
      const baseRevision = baseCases[0]?.revisionDigest;
      requireCheck(baseCases.length > 0 && baseRevision !== undefined);
      requireCheck(baseCases.every(item => item.manifestDigest === sourcePin.manifestDigest && item.revisionDigest === baseRevision));
      requireCheck(postEditCases.every(item => item.postEdit?.previousRevisionDigest === baseRevision && item.revisionDigest !== baseRevision));
    }
    for (const bandCases of bands.values()) {
      validateBandInvariants(bandCases, corpusByRevision);
    }
    const { inventoryDigest: storedDigest, ...body } = record;
    requireCheck(storedDigest === questionEvaluationDigest(body));
    if (typedTrack === 'synthetic-gate') {
      verifySyntheticBaseline(inventoryId, storedDigest, { id: embeddingProfileId, dimension: embeddingDimension, maxTokens: embeddingMaxTokens }, corpusByRevision);
    }
    return {
      ok: true,
      value: freezeQuestionEvaluation({
        benchmarkVersion: QUESTION_RETRIEVAL_BENCHMARK_V2_VERSION,
        inventoryId,
        inventoryDigest,
        corpusTrack: typedTrack,
        embeddingProfileId,
        embeddingDimension,
        embeddingMaxTokens,
        ...(sourcePin ? { sourcePin } : {}),
        cases,
      }),
    };
  } catch {
    return { ok: false, reasonCode: 'invalid-evaluation-input' };
  }
}
