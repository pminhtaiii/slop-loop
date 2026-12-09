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
  for (const ref of references)
    if (!entries.some(item => item.path === ref.path && item.startLine === ref.range.startLine && item.endLine === ref.range.endLine))
      entries.push({
        evidenceId: 'admitted-' + questionEvaluationDigest(ref).slice(7),
        path: ref.path,
        startLine: ref.range.startLine,
        endLine: ref.range.endLine,
        revisionDigest: ref.binding.revisionDigest,
        fileDigest: ref.originalByteDigest,
        excerptDigest: ref.excerptDigest,
      });
  return entries;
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
