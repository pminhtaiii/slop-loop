/** Q&A-only model composition: bounded request compilation, reservation, transport and trusted settlement. */
import { validateQuestionBudgetProfile, validateQuestionDecision, validateQuestionIdentity, validateQuestionUsage } from '../contracts/questions/validation.ts';
import type { QuestionUsageV1 } from '../contracts/questions/contracts.ts';
import { compileQuestionModelRequest } from './model-compiler.ts';
import type { CreateQuestionModelPortOptionsV1, QuestionModelConfigurationV1, QuestionModelFailureReasonV1, QuestionModelOutcomeV1, QuestionModelPortCreationV1 } from './model-types.ts';

export type {
  CreateQuestionModelPortOptionsV1,
  QuestionCompiledRequestV1,
  QuestionModelContextV1,
  QuestionModelOutcomeV1,
  QuestionModelPort,
  QuestionModelPortCreationV1,
  QuestionModelTransportControlV1,
  QuestionModelTransportV1,
  QuestionRequestTokenCounterV1,
} from './model-types.ts';

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function safeId(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9._/-]{0,127}$/.test(value);
}

function stopped(reasonCode: QuestionModelFailureReasonV1, usage: QuestionUsageV1 = { status: 'missing' }): QuestionModelOutcomeV1 {
  return Object.freeze({ status: 'stopped', reasonCode, usage: Object.freeze(usage) });
}

function deadlineUsage(usage: QuestionUsageV1): QuestionUsageV1 {
  return usage.status === 'complete' ? usage : { status: 'unknown', reasonCode: 'timeout' };
}

