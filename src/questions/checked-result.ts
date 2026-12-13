/** Session-owned validation of run answers, retrieval bindings and query-bound absence receipts; never grades semantic support. */
import type { QuestionBudgetProfileV1, QuestionIdentityV1 } from '../contracts/questions/contracts.ts';
import { validateQuestionResult, validateQuestionRetrievalResult } from '../contracts/questions/validation.ts';
import { isRecord } from '../contracts/questions/validation/shared.ts';
import { copyQuestionSourceReferences } from './graph-continuation.ts';
import type { QuestionInvestigationRun, QuestionSourceReference } from './graph-types.ts';
import type { OpenQuestionSessionOptions, QuestionSessionRunRequest } from './session-types.ts';
import { questionStop } from './graph-investigation.ts';
import { computeAbsenceQueryDigest } from './retrieval-absence.ts';
import { sameBinding } from './retrieval-admission.ts';

/** Detaches bounded plain data without invoking borrowed accessors during validation. */
function captureRunData(input: unknown): unknown {
  const seen = new WeakSet<object>();
  let count = 0;
  let bytes = 0;
  const copy = (value: unknown, depth: number): unknown => {
    if (++count > 100000 || depth > 32) return undefined;
    if (value === null || typeof value === 'boolean' || (typeof value === 'number' && Number.isFinite(value))) return value;
    if (typeof value === 'string') {
      bytes += Buffer.byteLength(value);
      if (bytes > 2097152) return undefined;
      return value;
    }
    if (typeof value !== 'object' || seen.has(value)) return undefined;
    seen.add(value);
    const entries = Object.getOwnPropertyDescriptors(value);
    if (Reflect.ownKeys(value).length !== Object.keys(entries).length || Object.values(entries).some(entry => !('value' in entry))) return undefined;
    let result: unknown;
    if (Array.isArray(value)) {
      if (Object.keys(value).length !== value.length || Object.keys(entries).length !== value.length + 1) return undefined;
      const children = Array.from({ length: value.length }, (_, index) => copy(entries[String(index)]?.value, depth + 1));
      if (children.some(child => child === undefined)) return undefined;
      result = children;
    } else {
      if (Object.getPrototypeOf(value) !== Object.prototype && Object.getPrototypeOf(value) !== null) return undefined;
      const children = Object.entries(entries)
        .filter(([, entry]) => entry.value !== undefined)
        .map(([key, entry]) => [key, copy(entry.value, depth + 1)] as const);
      if (children.some(([, child]) => child === undefined)) return undefined;
      result = Object.fromEntries(children);
    }
    seen.delete(value);
    return result;
  };
  return copy(input, 0);
}

/** Returns detached checked data or no result. A missing retrieval observation cannot unbind an absence receipt from its question. */
function validateSessionRun(input: unknown, identity: QuestionIdentityV1, question: string, profile: QuestionBudgetProfileV1): QuestionInvestigationRun | undefined {
  try {
    const run = captureRunData(input);
    if (
      !isRecord(run) ||
      !Object.hasOwn(run, 'result') ||
      !Object.hasOwn(run, 'retrieval') ||
      Object.keys(run).some(key => !['result', 'retrieval', 'sourceReferences', 'turnUsage', 'rateLimitWaitMs'].includes(key))
    )
      return undefined;
    const checked = validateQuestionResult(run['result']);
    if (!checked.ok) return undefined;
    const result = checked.value;
    if (
      !sameBinding(result.identity.binding, identity.binding) ||
      result.identity.sessionId !== identity.sessionId ||
      result.identity.taskId !== identity.taskId ||
      result.identity.runId !== identity.runId ||
      result.identity.questionId !== identity.questionId ||
      result.identity.configDigest !== identity.configDigest
    )
      return undefined;
    const references = copyQuestionSourceReferences(run['sourceReferences'] ?? [], identity, profile);
    if (!references) return undefined;
    let retrieval: QuestionInvestigationRun['retrieval'] = null;
    if (run['retrieval'] !== null && run['retrieval'] !== undefined) {
      const checkedRetrieval = validateQuestionRetrievalResult(run['retrieval']);
      if (!checkedRetrieval.ok) return undefined;
      retrieval = checkedRetrieval.value;
      if ((retrieval.status === 'complete' || retrieval.status === 'empty') && (!sameBinding(retrieval.binding, identity.binding) || retrieval.configDigest !== identity.configDigest))
        return undefined;
    }
    if (result.kind === 'not-found') {
      if (result.receipt.normalizedQueryDigest !== computeAbsenceQueryDigest(question)) return undefined;
      if (
        retrieval !== null &&
        ((retrieval.status !== 'complete' && retrieval.status !== 'empty') || result.receipt.generationId !== retrieval.generationId || result.receipt.manifestDigest !== retrieval.manifestDigest)
      )
        return undefined;
    }
    return Object.freeze({ result, retrieval, sourceReferences: references });
  } catch {
    return undefined;
  }
}

interface CheckedQuestionSessionRun extends QuestionInvestigationRun {
  readonly sourceReferences: readonly QuestionSourceReference[];
  readonly validation?: 'rejected';
}

/** Applies session validation, the authoritative ledger verdict and optional host data policy without settling or replaying work. */
export function checkQuestionSessionRun(
  input: unknown,
  request: Pick<QuestionSessionRunRequest, 'identity' | 'question' | 'profile' | 'budget'>,
  policy?: OpenQuestionSessionOptions['resultPolicy'],
): CheckedQuestionSessionRun {
  const { identity, question, profile, budget: ledger } = request;
  const checked = validateSessionRun(input, identity, question, profile);
  const budget = ledger.snapshot();
  const budgetStop =
    budget.status !== 'open' ? questionStop(budget.reasonCode ?? 'accounting-unknown') : Object.values(budget.reserved).some(value => value > 0) ? questionStop('accounting-unknown') : undefined;
  const policyStop = checked ? policy?.(checked) : undefined;
  const outcome = budgetStop ?? (policyStop ? { kind: 'failed' as const, reasonCode: policyStop } : undefined);
  if (checked && !outcome) return Object.freeze({ ...checked, sourceReferences: checked.sourceReferences ?? [] });
  if (!checked && budget.status === 'open') ledger.cancel();
  return Object.freeze({
    result: Object.freeze({
      schemaVersion: 'repository-question/1',
      identity,
      usage: checked?.result.usage ?? { status: 'missing' as const },
      ...(outcome ?? { kind: 'failed' as const, reasonCode: 'invalid-decision' as const }),
    }),
    retrieval: null,
    sourceReferences: [],
    ...(!checked ? { validation: 'rejected' as const } : {}),
  });
}
