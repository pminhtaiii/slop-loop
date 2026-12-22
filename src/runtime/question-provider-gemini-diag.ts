/** HTTP transport, response parsing, thinkingConfig, and sanitized diagnostics for Gemini provider. */
import type { QuestionIdentityV1, QuestionUsageV1 } from '../contracts/questions/contracts.ts';
import { parseQueryDecision } from '../questions/query-rewrite.ts';
import { validateQuestionDecision, validateQuestionIdentity } from '../contracts/questions/validation.ts';

export type GeminiThinkingConfig = Readonly<{ thinkingLevel: 'MINIMAL' }> | Readonly<{ thinkingBudget: 0 }>;

export interface GeminiObservedContextV1 {
  readonly evidenceId: string;
  readonly path: string;
  readonly startLine: number;
  readonly endLine: number;
  readonly excerpt: string;
}

export interface GeminiObservedRequestV1 {
  readonly identity: QuestionIdentityV1;
  readonly runId: string;
  readonly question: string;
  readonly contexts: readonly GeminiObservedContextV1[];
}

export interface GeminiProviderDiagnosticV1 {
  readonly stage: 'countTokens' | 'generateContent' | 'pacing' | 'response-parse';
  readonly modelId: string;
  readonly httpStatus?: number;
  readonly apiStatus?: string;
  readonly code: string;
  readonly message: string;
}

const integer = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0;
const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

export function unknownGeminiResponse(reasonCode: 'provider-error' | 'timeout' | 'cancelled' | 'invalid-metadata' = 'invalid-metadata'): Readonly<{ decision: null; usage: QuestionUsageV1 }> {
  return Object.freeze({ decision: null, usage: Object.freeze({ status: 'unknown', reasonCode }) });
}

/** Gemini 2.x uses legacy numeric thinkingBudget; Gemini 3.x+ uses discrete thinkingLevel. */
export function thinkingConfigForGeminiModel(modelId: string): GeminiThinkingConfig {
  return /^gemini-2\./iu.test(modelId) ? Object.freeze({ thinkingBudget: 0 as const }) : Object.freeze({ thinkingLevel: 'MINIMAL' as const });
}

export function sanitizeGeminiMessage(text: string, apiKey: string): string {
  let clean = text
    .replace(/[\u0000-\u001F\u007F]+/gu, ' ')
    .replace(/\s+/gu, ' ')
    .trim();
  clean = clean.replace(/\bAIza[0-9A-Za-z_-]{16,}\b/gu, '[REDACTED_KEY]');
  clean = clean.replace(/\bBearer\s+[A-Za-z0-9._-]{8,}\b/giu, 'Bearer [REDACTED]');
  if (apiKey.length >= 6 && clean.includes(apiKey)) {
    clean = clean.split(apiKey).join('[REDACTED]');
  }
  return clean.slice(0, 300);
}

const GEMINI_ERROR_STATUSES = new Set([
  'INVALID_ARGUMENT',
  'FAILED_PRECONDITION',
  'OUT_OF_RANGE',
  'UNAUTHENTICATED',
  'PERMISSION_DENIED',
  'NOT_FOUND',
  'ABORTED',
  'ALREADY_EXISTS',
  'RESOURCE_EXHAUSTED',
  'CANCELLED',
  'DATA_LOSS',
  'UNKNOWN',
  'INTERNAL',
  'UNAVAILABLE',
  'DEADLINE_EXCEEDED',
  'UNIMPLEMENTED',
]);

/** Expose only host-allowlisted status metadata; HTTP bodies can echo source, prompts or credentials. */
export function extractGeminiError(bodyText: string): { readonly apiStatus?: string; readonly code: string; readonly message: string } {
  const trimmed = bodyText.trim();
  if (trimmed.startsWith('{')) {
    try {
      const parsed: unknown = JSON.parse(trimmed);
      if (isRecord(parsed) && isRecord(parsed['error'])) {
        const status = parsed['error']['status'];
        const apiStatus = typeof status === 'string' && GEMINI_ERROR_STATUSES.has(status) ? status : undefined;
        return {
          ...(apiStatus ? { apiStatus } : {}),
          code: apiStatus ?? 'http-error',
          message: 'Provider returned an HTTP error',
        };
      }
    } catch {
      // Malformed and plain-text bodies receive the same fixed diagnostic without reflecting their contents.
    }
  }
  return {
    code: 'http-error',
    message: 'Provider returned an HTTP error',
  };
}

