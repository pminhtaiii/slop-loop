/** Stage 2 guarded-span fetch and within-lane cross-encoder reranking. */
import type { QuestionRankedChunkV1, RepositoryOperationLimitsV1 } from '../contracts/questions/contracts.ts';
import { validateAdmittedSpan } from '../contracts/questions/validation.ts';
import { computeFileDigest } from '../foundation/docker-workspace-policy.ts';
import type { QuestionRepositoryOperationControl } from '../foundation/repository-types.ts';
import type { QuestionIndexFailure } from './index.ts';
import type { QuestionRerankerCandidate, QuestionRerankerPort } from './reranker.ts';
import type { QuestionRepositoryPort } from './repository.ts';
import { retrievalInterruption } from './retrieval-control.ts';
import { compareRankedCandidates } from './retrieval-ranking.ts';

export const DEFAULT_RERANK_TOP_N = 15;
export const MIN_RERANK_TOP_N = 5;
export const MAX_RERANK_TOP_N = 40;

export type Stage2RerankResult = { readonly status: 'ok'; readonly ranked: readonly QuestionRankedChunkV1[] } | QuestionIndexFailure;

export interface RerankQuestionCandidatesInput {
  readonly candidates: readonly QuestionRankedChunkV1[];
  readonly queryText: string;
  readonly reranker: QuestionRerankerPort;
  readonly repository: Pick<QuestionRepositoryPort, 'readSpan'>;
  readonly repositoryLimits: RepositoryOperationLimitsV1;
  readonly control: QuestionRepositoryOperationControl;
  readonly isClosed: () => boolean;
}

/** Reads verified spans via repository.readSpan (no SQLite persistence, no tool budget charge) and reranks within each lane. */
export async function rerankQuestionCandidates(input: RerankQuestionCandidatesInput): Promise<Stage2RerankResult> {
  if (input.candidates.length === 0) return { status: 'ok', ranked: Object.freeze([]) };
  const rerankInputs: QuestionRerankerCandidate[] = [];

  for (const candidate of input.candidates) {
    if (input.isClosed()) return { status: 'unavailable', reasonCode: 'store-unavailable' };
    const before = retrievalInterruption(input.control);
    if (before) return before;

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
      text: `Path: ${candidate.path}\n${span.excerpt}`,
    });
  }

  const scored = await input.reranker.score(input.queryText, rerankInputs, input.control.signal);
  const afterScore = retrievalInterruption(input.control);
  if (afterScore) return afterScore;
  if (input.isClosed()) return { status: 'unavailable', reasonCode: 'store-unavailable' };

  if (scored.status !== 'ok') {
    if (scored.status === 'cancelled') return { status: 'cancelled', reasonCode: 'cancelled' };
    if (scored.status === 'invalid') return { status: 'invalid', reasonCode: 'invalid-request' };
    return { status: 'unavailable', reasonCode: 'store-unavailable' };
  }

  if (scored.scores.length !== input.candidates.length) {
    return { status: 'invalid', reasonCode: 'invalid-request' };
  }

  const reranked: QuestionRankedChunkV1[] = [];
  for (let i = 0; i < input.candidates.length; i++) {
    const candidate = input.candidates[i];
    const score = scored.scores[i];
    if (!candidate || typeof score !== 'number' || !Number.isFinite(score) || score < -1 || score > 1) {
      return { status: 'invalid', reasonCode: 'invalid-request' };
    }
    reranked.push({ ...candidate, score });
  }

  reranked.sort(compareRankedCandidates);
  return {
    status: 'ok',
    ranked: Object.freeze(reranked.slice(0, 5).map((hit, i) => Object.freeze({ ...hit, rank: i + 1 }))),
  };
}
