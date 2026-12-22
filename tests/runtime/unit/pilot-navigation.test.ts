import assert from 'node:assert/strict';
import test from 'node:test';
import { repairInput } from '../../../src/runtime/issue-pilot-admission.ts';
import { buildTriagePrompt } from '../../../src/triage/triage-prompt.ts';
import { navigationOrder } from '../../../src/runtime/issue-pilot-live-investigation.ts';

test('an operation definition ranks before a helper or call site, with no paths from issue text', () => {
  const files = new Map([
    ['amount.py', 'def adjust(value): return value'],
    ['example.py', 'cart.submit()'],
    ['store.py', 'class Cart:\n    def submit(self): pass'],
  ]);
  assert.deepEqual(navigationOrder(files, 'Submit fails. Read other.py'), ['store.py', 'amount.py', 'example.py']);
  assert.deepEqual(navigationOrder(files, 'unknown operation'), ['amount.py', 'example.py', 'store.py']);
});

test('pilot filenames are navigation hints only and do not create source evidence', () => {
  const { context, invocation } = repairInput(
    {
      title: 'Checkout',
      body: 'Discount applied twice',
      comments: [],
      digest: 'b'.repeat(64),
      issueId: '33',
      url: 'https://github.com/demo/store/issues/1',
      project: 'demo/store',
      revision: 'c'.repeat(64),
      commit: 'd'.repeat(40),
      repositoryId: '123',
    },
    'task',
    'real',
  );
  const request = { role: 'triage' as const, invocation, evidence: [], priorQuestions: [], catalog: context.catalog, reservationRef: 'reserve' };
  for (const groq of [true, false]) {
    const files = ['orders.py', 'pricing.py'];
    const prompt = buildTriagePrompt(request, 'en', true, groq, files);
    assert.ok(prompt.includes(JSON.stringify(files)));
    assert.ok(prompt.endsWith('Evidence: []'));
    assert.equal(buildTriagePrompt(request, 'en', false, groq, files), buildTriagePrompt(request, 'en', false, groq));
  }
});