export function emitGeminiDiagnostic(callback: ((diagnostic: GeminiProviderDiagnosticV1) => void) | undefined, diagnostic: GeminiProviderDiagnosticV1): void {
  if (!callback) return;
  try {
    callback(Object.freeze(diagnostic));
  } catch {
    // Diagnostic observers must never disrupt runtime accounting or refusal outcomes.
  }
}

export function extractObservedGeminiRequest(serialized: string): GeminiObservedRequestV1 | null {
  try {
    const parsed: unknown = JSON.parse(serialized);
    if (!isRecord(parsed) || typeof parsed['question'] !== 'string') {
      return null;
    }
    const identity = validateQuestionIdentity(parsed['identity']);
    if (!identity.ok) return null;
    const rawEvidence = isRecord(parsed['evidence']) && Array.isArray(parsed['evidence']['spans']) ? parsed['evidence']['spans'] : [];
    const contexts: GeminiObservedContextV1[] = [];
    for (const item of rawEvidence) {
      if (!isRecord(item) || typeof item['evidenceId'] !== 'string' || typeof item['path'] !== 'string' || !isRecord(item['range']) || typeof item['excerpt'] !== 'string') continue;
      const startLine = item['range']['startLine'];
      const endLine = item['range']['endLine'];
      if (!integer(startLine) || !integer(endLine)) continue;
      contexts.push(Object.freeze({ evidenceId: item['evidenceId'], path: item['path'], startLine, endLine, excerpt: item['excerpt'] }));
    }
    return Object.freeze({
      identity: identity.value,
      runId: identity.value.runId,
      question: parsed['question'],
      contexts: Object.freeze(contexts),
    });
  } catch {
    return null;
  }
}

export function formatGeminiDiagnosticLine(prefix: string, diagnostic: GeminiProviderDiagnosticV1, secrets: readonly string[] = []): string {
  const httpPart = diagnostic.httpStatus !== undefined ? ` http=${diagnostic.httpStatus}` : '';
  const statusPart = diagnostic.apiStatus ? ` apiStatus=${diagnostic.apiStatus}` : '';
  let detail = diagnostic.message;
  for (const s of secrets) {
    if (s.length >= 6 && detail.includes(s)) detail = detail.split(s).join('[REDACTED]');
  }
  return `${prefix} stage=${diagnostic.stage} model=${diagnostic.modelId}${httpPart}${statusPart} code=${diagnostic.code} detail=${detail}`;
}

async function boundedBody(response: Response, maxBytes: number, isClosed: () => boolean, abort: AbortController, interrupted: Promise<never>): Promise<string> {
  if (!response.body) throw new Error('GEMINI_RESPONSE_BODY_INVALID');
  const reader = response.body.getReader();
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let bytes = 0;
  let text = '';
  const readAll = (async (): Promise<string> => {
    while (true) {
      if (isClosed()) {
        abort.abort();
        throw new Error('GEMINI_REQUEST_INTERRUPTED');
      }
      const chunk = await reader.read();
      if (isClosed()) {
        abort.abort();
        throw new Error('GEMINI_REQUEST_INTERRUPTED');
      }
      if (chunk.done) return text + decoder.decode();
      bytes += chunk.value.byteLength;
      if (bytes > maxBytes) throw new Error('GEMINI_RESPONSE_BODY_INVALID');
      text += decoder.decode(chunk.value, { stream: true });
    }
  })();
  void readAll.catch(() => undefined);
  try {
    return await Promise.race([readAll, interrupted]);
  } finally {
    void reader.cancel().catch(() => undefined);
  }
}

