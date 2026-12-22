import { validateModelResponse, type TrustedContext } from './contracts.ts';
import { projectRecommendation } from './recommend.ts';
import { GROQ_ENDPOINT, groqAnswer } from '../foundation/groq.ts';
import { groqTriageBody, supportsGroqTriage, unwrapGroqTriage, validGroqUsage } from '../triage/triage-groq.ts';
import { buildTriagePrompt } from '../triage/triage-prompt.ts';
import type { AssessmentPorts } from './assessment-ports.ts';
import type { Usage } from './contracts.ts';
import { deriveModelEvidence } from '../triage/model-evidence.ts';
import { priceUsage, type Pricing } from './production-profile.ts';

const DEFAULT_OPENROUTER_ENDPOINT = 'https://openrouter.ai/api/v1/messages';
const DEFAULT_OPENROUTER_MODEL = 'nvidia/nemotron-3.5-lightning:free';
const DEFAULT_DEEPSEEK_ENDPOINT = 'https://api.deepseek.com/anthropic/v1/messages';
const DEFAULT_DEEPSEEK_MODEL = 'deepseek-flash';

export interface UC01RealModelOptions {
  readonly gemini?: boolean;
  readonly groq?: boolean;
  readonly pilot?: boolean;
  readonly pilotFiles?: readonly string[];
  readonly repair?: boolean;
  readonly onDiagnostic?: (reason: string, field: string) => void;
  readonly diagnosticContext?: TrustedContext;
  /** Host may reject exact payloads and meter one native request, never supply a response. */
  readonly permitsText?: (body: string) => boolean;
  readonly meter?: (signal: AbortSignal, send: (signal: AbortSignal) => Promise<{ input: number; output: number } | undefined>) => Promise<void>;
  readonly apiKey: string;
  readonly endpoint?: string | undefined;
  readonly model?: string | undefined;
  readonly pricing: Pricing;
  readonly maxInputTokens?: number;
  readonly maxOutputTokens?: number | undefined;
  readonly responseLanguage?: 'en' | undefined;
  readonly fetch?: typeof globalThis.fetch | undefined;
}

export function resolveUC01ProviderFromEnv(env: NodeJS.ProcessEnv = process.env): { apiKey: string; endpoint: string; model: string } | undefined {
  const openRouterKey = env['OPENROUTER_API_KEY']?.trim();
  if (openRouterKey) {
    return {
      apiKey: openRouterKey,
      endpoint: env['OPENROUTER_ENDPOINT']?.trim() || DEFAULT_OPENROUTER_ENDPOINT,
      model: env['OPENROUTER_MODEL']?.trim() || DEFAULT_OPENROUTER_MODEL,
    };
  }
  const deepSeekKey = env['DEEPSEEK_API_KEY']?.trim();
  if (deepSeekKey) {
    return {
      apiKey: deepSeekKey,
      endpoint: env['DEEPSEEK_ENDPOINT']?.trim() || DEFAULT_DEEPSEEK_ENDPOINT,
      model: env['DEEPSEEK_MODEL']?.trim() || DEFAULT_DEEPSEEK_MODEL,
    };
  }
  return undefined;
}

function extractJsonObject(text: string): unknown {
  const trimmed = text.trim();
  const fenced = /^```(?:json)?\s*([\s\S]*?)\s*```$/iu.exec(trimmed);
  const candidate = fenced ? (fenced[1] ?? '') : trimmed;
  return JSON.parse(candidate) as unknown;
}

