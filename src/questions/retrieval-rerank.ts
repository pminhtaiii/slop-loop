/** Stage 2 guarded-span fetch and within-lane cross-encoder reranking. */
import { isProtectedPath } from '../contracts/foundation/uc03.ts';
import type { QuestionRankedChunkV1, RepositoryOperationLimitsV1 } from '../contracts/questions/contracts.ts';
import { validateAdmittedSpan } from '../contracts/questions/validation.ts';
import { computeFileDigest, containsProtectedContent } from '../foundation/docker-workspace-policy.ts';
import type { QuestionRepositoryOperationControl } from '../foundation/repository-types.ts';
import { formatQuestionEmbeddingPassage } from './embedding-passage.ts';
import type { QuestionIndexFailure } from './index.ts';
import type { QuestionRerankerCandidate, QuestionRerankerPort } from './reranker.ts';
import type { QuestionRepositoryPort } from './repository.ts';
import { retrievalInterruption } from './retrieval-control.ts';
import { compareRankedCandidates } from './retrieval-ranking.ts';

export const DEFAULT_RERANK_TOP_N = 15;
export const MIN_RERANK_TOP_N = 5;
export const MAX_RERANK_TOP_N = 40;
export const DEFAULT_EXACT_LANE_ALPHA = 0.5;
export const DEFAULT_FILE_DIVERSITY_CAP = 2;
export const DEFAULT_FILE_DIVERSITY_PENALTY = 0.65;
export const MIN_FILE_DIVERSITY_CAP = 1;
export const MAX_FILE_DIVERSITY_CAP = 5;

export interface QuestionRerankPolicy {
  readonly exactLaneAlpha?: number;
  readonly fileDiversityCap?: number | null;
  readonly fileDiversityPenalty?: number;
}

export interface NormalizedQuestionRerankPolicy {
  readonly exactLaneAlpha: number;
  readonly fileDiversityCap?: number;
  readonly fileDiversityPenalty: number;
}

export const DEFAULT_RERANK_POLICY: NormalizedQuestionRerankPolicy = Object.freeze({
  exactLaneAlpha: DEFAULT_EXACT_LANE_ALPHA,
  fileDiversityCap: DEFAULT_FILE_DIVERSITY_CAP,
  fileDiversityPenalty: DEFAULT_FILE_DIVERSITY_PENALTY,
});

/** Validates Stage 2 policy; omitted fields keep locked Mục 5 defaults (0.5/2/0.65) unless explicitly disabled. */
export function validateRerankPolicy(input?: QuestionRerankPolicy): NormalizedQuestionRerankPolicy | undefined {
  if (input === undefined) return DEFAULT_RERANK_POLICY;
  if (!input || typeof input !== 'object' || Array.isArray(input)) return undefined;
  if (Object.keys(input).some(key => key !== 'exactLaneAlpha' && key !== 'fileDiversityCap' && key !== 'fileDiversityPenalty')) {
    return undefined;
  }
  const exactLaneAlpha = input.exactLaneAlpha === undefined ? DEFAULT_EXACT_LANE_ALPHA : input.exactLaneAlpha;
  const diversityDisabledByCap = input.fileDiversityCap === null;
  const fileDiversityCap = input.fileDiversityCap === undefined ? DEFAULT_FILE_DIVERSITY_CAP : diversityDisabledByCap ? undefined : input.fileDiversityCap;
  const fileDiversityPenalty = input.fileDiversityPenalty === undefined ? (diversityDisabledByCap ? 1 : DEFAULT_FILE_DIVERSITY_PENALTY) : input.fileDiversityPenalty;
  if (typeof exactLaneAlpha !== 'number' || !Number.isFinite(exactLaneAlpha) || exactLaneAlpha < 0 || exactLaneAlpha > 1) {
    return undefined;
  }
  if (fileDiversityCap !== undefined && (!Number.isSafeInteger(fileDiversityCap) || fileDiversityCap < MIN_FILE_DIVERSITY_CAP || fileDiversityCap > MAX_FILE_DIVERSITY_CAP)) {
    return undefined;
  }
  if (typeof fileDiversityPenalty !== 'number' || !Number.isFinite(fileDiversityPenalty) || fileDiversityPenalty <= 0 || fileDiversityPenalty > 1) {
    return undefined;
  }
  if (fileDiversityPenalty < 1 && fileDiversityCap === undefined) return undefined;
  return Object.freeze({
    exactLaneAlpha,
    fileDiversityPenalty,
    ...(fileDiversityCap !== undefined ? { fileDiversityCap } : {}),
  });
}

export type Stage2RerankResult = { readonly status: 'ok'; readonly ranked: readonly QuestionRankedChunkV1[] } | QuestionIndexFailure;

export interface RerankQuestionCandidatesInput {
  readonly candidates: readonly QuestionRankedChunkV1[];
  readonly queryText: string;
  readonly reranker: QuestionRerankerPort;
  readonly repository: Pick<QuestionRepositoryPort, 'readSpan'>;
  readonly repositoryLimits: RepositoryOperationLimitsV1;
  readonly control: QuestionRepositoryOperationControl;
  readonly isClosed: () => boolean;
  readonly policy?: QuestionRerankPolicy;
}

