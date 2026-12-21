import type { issueFixture } from './issue-pilot-fixture.ts';
const zero = { input: 0, output: 0 };
export const free = {
  released: true,
  rehearsed: true,
  credentials: true,
  models: true,
  docker: true,
  maxCalls: 20,
  maxMs: 60000,
  maxMicroUsd: 0,
  freeOnly: true,
  prices: { 'gemini-decision-2': zero, 'gemini-3.5-flash-lite': zero },
};
export function setup(f: ReturnType<typeof issueFixture>, transport: typeof fetch): ReturnType<typeof configuration> {
  return configuration(f, transport);
}
function configuration(f: ReturnType<typeof issueFixture>, transport: typeof fetch) {
  return { source: f.config, approved: { 42: f.issue.issueId }, authorization: free, apiKey: 'controlled-key', questionModel: 'gemini-3.5-flash-lite', permitsText: () => true, fetch: transport };
}
export function reply(choice: string, scope = true): Response {
  const binary = (yes: boolean) => ({ type: 'noul', noul: yes ? 0.99 : 0.01, confidence: 0.99 });
  return Response.json({
    answers: {
      choice: { type: 'choice', choice, probabilities: { question: Number(choice === 'question'), repair: Number(choice === 'repair'), other: Number(choice === 'other') }, confidence: 1 },
      inScope: binary(scope),
      complete: binary(true),
    },
    usage: { total_input_tokens: 100, total_output_tokens: 0 },
  });
}