export async function runGeminiBoundedFetch(input: {
  readonly fetchFn: typeof globalThis.fetch;
  readonly url: string;
  readonly apiKey: string;
  readonly bodyText: string;
  readonly maxResponseBytes: number;
  readonly signal: AbortSignal;
  readonly hasTime: () => boolean;
  readonly remainingMs: number;
  readonly deadlineEpochMs?: number;
}): Promise<{ readonly status: number; readonly ok: boolean; readonly text: string } | { readonly aborted: 'cancelled' | 'timeout' | 'error' }> {
  const now = Date.now();
  const deadline = Math.min(input.deadlineEpochMs ?? Infinity, now + Math.min(input.remainingMs, 2_147_483_647));
  const timeoutMs = deadline - now;
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) return { aborted: 'timeout' };
  const abort = new AbortController();
  const forwardAbort = () => abort.abort();
  input.signal.addEventListener('abort', forwardAbort, { once: true });
  const timer = setTimeout(() => abort.abort(), timeoutMs);
  let rejectInterrupted: (() => void) | undefined;
  const interrupted = new Promise<never>((_resolve, reject) => {
    rejectInterrupted = () => reject(new Error('GEMINI_REQUEST_INTERRUPTED'));
  });
  void interrupted.catch(() => undefined);
  const onAbort = () => rejectInterrupted?.();
  abort.signal.addEventListener('abort', onAbort, { once: true });
  const closed = () => abort.signal.aborted || input.signal.aborted || !input.hasTime() || Date.now() >= deadline;
  try {
    if (closed()) return { aborted: input.signal.aborted ? 'cancelled' : 'timeout' };
    const pending = input.fetchFn(input.url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-goog-api-key': input.apiKey },
      body: input.bodyText,
      redirect: 'manual',
      signal: abort.signal,
    });
    void pending.then(
      res => {
        if (abort.signal.aborted) void res.body?.cancel().catch(() => undefined);
      },
      () => undefined,
    );
    const response = await Promise.race([pending, interrupted]);
    if (closed()) {
      void response.body?.cancel().catch(() => undefined);
      return { aborted: input.signal.aborted ? 'cancelled' : 'timeout' };
    }
    if (!response.ok || response.status >= 300) {
      let errText = '';
      if (response.body) {
        try {
          errText = await boundedBody(response, 4096, closed, abort, interrupted);
        } catch {
          errText = '';
        }
      }
      return { status: response.status, ok: false, text: errText };
    }
    const text = await boundedBody(response, input.maxResponseBytes, closed, abort, interrupted);
    if (closed()) return { aborted: input.signal.aborted ? 'cancelled' : 'timeout' };
    return { status: response.status, ok: true, text };
  } catch {
    return { aborted: input.signal.aborted ? 'cancelled' : abort.signal.aborted || !input.hasTime() || Date.now() >= deadline ? 'timeout' : 'error' };
  } finally {
    clearTimeout(timer);
    input.signal.removeEventListener('abort', forwardAbort);
    abort.signal.removeEventListener('abort', onAbort);
  }
}

function modelMatches(returned: unknown, modelId: string, explicitReturned?: string): boolean {
  if (typeof returned !== 'string' || !returned.trim()) return false;
  if (explicitReturned !== undefined) return returned === explicitReturned;
  return returned === modelId || returned.startsWith(`${modelId}-`);
}

/** Only host-known field names and counts are reported; unrecognized names/values never leave the parser. */
function decisionShapeDiagnostic(proposed: unknown): string {
  if (!isRecord(proposed)) return 'shape=non-object';
  const kind = proposed['kind'];
  if (kind === undefined) return 'kind=missing';
  if (typeof kind !== 'string') return 'kind=non-string';
  const required = {
    list: ['kind', 'path'],
    search: ['kind', 'query'],
    read: ['kind', 'path', 'startLine', 'endLine'],
    answer: ['kind', 'claims', 'limitations'],
    clarify: ['kind', 'question', 'explanation', 'unresolvedReferents'],
    insufficient: ['kind', 'explanation'],
    absence: ['kind', 'explanation'],
  };
  if (!Object.hasOwn(required, kind)) return 'kind=unrecognized';
  // Membership above restricts the key and all reported field names to this host-owned schema summary.
  const keys = required[kind as keyof typeof required];
  const optional = kind === 'list' ? ['cursor'] : kind === 'search' ? ['cursor', 'pathPrefix'] : kind === 'insufficient' ? ['claims'] : [];
  const missing = keys.filter(key => !Object.hasOwn(proposed, key));
  const extra = Object.keys(proposed).filter(key => !keys.includes(key) && !optional.includes(key)).length;
  return `kind=${kind};missing=${missing.join(',') || 'none'};extra=${extra}`;
}