async function readBoundedResponseText(res: Response, maxBytes: number): Promise<{ ok: true; text: string } | { ok: false; reasonCode: string }> {
  const contentLength = res.headers.get('content-length');
  if (contentLength !== null) {
    const parsedLength = Number(contentLength);
    if (Number.isFinite(parsedLength) && parsedLength > maxBytes) {
      await res.body?.cancel();
      return { ok: false, reasonCode: 'provider-output-too-large' };
    }
  }
  if (!res.body) {
    const text = await res.text();
    if (Buffer.byteLength(text, 'utf8') > maxBytes) {
      return { ok: false, reasonCode: 'provider-output-too-large' };
    }
    return { ok: true, text };
  }
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (value) {
      totalBytes += value.byteLength;
      if (totalBytes > maxBytes) {
        await reader.cancel();
        return { ok: false, reasonCode: 'provider-output-too-large' };
      }
      chunks.push(value);
    }
  }
  return { ok: true, text: Buffer.concat(chunks, totalBytes).toString('utf8') };
}

export interface UC01ModelDeliveryReceipt {
  readonly id: string;
  readonly revision: string;
  readonly provenance: 'real';
  readonly evidenceRef: string;
}

const DEFAULT_PRODUCTION_FETCH = globalThis.fetch;
const TRUSTED_MODEL_DELIVERIES = new WeakMap<
  Pick<AssessmentPorts, 'proposeAssessment'>,
  { readonly receipt: UC01ModelDeliveryReceipt; readonly proposeAssessment: AssessmentPorts['proposeAssessment'] }
>();

export function getTrustedUC01ModelDelivery(adapter: Pick<AssessmentPorts, 'proposeAssessment'>): UC01ModelDeliveryReceipt | undefined {
  const entry = TRUSTED_MODEL_DELIVERIES.get(adapter);
  if (!entry || !Object.isFrozen(adapter) || entry.proposeAssessment !== adapter.proposeAssessment) {
    return undefined;
  }
  return entry.receipt;
}

