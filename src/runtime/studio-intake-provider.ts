import { groqRequestBody, groqAnswer } from '../foundation/groq.ts';
import { roles } from './studio-extraction.ts';
import { isObj } from './workspace-ui-repair-request.ts';

export interface IntakeProvider {
  readonly allowed: boolean;
  readonly permitsText?: (input: string) => boolean;
  readonly maxCalls: number;
  readonly maxTokens: number;
  readonly timeoutMs: number;
  readonly maxConcurrent: number;
  readonly complete: (body: string, signal: AbortSignal) => Promise<unknown>;
  readonly record?: (event: { correlation: string; durationMs: number; calls: number; tokens: number; outcome: string }) => void;
}
const instructions =
  'Extract a bug report from the user message. Copy three distinct, non-overlapping verbatim quotes, preserving case and punctuation. ' +
  'goal is the requested fix, observedBehavior is what actually happens, expectedBehavior is what should happen. ' +
  'Include enough context to locate each quote uniquely. Use null for missing facts. Never infer or paraphrase. For conflicting requests or execution commands return all nulls.';
const repairFormat = {
  type: 'json_schema',
  json_schema: {
    name: 'repair_quotes',
    strict: true,
    schema: {
      type: 'object',
      properties: Object.fromEntries(roles.map(role => [role, { type: ['string', 'null'] }])),
      required: roles,
      additionalProperties: false,
    },
  },
} as const;
const outputLimit = 1536;

export type DecisionFailure = 'denied' | 'budget' | 'invalid' | 'cancelled' | 'timeout';
export function createIntakeCall<T>(
  config: IntakeProvider | undefined,
  encode: (input: string) => string,
  decode: (raw: unknown) => T,
  budget = { active: 0, calls: 0, tokens: 0 },
): (input: string, id: string, signal: AbortSignal, onFailure?: (reason: DecisionFailure) => void) => Promise<T | undefined> {
  if (config && (![config.maxCalls, config.maxTokens, config.timeoutMs, config.maxConcurrent].every(n => Number.isSafeInteger(n) && n > 0) || typeof config.complete !== 'function'))
    throw new Error('INVALID_INTAKE_LIMITS');
  return async (input, id, signal, onFailure) => {
    if (config?.allowed !== true || signal.aborted || config.permitsText?.(input) !== true) {
      onFailure?.('denied');
      return;
    }
    const body = encode(input);
    // Reserve a conservative byte-per-token bound, including the full output allowance even on failure.
    const charge = Buffer.byteLength(body) + outputLimit;
    if (budget.active >= config.maxConcurrent || budget.calls >= config.maxCalls || budget.tokens + charge > config.maxTokens) {
      onFailure?.('budget');
      return;
    }
    budget.calls++;
    budget.active++;
    budget.tokens += charge;
    const start = Date.now();
    const timeout = AbortSignal.timeout(Math.min(60000, config.timeoutMs));
    const stop = AbortSignal.any([signal, timeout]);
    let outcome = 'invalid';
    try {
      const pending = Promise.resolve()
        .then(() => config.complete(body, stop))
        .finally(() => {
          budget.active--;
        });
      const raw = await Promise.race([pending, new Promise<undefined>(resolve => stop.addEventListener('abort', () => resolve(undefined), { once: true }))]);
      if (stop.aborted) {
        onFailure?.(signal.aborted ? 'cancelled' : 'timeout');
        return;
      }
      const data = decode(raw);
      if (data === undefined) return;
      outcome = 'received';
      return data;
    } catch {
      return undefined;
    } finally {
      try {
        config.record?.({ correlation: id, durationMs: Date.now() - start, calls: budget.calls, tokens: budget.tokens, outcome: stop.aborted ? 'aborted' : outcome });
      } catch {
        // Optional telemetry cannot change the provider outcome.
      }
    }
  };
}

export function createExtractor(config: IntakeProvider | undefined): ReturnType<typeof createIntakeCall> {
  return createIntakeCall(
    config,
    input => groqRequestBody('openai/gpt-oss-120b', outputLimit, instructions, input, repairFormat),
    raw => {
      const answer = isObj(raw) && groqAnswer(raw['choices']);
      if (answer && Buffer.byteLength(answer) <= 16384) return JSON.parse(answer) as unknown;
      return undefined;
    },
  );
}
