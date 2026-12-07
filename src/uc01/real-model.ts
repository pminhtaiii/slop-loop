import type { AssessmentPorts, ModelRequest } from './assessment-ports.ts';
import type { Usage } from './contracts.ts';
import { priceUsage, type Pricing } from './production-profile.ts';

const DEFAULT_OPENROUTER_ENDPOINT = 'https://openrouter.ai/api/v1/messages';
const DEFAULT_OPENROUTER_MODEL = 'nvidia/nemotron-3.5-lightning:free';
const DEFAULT_DEEPSEEK_ENDPOINT = 'https://api.deepseek.com/anthropic/v1/messages';
const DEFAULT_DEEPSEEK_MODEL = 'deepseek-chat';

export interface UC01RealModelOptions {
  readonly apiKey: string;
  readonly endpoint?: string | undefined;
  readonly model?: string | undefined;
  readonly pricing: Pricing;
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

function buildTriagePrompt(request: ModelRequest): string {
  return [
    'You are a strict UC-01 issue triage classifier. Return ONLY a single JSON object (no markdown fences) matching one of:',
    '1) {"kind":"tool-request","request":{"kind":"read","path":"relative/path"}}',
    '2) {"kind":"tool-request","request":{"kind":"search","query":"symbol"}}',
    '3) {"kind":"assessment","proposal":{"classification":{"value":"defect|feature|ambiguous|irrelevant|malicious","assertionIds":["a1"]},"severity":{"value":"P0|P1|P2|P3|undetermined","functionality":{"summary":"...","known":true,"evidenceIds":["..."]},"affectedUsers":{"summary":"...","known":true,"evidenceIds":["..."]},"workaround":{"summary":"...","known":true,"evidenceIds":["..."]},"assertionIds":["a1"]},"destination":{"value":"<catalog-id-or-undetermined>","assertionIds":["a1"]},"assertions":[{"id":"a1","text":"...","basis":"fact|inference|unknown","evidenceIds":["..."]}],"uncertainties":[],"evidenceIds":["..."],"questions":[]}}',
    `Issue: ${JSON.stringify(request.invocation.issue)}`,
    `PriorQuestions: ${JSON.stringify(request.priorQuestions)}`,
    `Answers: ${JSON.stringify(request.invocation.answers ?? [])}`,
    `Catalog: ${JSON.stringify(request.catalog)}`,
    `Evidence: ${JSON.stringify(request.evidence)}`,
  ].join('\n');
}

function extractJsonObject(text: string): unknown {
  const trimmed = text.trim();
  const fenced = /^```(?:json)?\s*([\s\S]*?)\s*```$/iu.exec(trimmed);
  const candidate = fenced ? (fenced[1] ?? '') : trimmed;
  return JSON.parse(candidate) as unknown;
}

export function createUC01RealModelAdapter(options: UC01RealModelOptions): Pick<AssessmentPorts, 'proposeAssessment'> {
  const endpoint = options.endpoint ?? DEFAULT_OPENROUTER_ENDPOINT;
  const model = options.model ?? DEFAULT_OPENROUTER_MODEL;
  const fetcher = options.fetch ?? globalThis.fetch;

  return {
    async proposeAssessment(context, _admission, request): Promise<unknown> {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), context.limits.perCallTimeoutMs);
      try {
        const res = await fetcher(endpoint, {
          method: 'POST',
          signal: controller.signal,
          headers: {
            'Content-Type': 'application/json',
            'x-api-key': options.apiKey,
            Authorization: `Bearer ${options.apiKey}`,
            'anthropic-version': '2023-06-01',
          },
          body: JSON.stringify({
            model,
            max_tokens: Math.min(context.limits.outputTokens, 1024),
            temperature: 0,
            messages: [{ role: 'user', content: buildTriagePrompt(request) }],
          }),
        });
        if (!res.ok) {
          return { kind: 'failure', status: 'uncertain', reasonCode: `provider-http-${res.status}`, eventRef: 'uc01-model' };
        }
        const payload = (await res.json()) as {
          content?: { type?: string; text?: string }[];
          choices?: { message?: { content?: string } }[];
          usage?: { input_tokens?: number; output_tokens?: number; prompt_tokens?: number; completion_tokens?: number };
        };
        const rawText = payload.content?.find(c => c.type === 'text')?.text ?? payload.choices?.[0]?.message?.content ?? '';
        const inputTokens = payload.usage?.input_tokens ?? payload.usage?.prompt_tokens ?? 10;
        const outputTokens = payload.usage?.output_tokens ?? payload.usage?.completion_tokens ?? 10;
        const costUnits = priceUsage(options.pricing, inputTokens, outputTokens) ?? 1;
        const usage: Usage = {
          inputTokens,
          outputTokens,
          totalTokens: inputTokens + outputTokens,
          costUnits,
          state: 'settled',
          reservationRef: request.reservationRef,
        };
        const parsed = extractJsonObject(rawText);
        if (!parsed || typeof parsed !== 'object') {
          return { kind: 'failure', status: 'error', reasonCode: 'invalid-model-output', eventRef: 'uc01-model' };
        }
        return { ...(parsed as Record<string, unknown>), usage };
      } catch {
        return { kind: 'failure', status: 'uncertain', reasonCode: 'provider-request-failed', eventRef: 'uc01-model' };
      } finally {
        clearTimeout(timer);
      }
    },
  };
}