export function createUC01RealModelAdapter(options: UC01RealModelOptions): Pick<AssessmentPorts, 'proposeAssessment'> {
  const groq = options.groq === true;
  let firstRepair = groq && options.repair === true;
  function report(reason: string, field: string) {
    try {
      options.onDiagnostic?.(reason, field);
    } catch {
      // Diagnostic sinks cannot alter the result or the usage accounting.
    }
  }
  if (groq && (options.gemini || !supportsGroqTriage(options.model ?? '') || !options.meter || !options.permitsText || !options.maxInputTokens || !options.maxOutputTokens))
    throw Error('invalid Groq triage configuration');
  const endpoint = groq
    ? GROQ_ENDPOINT
    : options.gemini
      ? `${options.endpoint?.replace(/\/+$/u, '')}/${encodeURIComponent(options.model ?? '')}:generateContent`
      : (options.endpoint ?? DEFAULT_OPENROUTER_ENDPOINT);
  const model = options.model ?? DEFAULT_OPENROUTER_MODEL;
  const customFetch = options.fetch;
  const fetcher = customFetch ?? globalThis.fetch;
  const endpointValid = URL.canParse(endpoint) && new URL(endpoint).protocol === 'https:';

  const adapter: Pick<AssessmentPorts, 'proposeAssessment'> = {
    async proposeAssessment(context, _admission, request): Promise<unknown> {
      if (!endpointValid) {
        return { kind: 'failure', status: 'denied', reasonCode: 'insecure-endpoint', eventRef: 'uc01-model' };
      }
      const remainingMs = context.deadlineEpochMs - Date.now();
      if (remainingMs <= 0) {
        return { kind: 'failure', status: 'timeout', reasonCode: 'deadline-exceeded', eventRef: 'uc01-model' };
      }
      const timeoutMs = Math.max(1, Math.min(context.limits.perCallTimeoutMs, remainingMs));
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      try {
        const toolOnly = firstRepair && context.limits.modelCalls > 1 && !request.invocation.continuationRef && !request.evidence.some(e => e.evidence.kind === 'repository');
        const prompt = buildTriagePrompt(request, options.responseLanguage, options.pilot, groq, options.pilotFiles);
        const maxTokens = Math.max(1, Math.min(context.limits.outputTokens, options.maxOutputTokens ?? context.limits.outputTokens));
        const init = {
          method: 'POST',
          signal: controller.signal,
          redirect: 'error',
          headers: groq
            ? { 'Content-Type': 'application/json', Authorization: 'Bearer ' + options.apiKey }
            : options.gemini
              ? { 'Content-Type': 'application/json', 'x-goog-api-key': options.apiKey }
              : {
                  'Content-Type': 'application/json',
                  'x-api-key': options.apiKey,
                  Authorization: `Bearer ${options.apiKey}`,
                  'anthropic-version': '2023-06-01',
                },
          body: groq
            ? groqTriageBody(model, maxTokens, prompt, request, toolOnly)
            : JSON.stringify(
                options.gemini
                  ? {
                      contents: [{ role: 'user', parts: [{ text: prompt }] }],
                      generationConfig: {
                        responseMimeType: 'application/json',
                        temperature: 0,
                        maxOutputTokens: maxTokens,
                        ...(model === 'gemini-3.8-flash' ? { thinkingConfig: { thinkingLevel: 'LOW' } } : {}),
                      },
                    }
                  : {
                      model,
                      max_tokens: maxTokens,
                      temperature: 0,
                      messages: [{ role: 'user', content: prompt }],
                    },
              ),
        } satisfies RequestInit;
        // Include Groq's system message and catalog-dependent response schema.
        if (options.maxInputTokens !== undefined && Buffer.byteLength(groq ? init.body : prompt) + 256 > options.maxInputTokens) {
          const usage: Usage = { inputTokens: 0, outputTokens: 0, totalTokens: 0, costUnits: 0, state: 'settled', reservationRef: request.reservationRef };
          return { kind: 'failure', status: 'exhausted', reasonCode: 'prompt-budget-exhausted', eventRef: 'uc01-model', usage };
        }
        if (options.permitsText && options.permitsText(init.body) !== true) {
          const usage: Usage = { inputTokens: 0, outputTokens: 0, totalTokens: 0, costUnits: 0, state: 'settled', reservationRef: request.reservationRef };
          return { kind: 'failure', status: 'denied', reasonCode: 'disclosure-denied', eventRef: 'uc01-model', usage };
        }
        const perform = async (signal: AbortSignal) => {
          firstRepair = false;
          const res = await fetcher(endpoint, { ...init, signal });
          if (!res.ok) {
            try {
              await res.body?.cancel();
            } catch {
              // Preserve the HTTP status failure code if body cancellation fails.
            }
            return { kind: 'failure', status: 'uncertain', reasonCode: `provider-http-${res.status}`, eventRef: 'uc01-model' };
          }
          const bounded = await readBoundedResponseText(res, context.limits.outputBytes);
          if (!bounded.ok) {
            return { kind: 'failure', status: 'uncertain', reasonCode: bounded.reasonCode, eventRef: 'uc01-model' };
          }
          let payloadRaw: unknown;
          try {
            payloadRaw = JSON.parse(bounded.text);
          } catch {
            return { kind: 'failure', status: 'uncertain', reasonCode: 'usage-uncertain', eventRef: 'uc01-model' };
          }
          if (!payloadRaw || typeof payloadRaw !== 'object' || Array.isArray(payloadRaw)) {
            return { kind: 'failure', status: 'uncertain', reasonCode: 'provider-request-failed', eventRef: 'uc01-model' };
          }
          const payload = payloadRaw as {
            candidates?: { finishReason?: string; content?: { parts?: { text?: string; thought?: boolean }[] } }[];
            usageMetadata?: { promptTokenCount?: number; candidatesTokenCount?: number; thoughtsTokenCount?: number; totalTokenCount?: number };
            content?: { type?: string; text?: string }[];
            choices?: { finish_reason?: string; message?: { content?: string } }[];
            usage?: {
              input_tokens?: number;
              output_tokens?: number;
              cache_read_input_tokens?: number;
              cache_creation_input_tokens?: number;
              prompt_tokens?: number;
              completion_tokens?: number;
              total_tokens?: number;
            };
          };
          const candidate = Array.isArray(payload.candidates) && payload.candidates.length === 1 ? payload.candidates[0] : undefined;
          const parts = candidate?.content?.parts;
          const meta = payload.usageMetadata;
          const thoughts = meta?.thoughtsTokenCount ?? 0;
          if (
            options.gemini &&
            (!meta ||
              !Number.isSafeInteger(meta.candidatesTokenCount) ||
              Number(meta.candidatesTokenCount) < 0 ||
              !Number.isSafeInteger(thoughts) ||
              thoughts < 0 ||
              meta.totalTokenCount !== Number(meta.promptTokenCount) + Number(meta.candidatesTokenCount) + thoughts)
          ) {
            return { kind: 'failure', status: 'uncertain', reasonCode: 'usage-uncertain', eventRef: 'uc01-model' };
          }
          if (groq && !validGroqUsage(payload.usage)) return { kind: 'failure', status: 'uncertain', reasonCode: 'usage-uncertain', eventRef: 'uc01-model' };
          const rawText = groq
            ? (groqAnswer(payload.choices) ?? '')
            : options.gemini
              ? candidate?.finishReason === 'STOP' && Array.isArray(parts) && parts.length === 1 && !parts[0]?.thought && typeof parts[0]?.text === 'string'
                ? parts[0].text
                : ''
              : (payload.content?.find(c => c.type === 'text')?.text ?? payload.choices?.[0]?.message?.content ?? '');
          const uncachedInputTokens = groq ? payload.usage?.prompt_tokens : options.gemini ? meta?.promptTokenCount : (payload.usage?.input_tokens ?? payload.usage?.prompt_tokens);
          const cacheReadTokens = groq || options.gemini ? 0 : (payload.usage?.cache_read_input_tokens ?? 0);
          const cacheCreationTokens = groq || options.gemini ? 0 : (payload.usage?.cache_creation_input_tokens ?? 0);
          const outputTokens = groq
            ? payload.usage?.completion_tokens
            : options.gemini
              ? Number(meta?.candidatesTokenCount) + thoughts
              : (payload.usage?.output_tokens ?? payload.usage?.completion_tokens);
          if (
            typeof uncachedInputTokens !== 'number' ||
            !Number.isSafeInteger(uncachedInputTokens) ||
            uncachedInputTokens < 0 ||
            typeof cacheReadTokens !== 'number' ||
            !Number.isSafeInteger(cacheReadTokens) ||
            cacheReadTokens < 0 ||
            typeof cacheCreationTokens !== 'number' ||
            !Number.isSafeInteger(cacheCreationTokens) ||
            cacheCreationTokens < 0 ||
            typeof outputTokens !== 'number' ||
            !Number.isSafeInteger(outputTokens) ||
            outputTokens < 0
          ) {
            return { kind: 'failure', status: 'uncertain', reasonCode: 'usage-uncertain', eventRef: 'uc01-model' };
          }
          const inputTokens = uncachedInputTokens + cacheReadTokens + cacheCreationTokens;
          const costUnits = priceUsage(options.pricing, inputTokens, outputTokens);
          if (costUnits === undefined || !Number.isSafeInteger(costUnits) || costUnits < 0) {
            return { kind: 'failure', status: 'uncertain', reasonCode: 'usage-uncertain', eventRef: 'uc01-model' };
          }
          const usage: Usage = {
            inputTokens,
            outputTokens,
            totalTokens: inputTokens + outputTokens,
            costUnits,
            state: 'settled',
            reservationRef: request.reservationRef,
          };
          const inspect = <T extends object>(response: T) => {
            if (options.onDiagnostic && options.diagnosticContext) {
              const diagnosticContext = { ...options.diagnosticContext, evidenceRegistry: request.evidence.map(e => e.evidence) };
              const result = validateModelResponse(response, diagnosticContext);
              if (!result.ok) {
                const key = [
                  'request.path',
                  'request.query',
                  'proposal.assertions',
                  'proposal.questions',
                  'proposal.severity',
                  'proposal.destination',
                  'proposal.classification',
                  'proposal.uncertainties',
                  'usage',
                ].find(field => result.path.startsWith('$.' + field));
                report('invalid-schema', key ?? ('kind' in response && response.kind === 'tool-request' ? 'request' : 'proposal'));
              } else if (result.value.kind === 'tool-request') report('valid', 'tool');
              else if (result.value.kind === 'assessment') {
                const projected = projectRecommendation(result.value.proposal, diagnosticContext);
                if (!projected.ok) report('invalid-recommendation', projected.path === '$.destination' ? 'proposal.destination' : 'proposal');
                else report('valid', 'assessment');
              }
            }
            return response;
          };
          let parsed: unknown;
          try {
            parsed = groq ? unwrapGroqTriage(rawText, toolOnly, report) : extractJsonObject(rawText);
          } catch {
            if (groq && !rawText) {
              const reason = Array.isArray(payload.choices) ? payload.choices[0]?.finish_reason : undefined;
              report(reason === 'length' ? 'truncated' : 'incomplete', 'choices');
            } else report('invalid-json', 'content');
            return { kind: 'failure', status: 'error', reasonCode: 'invalid-model-output', eventRef: 'uc01-model', usage };
          }
          if (
            !parsed ||
            typeof parsed !== 'object' ||
            Array.isArray(parsed) ||
            ((groq || options.gemini) && (!('kind' in parsed) || !['assessment', 'tool-request'].includes(String(parsed.kind)) || 'usage' in parsed))
          ) {
            if (!groq || parsed !== undefined) report('invalid-envelope', 'result');
            return { kind: 'failure', status: 'error', reasonCode: 'invalid-model-output', eventRef: 'uc01-model', usage };
          }
          if ('kind' in parsed && parsed.kind === 'assessment') {
            const result = deriveModelEvidence('proposal' in parsed ? parsed.proposal : undefined, new Set(request.evidence.map(entry => entry.evidence.id)));
            if (!result.ok) {
              report(result.reasonCode, 'proposal.evidenceIds');
              return { kind: 'failure', status: 'error', reasonCode: result.reasonCode, eventRef: 'uc01-model', usage };
            }
            return inspect({ ...parsed, proposal: result.proposal, usage });
          }
          return inspect({ ...parsed, usage });
        };
        if (!options.meter) return await perform(controller.signal);
        let sent = false;
        let reply: Awaited<ReturnType<typeof perform>> | undefined;
        let rejected: typeof reply;
        try {
          await options.meter(controller.signal, async signal => {
            if (sent) throw Error('duplicate model request');
            sent = true;
            const stop = AbortSignal.any([controller.signal, signal]);
            stop.throwIfAborted();
            reply = await perform(stop);
            const measured = reply.usage;
            if (!measured) rejected = reply;
            return measured ? { input: measured.inputTokens, output: measured.outputTokens } : undefined;
          });
        } catch (error) {
          // The shared budget freezes on unknown usage. Preserve only the native failure,
          // never a successful model output after settlement failed.
          if (rejected) return rejected;
          throw error;
        } finally {
          controller.abort();
        }
        if (!reply) throw Error('no model receipt');
        return reply;
      } catch {
        return { kind: 'failure', status: 'uncertain', reasonCode: controller.signal.aborted ? 'provider-timeout' : 'provider-request-failed', eventRef: 'uc01-model' };
      } finally {
        clearTimeout(timer);
      }
    },
  };
  Object.freeze(adapter);
  if (!customFetch && fetcher === DEFAULT_PRODUCTION_FETCH) {
    TRUSTED_MODEL_DELIVERIES.set(adapter, {
      proposeAssessment: adapter.proposeAssessment,
      receipt: {
        id: 'uc01-model-real',
        revision: 'a'.repeat(40),
        provenance: 'real',
        evidenceRef: groq ? 'uc01-groq' : options.gemini ? 'uc01-gemini' : 'uc01-deepseek-openrouter',
      },
    });
  }
  return adapter;
}
