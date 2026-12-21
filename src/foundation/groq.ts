export const GROQ_ENDPOINT = 'https://api.groq.com/openai/v1/chat/completions';

/** Repair transports can omit the aggregate. Triage requires all three counters. */
export function groqUsage(value: unknown, policy: 'optional-total' | 'required-total'): { input: number; output: number } | undefined {
  if (!value || typeof value !== 'object' || !('prompt_tokens' in value) || !('completion_tokens' in value)) return;
  const input = value.prompt_tokens,
    output = value.completion_tokens;
  if (typeof input !== 'number' || typeof output !== 'number' || input < 0 || output < 0 || !Number.isSafeInteger(input) || !Number.isSafeInteger(output) || !Number.isSafeInteger(input + output))
    return;
  if ('total_tokens' in value ? value.total_tokens !== input + output : policy === 'required-total') return;
  return { input, output };
}

export function strictGroqCoder(model: string, role: string): boolean {
  return role === 'coder' && (model === 'openai/gpt-oss-120b' || model === 'openai/gpt-oss-20b');
}

/** Strict structured outputs need a closed root object. Keep the proposal union inside that envelope. */
export function groqCoderFormat(
  purpose: string,
  plan?: { paths: readonly string[]; refs: readonly string[] },
): { type: 'json_schema'; json_schema: { name: string; strict: true; schema: Record<string, unknown> } } {
  const string = { type: 'string' };
  const strings = { type: 'array', items: string };
  const object = (properties: Record<string, unknown>) => ({ type: 'object', properties, required: Object.keys(properties), additionalProperties: false });
  const variant = (kind: string, fields: Record<string, unknown>) => object({ kind: { type: 'string', enum: [kind] }, proposalId: string, ...fields });
  const anyOf = [
    variant('inspect', {
      operation: { type: 'string', enum: ['list_dir', 'read_file', 'search_code', 'run_check'] },
      args: { anyOf: [object({ path: string }), object({ query: string }), object({ checkId: string })] },
    }),
  ];
  if (purpose === 'propose-patch' || purpose === 'propose-repair') {
    anyOf.push(variant('propose-patch', { diff: string, targetPaths: strings, approvedPlanRef: string }));
  } else {
    const allowed = plan && [...new Set([...plan.paths, ...plan.refs])];
    const evidenceRefs = allowed?.length ? { type: 'array', items: { type: 'string', enum: allowed } } : strings;
    if (!plan || plan.paths.length) anyOf.push(variant('propose-plan', { diagnosis: string, strategy: string, suspectedLocations: strings, scopedPaths: strings, evidenceRefs }));
    anyOf.push(
      variant('request-info', { questions: { type: 'array', items: object({ questionId: string, text: string }) }, evidenceRefs }),
      variant('stop', { reasonCode: string, summary: string, evidenceRefs }),
    );
  }
  return { type: 'json_schema', json_schema: { name: 'coder_proposal', strict: true, schema: object({ proposal: { anyOf } }) } };
}

export function groqRequestBody(model: string, maxOutputTokens: number, system: string, prompt: string, format?: ReturnType<typeof groqCoderFormat>): string {
  return JSON.stringify({
    model,
    max_completion_tokens: maxOutputTokens,
    stream: false,
    response_format: format ?? { type: 'json_object' },
    messages: [
      { role: 'system', content: system },
      { role: 'user', content: prompt },
    ],
  });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Only a completed assistant answer can enter shared JSON validation. */
export function groqAnswer(choices: unknown): string | undefined {
  if (!Array.isArray(choices) || choices.length !== 1) return undefined;
  const choice: unknown = choices[0];
  if (!isRecord(choice) || choice['finish_reason'] !== 'stop') return undefined;
  const message = choice['message'];
  if (!isRecord(message) || message['role'] !== 'assistant' || message['tool_calls'] != null || message['function_call'] != null || message['refusal'] != null) return undefined;
  const content = message['content'];
  return typeof content === 'string' && content.trim() ? content : undefined;
}
