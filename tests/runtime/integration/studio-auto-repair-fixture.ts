import { fixture } from './studio-intake-fixture.ts';
export const positive = 'Fix subtraction. Five minus three gives eight instead of two';
export const facts = { goal: 'Fix subtraction', observedBehavior: 'Five minus three gives eight', expectedBehavior: 'two' };
export const high = {
  choice: { answer: 'repair', probabilities: { question: 0.01, repair: 0.99, other: 0 } },
  inScope: { answer: true, probability: 0.99 },
  complete: { answer: true, probability: 0.99 },
};
export function extract(input: string): Record<string, unknown> {
  const words = input.split(' ');
  const spans = vetoes.slice(0, 3).includes(input) ? { goal: words[0] ?? '', observedBehavior: words[1] ?? '', expectedBehavior: words[2] ?? '' } : facts;
  return Object.fromEntries(
    Object.entries(spans).map(([role, text]) => {
      const start = input.indexOf(text);
      return [role, start < 0 ? null : { start, end: start + text.length, text }];
    }),
  );
}
export function repairFixture(enabled = true): ReturnType<typeof setup> {
  return setup(enabled);
}
async function setup(enabled: boolean) {
  const classifications: string[] = [];
  const policy = { decision: high as unknown };
  const f = await fixture(
    enabled
      ? {
          allowed: true,
          permitsText: () => true,
          maxCalls: 100,
          maxTokens: 500000,
          maxConcurrent: 1,
          timeoutMs: 5000,
          complete: async body => {
            classifications.push(body);
            return policy.decision;
          },
        }
      : undefined,
  );
  f.options.extract = async input => extract(input);
  const send = (changes: Record<string, unknown> = {}) => f.send({ mode: 'auto', text: positive, ...changes });
  const counts = () => [classifications.length, f.calls.length, f.starts.length];
  return { ...f, policy, classifications, send, counts };
}
export const low = { ...high, complete: { answer: true, probability: 0.899 } };
export const unsupported = { ...high, choice: { answer: 'other', probabilities: { question: 0, repair: 0, other: 1 } } };
export const vetoes = [
  "Fix nothing, don't fix it",
  'Fix subtraction then review it',
  'Don\u2019t fix it',
  'Fixed result',
  'Fix_thing',
  'Fix subtraction?',
  'Fix no subtraction',
  'Fix, NOT that',
  'Repair never this',
  'Fix don\u2019t touch',
  'Fix do   not touch',
  'Fix explain this',
  'Repair review',
  'Fix only',
  'Fix or repair',
  'Fix then',
  'Fix AND   ALSO change',
  '\uff26\uff49\uff58 or try',
];
