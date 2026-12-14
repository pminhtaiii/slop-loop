/**
 * Test-host fetch bridge for operator profiles pointing at Groq's `/openai/v1/messages` alias.
 * Translates Anthropic Messages payloads from `createDeepSeekTransport` onto Groq's HTTPS
 * `/openai/v1/chat/completions` endpoint without modifying `profile.json` or relaxing transport
 * admission, byte bounds, or credential containment.
 */
const GROQ_MESSAGES_URL = 'https://api.groq.com/openai/v1/messages';
const GROQ_CHAT_COMPLETIONS_URL = 'https://api.groq.com/openai/v1/chat/completions';

interface AnthropicPayload {
  readonly model?: string;
  readonly system?: string;
  readonly max_tokens?: number;
  readonly temperature?: number;
  readonly messages?: readonly { readonly role: string; readonly content: unknown }[];
}

interface GroqChoiceResponse {
  readonly id?: string;
  readonly model?: string;
  readonly choices?: readonly { readonly finish_reason?: string | null; readonly message?: { readonly content?: string | null } }[];
  readonly usage?: { readonly prompt_tokens?: number; readonly completion_tokens?: number };
}

const REVIEW_RESPONSE_FORMAT = {
  type: 'json_schema',
  json_schema: {
    name: 'uc06_review_output',
    strict: true,
    schema: {
      type: 'object',
      additionalProperties: false,
      required: ['status', 'findings'],
      properties: {
        status: { type: 'string', enum: ['accepted', 'findings'] },
        findings: {
          type: 'array',
          items: {
            type: 'object',
            additionalProperties: false,
            required: ['file', 'line', 'side', 'severity', 'message', 'evidenceRef'],
            properties: {
              file: { type: 'string' },
              line: { type: 'integer', minimum: 1 },
              side: { type: 'string', enum: ['old', 'new'] },
              severity: { type: 'string', enum: ['error', 'warning', 'info'] },
              message: { type: 'string' },
              evidenceRef: { type: 'string' },
            },
          },
        },
      },
    },
  },
} as const;

function toChatMessages(body: AnthropicPayload): { readonly role: string; readonly content: string }[] {
  const result: { readonly role: string; readonly content: string }[] = [];
  if (typeof body.system === 'string' && body.system.length > 0) {
    result.push({ role: 'system', content: body.system });
  }
  for (const item of body.messages ?? []) {
    const content = typeof item.content === 'string' ? item.content : JSON.stringify(item.content);
    result.push({ role: item.role, content });
  }
  return result;
}

function parseDurationMs(header: string | null): number {
  if (!header) return 0;
  let totalMs = 0;
  const min = /(\d+(?:\.\d+)?)m(?!s)/u.exec(header);
  const sec = /(\d+(?:\.\d+)?)s/u.exec(header);
  const ms = /(\d+(?:\.\d+)?)ms/u.exec(header);
  if (min) totalMs += Number(min[1]) * 60_000;
  if (sec) totalMs += Number(sec[1]) * 1000;
  if (ms) totalMs += Number(ms[1]);
  return Number.isFinite(totalMs) && totalMs > 0 ? Math.ceil(totalMs) : 0;
}

function sleepWithSignal(ms: number, signal?: AbortSignal | null): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  return new Promise(resolve => {
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      resolve();
    };
    if (signal) {
      if (signal.aborted) {
        clearTimeout(timer);
        resolve();
        return;
      }
      signal.addEventListener('abort', onAbort, { once: true });
    }
  });
}

export interface PacedGroqFetch {
  readonly fetch: typeof globalThis.fetch;
  waitForWindow(signal?: AbortSignal | null): Promise<void>;
}

/**
 * Returns a `fetch`-compatible adapter plus `waitForWindow()` pre-call pacer that translates
 * Groq `/openai/v1/messages` calls to `/openai/v1/chat/completions`, respects Groq TPM rate-limit
 * windows outside provider HTTP timeouts without retrying failed calls, and delegates other URLs unchanged.
 */
