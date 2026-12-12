/** Live evaluation helpers (held-out admission and turnUsage/pacing capture) extracted from runner.ts. */
import { randomUUID } from 'node:crypto';
import { realpath } from 'node:fs/promises';
import type { QuestionResultV1 } from '../../src/contracts/questions/contracts.ts';
import type { QuestionSourceReference } from '../../src/questions/graph-types.ts';
import { withRetrievalControl } from '../../src/questions/retrieval-control.ts';
import { createHeldOutBinding } from './held-out-loader.ts';
import { evaluationPayloadProtected, evaluationRecord, requireEvaluation, snapshotQuestionEvaluationData } from './runner-admission.ts';
import type { PreparedQuestionEvaluation } from './runner-admission.ts';
import { freezeQuestionEvaluation, questionEvaluationDigest } from './types.ts';
import type { QuestionEvaluationArtifactV1, QuestionEvaluationEvidenceV1, QuestionEvaluationReportV1, QuestionHeldOutBindingV1, QuestionTurnUsageV1 } from './types.ts';

export interface LiveRunTelemetry {
  readonly turnUsage?: QuestionTurnUsageV1;
  readonly rateLimitWaitMs?: number;
}

export function extractLiveRunTelemetry(run: Record<string, unknown>): LiveRunTelemetry {
  let turnUsage: QuestionTurnUsageV1 | undefined;
  let rateLimitWaitMs: number | undefined;
  if (run['turnUsage'] !== undefined) {
    const raw = evaluationRecord(snapshotQuestionEvaluationData(run['turnUsage']), ['status', 'calls', 'inputTokens', 'outputTokens']);
    requireEvaluation(
      raw['status'] === 'complete' &&
        typeof raw['calls'] === 'number' &&
        Number.isSafeInteger(raw['calls']) &&
        raw['calls'] >= 1 &&
        typeof raw['inputTokens'] === 'number' &&
        Number.isSafeInteger(raw['inputTokens']) &&
        raw['inputTokens'] >= 0 &&
        typeof raw['outputTokens'] === 'number' &&
        Number.isSafeInteger(raw['outputTokens']) &&
        raw['outputTokens'] >= 0 &&
        Number.isSafeInteger(raw['inputTokens'] + raw['outputTokens']),
    );
    turnUsage = Object.freeze({
      status: 'complete' as const,
      calls: raw['calls'] as number,
      inputTokens: raw['inputTokens'] as number,
      outputTokens: raw['outputTokens'] as number,
    });
  }
  if (run['rateLimitWaitMs'] !== undefined) {
    const wait = run['rateLimitWaitMs'];
    requireEvaluation(typeof wait === 'number' && Number.isSafeInteger(wait) && wait >= 0);
    rateLimitWaitMs = wait;
  }
  return Object.freeze({
    ...(turnUsage ? { turnUsage } : {}),
    ...(rateLimitWaitMs !== undefined ? { rateLimitWaitMs } : {}),
  });
}

export async function resolveHeldOutGate(
  prepared: PreparedQuestionEvaluation,
): Promise<{ readonly ok: true; readonly heldOutBinding?: QuestionHeldOutBindingV1 } | { readonly ok: false; readonly reasonCode: QuestionEvaluationReportV1['reasonCode'] }> {
  if (prepared.publicCase.value.split !== 'held-out') return { ok: true };
  if (!prepared.heldOutInputPort) return { ok: false, reasonCode: 'held-out-material-unavailable' };
  const loaded = await withRetrievalControl(
    prepared.control,
    () => prepared.heldOutInputPort?.load() ?? Promise.resolve({ status: 'unavailable' as const, reasonCode: 'held-out-material-unavailable' as const }),
    () => ({ status: 'unavailable' as const, reasonCode: 'held-out-material-unavailable' as const }),
  );
  if (loaded.status !== 'available') return { ok: false, reasonCode: loaded.reasonCode };
  if (prepared.heldOutIsolation !== true) return { ok: false, reasonCode: 'held-out-isolation-unavailable' };
  const matchesCase = loaded.cases.some(entry => entry.publicCase.caseId === prepared.publicCase.value.caseId && entry.publicCase.caseDigest === prepared.publicCase.value.caseDigest);
  if (!matchesCase) return { ok: false, reasonCode: 'held-out-material-unavailable' };
  return { ok: true, heldOutBinding: createHeldOutBinding(loaded) };
}

export function projectEvaluationEvidence(result: QuestionResultV1, references: readonly QuestionSourceReference[]): readonly QuestionEvaluationEvidenceV1[] {
  const entries: QuestionEvaluationEvidenceV1[] = [];
  if ('citations' in result)
    for (const citation of result.citations)
      if (!entries.some(item => item.evidenceId === citation.evidenceId))
        entries.push({
          evidenceId: citation.evidenceId,
          path: citation.path,
          startLine: citation.range.startLine,
          endLine: citation.range.endLine,
          revisionDigest: result.identity.binding.revisionDigest,
          fileDigest: citation.originalByteDigest,
          excerptDigest: citation.excerptDigest,
        });
  const issuedCount = entries.length;
  for (const ref of references) {
    const evidenceId = 'admitted-' + questionEvaluationDigest(ref).slice(7);
    if (!entries.some(item => item.evidenceId === evidenceId))
      entries.push({
        evidenceId,
        path: ref.path,
        startLine: ref.range.startLine,
        endLine: ref.range.endLine,
        revisionDigest: ref.binding.revisionDigest,
        fileDigest: ref.originalByteDigest,
        excerptDigest: ref.excerptDigest,
      });
  }
  // A different issued ID may cite the entire span. Suppress redundant
  // coordinates only after every issued ID has had access to the reference.
  const resolved = resolveIssuedRanges(result, entries);
  const issued = resolved.slice(0, issuedCount);
  return resolved.filter((span, index) => index < issuedCount || !issued.some(row => sameExcerpt(row, span) && row.startLine === span.startLine && row.endLine === span.endLine));
}

