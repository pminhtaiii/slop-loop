export const GROQ_ENDPOINT = 'https://api.groq.com/openai/v1/chat/completions';

export function groqRequestBody(model: string, maxOutputTokens: number, system: string, prompt: string): string {
  return JSON.stringify({
    model,
    max_completion_tokens: maxOutputTokens,
    stream: false,
    response_format: { type: 'json_object' },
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
