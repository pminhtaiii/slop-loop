/** Controlled native Gemini response for the additional metered intent step. */
import { DEFAULT_GEMINI_MODEL_ID } from '../../../../src/runtime/question-provider-gemini.ts';
export function controlledRewrite(init: RequestInit | undefined, tokens: number): Response | undefined {
  const body = JSON.parse(String(init?.body)) as { contents: [{ parts: [{ text: string }] }] };
  const envelope = JSON.parse(body.contents[0].parts[0].text) as { phase?: string };
  if (envelope.phase !== 'rewrite') return undefined;
  return Response.json({
    modelVersion: DEFAULT_GEMINI_MODEL_ID,
    candidates: [{ finishReason: 'STOP', content: { parts: [{ text: JSON.stringify({ kind: 'unchanged' }) }] } }],
    usageMetadata: { promptTokenCount: tokens, candidatesTokenCount: 10, totalTokenCount: tokens + 10 },
  });
}
