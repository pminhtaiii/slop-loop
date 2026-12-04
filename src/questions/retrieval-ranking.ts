/** 5-lane deterministic hybrid ranking combining exact symbol+path priorities, cosine similarity, and BM25 fusion. */
import type { QuestionRankedChunkV1, QuestionRetrievalLaneV1 } from '../contracts/questions/contracts.ts';
import type { QuestionIndexRow } from './index-types.ts';
import type { RecognizedQuestionSymbols } from './retrieval-symbols.ts';

export interface QuestionFusionWeights {
  readonly semantic: number;
  readonly lexical: number;
}

export const DEFAULT_FUSION_WEIGHTS: QuestionFusionWeights = Object.freeze({ semantic: 0.75, lexical: 0.25 });

/** Validates caller-supplied semantic/lexical weights; defaults to 75:25 when omitted. */
export function validateFusionWeights(input?: QuestionFusionWeights): QuestionFusionWeights | undefined {
  if (input === undefined) return DEFAULT_FUSION_WEIGHTS;
  if (
    !input ||
    typeof input !== 'object' ||
    Array.isArray(input) ||
    typeof input.semantic !== 'number' ||
    typeof input.lexical !== 'number' ||
    !Number.isFinite(input.semantic) ||
    !Number.isFinite(input.lexical) ||
    input.semantic < 0 ||
    input.semantic > 1 ||
    input.lexical < 0 ||
    input.lexical > 1 ||
    Math.abs(input.semantic + input.lexical - 1) > 1e-9
  ) {
    return undefined;
  }
  return Object.freeze({ semantic: input.semantic, lexical: input.lexical });
}

export interface RankQuestionChunksInput {
  readonly chunks: readonly QuestionIndexRow[];
  readonly queryVector: readonly number[];
  readonly symbols: Pick<RecognizedQuestionSymbols, 'simple' | 'qualified'>;
  readonly matchedPaths: ReadonlySet<string>;
  readonly lexicalMatches: ReadonlyMap<string, number>;
  readonly revisionDigest: string;
  readonly staticLookup?: string;
  readonly scope?: readonly string[];
  readonly fusionWeights?: QuestionFusionWeights;
  readonly topK?: number;
}

export interface RankQuestionChunksResult {
  readonly ranked: readonly QuestionRankedChunkV1[];
  readonly staticMatched: boolean;
}

const LANE_TIERS: Readonly<Record<QuestionRetrievalLaneV1, number>> = {
  'exact-symbol-path': 4,
  'exact-qualified': 3,
  'exact-simple': 2,
  'exact-path': 1,
  semantic: 0,
};

/** Deterministic comparator matching the contract ranking invariant across 5 lanes and tie-breakers. */
export function compareRankedCandidates(a: QuestionRankedChunkV1, b: QuestionRankedChunkV1): number {
  return (
    LANE_TIERS[b.lane] - LANE_TIERS[a.lane] ||
    b.score - a.score ||
    (a.path < b.path ? -1 : a.path > b.path ? 1 : 0) ||
    a.startLine - b.startLine ||
    a.endLine - b.endLine ||
    (a.chunkId < b.chunkId ? -1 : a.chunkId > b.chunkId ? 1 : 0)
  );
}

function cosineSimilarity(chunkVector: readonly number[], queryVector: readonly number[]): number {
  const dot = chunkVector.reduce((sum, value, i) => sum + value * (queryVector[i] ?? 0), 0);
  const chunkNorm = chunkVector.reduce((sum, value) => sum + value * value, 0);
  const queryNorm = queryVector.reduce((sum, value) => sum + value * value, 0);
  const denom = Math.sqrt(chunkNorm * queryNorm);
  if (denom === 0) return 0;
  return Math.max(-1, Math.min(1, dot / denom));
}

function normalizedLexicalScore(rawBm25: number | undefined): number {
  if (rawBm25 === undefined || !Number.isFinite(rawBm25)) return 0;
  const magnitude = Math.max(0, -rawBm25);
  return magnitude > 0 ? magnitude / (1 + magnitude) : 0;
}

/** Ranks candidate chunks across 5 priority lanes with weighted cosine + normalized BM25 fusion in the semantic lane. */
export function rankQuestionChunks(input: RankQuestionChunksInput): RankQuestionChunksResult {
  const weights = validateFusionWeights(input.fusionWeights);
  if (!weights) throw new TypeError('Invalid fusion weights');
  const topK = input.topK ?? 5;
  if (!Number.isSafeInteger(topK) || topK < 1) throw new TypeError('Invalid topK');

  const candidates: QuestionRankedChunkV1[] = [];
  const seen = new Set<string>();
  let staticMatched = false;
  const hasLexical = input.lexicalMatches.size > 0;

  for (const row of input.chunks) {
    if (
      input.staticLookup &&
      input.scope?.includes(row.metadata.path) &&
      row.metadata.kind === 'definition' &&
      (input.staticLookup.includes('.') ? row.metadata.qualifiedSymbolName === input.staticLookup : row.metadata.symbolName === input.staticLookup)
    ) {
      staticMatched = true;
    }
    if (seen.has(row.metadata.chunkId)) continue;
    seen.add(row.metadata.chunkId);

    const cosine = cosineSimilarity(row.vector, input.queryVector);
    const isDefinition = row.metadata.kind === 'definition';
    const isQualified = isDefinition && input.symbols.qualified.has(row.metadata.qualifiedSymbolName ?? '');
    const isSimple = isDefinition && input.symbols.simple.has(row.metadata.symbolName ?? '');
    const isPath = input.matchedPaths.has(row.metadata.path);
    const lane: QuestionRetrievalLaneV1 = (isQualified || isSimple) && isPath ? 'exact-symbol-path' : isQualified ? 'exact-qualified' : isSimple ? 'exact-simple' : isPath ? 'exact-path' : 'semantic';

    const score =
      lane === 'semantic' && hasLexical ? Math.max(-1, Math.min(1, weights.semantic * cosine + weights.lexical * normalizedLexicalScore(input.lexicalMatches.get(row.metadata.chunkId)))) : cosine;

    candidates.push({
      chunkId: row.metadata.chunkId,
      lane,
      rank: 1,
      score,
      path: row.metadata.path,
      revisionDigest: input.revisionDigest,
      originalByteDigest: row.metadata.originalByteDigest,
      excerptDigest: row.metadata.excerptDigest,
      startLine: row.metadata.startLine,
      endLine: row.metadata.endLine,
      normalizedByteLength: row.metadata.normalizedByteLength,
      embeddingInputTokens: row.embeddingInputTokens,
    });
  }

  candidates.sort(compareRankedCandidates);

  // Keep only the highest-priority / highest-scoring candidate for any identical line span (e.g. class + method overlap).
  const deduplicated: QuestionRankedChunkV1[] = [];
  const seenSpans = new Set<string>();
  for (const candidate of candidates) {
    const spanKey = `${candidate.path}:${candidate.startLine}:${candidate.endLine}`;
    if (seenSpans.has(spanKey)) continue;
    seenSpans.add(spanKey);
    deduplicated.push(candidate);
    if (deduplicated.length === topK) break;
  }

  return {
    ranked: Object.freeze(deduplicated.map((hit, i) => Object.freeze({ ...hit, rank: i + 1 }))),
    staticMatched,
  };
}
