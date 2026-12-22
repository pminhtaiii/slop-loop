/** Exact Google chat protocol; credentials and dispatch remain in the admitted host transport. */
export const GEMINI_ENDPOINT = 'https://generativelanguage.googleapis.com/v1beta/openai/chat/completions';

/** Bound combined thinking/output tokens and request JSON without thought summaries or tools. */
export function geminiRequestBody(model: string, maxOutputTokens: number, system: string, prompt: string, stream = false): string {
  return JSON.stringify({
    model,
    max_tokens: maxOutputTokens,
    reasoning_effort: model.startsWith('gemini-2.5') ? 'none' : 'low',
    stream,
    ...(stream ? { stream_options: { include_usage: true } } : {}),
    response_format: { type: 'json_object' },
    messages: [
      { role: 'system', content: system },
      { role: 'user', content: prompt },
    ],
  });
}
