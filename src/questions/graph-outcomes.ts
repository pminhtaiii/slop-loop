/** Conversation terminal nodes: budgeted clarification, registry-validated partial knowledge, and host-verified absence. */
import type { QuestionBudgetProfileV1, QuestionClosedOutcomeV1, QuestionModelDecisionV1, QuestionResultV1, QuestionUsageV1, SourceSnapshotV1 } from '../contracts/questions/contracts.ts';
import { isCanonicalRelativePath } from '../contracts/questions/validation/shared.ts';
import { containsProtectedContent } from '../foundation/docker-workspace-policy.ts';
import type { QuestionRepositoryOperationControl } from '../foundation/repository-types.ts';
import type { QuestionEvidenceRegistryV1 } from './evidence.ts';
import { questionStop, repositoryStop } from './graph-investigation.ts';
import type { QuestionInvestigationConfiguration, QuestionInvestigationOptions } from './graph-types.ts';
import { presentQuestionClarification, presentQuestionInsufficientEvidence, presentQuestionNotFound, safeConversationText } from './presentation.ts';
import { hasQuestionControlCharacters } from './question-text.ts';
import type { QuestionRetrieval } from './retrieval.ts';

/** Validates static-lookup and canonical scope host options before constructing investigation retrieval. */
export function hasValidStaticAbsenceConfig(options: Pick<QuestionInvestigationOptions, 'staticLookup' | 'scope'>, snapshot: SourceSnapshotV1, profile: QuestionBudgetProfileV1): boolean {
  if (
    options.staticLookup !== undefined &&
    (typeof options.staticLookup !== 'string' || !options.staticLookup.trim() || hasQuestionControlCharacters(options.staticLookup) || containsProtectedContent(options.staticLookup))
  )
    return false;
  if (options.scope !== undefined) {
    const manifestPaths = new Set(snapshot.manifest.map(entry => entry.path));
    if (
      !Array.isArray(options.scope) ||
      options.scope.length === 0 ||
      options.scope.length > profile.retrieval.maxFiles ||
      options.scope.some((path, i) => typeof path !== 'string' || !isCanonicalRelativePath(path) || !manifestPaths.has(path) || (i > 0 && path <= (options.scope?.[i - 1] ?? '')))
    )
      return false;
  }
  return true;
}

interface ConversationState {
  readonly decision: QuestionModelDecisionV1 | null;
  readonly usage: QuestionUsageV1;
}
interface ConversationUpdate {
  readonly result: QuestionResultV1;
}

/** Uses the run's existing control, ledger and evidence owner; no retry or continuation is created here. */
export function createQuestionConversationNodes(
  config: QuestionInvestigationConfiguration,
  registry: QuestionEvidenceRegistryV1,
  source: Pick<QuestionRetrieval, 'proveAbsence' | 'validateAbsence'>,
  control: QuestionRepositoryOperationControl,
  stop: (preferred?: QuestionClosedOutcomeV1) => QuestionClosedOutcomeV1 | undefined,
): {
  clarify(state: ConversationState): Promise<ConversationUpdate>;
  insufficient(state: ConversationState): Promise<ConversationUpdate>;
  absence(state: ConversationState): Promise<ConversationUpdate>;
} {
  const close = (outcome: QuestionClosedOutcomeV1, state: ConversationState): ConversationUpdate => ({
    result: Object.freeze({ schemaVersion: 'repository-question/1', identity: config.identity, usage: state.usage, ...outcome }),
  });
  return {
    async clarify(state) {
      const before = stop();
      if (before) return close(before, state);
      if (state.decision?.kind !== 'clarify') return close(questionStop('invalid-decision'), state);
      const round = config.budget.snapshot().consumed.clarificationRounds + 1;
      if (round > config.profile.runtime.maxClarificationRounds)
        return {
          result: presentQuestionInsufficientEvidence(config.identity, state.usage, 'Clarification limit reached; the intended referent remains unresolved.', config.profile.runtime.maxFinalBytes),
        };
      const result = presentQuestionClarification(config.identity, state.usage, state.decision, round, config.profile.runtime.maxFinalBytes);
      if (result.kind !== 'awaiting-clarification') return { result };
      const admission = config.budget.reserveClarification();
      if (!admission.ok) return close(questionStop(admission.reasonCode), state);
      const charged = await admission.value.execute(
        async () => undefined,
        () => ({ kind: 'work', work: { clarificationRounds: 1 } }),
      );
      const after = stop(charged.ok ? undefined : questionStop(charged.reasonCode));
      if (after) return close(after, state);
      if (!charged.ok) return close(questionStop(charged.reasonCode), state);
      return { result };
    },
    async insufficient(state) {
      const before = stop();
      if (before) return close(before, state);
      if (state.decision?.kind !== 'insufficient') return close(questionStop('invalid-decision'), state);
      const decision = state.decision;
      const preview = presentQuestionInsufficientEvidence(config.identity, state.usage, decision.explanation, config.profile.runtime.maxFinalBytes);
      if (preview.kind !== 'insufficient-evidence' || !decision.claims?.length) return { result: preview };
      const supported = await registry.present({ kind: 'answer', claims: decision.claims, limitations: [decision.explanation] }, control);
      const after = stop(supported.kind === 'budget-exhausted' ? questionStop(supported.reasonCode) : undefined);
      if (after) return close(after, state);
      if (supported.kind !== 'delivered') return close(supported.kind === 'budget-exhausted' ? questionStop(supported.reasonCode) : supported, state);
      return {
        result: presentQuestionInsufficientEvidence(config.identity, state.usage, decision.explanation, config.profile.runtime.maxFinalBytes, {
          claims: supported.claims,
          citations: supported.citations,
          limitations: [],
        }),
      };
    },
    async absence(state) {
      const before = stop();
      if (before) return close(before, state);
      if (state.decision?.kind !== 'absence') return close(questionStop('invalid-decision'), state);
      if (state.usage.status === 'unknown') return close(questionStop('invalid-usage'), state);
      const decision = state.decision;
      if (!safeConversationText(decision.explanation)) return close(questionStop('protected-content'), state);
      const proved = await source.proveAbsence(control);
      const afterProve = stop(proved.status !== 'ok' && proved.status !== 'insufficient' ? repositoryStop(proved) : undefined);
      if (afterProve) return close(afterProve, state);
      if (proved.status === 'insufficient') {
        const explanation =
          proved.reasonCode === 'incomplete-coverage'
            ? 'Eligible scope coverage is incomplete; cannot confirm absence in repository.'
            : proved.reasonCode === 'matches-found'
              ? 'Matching candidates exist in the admitted scope; cannot confirm absence.'
              : 'Absence confirmation requires an explicit host-classified static lookup; cannot confirm absence.';
        return { result: presentQuestionInsufficientEvidence(config.identity, state.usage, explanation, config.profile.runtime.maxFinalBytes) };
      }
      if (proved.status !== 'ok') return close(repositoryStop(proved), state);
      // source.proveAbsence already confirmed current freshness inside one final-validation reservation before issuing receipt.
      return {
        result: presentQuestionNotFound(config.identity, state.usage, proved.receipt, decision.explanation, config.profile.runtime.maxFinalBytes),
      };
    },
  };
}