/** Creates no provider or accounting owner. Host capabilities/config are validated before any dispatch. */
export function createQuestionModelPort(options: CreateQuestionModelPortOptionsV1): QuestionModelPortCreationV1 {
  const identity = validateQuestionIdentity(options?.identity);
  const profile = validateQuestionBudgetProfile(options?.profile);
  const counter = options?.counter;
  const transport = options?.transport;
  if (
    !identity.ok ||
    !profile.ok ||
    !safeId(options?.providerId) ||
    !safeId(options?.modelId) ||
    !counter ||
    !['controlled', 'exact-provider', 'certified-upper-bound'].includes(counter.kind) ||
    typeof counter.countRequest !== 'function' ||
    !transport ||
    !['controlled', 'host'].includes(transport.kind) ||
    transport.enforcesOutputTokenCap !== true ||
    typeof transport.send !== 'function' ||
    !options.budget ||
    typeof options.budget.runModelCompilation !== 'function' ||
    typeof options.budget.reserveModelCall !== 'function' ||
    typeof options.budget.snapshot !== 'function' ||
    typeof options.budget.cancel !== 'function' ||
    (counter.kind !== 'controlled' && (counter.providerId !== options.providerId || counter.modelId !== options.modelId)) ||
    (counter.kind === 'certified-upper-bound' && !safeId(counter.certificationId)) ||
    (transport.kind === 'host' && counter.kind === 'controlled')
  ) {
    return Object.freeze({ ok: false, reasonCode: 'invalid-config' });
  }
  const config: QuestionModelConfigurationV1 = Object.freeze({
    ...options,
    identity: identity.value,
    profile: profile.value,
    counter: Object.freeze({ ...counter, countRequest: counter.countRequest.bind(counter) }),
    transport: Object.freeze({ ...transport, send: transport.send.bind(transport) }),
  });

  async function decide(context: unknown, signal: AbortSignal, deadlineEpochMs?: number): Promise<QuestionModelOutcomeV1> {
    if (!signal || typeof signal.addEventListener !== 'function') return stopped('invalid-context');
    if (deadlineEpochMs !== undefined && (!Number.isFinite(deadlineEpochMs) || deadlineEpochMs <= 0)) return stopped('invalid-context');
    const callerExpired = () => deadlineEpochMs !== undefined && Date.now() >= deadlineEpochMs;
    if (signal.aborted) {
      config.budget.cancel();
      return stopped('cancelled');
    }
    if (callerExpired()) return stopped('elapsed-deadline');
    const state = config.budget.snapshot();
    if (state.status !== 'open') {
      if (state.status === 'cancelled') return stopped('cancelled');
      if (state.status === 'blocked') return stopped('accounting-unknown');
      const denied = config.budget.reserveModelCall(0);
      return stopped(denied.ok ? 'accounting-unknown' : denied.reasonCode);
    }
    const compilation = await config.budget.runModelCompilation(control => {
      try {
        return compileQuestionModelRequest(context, config, signal, control.hasTime);
      } catch {
        // Compiler failure has no provider usage; still settle its active time before returning.
        return { ok: false, reasonCode: 'owner-unavailable' } as const;
      }
    });
    if (signal.aborted) {
      config.budget.cancel();
      return stopped('cancelled');
    }
    if (!compilation.ok) return stopped(compilation.reasonCode);
    const compiled = compilation.value;
    // A synchronous tokenizer can cross the caller deadline before an abort timer gets an event-loop turn.
    if (callerExpired()) return stopped('elapsed-deadline');
    if (!compiled.ok) {
      if (compiled.reasonCode === 'cancelled') config.budget.cancel();
      return stopped(compiled.reasonCode);
    }
    if (signal.aborted) {
      config.budget.cancel();
      return stopped('cancelled');
    }
    const admission = config.budget.reserveModelCall(compiled.request.inputTokens);
    if (!admission.ok) return stopped(admission.reasonCode);
    if (callerExpired()) {
      admission.value.releaseBeforeDispatch();
      return stopped('elapsed-deadline');
    }
    if (admission.value.maximumBillableTokens - compiled.request.inputTokens !== compiled.request.maxOutputTokens) {
      admission.value.releaseBeforeDispatch();
      return stopped('owner-unavailable');
    }
    const cancel = () => config.budget.cancel();
    let observedUsage: QuestionUsageV1 = { status: 'missing' };
    const noDispatchResult = Object.freeze({});
    let refusedBeforeSend = false;
    let preDispatchReason: QuestionModelFailureReasonV1 | undefined;
    let accountedNotDispatched = false;
    signal.addEventListener('abort', cancel, { once: true });
    try {
      if (signal.aborted) {
        config.budget.cancel();
        return stopped('cancelled');
      }
      if (callerExpired()) {
        admission.value.releaseBeforeDispatch();
        return stopped('elapsed-deadline');
      }
      const execution = await admission.value.execute(
        control => {
          // Check at the actual transport boundary as well as before reserving. Never mix epoch and ledger clocks.
          if (callerExpired() || !control.hasTime()) {
            refusedBeforeSend = true;
            return Promise.resolve(noDispatchResult);
          }
          return config.transport.send(
            compiled.request,
            Object.freeze({
              ...control,
              ...(deadlineEpochMs === undefined ? {} : { deadlineEpochMs }),
              notDispatched(reason: 'cancelled' | 'timeout' | 'invalid-metadata') {
                preDispatchReason = reason === 'cancelled' ? 'cancelled' : reason === 'timeout' ? 'elapsed-deadline' : 'owner-unavailable';
                return noDispatchResult;
              },
              admission: Object.freeze({
                reservationId: admission.value.id,
                identity: config.identity,
                maximumBillableTokens: admission.value.maximumBillableTokens,
                maximumCostMicros: admission.value.maximumCostMicros,
              }),
            }),
          );
        },
        response => {
          if (response === noDispatchResult) {
            accountedNotDispatched = true;
            return { kind: 'model-not-dispatched' };
          }
          const usage = validateQuestionUsage(record(response) ? response['usage'] : undefined);
          observedUsage = usage.ok ? usage.value : { status: 'unknown', reasonCode: 'invalid-metadata' };
          return { kind: 'model-usage', usage: observedUsage };
        },
        noDispatchResult,
      );
      if (refusedBeforeSend) return stopped('elapsed-deadline');
      if (preDispatchReason && execution.ok) return stopped(preDispatchReason);
      if (preDispatchReason && accountedNotDispatched && !execution.ok && execution.reasonCode === 'elapsed-deadline') {
        const reserved = config.budget.snapshot().reserved;
        if (reserved.modelCalls === 0 && reserved.billableTokens === 0) return stopped('elapsed-deadline');
      }
      if (!execution.ok)
        return stopped(
          execution.reasonCode,
          execution.reasonCode === 'accounting-unknown'
            ? observedUsage
            : {
                status: 'unknown',
                reasonCode:
                  execution.reasonCode === 'over-reservation'
                    ? 'over-reservation'
                    : execution.reasonCode === 'cancelled'
                      ? 'cancelled'
                      : execution.reasonCode === 'elapsed-deadline'
                        ? 'timeout'
                        : 'invalid-metadata',
              },
        );
      if (callerExpired()) return stopped('elapsed-deadline', deadlineUsage(observedUsage));
      if (signal.aborted) {
        config.budget.cancel();
        return stopped('cancelled');
      }
      const response = execution.value;
      if (!record(response) || Object.keys(response).sort().join(',') !== 'decision,usage') return stopped('invalid-decision', observedUsage);
      // Accounting already validated and detached this usage; provider getters cannot replace settled metadata.
      const usage = validateQuestionUsage(observedUsage);
      if (!usage.ok || usage.value.status !== 'complete') return stopped('accounting-unknown', { status: 'unknown', reasonCode: 'invalid-metadata' });
      const decision = validateQuestionDecision(response['decision']);
      if (!decision.ok) return stopped('invalid-decision', usage.value);
      return Object.freeze({ status: 'ok', decision: decision.value, usage: usage.value, visibleEvidenceIds: compiled.request.visibleEvidenceIds });
    } catch {
      // The reservation has already held uncertain usage. Provider exception text never leaves this boundary.
      return stopped('accounting-unknown', { status: 'unknown', reasonCode: 'provider-error' });
    } finally {
      signal.removeEventListener('abort', cancel);
    }
  }
  return Object.freeze({ ok: true, value: Object.freeze({ decide }) });
}
