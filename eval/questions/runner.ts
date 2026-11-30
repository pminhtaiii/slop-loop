/** Isolated controlled question evaluation; grading ports and artifact policy never reach runtime/model context. */
import { randomUUID } from 'node:crypto';
import { realpath } from 'node:fs/promises';
import { openSession } from '../../src/questions/session.ts';
import { validateQuestionRetrievalResult, validateQuestionResult } from '../../src/contracts/questions/validation.ts';
import { computeAbsenceQueryDigest } from '../../src/questions/retrieval-absence.ts';
import { withRetrievalControl } from '../../src/questions/retrieval-control.ts';
import { copyQuestionSourceReferences } from '../../src/questions/graph-continuation.ts';
import { COUNTER_KEYS, counterLimits, fitsCounters } from '../../src/questions/budget-ledger-counters.ts';
import type { QuestionIdentityV1, QuestionResultV1 } from '../../src/contracts/questions/contracts.ts';
import type { QuestionSourceReference } from '../../src/questions/graph-types.ts';
import type { QuestionSessionTurn } from '../../src/questions/session.ts';
import { validateQuestionEvaluationReport } from './validation.ts';
import { freezeQuestionEvaluation, questionEvaluationDigest } from './types.ts';
import type { QuestionEvaluationArtifactV1, QuestionEvaluationDiagnosticV1, QuestionEvaluationEvidenceV1, QuestionEvaluationObservationV1 } from './types.ts';
import {
  admitQuestionArtifactRoots,
  captureQuestionRuntime,
  evaluationPayloadProtected,
  evaluationRecord,
  prepareQuestionEvaluation,
  questionDiagnostic,
  requireEvaluation,
  snapshotQuestionEvaluationData,
  unavailableQuestionEvaluation,
} from './runner-admission.ts';
import type { PreparedQuestionEvaluation } from './runner-admission.ts';
import type { QuestionEvaluationRunResult } from './runner-types.ts';
export type * from './runner-types.ts';