export function createPacedGroqCompatFetch(baseFetch: typeof globalThis.fetch = globalThis.fetch): PacedGroqFetch {
  let nextWindowWaitUntil = 0;

  const waitForWindow = async (signal?: AbortSignal | null): Promise<void> => {
    const now = Date.now();
    if (nextWindowWaitUntil > now) {
      const delayMs = Math.min(nextWindowWaitUntil - now, 45_000);
      await sleepWithSignal(delayMs, signal);
    }
  };

  const fetchAdapter: typeof globalThis.fetch = async (input, init) => {
    const target = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    if (target !== GROQ_MESSAGES_URL) {
      return baseFetch(input, init);
    }
    const headers = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined));
    const apiKey = headers.get('x-api-key') ?? '';
    const rawBody: unknown = JSON.parse(typeof init?.body === 'string' ? init.body : String(init?.body ?? '{}'));
    if (typeof rawBody !== 'object' || rawBody === null || Array.isArray(rawBody)) {
      return new Response(JSON.stringify({ error: { message: 'Expected JSON object payload' } }), { status: 400, headers: { 'content-type': 'application/json' } });
    }
    const parsed = rawBody as AnthropicPayload;

    const isReviewerPrompt = typeof parsed.system === 'string' && parsed.system.includes('"status":"accepted"|"findings"');
    const wantsJsonObject = !isReviewerPrompt && typeof parsed.system === 'string' && parsed.system.toLowerCase().includes('json');
    const upstream = await baseFetch(GROQ_CHAT_COMPLETIONS_URL, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${apiKey}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        model: parsed.model,
        messages: toChatMessages(parsed),
        max_tokens: parsed.max_tokens ?? 4096,
        temperature: parsed.temperature ?? 0,
        ...(isReviewerPrompt ? { response_format: REVIEW_RESPONSE_FORMAT } : wantsJsonObject ? { response_format: { type: 'json_object' } } : {}),
      }),
      redirect: init?.redirect ?? 'manual',
      ...(init?.signal ? { signal: init.signal } : {}),
    });

    const limitTokens = Number(upstream.headers.get('x-ratelimit-limit-tokens') ?? '');
    const remTokens = Number(upstream.headers.get('x-ratelimit-remaining-tokens') ?? '');
    const resetMs = parseDurationMs(upstream.headers.get('x-ratelimit-reset-tokens'));
    const ceiling = Number.isFinite(limitTokens) && limitTokens > 0 ? limitTokens : 8000;
    const neededHeadroom = 4600;
    if (Number.isFinite(remTokens) && remTokens < neededHeadroom && resetMs > 0) {
      const proRataMs = Math.ceil((resetMs * Math.min(ceiling, neededHeadroom - Math.max(0, remTokens))) / ceiling) + 2500;
      nextWindowWaitUntil = Date.now() + Math.min(proRataMs, 45_000);
    }

    if (!upstream.ok) {
      const errorText = await upstream.text();
      return new Response(errorText, { status: upstream.status, headers: { 'content-type': 'application/json' } });
    }
    const rawJson: unknown = await upstream.json();
    const raw: GroqChoiceResponse = typeof rawJson === 'object' && rawJson !== null && !Array.isArray(rawJson) ? (rawJson as GroqChoiceResponse) : {};
    const text = raw.choices?.[0]?.message?.content ?? '';
    const stopReason = raw.choices?.[0]?.finish_reason === 'length' ? 'max_tokens' : 'end_turn';
    const wrapped = {
      id: raw.id ?? 'msg-groq-compat',
      type: 'message',
      role: 'assistant',
      model: raw.model ?? parsed.model ?? '',
      content: [{ type: 'text', text }],
      stop_reason: stopReason,
      usage: {
        input_tokens: raw.usage?.prompt_tokens ?? 0,
        output_tokens: raw.usage?.completion_tokens ?? 0,
      },
    };
    return new Response(JSON.stringify(wrapped), { status: 200, headers: { 'content-type': 'application/json' } });
  };

  return { fetch: fetchAdapter, waitForWindow };
}

export function createGroqCompatFetch(baseFetch: typeof globalThis.fetch = globalThis.fetch): typeof globalThis.fetch {
  const paced = createPacedGroqCompatFetch(baseFetch);
  return async (input, init) => {
    const target = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    if (target === GROQ_MESSAGES_URL) await paced.waitForWindow(init?.signal);
    return paced.fetch(input, init);
  };
}