function sameExcerpt(left: QuestionEvaluationEvidenceV1, right: QuestionEvaluationEvidenceV1): boolean {
  return left.path === right.path && left.revisionDigest === right.revisionDigest && left.fileDigest === right.fileDigest && left.excerptDigest === right.excerptDigest;
}

/**
 * V1 has one row per issued ID. Recover a truncated first citation only from
 * one admitted source span in the same observation, never a hull of citations.
 * Also used on digest-bound legacy reports without mutating their evidence.
 */
export function resolveIssuedRanges(result: QuestionResultV1, entries: readonly QuestionEvaluationEvidenceV1[]): readonly QuestionEvaluationEvidenceV1[] {
  if (!('citations' in result) || result.citations.length < 2) return entries;
  const issued = new Set(result.citations.map(c => c.evidenceId));
  return entries.map(anchor => {
    if (!issued.has(anchor.evidenceId)) return anchor;
    const group = result.citations.filter(c => c.evidenceId === anchor.evidenceId);
    const first = group[0];
    if (!first || group.length < 2 || first.range.startLine !== anchor.startLine || first.range.endLine !== anchor.endLine) return anchor;
    if (
      anchor.revisionDigest !== result.identity.binding.revisionDigest ||
      group.some(c => c.path !== anchor.path || c.originalByteDigest !== anchor.fileDigest || c.excerptDigest !== anchor.excerptDigest)
    )
      return anchor;
    if (group.every(c => anchor.startLine <= c.range.startLine && anchor.endLine >= c.range.endLine)) return anchor;
    const candidates = entries.filter(span => span.startLine <= anchor.startLine && span.endLine >= anchor.endLine && sameExcerpt(span, anchor));
    const admitted = candidates.filter(span => /^admitted-[0-9a-f]{64}$/u.test(span.evidenceId) && !issued.has(span.evidenceId));
    const full = admitted[0];
    if (!full || admitted.length !== 1 || group.some(c => c.range.startLine < full.startLine || c.range.endLine > full.endLine)) return anchor;
    // V1 may have hidden a competing full reference behind another issued
    // row at the same coordinates. That row can veto recovery, never grant it.
    if (candidates.some(span => span.startLine < full.startLine || span.endLine > full.endLine)) return anchor;
    return { ...anchor, startLine: full.startLine, endLine: full.endLine };
  });
}

export async function retainEvaluationResult(
  prepared: PreparedQuestionEvaluation,
  roots: { readonly target: string; readonly artifact: string | null },
  result: QuestionResultV1,
  resultDigest: string,
  diagnostic: (event: unknown) => void,
): Promise<QuestionEvaluationArtifactV1> {
  requireEvaluation(prepared.policy);
  if (evaluationPayloadProtected(result, prepared.canaries)) return { status: 'unavailable', digest: resultDigest, reasonCode: 'protected-content' };
  if (prepared.policy.mode === 'digest-only') return { status: 'unavailable', digest: resultDigest, reasonCode: 'not-configured' };
  const bytes = Buffer.byteLength(JSON.stringify(result));
  if (bytes > prepared.policy.maxBytes) return { status: 'unavailable', digest: resultDigest, reasonCode: 'policy-denied' };
  try {
    requireEvaluation(prepared.retain && prepared.policy.root && (await realpath(prepared.policy.root)) === roots.artifact && (await realpath(roots.target)) === roots.target);
    const request = freezeQuestionEvaluation({ artifactId: 'result-' + randomUUID(), digest: resultDigest, bytes, result });
    const receiptRaw = await withRetrievalControl(
      prepared.control,
      control => prepared.retain?.(request, control) ?? Promise.resolve(null),
      () => null,
    );
    const receipt = evaluationRecord(receiptRaw, ['reference', 'digest', 'bytes', 'policyDigest']);
    requireEvaluation(
      typeof receipt['reference'] === 'string' &&
        /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/u.test(receipt['reference']) &&
        receipt['digest'] === resultDigest &&
        receipt['bytes'] === bytes &&
        receipt['policyDigest'] === prepared.policy.policyDigest &&
        !evaluationPayloadProtected(receipt, prepared.canaries),
    );
    return { status: 'retained', reference: receipt['reference'], digest: resultDigest, bytes, policyDigest: prepared.policy.policyDigest };
  } catch {
    diagnostic({ toolKind: 'session', status: 'failed', reasonCode: 'unavailable' });
    return { status: 'unavailable', digest: resultDigest, reasonCode: 'policy-denied' };
  }
}