export function parseGeminiResponse(
  raw: unknown,
  modelId: string,
  returnedModelId?: string,
  onParseIssue?: (code: string, message: string) => void,
  rewrite = false,
): Readonly<{ decision: unknown; usage: QuestionUsageV1 }> {
  if (!isRecord(raw)) {
    onParseIssue?.('response-shape-invalid', 'Response JSON is not an object');
    return unknownGeminiResponse();
  }
  if (!modelMatches(raw['modelVersion'], modelId, returnedModelId)) {
    onParseIssue?.('modelVersion-mismatch', 'Returned model identity is missing or does not match the configured model');
    return unknownGeminiResponse();
  }
  if (!isRecord(raw['usageMetadata'])) {
    onParseIssue?.('usage-invalid', 'Missing usageMetadata in Gemini response');
    return unknownGeminiResponse();
  }
  const meta = raw['usageMetadata'];
  const prompt = meta['promptTokenCount'];
  const candidatesTokens = meta['candidatesTokenCount'];
  const thoughtsTokens = meta['thoughtsTokenCount'] === undefined ? 0 : meta['thoughtsTokenCount'];
  if (!integer(prompt) || !integer(candidatesTokens) || !integer(thoughtsTokens)) {
    onParseIssue?.('usage-invalid', 'Invalid token counters in usageMetadata');
    return unknownGeminiResponse();
  }
  const outputTokens = candidatesTokens + thoughtsTokens;
  if (!Number.isSafeInteger(outputTokens) || !Number.isSafeInteger(prompt + outputTokens)) {
    onParseIssue?.('usage-invalid', 'Token counter integer overflow');
    return unknownGeminiResponse();
  }
  if (meta['totalTokenCount'] !== undefined && meta['totalTokenCount'] !== prompt + outputTokens) {
    onParseIssue?.('usage-invalid', 'Total token count does not match validated component counters');
    return unknownGeminiResponse();
  }
  const complete: QuestionUsageV1 = Object.freeze({ status: 'complete', inputTokens: prompt, outputTokens });
  const candidates = raw['candidates'];
  if (!Array.isArray(candidates) || candidates.length === 0 || !isRecord(candidates[0])) {
    onParseIssue?.('candidates-missing', 'No candidate returned by Gemini');
    return { decision: null, usage: complete };
  }
  const first = candidates[0];
  if (first['finishReason'] !== 'STOP') {
    onParseIssue?.('finishReason-invalid', 'Candidate did not finish with the required STOP status');
    return { decision: null, usage: complete };
  }
  if (!isRecord(first['content']) || !Array.isArray(first['content']['parts'])) {
    onParseIssue?.('content-invalid', 'Candidate content.parts missing');
    return { decision: null, usage: complete };
  }
  const parts = first['content']['parts'].filter(part => isRecord(part) && part['thought'] !== true);
  if (parts.length !== 1) {
    onParseIssue?.('parts-invalid', `Expected 1 non-thought part, got ${parts.length}`);
    return { decision: null, usage: complete };
  }
  const part = parts[0];
  if (!isRecord(part) || typeof part['text'] !== 'string') {
    onParseIssue?.('part-text-missing', 'Non-thought candidate part missing text');
    return { decision: null, usage: complete };
  }
  let proposed: unknown;
  try {
    proposed = JSON.parse(part['text']);
  } catch {
    onParseIssue?.('invalid-json', 'Candidate response text is not valid JSON');
    return { decision: null, usage: complete };
  }
  if (rewrite) return { decision: parseQueryDecision(proposed) ?? null, usage: complete };
  const checked = validateQuestionDecision(proposed);
  if (!checked.ok) {
    // Validator paths/codes are host-defined; never log raw model fields or response text.
    onParseIssue?.(
      'invalid-decision',
      checked.errors
        .slice(0, 3)
        .map(error => `${error.code}@${error.path}`)
        .join('; ') +
        '; ' +
        decisionShapeDiagnostic(proposed),
    );
  }
  return Object.freeze({ decision: checked.ok ? checked.value : null, usage: complete });
}