/** Reads verified spans via repository.readSpan (no SQLite persistence, no tool budget charge) and reranks within each lane. */
export async function rerankQuestionCandidates(input: RerankQuestionCandidatesInput): Promise<Stage2RerankResult> {
  const policy = validateRerankPolicy(input.policy);
  if (!policy) return { status: 'invalid', reasonCode: 'invalid-request' };
  if (input.candidates.length === 0) return { status: 'ok', ranked: Object.freeze([]) };
  const eligibleCandidates = input.candidates.filter(
    candidate => candidate.endLine - candidate.startLine + 1 <= input.repositoryLimits.maxSpanLines && candidate.normalizedByteLength <= input.repositoryLimits.maxSpanBytes,
  );
  if (eligibleCandidates.length === 0) {
    return {
      status: 'ok',
      ranked: Object.freeze(input.candidates.slice(0, 5).map((hit, i) => Object.freeze({ ...hit, rank: i + 1 }))),
    };
  }
  const rerankInputs: QuestionRerankerCandidate[] = [];

  for (const candidate of eligibleCandidates) {
    if (input.isClosed()) return { status: 'unavailable', reasonCode: 'store-unavailable' };
    const before = retrievalInterruption(input.control);
    if (before) return before;
    const work = input.control.work;
    if (work && (work.remaining('scannedFiles') < 1 || work.remaining('scannedBytes') < candidate.normalizedByteLength || work.remaining('returnedBytes') < candidate.normalizedByteLength)) {
      return { status: 'exhausted', reasonCode: 'scan-limit' };
    }

    const read = await input.repository.readSpan({ path: candidate.path, startLine: candidate.startLine, endLine: candidate.endLine }, input.control);
    const after = retrievalInterruption(input.control);
    if (after) return after;
    if (input.isClosed()) return { status: 'unavailable', reasonCode: 'store-unavailable' };

    if (read.status !== 'ok') {
      if (read.status === 'cancelled') return { status: 'cancelled', reasonCode: 'cancelled' };
      if (read.status === 'stale') return { status: 'stale', reasonCode: 'binding-mismatch' };
      if (read.status === 'exhausted') {
        return {
          status: 'exhausted',
          reasonCode: read.reasonCode === 'deadline' ? 'deadline' : 'scan-limit',
        };
      }
      return { status: 'unavailable', reasonCode: 'store-unavailable' };
    }

    const checkedSpan = validateAdmittedSpan(read.span, input.repositoryLimits);
    if (!checkedSpan.ok) return { status: 'stale', reasonCode: 'binding-mismatch' };
    const span = checkedSpan.value;
    if (
      span.path !== candidate.path ||
      span.identity.binding.revisionDigest !== candidate.revisionDigest ||
      isProtectedPath(span.path) ||
      containsProtectedContent(span.excerpt) ||
      span.range.startLine !== candidate.startLine ||
      span.range.endLine !== candidate.endLine ||
      span.originalByteDigest !== candidate.originalByteDigest ||
      span.excerptDigest !== candidate.excerptDigest ||
      computeFileDigest(span.excerpt) !== candidate.excerptDigest ||
      Buffer.byteLength(span.excerpt) !== candidate.normalizedByteLength ||
      span.truncation.kind !== 'none'
    ) {
      return { status: 'stale', reasonCode: 'binding-mismatch' };
    }

    rerankInputs.push({
      chunkId: candidate.chunkId,
      text: formatQuestionEmbeddingPassage({ path: candidate.path, excerpt: span.excerpt }),
    });
  }

  if (input.isClosed()) return { status: 'unavailable', reasonCode: 'store-unavailable' };
  const beforeScore = retrievalInterruption(input.control);
  if (beforeScore) return beforeScore;

  const scored = await input.reranker.score(input.queryText, rerankInputs, input.control.signal, input.control.deadlineEpochMs);
  const afterScore = retrievalInterruption(input.control);
  if (afterScore) return afterScore;
  if (input.isClosed()) return { status: 'unavailable', reasonCode: 'store-unavailable' };

  if (scored.status !== 'ok') {
    if (scored.status === 'cancelled') return { status: 'cancelled', reasonCode: 'cancelled' };
    if (scored.status === 'invalid') return { status: 'invalid', reasonCode: 'invalid-request' };
    return { status: 'unavailable', reasonCode: 'store-unavailable' };
  }

  if (!Array.isArray(scored.scores) || scored.scores.length !== eligibleCandidates.length) {
    return { status: 'invalid', reasonCode: 'invalid-request' };
  }

  const reranked: QuestionRankedChunkV1[] = [];
  for (let i = 0; i < eligibleCandidates.length; i++) {
    const candidate = eligibleCandidates[i];
    const score = scored.scores[i];
    if (!candidate || typeof score !== 'number' || !Number.isFinite(score) || score < -1 || score > 1) {
      return { status: 'invalid', reasonCode: 'invalid-request' };
    }
    const blended = candidate.lane === 'semantic' || policy.exactLaneAlpha === 1 ? score : Math.max(-1, Math.min(1, policy.exactLaneAlpha * score + (1 - policy.exactLaneAlpha) * candidate.score));
    reranked.push({ ...candidate, score: blended });
  }

  reranked.sort(compareRankedCandidates);
  if (policy.fileDiversityCap !== undefined && policy.fileDiversityPenalty < 1) {
    const fileCounts = new Map<string, number>();
    for (let i = 0; i < reranked.length; i++) {
      const candidate = reranked[i];
      if (!candidate) continue;
      const count = (fileCounts.get(candidate.path) ?? 0) + 1;
      fileCounts.set(candidate.path, count);
      if (count <= policy.fileDiversityCap) continue;
      const factor = policy.fileDiversityPenalty ** (count - policy.fileDiversityCap);
      const damped = candidate.score >= 0 ? candidate.score * factor : -1 + (candidate.score + 1) * factor;
      reranked[i] = { ...candidate, score: Math.max(-1, Math.min(1, damped)) };
    }
    reranked.sort(compareRankedCandidates);
  }

  return {
    status: 'ok',
    ranked: Object.freeze(reranked.slice(0, 5).map((hit, i) => Object.freeze({ ...hit, rank: i + 1 }))),
  };
}