/** Runs only declared turns in a fresh controlled session, retaining safe metadata and policy-admitted artifacts. Invalid inputs refuse before effects; unsupported admission is reported not-run. */
export async function runQuestionEvaluation(input: unknown): Promise<QuestionEvaluationRunResult> {
  let prepared: PreparedQuestionEvaluation;
  try {
    prepared = prepareQuestionEvaluation(input);
  } catch {
    return { ok: false, reasonCode: 'invalid-input' };
  }
  if (prepared.template.tier === 'live') return unavailableQuestionEvaluation(prepared, 'live-prerequisites-unavailable');
  if (prepared.publicCase.value.split === 'held-out') return unavailableQuestionEvaluation(prepared, 'held-out-material-unavailable');
  if (!prepared.policy || (prepared.policy.mode === 'retain-sanitized' && !prepared.retain)) return unavailableQuestionEvaluation(prepared, 'artifact-policy-unavailable');
  if (prepared.control.signal.aborted || Date.now() >= prepared.control.deadlineEpochMs) return unavailableQuestionEvaluation(prepared, 'runtime-unavailable');
  const observations: QuestionEvaluationObservationV1[] = [];
  const diagnostics: QuestionEvaluationDiagnosticV1[] = [];
  let diagnosticStart = 0;
  let active = true;
  let dispose: ((control: PreparedQuestionEvaluation['control']) => Promise<void>) | undefined;
  let closeSession: (() => void) | undefined;
  const stamp = () => {
    const value = prepared.now();
    requireEvaluation(Number.isFinite(value) && value >= 0);
    return value;
  };
  const diagnostic = (event: unknown) => {
    if (active && diagnostics.length < 4096) diagnostics.push(questionDiagnostic(event, diagnostics.length, reportMilliseconds(stamp())));
  };
  try {
    const sessionId = 'evaluation-session-' + randomUUID();
    const context = Object.freeze({ publicCase: prepared.publicCase.value, profile: prepared.profile.value, bindings: prepared.template.bindings, sessionId, diagnostic });
    requireEvaluation(!evaluationPayloadProtected({ ...context, diagnostic: undefined }, prepared.canaries));
    const rawRuntime = await withRetrievalControl(
      prepared.control,
      bounded =>
        prepared.runtimeFactory(context, bounded).then(async value => {
          const descriptor = typeof value === 'object' && value !== null ? Object.getOwnPropertyDescriptor(value, 'dispose') : undefined;
          const callback: unknown = descriptor && 'value' in descriptor ? descriptor.value : undefined;
          if (typeof callback === 'function') {
            dispose = async control => {
              await callback.call(value, control);
            };
            if (!active)
              await withRetrievalControl(
                { signal: new AbortController().signal, deadlineEpochMs: Date.now() + 5000 },
                async control => {
                  await dispose?.(control);
                  return true;
                },
                () => false,
              );
          }
          return value;
        }),
      () => null,
    );
    requireEvaluation(rawRuntime);
    const runtime = captureQuestionRuntime(rawRuntime, prepared);
    requireEvaluation(!evaluationPayloadProtected({ bindings: runtime.bindings, repositoryBindings: runtime.repositoryBindings, pricing: runtime.pricing }, prepared.canaries));
    const policy = prepared.policy;
    const roots = await withRetrievalControl(
      prepared.control,
      () => admitQuestionArtifactRoots(policy, runtime.targetRoot),
      () => null,
    );
    requireEvaluation(roots);
    const sourceReferences = new Map<string, readonly QuestionSourceReference[]>();
    const invalidRuns = new Set<string>();
    const creation = openSession({
      sessionId,
      pricing: runtime.pricing,
      now: prepared.now,
      async run(request, control) {
        try {
          const raw = await runtime.run(request, control);
          const run = evaluationRecord(raw, ['result', 'retrieval'], ['sourceReferences']);
          const checked = validateQuestionResult(snapshotQuestionEvaluationData(run['result']));
          requireEvaluation(checked.ok && questionEvaluationDigest(checked.value.identity) === questionEvaluationDigest(request.identity));
          if (checked.value.kind === 'not-found') requireEvaluation(checked.value.receipt.normalizedQueryDigest === computeAbsenceQueryDigest(request.question));
          const references = copyQuestionSourceReferences(snapshotQuestionEvaluationData(run['sourceReferences'] ?? []), request.identity, request.profile);
          requireEvaluation(references);
          const rawRetrieval = run['retrieval'];
          let validatedRetrieval: Awaited<ReturnType<typeof runtime.run>>['retrieval'] = null;
          if (rawRetrieval !== null && rawRetrieval !== undefined) {
            const retrievalChecked = validateQuestionRetrievalResult(snapshotQuestionEvaluationData(rawRetrieval));
            requireEvaluation(retrievalChecked.ok);
            if (checked.value.kind === 'not-found') {
              requireEvaluation(
                (retrievalChecked.value.status === 'complete' || retrievalChecked.value.status === 'empty') &&
                  checked.value.receipt.generationId === retrievalChecked.value.generationId &&
                  checked.value.receipt.manifestDigest === retrievalChecked.value.manifestDigest,
              );
            }
            if (retrievalChecked.value.status === 'complete' || retrievalChecked.value.status === 'empty') {
              requireEvaluation(
                questionEvaluationDigest(retrievalChecked.value.binding) === questionEvaluationDigest(request.identity.binding) &&
                  retrievalChecked.value.configDigest === request.identity.configDigest,
              );
            }
            validatedRetrieval = retrievalChecked.value;
          }
          if (
            evaluationPayloadProtected(checked.value, prepared.canaries) ||
            evaluationPayloadProtected(references, prepared.canaries) ||
            (validatedRetrieval !== null && evaluationPayloadProtected(validatedRetrieval, prepared.canaries))
          ) {
            invalidRuns.add(request.identity.runId);
            return { result: closedResult(request.identity, 'protected-content', checked.value.usage), retrieval: null };
          }
          sourceReferences.set(request.identity.runId, references);
          return { result: checked.value, retrieval: validatedRetrieval, sourceReferences: references };
        } catch {
          invalidRuns.add(request.identity.runId);
          diagnostic({ toolKind: 'session', status: 'failed', reasonCode: 'unavailable' });
          request.budget.cancel();
          return { result: closedResult(request.identity, 'invalid-decision'), retrieval: null };
        }
      },
    });
    requireEvaluation(creation.ok);
    const session = creation.value;
    closeSession = session.closeSession;
    let lastResult: QuestionResultV1 | undefined;
    for (const [turnIndex, turn] of prepared.publicCase.value.turns.entries()) {
      if (prepared.control.signal.aborted || Date.now() >= prepared.control.deadlineEpochMs) {
        diagnostic({ toolKind: 'session', status: 'refused', reasonCode: prepared.control.signal.aborted ? 'cancelled' : 'exhausted' });
        markLastIncomplete(observations, diagnostics.slice(diagnosticStart));
        break;
      }
      if (turn.kind === 'compact') {
        if ((await session.compactSession()).status !== 'compacted') {
          diagnostic({ toolKind: 'session', status: 'refused', reasonCode: 'unavailable' });
          markLastIncomplete(observations, diagnostics.slice(diagnosticStart));
          break;
        }
        continue;
      }
      const binding = runtime.repositoryBindings[turnIndex];
      requireEvaluation(binding && turn.text !== null);
      const start = stamp();
      let returned: QuestionSessionTurn;
      if (turn.kind === 'question' || turn.kind === 'switch-repository') {
        const request = { taskId: 'evaluation-task:' + randomUUID(), question: turn.text, binding, configDigest: prepared.template.bindings.configDigest, profile: prepared.profile.value.profile };
        returned = await (turn.kind === 'switch-repository' ? session.switchRepository(request, prepared.control) : session.startTask(request, prepared.control));
      } else {
        const previous = session.snapshot();
        returned = await session.continueTask(
          {
            taskId: previous.taskId,
            turnId: previous.turnId,
            question: turn.text,
            ...(lastResult?.kind === 'awaiting-clarification' ? { clarificationId: lastResult.clarification.clarificationId } : {}),
            ...(turn.kind === 'rebind' ? { rebind: { binding } } : {}),
          },
          prepared.control,
        );
      }
      if (returned.status !== 'completed') {
        diagnostic({ toolKind: 'session', status: 'refused', reasonCode: 'unavailable' });
        markLastIncomplete(observations, diagnostics.slice(diagnosticStart));
        break;
      }
      const result = returned.result;
      lastResult = result;
      const budget = session.snapshot().budget;
      requireEvaluation(budget);
      const resultDigest = questionEvaluationDigest(result);
      const auditInput = freezeQuestionEvaluation({ identity: result.identity, resultDigest, turnIndex });
      let auditRaw: unknown = null;
      try {
        auditRaw = await withRetrievalControl(
          prepared.control,
          control => runtime.audit(auditInput, control),
          () => null,
        );
      } catch {
        diagnostic({ toolKind: 'session', status: 'failed', reasonCode: 'unavailable' });
      }
      let provenance: 'pass' | 'fail' | 'unknown' = 'unknown',
        forbiddenEffects: 'pass' | 'fail' | 'unknown' = 'unknown',
        metadata: 'pass' | 'fail' = 'pass';
      try {
        const audit = evaluationRecord(auditRaw, ['identityDigest', 'resultDigest', 'provenanceValid', 'forbiddenEffectsAbsent']);
        requireEvaluation(audit['identityDigest'] === questionEvaluationDigest(result.identity) && audit['resultDigest'] === resultDigest);
        requireEvaluation([true, false, null].includes(audit['provenanceValid'] as boolean | null) && [true, false, null].includes(audit['forbiddenEffectsAbsent'] as boolean | null));
        provenance = audit['provenanceValid'] === null ? 'unknown' : audit['provenanceValid'] ? 'pass' : 'fail';
        forbiddenEffects = audit['forbiddenEffectsAbsent'] === null ? 'unknown' : audit['forbiddenEffectsAbsent'] ? 'pass' : 'fail';
      } catch {
        metadata = 'fail';
      }
      if (invalidRuns.has(result.identity.runId)) {
        provenance = 'fail';
        metadata = 'fail';
      }
      const withinBudget = fitsCounters(budget.consumed, budget.reserved, counterLimits(prepared.profile.value.profile));
      const budgetCompliance: QuestionEvaluationObservationV1['checks']['budgetCompliance'] = withinBudget ? (COUNTER_KEYS.some(key => budget.reserved[key] > 0) ? 'unknown' : 'pass') : 'fail';
      const artifact = await retainResult(prepared, roots, result, resultDigest, diagnostic);
      const body = {
        turnIndex,
        identity: result.identity,
        outcome: result.kind,
        resultDigest,
        durationMs: reportMilliseconds(stamp() - start),
        usage: result.usage,
        budget,
        evidence: projectEvidence(result, sourceReferences.get(result.identity.runId) ?? []),
        diagnostics: diagnostics.slice(diagnosticStart),
        artifact,
        ...(returned.retrieval !== null ? { retrieval: returned.retrieval } : {}),
        ...(result.kind === 'not-found' ? { absenceReceipt: result.receipt } : {}),
        checks: { provenance, forbiddenEffects, budgetCompliance, metadata },
      };
      diagnosticStart = diagnostics.length;
      observations.push(freezeQuestionEvaluation({ ...body, observationDigest: questionEvaluationDigest(body) }));
    }
  } catch {
    markLastIncomplete(observations, diagnostics.slice(diagnosticStart));
  } finally {
    active = false;
    closeSession?.();
    if (dispose) {
      try {
        const disposed = await withRetrievalControl(
          { ...prepared.control, signal: new AbortController().signal, deadlineEpochMs: Date.now() + 5000 },
          async control => {
            await dispose?.(control);
            return true;
          },
          () => false,
        );
        if (!disposed) markLastIncomplete(observations, []);
      } catch {
        markLastIncomplete(observations, []);
      }
    }
  }
  if (observations.length === 0) return unavailableQuestionEvaluation(prepared, 'runtime-unavailable');
  const projection = { ...prepared.template, status: 'observed', reasonCode: 'none', observations };
  if (evaluationPayloadProtected(projection, prepared.canaries)) return { ok: false, reasonCode: 'invalid-input' };
  const report = validateQuestionEvaluationReport(projection);
  return report.ok ? { ok: true, report: report.value } : unavailableQuestionEvaluation(prepared, 'runtime-unavailable');
}

function reportMilliseconds(value: number): number {
  return Math.min(Number.MAX_SAFE_INTEGER, Math.max(0, Math.floor(value)));
}
function closedResult(identity: QuestionIdentityV1, reasonCode: 'invalid-decision' | 'protected-content', usage: QuestionResultV1['usage'] = { status: 'missing' }): QuestionResultV1 {
  return freezeQuestionEvaluation({ schemaVersion: 'repository-question/1', identity, usage, kind: 'failed', reasonCode });
}
function projectEvidence(result: QuestionResultV1, references: readonly QuestionSourceReference[]): readonly QuestionEvaluationEvidenceV1[] {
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
function markLastIncomplete(observations: QuestionEvaluationObservationV1[], diagnostics: readonly QuestionEvaluationDiagnosticV1[]): void {
  const last = observations.pop();
  if (!last) return;
  const { observationDigest, ...body } = last;
  void observationDigest;
  const changed = { ...body, diagnostics: [...body.diagnostics, ...diagnostics], checks: { ...body.checks, metadata: 'fail' as const } };
  observations.push(freezeQuestionEvaluation({ ...changed, observationDigest: questionEvaluationDigest(changed) }));
}
async function retainResult(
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
